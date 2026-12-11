import { isCrowdMember } from '../../engine/arena';
import { getCardScript } from '../../engine/cards';
import {
  cardHasFaction,
  getEffectivePlayCost,
  getHandMpCardsCount,
  getManaBatteryReserveHp,
  isMinionCard,
  parseCardCost,
  parseKingdomLevelCost,
} from '../../engine/factions';
import { getAbsorbableUnitCountForInstance } from '../../engine/geneHunters';
import { canReanimateCard } from '../../engine/reanimators';
import {
  dispatchMatchAction,
  findBoardInstance,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  isBoardCardInactive,
  otherPlayer,
} from '../../engine/reducer';
import { getDeclaredFactionCount } from '../../engine/zal';
import type {
  CardDefinition,
  EffectOp,
  MatchAction,
  MatchState,
  PlayerId,
  PromptCandidate,
} from '../../engine/types';
import type { SimBot } from '../bots';
import { getLegalActions } from '../legalActions';
import {
  cardHasPlayerHealingText,
  computeMatchupContext,
  type MatchupContext,
} from './archetype';
import {
  cardHasInstantSelfLossRisk,
  computeHandCardValue,
  estimateMultiResourceCost,
  evaluateState,
} from './evaluateState';
import { isCantPlayFromHandCard } from './factions';
import { GUIDELINE_GENOME, lookupCardPrior, type BotGenome } from './genome';
import { computeBoardFingerprint, createUnstuckGuard } from './unstuck';

export interface HybridBotOptions {
  name?: string;
  /** Parameterized genome controlling evaluation weights, search widths, and card priors */
  genome?: BotGenome;
  /** Top-K beam width for main turn decisions (defaults to genome.search.beamWidth) */
  beamWidth?: number;
  /** Top-K beam width for prompt and reply-chain decisions (defaults to genome.search.promptBeamWidth) */
  promptBeamWidth?: number;
  /** Max inner prompt steps fast-forwarded during a rollout (defaults to genome.search.maxPromptSteps) */
  maxPromptSteps?: number;
  /** Max PASS_PRIORITY steps fast-forwarded to resolve reply chains (defaults to genome.search.maxStackSteps) */
  maxStackSteps?: number;
  /** Inner beam width when macro-resolving CHOOSE_OPTION / CHOOSE_TARGETS (defaults to genome.search.macroPromptBeam) */
  macroPromptBeam?: number;
}

export interface SimulationRolloutResult {
  ok: boolean;
  state: MatchState;
  promptSteps: number;
  stackSteps: number;
}

function isHarmfulOp(op: EffectOp): boolean {
  switch (op.op) {
    case 'DEAL_DAMAGE':
    case 'DESTROY_TARGET':
    case 'EXHAUST_TARGET':
    case 'OBLITERATE_TARGET':
    case 'CANCEL_STACK_PLAY':
    case 'FIRESTORM_BARRAGE':
    case 'BANISH_UNDER_SELF_UNTIL_END':
      return true;
    case 'MODIFY_TARGET_ATK':
      return op.delta < 0;
    case 'MODIFY_DUR':
      return op.delta < 0;
    default: {
      const name = op.op.toUpperCase();
      return (
        name.includes('DAMAGE') ||
        name.includes('DESTROY') ||
        name.includes('OBLITERATE') ||
        name.includes('EXHAUST') ||
        name.includes('LOCK') ||
        name.includes('STEAL') ||
        name.includes('SAP') ||
        name.includes('BANISH') ||
        name.includes('DRAIN')
      );
    }
  }
}

function quickBoardThreat(
  state: MatchState,
  owner: PlayerId,
  instanceId: string,
  genome: BotGenome = GUIDELINE_GENOME
): number {
  const found = findBoardInstance(state, instanceId);
  if (!found) return 0;
  const inst = found.instance;
  const atk = getEffectiveBoardAtk(state, owner, inst) ?? 0;
  const hp = getEffectiveBoardHp(inst) ?? 0;
  const script = getCardScript(inst.card);
  const abilityBonus = (script?.abilities?.length ?? 0) * 1.8 + (script?.phaseAuto ? 1.8 : 0);
  const prior = lookupCardPrior(genome, inst.card);
  const priorBonus = prior?.boardEngineBonus ? Math.max(0, prior.boardEngineBonus) * 0.9 : 0;
  return 2 + atk * 2.2 + hp * 1.2 + inst.attachedMp.length * 1.2 + abilityBonus + priorBonus;
}

function preScorePromptCandidate(
  state: MatchState,
  actor: PlayerId,
  cand: PromptCandidate,
  harmful: boolean,
  genome: BotGenome,
  matchup?: MatchupContext,
  options?: { isOwnFieldBury?: boolean; sourceInstanceId?: string | null }
): number {
  const opp = otherPlayer(actor);
  const ref = cand.ref;
  const w = genome.weights;

  if (ref.kind === 'PLAYER') {
    if (harmful) {
      if (ref.playerId === opp) {
        const pingBoost =
          matchup?.selfProfile.archetype === 'PING' ? 18 * w.faceVsBoardAggroBonus : 0;
        return 30 + Math.max(0, 10 - state.players[opp].life) * 3 + pingBoost;
      }
      return -100;
    }
    return ref.playerId === actor ? 25 + Math.max(0, 10 - state.players[actor].life) * 3 : -80;
  }

  if (ref.kind === 'BOARD_CARD') {
    const found = findBoardInstance(state, ref.instanceId);
    if (!found) return 0;
    const inst = found.instance;
    const isEnemy = found.playerId === opp;
    const threat = quickBoardThreat(state, found.playerId, ref.instanceId, genome);

    // Special handling for voluntary own-field Bury prompts (e.g., Immortal Mausoleum R Use):
    // Strongly prefer Living minions / cheap tokens (unless burying Living would trigger a
    // Reanimator deck-out reshuffle!), NEVER bury high-value engines or self!
    if (options?.isOwnFieldBury && !isEnemy) {
      let buryScore = 15 - threat * 1.6;
      const pSelf = state.players[actor];
      const livingReshuffleRisk =
        w.reanimatorsReshuffleRiskPenalty > 0 &&
        state.activePlayer === actor &&
        pSelf.discard.length >= 8 &&
        pSelf.deck.length <= 2;
      if (inst.card.hasLiving) {
        buryScore += livingReshuffleRisk
          ? -30
          : 28 + w.reanimatorsLivingBuryBonus * 2.5;
      }
      if (inst.card.faceState === 'HUSK' || inst.card.faceState === 'DRONE') {
        buryScore += 10;
      }
      const prior = lookupCardPrior(genome, inst.card);
      if (prior?.boardEngineBonus && prior.boardEngineBonus > 0) {
        buryScore -= prior.boardEngineBonus * 6.0;
      }
      if (options.sourceInstanceId && ref.instanceId === options.sourceInstanceId) {
        buryScore -= 55;
      }
      return buryScore;
    }

    if (harmful) {
      const controlFocus = isEnemy && threat >= 10 ? w.zalControlTargetBonus * 2.0 : 0;
      return isEnemy ? 20 + threat + controlFocus : -60 - threat;
    }
    const missingHp =
      inst.maxHp !== null && inst.currentHp !== null
        ? Math.max(0, inst.maxHp - inst.currentHp)
        : 0;
    return isEnemy ? -50 - threat : 15 + threat + missingHp * 2;
  }

  if (ref.kind === 'STACK_ITEM') {
    const stackItem = state.resolutionQueue.find((it) => it.id === ref.stackItemId);
    if (!stackItem) return 0;
    return stackItem.actor === opp ? 50 : -80;
  }

  if (ref.kind === 'BOARD_SLOT') {
    return ref.owner === opp ? 25 : -40;
  }

  if (ref.kind === 'HAND_INDEX') {
    const card = state.players[ref.owner].hand[ref.index];
    if (!card) return 0;
    if (ref.owner === opp) return 30;
    return 15 - computeHandCardValue(card, state, actor, genome) * 2.5;
  }

  if (ref.kind === 'DECK_INDEX') {
    const card = state.players[actor].deck[ref.index];
    if (!card) return 0;
    const prior = lookupCardPrior(genome, card);
    const engineBoost = (prior?.mulliganPriority ?? 0) * 1.2 + (prior?.boardEngineBonus ?? 0) * 1.5;
    return computeHandCardValue(card, state, actor, genome) * 3 + engineBoost;
  }

  if (ref.kind === 'DISCARD_INDEX') {
    const card = state.players[ref.owner].discard[ref.index];
    if (!card) return 0;
    if (card.isMpCard) return harmful ? 12 : -5;
    return (
      computeHandCardValue(card, state, actor, genome) * 3 +
      (card.atk ?? 0) * 2 +
      (card.hp ?? 0)
    );
  }

  if (ref.kind === 'OBLIVION_INDEX') {
    const card = state.players[ref.owner].oblivion[ref.index];
    if (!card) return 0;
    const prior = lookupCardPrior(genome, card);
    if (prior && (prior.boardEngineBonus ?? 0) < 0) return -40;
    return (
      computeHandCardValue(card, state, actor, genome) * 3 + (prior?.boardEngineBonus ?? 0) * 2.0
    );
  }

  return 5;
}

