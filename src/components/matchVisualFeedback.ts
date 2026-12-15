import { getEffectiveBoardAtk, getEffectiveBoardHp, getShelterProvider } from '../engine/reducer';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  EngineEvent,
  MatchState,
  PlayerId,
} from '../engine/types';
import { resolveTokenFace } from './tokenFace';

export type FloatingBadgeTone = 'damage' | 'heal' | 'buff' | 'mp' | 'shelter' | 'resource' | 'destroy';

export interface BoardInstanceVisualPulse {
  instanceId: string;
  flash: 'damage' | 'heal' | 'buff' | 'mp' | 'shelter';
  badges: Array<{ text: string; tone: FloatingBadgeTone }>;
  expiresAt: number;
}

export interface DestroyedSlotGhost {
  slotKey: string; // `${playerId}:${row}:${slotIndex}`
  displayName: string;
  fate: 'DESTROYED' | 'OBLITERATED';
  expiresAt: number;
}

export interface PlayerVisualPulse {
  playerId: PlayerId;
  badges: Array<{ text: string; tone: FloatingBadgeTone }>;
  lifeDelta: number;
  expiresAt: number;
}

export interface TriggeredBoardInstancePulse {
  instanceId: string;
  label: string;
  targetInstanceIds: string[];
  expiresAt: number;
}

export interface DiffedVisualFeedback {
  boardPulses: Record<string, BoardInstanceVisualPulse>;
  slotGhosts: Record<string, DestroyedSlotGhost>;
  playerPulses: Partial<Record<PlayerId, PlayerVisualPulse>>;
  triggeredInstances: Record<string, TriggeredBoardInstancePulse>;
}

interface IndexedInst {
  playerId: PlayerId;
  row: BoardRow;
  slotIndex: number;
  inst: BoardCardInstance;
  atk: number | null;
  hp: number | null;
  mpCount: number;
  sheltered: boolean;
}

function indexBoardInstances(state: MatchState): Map<string, IndexedInst> {
  const map = new Map<string, IndexedInst>();
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    p.frontSlots.forEach((inst, slotIndex) => {
      if (!inst) return;
      map.set(inst.instanceId, {
        playerId: pid,
        row: 'front',
        slotIndex,
        inst,
        atk: getEffectiveBoardAtk(state, inst.controller, inst),
        hp: getEffectiveBoardHp(inst),
        mpCount: inst.attachedMp.length,
        sheltered: getShelterProvider(state, inst.controller, inst.instanceId) !== null,
      });
    });
    p.backSlots.forEach((inst, slotIndex) => {
      if (!inst) return;
      map.set(inst.instanceId, {
        playerId: pid,
        row: 'back',
        slotIndex,
        inst,
        atk: getEffectiveBoardAtk(state, inst.controller, inst),
        hp: getEffectiveBoardHp(inst),
        mpCount: inst.attachedMp.length,
        sheltered: getShelterProvider(state, inst.controller, inst.instanceId) !== null,
      });
    });
  }
  return map;
}

/**
 * Compares two consecutive MatchState snapshots and produces short-lived floating
 * combat/effect callouts (-X HP, +X ATK, Drained, Sheltered!, Destroyed/Obliterated, +LV, +Cheer/Boo).
 */
