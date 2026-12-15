import {
  getCardHooks,
  getCardScript,
  getEffectiveHooksForInstance,
} from './cards';
import { shuffleCards } from './decks';
import { hasFactionAccess } from './factionAccess';
import {
  DEFAULT_SLOTS_PER_ROW,
  cardHasFaction,
  cardMatchesName,
  computeCardAverageCost,
  doesInstanceIgnoreSlotLimit,
  getEffectiveSpdInState,
  getRowSlotCapacity,
  instHasFaction,
  isCardUnique,
  isMinionCard,
  normalizeLeadingOrder,
} from './factions';
import { enqueueOrDrainTriggeredEffects } from './triggerQueue';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  EngineEvent,
  EngineOpsApi,
  LoyaltyAllocation,
  MatchState,
  PlayerId,
  PlayerResources,
  PlayerState,
  QueuedTriggeredEffect,
  TurnPhase,
} from './types';

// eslint-disable-next-line no-var
var registeredOpsApiProvider: (() => EngineOpsApi) | undefined;

export function registerEngineOpsApiProvider(provider: () => EngineOpsApi): void {
  registeredOpsApiProvider = provider;
}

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
    loyaltyModifiers: {},
    grantedFactionRules: [],
    leadingLoyaltyOrder: normalizeLeadingOrder(loyalty, options?.leadingOrder),
    usesZal: options?.usesZal ?? false,
    deck: options?.deck ? [...options.deck] : [],
    hand: [],
    frontSlots: Array.from({ length: DEFAULT_SLOTS_PER_ROW }, () => null),
    backSlots: Array.from({ length: DEFAULT_SLOTS_PER_ROW }, () => null),
    discard: [],
    oblivion: [],
    orphans: [],
    removedFromGame: [],
    chroniteSetAsideCards: [],
    permanentFrontSlotDelta: 0,
    permanentBackSlotDelta: 0,
    resources: createInitialResources(loyalty),
    playedMaxKingdomLvThisTurn: 0,
    kingdomLeveledThisTurn: false,
    kingdomSkippedBattleAndDraw: false,
    activePayDiscount: null,
    preventBattleDamageUntilStart: false,
    reanimatorHandPlaysThisTurn: 0,
    livingBuryDrawsThisTurn: 0,
    pendingSpdModifier: 0,
    pendingCostReduction: null,
    buildingCostReductionUntilStartOf: null,
    extraDiscardCostUntilStartOf: null,
    blockCostReductionUntilStartOf: null,
    cannotAttackUntilStartOf: null,
    cannotAttackTargetPlayerUntilStartOf: null,
    replyLockedForChain: false,
    suppressedFactionTiers: [],
    suppressAllLr0AndGrantedRules: false,
    allFactionsL0: false,
    forcedOpponentRuleActivation: null,
    usedOncePerGameAbilityIds: {},
    optUsed: {},
    gainedCheersThisTurn: false,
    sidelinedOrRemovedThisTurn: false,
    destroyedInBattleInstanceIdsThisTurn: [],
    extraCombatPhasesQueued: 0,
    gsStartChoiceDone: false,
    mulliganDone: false,
    gsReanimatorsDiscardDone: false,
  };
}

export function getCardOwner(card: CardDefinition, fallback: PlayerId): PlayerId {
  return card.originalOwner ?? fallback;
}

export function revertCardToOriginalFace(
  card: CardDefinition,
  options?: { preserveHusk?: boolean; restoreVoid?: boolean }
): CardDefinition {
  if (card.faceState === 'VOID' && !options?.restoreVoid) {
    return {
      ...card,
      isMpCard: false,
      faceState: 'VOID',
      hasLiving: false,
      destroyedBeforeDiscard: false,
      revealedInHand: false,
      tempAvgCostDeltaUntilStartOf: null,
    };
  }
  if (card.faceState === 'HUSK' && options?.preserveHusk) {
    return {
      ...card,
      isMpCard: false,
      hasLiving: false,
      revealedInHand: false,
    };
  }
  const base = card.originalFace ? { ...card.originalFace } : { ...card };
  const keepAllFactionsL0 = Boolean(card.allFactionsL0Permanent || base.allFactionsL0Permanent);
  const keepL0Override = Boolean(keepAllFactionsL0 || card.l0Override || base.l0Override);
  return {
    ...base,
    isMpCard: false,
    faceState: 'NORMAL',
    originalFace: undefined,
    originalOwner: card.originalOwner ?? base.originalOwner,
    permAtkBonus: card.permAtkBonus ?? base.permAtkBonus,
    permHpBonus: card.permHpBonus ?? base.permHpBonus,
    l0Override: keepL0Override ? true : undefined,
    allFactionsL0Permanent: keepAllFactionsL0 ? true : undefined,
    hasLiving: false,
    destroyedBeforeDiscard: false,
    revealedInHand: false,
    tempAvgCostDeltaUntilStartOf: null,
  };
}

export function applyLivingOnHandEntry(
  card: CardDefinition,
  ownerPlayer: PlayerState
): CardDefinition {
  const script = getCardScript(card);
  const ownedByPlayer = (card.originalOwner ?? ownerPlayer.id) === ownerPlayer.id;
  const reanimatorL2Living =
    ownedByPlayer &&
    hasFactionAccess(ownerPlayer, 'Reanimators', 2) &&
    isMinionCard(card) &&
    !cardHasFaction(card, 'Reanimators');
  if (script?.isLivingOnDraw || reanimatorL2Living) {
    return { ...card, hasLiving: true };
  }
  return card;
}

export function applyLivingOnNonDrawHandEntry(
  card: CardDefinition,
  ownerPlayer: PlayerState
): CardDefinition {
  const ownedByPlayer = (card.originalOwner ?? ownerPlayer.id) === ownerPlayer.id;
  const reanimatorL2Living =
    ownedByPlayer &&
    hasFactionAccess(ownerPlayer, 'Reanimators', 2) &&
    isMinionCard(card) &&
    !cardHasFaction(card, 'Reanimators');
  if (reanimatorL2Living) {
    return { ...card, hasLiving: true };
  }
  return card;
}