function preScorePromptAction(
  state: MatchState,
  actor: PlayerId,
  action: MatchAction,
  cardCatalog: Map<string, CardDefinition> | undefined,
  genome: BotGenome,
  matchup?: MatchupContext
): number {
  const prompt = state.pendingPrompt;
  if (!prompt) return 0;
  const p = state.players[actor];
  const w = genome.weights;

  if (action.type === 'CANCEL_COST_PROMPT') return -100;

  if (action.type === 'RESOLVE_HAND_LIMIT_DISCARD') {
    let discardedVal = 0;
    for (const idx of action.handIndices) {
      const c = p.hand[idx];
      if (c) discardedVal += computeHandCardValue(c, state, actor, genome);
    }
    return 50 - discardedVal * 4;
  }

  if (action.type !== 'RESOLVE_EFFECT_PROMPT') return 0;

  if (prompt.kind === 'CHOOSE_OPTION') {
    const opt = prompt.options[action.selectedOptionIndex ?? 0];
    if (!opt) return 0;
    const lbl = opt.label.toLowerCase();
    if (opt.ops.length === 0 || lbl.includes('skip') || lbl.includes('decline')) return 4;
    if (lbl.includes('destroy newly played')) return -10;

    // Machines L2 D (Use): strongly prefer creating a Drone over hoarding excess Material!
    if (
      w.machinesMaterialHoardPenalty > 0 &&
      prompt.title.toLowerCase().includes('machines')
    ) {
      const boardFrontAndDrones =
        p.frontSlots.filter((s) => s !== null && !isBoardCardInactive(s)).length +
        p.backSlots.filter((s) => s !== null && s.card.faceState === 'DRONE').length;
      if (lbl.includes('as drone')) {
        return p.resources.machineMaterial >= 4 || boardFrontAndDrones <= 1 ? 38 : 24;
      }
      if (lbl.includes('+1 material') && p.resources.machineMaterial >= 5) {
        return 6;
      }
    }

    if (lbl.includes('draw') || lbl.includes('heal') || lbl.includes('+')) return 24;
    return 15;
  }

  if (prompt.kind === 'SORCERERS_GS_CHOOSE_CARD') {
    const targetId = action.selectedTargetIds?.[0];
    const cand = prompt.candidates.find((c) => c.id === targetId);
    if (cand && cand.ref.kind === 'DECK_INDEX') {
      const card = p.deck[cand.ref.index];
      if (card) {
        const cost = estimateMultiResourceCost(card, getDeclaredFactionCount(p));
        const prior = lookupCardPrior(genome, card);
        const engineBoost = (prior?.mulliganPriority ?? 0) * 3.0 + (prior?.boardEngineBonus ?? 0) * 2.5;
        return (
          computeHandCardValue(card, state, actor, genome) * 5 +
          Math.max(0, 4 - cost) * 3 +
          engineBoost
        );
      }
    }
    return 0;
  }

  if (prompt.kind === 'CHOOSE_TARGETS') {
    const ids = action.selectedTargetIds ?? [];
    if (ids.length === 0) return 0;
    const harmful = isHarmfulOp(prompt.activeOp);
    const isSelfReanimate =
      prompt.activeOp.op === 'FACTION_CUSTOM' &&
      prompt.activeOp.handlerId === 'RA_REANIMATE_FILTER';
    const isOwnFieldBury =
      (prompt.activeOp.op === 'FACTION_CUSTOM' &&
        prompt.activeOp.handlerId === 'RA_BURY_OWN_FIELD') ||
      (prompt.title.toLowerCase().includes('bury') &&
        prompt.candidates.every(
          (c) => c.ref.kind === 'BOARD_CARD' && findBoardInstance(state, c.ref.instanceId)?.playerId === actor
        ));

    let sum = 0;
    for (const id of ids) {
      const cand = prompt.candidates.find((c) => c.id === id);
      if (!cand) continue;
      sum += preScorePromptCandidate(state, actor, cand, harmful, genome, matchup, {
        isOwnFieldBury,
        sourceInstanceId: prompt.context.sourceInstanceId,
      });
      if (
        isSelfReanimate &&
        cand.ref.kind === 'DISCARD_INDEX' &&
        state.players[cand.ref.owner].discard[cand.ref.index]?.id === prompt.context.sourceCard.id
      ) {
        sum -= 60;
      }
    }
    return sum;
  }

  if (prompt.kind === 'CHOOSE_COST_CARDS') {
    const ids = action.selectedTargetIds ?? [];
    let costPenalty = 0;
    let totalAbsorbUnits = 0;
    const batSpendCounts = new Map<string, number>();
    for (const id of ids) {
      if (id.startsWith('mp-bat:')) {
        const batId = id.slice('mp-bat:'.length).split(':')[0];
        batSpendCounts.set(batId, (batSpendCounts.get(batId) ?? 0) + 1);
      }
    }
    const livingReshuffleRisk =
      w.reanimatorsReshuffleRiskPenalty > 0 &&
      state.activePlayer === actor &&
      p.discard.length >= 8 &&
      p.deck.length <= 2;

    for (const id of ids) {
      const cand = prompt.candidates.find((c) => c.id === id);
      if (!cand) continue;
      if (cand.ref.kind === 'HAND_INDEX') {
        const card = p.hand[cand.ref.index];
        if (card) {
          let fodderBonus = 0;
          if (prompt.continuation.kind === 'PLAY_FROM_HAND_BURY') {
            if (card.hasLiving) {
              fodderBonus += livingReshuffleRisk
                ? 22.0
                : -(4.5 + w.reanimatorsLivingBuryBonus * 0.5);
            }
            if (isCantPlayFromHandCard(card)) {
              fodderBonus -= 4.5 + w.reanimatorsDiscardPlayableFodderBonus * 0.8;
            }
          }
          const prior = lookupCardPrior(genome, card);
          if (prior?.buryFodderBonus) {
            fodderBonus -= prior.buryFodderBonus * 1.5;
          }
          costPenalty += computeHandCardValue(card, state, actor, genome) * 2.5 + fodderBonus;
        }
      } else if (cand.id.startsWith('mp-bat:')) {
        const batId = cand.id.slice('mp-bat:'.length).split(':')[0];
        const batHp = findBoardInstance(state, batId)?.instance.currentHp ?? 1;
        const totalSpentOnBat = batSpendCounts.get(batId) ?? 1;
        // Never kill a Mana Battery when spending multi-MP if Hand MP is available!
        costPenalty += totalSpentOnBat >= batHp ? 28.0 : 0.4;
      } else if (cand.ref.kind === 'BOARD_CARD') {
        const found = findBoardInstance(state, cand.ref.instanceId);
        if (found) {
          totalAbsorbUnits += getAbsorbableUnitCountForInstance(found.instance);
          const isHusk = found.instance.card.faceState === 'HUSK';
          const isDrone = found.instance.card.faceState === 'DRONE';
          const blindAbsorbExtra =
            prompt.continuation.kind === 'PLAY_FROM_HAND_ABSORB' && !isHusk && !isDrone
              ? w.geneBlindAbsorbPenalty * 0.8
              : 0;
          costPenalty += isHusk
            ? 0.5
            : isDrone
              ? 1.5
              : quickBoardThreat(state, found.playerId, found.instance.instanceId, genome) * 0.8 +
                blindAbsorbExtra;
        } else {
          costPenalty += 2.0;
        }
      } else {
        costPenalty += 1.5;
      }
    }
    if (prompt.continuation.kind === 'PLAY_FROM_HAND_ABSORB') {
      const contAct = prompt.continuation.action;
      const baseCard = p.hand[contAct.handIndex];
      const cardToPlay =
        contAct.playFutureSide &&
        baseCard?.linkedCardId &&
        cardCatalog?.has(baseCard.linkedCardId)
          ? cardCatalog.get(baseCard.linkedCardId)!
          : baseCard;
      const titleMatch = /\(A(\d+)\)/.exec(prompt.title);
      const reqAbs = cardToPlay
        ? getEffectivePlayCost(state, p, cardToPlay, {
            useAlternateCost: contAct.useAlternateCost,
            asPurityToken: contAct.asPurityToken,
          }).geneAbsorb
        : titleMatch
          ? parseInt(titleMatch[1], 10)
          : prompt.maxTargets;
      if (totalAbsorbUnits < reqAbs) {
        return -200;
      }
    }
    return 40 - costPenalty;
  }

  return 0;
}