export function diffMatchStatesForVisualFeedback(
  prev: MatchState,
  next: MatchState,
  nowMs: number,
  durationMs = 1150
): DiffedVisualFeedback | null {
  if (prev === next || prev.stage === 'PRE_GAME' || next.stage === 'PRE_GAME') {
    return null;
  }
  // Ignore full match resets / rematches
  if (next.nextEventSeq < prev.nextEventSeq || (prev.stage === 'GAME_OVER' && next.stage !== 'GAME_OVER')) {
    return null;
  }

  const prevMap = indexBoardInstances(prev);
  const nextMap = indexBoardInstances(next);
  const expiresAt = nowMs + durationMs;

  const boardPulses: Record<string, BoardInstanceVisualPulse> = {};
  const slotGhosts: Record<string, DestroyedSlotGhost> = {};
  const playerPulses: Partial<Record<PlayerId, PlayerVisualPulse>> = {};
  const triggeredInstances: Record<string, TriggeredBoardInstancePulse> = {};
  const triggerExpiresAt = nowMs + 1600;

  let anyChange = false;

  // 1. Diff surviving board instances
  for (const [instanceId, cur] of nextMap.entries()) {
    const old = prevMap.get(instanceId);
    if (!old) continue;

    const badges: Array<{ text: string; tone: FloatingBadgeTone }> = [];
    let primaryFlash: BoardInstanceVisualPulse['flash'] | null = null;

    if (old.hp !== null && cur.hp !== null && cur.hp !== old.hp) {
      const hpDelta = cur.hp - old.hp;
      if (hpDelta < 0) {
        badges.push({ text: `${hpDelta} HP`, tone: 'damage' });
        primaryFlash = 'damage';
      } else {
        badges.push({ text: `+${hpDelta} HP`, tone: 'heal' });
        primaryFlash = 'heal';
      }
    }

    if (old.atk !== null && cur.atk !== null && cur.atk !== old.atk) {
      const atkDelta = cur.atk - old.atk;
      badges.push({
        text: `${atkDelta > 0 ? `+${atkDelta}` : atkDelta} ATK`,
        tone: atkDelta > 0 ? 'buff' : 'damage',
      });
      if (!primaryFlash) primaryFlash = atkDelta > 0 ? 'buff' : 'damage';
    }

    if (cur.mpCount !== old.mpCount) {
      const mpDelta = cur.mpCount - old.mpCount;
      badges.push({
        text: mpDelta < 0 ? `Drained ${Math.abs(mpDelta)}` : `+${mpDelta} MP`,
        tone: 'mp',
      });
      if (!primaryFlash) primaryFlash = 'mp';
    }

    if (!old.sheltered && cur.sheltered) {
      badges.push({ text: 'Sheltered!', tone: 'shelter' });
      if (!primaryFlash) primaryFlash = 'shelter';
    }

    if (badges.length > 0 && primaryFlash) {
      boardPulses[instanceId] = {
        instanceId,
        flash: primaryFlash,
        badges: badges.slice(0, 2),
        expiresAt,
      };
      anyChange = true;
    }
  }

  // 2. Detect board instances that left the field into Discard or Oblivion
  const recentLogs = next.actionLog
    .filter((ev) => ev.id >= prev.nextEventSeq)
    .map((ev) => ev.message)
    .join(' ');
  const hadObliterate = /\bobliterat/i.test(recentLogs);

  for (const [instanceId, old] of prevMap.entries()) {
    if (nextMap.has(instanceId)) continue;
    const ownerPPrev = prev.players[old.inst.owner];
    const ownerPNext = next.players[old.inst.owner];
    const enteredOblivion = ownerPNext.oblivion.length > ownerPPrev.oblivion.length;
    const enteredDiscard = ownerPNext.discard.length > ownerPPrev.discard.length;
    if (!enteredDiscard && !enteredOblivion) continue;

    // Only place ghost on currently empty regular slots so we don't collide with replacement cards
    const curRowSlots =
      old.row === 'front'
        ? next.players[old.playerId].frontSlots
        : next.players[old.playerId].backSlots;
    if (curRowSlots[old.slotIndex] !== null && curRowSlots[old.slotIndex] !== undefined) continue;

    const slotKey = `${old.playerId}:${old.row}:${old.slotIndex}`;
    const tok = resolveTokenFace({ card: old.inst.card, inst: old.inst });
    slotGhosts[slotKey] = {
      slotKey,
      displayName: tok.displayName,
      fate: enteredOblivion && hadObliterate ? 'OBLITERATED' : 'DESTROYED',
      expiresAt: nowMs + 900,
    };
    anyChange = true;
  }

  // 3. Diff player HP & Wave-1 signature resources
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const oldP = prev.players[pid];
    const curP = next.players[pid];
    const badges: Array<{ text: string; tone: FloatingBadgeTone }> = [];
    const lifeDelta = curP.life - oldP.life;

    if (lifeDelta < 0) {
      badges.push({ text: `${lifeDelta} HP`, tone: 'damage' });
    } else if (lifeDelta > 0) {
      badges.push({ text: `+${lifeDelta} HP`, tone: 'heal' });
    }

    const lvDelta = curP.resources.kingdomLv - oldP.resources.kingdomLv;
    if (lvDelta > 0) {
      badges.push({ text: `+${lvDelta} LV`, tone: 'resource' });
    }

    const cheerDelta = curP.resources.arenaCheers - oldP.resources.arenaCheers;
    if (cheerDelta > 0) {
      badges.push({ text: `+${cheerDelta} Cheer${cheerDelta > 1 ? 's' : ''}`, tone: 'resource' });
    }

    const booDelta = curP.resources.arenaBoos - oldP.resources.arenaBoos;
    if (booDelta > 0) {
      badges.push({ text: `+${booDelta} Boo${booDelta > 1 ? 's' : ''}`, tone: 'resource' });
    }

    if (badges.length > 0) {
      playerPulses[pid] = {
        playerId: pid,
        badges: badges.slice(0, 2),
        lifeDelta,
        expiresAt,
      };
      anyChange = true;
    }
  }

  // 4. Detect board cards whose (Auto) / (Play) / Gene / activated abilities just triggered
  const prevStackIds = new Set(prev.replyChain.items.map((it) => it.id));
  for (const item of next.replyChain.items) {
    if (prevStackIds.has(item.id)) continue;
    if (item.kind === 'ACTIVATE_CARD_EFFECT' && item.sourceInstanceId && nextMap.has(item.sourceInstanceId)) {
      triggeredInstances[item.sourceInstanceId] = {
        instanceId: item.sourceInstanceId,
        label: '⚡ Triggered',
        targetInstanceIds: [],
        expiresAt: triggerExpiresAt,
      };
      anyChange = true;
    }
  }

  const newTriggerEvents = next.actionLog.filter(
    (ev) =>
      ev.id >= prev.nextEventSeq &&
      (ev.kind === 'EFFECT' || ev.kind === 'RESOLVE' || ev.kind === 'REPLY')
  );

  for (const ev of newTriggerEvents) {
    const extEv = ev as EngineEvent & {
      sourceInstanceId?: string;
      targetInstanceIds?: string[];
    };
    let sourceId: string | null =
      extEv.sourceInstanceId && nextMap.has(extEv.sourceInstanceId)
        ? extEv.sourceInstanceId
        : null;

    if (!sourceId) {
      // Fallback: match the earliest-mentioned surviving board card (preferring ev.actor's board)
      const msgLower = ev.message.toLowerCase();
      if (!NOISE_PHASE_RE.test(ev.message)) {
        let bestId: string | null = null;
        let bestPos = Number.POSITIVE_INFINITY;
        let bestActorMatch = false;
        let bestNameLen = 0;

        for (const [candId, entry] of nextMap.entries()) {
          const tok = resolveTokenFace({ card: entry.inst.card, inst: entry.inst });
          const candidateNames = [tok.displayName, entry.inst.card.name]
            .map((n) => n.trim())
            .filter((n) => n.length >= 3);
          for (const rawName of candidateNames) {
            const pos = msgLower.indexOf(rawName.toLowerCase());
            if (pos < 0 || pos > 48) continue;
            const actorMatch = ev.actor !== 'SYSTEM' && entry.inst.controller === ev.actor;
            const isBetter =
              (actorMatch && !bestActorMatch) ||
              (actorMatch === bestActorMatch &&
                (pos < bestPos || (pos === bestPos && rawName.length > bestNameLen)));
            if (isBetter) {
              bestId = candId;
              bestPos = pos;
              bestActorMatch = actorMatch;
              bestNameLen = rawName.length;
            }
          }
        }
        sourceId = bestId;
      }
    }

    if (!sourceId) continue;

    const triggerLabel = /\(Auto\)/i.test(ev.message)
      ? '⚡ (Auto)'
      : /\(Play\)|\bInitialize\b/i.test(ev.message)
        ? '⚡ (Play)'
        : /\bGene\b/i.test(ev.message)
          ? '⚡ Gene'
          : '⚡ Triggered';

    const explicitTargets = Array.isArray(extEv.targetInstanceIds)
      ? extEv.targetInstanceIds.filter((tid) => tid !== sourceId && nextMap.has(tid))
      : [];
    const fallbackTargets =
      explicitTargets.length > 0
        ? explicitTargets
        : Object.keys(boardPulses)
            .filter((tid) => tid !== sourceId)
            .slice(0, 2);

    const existing = triggeredInstances[sourceId];
    const mergedTargets = Array.from(
      new Set([...(existing?.targetInstanceIds ?? []), ...fallbackTargets])
    ).slice(0, 3);

    triggeredInstances[sourceId] = {
      instanceId: sourceId,
      label: existing && existing.label !== '⚡ Triggered' ? existing.label : triggerLabel,
      targetInstanceIds: mergedTargets,
      expiresAt: triggerExpiresAt,
    };
    anyChange = true;
  }

  return anyChange ? { boardPulses, slotGhosts, playerPulses, triggeredInstances } : null;
}