export function makeBoardInstance(
  instanceId: string,
  card: CardDefinition,
  controller: PlayerId,
  row: BoardRow,
  slotIndex: number,
  exhausted: boolean,
  extras?: Partial<BoardCardInstance>
): BoardCardInstance {
  const trueOwner = extras?.owner ?? card.originalOwner ?? controller;
  const created: BoardCardInstance = {
    instanceId,
    card: { ...card, isMpCard: false, originalOwner: trueOwner, revealedInHand: false },
    owner: trueOwner,
    controller: extras?.controller ?? controller,
    row,
    slotIndex,
    currentAtk:
      card.atk !== null ? card.atk + (card.permAtkBonus ?? 0) : null,
    currentHp:
      card.hp !== null ? card.hp + (card.permHpBonus ?? 0) : null,
    maxHp:
      card.hp !== null ? card.hp + (card.permHpBonus ?? 0) : null,
    currentDur: card.dur,
    exhausted,
    flippedFromId: null,
    flippedFromStats: null,
    tempAtkRestore: null,
    tempAtkDeltaUntilEot: 0,
    tempAtkDeltaUntilCombatEnd: 0,
    shelteredIds: [],
    attachedMp: [],
    absorbedCards: [],
    mergedCards: [],
    attachedActiveCards: [],
    copiedEffectCard: null,
    effectsDisabled: false,
    linkedTargetInstanceId: null,
    linkedTargetPlayerId: null,
    lockedExhaustedIds: [],
    lockedUntilStartOfPlayer: null,
    lockedUntilEndOfPlayer: null,
    markedByInstanceIds: [],
    mimicOriginalCard: null,
    banishedUnder: [],
    autoRefilledEmptyMpThisTurn: false,
    damagePreventOptUsedThisTurn: false,
    preventDamageCharges: 0,
    deathtouchUntilEot: false,
    firestormSelfFinalHit: false,
    firestormDestroysThisTurn: 0,
    customCounters: {},
    customFlags: {},
    customStringFlags: {},
    ...extras,
  };
  if (
    created.attachedMp.length > 0 &&
    extras?.currentHp === undefined &&
    extras?.maxHp === undefined
  ) {
    for (const h of getEffectiveHooksForInstance(created)) {
      if (h.syncInstanceForAttachedMp) {
        return h.syncInstanceForAttachedMp(created);
      }
    }
  }
  return created;
}

export function isSlotLocked(
  state: MatchState,
  owner: PlayerId,
  row: BoardRow,
  slotIndex: number
): boolean {
  return state.lockedSlots.some((m) => {
    if (m.owner !== owner || m.row !== row || m.slotIndex !== slotIndex) return false;
    if (!m.sourceInstanceId) return true;
    const src = findBoardInstance(state, m.sourceInstanceId);
    return Boolean(src && !isBoardCardInactive(src.instance) && !src.instance.effectsDisabled);
  });
}

/**
 * Finds an open unlocked slot strictly in the non-slot / overflow partition (`>= rowCap`),
 * scanning `i = rowCap .. slots.length - 1` first, else expanding to `Math.max(slots.length, rowCap)`.
 */
export function findOrExpandOverflowSlot(
  state: MatchState,
  playerId: PlayerId,
  row: BoardRow,
  options?: {
    excludePendingStack?: boolean;
    slotsOverride?: Array<BoardCardInstance | null>;
  }
): { nextSlots: Array<BoardCardInstance | null>; slotIndex: number } {
  const player = state.players[playerId];
  const rowCap = getRowSlotCapacity(state, player, row);
  const raw = options?.slotsOverride ?? (row === 'front' ? player.frontSlots : player.backSlots);
  const nextSlots = [...raw];
  while (nextSlots.length < rowCap) {
    nextSlots.push(null);
  }

  const isPending = (idx: number): boolean =>
    Boolean(
      options?.excludePendingStack &&
        state.replyChain.items.some(
          (it) =>
            it.kind === 'PLAY_CARD' &&
            it.actor === playerId &&
            it.targetRow === row &&
            it.targetSlotIndex === idx
        )
    );

  for (let i = rowCap; i < nextSlots.length; i++) {
    if (nextSlots[i] === null && !isSlotLocked(state, playerId, row, i) && !isPending(i)) {
      return { nextSlots, slotIndex: i };
    }
  }

  let nextIdx = Math.max(nextSlots.length, rowCap);
  while (isSlotLocked(state, playerId, row, nextIdx) || isPending(nextIdx)) {
    nextIdx += 1;
  }
  while (nextSlots.length <= nextIdx) {
    nextSlots.push(null);
  }
  return { nextSlots, slotIndex: nextIdx };
}

/**
 * Normalizes a player's row slots to preserve the strict regular (`0..rowCap-1`) vs
 * non-slot/overflow (`>= rowCap`) partition:
 * 1. Ensures `slots.length >= rowCap`.
 * 2. If `rowCap` grew and any unlocked non-slot card sits at `< rowCap`, shifts it to `>= rowCap`
 *    updating its `slotIndex` so newly unlocked regular slots are immediately open.
 * 3. Immediately trims trailing `null` entries above `rowCap` so phantom empty 6th slots never linger.
 */
