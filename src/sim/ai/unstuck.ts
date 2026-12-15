import type { MatchAction, MatchState, PlayerId } from '../../engine/types';

export interface UnstuckGuard {
  syncMatch(state: MatchState): void;
  getActionPenalty(state: MatchState, actor: PlayerId, action: MatchAction): number;
  isBlocked(state: MatchState, actor: PlayerId, action: MatchAction): boolean;
  filterLoopingActions(
    state: MatchState,
    actor: PlayerId,
    legalActions: MatchAction[]
  ): MatchAction[];
  recordAction(state: MatchState, actor: PlayerId, action: MatchAction): void;
  reset(): void;
}

function isAlwaysProgressAction(action: MatchAction): boolean {
  return (
    action.type === 'ADVANCE_PHASE' ||
    action.type === 'PASS_PRIORITY' ||
    action.type === 'PASS_GS_USE' ||
    action.type === 'SUBMIT_MULLIGAN' ||
    action.type === 'RESOLVE_HAND_LIMIT_DISCARD'
  );
}

export function computeBoardFingerprint(state: MatchState): string {
  let fp = '';
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    let handMp = 0;
    let handHusk = 0;
    for (let i = 0; i < p.hand.length; i++) {
      const c = p.hand[i];
      if (c.isMpCard) handMp += 1;
      else if (c.faceState === 'HUSK') handHusk += 1;
    }
    const pay = p.activePayDiscount;
    const payFp = pay
      ? `${pay.amount}:${pay.lockedIn ? 1 : 0}:${pay.sourceInstanceId ?? ''}:${pay.filter}:${pay.destroySourceOnPay ? 1 : 0}`
      : '0';
    fp += `${pid}:${p.life},${p.resources.kingdomLv},${p.resources.machineMaterial},${p.resources.machinePower},${p.resources.arenaCheers},${p.resources.arenaBoos},${p.resources.chroniteCn},${p.discard.length},${p.oblivion.length},${p.deck.length},${handMp},${handHusk},${p.chroniteSetAsideCards.length},${payFp},${p.pendingCostReduction?.amount ?? 0},${p.kingdomSkippedBattleAndDraw ? 1 : 0}|`;
    for (let r = 0; r < 2; r++) {
      const slots = r === 0 ? p.frontSlots : p.backSlots;
      for (let i = 0; i < slots.length; i++) {
        const inst = slots[i];
        if (!inst) continue;
        const stored = inst.customCounters?.storedPower ?? 0;
        fp += `${r}${i}:${inst.card.id}:${inst.currentHp ?? '-'}:${inst.exhausted ? 1 : 0}:${inst.attachedMp.length}:${inst.absorbedCards.length}:${inst.shelteredIds.length}:${stored};`;
      }
    }
  }
  if (state.replyChain.items.length > 0 || state.resolutionQueue.length > 0) {
    fp += `RC:${state.replyChain.items.length}:${state.resolutionQueue.length}`;
  }
  return fp;
}

export function computeActionKey(action: MatchAction): string {
  switch (action.type) {
    case 'PLAY_FROM_HAND':
      return `PLAY:${action.handIndex}:${action.row}:${action.slotIndex}:${action.playFutureSide ? 1 : 0}:${action.useAlternateCost ? 1 : 0}:${action.asPurityToken ? 1 : 0}:${action.attachMpHandIndices?.length ?? 0}:${action.arenaSpendChoice ?? ''}:${action.cnCostSources?.join(',') ?? ''}:${action.machinePowerSources?.join(',') ?? ''}`;
    case 'DECLARE_ATTACK':
      return `ATK:${action.attackerInstanceId}->${action.targetPlayer}:${action.targetInstanceId ?? 'P'}`;
    case 'ACTIVATE_BOARD_ABILITY':
      return `BACT:${action.instanceId}:${action.abilityId}`;
    case 'ACTIVATE_HAND_ABILITY':
      return `HACT:${action.handIndex}:${action.abilityId}`;
    case 'ACTIVATE_OBLIVION_ABILITY':
      return `OACT:${action.oblivionIndex}:${action.abilityId}`;
    case 'ACTIVATE_DISCARD_ABILITY':
      return `DACT:${action.discardIndex}:${action.abilityId}`;
    case 'ACTIVATE_FACTION_RULE':
      return `RULE:${action.ruleId}`;
    case 'EXHAUST_CROWD_MEMBER':
      return `CROWD:${action.instanceId}:${action.resource}`;
    case 'RETURN_SIDELINED_TO_FRONT':
      return `RETSIDE:${action.instanceId}`;
    case 'CONVERT_HAND_CARD_TO_MP':
      return `H2MP:${action.handIndex}`;
    case 'CONVERT_BOARD_CARD_TO_MP':
      return `B2MP:${action.instanceId}`;
    case 'ATTACH_MP_BATCH':
      return `ATTMP:${action.targetInstanceId}:${action.handIndices.length}`;
    case 'TRANSFER_MACHINE_POWER':
      return `MPOW:${action.fromInstanceId}->${action.toInstanceId}:${action.amount}`;
    case 'RESOLVE_EFFECT_PROMPT':
      return `PROMPT:${action.selectedOptionIndex ?? ''}:${action.selectedTargetIds?.join(',') ?? ''}`;
    case 'CANCEL_COST_PROMPT':
      return 'CANCEL_COST';
    case 'CANCEL_PROMPT':
      return 'CANCEL_PROMPT';
    case 'CANCEL_PAY':
      return 'CANCEL_PAY';
    default:
      return action.type;
  }
}

