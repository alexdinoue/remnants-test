import {
  findBoardInstance,
  isBoardCardInactive,
  isSlotLocked,
  makeBoardInstance,
  normalizePlayerBoardSlots,
  orphanCardsForPlayer,
  otherPlayer,
  payOutsideFieldPlayDiscardTax,
  pushEvent,
  removeFromShelterLists,
  revertCardToOriginalFace,
  sendCardToDiscard,
  updateBoardInstance,
} from './board';
import {
  areInstanceGeneEffectsSuppressed,
  getCardHooks,
  getCardScript,
  getEffectiveHooksForInstance,
} from './cards';
import { getEngineOpsApi, releaseBanishedUnder } from './damage';
import { hasFactionAccess } from './factionAccess';
import { doesInstanceIgnoreSlotLimit, getRowSlotCapacity } from './factions';
import type {
  AbsorbedCardEntry,
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  EngineOpsApi,
  FactionRuleStackItem,
  MatchAction,
  MatchState,
  PlayerId,
  PlayerState,
  PromptCandidate,
} from './types';

export const HUSK_TOKEN_CARD_ID = 'HUSK_TOKEN';

export function makeHuskCardDefinition(baseCard: CardDefinition, owner: PlayerId): CardDefinition {
  return {
    ...baseCard,
    id: HUSK_TOKEN_CARD_ID,
    name: 'Husk',
    linkedCardId: null,
    isMpCard: false,
    faceState: 'HUSK',
    originalFace: baseCard.originalFace ?? { ...baseCard },
    originalOwner: baseCard.originalOwner ?? owner,
    faction: 'Gene Hunters',
    region: 'Any',
    type: 'HySpell',
    loyaltyLevel: 0,
    cost: '0',
    atk: 0,
    hp: 1,
    spd: 0,
    dur: 1,
    effects: '',
  };
}

export function getAbsorbableUnitCountForInstance(inst: BoardCardInstance): number {
  return 1 + (inst.absorbedCards?.length ?? 0);
}

export function getTotalAbsorbableUnits(player: PlayerState): number {
  let total = 0;
  for (const inst of [...player.frontSlots, ...player.backSlots]) {
    if (!inst) continue;
    total += getAbsorbableUnitCountForInstance(inst);
  }
  return total;
}

export function buildAbsorbedEntry(
  card: CardDefinition,
  originalOwner: PlayerId,
  attachedAtSeq: number,
  options?: { faceDownHusk?: boolean; allEffectsAsGene?: boolean }
): AbsorbedCardEntry {
  return {
    card: { ...card, isMpCard: false, originalOwner },
    faceDownHusk: Boolean(options?.faceDownHusk ?? card.faceState === 'HUSK'),
    allEffectsAsGene: Boolean(options?.allEffectsAsGene),
    originalOwner,
    attachedAtSeq,
  };
}

export function findOpenUnlockedSlot(
  state: MatchState,
  playerId: PlayerId,
  preferredRows: BoardRow[] = ['front', 'back']
): { row: BoardRow; slotIndex: number } | null {
  const p = state.players[playerId];
  for (const row of preferredRows) {
    const slots = row === 'front' ? p.frontSlots : p.backSlots;
    const cap = getRowSlotCapacity(state, p, row);
    const nonIgnoredCount = slots.filter(
      (s) => s !== null && !doesInstanceIgnoreSlotLimit(s, row)
    ).length;
    if (nonIgnoredCount >= cap) continue;
    for (let i = 0; i < cap; i++) {
      if ((slots[i] ?? null) === null && !isSlotLocked(state, playerId, row, i)) {
        return { row, slotIndex: i };
      }
    }
  }
  return null;
}

export function collectOpenUnlockedSlots(
  state: MatchState,
  playerId: PlayerId,
  preferredRows: BoardRow[] = ['front', 'back']
): Array<{ row: BoardRow; slotIndex: number }> {
  const p = state.players[playerId];
  const result: Array<{ row: BoardRow; slotIndex: number }> = [];
  for (const row of preferredRows) {
    const slots = row === 'front' ? p.frontSlots : p.backSlots;
    const cap = getRowSlotCapacity(state, p, row);
    const nonIgnoredCount = slots.filter(
      (s) => s !== null && !doesInstanceIgnoreSlotLimit(s, row)
    ).length;
    if (nonIgnoredCount >= cap) continue;
    for (let i = 0; i < cap; i++) {
      if ((slots[i] ?? null) === null && !isSlotLocked(state, playerId, row, i)) {
        result.push({ row, slotIndex: i });
      }
    }
  }
  return result;
}