export function normalizeRowSlots(
  state: MatchState,
  playerId: PlayerId,
  row: BoardRow
): MatchState {
  const player = state.players[playerId];
  const rowCap = getRowSlotCapacity(state, player, row);
  const origSlots = row === 'front' ? player.frontSlots : player.backSlots;

  let needsChange = origSlots.length < rowCap;
  if (!needsChange) {
    for (let i = 0; i < Math.min(rowCap, origSlots.length); i++) {
      const inst = origSlots[i];
      if (inst && doesInstanceIgnoreSlotLimit(inst, row) && !isSlotLocked(state, playerId, row, i)) {
        needsChange = true;
        break;
      }
    }
  }
  if (!needsChange && origSlots.length > rowCap && origSlots[origSlots.length - 1] === null) {
    needsChange = true;
  }
  if (!needsChange) return state;

  const slots = [...origSlots];
  while (slots.length < rowCap) {
    slots.push(null);
  }

  for (let i = 0; i < rowCap; i++) {
    const inst = slots[i];
    if (!inst || !doesInstanceIgnoreSlotLimit(inst, row)) continue;
    if (isSlotLocked(state, playerId, row, i)) continue;
    let dest = -1;
    for (let j = rowCap; j < slots.length; j++) {
      if (slots[j] === null && !isSlotLocked(state, playerId, row, j)) {
        dest = j;
        break;
      }
    }
    if (dest === -1) {
      dest = slots.length;
      while (isSlotLocked(state, playerId, row, dest)) {
        dest += 1;
      }
      while (slots.length <= dest) {
        slots.push(null);
      }
    }
    slots[i] = null;
    slots[dest] = { ...inst, slotIndex: dest };
  }

  while (slots.length > rowCap && slots[slots.length - 1] === null) {
    slots.pop();
  }

  return {
    ...state,
    players: {
      ...state.players,
      [playerId]: {
        ...player,
        frontSlots: row === 'front' ? slots : player.frontSlots,
        backSlots: row === 'back' ? slots : player.backSlots,
      },
    },
  };
}

export function normalizePlayerBoardSlots(state: MatchState, playerId: PlayerId): MatchState {
  const afterFront = normalizeRowSlots(state, playerId, 'front');
  return normalizeRowSlots(afterFront, playerId, 'back');
}

export interface ControlledUniqueConflict {
  playerId: PlayerId;
  row: BoardRow;
  slotIndex: number;
  instance: BoardCardInstance;
}

/**
 * Finds all existing faceup Unique cards controlled by `controller` matching `card`'s name
 * (General Keywords #66). Ignores facedown token/non-card faces (Crowd Member, Drone, Husk, Void).
 */
export function findAllControlledUniqueConflicts(
  state: MatchState,
  controller: PlayerId,
  card: CardDefinition,
  excludeInstanceId?: string
): ControlledUniqueConflict[] {
  if (!isCardUnique(card)) return [];
  if (
    card.faceState === 'CROWD_MEMBER' ||
    card.faceState === 'DRONE' ||
    card.faceState === 'HUSK' ||
    card.faceState === 'VOID'
  ) {
    return [];
  }
  const conflicts: ControlledUniqueConflict[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (const row of ['front', 'back'] as BoardRow[]) {
      const slots = row === 'front' ? p.frontSlots : p.backSlots;
      for (let i = 0; i < slots.length; i++) {
        const b = slots[i];
        if (!b || b.controller !== controller) continue;
        if (excludeInstanceId && b.instanceId === excludeInstanceId) continue;
        if (
          b.card.faceState === 'CROWD_MEMBER' ||
          b.card.faceState === 'DRONE' ||
          b.card.faceState === 'HUSK' ||
          b.card.faceState === 'VOID'
        ) {
          continue;
        }
        if (
          isCardUnique(b.card) &&
          (cardMatchesName(b.card, card.name) || cardMatchesName(card, b.card.name))
        ) {
          conflicts.push({ playerId: pid, row, slotIndex: i, instance: b });
        }
      }
    }
  }
  return conflicts;
}

/**
 * Finds an existing faceup Unique card controlled by `controller` matching `card`'s name
 * (General Keywords #66). Ignores facedown token/non-card faces (Crowd Member, Drone, Husk, Void).
 */
export function findControlledUniqueConflict(
  state: MatchState,
  controller: PlayerId,
  card: CardDefinition,
  excludeInstanceId?: string
): ControlledUniqueConflict | null {
  return findAllControlledUniqueConflicts(state, controller, card, excludeInstanceId)[0] ?? null;
}

/**
 * Formats clear player-facing Unique conflict prompt copy, including when an all-names Unique card
 * conflicts with a differently named Unique card (or multiple Unique cards) on the field.
 */
export function describeUniqueConflict(
  incomingCard: CardDefinition,
  conflicts: ControlledUniqueConflict[],
  verb: string
): {
  title: string;
  description: string;
  destroyExistingLabel: string;
  destroyNewLabel: string;
} {
  if (conflicts.length === 1) {
    const existing = conflicts[0];
    const existingName = existing.instance.card.name;
    const slotText = `${existing.row} #${existing.slotIndex + 1}`;
    if (existingName === incomingCard.name) {
      return {
        title: `Unique Card Conflict — ${incomingCard.name}`,
        description: `You already control a Unique "${existingName}" on the field. Destroy the existing one to ${verb} the new copy, or destroy the incoming copy before its (Play) effects trigger.`,
        destroyExistingLabel: `Destroy existing ${existingName} (${slotText}) & ${verb} new copy`,
        destroyNewLabel: `Destroy incoming ${incomingCard.name} (keep existing)`,
      };
    }
    return {
      title: `Unique Card Conflict — ${incomingCard.name} vs ${existingName}`,
      description: `${incomingCard.name} shares a name and Unique typing with your "${existingName}" on the field. Destroy existing ${existingName} to ${verb} ${incomingCard.name}, or destroy incoming ${incomingCard.name} before its (Play) effects trigger.`,
      destroyExistingLabel: `Destroy existing ${existingName} (${slotText}) & ${verb} ${incomingCard.name}`,
      destroyNewLabel: `Destroy incoming ${incomingCard.name} (keep ${existingName})`,
    };
  }

  const names = conflicts.map((c) => `${c.instance.card.name} (${c.row} #${c.slotIndex + 1})`).join(', ');
  return {
    title: `Unique Card Conflict — ${incomingCard.name} (${conflicts.length} Unique cards)`,
    description: `${incomingCard.name} shares a name and Unique typing with your Unique cards on the field (${names}). Destroy those existing Unique cards to ${verb} ${incomingCard.name}, or destroy incoming ${incomingCard.name} before its (Play) effects trigger.`,
    destroyExistingLabel: `Destroy existing Unique cards (${names}) & ${verb} ${incomingCard.name}`,
    destroyNewLabel: `Destroy incoming ${incomingCard.name} (keep existing)`,
  };
}

