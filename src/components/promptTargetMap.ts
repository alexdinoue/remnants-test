import type {
  BoardRow,
  MatchState,
  PendingPrompt,
  PlayerId,
  PromptCandidate,
} from '../engine/types';

export interface IndexedPromptTargets {
  prompt: Exclude<PendingPrompt, { kind: 'DISCARD_TO_HAND_LIMIT' | 'CHOOSE_OPTION' }>;
  isSingleImmediate: boolean;
  isCostPrompt: boolean;
  minTargets: number;
  maxTargets: number;
  byBoardInstanceId: Map<string, PromptCandidate>;
  byBoardSlotKey: Map<string, PromptCandidate>;
  byPlayerId: Map<PlayerId, PromptCandidate>;
  byHandSlotKey: Map<string, PromptCandidate>;
  bySetAsideSlotKey: Map<string, PromptCandidate>;
  byStackItemId: Map<string, PromptCandidate>;
}

export function makeBoardSlotPromptKey(
  owner: PlayerId,
  row: BoardRow,
  slotIndex: number
): string {
  return `${owner}:${row}:${slotIndex}`;
}

export function makeHandSlotPromptKey(owner: PlayerId, index: number): string {
  return `${owner}:${index}`;
}

export function makeSetAsideSlotPromptKey(owner: PlayerId, index: number): string {
  return `${owner}:${index}`;
}

/**
 * Indexes `state.pendingPrompt.candidates` by `TargetRef` so players can click
 * directly on BoardCardTiles, empty BoardSlots, Player HP pills, HandZone cards,
 * and Reply Chain stack rows instead of hunting through text-only prompt buttons.
 */
export function buildPromptTargetIndex(
  state: MatchState,
  viewerSeat: PlayerId,
  isObserver: boolean
): IndexedPromptTargets | null {
  if (isObserver) return null;
  const prompt = state.pendingPrompt;
  if (
    !prompt ||
    prompt.player !== viewerSeat ||
    prompt.kind === 'DISCARD_TO_HAND_LIMIT' ||
    prompt.kind === 'CHOOSE_OPTION'
  ) {
    return null;
  }

  const minTargets = prompt.kind === 'SORCERERS_GS_CHOOSE_CARD' ? 1 : prompt.minTargets;
  const maxTargets = prompt.kind === 'SORCERERS_GS_CHOOSE_CARD' ? 1 : prompt.maxTargets;
  const isSingleImmediate = maxTargets === 1;
  const isCostPrompt = prompt.kind === 'CHOOSE_COST_CARDS';

  const byBoardInstanceId = new Map<string, PromptCandidate>();
  const byBoardSlotKey = new Map<string, PromptCandidate>();
  const byPlayerId = new Map<PlayerId, PromptCandidate>();
  const byHandSlotKey = new Map<string, PromptCandidate>();
  const bySetAsideSlotKey = new Map<string, PromptCandidate>();
  const byStackItemId = new Map<string, PromptCandidate>();

  for (const cand of prompt.candidates) {
    // Support Chronites CN cost picker IDs (`cn-hand:<idx>` & `cn-setaside:<idx>`) regardless of TargetRef shape
    if (cand.id.startsWith('cn-hand:')) {
      const idx = Number(cand.id.slice('cn-hand:'.length));
      if (Number.isInteger(idx) && idx >= 0) {
        byHandSlotKey.set(makeHandSlotPromptKey(prompt.player, idx), cand);
      }
    } else if (cand.id.startsWith('cn-setaside:')) {
      const idx = Number(cand.id.slice('cn-setaside:'.length));
      if (Number.isInteger(idx) && idx >= 0) {
        bySetAsideSlotKey.set(makeSetAsideSlotPromptKey(prompt.player, idx), cand);
      }
    }

    const ref = cand.ref;
    switch (ref.kind) {
      case 'BOARD_CARD':
        // Keep first candidate if multiple sub-charges share an instance (e.g. Mana Battery HP 1 & 2)
        if (!byBoardInstanceId.has(ref.instanceId)) {
          byBoardInstanceId.set(ref.instanceId, cand);
        }
        break;
      case 'BOARD_SLOT':
        byBoardSlotKey.set(makeBoardSlotPromptKey(ref.owner, ref.row, ref.slotIndex), cand);
        break;
      case 'PLAYER':
        byPlayerId.set(ref.playerId, cand);
        break;
      case 'HAND_INDEX':
        byHandSlotKey.set(makeHandSlotPromptKey(ref.owner, ref.index), cand);
        break;
      case 'MP_ZONE_CARD':
        if (ref.zone === 'HAND') {
          byHandSlotKey.set(makeHandSlotPromptKey(ref.owner, ref.index), cand);
        }
        break;
      case 'STACK_ITEM':
        byStackItemId.set(ref.stackItemId, cand);
        break;
      default: {
        const genericRef = ref as unknown as {
          kind?: string;
          zone?: string;
          owner?: PlayerId;
          index?: number;
        };
        if (
          (genericRef.kind === 'SET_ASIDE_INDEX' ||
            genericRef.kind === 'CHRONITE_SET_ASIDE' ||
            genericRef.zone === 'SET_ASIDE') &&
          typeof genericRef.index === 'number'
        ) {
          bySetAsideSlotKey.set(
            makeSetAsideSlotPromptKey(genericRef.owner ?? prompt.player, genericRef.index),
            cand
          );
        }
        break;
      }
    }
  }

  return {
    prompt,
    isSingleImmediate,
    isCostPrompt,
    minTargets,
    maxTargets,
    byBoardInstanceId,
    byBoardSlotKey,
    byPlayerId,
    byHandSlotKey,
    bySetAsideSlotKey,
    byStackItemId,
  };
}

/**
 * Handles clicking a board instance when a multi-charge prompt (e.g. Mana Battery 1st & 2nd HP)
 * has multiple candidates pointing to the same `instanceId`: selects the next unselected charge,
 * or deselects the last selected charge when all charges on that instance are already selected.
 */
export function findNextInstancePromptCandidateId(
  candidates: ReadonlyArray<PromptCandidate>,
  instanceId: string,
  selectedIds: ReadonlyArray<string>
): string | null {
  const matching = candidates.filter(
    (c) => c.ref.kind === 'BOARD_CARD' && c.ref.instanceId === instanceId
  );
  if (matching.length === 0) return null;
  if (matching.length === 1) return matching[0].id;
  const unselected = matching.find((c) => !selectedIds.includes(c.id));
  if (unselected) return unselected.id;
  return matching[matching.length - 1].id;
}