/**
 * Fast 0-ply action prioritizer with accurate multi-resource cost parsing (LV/M/P/MP/C/B/CN/A/Bury/T)
 * and matchup/genome-aware tactical heuristics.
 */
function preScoreAction(
  state: MatchState,
  actor: PlayerId,
  action: MatchAction,
  cardCatalog: Map<string, CardDefinition> | undefined,
  genome: BotGenome,
  matchup?: MatchupContext
): number {
  if (state.pendingPrompt) {
    return preScorePromptAction(state, actor, action, cardCatalog, genome, matchup);
  }

  const p = state.players[actor];
  const opp = otherPlayer(actor);
  const oppP = state.players[opp];
  const w = genome.weights;

  if (state.replyChain.active) {
    if (action.type === 'PASS_PRIORITY') return 10;

    // Arena ebb-and-flow: tapping Crowd Members during opponent's turn banks Cheers/Boos!
    if (
      action.type === 'EXHAUST_CROWD_MEMBER' &&
      state.activePlayer !== actor &&
      w.arenaOpponentTurnBankBonus > 0
    ) {
      const declared = getDeclaredFactionCount(p);
      const wantsCheer = p.hand.some(
        (c) => !c.isMpCard && parseCardCost(c, declared).arenaCheers > 0
      );
      const wantsBoo = p.hand.some(
        (c) => !c.isMpCard && parseCardCost(c, declared).arenaBoos > 0
      );
      if (action.resource === 'CHEER') return wantsCheer ? 32 : 20;
      return wantsBoo ? 32 : 20;
    }

    const oppOnStack = state.replyChain.items.some((it) => it.actor === opp);
    if (!oppOnStack) return -15;

    const underThreat =
      matchup !== undefined &&
      (matchup.posture === 'SLOW_VS_FAST' || p.life <= matchup.dangerHpThreshold);
    const urgencyBoost = underThreat ? 8 * w.replyGreedWeight : 0;

    if (action.type === 'PLAY_FROM_HAND') {
      const c = p.hand[action.handIndex];
      const eff = c?.effects.toLowerCase() ?? '';
      if (
        eff.includes('destroy a card being played') ||
        eff.includes('redirect') ||
        eff.includes('prevent')
      ) {
        return 42 + urgencyBoost;
      }
      return 22 + urgencyBoost * 0.5;
    }
    if (action.type === 'ACTIVATE_HAND_ABILITY' || action.type === 'ACTIVATE_BOARD_ABILITY') {
      return 26 + urgencyBoost * 0.5;
    }
    return 12;
  }

  switch (action.type) {
    case 'ADVANCE_PHASE':
    case 'PASS_GS_USE':
      return 2;

    case 'DECLARE_ATTACK': {
      const atkFound = findBoardInstance(state, action.attackerInstanceId);
      const myAtk = atkFound ? (getEffectiveBoardAtk(state, actor, atkFound.instance) ?? 0) : 0;
      const myHp = atkFound ? (getEffectiveBoardHp(atkFound.instance) ?? 0) : 0;
      const pushFaceBias =
        w.faceVsBoardAggroBonus > 0 && matchup
          ? matchup.selfProfile.archetype === 'PING'
            ? 14 * w.faceVsBoardAggroBonus
            : matchup.isFaster
              ? 8 * w.faceVsBoardAggroBonus
              : matchup.posture === 'SLOW_VS_FAST'
                ? -6 * w.faceVsBoardAggroBonus
                : 0
          : 0;

      if (action.targetInstanceId === null) {
        if (myAtk >= oppP.life && myAtk > 0) return 500;
        return myAtk > 0 ? 50 + myAtk * 10 + pushFaceBias : -10;
      }
      const tgtFound = findBoardInstance(state, action.targetInstanceId);
      if (!tgtFound || tgtFound.playerId === actor) return -40;
      const tgtAtk = getEffectiveBoardAtk(state, opp, tgtFound.instance) ?? 0;
      const tgtHp = getEffectiveBoardHp(tgtFound.instance) ?? 0;
      const tgtThreat = quickBoardThreat(state, opp, action.targetInstanceId, genome);
      const kills = myAtk >= tgtHp && tgtHp > 0;
      const survives = myHp > tgtAtk;
      const clearBoardBias =
        w.faceVsBoardAggroBonus > 0 && matchup?.posture === 'SLOW_VS_FAST'
          ? 8 * w.faceVsBoardAggroBonus
          : 0;
      if (kills && survives) return 65 + tgtThreat * 3 + clearBoardBias;
      if (kills) return 32 + tgtThreat * 2 - myHp * 1.5 + clearBoardBias * 0.6;
      if (survives && myAtk > 0) return 18 + myAtk * 2.5;
      return -8;
    }

    case 'PLAY_FROM_HAND': {
      const baseCard = p.hand[action.handIndex];
      if (!baseCard) return 0;
      const card =
        action.playFutureSide &&
        baseCard.linkedCardId &&
        cardCatalog?.has(baseCard.linkedCardId)
          ? cardCatalog.get(baseCard.linkedCardId)!
          : baseCard;
      const declaredCount = getDeclaredFactionCount(p);
      const costNum = estimateMultiResourceCost(card, declaredCount);
      const atk = card.atk ?? 0;
      const hp = card.hp ?? 0;
      let score = 26 + atk * 4 + hp * 2.5 + costNum * 2.2;
      if (action.row === 'front') score += 6;

      const eff = card.effects.toLowerCase();
      if (card.effects && card.effects.trim().length > 0) {
        score += 5;
        if (
          eff.includes('create mp') ||
          eff.includes('as mp') ||
          eff.includes('attached mp') ||
          eff.includes('draw ') ||
          eff.includes('material') ||
          eff.includes('initialize')
        ) {
          score += 10;
        }
      }
      if (getCardScript(card)?.phaseAuto) {
        score += 8;
      }

      // Data-driven genome card priors
      const prior = lookupCardPrior(genome, card);
      if (cardHasInstantSelfLossRisk(card, genome) && w.altarLossAvoidance > 0) {
        score -= 45 * w.altarLossAvoidance;
      }
      if (prior) {
        if (prior.boardEngineBonus) score += prior.boardEngineBonus * 2.6;
        if (prior.fragileBackEngine && w.geneBackEnginePlacementBonus > 0) {
          const hasFrontCover = p.frontSlots.some((s) => s !== null && !isBoardCardInactive(s));
          score += action.row === 'back' ? (hasFrontCover ? 10 : 4) : hasFrontCover ? -8 : 0;
        }
      }

      // Generic Any-row placement discipline (fragile utility engines in Back; Husks/tanks in Front)
      if (card.region === 'Any' && w.geneBackEnginePlacementBonus > 0) {
        if (card.faceState === 'HUSK') {
          score += action.row === 'front' ? 8 : -4;
        } else if (atk <= 1 && (eff.includes('draw ') || eff.includes('convert') || eff.includes('search'))) {
          score += action.row === 'back' ? 12 : -10;
        } else if (atk >= 3 || hp >= 4) {
          score += action.row === 'front' ? 8 : -4;
        }
      }

      // Kingdom LV-up priority
      const lv = parseKingdomLevelCost(card.cost);
      if (
        lv !== null &&
        !p.kingdomLeveledThisTurn &&
        lv >= p.resources.kingdomLv &&
        p.playedMaxKingdomLvThisTurn < p.resources.kingdomLv
      ) {
        score += 24 + (state.turnNumber <= 3 ? w.kingdomEarlyLevelBonus * 2.5 : 0);
      }

      // Sorcerers MP-attach alignment (non-Drain Sorcerers minions/buildings still need 1 MP to stay Active!)
      if (action.attachMpHandIndices && action.attachMpHandIndices.length > 0) {
        const len = action.attachMpHandIndices.length;
        const usesMp =
          eff.includes('drain') ||
          eff.includes('attached mp') ||
          eff.includes('mp attached') ||
          eff.includes('attached card');
        const needsOneToStayActive =
          card.faction === 'Sorcerers' &&
          (isMinionCard(card) || card.type.toLowerCase().includes('building')) &&
          !eff.includes('paying an mp cost');
        if (usesMp) {
          score += Math.min(len, 6) * 5;
        } else if (needsOneToStayActive) {
          score += len === 1 ? 6 : 6 - (len - 1) * 4;
        } else {
          score -= len * 4;
        }
      }

      // Avoid skipping own Combat in Group phase when we have ready attackers
      if (state.phase === 'G' && eff.includes('skip to your regroup phase')) {
        score -= 30;
      }

      // Reanimators deck-out reshuffle safety: avoid gratuitous heavy self-mill when deck is tiny & discard stacked
      if (
        w.reanimatorsReshuffleRiskPenalty > 0 &&
        p.discard.length >= 8 &&
        p.deck.length <= 3 &&
        (eff.includes('bury 3 from the top of your deck') || eff.includes('bury your deck'))
      ) {
        score -= 35;
      }

      return score;
    }

    case 'TRANSFER_MACHINE_POWER':
      return action.fromInstanceId === 'POOL' && action.toInstanceId !== 'POOL'
        ? 36 + action.amount * 4
        : -25;

    case 'EXHAUST_CROWD_MEMBER': {
      const isOppTurnBank =
        state.activePlayer !== actor && w.arenaOpponentTurnBankBonus > 0;
      if (state.phase !== 'G' && state.phase !== 'R' && !isOppTurnBank) return -20;
      const declared = getDeclaredFactionCount(p);
      const wantsCheer = p.hand.some(
        (c) => !c.isMpCard && parseCardCost(c, declared).arenaCheers > 0
      );
      const wantsBoo = p.hand.some(
        (c) => !c.isMpCard && parseCardCost(c, declared).arenaBoos > 0
      );
      if (action.resource === 'CHEER') return wantsCheer ? 35 : 16;
      return wantsBoo ? 35 : 16;
    }

    case 'RETURN_SIDELINED_TO_FRONT':
      return 38;

    case 'CONVERT_HAND_CARD_TO_MP': {
      const handMp = getHandMpCardsCount(p);
      const card = p.hand[action.handIndex];
      if (!card) return -10;
      const val = computeHandCardValue(card, state, actor, genome);
      const prior = lookupCardPrior(genome, card);
      // Protect core Sorcerer engines (Mana Battery, Overload) unless duplicate
      if (prior && (prior.handKeepBonus ?? 0) >= 2.8 && handMp >= 1) {
        const dup = p.hand.filter((c) => !c.isMpCard && c.id === card.id).length > 1;
        if (!dup) return -18;
      }
      return handMp < 6 ? 26 - val * 3 : -15;
    }

    case 'ATTACH_MP_BATCH': {
      const found = findBoardInstance(state, action.targetInstanceId);
      if (!found || found.instance.attachedMp.length > 0) return -15;
      const c = found.instance.card;
      const eff = c.effects.toLowerCase();
      const usesMp =
        eff.includes('drain') ||
        eff.includes('attached mp') ||
        eff.includes('mp attached') ||
        eff.includes('attached card');
      if (usesMp) return 28 + Math.min(action.handIndices.length, 6) * 3;
      const needsOne =
        c.faction === 'Sorcerers' &&
        (isMinionCard(c) || c.type.toLowerCase().includes('building')) &&
        !eff.includes('paying an mp cost');
      if (needsOne && action.handIndices.length === 1) return 22;
      return -5;
    }

    case 'CONVERT_BOARD_CARD_TO_MP': {
      const found = findBoardInstance(state, action.instanceId);
      if (!found) return -20;
      const inst = found.instance;
      const prior = lookupCardPrior(genome, inst.card);
      if (prior && (prior.boardEngineBonus ?? 0) >= 3.0) return -30;
      if (inst.currentDur !== null && inst.currentDur <= 1) return 20;
      // Designer guideline: convert a spent/damaged low-value blocker into MP before it dies
      // if it grows MP toward 3-MP draw or next-turn plays
      if (w.sorcerersSpentBlockerMpBonus > 0) {
        const handMp = getHandMpCardsCount(p);
        const isDamagedOrSpent =
          (inst.currentHp !== null && inst.currentHp <= 1) ||
          (inst.exhausted && (inst.currentAtk ?? 0) <= 2);
        if (isDamagedOrSpent && (handMp <= 4 || handMp === 2)) {
          return 16 + w.sorcerersSpentBlockerMpBonus * 3.5;
        }
      }
      return -18;
    }

    case 'ACTIVATE_FACTION_RULE': {
      switch (action.ruleId) {
        case 'MACHINES_S_GENERATE':
          return 45;
        case 'MACHINES_E_DISCARD_DRONE':
          return w.machinesMaterialHoardPenalty > 0 ? 40 : 28;
        case 'MACHINES_D_RECYCLE': {
          if (w.machinesMaterialHoardPenalty > 0 && p.resources.machineMaterial >= 4) {
            return 34;
          }
          return 22;
        }
        case 'KINGDOM_E_DISCARD_LEVEL':
          return 34;
        case 'KINGDOM_S_LEVEL_UP': {
          if (w.kingdomOrphanSUsePenalty > 0) {
            const nextLv = p.resources.kingdomLv + 1;
            const canAlsoLevelAtE = p.hand.some(
              (c) =>
                !c.isMpCard &&
                cardHasFaction(c, 'Kingdom') &&
                (parseKingdomLevelCost(c.cost) ?? -1) >= nextLv
            );
            if (!canAlsoLevelAtE) return -45;
            const readyAtk = getReadyFrontAtkSum(state, actor);
            return readyAtk === 0 && p.resources.kingdomLv < 6 ? 34 : -8;
          }
          return 18;
        }
        case 'CHRONITES_L4_GS_SET_ASIDE':
        case 'ARENA_L1_GS_SIDELINE':
          return 32;
        case 'ARENA_D_SIDELINE': {
          const crowdCount = p.backSlots.filter((s) => isCrowdMember(s)).length;
          const crowdCap =
            matchup?.selfProfile.crowdBuildStyle === 'BLITZ_LOW'
              ? Math.max(2, Math.min(4, Math.round(w.arenaBlitzCrowdCap) + 1))
              : 4;
          return crowdCount < crowdCap && p.hand.length >= 3 ? 30 : -12;
        }
        case 'ARENA_D_HEADLINE':
          return 24;
        case 'SORCERERS_GR_DISCARD_3MP_DRAW_1': {
          const availMp = getHandMpCardsCount(p) + Math.max(0, getManaBatteryReserveHp(p) - 1);
          const earlyBoost = state.turnNumber <= 4 ? w.sorcerersEarlyDrawGreed * 3.0 : 0;
          return p.deck.length <= 3 ? -30 : availMp >= 4 ? 34 + earlyBoost : 14 + earlyBoost;
        }
        case 'GENE_GR_HAND_TO_HUSK': {
          const declared = getDeclaredFactionCount(p);
          const hasGenePayoff = p.hand.some(
            (c) => !c.isMpCard && parseCardCost(c, declared).geneAbsorb > 0
          );
          const handHusks = p.hand.filter((c) => c.faceState === 'HUSK').length;
          return hasGenePayoff && handHusks === 0 ? 18 : -25;
        }
        case 'GENE_L3_MOVE_ANY':
          return -25;
        default:
          return 18;
      }
    }

    case 'ACTIVATE_BOARD_ABILITY': {
      const found = findBoardInstance(state, action.instanceId);
      const eff = found?.instance.card.effects.toLowerCase() ?? '';
      if (action.abilityId.includes('shelter') && (found?.instance.shelteredIds.length ?? 0) > 0) {
        return -45;
      }
      if (eff.includes('bury this card') && eff.includes('reanimate') && found) {
        const maxHp = found.instance.card.hp ?? 1;
        const hasOther = p.discard.some(
          (c) =>
            !c.isMpCard &&
            isMinionCard(c) &&
            c.hp !== null &&
            c.hp <= maxHp &&
            c.id !== found.instance.card.id &&
            canReanimateCard(state, actor, c).legal
        );
        if (!hasOther) return -50;
      }
      // Guard against self-burying a core engine building (e.g., Immortal Mausoleum R Use)
      // when there are no other fodder/Living cards on our field
      if (found && eff.includes('bury 1 from your field')) {
        const otherOwn = [...p.frontSlots, ...p.backSlots].filter(
          (b) => b !== null && b.instanceId !== found.instance.instanceId && b.controller === actor
        );
        const hasLivingOrCheap = otherOwn.some(
          (b) => b!.card.hasLiving || b!.card.faceState === 'HUSK' || b!.card.faceState === 'DRONE'
        );
        if (otherOwn.length === 0) return -45;
        if (hasLivingOrCheap) return 38;
      }
      // Guard against pointless Sorcerer recursion loop when deck is healthy
      if (found && w.sorcerersCycleLoopPenalty > 0) {
        const prior = lookupCardPrior(genome, found.instance.card);
        if (prior && (prior.boardEngineBonus ?? 0) < 0 && p.deck.length > 10) {
          return -18;
        }
      }
      return 28;
    }

    case 'ACTIVATE_HAND_ABILITY':
    case 'ACTIVATE_OBLIVION_ABILITY':
    case 'ACTIVATE_DISCARD_ABILITY':
      return 24;

    default:
      return 0;
  }
}