/**
 * Computes canonical Average Cost per General Keywords #25:
 * average of all simultaneous numeric costs on a card, rounded down.
 */
export function getCardAverageCost(card: CardDefinition, zalTax = 1): number {
  return computeCardAverageCost(card, zalTax);
}

/**
 * Checks whether a board card is Inactive via its card-specific `isInactive` hook
 * (for example, Immortal Construct while it has 0 attached cards).
 */
export function isBoardCardInactive(inst: BoardCardInstance): boolean {
  if (inst.card.isMpCard || inst.card.faceState === 'VOID') {
    return true;
  }
  for (const h of getEffectiveHooksForInstance(inst)) {
    if (h.isInactive && h.isInactive(inst)) {
      return true;
    }
  }
  return false;
}

export function parseInstanceAgeSeq(instanceId: string, fallbackOrder = Number.MAX_SAFE_INTEGER): number {
  const m = /(\d+)/.exec(instanceId);
  return m ? parseInt(m[1], 10) : fallbackOrder;
}

/**
 * Collects all active board instances across both fields (including active attachedActiveCards)
 * sorted in canonical GA #15 priority order:
 * 1. Higher effective SPD first
 * 2. Older instance first (lower numerical instanceId sequence, then scan placement order)
 * 3. Active player's controlled cards before defending player's controlled cards
 */
export function collectSortedActiveBoardInstances(state: MatchState): BoardCardInstance[] {
  const entries: Array<{ inst: BoardCardInstance; spd: number; ageSeq: number; order: number }> = [];
  let order = 0;
  const playerOrder: PlayerId[] = [state.activePlayer, otherPlayer(state.activePlayer)];
  for (const pid of playerOrder) {
    const p = state.players[pid];
    for (const inst of [...p.frontSlots, ...p.backSlots]) {
      if (!inst) continue;
      if (!isBoardCardInactive(inst)) {
        entries.push({
          inst,
          spd: getEffectiveSpdInState(state, inst.card, inst.controller, inst),
          ageSeq: parseInstanceAgeSeq(inst.instanceId, order),
          order,
        });
        order += 1;
      }
      for (const att of inst.attachedActiveCards ?? []) {
        if (!isBoardCardInactive(att)) {
          entries.push({
            inst: att,
            spd: getEffectiveSpdInState(state, att.card, att.controller, att),
            ageSeq: parseInstanceAgeSeq(att.instanceId, order),
            order,
          });
          order += 1;
        }
      }
    }
  }

  entries.sort((a, b) => {
    if (b.spd !== a.spd) return b.spd - a.spd;
    if (a.ageSeq !== b.ageSeq) return a.ageSeq - b.ageSeq;
    if (a.inst.controller !== b.inst.controller) {
      return a.inst.controller === state.activePlayer ? -1 : 1;
    }
    return a.order - b.order;
  });

  return entries.map((e) => e.inst);
}

/**
 * Invokes `onOwnerDeckEmptied` on active board cards controlled by `playerId` (sorted per GA #15)
 * whenever `playerId`'s deck transitions from > 0 to 0 cards from any source.
 */
export function checkDeckEmptiedHooks(state: MatchState, playerId: PlayerId): MatchState {
  if (
    state.stage === 'GAME_OVER' ||
    state.players[playerId].deck.length !== 0 ||
    !registeredOpsApiProvider
  ) {
    return state;
  }
  const watchers = collectSortedActiveBoardInstances(state).filter(
    (b) =>
      b.controller === playerId &&
      getEffectiveHooksForInstance(b).some((h) => Boolean(h.onOwnerDeckEmptied))
  );
  if (watchers.length === 0) return state;
  const items: QueuedTriggeredEffect[] = watchers.map((w) => ({
    kind: 'WATCHER_HOOK',
    hook: 'onOwnerDeckEmptied',
    watcherInstanceId: w.instanceId,
    owner: w.controller,
  }));
  return enqueueOrDrainTriggeredEffects(state, items);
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

export function isBoardInstanceImmuneToCardEffects(
  inst: BoardCardInstance | null | undefined
): boolean {
  if (!inst || inst.effectsDisabled || isBoardCardInactive(inst)) return false;
  return getEffectiveHooksForInstance(inst).some((h) => Boolean(h.immuneToAllCardEffects));
}

export function getEffectiveBoardAtk(
  state: MatchState,
  owner: PlayerId,
  inst: BoardCardInstance
): number | null {
  let baseAtk = inst.currentAtk;
  for (const h of getEffectiveHooksForInstance(inst)) {
    if (h.getBaseStats) {
      baseAtk = h.getBaseStats(inst).atk;
      break;
    }
  }
  if (baseAtk === null) return null;

  const battleAtkDelta = inst.customCounters?.tempAtkDeltaUntilBattleEnd ?? 0;
  let atk = baseAtk + inst.tempAtkDeltaUntilEot + inst.tempAtkDeltaUntilCombatEnd + battleAtkDelta;
  if (isBoardInstanceImmuneToCardEffects(inst)) {
    return Math.max(0, atk);
  }
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (const boardSource of [...p.frontSlots, ...p.backSlots]) {
      if (!boardSource || isBoardCardInactive(boardSource)) continue;
      for (const h of getEffectiveHooksForInstance(boardSource)) {
        if (boardSource.controller === owner && h.modifyAllyAtk) {
          atk += h.modifyAllyAtk({ state, self: boardSource, ally: inst, owner });
        }
        if (h.modifyGlobalBoardAtk) {
          atk += h.modifyGlobalBoardAtk({
            state,
            self: boardSource,
            selfOwner: pid,
            target: inst,
            targetOwner: owner,
          });
        }
      }
    }
  }
  return Math.max(0, atk);
}

export function getEffectiveBoardHp(inst: BoardCardInstance): number | null {
  for (const h of getEffectiveHooksForInstance(inst)) {
    if (h.getBaseStats) {
      return h.getBaseStats(inst).hp;
    }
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
        if (!inst) continue;
        if (inst.instanceId === instanceId) {
          return { playerId, row, slotIndex: i, instance: inst };
        }
        for (const att of inst.attachedActiveCards ?? []) {
          if (att.instanceId === instanceId) {
            return { playerId, row, slotIndex: i, instance: att };
          }
        }
      }
    }
  }
  return null;
}

