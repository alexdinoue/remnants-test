import {
  findBoardInstance,
  isBoardCardInactive,
  isSlotLocked,
  normalizePlayerBoardSlots,
  orphanCardsForPlayer,
  removeFromShelterLists,
  revertCardToOriginalFace,
  sendCardToDiscard,
  updateBoardInstance,
} from './board';
import { getEffectiveHooksForInstance } from './cards';
import {
  checkAttachedMpEmptyHook,
  destroyBoardCard,
  notifyAttachedMpDepleted,
  releaseBanishedUnder,
} from './damage';
import { hasFactionAccess } from './factionAccess';
import {
  cardHasFaction,
  doesCardMatchPayFilter,
  getEffectivePlayCost,
} from './factions';
import {
  buildAbsorbedEntry,
  getAbsorbableUnitCountForInstance,
} from './geneHunters';
import { buryCard } from './reanimators';
import type {
  AbsorbedCardEntry,
  BoardCardInstance,
  CardDefinition,
  EngineOpsApi,
  MatchState,
  PayDiscount,
  PlayCardStackItem,
  PlayerId,
  PlayerResources,
  PlayerState,
  PreselectedPlayCosts,
  PromptCandidate,
} from './types';

/**
 * Total reserve MP offered by board cards that implement the getReserveMp hook.
 */
export function getReserveMpForPlayer(player: PlayerState): number {
  return [...player.frontSlots, ...player.backSlots].reduce((sum, inst) => {
    if (!inst || inst.effectsDisabled) return sum;
    let total = sum;
    for (const h of getEffectiveHooksForInstance(inst)) {
      if (h.getReserveMp) total += Math.max(0, h.getReserveMp(inst));
    }
    return total;
  }, 0);
}

/**
 * Collects every individual selectable MP payment source (Hand facedown MP cards,
 * Sandbox pool MP points, and optionally board card reserve MP hooks) for interactive cost choice.
 */
export function collectMpCostCandidates(
  player: PlayerState,
  excludeHandIndices?: Set<number>,
  options?: { includeReserve?: boolean }
): PromptCandidate[] {
  const includeReserve = options?.includeReserve ?? true;
  const candidates: PromptCandidate[] = [];
  player.hand.forEach((card, idx) => {
    if (card.isMpCard && !excludeHandIndices?.has(idx)) {
      candidates.push({
        id: `mp-hand:${idx}`,
        label: `MP Card (${card.name})`,
        sublabel: `Hand #${idx + 1} · Facedown MP`,
        ref: { kind: 'HAND_INDEX', owner: player.id, index: idx },
      });
    }
  });
  for (let n = 1; n <= player.resources.sorcererMp; n++) {
    candidates.push({
      id: `mp-pool:${n}`,
      label: `Sandbox MP Pool #${n}`,
      sublabel: 'Pool MP',
      ref: { kind: 'PLAYER', playerId: player.id },
    });
  }
  if (includeReserve) {
    for (const inst of [...player.frontSlots, ...player.backSlots]) {
      if (!inst || inst.effectsDisabled) continue;
      const hook = getEffectiveHooksForInstance(inst).find((h) => Boolean(h.getReserveMp));
      const reserve = hook?.getReserveMp ? Math.max(0, hook.getReserveMp(inst)) : 0;
      if (reserve <= 0) continue;
      for (let n = 1; n <= reserve; n++) {
        const display = hook?.getReserveMpLabel
          ? hook.getReserveMpLabel(inst, n, reserve)
          : {
              label: `${inst.card.name} Reserve MP (${n}/${reserve})`,
              sublabel: `${inst.row === 'front' ? 'Front' : 'Back'} #${inst.slotIndex + 1} · Spend 1 Reserve MP`,
            };
        candidates.push({
          id: `mp-bat:${inst.instanceId}:${n}`,
          label: display.label,
          sublabel: display.sublabel,
          ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
        });
      }
    }
  }
  return candidates;
}

/**
 * Returns true when the player actually has a meaningful choice among MP payment sources.
 * Avoids forcing redundant selection when all candidates come from a single reserve-MP board card
 * or solely from the generic Sandbox MP pool.
 */
export function shouldPromptMpPayment(candidates: PromptCandidate[], required: number): boolean {
  if (candidates.length <= required) return false;
  const hasHand = candidates.some((c) => c.id.startsWith('mp-hand:'));
  if (hasHand) return true;
  const hasPool = candidates.some((c) => c.id.startsWith('mp-pool:'));
  const reserveInstIds = new Set<string>();
  for (const c of candidates) {
    if (c.id.startsWith('mp-bat:')) {
      const rest = c.id.slice('mp-bat:'.length);
      reserveInstIds.add(rest.slice(0, rest.lastIndexOf(':')));
    }
  }
  if (hasPool && reserveInstIds.size > 0) return true;
  return reserveInstIds.size > 1;
}

export function parseMpCostSourceIds(
  sourceIds: string[],
  validCandidates: PromptCandidate[]
): {
  valid: boolean;
  handIndices: number[];
  poolCount: number;
  reserveSpend: Map<string, number>;
} {
  const validSet = new Set(validCandidates.map((c) => c.id));
  const uniqueIds = Array.from(new Set(sourceIds));
  if (uniqueIds.length !== sourceIds.length) {
    return { valid: false, handIndices: [], poolCount: 0, reserveSpend: new Map() };
  }
  const handIndices: number[] = [];
  let poolCount = 0;
  const reserveSpend = new Map<string, number>();

  for (const id of uniqueIds) {
    if (!validSet.has(id)) {
      return { valid: false, handIndices: [], poolCount: 0, reserveSpend: new Map() };
    }
    if (id.startsWith('mp-hand:')) {
      handIndices.push(Number(id.slice('mp-hand:'.length)));
    } else if (id.startsWith('mp-pool:')) {
      poolCount += 1;
    } else if (id.startsWith('mp-bat:')) {
      const rest = id.slice('mp-bat:'.length);
      const lastColon = rest.lastIndexOf(':');
      const instId = rest.slice(0, lastColon);
      reserveSpend.set(instId, (reserveSpend.get(instId) ?? 0) + 1);
    }
  }
  return { valid: true, handIndices, poolCount, reserveSpend };
}

export function applyNonHandMpSpend(
  state: MatchState,
  playerId: PlayerId,
  poolCount: number,
  reserveSpend: Map<string, number>,
  api: EngineOpsApi
): { state: MatchState; paidPool: number; paidReserve: number } {
  let next = state;
  let paidPool = 0;
  let paidReserve = 0;

  if (poolCount > 0) {
    const p = next.players[playerId];
    const take = Math.min(p.resources.sorcererMp, poolCount);
    next = {
      ...next,
      players: {
        ...next.players,
        [playerId]: {
          ...p,
          resources: { ...p.resources, sorcererMp: p.resources.sorcererMp - take },
        },
      },
    };
    paidPool = take;
  }

  for (const [instId, takeReq] of reserveSpend.entries()) {
    const found = findBoardInstance(next, instId);
    if (!found) continue;
    const spendHook = getEffectiveHooksForInstance(found.instance).find((h) => Boolean(h.spendReserveMp))?.spendReserveMp;
    if (!spendHook) continue;
    const res = spendHook({
      state: next,
      self: found.instance,
      owner: found.instance.controller,
      amount: takeReq,
      reason: `${found.instance.card.name} reserve MP depleted`,
      api,
    });
    next = res.state;
    paidReserve += res.spent;
  }

  return { state: next, paidPool, paidReserve };
}

export function formatMpSpendNote(paidHand: number, paidPool: number, paidReserve: number): string {
  const parts: string[] = [];
  if (paidHand > 0) parts.push(`${paidHand} Hand MP`);
  if (paidPool > 0) parts.push(`${paidPool} Pool MP`);
  if (paidReserve > 0) parts.push(`${paidReserve} Reserve MP`);
  return parts.join(' + ');
}

export function buildHandCostCandidates(
  player: PlayerState,
  indices: number[],
  prefix: string
): PromptCandidate[] {
  return indices.map((idx) => {
    const c = player.hand[idx];
    const stats =
      c.atk !== null || c.hp !== null ? ` · ${c.atk ?? '—'}/${c.hp ?? '—'}` : '';
    return {
      id: `${prefix}:${idx}`,
      label: c.isMpCard ? `MP Card (${c.name})` : `${c.name}`,
      sublabel: c.isMpCard
        ? `Hand #${idx + 1} · Facedown MP`
        : `Hand #${idx + 1} · ${c.id} · ${c.cost || '0'} · ${c.type}${stats}${c.hasLiving ? ' · Living' : ''}`,
      ref: { kind: 'HAND_INDEX', owner: player.id, index: idx },
    };
  });
}

/**
 * Collects selectable Drain sources for a board card: its own attached MP cards plus
 * any reserve-MP board cards controlled by its owner.
 */
