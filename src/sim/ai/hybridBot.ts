import { isCrowdMember } from '../../engine/arena';
import { getCardScript } from '../../engine/cards';
import { hasFactionAccess } from '../../engine/factionAccess';
import {
  cardHasFaction,
  getEffectivePlayCost,
  getEndPhaseHandLimit,
  getHandMpCardsCount,
  getManaBatteryReserveHp,
  isBuildingCard,
  isMinionCard,
  isSpellCard,
  parseCardCost,
  parseKingdomLevelCost,
} from '../../engine/factions';
import { getAbsorbableUnitCountForInstance } from '../../engine/geneHunters';
import {
  getRemainingStoreCapacity,
  getTotalAvailableMachinePower,
} from '../../engine/machines';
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
  computeDeckSurvivalStatus,
  computeHandCardValue,
  estimateMultiResourceCost,
  evaluateState,
} from './evaluateState';
import { isCantPlayFromHandCard } from './factions';
import {
  GUIDELINE_GENOME,
  lookupCardPrior,
  resolveEffectiveGenome,
  type BotGenome,
} from './genome';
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
  /** Number of top ply-1 branches expanded to ply-2 in main-turn sequencing (defaults to genome.search.turnSeqBeam ?? 3) */
  turnSeqBeam?: number;
  /** Number of top ply-2 follow-up actions simulated per expanded branch (defaults to genome.search.ply2Beam ?? 2) */
  ply2Beam?: number;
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
    case 'MILL_TO_OBLIVION':
    case 'OBLITERATE_HAND_CARD':
    case 'STEAL_HAND_CARD_AS_MP':
    case 'VOID_ANCHOR_AURA':
    case 'SIDELINE_TARGET':
      return true;
    case 'MODIFY_TARGET_ATK':
      return op.delta < 0;
    case 'MODIFY_DUR':
      return op.delta < 0;
    default: {
      const name =
        op.op === 'FACTION_CUSTOM'
          ? `${op.handlerId} ${op.label ?? ''}`.toUpperCase()
          : op.op.toUpperCase();
      if (name.includes('ABSORB_SELF') || name.includes('OWN_')) {
        return false;
      }
      return (
        name.includes('DAMAGE') ||
        name.includes('DESTROY') ||
        name.includes('OBLITERATE') ||
        name.includes('EXHAUST') ||
        name.includes('LOCK') ||
        name.includes('STEAL') ||
        name.includes('SAP') ||
        name.includes('BANISH') ||
        name.includes('DRAIN') ||
        name.includes('MILL') ||
        name.includes('VOID_ANCHOR') ||
        name.includes('SIDELINE_TARGET') ||
        name.includes('FORCE_DISCARD') ||
        name.includes('ABSORB') ||
        name.includes('INFECT') ||
        name.includes('PLAGUE') ||
        name.includes('WEAKEN')
      );
    }
  }
}

/**
 * Computes the optimal attached MP count for a Sorcerers card:
 * - Drain X cards want up to max(X) attached MP (e.g. Sap Mana = 2, Mana Destruction = 4), not blind 6 MP.
 * - MP-scaling cards ("each MP" / "attached MP") scale up to 5 MP.
 * - Sorcerers Minions & Buildings require >= 1 attached MP to stay Active; non-Drain Spells (like Overload)
 *   are already Active at 0 attached MP and should not trap spare Hand MP.
 */
function getDesiredSorcererAttachCount(card: CardDefinition): number {
  const eff = (card.effects ?? '').toLowerCase();
  const drainNums = Array.from(eff.matchAll(/drain\s+(?:up\s+to\s+)?(\d+)/gi)).map((m) =>
    parseInt(m[1], 10)
  );
  if (eff.includes('attached mp') || eff.includes('mp attached') || eff.includes('each mp')) {
    return Math.max(5, ...drainNums);
  }
  if (drainNums.length > 0) {
    return Math.max(...drainNums);
  }
  if (
    cardHasFaction(card, 'Sorcerers') &&
    (isMinionCard(card) || isBuildingCard(card)) &&
    !eff.includes('paying an mp cost') &&
    !eff.includes('without mp') &&
    !eff.includes('active without')
  ) {
    return 1;
  }
  return 0;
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
  // Dormant 0-MP indestructible-while-powered constructs (e.g. Immortal Construct at 0/2) are
  // temporarily vulnerable before their controller re-attaches MP — recognize their latent threat!
  const effLower = inst.card.effects.toLowerCase();
  const dormantConstructThreat =
    isBoardCardInactive(inst) &&
    inst.attachedMp.length === 0 &&
    hp > 0 &&
    effLower.includes('prevent') &&
    effLower.includes('drain')
      ? 9.0
      : 0;
  return (
    2 +
    atk * 2.2 +
    hp * 1.2 +
    inst.attachedMp.length * 1.2 +
    abilityBonus +
    priorBonus +
    dormantConstructThreat
  );
}

