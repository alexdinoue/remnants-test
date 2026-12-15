import {
  applyLivingOnNonDrawHandEntry,
  checkDeckEmptiedHooks,
  collectSortedActiveBoardInstances,
  describeUniqueConflict,
  drawCardsForPlayer,
  findAllControlledUniqueConflicts,
  findBoardInstance,
  findOrExpandOverflowSlot,
  isBoardCardInactive,
  isSlotLocked,
  makeBoardInstance,
  normalizePlayerBoardSlots,
  orphanCardsForPlayer,
  otherPlayer,
  pushEvent,
  removeFromShelterLists,
  revertCardToOriginalFace,
  sendCardToDiscard,
} from './board';
export { applyLivingOnNonDrawHandEntry };
import { getCardHooks, getCardScript, getEffectiveHooksForInstance } from './cards';
import {
  applyNonHandMpSpend,
  buildHandCostCandidates,
  collectMpCostCandidates,
  formatMpSpendNote,
  parseMpCostSourceIds,
  shouldPromptMpPayment,
} from './costs';
import {
  checkAttachedMpEmptyHook,
  checkBeforeNonDestroyLeaveField,
  destroyUnplacedBoardCandidate,
  releaseBanishedUnder,
} from './damage';
import { runEffectOps } from './effectRunner';
import { hasFactionAccess } from './factionAccess';
import {
  cardHasFaction,
  cardMatchesName,
  doesCardIgnoreSlotLimit,
  doesInstanceIgnoreSlotLimit,
  getBoardTopology,
  getEffectiveLoyalty,
  getEffectivePlayCost,
  getEffectiveSpdInState,
  getRowSlotCapacity,
  isCardUnique,
  isMinionCard,
  validateCardPlay,
} from './factions';
import {
  buildAbsorbedEntry,
  detachOrphanedAbsorbedCardsFromHost,
  getAbsorbableUnitCountForInstance,
} from './geneHunters';
import {
  getStoreCapacityForInstance,
  openMachineStoreWindow,
  spendAvailableMachinePower,
} from './machines';
import { pushStackItem } from './stack';
import { enqueueOrDrainTriggeredEffects } from './triggerQueue';
import type {
  AbsorbedCardEntry,
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  CostChoiceContinuation,
  EffectContext,
  EffectOp,
  EngineOpsApi,
  LoyaltyAllocation,
  MatchState,
  PlayCardStackItem,
  PlayerId,
  PlayerResources,
  PlayerState,
  PromptCandidate,
  QueuedTriggeredEffect,
  StackItem,
} from './types';

export function clearLivingStatus(card: CardDefinition): CardDefinition {
  if (!card.hasLiving) return card;
  return { ...card, hasLiving: false };
}

/**
 * Buries a card (moves it into Discard from deck, hand, or field), honoring
 * Reanimators L3 opponent Bury theft, onCardBuried hooks, and Living draw.
 */
export function buryCard(
  state: MatchState,
  actingPlayer: PlayerId,
  card: CardDefinition,
  fromZone: 'DECK' | 'HAND' | 'FIELD' | 'OTHER',
  api?: EngineOpsApi,
  sourceInstanceId?: string | null
): MatchState {
  if (state.stage === 'GAME_OVER') return state;
  const actP = state.players[actingPlayer];
  const origOwner = card.originalOwner ?? actingPlayer;
  const hadLiving = Boolean(card.hasLiving);
  const stealOpponentBury =
    origOwner !== actingPlayer && hasFactionAccess(actP, 'Reanimators', 3);

  let next = sendCardToDiscard(state, actingPlayer, card, {
    destinationOverride: stealOpponentBury ? actingPlayer : origOwner,
  });

  next = pushEvent(
    next,
    actingPlayer,
    'EFFECT',
    `${actP.name} Buried ${card.name} from ${fromZone}${stealOpponentBury ? ' (Reanimators L3 theft into own Discard)' : ''}.`
  );

  if (api) {
    const buryQueue: QueuedTriggeredEffect[] = [];
    for (const w of collectSortedActiveBoardInstances(next)) {
      if (w.effectsDisabled) continue;
      if (getEffectiveHooksForInstance(w).some((h) => Boolean(h.onCardBuried))) {
        buryQueue.push({
          kind: 'WATCHER_HOOK',
          hook: 'onCardBuried',
          watcherInstanceId: w.instanceId,
          owner: w.controller,
          payload: {
            buriedCard: card,
            fromZone,
            byPlayer: actingPlayer,
            sourceInstanceId: sourceInstanceId ?? null,
          },
        });
      }
    }

    // Self-bury trigger on the buried card itself (e.g. when buried from hand, deck, or field)
    const selfHooks = getCardHooks(card);
    if (selfHooks?.onCardBuried && next.stage !== 'GAME_OVER') {
      const syntheticSelf = makeBoardInstance(
        `buried-self:${card.id}`,
        card,
        origOwner,
        'front',
        0,
        false
      );
      syntheticSelf.controller = actingPlayer;
      buryQueue.push({
        kind: 'WATCHER_HOOK',
        hook: 'onCardBuried',
        watcherInstanceId: syntheticSelf.instanceId,
        watcherSnapshot: syntheticSelf,
        owner: origOwner,
        payload: {
          buriedCard: card,
          fromZone,
          byPlayer: actingPlayer,
          sourceInstanceId: sourceInstanceId ?? null,
        },
      });
    }

    if (buryQueue.length > 0) {
      next = enqueueOrDrainTriggeredEffects(next, buryQueue);
    }
  }

  // Living draw trigger: first time one of your Living cards is Buried each turn, including opponent turns (L4: Repeatable 1 -> 2x)
  if (hadLiving && next.stage !== 'GAME_OVER') {
    const livingOwner = origOwner;
    const ownerP = next.players[livingOwner];
    const maxDraws = hasFactionAccess(ownerP, 'Reanimators', 4, undefined, next) ? 2 : 1;
    const usedDraws = ownerP.livingBuryDrawsThisTurn ?? 0;
    if (usedDraws < maxDraws) {
      next = {
        ...next,
        players: {
          ...next.players,
          [livingOwner]: {
            ...ownerP,
            livingBuryDrawsThisTurn: usedDraws + 1,
          },
        },
      };
      next = drawCardsForPlayer(next, livingOwner, 1, `Living Buried (${card.name})`);
    }
  }

  return next;
}