export function collectDrainSourceCandidates(
  state: MatchState,
  sourceInstanceId: string,
  required: number
): {
  candidates: PromptCandidate[];
  totalAvailable: number;
  attachedCount: number;
  reserveCount: number;
  needsChoice: boolean;
} {
  const found = findBoardInstance(state, sourceInstanceId);
  if (!found) {
    return { candidates: [], totalAvailable: 0, attachedCount: 0, reserveCount: 0, needsChoice: false };
  }
  const owner = state.players[found.instance.controller];
  const candidates: PromptCandidate[] = [];

  found.instance.attachedMp.forEach((mpCard, idx) => {
    candidates.push({
      id: `drain-att:${idx}`,
      label: `Attached MP #${idx + 1} (${mpCard.name})`,
      sublabel: `Attached to ${found.instance.card.name} · Drain to Discard`,
      ref: { kind: 'BOARD_CARD', instanceId: sourceInstanceId },
    });
  });

  let reserveCount = 0;
  let reserveProviderCount = 0;
  for (const inst of [...owner.frontSlots, ...owner.backSlots]) {
    if (!inst || inst.effectsDisabled) continue;
    const hook = getEffectiveHooksForInstance(inst).find((h) => Boolean(h.getReserveMp));
    const reserve = hook?.getReserveMp ? Math.max(0, hook.getReserveMp(inst)) : 0;
    if (reserve <= 0) continue;
    reserveProviderCount += 1;
    reserveCount += reserve;
    for (let n = 1; n <= reserve; n++) {
      const display = hook?.getReserveMpLabel
        ? hook.getReserveMpLabel(inst, n, reserve)
        : {
            label: `${inst.card.name} Reserve MP (${n}/${reserve})`,
            sublabel: `${inst.row === 'front' ? 'Front' : 'Back'} #${inst.slotIndex + 1} · Spend instead of Draining MP`,
          };
      candidates.push({
        id: `mp-bat:${inst.instanceId}:${n}`,
        label: display.label,
        sublabel: display.sublabel,
        ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
      });
    }
  }

  const attachedCount = found.instance.attachedMp.length;
  const totalAvailable = attachedCount + reserveCount;
  const needsChoice =
    required > 0 &&
    totalAvailable > required &&
    reserveCount > 0 &&
    (attachedCount > 0 || reserveProviderCount > 1);

  return { candidates, totalAvailable, attachedCount, reserveCount, needsChoice };
}

/**
 * Applies a player's explicit selection of attached MP and/or reserve MP units for a Drain cost.
 */
export function applyChosenDrainSources(
  state: MatchState,
  sourceInstanceId: string,
  sourceIds: string[],
  validCandidates: PromptCandidate[],
  api: EngineOpsApi
): { state: MatchState; drained: number; drainedAttached: number; drainedReserve: number } {
  const found = findBoardInstance(state, sourceInstanceId);
  if (!found) {
    return { state, drained: 0, drainedAttached: 0, drainedReserve: 0 };
  }
  const validSet = new Set(validCandidates.map((c) => c.id));
  const uniqueIds = Array.from(new Set(sourceIds)).filter((id) => validSet.has(id));

  const attachedIndices = new Set<number>();
  const reserveSpend = new Map<string, number>();

  for (const id of uniqueIds) {
    if (id.startsWith('drain-att:')) {
      attachedIndices.add(Number(id.slice('drain-att:'.length)));
    } else if (id.startsWith('mp-bat:')) {
      const rest = id.slice('mp-bat:'.length);
      const lastColon = rest.lastIndexOf(':');
      const instId = rest.slice(0, lastColon);
      reserveSpend.set(instId, (reserveSpend.get(instId) ?? 0) + 1);
    }
  }

  let next = state;
  let drainedAttached = 0;
  if (attachedIndices.size > 0) {
    const hadAttachedBefore = found.instance.attachedMp.length > 0;
    const drainedCards = found.instance.attachedMp.filter((_, idx) => attachedIndices.has(idx));
    const remainingAttached = found.instance.attachedMp.filter((_, idx) => !attachedIndices.has(idx));
    drainedAttached = drainedCards.length;
    next = updateBoardInstance(next, sourceInstanceId, (inst) => ({
      ...inst,
      attachedMp: remainingAttached,
    }));
    for (const c of drainedCards) {
      next = sendCardToDiscard(next, found.playerId, c, { forceMp: true });
    }
    if (hadAttachedBefore && remainingAttached.length === 0) {
      next = notifyAttachedMpDepleted(next, sourceInstanceId);
      next = checkAttachedMpEmptyHook(next, sourceInstanceId);
    }
  }

  let drainedReserve = 0;
  for (const [reserveId, takeReq] of reserveSpend.entries()) {
    const rf = findBoardInstance(next, reserveId);
    if (!rf) continue;
    const spendHook = getEffectiveHooksForInstance(rf.instance).find((h) => Boolean(h.spendReserveMp))?.spendReserveMp;
    if (!spendHook) continue;
    const spent = spendHook({
      state: next,
      self: rf.instance,
      owner: rf.instance.controller,
      amount: takeReq,
      reason: `${rf.instance.card.name} reserve depleted for Drain`,
      api,
    });
    next = spent.state;
    drainedReserve += spent.spent;
  }

  return {
    state: next,
    drained: drainedAttached + drainedReserve,
    drainedAttached,
    drainedReserve,
  };
}

/**
 * Drains up to `count` attached MP cards from `sourceInstanceId` (sending them to Discard as MP),
 * falling back to any board card with a reserve MP hook if attached MP is short.
 */
export function drainAttachedMp(
  state: MatchState,
  sourceInstanceId: string,
  count: number,
  api: EngineOpsApi
): { state: MatchState; drained: number } {
  if (count <= 0) return { state, drained: 0 };
  const found = findBoardInstance(state, sourceInstanceId);
  if (!found) return { state, drained: 0 };

  let next = state;
  const takeAttached = Math.min(found.instance.attachedMp.length, count);
  const drainedCards = found.instance.attachedMp.slice(0, takeAttached);
  const remainingAttached = found.instance.attachedMp.slice(takeAttached);

  if (takeAttached > 0) {
    const hadAttachedBefore = found.instance.attachedMp.length > 0;
    next = updateBoardInstance(next, sourceInstanceId, (inst) => ({
      ...inst,
      attachedMp: remainingAttached,
    }));
    for (const c of drainedCards) {
      next = sendCardToDiscard(next, found.playerId, c, { forceMp: true });
    }
    if (hadAttachedBefore && remainingAttached.length === 0) {
      next = notifyAttachedMpDepleted(next, sourceInstanceId);
      next = checkAttachedMpEmptyHook(next, sourceInstanceId);
    }
  }

  let totalDrained = takeAttached;
  let shortfall = count - takeAttached;
  if (shortfall > 0) {
    const p = next.players[found.instance.controller];
    const reserveIds = [...p.frontSlots, ...p.backSlots]
      .filter((inst) => {
        if (!inst || inst.effectsDisabled) return false;
        const hook = getEffectiveHooksForInstance(inst).find((h) => Boolean(h.getReserveMp))?.getReserveMp;
        return hook ? hook(inst) > 0 : false;
      })
      .map((inst) => inst!.instanceId);

    for (const reserveId of reserveIds) {
      if (shortfall <= 0) break;
      const rf = findBoardInstance(next, reserveId);
      if (!rf) continue;
      const spendHook = getEffectiveHooksForInstance(rf.instance).find((h) => Boolean(h.spendReserveMp))?.spendReserveMp;
      if (!spendHook) continue;
      const spent = spendHook({
        state: next,
        self: rf.instance,
        owner: rf.instance.controller,
        amount: shortfall,
        reason: `${rf.instance.card.name} reserve depleted for Drain`,
        api,
      });
      next = spent.state;
      totalDrained += spent.spent;
      shortfall -= spent.spent;
    }
  }

  return { state: next, drained: totalDrained };
}

/**
 * Collects all selectable Chronite CN payment sources across:
 * 1. Set-aside CN cards (`cn-setaside:<idx>`, removed from game when spent)
 * 2. Hand cards (`cn-hand:<idx>`, discarded when spent)
 * 3. Sandbox CN pool points (`cn-pool:<n>`)
 */