function preScorePromptCandidate(
  state: MatchState,
  actor: PlayerId,
  cand: PromptCandidate,
  harmful: boolean,
  genome: BotGenome,
  matchup?: MatchupContext,
  options?: {
    isOwnFieldBury?: boolean;
    isOwnExhaustCost?: boolean;
    isOwnFieldAttachCost?: boolean;
    isGsReanimatorDiscard?: boolean;
    isOwnSacrificeForHpDamage?: boolean;
    isEncoreSidelineStep?: boolean;
    isEncoreHeadlineStep?: boolean;
    sourceInstanceId?: string | null;
  }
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
    // Own-field attach/scoop cost (e.g., Whirling Golem G/R Use "Attach up to 5 cards on your field"):
    // Never cannibalize active minions/buildings/engines; only siphon genuinely spare attached MP
    // or cheap/expiring tokens when the host actually needs burst ammo!
    if (options?.isOwnFieldAttachCost) {
      const hostInst = options.sourceInstanceId
        ? findBoardInstance(state, options.sourceInstanceId)?.instance
        : undefined;
      const hostNeedsAmmo = (hostInst?.attachedMp.length ?? 0) < 2;
      if (ref.instanceId.startsWith('field-att-mp:')) {
        const [, mpHostId] = ref.instanceId.split(':');
        const mpHost = mpHostId ? findBoardInstance(state, mpHostId)?.instance : undefined;
        if (!mpHost) return -10;
        const desiredOnHost = Math.max(1, getDesiredSorcererAttachCount(mpHost.card));
        if (mpHost.attachedMp.length > desiredOnHost && hostNeedsAmmo) {
          return 6;
        }
        return mpHost.attachedMp.length <= 1 ? -28 : -10;
      }
      if (ref.instanceId.startsWith('field-att-abs:') || ref.instanceId.startsWith('field-att-act:')) {
        return -14;
      }
      const foundOwn = findBoardInstance(state, ref.instanceId);
      if (!foundOwn) return -10;
      const ownInst = foundOwn.instance;
      if (options.sourceInstanceId && ref.instanceId === options.sourceInstanceId) return -80;
      const ownThreat = quickBoardThreat(state, foundOwn.playerId, ref.instanceId, genome);
      const isExpendableToken =
        ownInst.card.faceState === 'HUSK' ||
        ownInst.card.faceState === 'DRONE' ||
        (ownInst.currentDur !== null && ownInst.currentDur <= 1 && (getEffectiveBoardAtk(state, actor, ownInst) ?? 0) === 0);
      if (isExpendableToken && hostNeedsAmmo) {
        return 5;
      }
      if (isBoardCardInactive(ownInst) && getDesiredSorcererAttachCount(ownInst.card) <= 1 && hostNeedsAmmo) {
        return 3;
      }
      return -14 - ownThreat * 2.2;
    }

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

    // Own-minion sacrifice to deal damage scaling with sacrificed HP (e.g., Creature Launcher):
    // Maximize HP while preserving high-ATK attackers and scripted board engines (launch 0/6 fodder first!).
    if (options?.isOwnSacrificeForHpDamage && !isEnemy) {
      const myHp = getEffectiveBoardHp(inst) ?? 0;
      const myAtk = getEffectiveBoardAtk(state, actor, inst) ?? 0;
      const script = getCardScript(inst.card);
      const abilVal = (script?.abilities?.length ?? 0) * 1.8 + (script?.phaseAuto ? 2.2 : 0);
      const prior = lookupCardPrior(genome, inst.card);
      const priorVal = Math.max(0, prior?.boardEngineBonus ?? 0);
      return myHp * 5.2 - myAtk * 4.5 - (abilVal + priorVal) * 3.5;
    }

    // Encore extra-Combat sequencing:
    // Step 1 (Sideline): if we have >=2 Front cards, sidelining our weakest excess Front card drops us toward 1 solo Front;
    // if we already have <=1 Front card, sideline the opponent's Front blocker so our solo attacker swings unblocked!
    if (options?.isEncoreSidelineStep) {
      const ownFrontCount = state.players[actor].frontSlots.filter(Boolean).length;
      if (ownFrontCount >= 2) {
        if (!isEnemy) {
          return 32 - threat; // sideline weakest friendly Front so strongest stays solo!
        }
        return 10 + threat * 0.5;
      }
      return isEnemy ? 35 + threat : -65 - threat;
    }

    // Step 2 (Headline): Encore triggers extra Combat ONLY when `ownFrontCount === 1` after Headlining!
    // - If `ownFrontCount === 1` already, Headline an ENEMY fragile Back engine into their Front (keeps `ownFrontCount === 1`!).
    // - If `ownFrontCount === 0`, Headline our strongest friendly Back fighter into Front (`ownFrontCount -> 1`!).
    if (options?.isEncoreHeadlineStep) {
      const ownFrontCount = state.players[actor].frontSlots.filter(Boolean).length;
      if (ownFrontCount === 1) {
        if (isEnemy) {
          const enemyAtk = getEffectiveBoardAtk(state, opp, inst) ?? 0;
          return 36 - enemyAtk * 3 + threat * 0.4;
        }
        return -45; // Headlining a 2nd friendly card would break the solo-Front extra Combat condition!
      }
      if (ownFrontCount === 0 && !isEnemy) {
        const myAtk = getEffectiveBoardAtk(state, actor, inst) ?? 0;
        return 30 + myAtk * 6 + threat * 0.5;
      }
    }

    // Machines L2 G (Use): Exhaust own minion for +1 Power — strongly prefer lowest-ATK / 1/1 Drone!
    if (options?.isOwnExhaustCost && !isEnemy) {
      const myAtk = getEffectiveBoardAtk(state, actor, inst) ?? 0;
      const isDrone = inst.card.faceState === 'DRONE';
      return 32 - myAtk * 6 - threat * 0.75 + (isDrone ? 10 : 0);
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
    let baseScore =
      15 - computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 2.5;
    // Reanimators [L2] GS (Auto): Discard 1 from hand is a normal Discard (not a Bury!),
    // so Living does NOT draw here — preserve Living cards in hand for Turn 1 Bury costs,
    // while eagerly pitching "Can't be played from hand" fatties, (Dis) cards, or non-Living reanimate targets!
    if (options?.isGsReanimatorDiscard) {
      const eff = (card.effects ?? '').toLowerCase();
      if (isCantPlayFromHandCard(card)) baseScore += 24;
      if (eff.includes('(dis)')) baseScore += 14;
      if (isMinionCard(card) && !card.hasLiving && (card.atk ?? 0) + (card.hp ?? 0) >= 6) {
        baseScore += 10;
      }
      if (card.hasLiving) {
        baseScore -= 10;
      }
    }
    return baseScore;
  }

  if (ref.kind === 'DECK_INDEX') {
    const card = state.players[actor].deck[ref.index];
    if (!card) return 0;
    const prior = lookupCardPrior(genome, card);
    const engineBoost = (prior?.mulliganPriority ?? 0) * 1.2 + (prior?.boardEngineBonus ?? 0) * 1.5;
    return computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 3 + engineBoost;
  }

  if (ref.kind === 'DISCARD_INDEX') {
    const card = state.players[ref.owner].discard[ref.index];
    if (!card) return 0;
    if (card.isMpCard) return harmful ? 12 : -5;
    return (
      computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 3 +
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
      computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 3 +
      (prior?.boardEngineBonus ?? 0) * 2.0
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
      if (c) discardedVal += computeHandCardValue(c, state, actor, genome, matchup?.selfWinPlan);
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

    // Machines L2 D (Use): strongly prefer creating a Drone over hoarding excess Material,
    // UNLESS popping top-of-deck into a Drone would endanger upcoming Draw-phase survival!
    if (prompt.title.toLowerCase().includes('machines')) {
      if (lbl.includes('as drone')) {
        const survival = computeDeckSurvivalStatus(state, actor);
        if (survival.totalMatchCards >= 6 && survival.turnsUntilDeckOut <= 1) {
          return -55;
        }
        if (w.machinesMaterialHoardPenalty > 0) {
          const boardFrontAndDrones =
            p.frontSlots.filter((s) => s !== null && !isBoardCardInactive(s)).length +
            p.backSlots.filter((s) => s !== null && s.card.faceState === 'DRONE').length;
          return p.resources.machineMaterial >= 4 || boardFrontAndDrones <= 1 ? 38 : 24;
        }
      }
      if (
        w.machinesMaterialHoardPenalty > 0 &&
        lbl.includes('+1 material') &&
        p.resources.machineMaterial >= 5
      ) {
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

    const isOwnExhaustCost =
      prompt.activeOp.op === 'FACTION_CUSTOM' &&
      prompt.activeOp.handlerId === 'mc_rule_g_exhaust_for_power';
    const isOwnFieldAttachCost = prompt.activeOp.op === 'ATTACH_OWN_BOARD_CARDS_TO_SELF';
    const isGsReanimatorDiscard = prompt.activeOp.op === 'GS_REANIMATORS_DISCARD_HAND';
    const titleLower = prompt.title.toLowerCase();
    const descLower = prompt.description.toLowerCase();
    const isOwnSacrificeForHpDamage =
      titleLower.includes('to launch') ||
      (descLower.includes('destroy') && descLower.includes('its hp'));
    const hasEncoreFinish = prompt.remainingOps.some((op) => op.op === 'ENCORE_CHANT_FINISH');
    const isEncoreSidelineStep = hasEncoreFinish && prompt.activeOp.op === 'SIDELINE_TARGET';
    const isEncoreHeadlineStep = hasEncoreFinish && prompt.activeOp.op === 'HEADLINE_TARGET';

    let sum = 0;
    for (const id of ids) {
      const cand = prompt.candidates.find((c) => c.id === id);
      if (!cand) continue;
      sum += preScorePromptCandidate(state, actor, cand, harmful, genome, matchup, {
        isOwnFieldBury,
        isOwnExhaustCost,
        isOwnFieldAttachCost,
        isGsReanimatorDiscard,
        isOwnSacrificeForHpDamage,
        isEncoreSidelineStep,
        isEncoreHeadlineStep,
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
          costPenalty +=
            computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 2.5 +
            fodderBonus;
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
          const isUnpoweredInactive =
            prompt.continuation.kind === 'PLAY_FROM_HAND_ABSORB' &&
            isBoardCardInactive(found.instance) &&
            getDesiredSorcererAttachCount(found.instance.card) <= 1;
          const blindAbsorbExtra =
            prompt.continuation.kind === 'PLAY_FROM_HAND_ABSORB' &&
            !isHusk &&
            !isDrone &&
            !isUnpoweredInactive
              ? w.geneBlindAbsorbPenalty * 0.8
              : 0;
          costPenalty += isHusk
            ? 0.5
            : isUnpoweredInactive
              ? 1.2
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
      // Multi-attacker / multi-Drone gang-up chip setup: keep in top-K beam whenever our combined
      // ready attackers have enough total ATK to finish off `tgtFound` this Combat phase!
      if (myAtk > 0 && tgtHp > 0) {
        const totalReadyAtk = getReadyFrontAtkSum(state, actor);
        if (totalReadyAtk >= tgtHp) {
          const isDrone = atkFound?.instance.card.faceState === 'DRONE';
          return (isDrone ? 28 : 20) + tgtThreat * 1.35 - myHp * 1.4;
        }
      }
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

      const hasActiveTextlessEngine = [...p.frontSlots, ...p.backSlots].some(
        (b) =>
          b !== null &&
          !isBoardCardInactive(b) &&
          !b.effectsDisabled &&
          (b.card.effects.toLowerCase().includes('no effect text') ||
            b.card.effects.toLowerCase().includes('without effect text') ||
            b.card.effects.toLowerCase().includes('textless'))
      );

      // Purity token mode (`asPurityToken: true`): plays into Front as a free blank 1/1 textless token!
      // - Eagerly convert unplayable `VOID` cards (or off-faction L2+ cards we lack Loyalty to cast normally)
      //   into free 1/1 Purity tokens (or 3/1 cantrips when a textless-card engine like Keep is active!).
      // - NEVER waste a real castable L2+ engine/bomb from our declared factions (like Keep itself!) as a blank 1/1!
      if (action.asPurityToken) {
        const textlessSynergy = hasActiveTextlessEngine ? 16 : 0;
        if (baseCard.faceState === 'VOID') {
          return 34 + textlessSynergy;
        }
        const reqLoyalty = card.l0Override ? 0 : (card.loyaltyLevel ?? 0);
        const canCastNormally =
          card.faction === 'Zal' ||
          reqLoyalty === 0 ||
          hasFactionAccess(p, card.faction, reqLoyalty, undefined, state);
        if (!canCastNormally) {
          return 30 + textlessSynergy;
        }
        return -38;
      }

      const declaredCount = getDeclaredFactionCount(p);
      const costNum = estimateMultiResourceCost(card, declaredCount);
      const atk = card.atk ?? 0;
      const hp = card.hp ?? 0;
      let score = 26 + atk * 4 + hp * 2.5 + costNum * 2.2;
      if (action.row === 'front' && card.region !== 'Any') score += 6;
      if (hasActiveTextlessEngine && (!card.effects || card.effects.trim().length === 0)) {
        score += 16;
      }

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

      // Universal Any-row placement discipline:
      // - Scaling/battle attackers (Ultimate Lifeform, Assimilating Amoeba, ATK scalers), Husks, & >=2 ATK fighters -> FRONT!
      // - 0-ATK Buildings (Zal Home, Roaming Researcher), 0-ATK Spells (Seal, Stall, Acquire, Replicating Slimalgae),
      //   & 0-ATK utility Minions (Zal Mystic, Gene Converter) -> BACK so Front stays open for real attackers!
      if (card.region === 'Any') {
        const isScalingOrBattleAttacker =
          eff.includes('absorb all cards') ||
          eff.includes('if this card battles') ||
          /gain\s+\d+\s+atk/i.test(eff);
        if (isScalingOrBattleAttacker) {
          score += action.row === 'front' ? 26 : -30;
        } else if (card.faceState === 'HUSK') {
          score += action.row === 'front' ? 10 : -4;
        } else if (atk >= 2) {
          score += action.row === 'front' ? 10 : -6;
        } else if (
          atk === 0 &&
          hp < 5 &&
          (isBuildingCard(card) || isSpellCard(card) || isMinionCard(card))
        ) {
          score += action.row === 'back' ? 14 : -14;
        } else if (
          w.geneBackEnginePlacementBonus > 0 &&
          atk <= 1 &&
          (eff.includes('draw ') || eff.includes('convert') || eff.includes('search'))
        ) {
          score += action.row === 'back' ? 12 : -10;
        } else if (action.row === 'front') {
          score += 5;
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

      // Sorcerers MP-attach alignment:
      // Sorcerers Minions/Buildings need >= 1 attached MP to stay Active, Drain X cards cap at X MP
      // without starving Sorcerers L3+'s 3-MP permanent draw floor, and non-Drain Spells don't waste MP.
      const desiredAttach = getDesiredSorcererAttachCount(card);
      const attachedLen = action.attachMpHandIndices?.length ?? 0;
      if (desiredAttach > 0) {
        if (attachedLen === 0) {
          score -= 10; // Entering Inactive (0 MP) bricks Overload / Drain spells & minions!
        } else if (attachedLen <= desiredAttach) {
          score += 10 + attachedLen * 4.5;
        } else {
          score += 10 + desiredAttach * 4.5 - (attachedLen - desiredAttach) * 6;
        }
        if (attachedLen > 0 && hasFactionAccess(p, 'Sorcerers', 3, undefined, state)) {
          const mpCost = parseCardCost(card, declaredCount).sorcererMp;
          const handMpNow = getHandMpCardsCount(p);
          const discMpNow = p.discard.filter((c) => c.isMpCard).length;
          const safeBatNow = Math.max(0, getManaBatteryReserveHp(p) - 1);
          const remFaceup = p.hand.filter((c, idx) => idx !== action.handIndex && !c.isMpCard).length;
          const remRecoverableMp = handMpNow + discMpNow + safeBatNow - attachedLen;
          // Note: paid `mpCost` goes to Discard as MP (recoverable next D phase), while `attachedLen` stays trapped on board!
          void mpCost;
          if (remFaceup === 0 && remRecoverableMp < 3 && p.deck.length > 0 && !eff.includes('draw ')) {
            score -= 22;
          }
        }
      } else if (attachedLen > 0) {
        score -= attachedLen * 5;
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
      const val = computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan);
      const prior = lookupCardPrior(genome, card);
      // Protect core Sorcerer engines & unique win-cons unless duplicate
      const baseId = (card.originalFace ?? card).id;
      const isKeyWinCon = Boolean(matchup?.selfWinPlan?.winConCardIds.has(baseId));
      if (((prior && (prior.handKeepBonus ?? 0) >= 2.8) || isKeyWinCon) && handMp >= 1) {
        const dup = p.hand.filter((c) => !c.isMpCard && (c.originalFace ?? c).id === baseId).length > 1;
        if (!dup) return -18;
      }
      return handMp < 6 ? 26 - val * 3 : -15;
    }

    case 'ATTACH_MP_BATCH': {
      const found = findBoardInstance(state, action.targetInstanceId);
      if (!found || found.instance.attachedMp.length > 0) return -15;
      const c = found.instance.card;
      const desired = getDesiredSorcererAttachCount(c);
      const len = action.handIndices.length;
      if (desired <= 0) return -8;
      if (hasFactionAccess(p, 'Sorcerers', 3, undefined, state)) {
        const handMpNow = getHandMpCardsCount(p);
        const discMpNow = p.discard.filter((card) => card.isMpCard).length;
        const safeBatNow = Math.max(0, getManaBatteryReserveHp(p) - 1);
        const faceupNow = p.hand.filter((card) => !card.isMpCard).length;
        if (
          faceupNow === 0 &&
          handMpNow + discMpNow + safeBatNow - len < 3 &&
          p.deck.length > 0 &&
          !c.effects.toLowerCase().includes('draw ')
        ) {
          return -20;
        }
      }
      if (len <= desired) return 24 + len * 4;
      return 24 + desired * 4 - (len - desired) * 6;
    }

    case 'CONVERT_BOARD_CARD_TO_MP': {
      const found = findBoardInstance(state, action.instanceId);
      if (!found) return -20;
      const inst = found.instance;
      // Unbrick Sorcerers L3+ when draw-locked (< 3 recoverable MP & 0 non-MP hand cards) or recycling an Inactive 0-MP spell!
      const isSorcL3 = hasFactionAccess(p, 'Sorcerers', 3, undefined, state);
      const handMp = getHandMpCardsCount(p);
      const discMp = p.discard.filter((c) => c.isMpCard).length;
      const safeBat = Math.max(0, getManaBatteryReserveHp(p) - 1);
      const faceupNow = p.hand.filter((c) => !c.isMpCard).length;
      if (isBoardCardInactive(inst)) {
        // Don't convert a dormant high-ceiling MP construct if we have Hand MP ready to re-attach!
        if (getDesiredSorcererAttachCount(inst.card) >= 3 && handMp >= 1 && !(isSorcL3 && handMp + discMp + safeBat < 3)) {
          return -12;
        }
        return isSorcL3 && handMp + discMp + safeBat < 3 ? 32 : 20;
      }
      if (isSorcL3 && faceupNow === 0 && handMp + discMp + safeBat < 3 && p.deck.length > 0) {
        const priorCheck = lookupCardPrior(genome, inst.card);
        if (!priorCheck || (priorCheck.boardEngineBonus ?? 0) < 5.0) {
          return 28;
        }
      }
      const prior = lookupCardPrior(genome, inst.card);
      if (prior && (prior.boardEngineBonus ?? 0) >= 3.0) return -30;
      if (inst.currentDur !== null && inst.currentDur <= 1) return 20;
      // Designer guideline: convert a spent/damaged low-value blocker into MP before it dies
      // if it grows MP toward 3-MP draw or next-turn plays
      if (w.sorcerersSpentBlockerMpBonus > 0) {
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
        case 'MACHINES_G_EXHAUST_FOR_POWER': {
          // Only promote exhausting a ready Combat attacker for +1P in Group phase when:
          // (a) +1..N Power unlocks an affordable card/ability in hand, OR
          // (b) all ready attackers are bricked by a larger enemy Front wall while we have open Store capacity!
          const availPower = getTotalAvailableMachinePower(p);
          const readyFrontUnits = p.frontSlots.filter(
            (s) => s !== null && !s.exhausted && !isBoardCardInactive(s) && (getEffectiveBoardAtk(state, actor, s) ?? 0) >= 1
          );
          const maxExtraPower = readyFrontUnits.length;
          const declaredCount = getDeclaredFactionCount(p);
          const unlocksHandPlay = p.hand.some((c) => {
            if (c.isMpCard) return false;
            const reqP = parseCardCost(c, declaredCount).machinePower;
            return reqP > availPower && reqP <= availPower + maxExtraPower;
          });
          if (unlocksHandPlay) return 35;

          const oppBlockers = oppP.frontSlots.filter(
            (s) =>
              s !== null &&
              !isBoardCardInactive(s) &&
              getEffectiveBoardHp(s) !== null &&
              (getEffectiveBoardHp(s) ?? 0) > 0
          );
          const minBlockerHp =
            oppBlockers.length > 0
              ? Math.min(...oppBlockers.map((s) => getEffectiveBoardHp(s!) ?? 99))
              : 0;
          const readyAtkSum = getReadyFrontAtkSum(state, actor);
          const hasOpenStore = [...p.frontSlots, ...p.backSlots].some(
            (s) => s !== null && getRemainingStoreCapacity(s) > 0
          );
          if (oppBlockers.length > 0 && readyAtkSum < minBlockerHp && hasOpenStore) {
            return 22;
          }
          return -14;
        }
        case 'MACHINES_E_DISCARD_DRONE': {
          const survival = computeDeckSurvivalStatus(state, actor);
          if (
            survival.totalMatchCards >= 6 &&
            (survival.willDeckOutNextDraw ||
              (survival.deckLen <= 1 && survival.ownedDiscardCount <= 6))
          ) {
            return -65;
          }
          return w.machinesMaterialHoardPenalty > 0 ? 40 : 28;
        }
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
          if (p.deck.length === 0 && (hasFactionAccess(p, 'Sorcerers', 3, undefined, state) || p.discard.length === 0)) {
            return -200;
          }
          const survival = computeDeckSurvivalStatus(state, actor);
          if (
            survival.totalMatchCards >= 6 &&
            survival.mandatoryDrawCount > 0 &&
            survival.turnsUntilDeckOut <= 1
          ) {
            return -55;
          }
          const availMp = getHandMpCardsCount(p) + Math.max(0, getManaBatteryReserveHp(p) - 1);
          const earlyBoost = state.turnNumber <= 4 ? w.sorcerersEarlyDrawGreed * 3.0 : 0;
          return p.deck.length <= 1 && survival.mandatoryDrawCount > 0
            ? -30
            : availMp >= 4
              ? 34 + earlyBoost
              : 18 + earlyBoost;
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
      // Pure Zal anti-churn: don't spam optional deck-tutor / draw abilities when already >= 2 cards over End-phase hand limit!
      if (
        found &&
        (eff.includes('search your deck') || eff.includes('draw a card')) &&
        !eff.includes('deal ') &&
        !eff.includes('destroy') &&
        !eff.includes('obliterate')
      ) {
        const nonMpHand = p.hand.filter((c) => !c.isMpCard).length;
        const handLimit = getEndPhaseHandLimit(p, state);
        if (nonMpHand >= handLimit + 2) {
          return -22;
        }
      }
      // Guard against firing own-field scoop abilities (e.g., Whirling Golem G/R Use) when no expendable fodder exists
      if (found && eff.includes('attach') && eff.includes('up to') && eff.includes('field')) {
        if (found.instance.attachedMp.length >= 2) return -35;
        const otherOwn = [...p.frontSlots, ...p.backSlots].filter(
          (b) => b !== null && b.instanceId !== found.instance.instanceId && b.controller === actor
        );
        const hasCheapFodder = otherOwn.some(
          (b) =>
            b!.card.faceState === 'HUSK' ||
            b!.card.faceState === 'DRONE' ||
            (b!.attachedMp.length > Math.max(1, getDesiredSorcererAttachCount(b!.card)))
        );
        if (!hasCheapFodder) return -35;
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
 * Identifies setup/enabler actions whose primary payoff materializes on the NEXT action
 * within the same turn (e.g., exhausting a Drone/Crowd Member for +1 resource -> playing a card,
 * Burying a Living card -> Reanimating, transferring Power, converting Hand->MP -> drawing/playing).
 */
function isTurnSetupEnablerAction(action: MatchAction): boolean {
  switch (action.type) {
    case 'EXHAUST_CROWD_MEMBER':
    case 'CONVERT_HAND_CARD_TO_MP':
    case 'CONVERT_BOARD_CARD_TO_MP':
    case 'TRANSFER_MACHINE_POWER':
    case 'RETURN_SIDELINED_TO_FRONT':
      return true;
    case 'ACTIVATE_FACTION_RULE':
      return (
        action.ruleId === 'MACHINES_G_EXHAUST_FOR_POWER' ||
        action.ruleId === 'MACHINES_D_RECYCLE' ||
        action.ruleId === 'SORCERERS_GR_DISCARD_3MP_DRAW_1' ||
        action.ruleId === 'ARENA_GR_BOOS_TO_CHEER' ||
        action.ruleId === 'ARENA_GR_CHEERS_TO_BOO' ||
        action.ruleId === 'GENE_GR_HAND_TO_HUSK'
      );
    case 'ACTIVATE_BOARD_ABILITY':
    case 'ACTIVATE_HAND_ABILITY':
    case 'ACTIVATE_DISCARD_ABILITY':
    case 'ACTIVATE_OBLIVION_ABILITY':
      return true;
    default:
      return false;
  }
}

/**
 * Multi-Attacker Combat Gang-Up Planner:
 * When a first hit (`act1`) into an enemy blocker (`targetInstanceId`) leaves the blocker alive
 * in Combat (`C`), checks whether our remaining ready attackers can finish killing that blocker
 * sequentially (up to 3 follow-up swings, cheapest/Drone attackers first) and returns the
 * true post-gang-kill board evaluation!
 */
function evaluateCombatGangUpContinuation(
  afterFirstHit: MatchState,
  targetInstanceId: string,
  actor: PlayerId,
  cardCatalog: Map<string, CardDefinition> | undefined,
  rolloutOpts: Parameters<typeof simulateAction>[4],
  genome: BotGenome,
  matchup: MatchupContext
): number | null {
  if (
    afterFirstHit.stage !== 'ACTIVE' ||
    afterFirstHit.phase !== 'C' ||
    afterFirstHit.activePlayer !== actor ||
    afterFirstHit.pendingPrompt !== null ||
    afterFirstHit.replyChain.active
  ) {
    return null;
  }

  const tgtFound = findBoardInstance(afterFirstHit, targetInstanceId);
  if (!tgtFound || tgtFound.playerId === actor) {
    return null; // Already destroyed on first hit
  }
  const remHp = getEffectiveBoardHp(tgtFound.instance) ?? 0;
  if (remHp <= 0) return null;

  const { actor: nextActor, actions: nextActions } = getLegalActions(afterFirstHit, cardCatalog);
  if (nextActor !== actor) return null;

  const followUpAttacks: Array<{ action: Extract<MatchAction, { type: 'DECLARE_ATTACK' }>; atk: number; costRank: number }> = [];
  let totalAvailAtk = 0;
  for (let i = 0; i < nextActions.length; i++) {
    const a = nextActions[i];
    if (a.type === 'DECLARE_ATTACK' && a.targetInstanceId === targetInstanceId) {
      const attacker = findBoardInstance(afterFirstHit, a.attackerInstanceId);
      const atk = attacker ? (getEffectiveBoardAtk(afterFirstHit, actor, attacker.instance) ?? 0) : 0;
      if (atk <= 0) continue;
      const hp = attacker ? (getEffectiveBoardHp(attacker.instance) ?? 0) : 0;
      const isDrone = attacker?.instance.card.faceState === 'DRONE';
      const costRank = (isDrone ? 0 : 10) + atk * 2 + hp;
      followUpAttacks.push({ action: a, atk, costRank });
      totalAvailAtk += atk;
    }
  }

  if (totalAvailAtk < remHp || followUpAttacks.length === 0) {
    return null;
  }

  // Spend cheapest attackers (1/1 Drones) first to complete the gang-up kill
  followUpAttacks.sort((a, b) => a.costRank - b.costRank);

  let curState = afterFirstHit;
  let extraHits = 0;
  const maxFollowUps = Math.min(3, followUpAttacks.length);

  for (let i = 0; i < maxFollowUps; i++) {
    const stillAlive = findBoardInstance(curState, targetInstanceId);
    if (!stillAlive || curState.stage === 'GAME_OVER') break;

    // Re-verify legality on updated curState
    const { actor: curActor, actions: curLegal } = getLegalActions(curState, cardCatalog);
    if (curActor !== actor) break;
    const matchingAct = curLegal.find(
      (a) =>
        a.type === 'DECLARE_ATTACK' &&
        a.attackerInstanceId === followUpAttacks[i].action.attackerInstanceId &&
        a.targetInstanceId === targetInstanceId
    );
    if (!matchingAct) continue;

    const sim = simulateAction(curState, matchingAct, actor, cardCatalog, rolloutOpts);
    if (!sim.ok) break;
    curState = sim.state;
    extraHits += 1;
  }

  if (extraHits === 0) return null;
  const killedTarget = curState.stage === 'GAME_OVER' || !findBoardInstance(curState, targetInstanceId);
  if (!killedTarget) return null;

  return evaluateState(curState, actor, genome, matchup) - extraHits * 0.04;
}

/**
 * Parameterized Hybrid AI (Stage 2 Bot Lab — 2-Ply Turn Sequencer + Gang-Up Combat + Win-Con Introspection):
 * Fast 0-ply action prioritizer (top-K beam) + real-engine `fastSim` rollout
 * with Selective 2-Ply Turn Sequencing, Multi-Attacker Combat Gang-Up Planning,
 * Exact Deck-Out Horizon Survival, Runtime 40-Card Win-Con Role Protection,
 * and universal state-hash anti-loop guard.
 */
export function createHybridBot(options: HybridBotOptions = {}): SimBot {
  const baseGenome = options.genome ?? GUIDELINE_GENOME;
  const name = options.name ?? 'hybrid';
  const beamWidth = options.beamWidth ?? baseGenome.search.beamWidth;
  const promptBeamWidth = options.promptBeamWidth ?? baseGenome.search.promptBeamWidth;
  const baseTurnSeqBeam = options.turnSeqBeam ?? baseGenome.search.turnSeqBeam ?? 3;
  const basePly2Beam = options.ply2Beam ?? baseGenome.search.ply2Beam ?? 2;

  const unstuck = createUnstuckGuard(64);

  return {
    name,
    chooseAction(state, legalActions, actor, rng, cardCatalog) {
      unstuck.syncMatch(state);

      if (legalActions.length === 1) {
        return legalActions[0];
      }

      const matchup = computeMatchupContext(state, actor);
      const genome = resolveEffectiveGenome(
        baseGenome,
        matchup.selfProfile.archetype,
        state.players[actor].deckName
      );
      const rolloutBaseOpts = {
        maxPromptSteps: options.maxPromptSteps ?? genome.search.maxPromptSteps,
        maxStackSteps: options.maxStackSteps ?? genome.search.maxStackSteps,
        macroPromptBeam: options.macroPromptBeam ?? genome.search.macroPromptBeam,
        genome,
      };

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

      interface Ply1EvalBranch {
        cand: ScoredCandidate;
        rolloutState: MatchState | null;
        rawStateScore: number;
        evalScore: number;
        isSetupEnabler: boolean;
        isNoOp: boolean;
      }

      const scoreRolloutTransition = (
        fromState: MatchState,
        act: MatchAction,
        toState: MatchState,
        fromFp: string,
        fromHandLen: number,
        fromReadyFrontAtk: number
      ): number => {
        let s = evaluateState(toState, actor, genome, matchup);

        // Reanimators self-reshuffle wipe guard: discourage gratuitous voluntary actions
        // that wipe a stacked Reanimator Discard (>= 8) back into the Deck without paralyzing draw/win lines.
        if (
          genome.weights.reanimatorsReshuffleRiskPenalty > 0 &&
          toState.stage !== 'GAME_OVER'
        ) {
          const prevP = fromState.players[actor];
          const nextP = toState.players[actor];
          if (
            prevP.discard.length >= 8 &&
            prevP.deck.length <= 2 &&
            nextP.deck.length >= prevP.deck.length + 5 &&
            nextP.discard.length <= prevP.discard.length - 6
          ) {
            s -= genome.weights.reanimatorsReshuffleRiskPenalty * 0.45;
          }
        }

        // Main-turn guards (phase skip & true no-op detection)
        if (!isPrompt && !isReply && !isGsUse && toState.stage !== 'GAME_OVER') {
          if (
            fromState.phase === 'G' &&
            toState.phase === 'R' &&
            fromReadyFrontAtk > 0
          ) {
            // Penalize accidentally skipping our own Combat phase when we have ready attackers
            s -= fromReadyFrontAtk * 3.5;
          }
          if (
            toState.phase === fromState.phase &&
            toState.activePlayer === fromState.activePlayer &&
            toState.players[actor].hand.length === fromHandLen &&
            computeBoardFingerprint(toState) === fromFp
          ) {
            s -= 2.0;
          }
          // Purity discipline in rollout: never throw away a real declared-faction L2+ card (e.g. Keep while ramping LV1..3!)
          // as a blank 1/1 Purity token unless it prevents immediate lethal or wins on the spot.
          if (act.type === 'PLAY_FROM_HAND' && act.asPurityToken) {
            const playedHandCard = fromState.players[actor].hand[act.handIndex];
            if (playedHandCard && playedHandCard.faceState !== 'VOID') {
              const cardFace =
                act.playFutureSide &&
                playedHandCard.linkedCardId &&
                cardCatalog?.has(playedHandCard.linkedCardId)
                  ? cardCatalog.get(playedHandCard.linkedCardId)!
                  : playedHandCard;
              const reqLoyalty = cardFace.l0Override ? 0 : (cardFace.loyaltyLevel ?? 0);
              const canCastInDeck =
                cardFace.faction === 'Zal' ||
                reqLoyalty === 0 ||
                hasFactionAccess(fromState.players[actor], cardFace.faction, reqLoyalty, undefined, fromState);
              if (canCastInDeck) {
                s -= 14.0;
              }
            }
          }
        }

        if (isReply && act.type === 'PASS_PRIORITY') {
          s += replyPassBias;
        }
        if (isPrompt && act.type === 'CANCEL_COST_PROMPT' && hasNonCancelPromptOption) {
          s -= 4.5;
        }

        return s;
      };

      const ply1Branches: Ply1EvalBranch[] = [];
      let foundImmediateWin = false;

      for (let i = 0; i < topK.length; i++) {
        const cand = topK[i];
        const act = cand.action;
        let rawStateScore: number;
        let evalScore: number;
        let rolloutState: MatchState | null = null;

        // Avoid phase-boundary horizon distortion (free S->D draw or E->Opponent turn drop)
        if (!isPrompt && !isReply && (act.type === 'ADVANCE_PHASE' || act.type === 'PASS_GS_USE')) {
          rawStateScore = baselineScore + 0.15;
          evalScore = rawStateScore + cand.tieBreak;
        } else {
          const rollout = simulateAction(state, act, actor, cardCatalog, rolloutOpts);
          if (!rollout.ok) {
            rawStateScore = -99999;
            evalScore = -99999;
          } else {
            rolloutState = rollout.state;
            rawStateScore = scoreRolloutTransition(
              state,
              act,
              rollout.state,
              baselineFp,
              baselineHandLen,
              preReadyFrontAtk
            );

            // Multi-Attacker Combat Gang-Up check (2-3 Drones teaming up on a 2-3 HP blocker!)
            if (
              !isPrompt &&
              !isReply &&
              state.phase === 'C' &&
              act.type === 'DECLARE_ATTACK' &&
              act.targetInstanceId !== null
            ) {
              const gangScore = evaluateCombatGangUpContinuation(
                rollout.state,
                act.targetInstanceId,
                actor,
                cardCatalog,
                rolloutOpts,
                genome,
                matchup
              );
              if (gangScore !== null && gangScore > rawStateScore) {
                rawStateScore = gangScore;
              }
            }

            if (rawStateScore >= 9000) {
              foundImmediateWin = true;
            }
            // Tiny tie-breaker from preScore + anti-loop penalty + deterministic rng jitter
            evalScore = rawStateScore + cand.preScore * 0.001 + cand.unstuckPenalty + cand.tieBreak;
          }
        }

        const isNoOp =
          rolloutState !== null &&
          rolloutState.phase === state.phase &&
          rolloutState.activePlayer === state.activePlayer &&
          rolloutState.players[actor].hand.length === baselineHandLen &&
          computeBoardFingerprint(rolloutState) === baselineFp;

        ply1Branches.push({
          cand,
          rolloutState,
          rawStateScore,
          evalScore,
          isSetupEnabler: isTurnSetupEnablerAction(act),
          isNoOp,
        });
      }

      // 5. Selective 2-Ply Beam Turn Sequencer across D / G / C / R main-turn actions
      // Dynamically tighten 2-ply width on huge expanded boards (e.g. >= 10 active board cards / >= 16 legal options
      // under Zal Home) so 6-slot Pure Zal games stay fast (~3x speedup) while retaining 2-ply setup lookahead!
      const totalBoardCards =
        state.players.P1.frontSlots.filter(Boolean).length +
        state.players.P1.backSlots.filter(Boolean).length +
        state.players.P2.frontSlots.filter(Boolean).length +
        state.players.P2.backSlots.filter(Boolean).length;
      const isCrowdedTurn = totalBoardCards >= 10 || candidatePool.length >= 16;
      const turnSeqBeam = isCrowdedTurn ? Math.min(baseTurnSeqBeam, 2) : baseTurnSeqBeam;
      const ply2Beam = isCrowdedTurn ? Math.min(basePly2Beam, 1) : basePly2Beam;

      const canRun2Ply =
        !foundImmediateWin &&
        turnSeqBeam > 0 &&
        ply2Beam > 0 &&
        !isPrompt &&
        !isReply &&
        !isGsUse &&
        (state.phase === 'D' || state.phase === 'G' || state.phase === 'C' || state.phase === 'R');

      if (canRun2Ply) {
        const expandable = ply1Branches.filter(
          (b) =>
            !b.isNoOp &&
            b.rolloutState !== null &&
            b.rolloutState.stage === 'ACTIVE' &&
            b.rolloutState.activePlayer === actor &&
            b.rolloutState.pendingPrompt === null &&
            !b.rolloutState.replyChain.active
        );

        if (expandable.length > 0) {
          const byScore = [...expandable].sort((a, b) => b.evalScore - a.evalScore);
          const toExpand: Ply1EvalBranch[] = [];
          const picked = new Set<Ply1EvalBranch>();

          // Pick top ply-1 branches first
          const primaryQuota = Math.max(1, turnSeqBeam - 1);
          for (let i = 0; i < byScore.length && toExpand.length < primaryQuota; i++) {
            toExpand.push(byScore[i]);
            picked.add(byScore[i]);
          }
          // Ensure setup/enabler actions (e.g. Tap Drone for +1P -> Play 3P engine, Bury Living -> Reanimate)
          // get expanded even if their standalone 1-ply score dipped slightly!
          const maxTotalExpand = turnSeqBeam + 1;
          for (let i = 0; i < byScore.length && toExpand.length < maxTotalExpand; i++) {
            if (!picked.has(byScore[i]) && byScore[i].isSetupEnabler) {
              toExpand.push(byScore[i]);
              picked.add(byScore[i]);
            }
          }
          for (let i = 0; i < byScore.length && toExpand.length < turnSeqBeam; i++) {
            if (!picked.has(byScore[i])) {
              toExpand.push(byScore[i]);
              picked.add(byScore[i]);
            }
          }

          const ply2RolloutOpts = {
            ...rolloutOpts,
            maxPromptSteps: Math.min(3, rolloutOpts.maxPromptSteps),
          };

          for (let bIdx = 0; bIdx < toExpand.length; bIdx++) {
            const branch = toExpand[bIdx];
            const s1 = branch.rolloutState!;
            const { actor: actor2, actions: legal2 } = getLegalActions(s1, cardCatalog);
            if (actor2 !== actor || legal2.length <= 1) continue;

            const nonPass2 = legal2.filter(
              (a) => !isBaselineAction(a) && a.type !== 'CANCEL_COST_PROMPT'
            );
            if (nonPass2.length === 0) continue;

            const scored2: ScoredCandidate[] = nonPass2.map((a, idx) => ({
              action: a,
              preScore: preScoreAction(s1, actor, a, cardCatalog, genome, matchup),
              unstuckPenalty: 0,
              tieBreak: -idx * 0.0001,
            }));
            const topPly2 = selectTopKCandidates(scored2, ply2Beam);

            const s1Fp = computeBoardFingerprint(s1);
            const s1HandLen = s1.players[actor].hand.length;
            const s1ReadyAtk = s1.phase === 'G' ? getReadyFrontAtkSum(s1, actor) : 0;

            let bestPly2Score = -Infinity;
            for (let j = 0; j < topPly2.length; j++) {
              const act2 = topPly2[j].action;
              const rollout2 = simulateAction(s1, act2, actor, cardCatalog, ply2RolloutOpts);
              if (!rollout2.ok) continue;
              const s2Score = scoreRolloutTransition(
                s1,
                act2,
                rollout2.state,
                s1Fp,
                s1HandLen,
                s1ReadyAtk
              );
              if (s2Score > bestPly2Score) {
                bestPly2Score = s2Score;
              }
            }

            if (bestPly2Score > branch.rawStateScore) {
              const blended = 0.12 * branch.rawStateScore + 0.88 * bestPly2Score;
              branch.evalScore += blended - branch.rawStateScore;
              branch.rawStateScore = blended;
            }
          }
        }
      }

      for (let i = 0; i < ply1Branches.length; i++) {
        if (ply1Branches[i].evalScore > bestScore) {
          bestScore = ply1Branches[i].evalScore;
          bestAction = ply1Branches[i].cand.action;
        }
      }

      unstuck.recordAction(state, actor, bestAction);
      return bestAction;
    },
  };
}

export const hybridBot: SimBot = createHybridBot({ genome: GUIDELINE_GENOME });