export function notifyBoardCardPlayed(
  state: MatchState,
  actor: PlayerId,
  playedInst: BoardCardInstance,
  api: EngineOpsApi,
  options?: { incrementCardsPlayed?: boolean }
): MatchState {
  let next = options?.incrementCardsPlayed
    ? { ...state, cardsPlayedThisTurn: (state.cardsPlayedThisTurn ?? 0) + 1 }
    : state;

  const oppId = otherPlayer(actor);
  const allWatchers = [
    ...next.players.P1.frontSlots,
    ...next.players.P1.backSlots,
    ...next.players.P2.frontSlots,
    ...next.players.P2.backSlots,
  ].filter((b): b is BoardCardInstance => b !== null && b.instanceId !== playedInst.instanceId && !isBoardCardInactive(b));

  for (const watcher of allWatchers) {
    const latestWatcher = findBoardInstance(next, watcher.instanceId);
    if (!latestWatcher) continue;
    for (const h of getEffectiveHooksForInstance(latestWatcher.instance)) {
      if (latestWatcher.instance.controller === actor && h.onOwnerPlayedCard) {
        next = h.onOwnerPlayedCard({
          state: next,
          self: latestWatcher.instance,
          owner: actor,
          playedInst,
          api,
        });
      }
      if (latestWatcher.instance.controller === oppId && h.onOpponentPlayedCard) {
        next = h.onOpponentPlayedCard({
          state: next,
          self: latestWatcher.instance,
          owner: oppId,
          playedInst,
          api,
        });
      }
    }
  }
  return next;
}

export function fireOnCardAbsorbedHooks(
  state: MatchState,
  absorberInstanceId: string,
  absorbedCard: CardDefinition,
  api: EngineOpsApi
): MatchState {
  let next = state;
  const watchers = [
    ...next.players.P1.frontSlots,
    ...next.players.P1.backSlots,
    ...next.players.P2.frontSlots,
    ...next.players.P2.backSlots,
  ].filter((b): b is BoardCardInstance => b !== null && !isBoardCardInactive(b));

  for (const w of watchers) {
    const latestW = findBoardInstance(next, w.instanceId);
    const latestAbsorber = findBoardInstance(next, absorberInstanceId);
    if (!latestW || !latestAbsorber) continue;
    for (const h of getEffectiveHooksForInstance(latestW.instance)) {
      if (h.onCardAbsorbed) {
        next = h.onCardAbsorbed({
          state: next,
          self: latestW.instance,
          owner: latestW.instance.controller,
          absorberInst: latestAbsorber.instance,
          absorbedCard,
          api,
        });
      }
    }
  }
  return next;
}

export function fireOnCardMovedHooks(
  state: MatchState,
  movedInstanceId: string,
  api: EngineOpsApi
): MatchState {
  let next = state;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const watchers = [...next.players[pid].frontSlots, ...next.players[pid].backSlots].filter(
      (b): b is BoardCardInstance => b !== null && !isBoardCardInactive(b)
    );
    for (const w of watchers) {
      const freshW = findBoardInstance(next, w.instanceId);
      const freshMoved = findBoardInstance(next, movedInstanceId);
      if (!freshW || !freshMoved) continue;
      for (const h of getEffectiveHooksForInstance(freshW.instance)) {
        if (h.onCardMoved) {
          next = h.onCardMoved({
            state: next,
            self: freshW.instance,
            owner: freshW.instance.controller,
            movedInst: freshMoved.instance,
            api,
          });
        }
      }
    }
  }
  return next;
}