export function collectCnCostCandidates(
  player: PlayerState,
  excludeHandIndices?: Set<number>
): PromptCandidate[] {
  const candidates: PromptCandidate[] = [];
  (player.chroniteSetAsideCards ?? []).forEach((card, idx) => {
    candidates.push({
      id: `cn-setaside:${idx}`,
      label: `Set-Aside CN (${card.name})`,
      sublabel: `Set-Aside #${idx + 1} · Remove from game as 1 CN`,
      ref: { kind: 'SET_ASIDE_INDEX', owner: player.id, index: idx },
    });
  });
  player.hand.forEach((card, idx) => {
    if (excludeHandIndices?.has(idx)) return;
    const stats =
      card.atk !== null || card.hp !== null ? ` · ${card.atk ?? '—'}/${card.hp ?? '—'}` : '';
    candidates.push({
      id: `cn-hand:${idx}`,
      label: card.isMpCard ? `Discard MP (${card.name})` : `Discard ${card.name}`,
      sublabel: card.isMpCard
        ? `Hand #${idx + 1} · Facedown MP · Discard as 1 CN`
        : `Hand #${idx + 1} · ${card.cost || '0'} · ${card.type}${stats} · Discard as 1 CN`,
      ref: { kind: 'HAND_INDEX', owner: player.id, index: idx },
    });
  });
  for (let n = 1; n <= player.resources.chroniteCn; n++) {
    candidates.push({
      id: `cn-pool:${n}`,
      label: `CN Pool #${n}`,
      sublabel: 'Pool CN',
      ref: { kind: 'PLAYER', playerId: player.id },
    });
  }
  return candidates;
}

/**
 * Returns true when the player has a meaningful choice among CN payment sources
 * (more candidates than required and at least one set-aside or hand card is involved).
 */
export function shouldPromptCnPayment(candidates: PromptCandidate[], required: number): boolean {
  if (required <= 0 || candidates.length <= required) return false;
  return candidates.some((c) => c.id.startsWith('cn-setaside:') || c.id.startsWith('cn-hand:'));
}

export function parseCnCostSourceIds(
  sourceIds: string[],
  validCandidates: PromptCandidate[]
): {
  valid: boolean;
  setAsideIndices: number[];
  handIndices: number[];
  poolCount: number;
} {
  const validSet = new Set(validCandidates.map((c) => c.id));
  const uniqueIds = Array.from(new Set(sourceIds));
  if (uniqueIds.length !== sourceIds.length) {
    return { valid: false, setAsideIndices: [], handIndices: [], poolCount: 0 };
  }
  const setAsideIndices: number[] = [];
  const handIndices: number[] = [];
  let poolCount = 0;

  for (const id of uniqueIds) {
    if (!validSet.has(id)) {
      return { valid: false, setAsideIndices: [], handIndices: [], poolCount: 0 };
    }
    if (id.startsWith('cn-setaside:')) {
      setAsideIndices.push(Number(id.slice('cn-setaside:'.length)));
    } else if (id.startsWith('cn-hand:')) {
      handIndices.push(Number(id.slice('cn-hand:'.length)));
    } else if (id.startsWith('cn-pool:')) {
      poolCount += 1;
    }
  }
  return { valid: true, setAsideIndices, handIndices, poolCount };
}

/**
 * Collects individual stored Machine Power units across controlled Store board cards.
 */
export function collectStorePowerCostCandidates(
  state: MatchState,
  playerId: PlayerId
): { candidates: PromptCandidate[]; storeInstanceCount: number } {
  const candidates: PromptCandidate[] = [];
  let storeInstanceCount = 0;

  const visitInst = (inst: BoardCardInstance) => {
    if (inst.controller === playerId) {
      const stored = Math.max(0, inst.customCounters?.storedPower ?? 0);
      if (stored > 0) {
        storeInstanceCount += 1;
        for (let n = 1; n <= stored; n++) {
          candidates.push({
            id: `pwr-store:${inst.instanceId}:${n}`,
            label: `${inst.card.name} Stored Power (${n}/${stored})`,
            sublabel: `${inst.row === 'front' ? 'Front' : 'Back'} #${inst.slotIndex + 1} · Spend 1 Stored Power`,
            ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
          });
        }
      }
    }
    for (const att of inst.attachedActiveCards ?? []) {
      visitInst(att);
    }
  };

  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    for (const inst of [...bp.frontSlots, ...bp.backSlots]) {
      if (inst) visitInst(inst);
    }
  }
  return { candidates, storeInstanceCount };
}

export function shouldPromptStorePowerPayment(
  candidates: PromptCandidate[],
  storeInstanceCount: number,
  requiredFromStores: number
): boolean {
  return (
    requiredFromStores > 0 &&
    candidates.length > requiredFromStores &&
    storeInstanceCount >= 2
  );
}

export function parseStorePowerSourceIds(
  sourceIds: string[],
  validCandidates: PromptCandidate[]
): { valid: boolean; storeSpend: Map<string, number> } {
  const validSet = new Set(validCandidates.map((c) => c.id));
  const uniqueIds = Array.from(new Set(sourceIds));
  if (uniqueIds.length !== sourceIds.length) {
    return { valid: false, storeSpend: new Map() };
  }
  const storeSpend = new Map<string, number>();
  for (const id of uniqueIds) {
    if (!validSet.has(id) || !id.startsWith('pwr-store:')) {
      return { valid: false, storeSpend: new Map() };
    }
    const rest = id.slice('pwr-store:'.length);
    const lastColon = rest.lastIndexOf(':');
    const instId = rest.slice(0, lastColon);
    storeSpend.set(instId, (storeSpend.get(instId) ?? 0) + 1);
  }
  return { valid: true, storeSpend };
}

export type StackPlayCostResolutionResult =
  | {
      status: 'PAID';
      state: MatchState;
      attachedMpCards: CardDefinition[];
      absorbedOnPlay: AbsorbedCardEntry[];
      usedAlternateCost: boolean;
      costNote: string;
    }
  | {
      status: 'PROMPT';
      state: MatchState;
    }
  | {
      status: 'UNAFFORDABLE';
      reason: string;
    };

function getTotalControlledStoredPower(state: MatchState, playerId: PlayerId): number {
  let total = 0;
  const visit = (inst: BoardCardInstance) => {
    if (inst.controller === playerId) {
      total += Math.max(0, inst.customCounters?.storedPower ?? 0);
    }
    for (const att of inst.attachedActiveCards ?? []) {
      visit(att);
    }
  };
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    for (const inst of [...bp.frontSlots, ...bp.backSlots]) {
      if (inst) visit(inst);
    }
  }
  return total;
}

function collectControlledAbsorbInstances(
  state: MatchState,
  playerId: PlayerId,
  excludeInstanceId?: string
): Array<{
  playerId: PlayerId;
  inst: BoardCardInstance;
  units: number;
}> {
  const list: Array<{ playerId: PlayerId; inst: BoardCardInstance; units: number }> = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    bp.frontSlots.forEach((inst, idx) => {
      if (
        !inst ||
        inst.instanceId === excludeInstanceId ||
        inst.controller !== playerId ||
        isBoardCardInactive(inst) ||
        isSlotLocked(state, pid, 'front', idx)
      ) {
        return;
      }
      list.push({
        playerId: pid,
        inst,
        units: getAbsorbableUnitCountForInstance(inst),
      });
    });
    bp.backSlots.forEach((inst, idx) => {
      if (
        !inst ||
        inst.instanceId === excludeInstanceId ||
        inst.controller !== playerId ||
        isBoardCardInactive(inst) ||
        isSlotLocked(state, pid, 'back', idx)
      ) {
        return;
      }
      list.push({
        playerId: pid,
        inst,
        units: getAbsorbableUnitCountForInstance(inst),
      });
    });
  }
  return list;
}

/**
 * Unified post-Reply cost validation, interactive cost-choice prompting (`canCancel: false`),
 * and atomic cost deduction for any `PlayCardStackItem` resolving onto the field.
 */
