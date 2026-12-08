import { getCardHooks } from './cards';
import { shuffleCards } from './decks';
import { DEFAULT_SLOTS_PER_ROW, normalizeLeadingOrder } from './factions';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  EngineEvent,
  LoyaltyAllocation,
  MatchState,
  PlayerId,
  PlayerResources,
  PlayerState,
  TurnPhase,
} from './types';

export const PHASE_SEQUENCE: TurnPhase[] = ['S', 'D', 'G', 'C', 'R', 'E'];

export const PHASE_LABELS: Record<TurnPhase, string> = {
  S: 'Start (S)',
  D: 'Draw (D)',
  G: 'Group (G)',
  C: 'Combat (C)',
  R: 'Regroup (R)',
  E: 'End (E)',
};

/** Official starting HP from General Game Order Step 10 & Core Concepts #2 */
export const STARTING_PLAYER_LIFE = 10;

/** Official opening hand size from General Game Order Step 13 */
export const OPENING_HAND_SIZE = 7;

export function otherPlayer(player: PlayerId): PlayerId {
  return player === 'P1' ? 'P2' : 'P1';
}

export function createInitialResources(loyalty: LoyaltyAllocation): PlayerResources {
  return {
    kingdomLv: 1,
    sorcererMp: 0,
    machineMaterial: (loyalty.Machines ?? 0) >= 1 ? 2 : 0,
    machinePower: 0,
    arenaCheers: 0,
    arenaBoos: 0,
    chroniteCn: 0,
  };
}

export function createPlayerState(
  id: PlayerId,
  name: string,
  loyalty: LoyaltyAllocation,
  options?: {
    deckName?: string;
    leadingOrder?: PlayerState['leadingLoyaltyOrder'];
    usesZal?: boolean;
    deck?: CardDefinition[];
  }
): PlayerState {
  return {
    id,
    name,
    deckName: options?.deckName ?? 'Sandbox Deck',
    life: STARTING_PLAYER_LIFE,
    maxLife: STARTING_PLAYER_LIFE,
    loyalty: { ...loyalty },
    leadingLoyaltyOrder: normalizeLeadingOrder(loyalty, options?.leadingOrder),
    usesZal: options?.usesZal ?? false,
    deck: options?.deck ? [...options.deck] : [],
    hand: [],
    frontSlots: Array.from({ length: DEFAULT_SLOTS_PER_ROW }, () => null),
    backSlots: Array.from({ length: DEFAULT_SLOTS_PER_ROW }, () => null),
    discard: [],
    oblivion: [],
    orphans: [],
    resources: createInitialResources(loyalty),
    playedMaxKingdomLvThisTurn: 0,
    kingdomLeveledThisTurn: false,
    kingdomSkippedBattleAndDraw: false,
    activePayDiscount: null,
    preventBattleDamageUntilStart: false,
    reanimatorHandPlaysThisTurn: 0,
    optUsed: {},
    gsStartChoiceDone: false,
    mulliganDone: false,
  };
}

export function makeBoardInstance(
  instanceId: string,
  card: CardDefinition,
  owner: PlayerId,
  row: BoardRow,
  slotIndex: number,
  exhausted: boolean,
  extras?: Partial<BoardCardInstance>
): BoardCardInstance {
  return {
    instanceId,
    card: { ...card, isMpCard: false },
    owner,
    row,
    slotIndex,
    currentAtk: card.atk,
    currentHp: card.hp,
    maxHp: card.hp,
    currentDur: card.dur,
    exhausted,
    flippedFromId: null,
    tempAtkRestore: null,
    tempAtkDeltaUntilEot: 0,
    tempAtkDeltaUntilCombatEnd: 0,
    shelteredIds: [],
    attachedMp: [],
    linkedTargetInstanceId: null,
    linkedTargetPlayerId: null,
    lockedExhaustedIds: [],
    lockedUntilStartOfPlayer: null,
    markedByInstanceIds: [],
    mimicOriginalCard: null,
    banishedUnder: [],
    autoRefilledEmptyMpThisTurn: false,
    damagePreventOptUsedThisTurn: false,
    preventDamageCharges: 0,
    deathtouchUntilEot: false,
    firestormSelfFinalHit: false,
    firestormDestroysThisTurn: 0,
    ...extras,
  };
}

export function isSlotLocked(
  state: MatchState,
  owner: PlayerId,
  row: BoardRow,
  slotIndex: number
): boolean {
  return state.lockedSlots.some(
    (m) => m.owner === owner && m.row === row && m.slotIndex === slotIndex
  );
}

/**
 * Computes canonical Average Cost per General Keywords #25:
 * average of all simultaneous numeric costs on a card, rounded down.
 */