interface RingEntry {
  stateActionHash: string;
  phaseActionKey: string;
}

/**
 * Universal state-hash anti-loop guard with a bounded ring buffer.
 * Automatically resets across match boundaries to preserve 100% determinism
 * even when a bot instance is reused across batch runs.
 */
export function createUnstuckGuard(capacity = 64): UnstuckGuard {
  const ring: RingEntry[] = [];
  let lastTurnNumber = -1;
  let lastNextInstanceSeq = -1;

  const reset = () => {
    ring.length = 0;
    lastTurnNumber = -1;
    lastNextInstanceSeq = -1;
  };

  const syncMatch = (state: MatchState) => {
    const isFreshMulligan =
      state.stage === 'MULLIGAN' &&
      !state.players.P1.mulliganDone &&
      !state.players.P2.mulliganDone;
    if (
      isFreshMulligan ||
      state.turnNumber < lastTurnNumber ||
      state.nextInstanceSeq < lastNextInstanceSeq
    ) {
      ring.length = 0;
    }
    lastTurnNumber = state.turnNumber;
    lastNextInstanceSeq = state.nextInstanceSeq;
  };

  const buildKeys = (
    state: MatchState,
    actor: PlayerId,
    action: MatchAction,
    cachedBoardFp?: string
  ): RingEntry => {
    const p = state.players[actor];
    const boardFp = cachedBoardFp ?? computeBoardFingerprint(state);
    const aKey = computeActionKey(action);
    const phasePrefix = `${state.turnNumber}|${state.phase}|${state.activePlayer}|${actor}|${state.pendingPrompt?.kind ?? ''}`;
    return {
      stateActionHash: `${phasePrefix}|${p.hand.length}|${boardFp}|${aKey}`,
      phaseActionKey: `${phasePrefix}|${aKey}`,
    };
  };

  const countOccurrences = (entry: RingEntry): { exactCount: number; phaseCount: number } => {
    let exactCount = 0;
    let phaseCount = 0;
    for (let i = 0; i < ring.length; i++) {
      const r = ring[i];
      if (r.stateActionHash === entry.stateActionHash) exactCount += 1;
      if (r.phaseActionKey === entry.phaseActionKey) phaseCount += 1;
    }
    return { exactCount, phaseCount };
  };

  const getActionPenalty = (
    state: MatchState,
    actor: PlayerId,
    action: MatchAction
  ): number => {
    if (isAlwaysProgressAction(action)) return 0;
    const entry = buildKeys(state, actor, action);
    const { exactCount, phaseCount } = countOccurrences(entry);

    if (exactCount >= 2 || phaseCount >= 4) {
      return -800;
    }
    if (exactCount === 1) {
      return -120;
    }
    if (phaseCount >= 2) {
      return -35 * (phaseCount - 1);
    }
    return 0;
  };

  const isBlocked = (
    state: MatchState,
    actor: PlayerId,
    action: MatchAction
  ): boolean => {
    if (isAlwaysProgressAction(action)) return false;
    const entry = buildKeys(state, actor, action);
    const { exactCount, phaseCount } = countOccurrences(entry);
    return exactCount >= 2 || phaseCount >= 4;
  };

  const filterLoopingActions = (
    state: MatchState,
    actor: PlayerId,
    legalActions: MatchAction[]
  ): MatchAction[] => {
    if (legalActions.length <= 1) return legalActions;
    const boardFp = computeBoardFingerprint(state);
    const kept: MatchAction[] = [];
    for (let i = 0; i < legalActions.length; i++) {
      const act = legalActions[i];
      if (isAlwaysProgressAction(act)) {
        kept.push(act);
        continue;
      }
      const entry = buildKeys(state, actor, act, boardFp);
      const { exactCount, phaseCount } = countOccurrences(entry);
      if (exactCount < 2 && phaseCount < 4) {
        kept.push(act);
      }
    }
    return kept.length > 0 ? kept : legalActions;
  };

  const recordAction = (state: MatchState, actor: PlayerId, action: MatchAction) => {
    if (isAlwaysProgressAction(action)) return;
    const entry = buildKeys(state, actor, action);
    ring.push(entry);
    if (ring.length > capacity) {
      ring.shift();
    }
  };

  return {
    syncMatch,
    getActionPenalty,
    isBlocked,
    filterLoopingActions,
    recordAction,
    reset,
  };
}