export function buryFromHand(
  state: MatchState,
  actingPlayer: PlayerId,
  handIndices: number[],
  api?: EngineOpsApi,
  sourceInstanceId?: string | null
): MatchState {
  const p = state.players[actingPlayer];
  const validIndices = Array.from(new Set(handIndices))
    .filter((i) => Number.isInteger(i) && i >= 0 && i < p.hand.length)
    .sort((a, b) => b - a);
  if (validIndices.length === 0) return state;

  const buriedCards = validIndices
    .slice()
    .reverse()
    .map((idx) => p.hand[idx]);
  const removeSet = new Set(validIndices);

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [actingPlayer]: {
        ...p,
        hand: p.hand.filter((_, i) => !removeSet.has(i)),
      },
    },
  };

  for (const bc of buriedCards) {
    if (next.stage === 'GAME_OVER') break;
    next = buryCard(next, actingPlayer, bc, 'HAND', api, sourceInstanceId);
  }
  return next;
}

export function buryDeckTop(
  state: MatchState,
  actingPlayer: PlayerId,
  count: number,
  api?: EngineOpsApi,
  targetDeckPlayer: PlayerId = actingPlayer,
  sourceInstanceId?: string | null
): MatchState {
  if (count <= 0 || state.stage === 'GAME_OVER') return state;
  const p = state.players[targetDeckPlayer];
  const take = Math.min(count, p.deck.length);
  if (take <= 0) return state;

  const milled = p.deck.slice(0, take);
  const remainingDeck = p.deck.slice(take);
  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [targetDeckPlayer]: {
        ...p,
        deck: remainingDeck,
      },
    },
  };

  for (const c of milled) {
    if (next.stage === 'GAME_OVER') break;
    next = buryCard(next, actingPlayer, c, 'DECK', api, sourceInstanceId);
  }
  if (remainingDeck.length === 0 && next.players[targetDeckPlayer].deck.length === 0) {
    next = checkDeckEmptiedHooks(next, targetDeckPlayer);
  }
  return next;
}

export function buryBoardInstance(
  state: MatchState,
  actingPlayer: PlayerId,
  instanceId: string,
  api?: EngineOpsApi,
  sourceInstanceId?: string | null,
  options?: { bypassLeaveReplacement?: boolean }
): { state: MatchState; buried: boolean } {
  const found = findBoardInstance(state, instanceId);
  if (!found) return { state, buried: false };
  if (isSlotLocked(state, found.playerId, found.row, found.slotIndex)) {
    const lockedState = pushEvent(
      state,
      actingPlayer,
      'EFFECT',
      `Locked slot prevented ${found.instance.card.name} from being Buried.`
    );
    return { state: lockedState, buried: false };
  }

  const leaveRep = checkBeforeNonDestroyLeaveField(
    state,
    instanceId,
    'BURY',
    'Buried from field',
    { bypassLeaveReplacement: options?.bypassLeaveReplacement, api }
  );
  if (leaveRep.preventLeave) {
    return { state: leaveRep.state, buried: false };
  }

  let next = leaveRep.state;
  const inst = found.instance;
  if (api) {
    for (const h of getEffectiveHooksForInstance(inst)) {
      if (h.onBeforeLeaveField) {
        next = h.onBeforeLeaveField({
          state: next,
          self: inst,
          owner: inst.controller,
          reason: 'Buried from field',
          api,
        });
      }
    }
  }

  const latestFound = findBoardInstance(next, instanceId);
  if (!latestFound) return { state: next, buried: false };

  const fieldOwner = latestFound.playerId;
  const fieldP = next.players[fieldOwner];
  const slotInst = (latestFound.row === 'front' ? fieldP.frontSlots : fieldP.backSlots)[
    latestFound.slotIndex
  ];

  if (slotInst && slotInst.instanceId === instanceId) {
    const nextSlots =
      latestFound.row === 'front' ? [...fieldP.frontSlots] : [...fieldP.backSlots];
    nextSlots[latestFound.slotIndex] = null;
    next = {
      ...next,
      players: {
        ...next.players,
        [fieldOwner]: {
          ...fieldP,
          frontSlots: latestFound.row === 'front' ? nextSlots : fieldP.frontSlots,
          backSlots: latestFound.row === 'back' ? nextSlots : fieldP.backSlots,
        },
      },
    };
    next = removeFromShelterLists(next, fieldOwner, instanceId);
    next = normalizePlayerBoardSlots(next, fieldOwner);
    if (slotInst.attachedMp.length > 0) {
      next = orphanCardsForPlayer(next, slotInst.controller, slotInst.attachedMp, {
        forceMp: true,
        reason: `${slotInst.card.name} buried`,
      });
    }
    if ((slotInst.absorbedCards ?? []).length > 0) {
      next = detachOrphanedAbsorbedCardsFromHost(
        next,
        slotInst,
        `${slotInst.card.name} buried (absorbed)`,
        'ORPHANED',
        api
      );
    }
    if ((slotInst.attachedActiveCards ?? []).length > 0) {
      for (const att of slotInst.attachedActiveCards) {
        next = sendCardToDiscard(next, att.controller, {
          ...att.card,
          originalOwner: att.owner ?? att.controller,
        });
      }
    }
    next = releaseBanishedUnder(next, slotInst, `${slotInst.card.name} buried`);
  } else if (slotInst) {
    const nextSlots =
      latestFound.row === 'front' ? [...fieldP.frontSlots] : [...fieldP.backSlots];
    nextSlots[latestFound.slotIndex] = {
      ...slotInst,
      attachedActiveCards: (slotInst.attachedActiveCards ?? []).filter(
        (a) => a.instanceId !== instanceId
      ),
    };
    next = {
      ...next,
      players: {
        ...next.players,
        [fieldOwner]: {
          ...fieldP,
          frontSlots: latestFound.row === 'front' ? nextSlots : fieldP.frontSlots,
          backSlots: latestFound.row === 'back' ? nextSlots : fieldP.backSlots,
        },
      },
    };
  }

  const cardToBury = latestFound.instance.mimicOriginalCard ?? latestFound.instance.card;
  next = buryCard(
    next,
    actingPlayer,
    { ...cardToBury, originalOwner: latestFound.instance.owner ?? cardToBury.originalOwner ?? fieldOwner },
    'FIELD',
    api,
    sourceInstanceId
  );
  return { state: next, buried: true };
}