export function playCardAsHusk(
  state: MatchState,
  controller: PlayerId,
  rawCard: CardDefinition,
  options?: {
    row?: BoardRow;
    slotIndex?: number;
    reason?: string;
    api?: EngineOpsApi;
  }
): { state: MatchState; instance: BoardCardInstance | null; placed: boolean } {
  if (rawCard.faceState === 'VOID') {
    return {
      state: pushEvent(
        state,
        controller,
        'ERROR',
        `Void Cards cannot be turned into Husks (${rawCard.name}).`
      ),
      instance: null,
      placed: false,
    };
  }

  let targetPos: { row: BoardRow; slotIndex: number } | null = null;
  if (options?.row !== undefined && options?.slotIndex !== undefined) {
    const p = state.players[controller];
    const slots = options.row === 'front' ? p.frontSlots : p.backSlots;
    if (
      options.slotIndex >= 0 &&
      options.slotIndex < slots.length &&
      slots[options.slotIndex] === null &&
      !isSlotLocked(state, controller, options.row, options.slotIndex)
    ) {
      targetPos = { row: options.row, slotIndex: options.slotIndex };
    }
  } else {
    targetPos = findOpenUnlockedSlot(state, controller, ['front', 'back']);
  }

  if (!targetPos) {
    return { state, instance: null, placed: false };
  }

  const taxPaid = payOutsideFieldPlayDiscardTax(
    state,
    controller,
    options?.reason ?? 'play as Husk'
  );
  if (!taxPaid.paid) {
    return {
      state: pushEvent(
        state,
        controller,
        'INFO',
        `${state.players[controller].name} has no cards in hand to discard — could not play ${rawCard.name} as a Husk.`
      ),
      instance: null,
      placed: false,
    };
  }
  const baseState = taxPaid.state;

  const trueOwner = rawCard.originalOwner ?? controller;
  const huskCard = makeHuskCardDefinition(rawCard, trueOwner);
  const inst = makeBoardInstance(
    `inst-${baseState.nextInstanceSeq}`,
    huskCard,
    controller,
    targetPos.row,
    targetPos.slotIndex,
    true,
    { owner: trueOwner, controller }
  );

  const p = baseState.players[controller];
  const nextSlots =
    targetPos.row === 'front' ? [...p.frontSlots] : [...p.backSlots];
  while (nextSlots.length <= targetPos.slotIndex) {
    nextSlots.push(null);
  }
  nextSlots[targetPos.slotIndex] = inst;

  let next: MatchState = {
    ...baseState,
    nextInstanceSeq: baseState.nextInstanceSeq + 1,
    players: {
      ...baseState.players,
      [controller]: {
        ...p,
        frontSlots: targetPos.row === 'front' ? nextSlots : p.frontSlots,
        backSlots: targetPos.row === 'back' ? nextSlots : p.backSlots,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, controller);

  next = pushEvent(
    next,
    controller,
    'EFFECT',
    `${p.name} played ${rawCard.name} as a 0/1 DUR 1 Husk into ${targetPos.row} Slot ${targetPos.slotIndex + 1}${options?.reason ? ` (${options.reason})` : ''}.`
  );

  if (options?.api) {
    next = notifyBoardCardPlayed(next, controller, inst, options.api, {
      incrementCardsPlayed: true,
    });
  }

  return { state: next, instance: inst, placed: true };
}

export function absorbTargetOntoHost(
  state: MatchState,
  targetInstanceId: string,
  hostInstanceId: string,
  options?: {
    allEffectsAsGene?: boolean;
    asHusk?: boolean;
    reason?: string;
  },
  api?: EngineOpsApi
): { state: MatchState; absorbed: boolean } {
  if (targetInstanceId === hostInstanceId) {
    return { state, absorbed: false };
  }
  const targetFound = findBoardInstance(state, targetInstanceId);
  const hostFound = findBoardInstance(state, hostInstanceId);
  if (!targetFound || !hostFound) {
    return { state, absorbed: false };
  }
  if (isSlotLocked(state, targetFound.playerId, targetFound.row, targetFound.slotIndex)) {
    return {
      state: pushEvent(
        state,
        hostFound.instance.controller,
        'EFFECT',
        `Locked slot prevented ${targetFound.instance.card.name} from being Absorbed.`
      ),
      absorbed: false,
    };
  }

  const opsApi = api ?? getEngineOpsApi();
  let next = state;
  for (const h of getEffectiveHooksForInstance(targetFound.instance)) {
    if (h.onBeforeLeaveField) {
      const latestSelf = findBoardInstance(next, targetInstanceId)?.instance ?? targetFound.instance;
      next = h.onBeforeLeaveField({
        state: next,
        self: latestSelf,
        owner: latestSelf.controller,
        destroyerInstanceId: hostInstanceId,
        reason: options?.reason ?? 'Absorbed',
        api: opsApi,
      });
    }
  }

  const latestTargetFound = findBoardInstance(next, targetInstanceId);
  const latestHostFound = findBoardInstance(next, hostInstanceId);
  if (!latestTargetFound || !latestHostFound) {
    return { state: next, absorbed: false };
  }
  if (isSlotLocked(next, latestTargetFound.playerId, latestTargetFound.row, latestTargetFound.slotIndex)) {
    return {
      state: pushEvent(
        next,
        latestHostFound.instance.controller,
        'EFFECT',
        `Locked slot prevented ${latestTargetFound.instance.card.name} from being Absorbed.`
      ),
      absorbed: false,
    };
  }

  const targetInst = latestTargetFound.instance;
  const boardOwner = latestTargetFound.playerId;
  const p = next.players[boardOwner];
  const nextFront =
    latestTargetFound.row === 'front'
      ? p.frontSlots.map((s, idx) => (idx === latestTargetFound.slotIndex ? null : s))
      : p.frontSlots;
  const nextBack =
    latestTargetFound.row === 'back'
      ? p.backSlots.map((s, idx) => (idx === latestTargetFound.slotIndex ? null : s))
      : p.backSlots;

  next = {
    ...next,
    players: {
      ...next.players,
      [boardOwner]: {
        ...p,
        frontSlots: nextFront,
        backSlots: nextBack,
      },
    },
  };

  next = removeFromShelterLists(next, boardOwner, targetInst.instanceId);
  next = normalizePlayerBoardSlots(next, boardOwner);
  if (targetInst.attachedMp.length > 0) {
    next = orphanCardsForPlayer(next, targetInst.owner, targetInst.attachedMp, {
      forceMp: true,
      reason: `${targetInst.card.name} Absorbed`,
    });
  }
  for (const att of targetInst.attachedActiveCards ?? []) {
    for (const h of getEffectiveHooksForInstance(att)) {
      if (h.onBeforeLeaveField) {
        next = h.onBeforeLeaveField({
          state: next,
          self: att,
          owner: att.controller,
          destroyerInstanceId: hostInstanceId,
          reason: `${targetInst.card.name} Absorbed`,
          api: opsApi,
        });
      }
    }
    next = sendCardToDiscard(next, att.controller, {
      ...att.card,
      originalOwner: att.owner ?? att.controller,
    });
  }
  if ((targetInst.banishedUnder?.length ?? 0) > 0) {
    next = releaseBanishedUnder(next, targetInst, `${targetInst.card.name} Absorbed`);
  }

  const rawCard = targetInst.mimicOriginalCard ?? targetInst.card;
  const isHusk = Boolean(options?.asHusk || rawCard.faceState === 'HUSK');
  const storedCard = isHusk
    ? makeHuskCardDefinition(rawCard, targetInst.owner)
    : rawCard;
  const newEntries: AbsorbedCardEntry[] = [
    buildAbsorbedEntry(storedCard, targetInst.owner, next.nextEventSeq, {
      faceDownHusk: isHusk,
      allEffectsAsGene: Boolean(options?.allEffectsAsGene && !isHusk),
    }),
    ...(targetInst.absorbedCards ?? []),
  ];

  next = updateBoardInstance(next, hostInstanceId, (inst) => ({
    ...inst,
    absorbedCards: [...(inst.absorbedCards ?? []), ...newEntries],
  }));

  next = pushEvent(
    next,
    latestHostFound.instance.controller,
    'EFFECT',
    `${latestHostFound.instance.card.name} Absorbed ${targetInst.card.name}${
      (targetInst.absorbedCards?.length ?? 0) > 0
        ? ` (+${targetInst.absorbedCards.length} attached)`
        : ''
    }${options?.allEffectsAsGene ? ' (all effects treated as Gene)' : ''}${options?.reason ? ` — ${options.reason}` : ''}.`
  );

  if (api) {
    // Check self-absorbed hook on the absorbed card (e.g. Amorphous Mass)
    const selfAbsorbHook = getCardHooks(storedCard)?.onCardAbsorbed;
    const latestHost = findBoardInstance(next, hostInstanceId)?.instance;
    if (selfAbsorbHook && latestHost) {
      next = selfAbsorbHook({
        state: next,
        self: targetInst,
        owner: targetInst.owner,
        absorberInst: latestHost,
        absorbedCard: storedCard,
        api,
      });
    }

    for (const entry of newEntries) {
      next = fireOnCardAbsorbedHooks(next, hostInstanceId, entry.card, api);
    }
  }

  return { state: next, absorbed: true };
}

export function rescueOrphanedHusksL3(
  state: MatchState,
  playerId: PlayerId,
  cards: CardDefinition[],
  options?: { reason?: string; api?: EngineOpsApi }
): MatchState {
  if (cards.length === 0) return state;
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Gene Hunters', 3, undefined, state)) {
    return orphanCardsForPlayer(state, playerId, cards, { reason: options?.reason });
  }

  let next = state;
  const remainingOrphans: CardDefinition[] = [];
  for (const card of cards) {
    if (card.faceState === 'HUSK') {
      const res = playCardAsHusk(next, playerId, card, {
        reason: options?.reason ?? 'Gene Hunters L3 orphaned Husk rescue',
        api: options?.api,
      });
      if (res.placed) {
        next = res.state;
        continue;
      }
    }
    remainingOrphans.push(card);
  }
  if (remainingOrphans.length > 0) {
    next = orphanCardsForPlayer(next, playerId, remainingOrphans, {
      reason: options?.reason,
    });
  }
  return next;
}

export function fireAbsorbedCardOrphanedOrConsumedHook(
  state: MatchState,
  hostController: PlayerId,
  entry: AbsorbedCardEntry,
  cause: 'ORPHANED' | 'CONSUMED' | 'HOST_DESTROYED',
  api?: EngineOpsApi
): MatchState {
  if (entry.faceDownHusk || entry.card.faceState === 'VOID' || state.stage === 'GAME_OVER') {
    return state;
  }
  const sc = getCardScript(entry.card);
  if (!sc) return state;
  const opsApi = api ?? getEngineOpsApi();
  let next = state;
  const geneHook = sc.gene?.hooks?.onAbsorbedCardOrphanedOrConsumed;
  if (geneHook) {
    next = geneHook({
      state: next,
      hostController,
      absorbedCard: entry.card,
      cause,
      api: opsApi,
    });
  }
  const baseHook = sc.hooks?.onAbsorbedCardOrphanedOrConsumed;
  if (baseHook && baseHook !== geneHook && (entry.allEffectsAsGene || !geneHook)) {
    next = baseHook({
      state: next,
      hostController,
      absorbedCard: entry.card,
      cause,
      api: opsApi,
    });
  }
  return next;
}

export function detachOrphanedAbsorbedCardsFromHost(
  state: MatchState,
  hostInst: BoardCardInstance,
  reason: string,
  cause: 'ORPHANED' | 'HOST_DESTROYED',
  api?: EngineOpsApi
): MatchState {
  const absorbed = hostInst.absorbedCards ?? [];
  if (absorbed.length === 0) return state;
  const opsApi = api ?? getEngineOpsApi();
  const hostGeneLive =
    !isBoardCardInactive(hostInst) && !areInstanceGeneEffectsSuppressed(hostInst);
  let next = state;
  for (const abs of absorbed) {
    const absCard: CardDefinition = abs.faceDownHusk
      ? {
          ...abs.card,
          originalOwner: abs.originalOwner,
          originalFace: abs.card.originalFace ?? abs.card,
          faceState: 'HUSK' as const,
        }
      : { ...abs.card, originalOwner: abs.originalOwner };
    next = rescueOrphanedHusksL3(next, hostInst.controller, [absCard], {
      reason,
      api: opsApi,
    });
    if (hostGeneLive && !abs.faceDownHusk) {
      next = fireAbsorbedCardOrphanedOrConsumedHook(
        next,
        hostInst.controller,
        abs,
        cause,
        opsApi
      );
    }
  }
  return next;
}

export function hostHasRfgConsumedFlag(hostInst: BoardCardInstance): boolean {
  return Boolean(hostInst.customFlags?.rfgConsumedCards);
}

export function consumeAttachedCards(
  state: MatchState,
  hostInstanceId: string,
  count: number,
  options?: {
    indices?: number[];
    playNonHusksAsHusk?: boolean;
    reason?: string;
    api?: EngineOpsApi;
  }
): { state: MatchState; consumed: AbsorbedCardEntry[]; success: boolean } {
  const hostFound = findBoardInstance(state, hostInstanceId);
  if (!hostFound) return { state, consumed: [], success: false };
  const host = hostFound.instance;
  const attached = host.absorbedCards ?? [];
  if (count <= 0) return { state, consumed: [], success: true };
  if (attached.length < count) return { state, consumed: [], success: false };

  let chosenIndices: number[];
  if (options?.indices && options.indices.length === count) {
    chosenIndices = Array.from(new Set(options.indices)).filter(
      (idx) => idx >= 0 && idx < attached.length
    );
    if (chosenIndices.length !== count) {
      return { state, consumed: [], success: false };
    }
  } else {
    // Prefer consuming facedown Husks first so faceup Gene providers stay attached
    const ordered = attached
      .map((entry, idx) => ({ entry, idx }))
      .sort((a, b) => (a.entry.faceDownHusk === b.entry.faceDownHusk ? a.idx - b.idx : a.entry.faceDownHusk ? -1 : 1));
    chosenIndices = ordered.slice(0, count).map((o) => o.idx);
  }

  const removeSet = new Set(chosenIndices);
  const consumed = chosenIndices.map((idx) => attached[idx]);
  const remaining = attached.filter((_, idx) => !removeSet.has(idx));

  const hostGeneLive = !isBoardCardInactive(host) && !areInstanceGeneEffectsSuppressed(host);
  let next = updateBoardInstance(state, hostInstanceId, (inst) => ({
    ...inst,
    absorbedCards: remaining,
  }));

  const rfgMode = hostHasRfgConsumedFlag(host);
  const controller = host.controller;
  const opsApi = options?.api ?? getEngineOpsApi();

  for (const entry of consumed) {
    if (rfgMode) {
      const reverted = revertCardToOriginalFace({
        ...entry.card,
        originalOwner: entry.originalOwner,
      });
      const ownerP = next.players[entry.originalOwner];
      next = {
        ...next,
        players: {
          ...next.players,
          [entry.originalOwner]: {
            ...ownerP,
            removedFromGame: [...ownerP.removedFromGame, reverted],
          },
        },
      };
      next = pushEvent(
        next,
        controller,
        'EFFECT',
        `${host.card.name} Consumed ${entry.card.name} → removed from the game!`
      );
      if (hostGeneLive && !entry.faceDownHusk) {
        next = fireAbsorbedCardOrphanedOrConsumedHook(next, controller, entry, 'CONSUMED', opsApi);
      }
      continue;
    }

    if (!entry.faceDownHusk && options?.playNonHusksAsHusk !== false && entry.card.faceState !== 'VOID') {
      const playedHusk = playCardAsHusk(next, controller, entry.card, {
        reason: `Consumed non-Husk by ${host.card.name}`,
        api: opsApi,
      });
      if (playedHusk.placed) {
        next = playedHusk.state;
        if (hostGeneLive) {
          next = fireAbsorbedCardOrphanedOrConsumedHook(next, controller, entry, 'CONSUMED', opsApi);
        }
        continue;
      }
    }

    next = sendCardToDiscard(next, controller, {
      ...entry.card,
      originalOwner: entry.originalOwner,
    });
    if (hostGeneLive && !entry.faceDownHusk) {
      next = fireAbsorbedCardOrphanedOrConsumedHook(next, controller, entry, 'CONSUMED', opsApi);
    }
  }

  next = pushEvent(
    next,
    controller,
    'EFFECT',
    `${host.card.name} Consumed ${consumed.length} attached card${consumed.length === 1 ? '' : 's'}${options?.reason ? ` (${options.reason})` : ''}.`
  );

  return { state: next, consumed, success: true };
}

export function consumeSpecificAttachedCard(
  state: MatchState,
  hostInstanceId: string,
  indexOrPredicate: number | ((entry: AbsorbedCardEntry, idx: number) => boolean),
  options?: {
    playNonHusksAsHusk?: boolean;
    reason?: string;
    api?: EngineOpsApi;
  }
): { state: MatchState; consumed: AbsorbedCardEntry | null; success: boolean } {
  const hostFound = findBoardInstance(state, hostInstanceId);
  if (!hostFound) return { state, consumed: null, success: false };
  const attached = hostFound.instance.absorbedCards ?? [];
  const idx =
    typeof indexOrPredicate === 'number'
      ? indexOrPredicate
      : attached.findIndex(indexOrPredicate);
  if (idx < 0 || idx >= attached.length) {
    return { state, consumed: null, success: false };
  }
  const res = consumeAttachedCards(state, hostInstanceId, 1, {
    ...options,
    indices: [idx],
  });
  return { state: res.state, consumed: res.consumed[0] ?? null, success: res.success };
}

export function validateGeneHuntersFactionRule(
  state: MatchState,
  action: Extract<MatchAction, { type: 'ACTIVATE_FACTION_RULE' }>
): { state: MatchState; label: string; error: string | null } {
  const actor = state.players[action.player];
  if (state.phase !== 'G' && state.phase !== 'R') {
    return {
      state,
      label: '',
      error: 'Gene Hunters G/R (Use) rules require Group or Regroup phase.',
    };
  }

  switch (action.ruleId) {
    case 'GENE_GR_HAND_TO_HUSK': {
      if (!hasFactionAccess(actor, 'Gene Hunters', 0, action.ruleId)) {
        return { state, label: '', error: 'Requires Gene Hunters access (LR0+).' };
      }
      const repeatable = hasFactionAccess(actor, 'Gene Hunters', 1);
      const used = actor.optUsed[action.ruleId] ?? 0;
      if (!repeatable && used >= 1) {
        return {
          state,
          label: '',
          error: 'Gene Hunters G/R (Use) Create 1 Husk is OPT (Repeatable at L1+).',
        };
      }
      const hasValidHand = actor.hand.some(
        (c) => !c.isMpCard && c.faceState !== 'VOID' && c.faceState !== 'HUSK'
      );
      if (!hasValidHand) {
        return { state, label: '', error: 'No eligible non-Husk card in hand to flip into a Husk.' };
      }
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [action.player]: {
              ...actor,
              optUsed: { ...actor.optUsed, [action.ruleId]: used + 1 },
            },
          },
        },
        label: 'Gene Hunters G/R (Use): Create 1 Husk in Hand',
        error: null,
      };
    }

    case 'GENE_GR_ABSORB_BOARD': {
      if (!hasFactionAccess(actor, 'Gene Hunters', 0, action.ruleId)) {
        return { state, label: '', error: 'Requires Gene Hunters access (LR0+).' };
      }
      const repeatable = hasFactionAccess(actor, 'Gene Hunters', 1);
      const used = actor.optUsed[action.ruleId] ?? 0;
      if (!repeatable && used >= 1) {
        return {
          state,
          label: '',
          error: 'Gene Hunters G/R (Use) Absorb is OPT (Repeatable at L1+).',
        };
      }
      const eligibleControlled: BoardCardInstance[] = [];
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const p = state.players[pid];
        p.frontSlots.forEach((b, idx) => {
          if (
            b !== null &&
            b.controller === action.player &&
            !isBoardCardInactive(b) &&
            !isSlotLocked(state, pid, 'front', idx)
          ) {
            eligibleControlled.push(b);
          }
        });
        p.backSlots.forEach((b, idx) => {
          if (
            b !== null &&
            b.controller === action.player &&
            !isBoardCardInactive(b) &&
            !isSlotLocked(state, pid, 'back', idx)
          ) {
            eligibleControlled.push(b);
          }
        });
      }
      if (eligibleControlled.length < 2) {
        return {
          state,
          label: '',
          error: 'Requires at least 2 active unlocked controlled cards on the field to Absorb.',
        };
      }
      return {
        state: {
          ...state,
          players: {
            ...state.players,
            [action.player]: {
              ...actor,
              optUsed: { ...actor.optUsed, [action.ruleId]: used + 1 },
            },
          },
        },
        label: 'Gene Hunters G/R (Use): Absorb Own Card onto Ally',
        error: null,
      };
    }

    case 'GENE_L3_MOVE_ANY': {
      if (!hasFactionAccess(actor, 'Gene Hunters', 3, action.ruleId)) {
        return { state, label: '', error: 'Requires Gene Hunters Loyalty 3+.' };
      }
      const hasMovable = [...actor.frontSlots, ...actor.backSlots].some(
        (b) =>
          b !== null &&
          !isBoardCardInactive(b) &&
          b.card.region === 'Any' &&
          !isSlotLocked(state, action.player, b.row, b.slotIndex) &&
          (actor.optUsed[`GENE_L3_MOVE:${b.instanceId}`] ?? 0) < 1
      );
      if (!hasMovable) {
        return {
          state,
          label: '',
          error: 'No eligible unmoved "Any" card on your field to move.',
        };
      }
      if (!findOpenUnlockedSlot(state, action.player)) {
        return { state, label: '', error: 'No open unlocked slot to move a card into.' };
      }
      return {
        state,
        label: 'Gene Hunters L3 G/R (Use): Move Any Card',
        error: null,
      };
    }

    default:
      return { state, label: '', error: 'Unsupported Gene Hunters faction rule.' };
  }
}