export function resolvePlayCardStackCosts(
  state: MatchState,
  item: PlayCardStackItem,
  accumulatedInput: PreselectedPlayCosts | undefined,
  api: EngineOpsApi
): StackPlayCostResolutionResult {
  if (item.costsAlreadyPaid) {
    let workingState = state;
    if (
      item.committedPay?.destroySourceOnPay &&
      item.committedPay.sourceInstanceId &&
      workingState.stage !== 'GAME_OVER'
    ) {
      const paySourceFound = findBoardInstance(workingState, item.committedPay.sourceInstanceId);
      if (paySourceFound) {
        workingState = destroyBoardCard(
          workingState,
          paySourceFound.playerId,
          paySourceFound.row,
          paySourceFound.slotIndex,
          'SYSTEM',
          `destroyed by ${item.committedPay.sourceName} Pay`,
          { fromCardOrFactionEffect: true }
        );
      }
    }
    return {
      status: 'PAID',
      state: workingState,
      attachedMpCards: item.attachedMpOnPlay ? [...item.attachedMpOnPlay] : [],
      absorbedOnPlay: item.absorbedOnPlay ? [...item.absorbedOnPlay] : [],
      usedAlternateCost: Boolean(item.playModeFlags?.asAlternateBury),
      costNote: '',
    };
  }

  const payerId: PlayerId = item.costOptions?.costPayer ?? item.actor;
  const payerState = state.players[payerId];
  const preselected: PreselectedPlayCosts = {
    ...(item.origin?.zone === 'HAND' ? item.origin.preselectedCosts : undefined),
    ...accumulatedInput,
  };

  const isFree = Boolean(item.costOptions?.free ?? item.playModeFlags?.free);
  const fromOutsideField = item.costOptions?.fromOutsideField ?? true;
  const asPurityToken = Boolean(
    item.costOptions?.asPurityToken ?? item.playModeFlags?.asPurityToken
  );

  // Free play handling (still enforces outside-field extra discard tax when active)
  if (isFree) {
    const reqTaxDiscard =
      fromOutsideField && payerState.extraDiscardCostUntilStartOf !== null ? 1 : 0;
    if (reqTaxDiscard === 0) {
      return {
        status: 'PAID',
        state,
        attachedMpCards: item.attachedMpOnPlay ? [...item.attachedMpOnPlay] : [],
        absorbedOnPlay: item.absorbedOnPlay ? [...item.absorbedOnPlay] : [],
        usedAlternateCost: false,
        costNote: '',
      };
    }
    if (payerState.hand.length < reqTaxDiscard) {
      return {
        status: 'UNAFFORDABLE',
        reason: `${item.card.name} requires discarding ${reqTaxDiscard} card from hand to play from outside the field.`,
      };
    }
    let chosenTaxIndices: number[] | null = null;
    if (preselected.discardCostIndices) {
      const cleaned = Array.from(new Set(preselected.discardCostIndices)).filter(
        (idx) => idx >= 0 && idx < payerState.hand.length
      );
      if (cleaned.length === reqTaxDiscard) {
        chosenTaxIndices = cleaned;
      }
    }
    if (!chosenTaxIndices) {
      const allIndices = payerState.hand.map((_, i) => i);
      if (allIndices.length === reqTaxDiscard) {
        chosenTaxIndices = allIndices;
      } else {
        return {
          status: 'PROMPT',
          state: {
            ...state,
            lastError: null,
            promptCancelSnapshot: null,
            pendingPrompt: {
              kind: 'CHOOSE_COST_CARDS',
              player: payerId,
              title: `${item.card.name} — Choose Discard Cost`,
              description: `Select ${reqTaxDiscard} card from your hand to discard to play ${item.card.name} from outside the field.`,
              minTargets: reqTaxDiscard,
              maxTargets: reqTaxDiscard,
              candidates: buildHandCostCandidates(payerState, allIndices, 'cost-hand'),
              continuation: {
                kind: 'COMMIT_STACK_PLAY_COST',
                step: 'DISCARD',
                stackItem: item,
                accumulated: preselected,
              },
              canCancel: false,
            },
          },
        };
      }
    }
    const rmSet = new Set(chosenTaxIndices);
    const discarded = chosenTaxIndices.map((idx) => payerState.hand[idx]);
    let next: MatchState = {
      ...state,
      players: {
        ...state.players,
        [payerId]: {
          ...payerState,
          hand: payerState.hand.filter((_, i) => !rmSet.has(i)),
        },
      },
    };
    for (const dc of discarded) {
      next = sendCardToDiscard(next, payerId, dc, { fromHand: true });
    }
    return {
      status: 'PAID',
      state: next,
      attachedMpCards: item.attachedMpOnPlay ? [...item.attachedMpOnPlay] : [],
      absorbedOnPlay: item.absorbedOnPlay ? [...item.absorbedOnPlay] : [],
      usedAlternateCost: false,
      costNote: ` (discarded ${discarded.map((c) => c.name).join(', ')})`,
    };
  }

  // Re-verify committed Pay source on the board (if destroySourceOnPay card left board in Replies, its Pay is lost)
  const rawCommittedPay: PayDiscount | null =
    item.committedPay !== undefined ? item.committedPay : payerState.activePayDiscount;
  const committedPaySourceAlive =
    rawCommittedPay !== null &&
    (!rawCommittedPay.destroySourceOnPay ||
      !rawCommittedPay.sourceInstanceId ||
      findBoardInstance(state, rawCommittedPay.sourceInstanceId) !== null);
  const effectiveCommittedPay: PayDiscount | null = committedPaySourceAlive
    ? rawCommittedPay
    : null;

  const extraPayAmount = item.costOptions?.extraPayAmount ?? 0;
  const syntheticPayForCalc: PayDiscount | null =
    effectiveCommittedPay || extraPayAmount > 0
      ? {
          amount:
            (effectiveCommittedPay &&
            doesCardMatchPayFilter(item.card, effectiveCommittedPay.filter)
              ? effectiveCommittedPay.amount
              : 0) + extraPayAmount,
          filter: 'ANY',
          sourceName: effectiveCommittedPay?.sourceName ?? item.card.name,
        }
      : null;

  const payerForCalc: PlayerState = {
    ...payerState,
    activePayDiscount: syntheticPayForCalc,
  };
  const stateForCalc: MatchState = {
    ...state,
    players: {
      ...state.players,
      [payerId]: payerForCalc,
    },
  };

  let effCost = getEffectivePlayCost(stateForCalc, payerForCalc, item.card, {
    useAlternateCost: item.costOptions?.useAlternateCost,
    asPurityToken,
    cnDiscount: item.costOptions?.cnDiscount,
    fromOutsideField,
  });

  const avgRed = !effCost.costReductionBlocked ? (item.costOptions?.avgCostReduction ?? 0) : 0;
  if (avgRed > 0) {
    effCost = {
      ...effCost,
      kingdomLv: effCost.kingdomLv !== null ? Math.max(0, effCost.kingdomLv - avgRed) : null,
      machineMaterial:
        effCost.machineMaterial > 0 ? Math.max(0, effCost.machineMaterial - avgRed) : 0,
      machinePower: effCost.machinePower > 0 ? Math.max(0, effCost.machinePower - avgRed) : 0,
      arenaCheers: effCost.arenaCheers > 0 ? Math.max(0, effCost.arenaCheers - avgRed) : 0,
      arenaBoos: effCost.arenaBoos > 0 ? Math.max(0, effCost.arenaBoos - avgRed) : 0,
      arenaEitherCheerOrBoo:
        effCost.arenaEitherCheerOrBoo > 0
          ? Math.max(0, effCost.arenaEitherCheerOrBoo - avgRed)
          : 0,
      sorcererMp: effCost.sorcererMp > 0 ? Math.max(0, effCost.sorcererMp - avgRed) : 0,
      sorcererObliterate:
        effCost.sorcererObliterate > 0 ? Math.max(0, effCost.sorcererObliterate - avgRed) : 0,
      chroniteCn: effCost.chroniteCn > 0 ? Math.max(0, effCost.chroniteCn - avgRed) : 0,
      reanimatorBury:
        effCost.reanimatorBury > 0 ? Math.max(0, effCost.reanimatorBury - avgRed) : 0,
      geneAbsorb: effCost.geneAbsorb > 0 ? Math.max(0, effCost.geneAbsorb - avgRed) : 0,
      zalTax: effCost.zalTax !== null ? Math.max(0, effCost.zalTax - avgRed) : null,
    };
  }

  // Live scalar resource checks before prompting or mutating anything
  if (effCost.kingdomLv !== null && effCost.kingdomLv > payerState.resources.kingdomLv) {
    return {
      status: 'UNAFFORDABLE',
      reason: `Requires Kingdom LV ${effCost.kingdomLv} (current LV: ${payerState.resources.kingdomLv}).`,
    };
  }
  if (effCost.machineMaterial > payerState.resources.machineMaterial) {
    return {
      status: 'UNAFFORDABLE',
      reason: `Requires ${effCost.machineMaterial}M (have ${payerState.resources.machineMaterial}M).`,
    };
  }
  const totalMachinePower =
    payerState.resources.machinePower + getTotalControlledStoredPower(state, payerId);
  if (effCost.machinePower > totalMachinePower) {
    return {
      status: 'UNAFFORDABLE',
      reason: `Requires ${effCost.machinePower}P (have ${totalMachinePower}P).`,
    };
  }
  if (effCost.arenaEitherCheerOrBoo > 0) {
    if (
      payerState.resources.arenaCheers < effCost.arenaEitherCheerOrBoo &&
      payerState.resources.arenaBoos < effCost.arenaEitherCheerOrBoo
    ) {
      return {
        status: 'UNAFFORDABLE',
        reason: `Requires ${effCost.arenaEitherCheerOrBoo}C or ${effCost.arenaEitherCheerOrBoo}B.`,
      };
    }
  } else {
    if (effCost.arenaCheers > payerState.resources.arenaCheers) {
      return {
        status: 'UNAFFORDABLE',
        reason: `Requires ${effCost.arenaCheers}C (have ${payerState.resources.arenaCheers}C).`,
      };
    }
    if (effCost.arenaBoos > payerState.resources.arenaBoos) {
      return {
        status: 'UNAFFORDABLE',
        reason: `Requires ${effCost.arenaBoos}B (have ${payerState.resources.arenaBoos}B).`,
      };
    }
  }

  const absorbCandidatesList =
    effCost.geneAbsorb > 0
      ? collectControlledAbsorbInstances(state, payerId, item.costOptions?.excludeAbsorbInstanceId)
      : [];
  const totalAbsorbUnits = absorbCandidatesList.reduce((acc, e) => acc + e.units, 0);
  if (effCost.geneAbsorb > totalAbsorbUnits) {
    return {
      status: 'UNAFFORDABLE',
      reason: `Requires Absorbing ${effCost.geneAbsorb} unit(s) (have ${totalAbsorbUnits}).`,
    };
  }

  // Resolve deferred Sorcerers attach-MP-on-play indices (stays in hand until cost payment; trimmed if hand shrunk in Replies)
  const rawAttachIndices =
    preselected.attachedMpHandIndices ??
    (item.origin?.zone === 'HAND' ? item.origin.attachMpHandIndices : undefined) ??
    [];
  const attachIndices = Array.from(new Set(rawAttachIndices)).filter(
    (idx) => idx >= 0 && idx < payerState.hand.length && Boolean(payerState.hand[idx].isMpCard)
  );

  const nonCnNonMpHandReq =
    (effCost.zalTax ?? 0) +
    effCost.extraDiscard +
    effCost.sorcererObliterate +
    effCost.reanimatorBury;
  const nonHandCnAvail =
    payerState.resources.chroniteCn + (payerState.chroniteSetAsideCards?.length ?? 0);
  const minCnFromHand = Math.max(0, effCost.chroniteCn - nonHandCnAvail);

  const canAffordHandAndMpWithAttach = (att: number[]): boolean => {
    const attSet = new Set(att);
    const remHandLen = payerState.hand.length - attSet.size;
    const totalHandNeeded = minCnFromHand + nonCnNonMpHandReq;
    if (totalHandNeeded > remHandLen) return false;
    if (effCost.sorcererMp > 0) {
      const mpCands = collectMpCostCandidates(payerState, attSet);
      const nonMpHand = payerState.hand.filter((c, i) => !attSet.has(i) && !c.isMpCard).length;
      const handShortfallFromMp = Math.max(0, totalHandNeeded - nonMpHand);
      if (mpCands.length - handShortfallFromMp < effCost.sorcererMp) return false;
    }
    return true;
  };

  while (attachIndices.length > 0 && !canAffordHandAndMpWithAttach(attachIndices)) {
    attachIndices.pop();
  }
  if (!canAffordHandAndMpWithAttach(attachIndices)) {
    return {
      status: 'UNAFFORDABLE',
      reason: `Insufficient hand cards or MP to pay ${item.card.name}'s play cost.`,
    };
  }

  const reservedSet = new Set<number>(attachIndices);

  // Step 1: Arena "XC or XB" choice when both Cheers >= X and Boos >= X
  let reqArenaC = effCost.arenaCheers;
  let reqArenaB = effCost.arenaBoos;
  if (effCost.arenaEitherCheerOrBoo > 0) {
    const reqEither = effCost.arenaEitherCheerOrBoo;
    const canCheer = payerState.resources.arenaCheers >= reqEither;
    const canBoo = payerState.resources.arenaBoos >= reqEither;
    if (preselected.arenaSpendChoice === 'CHEER' && canCheer) {
      reqArenaC += reqEither;
    } else if (preselected.arenaSpendChoice === 'BOO' && canBoo) {
      reqArenaB += reqEither;
    } else if (canCheer && canBoo) {
      return {
        status: 'PROMPT',
        state: {
          ...state,
          lastError: null,
          promptCancelSnapshot: null,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: payerId,
            title: `${item.card.name} — Pay ${reqEither}C or ${reqEither}B`,
            description: `Choose whether to spend ${reqEither} Cheer${reqEither > 1 ? 's' : ''} or ${reqEither} Boo${reqEither > 1 ? 's' : ''} to play ${item.card.name}.`,
            options: [
              {
                label: `Pay ${reqEither} Cheer${reqEither > 1 ? 's' : ''} (${payerState.resources.arenaCheers}C available)`,
                ops: [
                  {
                    op: 'COMMIT_STACK_PLAY_ARENA_CHOICE',
                    choice: 'CHEER',
                    stackItem: item,
                    accumulated: { ...preselected, attachedMpHandIndices: attachIndices },
                  },
                ],
              },
              {
                label: `Pay ${reqEither} Boo${reqEither > 1 ? 's' : ''} (${payerState.resources.arenaBoos}B available)`,
                ops: [
                  {
                    op: 'COMMIT_STACK_PLAY_ARENA_CHOICE',
                    choice: 'BOO',
                    stackItem: item,
                    accumulated: { ...preselected, attachedMpHandIndices: attachIndices },
                  },
                ],
              },
            ],
            remainingOps: [],
            context: {
              actor: payerId,
              sourceCard: item.card,
              sourceInstanceId: null,
            },
            canCancel: false,
          },
        },
      };
    } else if (canCheer) {
      reqArenaC += reqEither;
    } else {
      reqArenaB += reqEither;
    }
  }

  // Step 2: Chronites CN payment (unified set-aside, hand, and pool candidates)
  let cnSetAsideIndices: number[] = [];
  let cnHandIndices: number[] = [];
  let cnFromPool = 0;
  if (effCost.chroniteCn > 0) {
    // Only offer hand cards for CN if remaining hand + MP can still satisfy simultaneous hand/MP costs
    const maxHandForCn = Math.max(
      0,
      payerState.hand.length - reservedSet.size - nonCnNonMpHandReq
    );
    const cnCandidatesRaw = collectCnCostCandidates(payerState, reservedSet);
    const cnCandidates =
      maxHandForCn === 0
        ? cnCandidatesRaw.filter((c) => !c.id.startsWith('cn-hand:'))
        : cnCandidatesRaw;

    const canSatisfyDownstreamAfterCn = (handUsedForCn: number[]): boolean => {
      if (handUsedForCn.length > maxHandForCn) return false;
      if (effCost.sorcererMp <= 0) return true;
      const testRes = new Set<number>([...reservedSet, ...handUsedForCn]);
      const mpCands = collectMpCostCandidates(payerState, testRes);
      const nonMpLeft = payerState.hand.filter((c, i) => !testRes.has(i) && !c.isMpCard).length;
      const shortfall = Math.max(0, nonCnNonMpHandReq - nonMpLeft);
      return mpCands.length - shortfall >= effCost.sorcererMp;
    };

    let resolvedCn = false;
    if (preselected.cnCostSources) {
      const parsed = parseCnCostSourceIds(preselected.cnCostSources, cnCandidates);
      if (
        parsed.valid &&
        preselected.cnCostSources.length === effCost.chroniteCn &&
        canSatisfyDownstreamAfterCn(parsed.handIndices)
      ) {
        cnSetAsideIndices = parsed.setAsideIndices;
        cnHandIndices = parsed.handIndices;
        cnFromPool = parsed.poolCount;
        resolvedCn = true;
      }
    } else if (
      preselected.useChroniteSetAsideCount !== undefined ||
      (preselected.discardCostIndices && nonCnNonMpHandReq === 0)
    ) {
      // Honor explicit legacy preselected set-aside count + discard indices when supplied programmatically
      const saCount = Math.max(
        0,
        Math.min(
          payerState.chroniteSetAsideCards.length,
          effCost.chroniteCn,
          preselected.useChroniteSetAsideCount ?? payerState.chroniteSetAsideCards.length
        )
      );
      const remAfterSa = effCost.chroniteCn - saCount;
      const poolTake = Math.min(payerState.resources.chroniteCn, remAfterSa);
      const handNeed = remAfterSa - poolTake;
      const explicitHand = (preselected.discardCostIndices ?? []).filter(
        (i) => !reservedSet.has(i) && i >= 0 && i < payerState.hand.length
      );
      if (
        (handNeed === 0 && preselected.useChroniteSetAsideCount !== undefined) ||
        (handNeed > 0 && explicitHand.length === handNeed && canSatisfyDownstreamAfterCn(explicitHand))
      ) {
        cnSetAsideIndices = Array.from({ length: saCount }, (_, i) => i);
        cnFromPool = poolTake;
        cnHandIndices = explicitHand;
        resolvedCn = true;
      }
    }

    if (!resolvedCn) {
      if (shouldPromptCnPayment(cnCandidates, effCost.chroniteCn)) {
        return {
          status: 'PROMPT',
          state: {
            ...state,
            lastError: null,
            promptCancelSnapshot: null,
            pendingPrompt: {
              kind: 'CHOOSE_COST_CARDS',
              player: payerId,
              title: `${item.card.name} — Pay ${effCost.chroniteCn} CN`,
              description: `Choose ${effCost.chroniteCn} CN source${effCost.chroniteCn > 1 ? 's' : ''} (Set-Aside CN cards and/or Hand cards to discard) for ${item.card.name}.`,
              minTargets: effCost.chroniteCn,
              maxTargets: effCost.chroniteCn,
              candidates: cnCandidates,
              continuation: {
                kind: 'COMMIT_STACK_PLAY_COST',
                step: 'CN',
                stackItem: item,
                accumulated: { ...preselected, attachedMpHandIndices: attachIndices },
              },
              canCancel: false,
            },
          },
        };
      }
      // Unambiguous auto-selection (pool -> set-aside -> non-MP hand -> MP hand)
      const autoOrdered = [...cnCandidates].sort((a, b) => {
        const rank = (c: PromptCandidate) => {
          if (c.id.startsWith('cn-pool:')) return 0;
          if (c.id.startsWith('cn-setaside:')) return 1;
          if (c.ref.kind === 'HAND_INDEX' && !payerState.hand[c.ref.index]?.isMpCard) return 2;
          return 3;
        };
        return rank(a) - rank(b);
      });
      const parsed = parseCnCostSourceIds(
        autoOrdered.slice(0, effCost.chroniteCn).map((c) => c.id),
        cnCandidates
      );
      cnSetAsideIndices = parsed.setAsideIndices;
      cnHandIndices = parsed.handIndices;
      cnFromPool = parsed.poolCount;
    }
    cnHandIndices.forEach((idx) => reservedSet.add(idx));
  }

  // Step 3: Non-CN hand discards (Zal Tax + Extra Outside-Field Discard)
  const requiredHandDiscards = (effCost.zalTax ?? 0) + effCost.extraDiscard;
  let discardIndices: number[] = [];
  if (requiredHandDiscards > 0) {
    const discPool = payerState.hand
      .map((_, idx) => idx)
      .filter((idx) => !reservedSet.has(idx));
    if (discPool.length < requiredHandDiscards) {
      return {
        status: 'UNAFFORDABLE',
        reason: `Requires discarding ${requiredHandDiscards} card(s) from hand.`,
      };
    }
    const cleaned = Array.from(new Set(preselected.discardCostIndices ?? [])).filter(
      (idx) => !reservedSet.has(idx) && idx >= 0 && idx < payerState.hand.length
    );
    if (cleaned.length === requiredHandDiscards) {
      discardIndices = cleaned;
    } else if (discPool.length === requiredHandDiscards) {
      discardIndices = discPool;
    } else {
      return {
        status: 'PROMPT',
        state: {
          ...state,
          lastError: null,
          promptCancelSnapshot: null,
          pendingPrompt: {
            kind: 'CHOOSE_COST_CARDS',
            player: payerId,
            title: `${item.card.name} — Choose Discard Cost`,
            description: `Select ${requiredHandDiscards} card${requiredHandDiscards > 1 ? 's' : ''} from your hand to discard as cost for ${item.card.name}.`,
            minTargets: requiredHandDiscards,
            maxTargets: requiredHandDiscards,
            candidates: buildHandCostCandidates(payerState, discPool, 'cost-hand'),
            continuation: {
              kind: 'COMMIT_STACK_PLAY_COST',
              step: 'DISCARD',
              stackItem: item,
              accumulated: { ...preselected, attachedMpHandIndices: attachIndices },
            },
            canCancel: false,
          },
        },
      };
    }
    discardIndices.forEach((idx) => reservedSet.add(idx));
  }

  // Step 4: Sorcerers Obliterate hand cost (OB#)
  let obliterateIndices: number[] = [];
  if (effCost.sorcererObliterate > 0) {
    const reqOb = effCost.sorcererObliterate;
    const obPool = payerState.hand
      .map((_, idx) => idx)
      .filter((idx) => !reservedSet.has(idx));
    if (obPool.length < reqOb) {
      return {
        status: 'UNAFFORDABLE',
        reason: `Requires obliterating ${reqOb} card(s) from hand.`,
      };
    }
    const cleaned = Array.from(new Set(preselected.obliterateCostIndices ?? [])).filter(
      (idx) => !reservedSet.has(idx) && idx >= 0 && idx < payerState.hand.length
    );
    if (cleaned.length === reqOb) {
      obliterateIndices = cleaned;
    } else if (obPool.length === reqOb) {
      obliterateIndices = obPool;
    } else {
      return {
        status: 'PROMPT',
        state: {
          ...state,
          lastError: null,
          promptCancelSnapshot: null,
          pendingPrompt: {
            kind: 'CHOOSE_COST_CARDS',
            player: payerId,
            title: `${item.card.name} — Choose Obliterate Cost (OB${reqOb})`,
            description: `Select ${reqOb} card${reqOb > 1 ? 's' : ''} from your hand to obliterate as cost for ${item.card.name}.`,
            minTargets: reqOb,
            maxTargets: reqOb,
            candidates: buildHandCostCandidates(payerState, obPool, 'cost-hand'),
            continuation: {
              kind: 'COMMIT_STACK_PLAY_COST',
              step: 'OBLITERATE',
              stackItem: item,
              accumulated: {
                ...preselected,
                attachedMpHandIndices: attachIndices,
                discardCostIndices:
                  discardIndices.length > 0 ? discardIndices : preselected.discardCostIndices,
              },
            },
            canCancel: false,
          },
        },
      };
    }
    obliterateIndices.forEach((idx) => reservedSet.add(idx));
  }

  // Step 5: Reanimators Bury hand cost (B#)
  let buryIndices: number[] = [];
  if (effCost.reanimatorBury > 0) {
    const reqBury = effCost.reanimatorBury;
    const buryPool = payerState.hand
      .map((_, idx) => idx)
      .filter((idx) => !reservedSet.has(idx));
    if (buryPool.length < reqBury) {
      return {
        status: 'UNAFFORDABLE',
        reason: `Requires burying ${reqBury} card(s) from hand.`,
      };
    }
    const cleaned = Array.from(new Set(preselected.buryCostIndices ?? [])).filter(
      (idx) => !reservedSet.has(idx) && idx >= 0 && idx < payerState.hand.length
    );
    if (cleaned.length === reqBury) {
      buryIndices = cleaned;
    } else if (buryPool.length === reqBury) {
      buryIndices = buryPool;
    } else {
      return {
        status: 'PROMPT',
        state: {
          ...state,
          lastError: null,
          promptCancelSnapshot: null,
          pendingPrompt: {
            kind: 'CHOOSE_COST_CARDS',
            player: payerId,
            title: `${item.card.name} — Choose Bury Cost (B${reqBury})`,
            description: `Select ${reqBury} card${reqBury > 1 ? 's' : ''} from your hand to Bury as cost for ${item.card.name}.`,
            minTargets: reqBury,
            maxTargets: reqBury,
            candidates: buildHandCostCandidates(payerState, buryPool, 'cost-hand'),
            continuation: {
              kind: 'COMMIT_STACK_PLAY_COST',
              step: 'BURY',
              stackItem: item,
              accumulated: {
                ...preselected,
                attachedMpHandIndices: attachIndices,
                discardCostIndices:
                  discardIndices.length > 0 ? discardIndices : preselected.discardCostIndices,
                obliterateCostIndices:
                  obliterateIndices.length > 0
                    ? obliterateIndices
                    : preselected.obliterateCostIndices,
              },
            },
            canCancel: false,
          },
        },
      };
    }
    buryIndices.forEach((idx) => reservedSet.add(idx));
  }

  // Step 6: Gene Hunters Absorb board cost (A#)
  let absorbTargetIds: string[] = [];
  if (effCost.geneAbsorb > 0) {
    const reqAbs = effCost.geneAbsorb;
    const alreadyPickedIds = Array.from(new Set(preselected.absorbTargetInstanceIds ?? [])).filter(
      (id) => absorbCandidatesList.some((e) => e.inst.instanceId === id)
    );
    const alreadyUnits = alreadyPickedIds.reduce((sum, id) => {
      const entry = absorbCandidatesList.find((e) => e.inst.instanceId === id);
      return sum + (entry?.units ?? 0);
    }, 0);

    if (alreadyUnits >= reqAbs) {
      absorbTargetIds = alreadyPickedIds;
    } else if (totalAbsorbUnits === reqAbs) {
      absorbTargetIds = absorbCandidatesList.map((e) => e.inst.instanceId);
    } else {
      const pickedSet = new Set(alreadyPickedIds);
      const remainingEntries = absorbCandidatesList.filter(
        (e) => !pickedSet.has(e.inst.instanceId)
      );
      const remainingNeeded = reqAbs - alreadyUnits;
      const allSingleUnit = remainingEntries.every((e) => e.units === 1);
      const selectCount = allSingleUnit ? remainingNeeded : 1;

      const candidates: PromptCandidate[] = remainingEntries.map(({ inst, units }) => ({
        id: `cost-absorb:${inst.instanceId}`,
        label: `${inst.card.name} (${inst.row} #${inst.slotIndex + 1})`,
        sublabel: units > 1 ? `Counts as ${units} units` : '1 unit',
        ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
      }));

      return {
        status: 'PROMPT',
        state: {
          ...state,
          lastError: null,
          promptCancelSnapshot: null,
          pendingPrompt: {
            kind: 'CHOOSE_COST_CARDS',
            player: payerId,
            title: `${item.card.name} — Choose Absorb Targets (A${reqAbs})`,
            description:
              selectCount === 1 && remainingNeeded > 1
                ? `Select a controlled card to Absorb (${remainingNeeded} more Absorb unit(s) needed for ${item.card.name}).`
                : `Select ${selectCount} controlled card${selectCount > 1 ? 's' : ''} to Absorb for ${item.card.name}.`,
            minTargets: selectCount,
            maxTargets: selectCount,
            candidates,
            continuation: {
              kind: 'COMMIT_STACK_PLAY_COST',
              step: 'ABSORB',
              stackItem: item,
              remainingAbsorbUnits: remainingNeeded,
              accumulated: {
                ...preselected,
                attachedMpHandIndices: attachIndices,
                absorbTargetInstanceIds: alreadyPickedIds,
                discardCostIndices:
                  discardIndices.length > 0 ? discardIndices : preselected.discardCostIndices,
                obliterateCostIndices:
                  obliterateIndices.length > 0
                    ? obliterateIndices
                    : preselected.obliterateCostIndices,
                buryCostIndices:
                  buryIndices.length > 0 ? buryIndices : preselected.buryCostIndices,
              },
            },
            canCancel: false,
          },
        },
      };
    }
  }

  // Step 7: Sorcerers MP cost (MP#)
  let mpHandIndices: number[] = [];
  let mpPoolCount = 0;
  let mpReserveSpend = new Map<string, number>();
  if (effCost.sorcererMp > 0) {
    const reqMp = effCost.sorcererMp;
    const mpCandidates = collectMpCostCandidates(payerState, reservedSet);
    if (mpCandidates.length < reqMp) {
      return {
        status: 'UNAFFORDABLE',
        reason: `Requires ${reqMp} MP (only ${mpCandidates.length} MP available).`,
      };
    }
    let resolvedMp = false;
    if (preselected.mpCostSources) {
      const parsed = parseMpCostSourceIds(preselected.mpCostSources, mpCandidates);
      if (parsed.valid && preselected.mpCostSources.length === reqMp) {
        mpHandIndices = parsed.handIndices;
        mpPoolCount = parsed.poolCount;
        mpReserveSpend = parsed.reserveSpend;
        resolvedMp = true;
      }
    }
    if (!resolvedMp) {
      if (shouldPromptMpPayment(mpCandidates, reqMp)) {
        return {
          status: 'PROMPT',
          state: {
            ...state,
            lastError: null,
            promptCancelSnapshot: null,
            pendingPrompt: {
              kind: 'CHOOSE_COST_CARDS',
              player: payerId,
              title: `${item.card.name} — Choose ${reqMp} MP to Pay`,
              description: `Choose which ${reqMp} MP card${reqMp > 1 ? 's' : ''} (or reserve MP) to spend for ${item.card.name}.`,
              minTargets: reqMp,
              maxTargets: reqMp,
              candidates: mpCandidates,
              continuation: {
                kind: 'COMMIT_STACK_PLAY_COST',
                step: 'MP',
                stackItem: item,
                accumulated: {
                  ...preselected,
                  attachedMpHandIndices: attachIndices,
                  absorbTargetInstanceIds:
                    absorbTargetIds.length > 0
                      ? absorbTargetIds
                      : preselected.absorbTargetInstanceIds,
                  discardCostIndices:
                    discardIndices.length > 0 ? discardIndices : preselected.discardCostIndices,
                  obliterateCostIndices:
                    obliterateIndices.length > 0
                      ? obliterateIndices
                      : preselected.obliterateCostIndices,
                  buryCostIndices:
                    buryIndices.length > 0 ? buryIndices : preselected.buryCostIndices,
                },
              },
              canCancel: false,
            },
          },
        };
      }
      const parsed = parseMpCostSourceIds(
        mpCandidates.slice(0, reqMp).map((c) => c.id),
        mpCandidates
      );
      mpHandIndices = parsed.handIndices;
      mpPoolCount = parsed.poolCount;
      mpReserveSpend = parsed.reserveSpend;
    }
    mpHandIndices.forEach((idx) => reservedSet.add(idx));
  }

  // Step 8: Machines Power cost (volatile pool spent first, then multi-Store picker when 2+ Stores have excess)
  const poolPowerUsed = Math.min(
    Math.max(0, payerState.resources.machinePower),
    effCost.machinePower
  );
  const storePowerNeeded = effCost.machinePower - poolPowerUsed;
  let storePowerSpend = new Map<string, number>();
  if (storePowerNeeded > 0) {
    const storeInfo = collectStorePowerCostCandidates(state, payerId);
    if (storeInfo.candidates.length < storePowerNeeded) {
      return {
        status: 'UNAFFORDABLE',
        reason: `Requires ${effCost.machinePower}P.`,
      };
    }
    let resolvedStorePower = false;
    if (preselected.machinePowerSources) {
      const parsed = parseStorePowerSourceIds(
        preselected.machinePowerSources,
        storeInfo.candidates
      );
      if (parsed.valid && preselected.machinePowerSources.length === storePowerNeeded) {
        storePowerSpend = parsed.storeSpend;
        resolvedStorePower = true;
      }
    }
    if (!resolvedStorePower) {
      if (
        shouldPromptStorePowerPayment(
          storeInfo.candidates,
          storeInfo.storeInstanceCount,
          storePowerNeeded
        )
      ) {
        return {
          status: 'PROMPT',
          state: {
            ...state,
            lastError: null,
            promptCancelSnapshot: null,
            pendingPrompt: {
              kind: 'CHOOSE_COST_CARDS',
              player: payerId,
              title: `${item.card.name} — Choose ${storePowerNeeded} Stored Power`,
              description: `Choose which Store card(s) to spend ${storePowerNeeded} Stored Power from for ${item.card.name}.`,
              minTargets: storePowerNeeded,
              maxTargets: storePowerNeeded,
              candidates: storeInfo.candidates,
              continuation: {
                kind: 'COMMIT_STACK_PLAY_COST',
                step: 'MACHINE_POWER',
                stackItem: item,
                accumulated: {
                  ...preselected,
                  attachedMpHandIndices: attachIndices,
                  absorbTargetInstanceIds:
                    absorbTargetIds.length > 0
                      ? absorbTargetIds
                      : preselected.absorbTargetInstanceIds,
                  discardCostIndices:
                    discardIndices.length > 0 ? discardIndices : preselected.discardCostIndices,
                  obliterateCostIndices:
                    obliterateIndices.length > 0
                      ? obliterateIndices
                      : preselected.obliterateCostIndices,
                  buryCostIndices:
                    buryIndices.length > 0 ? buryIndices : preselected.buryCostIndices,
                },
              },
              canCancel: false,
            },
          },
        };
      }
      const parsed = parseStorePowerSourceIds(
        storeInfo.candidates.slice(0, storePowerNeeded).map((c) => c.id),
        storeInfo.candidates
      );
      storePowerSpend = parsed.storeSpend;
    }
  }

  // All cost choices resolved — commit atomic cost deduction!
  const attachedMpCards: CardDefinition[] = [
    ...(item.attachedMpOnPlay ?? []),
    ...attachIndices.map((idx) => ({ ...payerState.hand[idx], isMpCard: true })),
  ];
  const costDiscardedCards = [
    ...cnHandIndices.map((idx) => payerState.hand[idx]),
    ...discardIndices.map((idx) => payerState.hand[idx]),
  ];
  const costBuriedCards = buryIndices.map((idx) => payerState.hand[idx]);
  const costObliteratedCards = obliterateIndices.map((idx) =>
    revertCardToOriginalFace({
      ...payerState.hand[idx],
      originalOwner: payerState.hand[idx].originalOwner ?? payerId,
    })
  );
  const costMpHandCards = mpHandIndices.map((idx) => payerState.hand[idx]);

  const saRemoveSet = new Set(cnSetAsideIndices);
  const usedSetAsideCards = cnSetAsideIndices
    .filter((i) => i >= 0 && i < payerState.chroniteSetAsideCards.length)
    .map((i) =>
      revertCardToOriginalFace({
        ...payerState.chroniteSetAsideCards[i],
        originalOwner: payerState.chroniteSetAsideCards[i].originalOwner ?? payerId,
      })
    );
  const remainingSetAsideCards = payerState.chroniteSetAsideCards.filter(
    (_, idx) => !saRemoveSet.has(idx)
  );

  const consumedActivePay =
    !effCost.costReductionBlocked &&
    effectiveCommittedPay !== null &&
    (cardHasFaction(item.card, 'Kingdom') ||
      hasFactionAccess(payerState, 'Kingdom', 2, undefined, state)) &&
    doesCardMatchPayFilter(item.card, effectiveCommittedPay.filter);

  const consumedPendingCostRed =
    !effCost.costReductionBlocked &&
    payerState.pendingCostReduction !== null &&
    payerState.pendingCostReduction.remainingTurns === undefined &&
    (payerState.pendingCostReduction.filter === 'ANY' ||
      (payerState.pendingCostReduction.filter === 'CHRONITES' &&
        cardHasFaction(item.card, 'Chronites')) ||
      (payerState.pendingCostReduction.filter === 'NON_CHRONITES' &&
        !cardHasFaction(item.card, 'Chronites')));

  const nextResources: PlayerResources = {
    ...payerState.resources,
    machineMaterial: Math.max(0, payerState.resources.machineMaterial - effCost.machineMaterial),
    machinePower: Math.max(0, payerState.resources.machinePower - poolPowerUsed),
    arenaCheers: Math.max(0, payerState.resources.arenaCheers - reqArenaC),
    arenaBoos: Math.max(0, payerState.resources.arenaBoos - reqArenaB),
    chroniteCn: Math.max(0, payerState.resources.chroniteCn - cnFromPool),
  };

  let workingState: MatchState = {
    ...state,
    zoneTransitionCountThisTurn:
      (state.zoneTransitionCountThisTurn ?? 0) +
      usedSetAsideCards.length +
      costObliteratedCards.length,
    players: {
      ...state.players,
      [payerId]: {
        ...payerState,
        hand: payerState.hand.filter((_, idx) => !reservedSet.has(idx)),
        oblivion: [...costObliteratedCards.reverse(), ...payerState.oblivion],
        chroniteSetAsideCards: remainingSetAsideCards,
        removedFromGame: [...payerState.removedFromGame, ...usedSetAsideCards],
        resources: nextResources,
        activePayDiscount:
          item.committedPay !== undefined || consumedActivePay ? null : payerState.activePayDiscount,
        pendingCostReduction: consumedPendingCostRed ? null : payerState.pendingCostReduction,
        reanimatorHandPlaysThisTurn:
          item.fromHand && cardHasFaction(item.card, 'Reanimators')
            ? payerState.reanimatorHandPlaysThisTurn + 1
            : payerState.reanimatorHandPlaysThisTurn,
      },
    },
  };

  for (const [storeInstId, spendAmt] of storePowerSpend.entries()) {
    workingState = updateBoardInstance(workingState, storeInstId, (inst) => ({
      ...inst,
      customCounters: {
        ...inst.customCounters,
        storedPower: Math.max(0, (inst.customCounters?.storedPower ?? 0) - spendAmt),
      },
    }));
  }

  for (const dc of costDiscardedCards) {
    workingState = sendCardToDiscard(workingState, payerId, dc, { fromHand: true });
  }
  for (const bc of costBuriedCards) {
    if (workingState.stage === 'GAME_OVER') break;
    workingState = buryCard(workingState, payerId, bc, 'HAND', api);
  }
  for (const mpCard of costMpHandCards) {
    workingState = sendCardToDiscard(workingState, payerId, mpCard, {
      forceMp: true,
      fromHand: true,
    });
  }

  const absorbedOnPlay: AbsorbedCardEntry[] = [...(item.absorbedOnPlay ?? [])];
  for (const absId of absorbTargetIds) {
    let foundAbs = findBoardInstance(workingState, absId);
    if (!foundAbs) continue;
    for (const h of getEffectiveHooksForInstance(foundAbs.instance)) {
      if (h.onBeforeLeaveField) {
        const latestSelf = findBoardInstance(workingState, absId)?.instance ?? foundAbs.instance;
        workingState = h.onBeforeLeaveField({
          state: workingState,
          self: latestSelf,
          owner: latestSelf.controller,
          reason: `${item.card.name} Absorb cost`,
          api,
        });
      }
    }
    foundAbs = findBoardInstance(workingState, absId);
    if (!foundAbs) continue;
    const absInst = foundAbs.instance;
    const absOwner = foundAbs.playerId;
    const ownerP = workingState.players[absOwner];
    const nextFront =
      foundAbs.row === 'front'
        ? ownerP.frontSlots.map((s, idx) => (idx === foundAbs.slotIndex ? null : s))
        : ownerP.frontSlots;
    const nextBack =
      foundAbs.row === 'back'
        ? ownerP.backSlots.map((s, idx) => (idx === foundAbs.slotIndex ? null : s))
        : ownerP.backSlots;
    workingState = {
      ...workingState,
      players: {
        ...workingState.players,
        [absOwner]: {
          ...ownerP,
          frontSlots: nextFront,
          backSlots: nextBack,
        },
      },
    };
    workingState = removeFromShelterLists(workingState, absOwner, absInst.instanceId);
    workingState = normalizePlayerBoardSlots(workingState, absOwner);
    if (absInst.attachedMp.length > 0) {
      workingState = orphanCardsForPlayer(workingState, absInst.owner, absInst.attachedMp, {
        forceMp: true,
        reason: `${absInst.card.name} was Absorbed`,
      });
    }
    for (const att of absInst.attachedActiveCards ?? []) {
      workingState = sendCardToDiscard(workingState, att.owner, att.card);
    }
    workingState = releaseBanishedUnder(workingState, absInst, `${absInst.card.name} Absorbed`);
    const rawAbsCard = absInst.mimicOriginalCard ?? absInst.card;
    const isHusk = rawAbsCard.faceState === 'HUSK';
    absorbedOnPlay.push(
      buildAbsorbedEntry(rawAbsCard, absInst.owner, workingState.nextEventSeq, {
        faceDownHusk: isHusk,
      })
    );
    for (const sub of absInst.absorbedCards ?? []) {
      absorbedOnPlay.push(sub);
    }
  }

  let mpNote = '';
  if (effCost.sorcererMp > 0) {
    const nonHand = applyNonHandMpSpend(
      workingState,
      payerId,
      mpPoolCount,
      mpReserveSpend,
      api
    );
    workingState = nonHand.state;
    mpNote = formatMpSpendNote(costMpHandCards.length, nonHand.paidPool, nonHand.paidReserve);
  }

  // Destroy committed destroySourceOnPay board card (e.g. Wealth) right as play cost is paid
  if (
    effectiveCommittedPay?.destroySourceOnPay &&
    effectiveCommittedPay.sourceInstanceId &&
    workingState.stage !== 'GAME_OVER'
  ) {
    const paySourceFound = findBoardInstance(workingState, effectiveCommittedPay.sourceInstanceId);
    if (paySourceFound) {
      workingState = destroyBoardCard(
        workingState,
        paySourceFound.playerId,
        paySourceFound.row,
        paySourceFound.slotIndex,
        'SYSTEM',
        `destroyed by ${effectiveCommittedPay.sourceName} Pay`,
        { fromCardOrFactionEffect: true }
      );
    }
  }

  const notes: string[] = [];
  if (costDiscardedCards.length > 0) {
    notes.push(`discarded ${costDiscardedCards.map((c) => c.name).join(', ')}`);
  }
  if (costBuriedCards.length > 0) {
    notes.push(`buried ${costBuriedCards.map((c) => c.name).join(', ')}`);
  }
  if (costObliteratedCards.length > 0) {
    notes.push(`obliterated ${costObliteratedCards.map((c) => c.name).join(', ')}`);
  }
  if (absorbTargetIds.length > 0) {
    notes.push(`absorbed ${absorbTargetIds.length} card(s)`);
  }
  if (usedSetAsideCards.length > 0) {
    notes.push(`used ${usedSetAsideCards.length} set-aside CN`);
  }
  if (mpNote) notes.push(`paid ${mpNote}`);
  if (attachIndices.length > 0) notes.push(`attached ${attachIndices.length} MP`);
  if (asPurityToken) notes.push('played as Purity Token');
  if (effCost.usedAlternateCost) notes.push('alternate cost');
  if (effectiveCommittedPay && consumedActivePay) {
    notes.push(`consumed ${effectiveCommittedPay.sourceName} Pay ${effectiveCommittedPay.amount}`);
  }

  return {
    status: 'PAID',
    state: workingState,
    attachedMpCards,
    absorbedOnPlay,
    usedAlternateCost: effCost.usedAlternateCost,
    costNote: notes.length > 0 ? ` (${notes.join('; ')})` : '',
  };
}