function getActionDiversityKey(action: MatchAction): string {
  switch (action.type) {
    case 'PLAY_FROM_HAND':
      return `PLAY:${action.handIndex}:${action.row}:${action.playFutureSide ? 1 : 0}`;
    case 'ATTACH_MP_BATCH':
      return `ATTMP:${action.targetInstanceId}`;
    case 'DECLARE_ATTACK':
      return `ATK:${action.attackerInstanceId}`;
    case 'EXHAUST_CROWD_MEMBER':
      return `CROWD:${action.resource}`;
    case 'CONVERT_HAND_CARD_TO_MP':
      return `H2MP`;
    default:
      return `${action.type}:${'abilityId' in action ? action.abilityId : 'ruleId' in action ? action.ruleId : ''}`;
  }
}

function isBaselineAction(action: MatchAction): boolean {
  return (
    action.type === 'ADVANCE_PHASE' ||
    action.type === 'PASS_PRIORITY' ||
    action.type === 'PASS_GS_USE'
  );
}

interface ScoredCandidate {
  action: MatchAction;
  preScore: number;
  unstuckPenalty: number;
  tieBreak: number;
}

/**
 * Selects top-K diverse candidate actions while ALWAYS retaining the baseline
 * (`ADVANCE_PHASE` / `PASS_PRIORITY` / `PASS_GS_USE`) for comparison.
 */
