import {
  findBoardInstance,
  sendCardToDiscard,
  updateBoardInstance,
} from './board';
import { getCardHooks } from './cards';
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
    if (!inst) return sum;
    const reserveHook = getCardHooks(inst.card)?.getReserveMp;
    return reserveHook ? sum + Math.max(0, reserveHook(inst)) : sum;
  }, 0);
}

/**
 * Collects every individual selectable MP payment source (Hand facedown MP cards,
 * Sandbox pool MP points, and any board card reserve MP hooks) for interactive cost choice.
 */
export function collectMpCostCandidates(
  player: PlayerState,
  excludeHandIndices?: Set<number>
): PromptCandidate[] {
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
  for (const inst of [...player.frontSlots, ...player.backSlots]) {
    if (!inst) continue;
    const hooks = getCardHooks(inst.card);
    const reserve = hooks?.getReserveMp ? Math.max(0, hooks.getReserveMp(inst)) : 0;
    if (reserve <= 0) continue;
    for (let n = 1; n <= reserve; n++) {
      const display = hooks?.getReserveMpLabel
        ? hooks.getReserveMpLabel(inst, n, reserve)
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
  return candidates;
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
    const spendHook = getCardHooks(found.instance.card)?.spendReserveMp;
    if (!spendHook) continue;
    const res = spendHook({
      state: next,
      self: found.instance,
      owner: found.playerId,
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
        : `Hand #${idx + 1} · ${c.id} · ${c.cost || '0'} · ${c.type}${stats}`,
      ref: { kind: 'HAND_INDEX', owner: player.id, index: idx },
    };
  });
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
    next = updateBoardInstance(next, sourceInstanceId, (inst) => ({
      ...inst,
      attachedMp: remainingAttached,
    }));
    for (const c of drainedCards) {
      next = sendCardToDiscard(next, found.playerId, c, { forceMp: true });
    }
  }

  let totalDrained = takeAttached;
  let shortfall = count - takeAttached;
  if (shortfall > 0) {
    const p = next.players[found.playerId];
    const reserveIds = [...p.frontSlots, ...p.backSlots]
      .filter((inst) => {
        if (!inst) return false;
        const hook = getCardHooks(inst.card)?.getReserveMp;
        return hook ? hook(inst) > 0 : false;
      })
      .map((inst) => inst!.instanceId);

    for (const reserveId of reserveIds) {
      if (shortfall <= 0) break;
      const rf = findBoardInstance(next, reserveId);
      if (!rf) continue;
      const spendHook = getCardHooks(rf.instance.card)?.spendReserveMp;
      if (!spendHook) continue;
      const spent = spendHook({
        state: next,
        self: rf.instance,
        owner: rf.playerId,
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