export interface LastActionSpotlight {
  event: EngineEvent;
  matchedCard: CardDefinition | null;
}

const NOISE_PHASE_RE = /\b(Start phase \(S\)|Draw phase \(D\)|Group phase \(G\)|Combat phase \(C\)|Regroup phase \(R\)|End phase \(E\)|passed reply priority|passed GS)\b/i;

/**
 * Finds the most recent meaningful gameplay event from `state.actionLog` and resolves
 * any referenced playable card from `cardCatalog` so players can see & hover what just happened.
 */
export function resolveLastActionSpotlight(
  state: MatchState,
  cardCatalog: ReadonlyMap<string, CardDefinition>
): LastActionSpotlight | null {
  // actionLog stores newest events at index 0 in some places or appended — check id ordering!
  if (state.actionLog.length === 0) return null;
  const newestFirst =
    state.actionLog.length < 2 || state.actionLog[0].id >= state.actionLog[state.actionLog.length - 1].id
      ? state.actionLog
      : [...state.actionLog].reverse();

  let picked: EngineEvent | null = null;
  for (const ev of newestFirst) {
    if (ev.kind === 'ERROR') continue;
    if (ev.kind === 'INFO' && NOISE_PHASE_RE.test(ev.message)) continue;
    picked = ev;
    break;
  }
  if (!picked) {
    picked = newestFirst.find((e) => e.kind !== 'ERROR') ?? null;
  }
  if (!picked) return null;

  // Match longest card name mentioned in the event message for optional hover preview
  let bestCard: CardDefinition | null = null;
  let bestLen = 0;
  const msgLower = picked.message.toLowerCase();
  for (const card of cardCatalog.values()) {
    if (card.layout === 'Rules' || card.layout === 'Back') continue;
    const name = card.name.trim();
    if (name.length < 4 || name.length <= bestLen) continue;
    if (msgLower.includes(name.toLowerCase())) {
      bestCard = card;
      bestLen = name.length;
    }
  }

  return {
    event: picked,
    matchedCard: bestCard,
  };
}
