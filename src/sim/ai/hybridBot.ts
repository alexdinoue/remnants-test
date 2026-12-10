import { isCrowdMember } from '../../engine/arena';
import { getCardScript } from '../../engine/cards';
import { hasFactionAccess } from '../../engine/factionAccess';
import {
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
  computeHandCardValue,
  estimateMultiResourceCost,
  evaluateState,
} from './evaluateState';
import { computeBoardFingerprint, createUnstuckGuard } from './unstuck';

export interface HybridBotOptions {
  name?: string;
  /** Top-K beam width for main turn decisions (default 8) */
  beamWidth?: number;
  /** Top-K beam width for prompt and reply-chain decisions (default 6) */
  promptBeamWidth?: number;
  /** Max inner prompt steps fast-forwarded during a rollout (default 4) */
  maxPromptSteps?: number;
  /** Max PASS_PRIORITY steps fast-forwarded to resolve reply chains (default 6) */
  maxStackSteps?: number;
  /** Inner beam width when macro-resolving CHOOSE_OPTION / CHOOSE_TARGETS (default 3) */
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

function quickBoardThreat(state: MatchState, owner: PlayerId, instanceId: string): number {
  const found = findBoardInstance(state, instanceId);
  if (!found) return 0;
  const inst = found.instance;
  const atk = getEffectiveBoardAtk(state, owner, inst) ?? 0;
  const hp = getEffectiveBoardHp(inst) ?? 0;
  const script = getCardScript(inst.card);
  const abilityBonus = (script?.abilities?.length ?? 0) * 1.8 + (script?.phaseAuto ? 1.8 : 0);
  return 2 + atk * 2.2 + hp * 1.2 + inst.attachedMp.length * 1.2 + abilityBonus;
}

function preScorePromptCandidate(
  state: MatchState,
  actor: PlayerId,
  cand: PromptCandidate,
  harmful: boolean
): number {
  const opp = otherPlayer(actor);
  const ref = cand.ref;

  if (ref.kind === 'PLAYER') {
    if (harmful) {
      return ref.playerId === opp ? 30 + Math.max(0, 10 - state.players[opp].life) * 3 : -100;
    }
    return ref.playerId === actor ? 25 + Math.max(0, 10 - state.players[actor].life) * 3 : -80;
  }

  if (ref.kind === 'BOARD_CARD') {
    const found = findBoardInstance(state, ref.instanceId);
    if (!found) return 0;
    const isEnemy = found.playerId === opp;
    const threat = quickBoardThreat(state, found.playerId, ref.instanceId);
    if (harmful) {
      return isEnemy ? 20 + threat : -60 - threat;
    }
    const missingHp =
      found.instance.maxHp !== null && found.instance.currentHp !== null
        ? Math.max(0, found.instance.maxHp - found.instance.currentHp)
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
    return 15 - computeHandCardValue(card, state, actor) * 2.5;
  }

  if (ref.kind === 'DECK_INDEX') {
    const card = state.players[actor].deck[ref.index];
    if (!card) return 0;
    return computeHandCardValue(card, state, actor) * 3;
  }

  if (ref.kind === 'DISCARD_INDEX') {
    const card = state.players[ref.owner].discard[ref.index];
    if (!card) return 0;
    if (card.isMpCard) return harmful ? 12 : -5;
    return computeHandCardValue(card, state, actor) * 3 + (card.atk ?? 0) * 2 + (card.hp ?? 0);
  }

  if (ref.kind === 'OBLIVION_INDEX') {
    const card = state.players[ref.owner].oblivion[ref.index];
    if (!card) return 0;
    return computeHandCardValue(card, state, actor) * 3;
  }

  return 5;
}

function preScorePromptAction(
  state: MatchState,
  actor: PlayerId,
  action: MatchAction,
  cardCatalog?: Map<string, CardDefinition>
): number {
  const prompt = state.pendingPrompt;
  if (!prompt) return 0;
  const p = state.players[actor];

  if (action.type === 'CANCEL_COST_PROMPT') return -100;

  if (action.type === 'RESOLVE_HAND_LIMIT_DISCARD') {
    let discardedVal = 0;
    for (const idx of action.handIndices) {
      const c = p.hand[idx];
      if (c) discardedVal += computeHandCardValue(c, state, actor);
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
        return computeHandCardValue(card, state, actor) * 5 + Math.max(0, 4 - cost) * 3;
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
    let sum = 0;
    for (const id of ids) {
      const cand = prompt.candidates.find((c) => c.id === id);
      if (!cand) continue;
      sum += preScorePromptCandidate(state, actor, cand, harmful);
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
    for (const id of ids) {
      const cand = prompt.candidates.find((c) => c.id === id);
      if (!cand) continue;
      if (cand.ref.kind === 'HAND_INDEX') {
        const card = p.hand[cand.ref.index];
        if (card) {
          // Living cards are great Bury fodder; otherwise prefer cheapest hand card
          const livingBonus =
            prompt.continuation.kind === 'PLAY_FROM_HAND_BURY' && card.hasLiving ? -3.0 : 0;
          costPenalty += computeHandCardValue(card, state, actor) * 2.5 + livingBonus;
        }
      } else if (cand.id.startsWith('mp-bat:')) {
        const batId = cand.id.slice('mp-bat:'.length).split(':')[0];
        const batHp = findBoardInstance(state, batId)?.instance.currentHp ?? 1;
        costPenalty += batHp >= 2 ? 0.4 : 6.0;
      } else if (cand.ref.kind === 'BOARD_CARD') {
        const found = findBoardInstance(state, cand.ref.instanceId);
        if (found) {
          totalAbsorbUnits += getAbsorbableUnitCountForInstance(found.instance);
          const isHusk = found.instance.card.faceState === 'HUSK';
          const isDrone = found.instance.card.faceState === 'DRONE';
          costPenalty += isHusk
            ? 0.6
            : isDrone
              ? 1.5
              : quickBoardThreat(state, found.playerId, found.instance.instanceId) * 0.7;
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
 * Fast 0-ply action prioritizer with accurate multi-resource cost parsing (LV/M/P/MP/C/B/CN/A/Bury/T).
 * Used to select the top-K diverse candidate actions for real-engine 1-ply rollout.
 */
function preScoreAction(
  state: MatchState,
  actor: PlayerId,
  action: MatchAction,
  cardCatalog?: Map<string, CardDefinition>
): number {
  if (state.pendingPrompt) {
    return preScorePromptAction(state, actor, action, cardCatalog);
  }

  const p = state.players[actor];
  const opp = otherPlayer(actor);
  const oppP = state.players[opp];

  if (state.replyChain.active) {
    if (action.type === 'PASS_PRIORITY') return 10;
    const oppOnStack = state.replyChain.items.some((it) => it.actor === opp);
    if (!oppOnStack) return -15;
    if (action.type === 'PLAY_FROM_HAND') {
      const c = p.hand[action.handIndex];
      const eff = c?.effects.toLowerCase() ?? '';
      if (eff.includes('destroy a card being played') || eff.includes('redirect') || eff.includes('prevent')) {
        return 42;
      }
      return 22;
    }
    if (action.type === 'ACTIVATE_HAND_ABILITY' || action.type === 'ACTIVATE_BOARD_ABILITY') {
      return 26;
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
      if (action.targetInstanceId === null) {
        if (myAtk >= oppP.life && myAtk > 0) return 500;
        return myAtk > 0 ? 50 + myAtk * 10 : -10;
      }
      const tgtFound = findBoardInstance(state, action.targetInstanceId);
      if (!tgtFound || tgtFound.playerId === actor) return -40;
      const tgtAtk = getEffectiveBoardAtk(state, opp, tgtFound.instance) ?? 0;
      const tgtHp = getEffectiveBoardHp(tgtFound.instance) ?? 0;
      const tgtThreat = quickBoardThreat(state, opp, action.targetInstanceId);
      const kills = myAtk >= tgtHp && tgtHp > 0;
      const survives = myHp > tgtAtk;
      if (kills && survives) return 65 + tgtThreat * 3;
      if (kills) return 32 + tgtThreat * 2 - myHp * 1.5;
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
      if (card.effects && card.effects.trim().length > 0) {
        score += 5;
        const eff = card.effects.toLowerCase();
        if (
          eff.includes('create mp') ||
          eff.includes('as mp') ||
          eff.includes('attached mp') ||
          eff.includes('draw ') ||
          eff.includes('material')
        ) {
          score += 10;
        }
      }
      if (getCardScript(card)?.phaseAuto) {
        score += 8;
      }

      // Kingdom LV-up priority
      const lv = parseKingdomLevelCost(card.cost);
      if (
        lv !== null &&
        !p.kingdomLeveledThisTurn &&
        lv >= p.resources.kingdomLv &&
        p.playedMaxKingdomLvThisTurn < p.resources.kingdomLv
      ) {
        score += 24;
      }

      // Sorcerers MP-attach alignment
      if (action.attachMpHandIndices && action.attachMpHandIndices.length > 0) {
        const eff = card.effects.toLowerCase();
        const usesMp =
          eff.includes('drain') || eff.includes('attached mp') || eff.includes('mp attached');
        score += usesMp
          ? Math.min(action.attachMpHandIndices.length, 4) * 5
          : -action.attachMpHandIndices.length * 4;
      }

      // Avoid skipping own Combat in Group phase when we have ready attackers
      if (state.phase === 'G' && card.effects.toLowerCase().includes('skip to your regroup phase')) {
        score -= 30;
      }

      return score;
    }

    case 'TRANSFER_MACHINE_POWER':
      return action.fromInstanceId === 'POOL' && action.toInstanceId !== 'POOL'
        ? 36 + action.amount * 4
        : -25;

    case 'EXHAUST_CROWD_MEMBER': {
      if (state.phase !== 'G' && state.phase !== 'R') return -20;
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
      const val = computeHandCardValue(card, state, actor);
      return handMp < 6 ? 26 - val * 3 : -15;
    }

    case 'ATTACH_MP_BATCH': {
      const found = findBoardInstance(state, action.targetInstanceId);
      if (!found || found.instance.attachedMp.length > 0) return -15;
      const eff = found.instance.card.effects.toLowerCase();
      const usesMp =
        eff.includes('drain') || eff.includes('attached mp') || eff.includes('mp attached');
      return usesMp ? 28 + Math.min(action.handIndices.length, 4) * 3 : -5;
    }

    case 'CONVERT_BOARD_CARD_TO_MP': {
      const found = findBoardInstance(state, action.instanceId);
      if (!found) return -20;
      if (found.instance.currentDur !== null && found.instance.currentDur <= 1) return 18;
      return -18;
    }

    case 'ACTIVATE_FACTION_RULE': {
      switch (action.ruleId) {
        case 'MACHINES_S_GENERATE':
          return 45;
        case 'KINGDOM_E_DISCARD_LEVEL':
          return 34;
        case 'CHRONITES_L4_GS_SET_ASIDE':
        case 'ARENA_L1_GS_SIDELINE':
          return 32;
        case 'ARENA_D_SIDELINE': {
          const crowdCount = p.backSlots.filter((s) => isCrowdMember(s)).length;
          return crowdCount < 4 && p.hand.length >= 3 ? 30 : -10;
        }
        case 'ARENA_D_HEADLINE':
          return 24;
        case 'SORCERERS_GR_DISCARD_3MP_DRAW_1': {
          const availMp = getHandMpCardsCount(p) + Math.max(0, getManaBatteryReserveHp(p) - 1);
          return p.deck.length <= 3 ? -30 : availMp >= 4 ? 34 : 14;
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
      return `PLAY:${action.handIndex}:${action.playFutureSide ? 1 : 0}`;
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

  // Pass 1: diversity-capped (max 2 variants per diversity key) so one card's MP attach sizes
  // don't starve other cards/abilities/attacks from the beam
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
  options?: Pick<HybridBotOptions, 'maxPromptSteps' | 'maxStackSteps' | 'macroPromptBeam'>
): SimulationRolloutResult {
  const maxPromptSteps = options?.maxPromptSteps ?? 4;
  const maxStackSteps = options?.maxStackSteps ?? 6;
  const macroPromptBeam = options?.macroPromptBeam ?? 3;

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
          score: preScorePromptAction(next, pActor, a, cardCatalog),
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
        const val = evaluateState(probe, actor);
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

function chooseMulliganAction(
  state: MatchState,
  legalActions: MatchAction[],
  actor: PlayerId,
  rng: () => number
): MatchAction {
  const p = state.players[actor];
  const declared = getDeclaredFactionCount(p);
  let best = legalActions[0];
  let bestScore = -Infinity;

  for (const action of legalActions) {
    if (action.type !== 'SUBMIT_MULLIGAN') continue;
    const kept = p.hand.filter((_, i) => !action.handIndices.includes(i));
    let score = (rng() - 0.5) * 0.05;
    let earlyPlays = 0;
    let deadHigh = 0;
    let engines = 0;

    for (const c of kept) {
      if (c.faceState === 'VOID') {
        deadHigh += 1;
        continue;
      }
      const parsed = parseCardCost(c, declared);
      const costEst = estimateMultiResourceCost(c, declared);
      const eff = c.effects.toLowerCase();

      if (parsed.kingdomLv !== null) {
        if (parsed.kingdomLv <= 2) earlyPlays += 1;
        else if (parsed.kingdomLv >= 4) deadHigh += 1;
      } else if (costEst <= 2.2) {
        earlyPlays += 1;
      } else if (costEst >= 4.5) {
        deadHigh += 1;
      }

      if (
        eff.includes('draw') ||
        eff.includes('material') ||
        eff.includes('power') ||
        eff.includes('crowd') ||
        eff.includes('mana battery') ||
        eff.includes('mp')
      ) {
        engines += 1;
      }
    }

    score += earlyPlays * 8 + engines * 3.5 - deadHigh * 4.5 - action.handIndices.length * 0.35;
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
 * Phase 1 Hybrid AI:
 * Fast 0-ply action prioritizer (top-K beam) + real-engine `fastSim` 1-ply rollout
 * with Prompt Macro-Resolver, Stack Resolution Preview, Reply Chain Lookahead,
 * global + 8-faction state evaluation, and universal state-hash anti-loop guard.
 */
export function createHybridBot(options: HybridBotOptions = {}): SimBot {
  const name = options.name ?? 'hybrid';
  const beamWidth = options.beamWidth ?? 8;
  const promptBeamWidth = options.promptBeamWidth ?? 6;
  const rolloutOpts = {
    maxPromptSteps: options.maxPromptSteps ?? 4,
    maxStackSteps: options.maxStackSteps ?? 6,
    macroPromptBeam: options.macroPromptBeam ?? 3,
  };

  const unstuck = createUnstuckGuard(64);

  return {
    name,
    chooseAction(state, legalActions, actor, rng, cardCatalog) {
      unstuck.syncMatch(state);

      if (legalActions.length === 1) {
        return legalActions[0];
      }

      // 1. Mulligan (stochastic redraw: use fast multi-resource curve scorer)
      if (state.stage === 'MULLIGAN') {
        return chooseMulliganAction(state, legalActions, actor, rng);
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
        preScore: preScoreAction(state, actor, action, cardCatalog),
        unstuckPenalty: unstuck.getActionPenalty(state, actor, action),
        tieBreak: (rng() - 0.5) * 0.005,
      }));

      const topK = selectTopKCandidates(scoredPool, activeBeam);

      // 4. Real-engine 1-ply rollout evaluation
      const baselineScore = evaluateState(state, actor);
      const baselineFp = !isPrompt && !isReply ? computeBoardFingerprint(state) : '';
      const baselineHandLen = state.players[actor].hand.length;
      const preReadyFrontAtk =
        !isPrompt && !isReply && state.phase === 'G' && state.activePlayer === actor
          ? getReadyFrontAtkSum(state, actor)
          : 0;
      const hasNonCancelPromptOption =
        isPrompt && candidatePool.some((a) => a.type !== 'CANCEL_COST_PROMPT');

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
            evalScore = evaluateState(rollout.state, actor);

            // Slight preference for PASS_PRIORITY on Reply Chain when reply yields ~0 gain
            if (isReply && act.type === 'PASS_PRIORITY') {
              evalScore += 0.15;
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

export const hybridBot: SimBot = createHybridBot();