function applyAttachedMpSyncIfNeeded(
  prevInst: BoardCardInstance,
  nextInst: BoardCardInstance
): BoardCardInstance {
  if (
    nextInst.attachedMp.length > 0 &&
    nextInst.attachedMp.length !== prevInst.attachedMp.length
  ) {
    for (const h of getEffectiveHooksForInstance(nextInst)) {
      if (h.syncInstanceForAttachedMp) {
        return h.syncInstanceForAttachedMp(nextInst);
      }
    }
  }
  return nextInst;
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
  const slotInst = slots[found.slotIndex];
  if (!slotInst) return state;
  if (slotInst.instanceId === instanceId) {
    slots[found.slotIndex] = applyAttachedMpSyncIfNeeded(slotInst, updater(slotInst));
  } else {
    slots[found.slotIndex] = {
      ...slotInst,
      attachedActiveCards: (slotInst.attachedActiveCards ?? []).map((att) =>
        att.instanceId === instanceId ? applyAttachedMpSyncIfNeeded(att, updater(att)) : att
      ),
    };
  }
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
  const {
    history: _history,
    promptCancelSnapshot: _snap,
    preActivationCancelMeta: _meta,
    ...rest
  } = state;
  return { ...structuredClone(rest), promptCancelSnapshot: null, preActivationCancelMeta: null };
}

export function captureCancelSnapshot(
  state: MatchState
): Omit<MatchState, 'history' | 'promptCancelSnapshot'> {
  const {
    history: _history,
    promptCancelSnapshot: _snap,
    preActivationCancelMeta: _meta,
    ...rest
  } = state;
  return { ...structuredClone(rest), preActivationCancelMeta: null };
}

export function pushEvent(
  state: MatchState,
  actor: PlayerId | 'SYSTEM',
  kind: EngineEvent['kind'],
  message: string,
  meta?: { sourceInstanceId?: string; targetInstanceIds?: string[] }
): MatchState {
  if (state.fastSim) {
    return {
      ...state,
      nextEventSeq: state.nextEventSeq + 1,
    };
  }
  const sourceInstanceId = meta?.sourceInstanceId ?? state.activeSourceInstanceId ?? undefined;
  const rawTargets = meta?.targetInstanceIds ?? state.activeTargetInstanceIds;
  const targetInstanceIds =
    rawTargets && rawTargets.length > 0 ? Array.from(new Set(rawTargets)) : undefined;
  const event: EngineEvent = {
    id: state.nextEventSeq,
    turn: state.turnNumber,
    phase: state.phase,
    actor,
    kind,
    message,
    ...(sourceInstanceId ? { sourceInstanceId } : {}),
    ...(targetInstanceIds ? { targetInstanceIds } : {}),
  };
  return {
    ...state,
    nextEventSeq: state.nextEventSeq + 1,
    actionLog: [event, ...state.actionLog].slice(0, 150),
  };
}

export function snapshotHistory(state: MatchState): Array<Omit<MatchState, 'history'>> {
  if (state.fastSim) return [];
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
    triggeredEffectQueue: [],
    activeEffectDepth: 0,
    activeSourceInstanceId: null,
    activeTargetInstanceIds: undefined,
    promptCancelSnapshot: null,
    preActivationCancelMeta: null,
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
 * Sends a card to its true owner's Discard (GA #7: discarded and destroyed cards go to
 * the discard of the card's owner). Enforces Sorcerers [L1] (MP reverts on entering an
 * opponent's discard) and [L3] (all cards entering your discard become MP).
 */
export function sendCardToDiscard(
  state: MatchState,
  actingController: PlayerId,
  card: CardDefinition,
  options?: {
    forceMp?: boolean;
    forceRevert?: boolean;
    fromHand?: boolean;
    destinationOverride?: PlayerId;
    destroyedBeforeDiscard?: boolean;
  }
): MatchState {
  const destinationOwner = options?.destinationOverride ?? card.originalOwner ?? actingController;
  const p = state.players[destinationOwner];
  const destSorcerersL3 = hasFactionAccess(p, 'Sorcerers', 3, undefined, state);

  // Active Discard-to-Oblivion aura (e.g. Void Anchor E Exh): obliterate instead of entering discard!
  const replacedByOblivion = state.discardToOblivionAuras.some(
    (aura) => aura.targetPlayer === 'ALL' || aura.targetPlayer === destinationOwner
  );
  if (replacedByOblivion) {
    const obliterated = revertCardToOriginalFace({
      ...card,
      originalOwner: destinationOwner,
    });
    return {
      ...state,
      zoneTransitionCountThisTurn: (state.zoneTransitionCountThisTurn ?? 0) + 1,
      players: {
        ...state.players,
        [destinationOwner]: {
          ...p,
          oblivion: [obliterated, ...p.oblivion],
        },
      },
    };
  }

  const enteredOpponentDiscard = destinationOwner !== actingController;
  const isVoidCard = card.faceState === 'VOID';
  const preserveHusk =
    card.faceState === 'HUSK' &&
    !options?.forceRevert &&
    (!enteredOpponentDiscard ||
      hasFactionAccess(state.players[actingController], 'Gene Hunters', 3, undefined, state));

  const preserveMp =
    !isVoidCard &&
    !enteredOpponentDiscard &&
    hasFactionAccess(p, 'Sorcerers', 1, undefined, state) &&
    Boolean(options?.forceMp || card.isMpCard);
  const asMp =
    isVoidCard || options?.forceRevert ? false : Boolean(preserveMp || destSorcerersL3);
  const wasDestroyed = Boolean(options?.destroyedBeforeDiscard || card.destroyedBeforeDiscard);
  const baseReverted = revertCardToOriginalFace(card, { preserveHusk });
  const storedCard: CardDefinition = {
    ...baseReverted,
    isMpCard: asMp,
    faceState: isVoidCard ? 'VOID' : asMp ? 'MP' : preserveHusk ? 'HUSK' : 'NORMAL',
    originalOwner: card.originalOwner ?? destinationOwner,
    destroyedBeforeDiscard: wasDestroyed,
  };
  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [destinationOwner]: {
        ...p,
        discard: [storedCard, ...p.discard],
      },
    },
  };

  if (options?.fromHand && registeredOpsApiProvider) {
    const watchers = collectSortedActiveBoardInstances(next).filter((b) =>
      getEffectiveHooksForInstance(b).some((h) => Boolean(h.onCardDiscarded))
    );
    if (watchers.length > 0) {
      const items: QueuedTriggeredEffect[] = watchers.map((w) => ({
        kind: 'WATCHER_HOOK',
        hook: 'onCardDiscarded',
        watcherInstanceId: w.instanceId,
        owner: w.controller,
        payload: {
          discardedCard: storedCard,
          fromPlayer: actingController,
          fromZone: 'HAND',
        },
      }));
      next = enqueueOrDrainTriggeredEffects(next, items);
    }
  }

  return next;
}