function checkReturnInterceptHooks(
  state: MatchState,
  actingPlayer: PlayerId,
  card: CardDefinition,
  api?: EngineOpsApi
): { state: MatchState; toHandInstead: boolean } {
  if (!api) return { state, toHandInstead: false };
  let next = state;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = next.players[pid];
    for (const inst of [...p.frontSlots, ...p.backSlots]) {
      if (!inst || inst.controller !== actingPlayer || inst.effectsDisabled || isBoardCardInactive(inst)) {
        continue;
      }
      const fresh = findBoardInstance(next, inst.instanceId);
      if (!fresh) continue;
      for (const h of getEffectiveHooksForInstance(fresh.instance)) {
        if (!h.onReturnFromDiscardIntercept) continue;
        const res = h.onReturnFromDiscardIntercept({
          state: next,
          self: fresh.instance,
          owner: actingPlayer,
          returnedCard: card,
          api,
        });
        if (res) {
          next = res.state;
          if (res.toHandInstead) {
            return { state: next, toHandInstead: true };
          }
        }
      }
    }
  }
  return { state: next, toHandInstead: false };
}

/**
 * Returns a card from Discard to the top of Deck (default) or to Hand.
 * Honors `onReturnFromDiscardIntercept` (e.g. exhaust to return to hand instead)
 * and GA #17 / Reanimators L3 (foreign-owned cards entering a deck return to owner's discard instead).
 */
export function returnFromDiscard(
  state: MatchState,
  actingPlayer: PlayerId,
  discardOwner: PlayerId,
  discardIndex: number,
  destination: 'DECK_TOP' | 'HAND',
  api?: EngineOpsApi
): MatchState {
  const dp = state.players[discardOwner];
  if (discardIndex < 0 || discardIndex >= dp.discard.length) return state;

  const picked = dp.discard[discardIndex];
  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [discardOwner]: {
        ...dp,
        discard: dp.discard.filter((_, i) => i !== discardIndex),
      },
    },
  };

  let actualDest = destination;
  if (destination === 'DECK_TOP') {
    const intercepted = checkReturnInterceptHooks(next, actingPlayer, picked, api);
    next = intercepted.state;
    if (intercepted.toHandInstead) {
      actualDest = 'HAND';
    }
  }

  if (actualDest === 'HAND') {
    const reverted = revertCardToOriginalFace({
      ...picked,
      originalOwner: picked.originalOwner ?? discardOwner,
    });
    const destPlayer = next.players[actingPlayer];
    const withLiving = applyLivingOnNonDrawHandEntry(reverted, destPlayer);
    next = {
      ...next,
      players: {
        ...next.players,
        [actingPlayer]: {
          ...destPlayer,
          hand: [...destPlayer.hand, withLiving],
        },
      },
    };
    return pushEvent(
      next,
      actingPlayer,
      'EFFECT',
      `${destPlayer.name} Returned ${withLiving.name} from Discard to Hand.`
    );
  }

  // Destination: DECK_TOP
  const trueOwner = picked.originalOwner ?? discardOwner;
  if (trueOwner !== actingPlayer) {
    next = sendCardToDiscard(next, actingPlayer, picked, { forceRevert: true });
    return pushEvent(
      next,
      actingPlayer,
      'EFFECT',
      `${picked.name} belongs to ${next.players[trueOwner].name} and returned to their Discard instead of entering ${next.players[actingPlayer].name}'s Deck.`
    );
  }

  const reverted = revertCardToOriginalFace({ ...picked, originalOwner: trueOwner });
  const targetP = next.players[actingPlayer];
  next = {
    ...next,
    players: {
      ...next.players,
      [actingPlayer]: {
        ...targetP,
        deck: [reverted, ...targetP.deck],
      },
    },
  };
  return pushEvent(
    next,
    actingPlayer,
    'EFFECT',
    `${targetP.name} Returned ${reverted.name} from Discard to top of Deck.`
  );
}

/**
 * Returns a card from Oblivion to top of Deck (or Hand if intercepted).
 */
export function returnFromOblivion(
  state: MatchState,
  actingPlayer: PlayerId,
  oblivionOwner: PlayerId,
  oblivionIndex: number,
  destination: 'DECK_TOP' | 'HAND',
  api?: EngineOpsApi
): MatchState {
  const op = state.players[oblivionOwner];
  if (oblivionIndex < 0 || oblivionIndex >= op.oblivion.length) return state;

  const picked = op.oblivion[oblivionIndex];
  let next: MatchState = {
    ...state,
    zoneTransitionCountThisTurn: (state.zoneTransitionCountThisTurn ?? 0) + 1,
    players: {
      ...state.players,
      [oblivionOwner]: {
        ...op,
        oblivion: op.oblivion.filter((_, i) => i !== oblivionIndex),
      },
    },
  };

  let actualDest = destination;
  if (destination === 'DECK_TOP') {
    const intercepted = checkReturnInterceptHooks(next, actingPlayer, picked, api);
    next = intercepted.state;
    if (intercepted.toHandInstead) {
      actualDest = 'HAND';
    }
  }

  const trueOwner = picked.originalOwner ?? oblivionOwner;
  const reverted = revertCardToOriginalFace({ ...picked, originalOwner: trueOwner });

  if (actualDest === 'HAND') {
    const destP = next.players[actingPlayer];
    const withLiving = applyLivingOnNonDrawHandEntry(reverted, destP);
    next = {
      ...next,
      players: {
        ...next.players,
        [actingPlayer]: {
          ...destP,
          hand: [...destP.hand, withLiving],
        },
      },
    };
    return pushEvent(
      next,
      actingPlayer,
      'EFFECT',
      `${destP.name} Returned ${withLiving.name} from Oblivion to Hand.`
    );
  }

  if (trueOwner !== actingPlayer) {
    next = sendCardToDiscard(next, actingPlayer, reverted, { forceRevert: true });
    return pushEvent(
      next,
      actingPlayer,
      'EFFECT',
      `${reverted.name} belongs to ${next.players[trueOwner].name} and returned to their Discard.`
    );
  }

  const targetP = next.players[actingPlayer];
  next = {
    ...next,
    players: {
      ...next.players,
      [actingPlayer]: {
        ...targetP,
        deck: [reverted, ...targetP.deck],
      },
    },
  };
  return pushEvent(
    next,
    actingPlayer,
    'EFFECT',
    `${targetP.name} Returned ${reverted.name} from Oblivion to top of Deck.`
  );
}