export function resolveGeneHuntersFactionRule(
  state: MatchState,
  item: FactionRuleStackItem,
  _cardCatalog?: Map<string, CardDefinition>
): MatchState {
  const actor = state.players[item.actor];
  switch (item.ruleId) {
    case 'GENE_GR_HAND_TO_HUSK': {
      const candidates: PromptCandidate[] = [];
      actor.hand.forEach((c, index) => {
        if (c.isMpCard || c.faceState === 'VOID' || c.faceState === 'HUSK') return;
        candidates.push({
          id: `hand:${item.actor}:${index}`,
          label: c.name,
          sublabel: `${c.type} · Cost ${c.cost || '0'}`,
          ref: { kind: 'HAND_INDEX', owner: item.actor, index },
        });
      });
      if (candidates.length === 0) {
        return pushEvent(
          state,
          item.actor,
          'EFFECT',
          'Gene Hunters G/R (Use): No eligible hand card to flip into a Husk.'
        );
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: item.actor,
          title: 'Gene Hunters G/R (Use) — Create 1 Husk in Hand',
          description:
            'Select a card in your hand to flip into a 0/1 DUR 1 Husk (remains in hand until played).',
          minTargets: 1,
          maxTargets: 1,
          candidates,
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'GENE_RULE_HAND_TO_HUSK',
            context: { actor: item.actor, sourceCard: actor.hand[0], sourceInstanceId: null },
          },
        },
      };
    }

    case 'GENE_GR_ABSORB_BOARD': {
      const candidates: PromptCandidate[] = [];
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const p = state.players[pid];
        for (const row of ['front', 'back'] as BoardRow[]) {
          const slots = row === 'front' ? p.frontSlots : p.backSlots;
          slots.forEach((inst, idx) => {
            if (
              !inst ||
              inst.controller !== item.actor ||
              isBoardCardInactive(inst) ||
              isSlotLocked(state, pid, row, idx)
            ) {
              return;
            }
            candidates.push({
              id: `board:${inst.instanceId}`,
              label: `${inst.card.name} (${inst.row} #${inst.slotIndex + 1})`,
              sublabel: `${inst.absorbedCards.length} absorbed`,
              ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
            });
          });
        }
      }
      if (candidates.length < 2) {
        return pushEvent(
          state,
          item.actor,
          'EFFECT',
          'Gene Hunters G/R (Use): Need at least 2 controlled cards on the field to Absorb.'
        );
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: item.actor,
          title: 'Gene Hunters G/R (Use) — Choose Host Card',
          description: 'Select the card on your field that will Absorb another card.',
          minTargets: 1,
          maxTargets: 1,
          candidates,
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'GENE_RULE_ABSORB_HOST',
            context: {
              actor: item.actor,
              sourceCard: state.players[item.actor].hand[0] ?? {
                num: '',
                id: 'GH_RULE',
                linkedCardId: null,
                layout: 'Rules',
                name: 'Gene Hunters Absorb',
                faction: 'Gene Hunters',
                region: 'Any',
                type: 'Rules',
                loyaltyLevel: 0,
                cost: '0',
                atk: null,
                hp: null,
                spd: null,
                dur: null,
                effects: '',
                source: 'seed',
              },
              sourceInstanceId: null,
            },
          },
        },
      };
    }

    case 'GENE_L3_MOVE_ANY': {
      const candidates: PromptCandidate[] = [];
      for (const inst of [...actor.frontSlots, ...actor.backSlots]) {
        if (
          !inst ||
          isBoardCardInactive(inst) ||
          inst.card.region !== 'Any' ||
          isSlotLocked(state, item.actor, inst.row, inst.slotIndex) ||
          (actor.optUsed[`GENE_L3_MOVE:${inst.instanceId}`] ?? 0) >= 1
        ) {
          continue;
        }
        candidates.push({
          id: `board:${inst.instanceId}`,
          label: `${inst.card.name} (${inst.row} #${inst.slotIndex + 1})`,
          sublabel: 'Any-region card',
          ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
        });
      }
      if (candidates.length === 0) {
        return pushEvent(
          state,
          item.actor,
          'EFFECT',
          'Gene Hunters L3 G/R (Use): No eligible "Any" card to move.'
        );
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: item.actor,
          title: 'Gene Hunters L3 G/R (Use) — Choose Card to Move',
          description: 'Select an "Any" card on your field to move to an open Front or Back slot.',
          minTargets: 1,
          maxTargets: 1,
          candidates,
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'GENE_RULE_MOVE_CARD',
            context: {
              actor: item.actor,
              sourceCard: candidates[0]
                ? findBoardInstance(state, (candidates[0].ref as { kind: 'BOARD_CARD'; instanceId: string }).instanceId)!.instance.card
                : {
                    num: '',
                    id: 'GH_RULE',
                    linkedCardId: null,
                    layout: 'Rules',
                    name: 'Gene Hunters Move',
                    faction: 'Gene Hunters',
                    region: 'Any',
                    type: 'Rules',
                    loyaltyLevel: 0,
                    cost: '0',
                    atk: null,
                    hp: null,
                    spd: null,
                    dur: null,
                    effects: '',
                    source: 'seed',
                  },
              sourceInstanceId: null,
            },
          },
        },
      };
    }

    default:
      return state;
  }
}