/**
 * Transfers control of an active board card to another player (e.g. control-transfer effects),
 * preserving its true original owner (GA #7) while updating controller and field position (GA #14).
 */
export function transferBoardCardControl(
  state: MatchState,
  instanceId: string,
  newController: PlayerId,
  options?: { targetRow?: BoardRow; targetSlotIndex?: number; reason?: string }
): { state: MatchState; transferred: boolean; reason?: string } {
  const found = findBoardInstance(state, instanceId);
  if (!found) {
    return { state, transferred: false, reason: 'Card instance not found on the field.' };
  }
  const oldController = found.playerId;
  if (isSlotLocked(state, oldController, found.row, found.slotIndex)) {
    return { state, transferred: false, reason: 'Locked slot prevents changing control.' };
  }

  const destRow = options?.targetRow ?? found.row;
  const destPlayer = state.players[newController];
  const destRowCap = getRowSlotCapacity(state, destPlayer, destRow);
  const movedPreview: BoardCardInstance = {
    ...found.instance,
    owner: found.instance.owner ?? found.instance.card.originalOwner ?? oldController,
    controller: newController,
    row: destRow,
    shelteredIds: [],
  };
  const isNonSlotCard = doesInstanceIgnoreSlotLimit(movedPreview, destRow);

  if (
    destRow === 'front' &&
    !isNonSlotCard &&
    !isBoardCardInactive(movedPreview) &&
    instHasFaction(movedPreview, 'Arena')
  ) {
    const arenaCap = hasFactionAccess(destPlayer, 'Arena', 3, undefined, state) ? 3 : 1;
    const activeArenaFrontCount = destPlayer.frontSlots.filter(
      (s) =>
        s !== null &&
        s.instanceId !== instanceId &&
        !isBoardCardInactive(s) &&
        instHasFaction(s, 'Arena') &&
        !doesInstanceIgnoreSlotLimit(s, 'front')
    ).length;
    if (activeArenaFrontCount >= arenaCap) {
      return {
        state,
        transferred: false,
        reason: `Arena Front limit reached on ${destPlayer.name}'s field (${arenaCap} active Arena card${arenaCap > 1 ? 's' : ''}).`,
      };
    }
  }

  let regularDestIndex = -1;
  if (!isNonSlotCard) {
    if (options?.targetSlotIndex !== undefined) {
      regularDestIndex = options.targetSlotIndex;
      const destSlots = destRow === 'front' ? destPlayer.frontSlots : destPlayer.backSlots;
      if (
        regularDestIndex < 0 ||
        regularDestIndex >= destRowCap ||
        isSlotLocked(state, newController, destRow, regularDestIndex) ||
        (regularDestIndex < destSlots.length && destSlots[regularDestIndex] !== null)
      ) {
        return {
          state,
          transferred: false,
          reason: `No open ${destRow === 'front' ? 'Front' : 'Back'} slot on ${destPlayer.name}'s field.`,
        };
      }
    } else {
      const destSlots = destRow === 'front' ? destPlayer.frontSlots : destPlayer.backSlots;
      for (let i = 0; i < destRowCap; i++) {
        if ((destSlots[i] ?? null) === null && !isSlotLocked(state, newController, destRow, i)) {
          regularDestIndex = i;
          break;
        }
      }
      if (regularDestIndex < 0) {
        return {
          state,
          transferred: false,
          reason: `No open ${destRow === 'front' ? 'Front' : 'Back'} slot on ${destPlayer.name}'s field.`,
        };
      }
    }
  }

  const oldPlayer = state.players[oldController];
  const oldSlots = found.row === 'front' ? [...oldPlayer.frontSlots] : [...oldPlayer.backSlots];
  oldSlots[found.slotIndex] = null;

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [oldController]: {
        ...oldPlayer,
        frontSlots: found.row === 'front' ? oldSlots : oldPlayer.frontSlots,
        backSlots: found.row === 'back' ? oldSlots : oldPlayer.backSlots,
      },
    },
  };

  next = removeFromShelterLists(next, oldController, instanceId);
  next = normalizePlayerBoardSlots(next, oldController);

  const refreshedDest = next.players[newController];
  let refreshedDestSlots: Array<BoardCardInstance | null>;
  let destIndex: number;
  if (isNonSlotCard) {
    const ov = findOrExpandOverflowSlot(next, newController, destRow);
    refreshedDestSlots = ov.nextSlots;
    destIndex = ov.slotIndex;
  } else {
    destIndex = regularDestIndex;
    refreshedDestSlots =
      destRow === 'front' ? [...refreshedDest.frontSlots] : [...refreshedDest.backSlots];
    while (refreshedDestSlots.length <= destIndex) {
      refreshedDestSlots.push(null);
    }
  }

  const movedInst: BoardCardInstance = {
    ...movedPreview,
    slotIndex: destIndex,
  };
  refreshedDestSlots[destIndex] = movedInst;

  next = {
    ...next,
    players: {
      ...next.players,
      [newController]: {
        ...refreshedDest,
        frontSlots: destRow === 'front' ? refreshedDestSlots : refreshedDest.frontSlots,
        backSlots: destRow === 'back' ? refreshedDestSlots : refreshedDest.backSlots,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, newController);
  const liveMoved = findBoardInstance(next, movedInst.instanceId)?.instance ?? movedInst;

  next = pushEvent(
    next,
    newController,
    'EFFECT',
    `${refreshedDest.name} gained control of ${liveMoved.card.name} (owner: ${next.players[liveMoved.owner].name}) into ${destRow === 'front' ? 'Front' : 'Back'} Slot ${liveMoved.slotIndex + 1}${options?.reason ? ` (${options.reason})` : ''}.`
  );

  return { state: next, transferred: true };
}

/**
 * Steals a card from one player's non-board zone into another player's hand,
 * preserving its originalOwner so it still returns to its owner's discard if discarded/destroyed (GA #7).
 */
export function stealCardToHand(
  state: MatchState,
  fromPlayer: PlayerId,
  fromZone: 'hand' | 'discard' | 'oblivion',
  cardIndex: number,
  toPlayer: PlayerId,
  reason?: string
): { state: MatchState; stolenCard: CardDefinition | null } {
  const sourceP = state.players[fromPlayer];
  const sourceList = [...sourceP[fromZone]];
  if (cardIndex < 0 || cardIndex >= sourceList.length) {
    return { state, stolenCard: null };
  }
  const [rawCard] = sourceList.splice(cardIndex, 1);
  const stolenCard: CardDefinition = {
    ...rawCard,
    originalOwner: rawCard.originalOwner ?? fromPlayer,
  };

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [fromPlayer]: {
        ...sourceP,
        [fromZone]: sourceList,
      },
    },
  };

  const destP = next.players[toPlayer];
  const stolenWithLiving = applyLivingOnNonDrawHandEntry(stolenCard, destP);
  next = {
    ...next,
    players: {
      ...next.players,
      [toPlayer]: {
        ...destP,
        hand: [...destP.hand, stolenWithLiving],
      },
    },
  };

  next = pushEvent(
    next,
    toPlayer,
    'EFFECT',
    `${destP.name} took ${stolenCard.name} from ${sourceP.name}'s ${fromZone} into hand${reason ? ` (${reason})` : ''}.`
  );

  return { state: next, stolenCard };
}