export function findOpenSlotForCard(
  state: MatchState,
  playerId: PlayerId,
  card: CardDefinition
): { row: BoardRow; slotIndex: number } | null {
  const player = state.players[playerId];
  const allowedRows: BoardRow[] =
    card.region === 'Front' || card.region === 'Future'
      ? ['front']
      : card.region === 'Back' || card.region === 'Past'
        ? ['back']
        : ['front', 'back'];

  const effectiveLoyalty: LoyaltyAllocation = {
    Kingdom: getEffectiveLoyalty(player, 'Kingdom'),
    Sorcerers: getEffectiveLoyalty(player, 'Sorcerers'),
    Machines: getEffectiveLoyalty(player, 'Machines'),
    Reanimators: getEffectiveLoyalty(player, 'Reanimators'),
    Arena: getEffectiveLoyalty(player, 'Arena'),
    'Gene Hunters': getEffectiveLoyalty(player, 'Gene Hunters'),
    Chronites: getEffectiveLoyalty(player, 'Chronites'),
  };
  const topology = getBoardTopology(effectiveLoyalty);
  const arenaCap = topology.arenaFrontCap ?? (cardHasFaction(card, 'Arena') ? 1 : null);

  for (const row of allowedRows) {
    if (row === 'front' && cardHasFaction(card, 'Arena') && arenaCap !== null) {
      const activeArenaFront = player.frontSlots.filter(
        (s) => s !== null && cardHasFaction(s.card, 'Arena') && !s.customFlags?.ignoreFrontCap
      ).length;
      if (activeArenaFront >= arenaCap) continue;
    }

    const slots = row === 'front' ? player.frontSlots : player.backSlots;
    const rowCap = getRowSlotCapacity(state, player, row);
    const cardIgnoresLimit = doesCardIgnoreSlotLimit(card, row);
    if (cardIgnoresLimit) {
      const ov = findOrExpandOverflowSlot(state, playerId, row, { excludePendingStack: true });
      return { row, slotIndex: ov.slotIndex };
    }

    const nonIgnoredOccupied = slots.filter(
      (s) => s !== null && !doesInstanceIgnoreSlotLimit(s, row)
    ).length;
    if (nonIgnoredOccupied >= rowCap) {
      continue;
    }

    for (let idx = 0; idx < rowCap; idx++) {
      if ((slots[idx] ?? null) !== null) continue;
      if (isSlotLocked(state, playerId, row, idx)) continue;
      const pending = state.replyChain.items.some(
        (it) =>
          it.kind === 'PLAY_CARD' &&
          it.actor === playerId &&
          it.targetRow === row &&
          it.targetSlotIndex === idx
      );
      if (!pending) return { row, slotIndex: idx };
    }
  }

  return null;
}