function selectTopKCandidates(
  candidates: ScoredCandidate[],
  beamWidth: number
): ScoredCandidate[] {
  if (candidates.length <= beamWidth) return candidates;

  const sorted = [...candidates].sort(
    (a, b) =>
      b.preScore + b.unstuckPenalty - (a.preScore + a.unstuckPenalty) ||
      b.tieBreak - a.tieBreak
  );

  const selected: ScoredCandidate[] = [];
  const selectedSet = new Set<MatchAction>();

  // Always include baseline action(s) first so they are never pruned out
  for (const c of sorted) {
    if (isBaselineAction(c.action) && !selectedSet.has(c.action)) {
      selected.push(c);
      selectedSet.add(c.action);
    }
  }

  // Pass 1: diversity-capped (max 2 variants per diversity key)
  const keyCounts = new Map<string, number>();
  for (const c of sorted) {
    if (selected.length >= beamWidth) break;
    if (selectedSet.has(c.action)) continue;
    const key = getActionDiversityKey(c.action);
    const count = keyCounts.get(key) ?? 0;
    if (count >= 2) continue;
    keyCounts.set(key, count + 1);
    selected.push(c);
    selectedSet.add(c.action);
  }

  // Pass 2: fill any remaining beam slots with highest pre-scored remaining actions
  for (const c of sorted) {
    if (selected.length >= beamWidth) break;
    if (selectedSet.has(c.action)) continue;
    selected.push(c);
    selectedSet.add(c.action);
  }

  return selected;
}