/**
 * Routes orphaned cards for `owner`:
 * - Orphaned MP cards are destroyed immediately and sent directly to their owner's Discard.
 * - Non-MP orphaned cards remain set aside in `player.orphans` (not occupying slots and not
 *   triggering effects) until they are destroyed at End phase Step 31.
 */
export function orphanCardsForPlayer(
  state: MatchState,
  owner: PlayerId,
  cards: CardDefinition[],
  options?: { forceMp?: boolean; reason?: string }
): MatchState {
  if (cards.length === 0) return state;
  const storedCards = cards.map((card) => ({
    ...card,
    isMpCard: Boolean(options?.forceMp || card.isMpCard),
  }));
  const mpOrphans = storedCards.filter((c) => c.isMpCard);
  const nonMpOrphans = storedCards.filter((c) => !c.isMpCard);

  let next = state;
  for (const mpCard of mpOrphans) {
    next = sendCardToDiscard(
      next,
      owner,
      { ...mpCard, destroyedBeforeDiscard: true },
      { forceMp: true, destroyedBeforeDiscard: true }
    );
  }
  if (mpOrphans.length > 0 && options?.reason) {
    next = pushEvent(
      next,
      owner,
      'INFO',
      `Orphaned ${mpOrphans.length} attached MP card${mpOrphans.length === 1 ? '' : 's'} (${options.reason}) — destroyed immediately.`
    );
  }

  if (nonMpOrphans.length > 0) {
    const p = next.players[owner];
    next = {
      ...next,
      players: {
        ...next.players,
        [owner]: {
          ...p,
          orphans: [...p.orphans, ...nonMpOrphans],
        },
      },
    };
    if (options?.reason) {
      const label = nonMpOrphans.map((c) => c.name).join(', ');
      next = pushEvent(
        next,
        owner,
        'INFO',
        `Orphaned ${label} (${options.reason}) — set aside until destroyed at End phase.`
      );
    }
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
  if (
    state.mode === 'MATCH' &&
    state.activePlayer === playerId &&
    state.players[playerId].kingdomSkippedBattleAndDraw
  ) {
    return pushEvent(
      state,
      playerId,
      'INFO',
      `${state.players[playerId].name} cannot draw cards for the rest of this turn (Kingdom L2 S Use${reason ? ` — blocked ${reason}` : ''}).`
    );
  }
  let next = state;
  let drawn = 0;
  let extraMachinesDraws = 0;

  for (let i = 0; i < count; i++) {
    if (next.stage === 'GAME_OVER') break;
    const player = next.players[playerId];

    if (player.deck.length === 0) {
      if (hasFactionAccess(player, 'Sorcerers', 3, undefined, next)) {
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

      // GA #17: Cards in discard whose originalOwner !== playerId must return to originalOwner's discard, never enter playerId's deck!
      const foreignCards: CardDefinition[] = [];
      const ownCards: CardDefinition[] = [];
      for (const c of player.discard) {
        if (c.originalOwner && c.originalOwner !== playerId) {
          foreignCards.push(c);
        } else {
          ownCards.push(revertCardToOriginalFace(c));
        }
      }

      if (ownCards.length === 0) {
        return markPlayerDefeated(
          next,
          playerId,
          `${player.name} attempted to draw with an empty deck and no owned cards in discard.`
        );
      }

      const { shuffled, nextSeed } = shuffleCards(ownCards, next.rngSeed);
      const machinesL4Bonus =
        hasFactionAccess(player, 'Machines', 4, undefined, next) &&
        (player.optUsed['MACHINES_L4_RESHUFFLE'] ?? 0) < 1;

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

      for (const fc of foreignCards) {
        next = sendCardToDiscard(next, playerId, fc, { forceRevert: true });
      }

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

    const [rawTopCard, ...restDeck] = latest.deck;
    const deckEmptiedOnThisDraw = restDeck.length === 0;
    const topCard = applyLivingOnHandEntry(revertCardToOriginalFace(rawTopCard), latest);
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

    if (next.stage === 'ACTIVE' && registeredOpsApiProvider) {
      const watchers = collectSortedActiveBoardInstances(next).filter(
        (b) =>
          b.controller === playerId &&
          getEffectiveHooksForInstance(b).some((h) => Boolean(h.onOwnerDrewCard))
      );
      if (watchers.length > 0) {
        const items: QueuedTriggeredEffect[] = watchers.map((w) => ({
          kind: 'WATCHER_HOOK',
          hook: 'onOwnerDrewCard',
          watcherInstanceId: w.instanceId,
          owner: w.controller,
          payload: { drawnCard: topCard },
        }));
        next = enqueueOrDrainTriggeredEffects(next, items);
      }
      if (deckEmptiedOnThisDraw && next.players[playerId].deck.length === 0) {
        next = checkDeckEmptiedHooks(next, playerId);
      }
    }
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
          (updated.tempAtkDeltaUntilCombatEnd !== 0 ||
            (updated.customCounters?.tempAtkDeltaUntilBattleEnd ?? 0) !== 0 ||
            (updated.customCounters?.cheapShotSavedHp ?? 0) > 0)
        ) {
          changed = true;
          const savedHp = updated.customCounters?.cheapShotSavedHp ?? 0;
          const nextCounters = { ...updated.customCounters };
          delete nextCounters.cheapShotSavedHp;
          delete nextCounters.tempAtkDeltaUntilBattleEnd;
          updated = {
            ...updated,
            tempAtkDeltaUntilCombatEnd: 0,
            currentHp:
              savedHp > 0 && updated.currentHp !== null && updated.currentHp > 0
                ? Math.max(updated.currentHp, savedHp)
                : updated.currentHp,
            customCounters: nextCounters,
          };
        }
        if (
          phaseBoundary === 'END_OF_TURN' &&
          (updated.tempAtkDeltaUntilEot !== 0 ||
            updated.deathtouchUntilEot ||
            updated.firestormDestroysThisTurn > 0 ||
            updated.autoRefilledEmptyMpThisTurn ||
            updated.damagePreventOptUsedThisTurn ||
            updated.customFlags?.tauntingHeadlinedThisTurn ||
            updated.customFlags?.fanFavoriteSavedThisTurn ||
            updated.customFlags?.lockedAttackThisTurn ||
            updated.customFlags?.tempSpellHpUntilEot)
        ) {
          changed = true;
          updated = {
            ...updated,
            currentHp: updated.customFlags?.tempSpellHpUntilEot ? null : updated.currentHp,
            maxHp: updated.customFlags?.tempSpellHpUntilEot ? null : updated.maxHp,
            tempAtkDeltaUntilEot: 0,
            deathtouchUntilEot: false,
            firestormDestroysThisTurn: 0,
            autoRefilledEmptyMpThisTurn: false,
            damagePreventOptUsedThisTurn: false,
            customFlags: {
              ...updated.customFlags,
              tauntingHeadlinedThisTurn: false,
              fanFavoriteSavedThisTurn: false,
              lockedAttackThisTurn: false,
              tempSpellHpUntilEot: false,
            },
          };
        }
        return updated;
      });
    const nextFront = mapRow(p.frontSlots);
    const nextBack = mapRow(p.backSlots);
    const clearPay = phaseBoundary === 'END_OF_TURN' && p.activePayDiscount !== null;
    const clearPendingSpd = phaseBoundary === 'END_OF_TURN' && (p.pendingSpdModifier ?? 0) !== 0;
    const clearReveal =
      phaseBoundary === 'END_OF_TURN' && p.hand.some((c) => Boolean(c.revealedInHand));
    if (changed || clearPay || clearReveal || clearPendingSpd) {
      next = {
        ...next,
        players: {
          ...next.players,
          [pid]: {
            ...p,
            frontSlots: nextFront,
            backSlots: nextBack,
            hand: clearReveal ? p.hand.map((c) => (c.revealedInHand ? { ...c, revealedInHand: false } : c)) : p.hand,
            activePayDiscount: clearPay ? null : p.activePayDiscount,
            pendingSpdModifier: clearPendingSpd ? 0 : p.pendingSpdModifier,
          },
        },
      };
    }
  }
  return next;
}