export function canReanimateCard(
  state: MatchState,
  playerId: PlayerId,
  card: CardDefinition,
  options?: { free?: boolean; fromOpponentDiscard?: boolean }
): { legal: boolean; reason: string | null; slot: { row: BoardRow; slotIndex: number } | null } {
  if (card.isMpCard) {
    return { legal: false, reason: 'Facedown MP cards cannot be Reanimated.', slot: null };
  }
  if (card.faceState === 'VOID') {
    return { legal: false, reason: 'Void Cards cannot be Reanimated.', slot: null };
  }
  if (card.layout === 'Rules') {
    return { legal: false, reason: 'Rules cards cannot be Reanimated.', slot: null };
  }

  const discardHookErr = getCardHooks(card)?.canPlayFromDiscard?.({ state, playerId, card });
  if (discardHookErr) {
    return { legal: false, reason: discardHookErr, slot: null };
  }

  const player = state.players[playerId];
  if (!options?.fromOpponentDiscard && card.faction !== 'Zal' && !card.l0Override) {
    const req = card.loyaltyLevel ?? 0;
    if (req > 0 && !hasFactionAccess(player, card.faction, req, undefined, state)) {
      return {
        legal: false,
        reason: `Requires ${card.faction} Loyalty ${req}.`,
        slot: null,
      };
    }
  }

  const slot = findOpenSlotForCard(state, playerId, card);
  if (!slot) {
    return { legal: false, reason: `No open unlocked slot for ${card.name}.`, slot: null };
  }

  const extraDiscardTax = player.extraDiscardCostUntilStartOf !== null ? 1 : 0;
  if (options?.free && extraDiscardTax > 0 && player.hand.length < extraDiscardTax) {
    return {
      legal: false,
      reason: `Requires ${extraDiscardTax} card(s) in hand to discard to play from outside the field.`,
      slot,
    };
  }

  // Check alternate Bury cost hook (e.g. Embalmed King)
  let altBuryCost: number | null = null;
  if (!options?.free) {
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const bp = state.players[pid];
      for (const inst of [...bp.frontSlots, ...bp.backSlots]) {
        if (!inst || inst.controller !== playerId || inst.effectsDisabled || isBoardCardInactive(inst)) continue;
        for (const h of getEffectiveHooksForInstance(inst)) {
          const alt = h.getAlternateHandCost?.({ state, playerId, card });
          if (alt && alt.kind === 'BURY') {
            altBuryCost = altBuryCost === null ? alt.amount : Math.min(altBuryCost, alt.amount);
          }
        }
      }
    }
  }

  if (!options?.free) {
    const canPayAltBury =
      altBuryCost !== null && player.hand.length >= altBuryCost + extraDiscardTax;
    const effCost = getEffectivePlayCost(state, player, card);
    if (effCost.kingdomLv !== null && effCost.kingdomLv > player.resources.kingdomLv) {
      if (canPayAltBury) return { legal: true, reason: null, slot };
      return { legal: false, reason: `Requires Kingdom LV ${effCost.kingdomLv}.`, slot };
    }
    if (effCost.machineMaterial > player.resources.machineMaterial) {
      if (canPayAltBury) return { legal: true, reason: null, slot };
      return { legal: false, reason: `Requires ${effCost.machineMaterial}M.`, slot };
    }
    if (effCost.machinePower > 0) {
      const storedP = [...player.frontSlots, ...player.backSlots].reduce(
        (sum, s) => sum + (s ? Math.max(0, s.customCounters?.storedPower ?? 0) : 0),
        0
      );
      if (effCost.machinePower > player.resources.machinePower + storedP) {
        if (canPayAltBury) return { legal: true, reason: null, slot };
        return { legal: false, reason: `Requires ${effCost.machinePower}P.`, slot };
      }
    }
    if (effCost.arenaEitherCheerOrBoo > 0) {
      if (
        player.resources.arenaCheers < effCost.arenaEitherCheerOrBoo &&
        player.resources.arenaBoos < effCost.arenaEitherCheerOrBoo
      ) {
        if (canPayAltBury) return { legal: true, reason: null, slot };
        return {
          legal: false,
          reason: `Requires ${effCost.arenaEitherCheerOrBoo}C or ${effCost.arenaEitherCheerOrBoo}B.`,
          slot,
        };
      }
    } else {
      if (effCost.arenaCheers > player.resources.arenaCheers) {
        if (canPayAltBury) return { legal: true, reason: null, slot };
        return { legal: false, reason: `Requires ${effCost.arenaCheers}C.`, slot };
      }
      if (effCost.arenaBoos > player.resources.arenaBoos) {
        if (canPayAltBury) return { legal: true, reason: null, slot };
        return { legal: false, reason: `Requires ${effCost.arenaBoos}B.`, slot };
      }
    }

    if (effCost.geneAbsorb > 0) {
      let totalAbs = 0;
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const bp = state.players[pid];
        bp.frontSlots.forEach((inst, idx) => {
          if (
            inst &&
            inst.controller === playerId &&
            !isBoardCardInactive(inst) &&
            !isSlotLocked(state, pid, 'front', idx)
          ) {
            totalAbs += getAbsorbableUnitCountForInstance(inst);
          }
        });
        bp.backSlots.forEach((inst, idx) => {
          if (
            inst &&
            inst.controller === playerId &&
            !isBoardCardInactive(inst) &&
            !isSlotLocked(state, pid, 'back', idx)
          ) {
            totalAbs += getAbsorbableUnitCountForInstance(inst);
          }
        });
      }
      if (effCost.geneAbsorb > totalAbs) {
        if (canPayAltBury) return { legal: true, reason: null, slot };
        return { legal: false, reason: `Requires ${effCost.geneAbsorb} Absorb units.`, slot };
      }
    }

    const cnNeededFromHand = Math.max(
      0,
      effCost.chroniteCn -
        player.resources.chroniteCn -
        (player.chroniteSetAsideCards?.length ?? 0)
    );
    const handCardsNeeded =
      cnNeededFromHand +
      (effCost.zalTax ?? 0) +
      effCost.extraDiscard +
      effCost.sorcererObliterate +
      effCost.reanimatorBury;
    if (handCardsNeeded > player.hand.length) {
      if (canPayAltBury) return { legal: true, reason: null, slot };
      return {
        legal: false,
        reason: `Requires ${handCardsNeeded} hand card(s) to pay Reanimate cost.`,
        slot,
      };
    }

    if (effCost.sorcererMp > 0) {
      const mpCands = collectMpCostCandidates(player);
      const nonMpHand = player.hand.filter((c) => !c.isMpCard).length;
      const nonMpShortfall = Math.max(0, handCardsNeeded - nonMpHand);
      if (mpCands.length - nonMpShortfall < effCost.sorcererMp) {
        if (canPayAltBury) return { legal: true, reason: null, slot };
        return { legal: false, reason: `Requires ${effCost.sorcererMp} MP.`, slot };
      }
    }
  }

  return { legal: true, reason: null, slot };
}

export interface ReanimateCostPayload {
  discardOwner: PlayerId;
  discardIndex: number;
  cardId: string;
  fromOpponentDiscard?: boolean;
  free?: boolean;
  discardCostIndices?: number[];
  obliterateCostIndices?: number[];
  buryCostIndices?: number[];
  absorbTargetInstanceIds?: string[];
  mpCostSources?: string[];
  step?: 'DISCARD' | 'OBLITERATE' | 'BURY' | 'ABSORB' | 'MP';
  remainingOps?: EffectOp[];
}

/**
 * Completes placing a Reanimated card onto the field after it has been removed from Discard
 * and any Unique conflict prompt has been resolved.
 */