/**
 * Safe `fastSim` real-engine rollout helper:
 * 1. Dispatches `action` on a `fastSim: true, history: []` state.
 * 2. Interleaves Prompt Macro-Resolution (up to `maxPromptSteps`) and Stack Resolution
 *    Preview (`PASS_PRIORITY` up to `maxStackSteps`) so plays, abilities, attacks, and
 *    replies are evaluated at their true post-resolution board state.
 * 3. When an inner prompt belongs to the opponent (`prompt.player !== actor`), selects the
 *    resolution that minimizes `actor`'s evaluation score.
 */
export function simulateAction(
  state: MatchState,
  action: MatchAction,
  actor: PlayerId,
  cardCatalog?: Map<string, CardDefinition>,
  options?: Pick<HybridBotOptions, 'maxPromptSteps' | 'maxStackSteps' | 'macroPromptBeam' | 'genome'> & {
    matchup?: MatchupContext;
  }
): SimulationRolloutResult {
  const genome = options?.genome ?? GUIDELINE_GENOME;
  const matchup = options?.matchup;
  const maxPromptSteps = options?.maxPromptSteps ?? genome.search.maxPromptSteps;
  const maxStackSteps = options?.maxStackSteps ?? genome.search.maxStackSteps;
  const macroPromptBeam = options?.macroPromptBeam ?? genome.search.macroPromptBeam;

  const simBase: MatchState =
    state.fastSim && state.history.length === 0
      ? state
      : { ...state, fastSim: true, history: [] };

  let next = dispatchMatchAction(simBase, action, cardCatalog);
  if (next.lastError !== null) {
    return { ok: false, state: next, promptSteps: 0, stackSteps: 0 };
  }

  let promptSteps = 0;
  let stackSteps = 0;

  while (next.stage !== 'GAME_OVER') {
    if (next.pendingPrompt) {
      if (promptSteps >= maxPromptSteps) break;
      promptSteps += 1;

      const { actor: pActor, actions: pActions } = getLegalActions(next, cardCatalog);
      if (!pActor || pActions.length === 0) break;

      const nonCancel = pActions.filter((a) => a.type !== 'CANCEL_COST_PROMPT');
      const pool = nonCancel.length > 0 ? nonCancel : pActions;

      if (pool.length === 1) {
        const stepped = dispatchMatchAction(next, pool[0], cardCatalog);
        if (stepped.lastError !== null) {
          return { ok: false, state: stepped, promptSteps, stackSteps };
        }
        next = stepped;
        continue;
      }

      const ranked = pool
        .map((a, idx) => ({
          action: a,
          score: preScorePromptAction(next, pActor, a, cardCatalog, genome, matchup),
          idx,
        }))
        .sort((a, b) => b.score - a.score || a.idx - b.idx);

      const promptKind = next.pendingPrompt.kind;
      const shouldRolloutInner =
        promptKind === 'CHOOSE_OPTION' ||
        promptKind === 'CHOOSE_TARGETS' ||
        (promptKind === 'CHOOSE_COST_CARDS' &&
          next.pendingPrompt.continuation.kind === 'PLAY_FROM_HAND_ABSORB');

      if (!shouldRolloutInner || macroPromptBeam <= 1) {
        const stepped = dispatchMatchAction(next, ranked[0].action, cardCatalog);
        if (stepped.lastError !== null) {
          return { ok: false, state: stepped, promptSteps, stackSteps };
        }
        next = stepped;
        continue;
      }

      const innerK = Math.min(macroPromptBeam, ranked.length);
      const isActorPrompt = pActor === actor;
      let bestState: MatchState | null = null;
      let bestVal = isActorPrompt ? -Infinity : Infinity;

      for (let i = 0; i < innerK; i++) {
        const probe = dispatchMatchAction(next, ranked[i].action, cardCatalog);
        if (probe.lastError !== null) continue;
        const val = evaluateState(probe, actor, genome, matchup);
        if (isActorPrompt ? val > bestVal : val < bestVal) {
          bestVal = val;
          bestState = probe;
        }
      }

      if (!bestState) {
        return { ok: false, state: next, promptSteps, stackSteps };
      }
      next = bestState;
      continue;
    }

    if (next.replyChain.active) {
      if (stackSteps >= maxStackSteps) break;
      stackSteps += 1;

      const passAct: MatchAction = {
        type: 'PASS_PRIORITY',
        player: next.priorityPlayer,
      };
      const stepped = dispatchMatchAction(next, passAct, cardCatalog);
      if (stepped.lastError !== null) {
        break;
      }
      next = stepped;
      continue;
    }

    break;
  }

  return { ok: true, state: next, promptSteps, stackSteps };
}