export function getCardAverageCost(card: CardDefinition, zalTax = 1): number {
  const raw = (card.cost ?? '').trim().toUpperCase();
  if (!raw || raw === '0' || raw === '-' || raw === '—') return 0;
  const parts: number[] = [];
  const tokens = raw.split(/[\s,+/]+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok === 'T') {
      parts.push(zalTax);
      continue;
    }
    const tPlus = /^T\+(\d+)$/.exec(tok);
    if (tPlus) {
      parts.push(zalTax + Number(tPlus[1]));
      continue;
    }
    const numMatch = /(\d+)/.exec(tok);
    if (numMatch) {
      parts.push(Number(numMatch[1]));
    }
  }
  if (parts.length === 0) return 0;
  const sum = parts.reduce((acc, n) => acc + n, 0);
  return Math.floor(sum / parts.length);
}

/**
 * Checks whether a board card is Inactive via its card-specific `isInactive` hook
 * (for example, Immortal Construct while it has 0 attached cards).
 */
export function isBoardCardInactive(inst: BoardCardInstance): boolean {
  const customCheck = getCardHooks(inst.card)?.isInactive;
  if (customCheck) {
    return customCheck(inst);
  }
  return false;
}

export function getShelterProvider(
  state: MatchState,
  owner: PlayerId,
  instanceId: string
): BoardCardInstance | null {
  const p = state.players[owner];
  for (const inst of [...p.frontSlots, ...p.backSlots]) {
    if (inst && inst.shelteredIds.includes(instanceId)) {
      return inst;
    }
  }
  return null;
}

export function getEffectiveBoardAtk(
  state: MatchState,
  owner: PlayerId,
  inst: BoardCardInstance
): number | null {
  const statsHook = getCardHooks(inst.card)?.getBaseStats;
  const baseAtk = statsHook ? statsHook(inst).atk : inst.currentAtk;
  if (baseAtk === null) return null;

  let atk = baseAtk + inst.tempAtkDeltaUntilEot + inst.tempAtkDeltaUntilCombatEnd;
  const p = state.players[owner];
  for (const allySource of [...p.frontSlots, ...p.backSlots]) {
    if (!allySource || isBoardCardInactive(allySource)) continue;
    const modHook = getCardHooks(allySource.card)?.modifyAllyAtk;
    if (modHook) {
      atk += modHook({ state, self: allySource, ally: inst, owner });
    }
  }
  return Math.max(0, atk);
}

export function getEffectiveBoardHp(inst: BoardCardInstance): number | null {
  const statsHook = getCardHooks(inst.card)?.getBaseStats;
  if (statsHook) {
    return statsHook(inst).hp;
  }
  return inst.currentHp;
}

export function findBoardInstance(
  state: MatchState,
  instanceId: string
): { playerId: PlayerId; row: BoardRow; slotIndex: number; instance: BoardCardInstance } | null {
  for (const playerId of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[playerId];
    for (const row of ['front', 'back'] as BoardRow[]) {
      const slots = row === 'front' ? p.frontSlots : p.backSlots;
      for (let i = 0; i < slots.length; i++) {
        const inst = slots[i];
        if (inst && inst.instanceId === instanceId) {
          return { playerId, row, slotIndex: i, instance: inst };
        }
      }
    }
  }
  return null;
}

export function updateBoardInstance(
  state: MatchState,
  instanceId: string,
  updater: (inst: BoardCardInstance) => BoardCardInstance
): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found) return state;
  const p = state.players[found.playerId];
  const slots = found.row === 'front' ? [...p.frontSlots] : [...p.backSlots];
  slots[found.slotIndex] = updater(found.instance);
  return {
    ...state,
    players: {
      ...state.players,
      [found.playerId]: {
        ...p,
        frontSlots: found.row === 'front' ? slots : p.frontSlots,
        backSlots: found.row === 'back' ? slots : p.backSlots,
      },
    },
  };
}

export function removeFromShelterLists(
  state: MatchState,
  owner: PlayerId,
  instanceId: string
): MatchState {
  const p = state.players[owner];
  let changed = false;
  const clean = (slots: Array<BoardCardInstance | null>) =>
    slots.map((inst) => {
      if (!inst || !inst.shelteredIds.includes(instanceId)) return inst;
      changed = true;
      return { ...inst, shelteredIds: inst.shelteredIds.filter((id) => id !== instanceId) };
    });
  const frontSlots = clean(p.frontSlots);
  const backSlots = clean(p.backSlots);
  if (!changed) return state;
  return {
    ...state,
    players: {
      ...state.players,
      [owner]: { ...p, frontSlots, backSlots },
    },
  };
}