export function completeReanimateUniquePlacement(
  state: MatchState,
  params: {
    actingPlayer: PlayerId;
    trueOwner: PlayerId;
    resolvedCard: CardDefinition;
    free?: boolean;
    attachedMp?: CardDefinition[];
    absorbedOnPlay?: AbsorbedCardEntry[];
    costNote?: string;
    remainingOps?: EffectOp[];
    context?: EffectContext;
    callerHandlesSyncRemainingOps?: boolean;
  },
  cardCatalog: Map<string, CardDefinition> | undefined,
  api: EngineOpsApi
): MatchState {
  const { actingPlayer, trueOwner, resolvedCard } = params;
  const freshActor = state.players[actingPlayer];
  const freshSlot = findOpenSlotForCard(state, actingPlayer, resolvedCard);
  if (!freshSlot) {
    let fizzled = sendCardToDiscard(state, actingPlayer, {
      ...resolvedCard,
      originalOwner: trueOwner,
    });
    for (const mp of params.attachedMp ?? []) {
      fizzled = sendCardToDiscard(fizzled, actingPlayer, mp, { forceMp: true });
    }
    for (const abs of params.absorbedOnPlay ?? []) {
      const orphanCard = abs.faceDownHusk
        ? {
            ...abs.card,
            originalFace: abs.card.originalFace ?? abs.card,
            faceState: 'HUSK' as const,
          }
        : abs.card;
      fizzled = orphanCardsForPlayer(fizzled, abs.originalOwner, [orphanCard], {
        reason: `${resolvedCard.name} Reanimate fizzled`,
      });
    }
    return pushEvent(
      fizzled,
      actingPlayer,
      'ERROR',
      `No open slot remained on ${freshActor.name}'s field to Reanimate ${resolvedCard.name}.`
    );
  }

  const nextSlots =
    freshSlot.row === 'front' ? [...freshActor.frontSlots] : [...freshActor.backSlots];
  while (nextSlots.length <= freshSlot.slotIndex) nextSlots.push(null);

  const arenaL2Unexhausted =
    cardHasFaction(resolvedCard, 'Arena') &&
    hasFactionAccess(freshActor, 'Arena', 2, undefined, state);
  const droneL3Unexhausted =
    resolvedCard.faceState === 'DRONE' &&
    hasFactionAccess(freshActor, 'Machines', 3, undefined, state);

  const instance = makeBoardInstance(
    `inst-${state.nextInstanceSeq}`,
    resolvedCard,
    actingPlayer,
    freshSlot.row,
    freshSlot.slotIndex,
    isMinionCard(resolvedCard) ? !(arenaL2Unexhausted || droneL3Unexhausted) : false,
    {
      owner: trueOwner,
      controller: actingPlayer,
      attachedMp: params.attachedMp ? [...params.attachedMp] : [],
      absorbedCards: params.absorbedOnPlay ? [...params.absorbedOnPlay] : [],
    }
  );
  nextSlots[freshSlot.slotIndex] = instance;

  let next: MatchState = {
    ...state,
    nextInstanceSeq: state.nextInstanceSeq + 1,
    cardsPlayedThisTurn: (state.cardsPlayedThisTurn ?? 0) + 1,
    players: {
      ...state.players,
      [actingPlayer]: {
        ...freshActor,
        frontSlots: freshSlot.row === 'front' ? nextSlots : freshActor.frontSlots,
        backSlots: freshSlot.row === 'back' ? nextSlots : freshActor.backSlots,
      },
    },
  };

  next = normalizePlayerBoardSlots(next, actingPlayer);
  const liveReanimated = findBoardInstance(next, instance.instanceId)?.instance ?? instance;
  if (!isBoardCardInactive(liveReanimated) && getStoreCapacityForInstance(liveReanimated) > 0) {
    next = openMachineStoreWindow(next, liveReanimated.controller);
  }
  next = pushEvent(
    next,
    actingPlayer,
    'RESOLVE',
    `${freshActor.name} Reanimated ${resolvedCard.name}${params.free ? ' for free' : ''}${params.costNote ?? ''} into ${freshSlot.row === 'front' ? 'Front' : 'Back'} Slot ${liveReanimated.slotIndex + 1}.`
  );

  // Fire onOwnerPlayedCard and onOpponentPlayedCard hooks
  const oppId = otherPlayer(actingPlayer);
  const watcherIds = [
    ...next.players.P1.frontSlots,
    ...next.players.P1.backSlots,
    ...next.players.P2.frontSlots,
    ...next.players.P2.backSlots,
  ]
    .filter((b): b is BoardCardInstance => b !== null && b.instanceId !== instance.instanceId && !isBoardCardInactive(b))
    .map((b) => b.instanceId);

  for (const wid of watcherIds) {
    const latestW = findBoardInstance(next, wid);
    if (!latestW) continue;
    for (const h of getEffectiveHooksForInstance(latestW.instance)) {
      if (latestW.instance.controller === actingPlayer && h.onOwnerPlayedCard) {
        next = h.onOwnerPlayedCard({
          state: next,
          self: latestW.instance,
          owner: actingPlayer,
          playedInst: instance,
          api,
        });
      }
      if (latestW.instance.controller === oppId && h.onOpponentPlayedCard) {
        next = h.onOpponentPlayedCard({
          state: next,
          self: latestW.instance,
          owner: oppId,
          playedInst: instance,
          api,
        });
      }
    }
  }

  next = checkAttachedMpEmptyHook(next, instance.instanceId);

  const script = getCardScript(resolvedCard);
  if (script?.onPlay && script.onPlay.length > 0) {
    if (next.pendingPrompt) {
      const playItem: StackItem = {
        kind: 'ACTIVATE_CARD_EFFECT',
        id: `reanimate-play-${next.nextEventSeq}`,
        actor: actingPlayer,
        sourceCard: resolvedCard,
        sourceInstanceId: instance.instanceId,
        abilityId: 'reanimate-onplay',
        label: `${resolvedCard.name} (Play)`,
        spd: getEffectiveSpdInState(next, resolvedCard, actingPlayer, instance),
        ops: script.onPlay,
      };
      next = { ...next, resolutionQueue: [playItem, ...next.resolutionQueue] };
    } else {
      next = runEffectOps(
        next,
        script.onPlay,
        { actor: actingPlayer, sourceCard: resolvedCard, sourceInstanceId: instance.instanceId },
        cardCatalog
      );
    }
  }

  if (params.remainingOps && params.remainingOps.length > 0 && params.context) {
    if (next.pendingPrompt) {
      const contItem: StackItem = {
        kind: 'ACTIVATE_CARD_EFFECT',
        id: `reanimate-cont-${next.nextEventSeq}`,
        actor: params.context.actor,
        sourceCard: params.context.sourceCard,
        sourceInstanceId: params.context.sourceInstanceId,
        abilityId: 'reanimate-cont',
        label: `${params.context.sourceCard.name} (continued)`,
        spd: 0,
        ops: params.remainingOps,
      };
      next = { ...next, resolutionQueue: [...next.resolutionQueue, contItem] };
    } else if (!params.callerHandlesSyncRemainingOps) {
      next = runEffectOps(next, params.remainingOps, params.context, cardCatalog);
    }
  }

  return next;
}