/**
 * Matchup-aware & genome-driven Mulligan selector obeying docs/AI_GUIDELINES.md:
 * - Slow vs Fast: keep early blockers, stall tools, healing.
 * - Fast deck: maximize T1-T2 threats & curve.
 * - Slow vs Slow: maximize ramp, draw engines, late-game value.
 * - Faction specifics: Kingdom T1-3 level curve, Machines Jumpstart/Collector/Repair Spire/Drones,
 *   Sorcerers Mana Battery/Overload/draw, Reanimators Living + core engine, Chronites draw/engine.
 */
function chooseMulliganAction(
  state: MatchState,
  legalActions: MatchAction[],
  actor: PlayerId,
  rng: () => number,
  genome: BotGenome,
  matchup: MatchupContext
): MatchAction {
  const p = state.players[actor];
  const declared = getDeclaredFactionCount(p);
  const w = genome.weights;

  const isKingdomCore = p.loyalty.Kingdom >= 2;
  const isMachinesCore = p.loyalty.Machines >= 2;
  const isSorcerersCore = p.loyalty.Sorcerers >= 2;
  const isReanimatorsCore = p.loyalty.Reanimators >= 2;

  let best = legalActions[0];
  let bestScore = -Infinity;

  for (const action of legalActions) {
    if (action.type !== 'SUBMIT_MULLIGAN') continue;
    const kept = p.hand.filter((_, i) => !action.handIndices.includes(i));
    let score = (rng() - 0.5) * 0.05;
    let earlyPlays = 0;
    let deadHigh = 0;
    let engines = 0;
    let hasLv1Kingdom = false;
    let hasLv2Kingdom = false;
    let hasLv3Kingdom = false;
    let blockerCount = 0;
    let fastThreatCount = 0;
    let priorScore = 0;

    for (const c of kept) {
      if (c.faceState === 'VOID') {
        deadHigh += 1;
        continue;
      }
      const parsed = parseCardCost(c, declared);
      const costEst = estimateMultiResourceCost(c, declared);
      const eff = c.effects.toLowerCase();
      const prior = lookupCardPrior(genome, c);

      if (prior?.mulliganPriority) {
        priorScore += prior.mulliganPriority;
      }
      if (cardHasInstantSelfLossRisk(c, genome) && w.altarLossAvoidance > 0) {
        deadHigh += 1;
      }

      if (parsed.kingdomLv !== null) {
        if (parsed.kingdomLv <= 1) hasLv1Kingdom = true;
        if (parsed.kingdomLv === 2) hasLv2Kingdom = true;
        if (parsed.kingdomLv === 3) hasLv3Kingdom = true;
        if (parsed.kingdomLv <= 2) earlyPlays += 1;
        else if (parsed.kingdomLv >= 4) deadHigh += 1;
      } else if (costEst <= 2.2) {
        earlyPlays += 1;
      } else if (costEst >= 4.5) {
        deadHigh += 1;
      }

      const isEarlyMinion = isMinionCard(c) && (parsed.kingdomLv !== null ? parsed.kingdomLv <= 2 : costEst <= 2.5);
      if (isEarlyMinion) {
        if ((c.hp ?? 0) >= 2 || c.region === 'Front' || c.region === 'Any') blockerCount += 1;
        if ((c.atk ?? 0) >= 1 && c.region !== 'Back') fastThreatCount += 1;
      }

      if (
        eff.includes('draw') ||
        eff.includes('material') ||
        eff.includes('power') ||
        eff.includes('crowd') ||
        eff.includes('mana battery') ||
        eff.includes('mp') ||
        eff.includes('drone') ||
        eff.includes('initialize') ||
        eff.includes('herald')
      ) {
        engines += 1;
      }

      // Faction-specific Mulligan nudges
      if (isMachinesCore && (eff.includes('drone') || eff.includes('initialize'))) {
        priorScore += 3.5;
      }
      if (isSorcerersCore && eff.includes('draw')) {
        priorScore += 3.0;
      }
      if (isReanimatorsCore) {
        if (c.hasLiving) priorScore += 3.5;
        if (isCantPlayFromHandCard(c)) priorScore += 1.5; // great Bury fodder early!
      }

      // Matchup posture adjustments
      if (matchup.posture === 'SLOW_VS_FAST') {
        if (cardHasPlayerHealingText(c) || eff.includes('prevent') || eff.includes('deal ')) {
          priorScore += 3.5;
        }
      } else if (matchup.posture === 'SLOW_VS_SLOW') {
        if (getCardScript(c)?.phaseAuto || eff.includes('draw ') || eff.includes('material')) {
          priorScore += 2.5;
        }
      }
    }

    // Kingdom T1-T3 curve consistency bonus
    if (isKingdomCore && w.kingdomEarlyLevelBonus > 0) {
      if (hasLv1Kingdom && hasLv2Kingdom) priorScore += 7.5;
      else if (hasLv2Kingdom && hasLv3Kingdom) priorScore += 5.5; // Even Kingdom S(Use) -> LV2 -> LV3!
      else if (hasLv1Kingdom || hasLv2Kingdom) priorScore += 2.5;
    }

    // Matchup-driven posture scoring
    let postureScore = 0;
    if (matchup.posture === 'SLOW_VS_FAST') {
      postureScore += blockerCount * 4.5 + earlyPlays * 1.5;
    } else if (
      matchup.posture === 'FAST_VS_SLOW' ||
      matchup.posture === 'FAST_VS_FAST' ||
      matchup.selfProfile.archetype === 'BLITZ_AGRO'
    ) {
      postureScore += fastThreatCount * 5.0 - deadHigh * 2.5;
    } else {
      // SLOW_VS_SLOW: reward engines & value
      postureScore += engines * 2.5;
    }

    score +=
      earlyPlays * w.mulliganCurveWeight +
      engines * w.mulliganEngineWeight +
      priorScore +
      postureScore -
      deadHigh * w.mulliganDeadHighPenalty -
      action.handIndices.length * 0.35;

    if (score > bestScore) {
      bestScore = score;
      best = action;
    }
  }

  return best;
}

function getReadyFrontAtkSum(state: MatchState, playerId: PlayerId): number {
  let sum = 0;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    for (let i = 0; i < bp.frontSlots.length; i++) {
      const inst = bp.frontSlots[i];
      if (!inst || inst.controller !== playerId || inst.exhausted) continue;
      if (inst.customFlags?.lockedAttackThisTurn) continue;
      const atk = getEffectiveBoardAtk(state, playerId, inst) ?? 0;
      if (atk > 0) sum += atk;
    }
  }
  return sum;
}