export function cloneWithoutHistory(state: MatchState): Omit<MatchState, 'history'> {
  const { history: _history, ...rest } = state;
  return structuredClone(rest);
}

export function pushEvent(
  state: MatchState,
  actor: PlayerId | 'SYSTEM',
  kind: EngineEvent['kind'],
  message: string
): MatchState {
  const event: EngineEvent = {
    id: state.nextEventSeq,
    turn: state.turnNumber,
    phase: state.phase,
    actor,
    kind,
    message,
  };
  return {
    ...state,
    nextEventSeq: state.nextEventSeq + 1,
    actionLog: [event, ...state.actionLog].slice(0, 150),
  };
}

export function snapshotHistory(state: MatchState): Array<Omit<MatchState, 'history'>> {
  return [...state.history, cloneWithoutHistory(state)].slice(-40);
}

export function markPlayerDefeated(
  state: MatchState,
  loser: PlayerId,
  reason: string
): MatchState {
  if (state.stage === 'GAME_OVER') return state;
  const winner = otherPlayer(loser);
  const next: MatchState = {
    ...state,
    stage: 'GAME_OVER',
    winner,
    winReason: reason,
    pendingPrompt: null,
    resolutionQueue: [],
    replyChain: {
      active: false,
      speedFloor: 0,
      items: [],
      passedBy: [],
    },
  };
  return pushEvent(
    next,
    'SYSTEM',
    'COMBAT',
    `GAME OVER — ${state.players[winner].name} wins! (${reason})`
  );
}

/**
 * Sends a card to owner's Discard. Enforces Sorcerers [L3]: all cards entering your discard become MP!
 */
export function sendCardToDiscard(
  state: MatchState,
  owner: PlayerId,
  card: CardDefinition,
  options?: { forceMp?: boolean; forceRevert?: boolean }
): MatchState {
  const p = state.players[owner];
  // Active Discard-to-Oblivion aura (e.g. Void Anchor E Exh): obliterate instead of entering discard!
  const replacedByOblivion = state.discardToOblivionAuras.some(
    (aura) => aura.targetPlayer === 'ALL' || aura.targetPlayer === owner
  );
  if (replacedByOblivion) {
    const obliterated: CardDefinition = { ...card, isMpCard: false };
    return {
      ...state,
      players: {
        ...state.players,
        [owner]: {
          ...p,
          oblivion: [obliterated, ...p.oblivion],
        },
      },
    };
  }
  const asMp = options?.forceRevert
    ? false
    : Boolean(options?.forceMp || card.isMpCard || (p.loyalty.Sorcerers ?? 0) >= 3);
  const storedCard: CardDefinition = { ...card, isMpCard: asMp };
  return {
    ...state,
    players: {
      ...state.players,
      [owner]: {
        ...p,
        discard: [storedCard, ...p.discard],
      },
    },
  };
}

/**
 * Sets detached/inactive cards aside in the owner's Orphans zone (not occupying slots).
 * Per General Keywords #14/#45 and General Turn Order Step 31, orphaned cards remain set aside
 * without triggering effects until they are discarded at the next End phase.
 */
export function orphanCardsForPlayer(
  state: MatchState,
  owner: PlayerId,
  cards: CardDefinition[],
  options?: { forceMp?: boolean; reason?: string }
): MatchState {
  if (cards.length === 0) return state;
  const p = state.players[owner];
  const storedCards = cards.map((card) => ({
    ...card,
    isMpCard: Boolean(options?.forceMp || card.isMpCard),
  }));
  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [owner]: {
        ...p,
        orphans: [...p.orphans, ...storedCards],
      },
    },
  };
  if (options?.reason) {
    const label = storedCards.every((c) => c.isMpCard)
      ? `${storedCards.length} attached MP card${storedCards.length === 1 ? '' : 's'}`
      : storedCards.map((c) => (c.isMpCard ? `MP (${c.name})` : c.name)).join(', ');
    next = pushEvent(
      next,
      owner,
      'INFO',
      `Orphaned ${label} (${options.reason}) — set aside until End phase.`
    );
  }
  return next;
}