function finalizeReanimatePlacement(
  state: MatchState,
  actingPlayer: PlayerId,
  discardOwner: PlayerId,
  discardIndex: number,
  options: {
    free?: boolean;
    attachedMp?: CardDefinition[];
    absorbedOnPlay?: AbsorbedCardEntry[];
    costNote?: string;
    remainingOps?: EffectOp[];
    context?: EffectContext;
    callerHandlesSyncRemainingOps?: boolean;
  },
  cardCatalog: Map<string, CardDefinition> | undefined,
  api: EngineOpsApi
): MatchState {
  const dp = state.players[discardOwner];
  if (discardIndex < 0 || discardIndex >= dp.discard.length) {
    return pushEvent(state, actingPlayer, 'ERROR', 'Reanimate target is no longer in Discard.');
  }
  const rawCard = dp.discard[discardIndex];
  const slot = findOpenSlotForCard(state, actingPlayer, rawCard);
  if (!slot) {
    return pushEvent(
      state,
      actingPlayer,
      'ERROR',
      `No open slot on ${state.players[actingPlayer].name}'s field to Reanimate ${rawCard.name}.`
    );
  }

  const trueOwner = rawCard.originalOwner ?? discardOwner;
  const resolvedCard = revertCardToOriginalFace({ ...rawCard, originalOwner: trueOwner });

  // Remove the card from Discard as it enters resolution
  const stateWithoutDiscard: MatchState = {
    ...state,
    players: {
      ...state.players,
      [discardOwner]: {
        ...dp,
        discard: dp.discard.filter((_, i) => i !== discardIndex),
      },
    },
  };

  // Keyword #66 (Unique): show the standard Unique conflict prompt instead of silently destroying existing copies
  const uniqueConflicts = isCardUnique(resolvedCard)
    ? findAllControlledUniqueConflicts(stateWithoutDiscard, actingPlayer, resolvedCard)
    : [];
  if (uniqueConflicts.length > 0) {
    const lockedConflict = uniqueConflicts.find((c) =>
      isSlotLocked(stateWithoutDiscard, c.playerId, c.row, c.slotIndex)
    );
    if (lockedConflict) {
      let destroyedIncoming = destroyUnplacedBoardCandidate(
        stateWithoutDiscard,
        trueOwner,
        actingPlayer,
        resolvedCard,
        slot.row,
        `Unique rule conflict (${resolvedCard.name})`,
        {
          attachedMp: options.attachedMp,
          absorbedCards: options.absorbedOnPlay,
        }
      );
      destroyedIncoming = pushEvent(
        destroyedIncoming,
        actingPlayer,
        'RESOLVE',
        `Unique rule: existing ${lockedConflict.instance.card.name} is in a locked slot — newly Reanimated ${resolvedCard.name} was destroyed before (Play) effects.`
      );
      if (
        options.remainingOps &&
        options.remainingOps.length > 0 &&
        options.context &&
        !options.callerHandlesSyncRemainingOps
      ) {
        return runEffectOps(destroyedIncoming, options.remainingOps, options.context, cardCatalog);
      }
      return destroyedIncoming;
    }

    const freshActor = stateWithoutDiscard.players[actingPlayer];
    const arenaL2Unexhausted =
      cardHasFaction(resolvedCard, 'Arena') &&
      hasFactionAccess(freshActor, 'Arena', 2, undefined, stateWithoutDiscard);
    const droneL3Unexhausted =
      resolvedCard.faceState === 'DRONE' &&
      hasFactionAccess(freshActor, 'Machines', 3, undefined, stateWithoutDiscard);
    const entersExhausted = isMinionCard(resolvedCard)
      ? !(arenaL2Unexhausted || droneL3Unexhausted)
      : false;

    const copy = describeUniqueConflict(resolvedCard, uniqueConflicts, 'Reanimate');
    const baseDirectOp = {
      op: 'UNIQUE_RESOLVE_DIRECT' as const,
      existingInstanceId: uniqueConflicts[0].instance.instanceId,
      existingInstanceIds: uniqueConflicts.map((c) => c.instance.instanceId),
      placementKind: 'REANIMATE' as const,
      owner: actingPlayer,
      trueOwner,
      actor: actingPlayer,
      card: resolvedCard,
      destRow: slot.row,
      exhausted: entersExhausted,
      free: options.free,
      attachedMp: options.attachedMp,
      absorbedOnPlay: options.absorbedOnPlay,
      costNote: options.costNote,
    };
    return {
      ...stateWithoutDiscard,
      pendingPrompt: {
        kind: 'CHOOSE_OPTION',
        player: actingPlayer,
        title: copy.title,
        description: copy.description,
        options: [
          {
            label: copy.destroyExistingLabel,
            ops: [{ ...baseDirectOp, mode: 'DESTROY_EXISTING' }],
          },
          {
            label: copy.destroyNewLabel,
            ops: [{ ...baseDirectOp, mode: 'DESTROY_NEW' }],
          },
        ],
        remainingOps: options.remainingOps ?? [],
        context: options.context ?? {
          actor: actingPlayer,
          sourceCard: resolvedCard,
          sourceInstanceId: null,
        },
      },
    };
  }

  return completeReanimateUniquePlacement(
    stateWithoutDiscard,
    {
      actingPlayer,
      trueOwner,
      resolvedCard,
      free: options.free,
      attachedMp: options.attachedMp,
      absorbedOnPlay: options.absorbedOnPlay,
      costNote: options.costNote,
      remainingOps: options.remainingOps,
      context: options.context,
      callerHandlesSyncRemainingOps: options.callerHandlesSyncRemainingOps,
    },
    cardCatalog,
    api
  );
}