/**
 * Parameterized Hybrid AI (Stage 1 Bot Lab):
 * Fast 0-ply action prioritizer (top-K beam) + real-engine `fastSim` 1-ply rollout
 * with Prompt Macro-Resolver, Stack Resolution Preview, Matchup-aware Reply Chain Lookahead,
 * Genome-parameterized global + 8-faction state evaluation, and universal state-hash anti-loop guard.
 */
export function createHybridBot(options: HybridBotOptions = {}): SimBot {
  const genome = options.genome ?? GUIDELINE_GENOME;
  const name = options.name ?? 'hybrid';
  const beamWidth = options.beamWidth ?? genome.search.beamWidth;
  const promptBeamWidth = options.promptBeamWidth ?? genome.search.promptBeamWidth;
  const rolloutBaseOpts = {
    maxPromptSteps: options.maxPromptSteps ?? genome.search.maxPromptSteps,
    maxStackSteps: options.maxStackSteps ?? genome.search.maxStackSteps,
    macroPromptBeam: options.macroPromptBeam ?? genome.search.macroPromptBeam,
    genome,
  };

  const unstuck = createUnstuckGuard(64);

  return {
    name,
    chooseAction(state, legalActions, actor, rng, cardCatalog) {
      unstuck.syncMatch(state);

      if (legalActions.length === 1) {
        return legalActions[0];
      }

      const matchup = computeMatchupContext(state, actor);

      // 1. Matchup-aware Mulligan
      if (state.stage === 'MULLIGAN') {
        return chooseMulliganAction(state, legalActions, actor, rng, genome, matchup);
      }

      // 2. Apply anti-loop filtering for main turn / prompt actions
      const candidatePool = unstuck.filterLoopingActions(state, actor, legalActions);
      if (candidatePool.length === 1) {
        unstuck.recordAction(state, actor, candidatePool[0]);
        return candidatePool[0];
      }

      const isPrompt = Boolean(state.pendingPrompt);
      const isReply = !isPrompt && state.replyChain.active;
      const isGsUse = !isPrompt && !isReply && state.stage === 'GS_USE';
      const activeBeam = isPrompt || isReply ? promptBeamWidth : beamWidth;

      // 3. Fast 0-ply pre-scoring & diverse top-K selection
      const scoredPool: ScoredCandidate[] = candidatePool.map((action) => ({
        action,
        preScore: preScoreAction(state, actor, action, cardCatalog, genome, matchup),
        unstuckPenalty: unstuck.getActionPenalty(state, actor, action),
        tieBreak: (rng() - 0.5) * 0.005,
      }));

      const topK = selectTopKCandidates(scoredPool, activeBeam);

      // 4. Real-engine 1-ply rollout evaluation
      const baselineScore = evaluateState(state, actor, genome, matchup);
      const baselineFp = !isPrompt && !isReply ? computeBoardFingerprint(state) : '';
      const baselineHandLen = state.players[actor].hand.length;
      const preReadyFrontAtk =
        !isPrompt && !isReply && state.phase === 'G' && state.activePlayer === actor
          ? getReadyFrontAtkSum(state, actor)
          : 0;
      const hasNonCancelPromptOption =
        isPrompt && candidatePool.some((a) => a.type !== 'CANCEL_COST_PROMPT');

      const rolloutOpts = { ...rolloutBaseOpts, matchup };
      const underReplyThreat =
        isReply &&
        (matchup.posture === 'SLOW_VS_FAST' ||
          state.players[actor].life <= matchup.dangerHpThreshold);
      const replyPassBias =
        genome.weights.replyGreedWeight > 0
          ? underReplyThreat
            ? -0.15
            : 0.15 + 0.55 * genome.weights.replyGreedWeight
          : 0.15;

      let bestAction = topK[0].action;
      let bestScore = -Infinity;

      for (let i = 0; i < topK.length; i++) {
        const cand = topK[i];
        const act = cand.action;
        let evalScore: number;

        // Avoid phase-boundary horizon distortion (free S->D draw or E->Opponent turn drop)
        if (!isPrompt && !isReply && (act.type === 'ADVANCE_PHASE' || act.type === 'PASS_GS_USE')) {
          evalScore = baselineScore + 0.15 + cand.tieBreak;
        } else {
          const rollout = simulateAction(state, act, actor, cardCatalog, rolloutOpts);
          if (!rollout.ok) {
            evalScore = -99999;
          } else {
            evalScore = evaluateState(rollout.state, actor, genome, matchup);

            // Reanimators self-reshuffle wipe guard: discourage gratuitous voluntary actions
            // that wipe a stacked Reanimator Discard (>= 8) back into the Deck without paralyzing draw/win lines.
            if (
              genome.weights.reanimatorsReshuffleRiskPenalty > 0 &&
              rollout.state.stage !== 'GAME_OVER'
            ) {
              const prevP = state.players[actor];
              const nextP = rollout.state.players[actor];
              if (
                prevP.discard.length >= 8 &&
                prevP.deck.length <= 2 &&
                nextP.deck.length >= prevP.deck.length + 5 &&
                nextP.discard.length <= prevP.discard.length - 6
              ) {
                evalScore -= genome.weights.reanimatorsReshuffleRiskPenalty * 0.45;
              }
            }

            // Matchup-aware Reply Chain inertia (prompt under fast threat, greed otherwise)
            if (isReply && act.type === 'PASS_PRIORITY') {
              evalScore += replyPassBias;
            }

            // Anti-oscillation penalty for CANCEL_COST_PROMPT when real payments exist
            if (isPrompt && act.type === 'CANCEL_COST_PROMPT' && hasNonCancelPromptOption) {
              evalScore -= 4.5;
            }

            // Main-turn guards (phase skip & true no-op detection)
            if (!isPrompt && !isReply && !isGsUse && rollout.state.stage !== 'GAME_OVER') {
              if (
                state.phase === 'G' &&
                rollout.state.phase === 'R' &&
                preReadyFrontAtk > 0
              ) {
                // Penalize accidentally skipping our own Combat phase when we have ready attackers
                evalScore -= preReadyFrontAtk * 3.5;
              }
              if (
                rollout.state.phase === state.phase &&
                rollout.state.activePlayer === state.activePlayer &&
                rollout.state.players[actor].hand.length === baselineHandLen &&
                computeBoardFingerprint(rollout.state) === baselineFp
              ) {
                evalScore -= 2.0;
              }
            }

            // Tiny tie-breaker from preScore + anti-loop penalty + deterministic rng jitter
            evalScore += cand.preScore * 0.001 + cand.unstuckPenalty + cand.tieBreak;
          }
        }

        if (evalScore > bestScore) {
          bestScore = evalScore;
          bestAction = act;
        }
      }

      unstuck.recordAction(state, actor, bestAction);
      return bestAction;
    },
  };
}

export const hybridBot: SimBot = createHybridBot({ genome: GUIDELINE_GENOME });