export function drawCardsForPlayer(
  state: MatchState,
  playerId: PlayerId,
  count: number,
  reason?: string
): MatchState {
  if (count <= 0 || state.stage === 'GAME_OVER') return state;
  let next = state;
  let drawn = 0;
  let extraMachinesDraws = 0;

  for (let i = 0; i < count; i++) {
    if (next.stage === 'GAME_OVER') break;
    const player = next.players[playerId];

    if (player.deck.length === 0) {
      if ((player.loyalty.Sorcerers ?? 0) >= 3) {
        return markPlayerDefeated(
          next,
          playerId,
          `${player.name} attempted to draw from an empty deck (Sorcerers L3 forbids discard reshuffle).`
        );
      }

      if (player.discard.length === 0) {
        return markPlayerDefeated(
          next,
          playerId,
          `${player.name} attempted to draw with an empty deck and empty discard.`
        );
      }

      const { shuffled, nextSeed } = shuffleCards(player.discard, next.rngSeed);
      const machinesL4Bonus =
        (player.loyalty.Machines ?? 0) >= 4 && (player.optUsed['MACHINES_L4_RESHUFFLE'] ?? 0) < 1;

      next = {
        ...next,
        rngSeed: nextSeed,
        players: {
          ...next.players,
          [playerId]: {
            ...player,
            deck: shuffled,
            discard: [],
            optUsed: machinesL4Bonus
              ? { ...player.optUsed, MACHINES_L4_RESHUFFLE: 1 }
              : player.optUsed,
          },
        },
      };

      next = pushEvent(
        next,
        playerId,
        'INFO',
        `${player.name} shuffled ${shuffled.length} card(s) from Discard into a new Deck.${
          machinesL4Bonus ? ' Machines L4 (OPT): drawing 4 extra cards!' : ''
        }`
      );

      if (machinesL4Bonus) {
        extraMachinesDraws += 4;
      }
    }

    const latest = next.players[playerId];
    if (latest.deck.length === 0) {
      return markPlayerDefeated(
        next,
        playerId,
        `${latest.name} could not draw from an empty deck.`
      );
    }

    const [topCard, ...restDeck] = latest.deck;
    next = {
      ...next,
      players: {
        ...next.players,
        [playerId]: {
          ...latest,
          deck: restDeck,
          hand: [...latest.hand, topCard],
        },
      },
    };
    drawn += 1;
  }

  if (drawn > 0 && next.stage !== 'GAME_OVER') {
    next = pushEvent(
      next,
      playerId,
      'INFO',
      `${next.players[playerId].name} drew ${drawn} card${drawn > 1 ? 's' : ''}${
        reason ? ` (${reason})` : ''
      }. Hand: ${next.players[playerId].hand.length} · Deck: ${next.players[playerId].deck.length}.`
    );
  }

  if (extraMachinesDraws > 0 && next.stage !== 'GAME_OVER') {
    next = drawCardsForPlayer(next, playerId, extraMachinesDraws, 'Machines L4 reshuffle bonus');
  }

  return next;
}

export function revertTemporaryModifiers(
  state: MatchState,
  phaseBoundary: TurnPhase | 'END_OF_TURN'
): MatchState {
  let next = state;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = next.players[pid];
    let changed = false;
    const mapRow = (slots: Array<BoardCardInstance | null>) =>
      slots.map((inst) => {
        if (!inst) return inst;
        let updated = inst;
        if (
          inst.tempAtkRestore &&
          (phaseBoundary === 'END_OF_TURN' || inst.tempAtkRestore.untilPhase === phaseBoundary)
        ) {
          changed = true;
          updated = {
            ...updated,
            currentAtk: inst.tempAtkRestore.prevAtk,
            tempAtkRestore: null,
          };
        }
        if (
          (phaseBoundary === 'R' || phaseBoundary === 'END_OF_TURN') &&
          updated.tempAtkDeltaUntilCombatEnd !== 0
        ) {
          changed = true;
          updated = {
            ...updated,
            tempAtkDeltaUntilCombatEnd: 0,
          };
        }
        if (
          phaseBoundary === 'END_OF_TURN' &&
          (updated.tempAtkDeltaUntilEot !== 0 ||
            updated.deathtouchUntilEot ||
            updated.firestormDestroysThisTurn > 0 ||
            updated.autoRefilledEmptyMpThisTurn ||
            updated.damagePreventOptUsedThisTurn)
        ) {
          changed = true;
          updated = {
            ...updated,
            tempAtkDeltaUntilEot: 0,
            deathtouchUntilEot: false,
            firestormDestroysThisTurn: 0,
            autoRefilledEmptyMpThisTurn: false,
            damagePreventOptUsedThisTurn: false,
          };
        }
        return updated;
      });
    const nextFront = mapRow(p.frontSlots);
    const nextBack = mapRow(p.backSlots);
    const clearPay = phaseBoundary === 'END_OF_TURN' && p.activePayDiscount !== null;
    if (changed || clearPay) {
      next = {
        ...next,
        players: {
          ...next.players,
          [pid]: {
            ...p,
            frontSlots: nextFront,
            backSlots: nextBack,
            activePayDiscount: clearPay ? null : p.activePayDiscount,
          },
        },
      };
    }
  }
  return next;
}