export function reanimateCardFromDiscard(
  state: MatchState,
  actingPlayer: PlayerId,
  discardOwner: PlayerId,
  discardIndex: number,
  options: {
    free?: boolean;
    fromOpponentDiscard?: boolean;
    payload?: Partial<ReanimateCostPayload>;
    remainingOps?: EffectOp[];
    context?: EffectContext;
    callerHandlesSyncRemainingOps?: boolean;
  },
  _cardCatalog: Map<string, CardDefinition> | undefined,
  _api: EngineOpsApi
): MatchState {
  const dp = state.players[discardOwner];
  if (discardIndex < 0 || discardIndex >= dp.discard.length) return state;
  const rawCard = dp.discard[discardIndex];

  const check = canReanimateCard(state, actingPlayer, rawCard, {
    free: options.free,
    fromOpponentDiscard: options.fromOpponentDiscard,
  });
  if (!check.legal || !check.slot) {
    return pushEvent(state, actingPlayer, 'ERROR', check.reason ?? `Cannot Reanimate ${rawCard.name}.`);
  }

  const actorState = state.players[actingPlayer];
  const trueOwner = rawCard.originalOwner ?? discardOwner;
  const resolvedCard = revertCardToOriginalFace({ ...rawCard, originalOwner: trueOwner });
  const effectContext: EffectContext = options.context ?? {
    actor: actingPlayer,
    sourceCard: resolvedCard,
    sourceInstanceId: null,
  };

  let shouldUseAltBury = false;
  if (!options.free) {
    const normalCheck = validateCardPlay(
      resolvedCard,
      actorState,
      check.slot.row,
      check.slot.slotIndex,
      {
        state,
        forHerald: true,
        ignoreLoyaltyCheck: Boolean(options.fromOpponentDiscard),
      }
    );
    if (!normalCheck.legal) {
      shouldUseAltBury = true;
    }
  }

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [discardOwner]: {
        ...dp,
        discard: dp.discard.filter((_, idx) => idx !== discardIndex),
      },
    },
  };

  if (
    !options.callerHandlesSyncRemainingOps &&
    options.remainingOps &&
    options.remainingOps.length > 0
  ) {
    const contItem: StackItem = {
      kind: 'ACTIVATE_CARD_EFFECT',
      id: `reanimate-cont-${next.nextEventSeq}`,
      actor: effectContext.actor,
      sourceCard: effectContext.sourceCard,
      sourceInstanceId: effectContext.sourceInstanceId,
      abilityId: `reanimate-cont-${next.nextEventSeq}`,
      label: `${effectContext.sourceCard.name} (continued)`,
      spd: 0,
      ops: options.remainingOps,
      isOuterContinuation: true,
    };
    next = {
      ...next,
      nextEventSeq: next.nextEventSeq + 1,
      resolutionQueue: [contItem, ...next.resolutionQueue],
    };
  }

  const spd = getEffectiveSpdInState(next, resolvedCard, actingPlayer);
  const stackItem: PlayCardStackItem = {
    kind: 'PLAY_CARD',
    id: `stack-reanimate-${next.nextEventSeq}`,
    actor: actingPlayer,
    card: resolvedCard,
    targetRow: check.slot.row,
    targetSlotIndex: check.slot.slotIndex,
    spd,
    isReply: false,
    fromHand: false,
    costsAlreadyPaid: false,
    origin: {
      zone: 'DISCARD',
      discardOwner,
      rawCard,
    },
    costOptions: {
      free: Boolean(options.free),
      fromOutsideField: true,
      costPayer: actingPlayer,
      useAlternateCost: shouldUseAltBury ? true : undefined,
    },
    placementExtras: {
      trueOwner,
      controller: actingPlayer,
      autoFindOpenSlotInRow: true,
      wasReanimated: true,
    },
  };

  next = pushStackItem(next, actingPlayer, stackItem, spd);
  return pushEvent(
    next,
    actingPlayer,
    'PLAY',
    `${actorState.name} revealed ${resolvedCard.name} from ${
      discardOwner === actingPlayer ? 'Discard' : `${state.players[discardOwner].name}'s Discard`
    } to Reanimate${options.free ? ' for free' : ''} (SPD ${spd}, Speed Floor ${
      next.replyChain.speedFloor
    }). ${next.players[next.priorityPlayer ?? otherPlayer(actingPlayer)].name} has Reply priority.`
  );
}

export function completeReanimateCostContinuation(
  state: MatchState,
  continuation: Extract<CostChoiceContinuation, { kind: 'FACTION_CUSTOM' }>,
  selectedIds: string[],
  candidates: PromptCandidate[],
  cardCatalog: Map<string, CardDefinition> | undefined,
  api: EngineOpsApi
): MatchState {
  const payload = (continuation.payload ?? {}) as unknown as ReanimateCostPayload;
  const candMap = new Map(candidates.map((c) => [c.id, c]));
  const selectedCands = selectedIds.map((id) => candMap.get(id)).filter((c): c is PromptCandidate => Boolean(c));
  const actor = continuation.context.actor;

  const updatedPayload: ReanimateCostPayload = { ...payload };
  if (payload.step === 'DISCARD') {
    updatedPayload.discardCostIndices = selectedCands
      .map((c) => (c.ref.kind === 'HAND_INDEX' ? c.ref.index : -1))
      .filter((i) => i >= 0);
  } else if (payload.step === 'OBLITERATE') {
    updatedPayload.obliterateCostIndices = selectedCands
      .map((c) => (c.ref.kind === 'HAND_INDEX' ? c.ref.index : -1))
      .filter((i) => i >= 0);
  } else if (payload.step === 'BURY') {
    updatedPayload.buryCostIndices = selectedCands
      .map((c) => (c.ref.kind === 'HAND_INDEX' ? c.ref.index : -1))
      .filter((i) => i >= 0);
  } else if (payload.step === 'ABSORB') {
    updatedPayload.absorbTargetInstanceIds = selectedCands
      .map((c) => (c.ref.kind === 'BOARD_CARD' ? c.ref.instanceId : ''))
      .filter((id) => id.length > 0);
  } else if (payload.step === 'MP') {
    updatedPayload.mpCostSources = selectedIds;
  }

  return reanimateCardFromDiscard(
    state,
    actor,
    payload.discardOwner,
    payload.discardIndex,
    {
      free: payload.free,
      fromOpponentDiscard: payload.fromOpponentDiscard,
      payload: updatedPayload,
      remainingOps: payload.remainingOps,
      context: continuation.context,
    },
    cardCatalog,
    api
  );
}

export function collectReanimateCandidates(
  state: MatchState,
  actingPlayer: PlayerId,
  discardOwner: PlayerId,
  predicate: (card: CardDefinition) => boolean,
  options?: { free?: boolean; fromOpponentDiscard?: boolean }
): PromptCandidate[] {
  const dp = state.players[discardOwner];
  const candidates: PromptCandidate[] = [];
  dp.discard.forEach((card, index) => {
    if (!predicate(card)) return;
    if (
      !canReanimateCard(state, actingPlayer, card, {
        free: options?.free,
        fromOpponentDiscard: options?.fromOpponentDiscard,
      }).legal
    ) {
      return;
    }
    const stats =
      card.atk !== null || card.hp !== null ? ` · ${card.atk ?? '—'}/${card.hp ?? '—'}` : '';
    candidates.push({
      id: `disc:${discardOwner}:${index}`,
      label: card.name,
      sublabel: `${card.type} · Cost ${card.cost || '0'}${stats}`,
      ref: { kind: 'DISCARD_INDEX', owner: discardOwner, index },
    });
  });
  return candidates;
}
