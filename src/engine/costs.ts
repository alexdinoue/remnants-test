import {
  findBoardInstance,
  sendCardToDiscard,
  updateBoardInstance,
} from './board';
import { getEffectiveHooksForInstance } from './cards';
import { checkAttachedMpEmptyHook, notifyAttachedMpDepleted } from './damage';
import type {
  EngineOpsApi,
  MatchState,
  PlayerId,
  PlayerState,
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