/**
 * Returns true when `playerId` must discard 1 additional card from hand whenever playing
 * a card onto the field from outside the field.
 */
export function hasOutsideFieldPlayDiscardTax(state: MatchState, playerId: PlayerId): boolean {
  return state.players[playerId].extraDiscardCostUntilStartOf !== null;
}

/**
 * Pays 1 hand-card discard for `playerId`'s outside-the-field play tax (preferring non-MP cards).
 * Returns `{ state, paid: false }` when `playerId` has no eligible card left in hand.
 */
export function payOutsideFieldPlayDiscardTax(
  state: MatchState,
  playerId: PlayerId,
  reasonLabel: string,
  excludeHandIndices?: Set<number>
): { state: MatchState; paid: boolean } {
  if (!hasOutsideFieldPlayDiscardTax(state, playerId)) {
    return { state, paid: true };
  }
  const p = state.players[playerId];
  const eligibleIndices = p.hand
    .map((_, idx) => idx)
    .filter((idx) => !excludeHandIndices || !excludeHandIndices.has(idx));
  if (eligibleIndices.length === 0) {
    return { state, paid: false };
  }
  const nonMpIdx = eligibleIndices.find((idx) => !p.hand[idx].isMpCard);
  const pickIdx = nonMpIdx !== undefined ? nonMpIdx : eligibleIndices[0];
  const discarded = p.hand[pickIdx];
  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [playerId]: {
        ...p,
        hand: p.hand.filter((_, idx) => idx !== pickIdx),
      },
    },
  };
  next = sendCardToDiscard(next, playerId, discarded, { fromHand: true });
  next = pushEvent(
    next,
    playerId,
    'EFFECT',
    `${p.name} discarded ${discarded.name} as extra play cost (${reasonLabel}).`
  );
  return { state: next, paid: true };
}
