import { gainArenaResource } from './arena';
import {
  applyLivingOnNonDrawHandEntry,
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
  otherPlayer,
  pushEvent,
  revertCardToOriginalFace,
  sendCardToDiscard,
} from './board';
import { getCardHooks, getCardScript, getEffectiveHooksForInstance } from './cards';
import { resolveChronitesFactionRule } from './chronites';
import { resolveAttackStackItem, resolveFinalizeBattleItem } from './combat';
import { resolvePlayCardStackCosts } from './costs';
import { destroyUnplacedBoardCandidate, getEngineOpsApi } from './damage';
import { runEffectOps } from './effectRunner';
import { hasFactionAccess } from './factionAccess';
import {
  cardHasFaction,
  doesCardIgnoreSlotLimit,
  doesInstanceIgnoreSlotLimit,
  getEffectivePlayCost,
  getReanimatorHandPlayLimit,
  getRowSlotCapacity,
  instHasFaction,
  isCardUnique,
  isMinionCard,
  parseKingdomLevelCost,
} from './factions';
import {
  rescueOrphanedHusksL3,
  resolveGeneHuntersFactionRule,
} from './geneHunters';
import {
  getStoreCapacityForInstance,
  grantMachinePower,
  openMachineStoreWindow,
  resolveMachinesFactionRule,
} from './machines';
import {
  enterStartPhase,
  resolveOrphansForPlayer,
  resolveZeroDurForPlayer,
  runBoardPhaseAutoEffects,
  runPhaseAutoEntries,
} from './phases';
import {
  drainTriggeredEffectQueue,
  enqueueOrDrainTriggeredEffects,
} from './triggerQueue';
import { getDeclaredFactionCount } from './zal';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  MatchState,
  PlayCardStackItem,
  PlayerId,
  PreselectedPlayCosts,
  QueuedTriggeredEffect,
  StackItem,
} from './types';

export function canReplyWithSpeed(
  state: MatchState,
  spd: number
): { legal: boolean; reason: string | null } {
  if (!state.replyChain.active) {
    return { legal: true, reason: null };
  }
  if (spd < state.replyChain.speedFloor) {
    return {
      legal: false,
      reason: `Blocked by Speed Floor: SPD ${spd} is below current Speed Floor ${state.replyChain.speedFloor}.`,
    };
  }
  return { legal: true, reason: null };
}

export function pushStackItem(
  state: MatchState,
  actor: PlayerId,
  item: StackItem,
  newSpeedFloor: number
): MatchState {
  const wasActive = state.replyChain.active;
  const nextPriority = wasActive ? otherPlayer(actor) : actor;
  const effectiveFloor = wasActive
    ? Math.max(state.replyChain.speedFloor, newSpeedFloor)
    : newSpeedFloor;

  return {
    ...state,
    lastError: null,
    // Any subsequent Reply added onto an existing chain invalidates pre-activation cancel rollback
    ...(wasActive ? { promptCancelSnapshot: null, preActivationCancelMeta: null } : {}),
    priorityPlayer: nextPriority,
    replyChain: {
      active: true,
      speedFloor: effectiveFloor,
      items: [...state.replyChain.items, item],
      passedBy: [],
    },
  };
}

/**
 * Returns a post-Reply unaffordable or slot-blocked card play cleanly back to its pre-play
 * source zone with 0 cost paid and `lastError: null` (per A2).
 */
export function returnFizzledPlayCardToOrigin(
  state: MatchState,
  item: PlayCardStackItem,
  reason: string
): MatchState {
  let next: MatchState = {
    ...state,
    lastError: null,
  };
  const origin = item.origin;
  let zoneLabel = 'its previous zone';

  if (origin?.zone === 'HAND' || (!origin && item.fromHand)) {
    const handOwner = origin?.zone === 'HAND' ? origin.handOwner : item.actor;
    const rawHandCard = origin?.zone === 'HAND' ? origin.originalHandCard : item.card;
    const ownerP = next.players[handOwner];
    const restored = applyLivingOnNonDrawHandEntry(
      revertCardToOriginalFace({
        ...rawHandCard,
        originalOwner: rawHandCard.originalOwner ?? handOwner,
      }),
      ownerP
    );
    next = {
      ...next,
      players: {
        ...next.players,
        [handOwner]: {
          ...ownerP,
          hand: [...ownerP.hand, restored],
        },
      },
    };
    zoneLabel = `${ownerP.name}'s Hand`;
  } else if (origin?.zone === 'DISCARD') {
    const discOwner = origin.discardOwner;
    const ownerP = next.players[discOwner];
    const nextDiscard =
      origin.position === 'BOTTOM'
        ? [...ownerP.discard, origin.rawCard]
        : [origin.rawCard, ...ownerP.discard];
    next = {
      ...next,
      players: {
        ...next.players,
        [discOwner]: {
          ...ownerP,
          discard: nextDiscard,
        },
      },
    };
    zoneLabel = `${ownerP.name}'s Discard`;
  } else if (origin?.zone === 'DECK') {
    const deckOwner = origin.deckOwner;
    const ownerP = next.players[deckOwner];
    const nextDeck =
      origin.position === 'BOTTOM'
        ? [...ownerP.deck, origin.rawCard]
        : [origin.rawCard, ...ownerP.deck];
    next = {
      ...next,
      players: {
        ...next.players,
        [deckOwner]: {
          ...ownerP,
          deck: nextDeck,
        },
      },
    };
    zoneLabel = `${ownerP.name}'s Deck`;
  } else if (origin?.zone === 'OBLIVION') {
    const oblOwner = origin.oblivionOwner;
    const ownerP = next.players[oblOwner];
    next = {
      ...next,
      players: {
        ...next.players,
        [oblOwner]: {
          ...ownerP,
          oblivion: [origin.rawCard, ...ownerP.oblivion],
        },
      },
    };
    zoneLabel = `${ownerP.name}'s Oblivion`;
  } else if (origin?.zone === 'HEADLINE_CROWD') {
    const boardOwner = origin.boardOwner;
    const overflow = findOrExpandOverflowSlot(next, boardOwner, 'back');
    const restoredInst: BoardCardInstance = {
      ...origin.previousInstance,
      row: 'back',
      slotIndex: overflow.slotIndex,
    };
    overflow.nextSlots[overflow.slotIndex] = restoredInst;
    const ownerP = next.players[boardOwner];
    next = {
      ...next,
      players: {
        ...next.players,
        [boardOwner]: {
          ...ownerP,
          backSlots: overflow.nextSlots,
        },
      },
    };
    next = normalizePlayerBoardSlots(next, boardOwner);
    zoneLabel = `${ownerP.name}'s Back row (Crowd Member)`;
  } else if (origin?.zone === 'CHRONITE_FLIP') {
    const controller = item.placementExtras?.controller ?? item.actor;
    const trueOwner =
      item.placementExtras?.trueOwner ?? origin.previousCard.originalOwner ?? controller;
    next = destroyUnplacedBoardCandidate(
      next,
      trueOwner,
      controller,
      origin.previousCard,
      origin.previousRow,
      `${origin.previousCard.name} flipped into ${item.card.name}, but ${reason}`,
      { skipBeforeLeaveField: true }
    );
    return next;
  } else if (origin?.zone === 'FIELD_BANISH') {
    const trueOwner =
      item.placementExtras?.trueOwner ?? item.card.originalOwner ?? origin.boardOwner;
    next = sendCardToDiscard(next, origin.boardOwner, {
      ...item.card,
      originalOwner: trueOwner,
    });
    zoneLabel = `${next.players[trueOwner].name}'s Discard`;
  }

  return pushEvent(
    next,
    item.actor,
    'INFO',
    `${item.card.name} could not enter play after Replies (${reason}) — returned to ${zoneLabel} with 0 cost paid.`
  );
}

type SlotResolutionOutcome =
  | { kind: 'OPEN'; targetSlots: Array<BoardCardInstance | null>; resolvedSlotIndex: number }
  | { kind: 'CHRONITE_L2_FULL_ROW'; row: BoardRow; reason: string }
  | { kind: 'BLOCKED'; reason: string };

function resolvePlayCardDestinationSlot(
  state: MatchState,
  item: PlayCardStackItem,
  options?: { allowFullIfAbsorbFreesSlot?: boolean }
): SlotResolutionOutcome {
  const controller = item.placementExtras?.controller ?? item.actor;
  const actorState = state.players[controller];
  const asPurity = Boolean(item.playModeFlags?.asPurityToken || item.costOptions?.asPurityToken);
  const customFlags = item.placementExtras?.customFlags;
  const effectsDisabled = Boolean(
    asPurity || item.effectsDisabledUntilStartOf || item.placementExtras?.effectsDisabled
  );
  const rowCap = getRowSlotCapacity(state, actorState, item.targetRow);
  const cardIgnoresLimit = Boolean(
    !asPurity && doesCardIgnoreSlotLimit(item.card, item.targetRow, customFlags)
  );

  // Check Reanimators per-turn hand play cap at resolution time
  if (
    item.fromHand &&
    !item.costsAlreadyPaid &&
    !asPurity &&
    cardHasFaction(item.card, 'Reanimators')
  ) {
    const cap = getReanimatorHandPlayLimit(actorState);
    if (actorState.reanimatorHandPlaysThisTurn >= cap) {
      return {
        kind: 'BLOCKED',
        reason: `Reanimators hand-play cap (${actorState.reanimatorHandPlaysThisTurn}/${cap}) reached`,
      };
    }
  }

  const isHeadlinePlay = Boolean(
    item.placementExtras?.wasHeadlinedCrowd || item.costOptions?.forHeadline
  );

  // Check Arena Front cap at resolution time unless temporarily bypassed during Headline / swap
  if (
    item.targetRow === 'front' &&
    !cardIgnoresLimit &&
    !effectsDisabled &&
    !isHeadlinePlay &&
    !item.placementExtras?.allowTempArenaOverCap &&
    cardHasFaction(item.card, 'Arena')
  ) {
    const arenaCap = hasFactionAccess(actorState, 'Arena', 3, undefined, state) ? 3 : 1;
    const activeArenaFront = actorState.frontSlots.filter(
      (s) =>
        s !== null &&
        !isBoardCardInactive(s) &&
        instHasFaction(s, 'Arena') &&
        !doesInstanceIgnoreSlotLimit(s, 'front')
    ).length;
    if (activeArenaFront >= arenaCap) {
      const canAbsorbFreeArenaFront =
        Boolean(options?.allowFullIfAbsorbFreesSlot) &&
        !item.costsAlreadyPaid &&
        getEffectivePlayCost(state, actorState, item.card, {
          useAlternateCost: item.costOptions?.useAlternateCost,
          asPurityToken: asPurity,
          cnDiscount: item.costOptions?.cnDiscount,
          fromOutsideField: item.costOptions?.fromOutsideField ?? true,
        }).geneAbsorb > 0 &&
        actorState.frontSlots.some(
          (s, idx) =>
            s !== null &&
            s.controller === controller &&
            !isBoardCardInactive(s) &&
            instHasFaction(s, 'Arena') &&
            !isSlotLocked(state, controller, 'front', idx)
        );
      if (!canAbsorbFreeArenaFront) {
        if (
          item.placementExtras?.allowChroniteL2FullRowPlayDestroy &&
          hasFactionAccess(actorState, 'Chronites', 2, undefined, state)
        ) {
          return {
            kind: 'CHRONITE_L2_FULL_ROW',
            row: item.targetRow,
            reason: `Arena Front limit (${arenaCap}) reached`,
          };
        }
        return { kind: 'BLOCKED', reason: `Arena Front limit (${arenaCap}) reached` };
      }
    }
  }

  let targetSlots =
    item.targetRow === 'front' ? [...actorState.frontSlots] : [...actorState.backSlots];
  let resolvedSlotIndex = item.targetSlotIndex;

  if (cardIgnoresLimit) {
    if (
      resolvedSlotIndex >= rowCap &&
      !isSlotLocked(state, controller, item.targetRow, resolvedSlotIndex) &&
      (targetSlots[resolvedSlotIndex] ?? null) === null
    ) {
      while (targetSlots.length <= resolvedSlotIndex) {
        targetSlots.push(null);
      }
      return { kind: 'OPEN', targetSlots, resolvedSlotIndex };
    }
    const overflow = findOrExpandOverflowSlot(state, controller, item.targetRow);
    return {
      kind: 'OPEN',
      targetSlots: overflow.nextSlots,
      resolvedSlotIndex: overflow.slotIndex,
    };
  }

  while (targetSlots.length < rowCap) {
    targetSlots.push(null);
  }
  const nonIgnoredOccupied = targetSlots.filter(
    (s) => s !== null && !doesInstanceIgnoreSlotLimit(s, item.targetRow)
  ).length;

  const requestedValid =
    resolvedSlotIndex >= 0 &&
    resolvedSlotIndex < rowCap &&
    !isSlotLocked(state, controller, item.targetRow, resolvedSlotIndex) &&
    targetSlots[resolvedSlotIndex] === null &&
    nonIgnoredOccupied < rowCap;

  if (requestedValid) {
    return { kind: 'OPEN', targetSlots, resolvedSlotIndex };
  }

  if (item.placementExtras?.autoFindOpenSlotInRow && nonIgnoredOccupied < rowCap) {
    for (let i = 0; i < rowCap; i++) {
      if (targetSlots[i] === null && !isSlotLocked(state, controller, item.targetRow, i)) {
        return { kind: 'OPEN', targetSlots, resolvedSlotIndex: i };
      }
    }
  }

  // Arena Headline ignores Front slot limits until End-phase cleanup (ARR01 / ARR02)
  if (isHeadlinePlay) {
    const overflow = findOrExpandOverflowSlot(state, controller, item.targetRow);
    return {
      kind: 'OPEN',
      targetSlots: overflow.nextSlots,
      resolvedSlotIndex: overflow.slotIndex,
    };
  }

  // If Absorb cost can free a slot in targetRow during cost payment, let cost payment run first
  if (
    options?.allowFullIfAbsorbFreesSlot &&
    !item.costsAlreadyPaid &&
    (item.placementExtras?.autoFindOpenSlotInRow ||
      (resolvedSlotIndex >= 0 &&
        resolvedSlotIndex < rowCap &&
        !isSlotLocked(state, controller, item.targetRow, resolvedSlotIndex) &&
        targetSlots[resolvedSlotIndex]?.controller === controller))
  ) {
    const eff = getEffectivePlayCost(state, actorState, item.card, {
      useAlternateCost: item.costOptions?.useAlternateCost,
      asPurityToken: asPurity,
      cnDiscount: item.costOptions?.cnDiscount,
      fromOutsideField: item.costOptions?.fromOutsideField ?? true,
    });
    if (eff.geneAbsorb > 0) {
      const hasUnlockableControlledInRow = targetSlots
        .slice(0, rowCap)
        .some(
          (s, idx) =>
            s !== null &&
            s.controller === controller &&
            !isBoardCardInactive(s) &&
            !isSlotLocked(state, controller, item.targetRow, idx)
        );
      if (hasUnlockableControlledInRow) {
        return { kind: 'OPEN', targetSlots, resolvedSlotIndex: Math.max(0, resolvedSlotIndex) };
      }
    }
  }

  const blockReason =
    resolvedSlotIndex < 0 || resolvedSlotIndex >= rowCap
      ? `${item.targetRow} slot ${resolvedSlotIndex + 1} is out of bounds (cap ${rowCap})`
      : isSlotLocked(state, controller, item.targetRow, resolvedSlotIndex)
        ? `${item.targetRow} slot ${resolvedSlotIndex + 1} is locked`
        : nonIgnoredOccupied >= rowCap
          ? `${item.targetRow} row slot cap (${rowCap}) reached`
          : `${item.targetRow} slot ${resolvedSlotIndex + 1} is no longer open`;

  if (
    item.placementExtras?.allowChroniteL2FullRowPlayDestroy &&
    hasFactionAccess(actorState, 'Chronites', 2, undefined, state)
  ) {
    return { kind: 'CHRONITE_L2_FULL_ROW', row: item.targetRow, reason: blockReason };
  }

  return { kind: 'BLOCKED', reason: blockReason };
}

/**
 * Places a cost-paid `PlayCardStackItem` onto the board (making continuous `(Auto)` live immediately)
 * and queues all post-entry watchers + `(Play)` into `triggeredEffectQueue` (non-nesting per A3).
 */
export function completeResolvedPlayCardPlacement(
  state: MatchState,
  item: PlayCardStackItem,
  costNote: string,
  cardCatalog?: Map<string, CardDefinition>,
  options?: { skipUniqueCheck?: boolean }
): MatchState {
  const controller = item.placementExtras?.controller ?? item.actor;
  const trueOwner =
    item.placementExtras?.trueOwner ?? item.card.originalOwner ?? controller;
  const actorState = state.players[controller];
  const asPurity = Boolean(item.playModeFlags?.asPurityToken || item.costOptions?.asPurityToken);

  const slotOutcome = resolvePlayCardDestinationSlot(state, item);

  if (slotOutcome.kind === 'CHRONITE_L2_FULL_ROW') {
    let next = state;
    if ((item.absorbedOnPlay?.length ?? 0) > 0) {
      for (const abs of item.absorbedOnPlay!) {
        const orphanCard = abs.faceDownHusk
          ? {
              ...abs.card,
              originalOwner: abs.originalOwner,
              originalFace: abs.card.originalFace ?? abs.card,
              faceState: 'HUSK' as const,
            }
          : { ...abs.card, originalOwner: abs.originalOwner };
        next = rescueOrphanedHusksL3(next, controller, [orphanCard], {
          reason: `${item.card.name} full-row resolution`,
          api: getEngineOpsApi(),
        });
      }
    }
    for (const mp of item.attachedMpOnPlay ?? []) {
      next = sendCardToDiscard(next, controller, mp, { forceMp: true });
    }
    next = pushEvent(
      next,
      controller,
      'EFFECT',
      `Chronites L2: No open ${item.targetRow === 'front' ? 'Future' : 'Past'} slot for ${item.card.name} → triggering (Play) then destroying.`
    );

    const queued: QueuedTriggeredEffect[] = [];
    if (item.placementExtras?.heraldActor) {
      for (const w of collectSortedActiveBoardInstances(next)) {
        if (w.controller === item.placementExtras.heraldActor || w.controller === controller) {
          if (getEffectiveHooksForInstance(w).some((h) => Boolean(h.onCardHeralded))) {
            queued.push({
              kind: 'WATCHER_HOOK',
              hook: 'onCardHeralded',
              watcherInstanceId: w.instanceId,
              owner: w.controller,
              payload: {
                heraldActor: item.placementExtras.heraldActor,
                heraldedCard: item.card,
                toZone: 'FIELD',
              },
            });
          }
        }
      }
    }

    const script = getCardScript(item.card);
    const skipPlay = Boolean(
      item.playModeFlags?.skipPlayEffects ||
        item.placementExtras?.skipPlayEffects ||
        item.placementExtras?.effectsDisabled ||
        item.effectsDisabledUntilStartOf
    );
    const taggedPlayOps =
      !skipPlay && script?.onPlay
        ? item.placementExtras?.flippedFromStats
          ? script.onPlay.map((op) =>
              op.op === 'FACTION_CUSTOM'
                ? {
                    ...op,
                    payload: {
                      ...op.payload,
                      flippedFromStats: item.placementExtras!.flippedFromStats,
                    },
                  }
                : op
            )
          : script.onPlay
        : [];

    queued.push({
      kind: 'ON_PLAY',
      actor: controller,
      sourceCard: item.card,
      instanceId: null,
      ops: taggedPlayOps,
      fullRowDestroyAfter: {
        owner: trueOwner,
        controller,
        row: item.targetRow,
        reason: `Chronites L2: ${item.card.name} had no open slot after (Play)`,
        flippedFromId: item.placementExtras?.flippedFromId,
        flippedFromStats: item.placementExtras?.flippedFromStats,
      },
    });
    return enqueueOrDrainTriggeredEffects(next, queued, cardCatalog);
  }

  if (slotOutcome.kind === 'BLOCKED') {
    if (!item.costsAlreadyPaid) {
      return returnFizzledPlayCardToOrigin(state, item, slotOutcome.reason);
    }
    let fizzled = sendCardToDiscard(state, controller, {
      ...item.card,
      originalOwner: trueOwner,
    });
    for (const mp of item.attachedMpOnPlay ?? []) {
      fizzled = sendCardToDiscard(fizzled, controller, mp, { forceMp: true });
    }
    for (const abs of item.absorbedOnPlay ?? []) {
      const orphanCard = abs.faceDownHusk
        ? {
            ...abs.card,
            originalOwner: abs.originalOwner,
            originalFace: abs.card.originalFace ?? abs.card,
            faceState: 'HUSK' as const,
          }
        : { ...abs.card, originalOwner: abs.originalOwner };
      fizzled = rescueOrphanedHusksL3(fizzled, controller, [orphanCard], {
        reason: `${item.card.name} fizzled`,
        api: getEngineOpsApi(),
      });
    }
    return pushEvent(
      fizzled,
      controller,
      'INFO',
      `${item.card.name} had no open slot after cost payment (${slotOutcome.reason}) → sent to Discard.`
    );
  }

  const { targetSlots, resolvedSlotIndex } = slotOutcome;
  const resolvedItem: PlayCardStackItem =
    resolvedSlotIndex === item.targetSlotIndex
      ? item
      : { ...item, targetSlotIndex: resolvedSlotIndex };

  // Keyword #66 (Unique): check after confirming a legal open/unlocked target slot
  if (!options?.skipUniqueCheck && isCardUnique(item.card) && !asPurity) {
    const uniqueConflicts = findAllControlledUniqueConflicts(
      state,
      controller,
      item.card,
      item.placementExtras?.instanceIdToReuse
    );
    if (uniqueConflicts.length > 0) {
      const lockedConflict = uniqueConflicts.find((c) =>
        isSlotLocked(state, c.playerId, c.row, c.slotIndex)
      );
      if (lockedConflict) {
        const destroyedNew = runEffectOps(
          state,
          [{ op: 'UNIQUE_DESTROY_NEW', stackItem: resolvedItem }],
          { actor: controller, sourceCard: item.card, sourceInstanceId: null },
          cardCatalog
        );
        return pushEvent(
          destroyedNew,
          controller,
          'RESOLVE',
          `Unique rule: existing ${lockedConflict.instance.card.name} is in a locked slot — incoming ${item.card.name} destroyed automatically.`
        );
      }
      const copy = describeUniqueConflict(item.card, uniqueConflicts, 'play');
      return {
        ...state,
        promptCancelSnapshot: null,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: controller,
          title: copy.title,
          description: copy.description,
          options: [
            {
              label: copy.destroyExistingLabel,
              ops: [
                {
                  op: 'UNIQUE_DESTROY_EXISTING',
                  existingInstanceId: uniqueConflicts[0].instance.instanceId,
                  existingInstanceIds: uniqueConflicts.map((c) => c.instance.instanceId),
                  stackItem: resolvedItem,
                },
              ],
            },
            {
              label: copy.destroyNewLabel,
              ops: [{ op: 'UNIQUE_DESTROY_NEW', stackItem: resolvedItem }],
            },
          ],
          remainingOps: [],
          context: {
            actor: controller,
            sourceCard: item.card,
            sourceInstanceId: null,
          },
          canCancel: false,
        },
      };
    }
  }

  const purityStat = getDeclaredFactionCount(actorState) === 0 ? 2 : 1;
  const resolvedCard: CardDefinition = asPurity
    ? {
        ...item.card,
        originalFace:
          item.card.faceState === 'VOID' ? item.card : (item.card.originalFace ?? item.card),
        faceState: 'NORMAL',
        type: 'Minion',
        region: 'Front',
        cost: '0',
        atk: purityStat,
        hp: purityStat,
        dur: null,
        effects: '',
      }
    : item.card;

  const arenaL2Unexhausted =
    cardHasFaction(resolvedCard, 'Arena') &&
    hasFactionAccess(actorState, 'Arena', 2, undefined, state);
  const droneL3Unexhausted =
    resolvedCard.faceState === 'DRONE' &&
    hasFactionAccess(actorState, 'Machines', 3, undefined, state);

  const extras = item.placementExtras;
  const entersExhausted =
    extras?.exhaustedOverride !== undefined
      ? extras.exhaustedOverride
      : isMinionCard(resolvedCard)
        ? !(arenaL2Unexhausted || droneL3Unexhausted)
        : false;

  const instanceId = extras?.instanceIdToReuse ?? `inst-${state.nextInstanceSeq}`;
  const consumeSeq = extras?.instanceIdToReuse ? 0 : 1;
  const effectsDisabled = Boolean(
    asPurity || item.effectsDisabledUntilStartOf || extras?.effectsDisabled
  );

  const baseInst = extras?.existingInstanceBase;
  const baseAtk =
    extras?.setAtk !== undefined
      ? extras.setAtk
      : resolvedCard.atk !== null
        ? resolvedCard.atk + (resolvedCard.permAtkBonus ?? 0)
        : null;
  const baseHp =
    extras?.setHp !== undefined
      ? extras.setHp
      : resolvedCard.hp !== null
        ? resolvedCard.hp + (resolvedCard.permHpBonus ?? 0)
        : null;

  const instance: BoardCardInstance = baseInst
    ? {
        ...baseInst,
        instanceId,
        card: { ...resolvedCard, isMpCard: false, originalOwner: trueOwner, revealedInHand: false },
        owner: trueOwner,
        controller,
        row: item.targetRow,
        slotIndex: resolvedSlotIndex,
        exhausted: entersExhausted,
        currentAtk: baseAtk,
        currentHp: baseHp,
        maxHp: baseHp,
        currentDur: resolvedCard.dur,
        effectsDisabled,
        attachedMp: [
          ...(baseInst.attachedMp ?? []),
          ...(item.attachedMpOnPlay ?? []),
        ],
        absorbedCards: [
          ...(baseInst.absorbedCards ?? []),
          ...(item.absorbedOnPlay ?? []),
        ],
        customFlags: {
          ...baseInst.customFlags,
          ...(item.playModeFlags?.free || item.costOptions?.free ? { playedForFree: true } : {}),
          ...(asPurity ? { isPurityToken: true } : {}),
          ...(extras?.customFlags ?? {}),
        },
        customCounters: {
          ...baseInst.customCounters,
          ...(extras?.customCounters ?? {}),
        },
        customStringFlags: {
          ...baseInst.customStringFlags,
          ...(item.effectsDisabledUntilStartOf
            ? { effectsDisabledUntilStartOf: item.effectsDisabledUntilStartOf }
            : {}),
        },
      }
    : makeBoardInstance(
        instanceId,
        resolvedCard,
        controller,
        item.targetRow,
        resolvedSlotIndex,
        entersExhausted,
        {
          owner: trueOwner,
          controller,
          ...(extras?.setAtk !== undefined ? { currentAtk: extras.setAtk } : {}),
          ...(extras?.setHp !== undefined
            ? { currentHp: extras.setHp, maxHp: extras.setHp }
            : {}),
          flippedFromId: extras?.flippedFromId ?? null,
          flippedFromStats: extras?.flippedFromStats ?? null,
          attachedMp: item.attachedMpOnPlay ? [...item.attachedMpOnPlay] : [],
          absorbedCards: item.absorbedOnPlay ? [...item.absorbedOnPlay] : [],
          effectsDisabled,
          firestormSelfFinalHit: Boolean(item.firestormSelfFinalHit),
          customFlags: {
            ...(item.playModeFlags?.free || item.costOptions?.free ? { playedForFree: true } : {}),
            ...(asPurity ? { isPurityToken: true } : {}),
            ...(extras?.customFlags ?? {}),
          },
          customCounters: extras?.customCounters ? { ...extras.customCounters } : {},
          customStringFlags: item.effectsDisabledUntilStartOf
            ? { effectsDisabledUntilStartOf: item.effectsDisabledUntilStartOf }
            : {},
        }
      );

  targetSlots[resolvedSlotIndex] = instance;

  const kingdomLv =
    resolvedCard.faction === 'Kingdom' && !asPurity
      ? parseKingdomLevelCost(resolvedCard.cost) ?? 0
      : 0;

  let next: MatchState = {
    ...state,
    nextInstanceSeq: state.nextInstanceSeq + consumeSeq,
    cardsPlayedThisTurn: (state.cardsPlayedThisTurn ?? 0) + 1,
    players: {
      ...state.players,
      [controller]: {
        ...actorState,
        frontSlots: item.targetRow === 'front' ? targetSlots : actorState.frontSlots,
        backSlots: item.targetRow === 'back' ? targetSlots : actorState.backSlots,
        playedMaxKingdomLvThisTurn: Math.max(
          actorState.playedMaxKingdomLvThisTurn,
          kingdomLv
        ),
      },
    },
  };
  next = normalizePlayerBoardSlots(next, controller);
  const livePlaced = findBoardInstance(next, instance.instanceId)?.instance ?? instance;

  const rowLabel = item.targetRow === 'front' ? 'Front' : 'Back';
  const verbPrefix = extras?.wasHeadlinedCrowd
    ? `Headlined ${resolvedCard.name} (flipped faceup)`
    : extras?.wasReanimated
      ? `Reanimated ${resolvedCard.name}`
      : extras?.flipDirection === 'AGE'
        ? `Aged into ${resolvedCard.name}`
        : extras?.flipDirection === 'REVERT'
          ? `Reverted into ${resolvedCard.name}`
          : extras?.heraldActor
            ? `Heralded ${resolvedCard.name}`
            : `Resolved ${resolvedCard.name} (SPD ${item.spd})`;

  next = pushEvent(
    next,
    controller,
    'RESOLVE',
    `${verbPrefix}${costNote} into ${actorState.name} ${rowLabel} Slot ${livePlaced.slotIndex + 1}${
      livePlaced.attachedMp.length > 0 ? ` with ${livePlaced.attachedMp.length} attached MP` : ''
    }${livePlaced.absorbedCards.length > 0 ? ` with ${livePlaced.absorbedCards.length} absorbed` : ''}${
      extras?.reasonLabel ? ` (${extras.reasonLabel})` : ''
    }.`,
    { sourceInstanceId: livePlaced.instanceId }
  );

  if (!isBoardCardInactive(livePlaced) && getStoreCapacityForInstance(livePlaced) > 0) {
    next = openMachineStoreWindow(next, livePlaced.controller);
  }

  // Queue all post-placement triggered (Auto) watchers and (Play) ops FIFO (non-nesting per A3)
  const queuedTriggers: QueuedTriggeredEffect[] = [];
  const oppId = otherPlayer(controller);
  const allWatchers = collectSortedActiveBoardInstances(next).filter(
    (b) => b.instanceId !== livePlaced.instanceId
  );

  if (extras?.wasHeadlinedCrowd && extras.wasHeadlinedFromExhausted && !livePlaced.exhausted) {
    for (const w of allWatchers) {
      if (
        w.controller === controller &&
        getEffectiveHooksForInstance(w).some((h) => Boolean(h.onCardUnexhausted))
      ) {
        queuedTriggers.push({
          kind: 'WATCHER_HOOK',
          hook: 'onCardUnexhausted',
          watcherInstanceId: w.instanceId,
          owner: controller,
          payload: { targetCard: resolvedCard },
        });
      }
    }
  }

  if (extras?.wasHeadlinedCrowd) {
    for (const w of allWatchers) {
      if (getEffectiveHooksForInstance(w).some((h) => Boolean(h.onCardHeadlined))) {
        queuedTriggers.push({
          kind: 'WATCHER_HOOK',
          hook: 'onCardHeadlined',
          watcherInstanceId: w.instanceId,
          owner: w.controller,
          payload: {
            headlinedInstanceId: livePlaced.instanceId,
            headlinedOwner: controller,
          },
        });
      }
    }
  }

  if (extras?.flipDirection) {
    for (const w of allWatchers) {
      if (getEffectiveHooksForInstance(w).some((h) => Boolean(h.onCardAgedOrReverted))) {
        queuedTriggers.push({
          kind: 'WATCHER_HOOK',
          hook: 'onCardAgedOrReverted',
          watcherInstanceId: w.instanceId,
          owner: w.controller,
          payload: {
            targetInstanceId: livePlaced.instanceId,
            targetSnapshot: livePlaced,
            direction: extras.flipDirection,
          },
        });
      }
    }
  }

  for (const watcher of allWatchers) {
    const hooks = getEffectiveHooksForInstance(watcher);
    if (watcher.controller === controller && hooks.some((h) => Boolean(h.onOwnerPlayedCard))) {
      queuedTriggers.push({
        kind: 'WATCHER_HOOK',
        hook: 'onOwnerPlayedCard',
        watcherInstanceId: watcher.instanceId,
        owner: controller,
        payload: {
          playedInstanceId: livePlaced.instanceId,
          playedSnapshot: livePlaced,
        },
      });
    }
    if (watcher.controller === oppId && hooks.some((h) => Boolean(h.onOpponentPlayedCard))) {
      queuedTriggers.push({
        kind: 'WATCHER_HOOK',
        hook: 'onOpponentPlayedCard',
        watcherInstanceId: watcher.instanceId,
        owner: oppId,
        payload: {
          playedInstanceId: livePlaced.instanceId,
          playedSnapshot: livePlaced,
        },
      });
    }
  }

  if ((item.absorbedOnPlay?.length ?? 0) > 0) {
    const allWithSelf = collectSortedActiveBoardInstances(next);
    for (const absEntry of item.absorbedOnPlay!) {
      for (const w of allWithSelf) {
        if (getEffectiveHooksForInstance(w).some((h) => Boolean(h.onCardAbsorbed))) {
          queuedTriggers.push({
            kind: 'WATCHER_HOOK',
            hook: 'onCardAbsorbed',
            watcherInstanceId: w.instanceId,
            owner: w.controller,
            payload: {
              absorberInstanceId: livePlaced.instanceId,
              absorberSnapshot: livePlaced,
              absorbedCard: absEntry.card,
            },
          });
        }
      }
      if (getCardHooks(absEntry.card)?.onCardAbsorbed) {
        queuedTriggers.push({
          kind: 'WATCHER_HOOK',
          hook: 'onAbsorbedSelfHook',
          watcherInstanceId: livePlaced.instanceId,
          owner: livePlaced.controller,
          payload: {
            absorberInstanceId: livePlaced.instanceId,
            absorbedCard: absEntry.card,
          },
        });
      }
    }
  }

  if (extras?.heraldActor) {
    const allWithSelf = collectSortedActiveBoardInstances(next);
    for (const w of allWithSelf) {
      if (w.controller === extras.heraldActor || w.controller === controller) {
        if (getEffectiveHooksForInstance(w).some((h) => Boolean(h.onCardHeralded))) {
          queuedTriggers.push({
            kind: 'WATCHER_HOOK',
            hook: 'onCardHeralded',
            watcherInstanceId: w.instanceId,
            owner: w.controller,
            payload: {
              heraldActor: extras.heraldActor,
              heraldedCard: resolvedCard,
              toZone: 'FIELD',
            },
          });
        }
      }
    }
  }

  if (
    livePlaced.attachedMp.length === 0 &&
    getEffectiveHooksForInstance(livePlaced).some((h) => Boolean(h.onAttachedMpEmpty))
  ) {
    queuedTriggers.push({
      kind: 'WATCHER_HOOK',
      hook: 'onAttachedMpEmpty',
      watcherInstanceId: livePlaced.instanceId,
      owner: livePlaced.controller,
    });
  }

  const script = getCardScript(resolvedCard);
  const skipPlay = Boolean(
    item.playModeFlags?.skipPlayEffects ||
      extras?.skipPlayEffects ||
      asPurity ||
      livePlaced.effectsDisabled
  );
  const playOps = !skipPlay && script?.onPlay && script.onPlay.length > 0 ? script.onPlay : [];
  const postPlayRfg = Boolean(livePlaced.customFlags?.removeFromGameAfterPlay);

  if (playOps.length > 0 || postPlayRfg) {
    queuedTriggers.push({
      kind: 'ON_PLAY',
      actor: controller,
      sourceCard: resolvedCard,
      instanceId: livePlaced.instanceId,
      ops: playOps,
      requireFrontRow: Boolean(extras?.wasHeadlinedCrowd),
      postPlayRemoveFromGame: postPlayRfg,
    });
  }

  return enqueueOrDrainTriggeredEffects(next, queuedTriggers, cardCatalog);
}

/**
 * Resumes `PLAY_CARD` stack resolution from an interactive post-Reply cost prompt step.
 */
export function continueStackPlayCostResolution(
  state: MatchState,
  item: PlayCardStackItem,
  accumulated: PreselectedPlayCosts,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  const costRes = resolvePlayCardStackCosts(state, item, accumulated, getEngineOpsApi());
  if (costRes.status === 'PROMPT') {
    return costRes.state;
  }
  if (costRes.status === 'UNAFFORDABLE') {
    const fizzled = returnFizzledPlayCardToOrigin(state, item, costRes.reason);
    return drainResolutionQueue(fizzled, cardCatalog);
  }
  const paidItem: PlayCardStackItem = {
    ...item,
    costsAlreadyPaid: true,
    attachedMpOnPlay: costRes.attachedMpCards,
    absorbedOnPlay: costRes.absorbedOnPlay,
    playModeFlags: {
      ...item.playModeFlags,
      ...(costRes.usedAlternateCost ? { asAlternateBury: true } : {}),
    },
  };
  const placed = completeResolvedPlayCardPlacement(
    costRes.state,
    paidItem,
    costRes.costNote,
    cardCatalog
  );
  if (placed.pendingPrompt || placed.replyChain.active) {
    return placed;
  }
  return drainResolutionQueue(placed, cardCatalog);
}

export function resolveSingleStackItem(
  state: MatchState,
  item: StackItem,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  if (state.stage === 'GAME_OVER') return state;

  if (item.kind === 'ACTIVATE_CARD_EFFECT') {
    let next = pushEvent(
      state,
      item.actor,
      'RESOLVE',
      `Resolving ${item.sourceCard.name} — ${item.label}.`,
      item.sourceInstanceId ? { sourceInstanceId: item.sourceInstanceId } : undefined
    );
    const meta = next.preActivationCancelMeta;
    const canOfferFirstPromptCancel = Boolean(
      item.allowPreCommitCancel &&
        !item.isOuterContinuation &&
        next.promptCancelSnapshot &&
        meta &&
        meta.allowPublicZoneCancel &&
        meta.actor === item.actor &&
        meta.rngSeed === next.rngSeed &&
        meta.p1DeckLen === next.players.P1.deck.length &&
        meta.p2DeckLen === next.players.P2.deck.length
    );

    next = runEffectOps(
      next,
      item.ops,
      {
        actor: item.actor,
        sourceCard: item.sourceCard,
        sourceInstanceId: item.sourceInstanceId,
        isActivatable: Boolean(item.isActivatable),
      },
      cardCatalog
    );

    if (next.pendingPrompt) {
      const isMandatoryDrainCost =
        next.pendingPrompt.kind === 'CHOOSE_COST_CARDS' &&
        next.pendingPrompt.continuation.kind === 'DRAIN_SOURCES';
      const noHiddenInfoLeaked = Boolean(
        !isMandatoryDrainCost &&
          canOfferFirstPromptCancel &&
          meta &&
          meta.rngSeed === next.rngSeed &&
          meta.p1DeckLen === next.players.P1.deck.length &&
          meta.p2DeckLen === next.players.P2.deck.length &&
          next.pendingPrompt.player === item.actor
      );
      next = {
        ...next,
        preActivationCancelMeta: null,
        promptCancelSnapshot: noHiddenInfoLeaked ? next.promptCancelSnapshot : null,
        pendingPrompt: {
          ...next.pendingPrompt,
          canCancel: noHiddenInfoLeaked || Boolean(next.pendingPrompt.canCancel),
        },
      };
      return next;
    }

    next = { ...next, promptCancelSnapshot: null, preActivationCancelMeta: null };

    if (!next.replyChain.active && next.stage !== 'GAME_OVER' && !item.isOuterContinuation) {
      const watcherItems: QueuedTriggeredEffect[] = [];
      for (const w of collectSortedActiveBoardInstances(next)) {
        if (getEffectiveHooksForInstance(w).some((h) => Boolean(h.onCardActivatedEffect))) {
          watcherItems.push({
            kind: 'WATCHER_HOOK',
            hook: 'onCardActivatedEffect',
            watcherInstanceId: w.instanceId,
            owner: w.controller,
            payload: {
              sourceInstanceId: item.sourceInstanceId,
              actor: item.actor,
            },
          });
        }
      }
      if (watcherItems.length > 0) {
        next = enqueueOrDrainTriggeredEffects(next, watcherItems, cardCatalog);
      }
    }
    return next;
  }

  if (item.kind === 'ACTIVATE_FACTION_RULE') {
    const actor = state.players[item.actor];
    switch (item.ruleId) {
      case 'KINGDOM_S_LEVEL_UP': {
        const newLv = actor.resources.kingdomLv + 1;
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [item.actor]: {
              ...actor,
              kingdomLeveledThisTurn: true,
              kingdomSkippedBattleAndDraw: true,
              resources: { ...actor.resources, kingdomLv: newLv },
            },
          },
        };
        return pushEvent(
          next,
          item.actor,
          'RESOLVE',
          `Resolved Kingdom L2 S (Use): LV ${actor.resources.kingdomLv} → ${newLv} (skipping Draw & Battles this turn).`
        );
      }
      case 'KINGDOM_E_DISCARD_LEVEL': {
        const newLv = actor.resources.kingdomLv + 1;
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [item.actor]: {
              ...actor,
              kingdomLeveledThisTurn: true,
              resources: { ...actor.resources, kingdomLv: newLv },
            },
          },
        };
        return pushEvent(
          next,
          item.actor,
          'RESOLVE',
          `Resolved Kingdom E (Use): LV ${actor.resources.kingdomLv} → ${newLv}.`
        );
      }
      case 'SORCERERS_GR_DISCARD_3MP_DRAW_1': {
        return drawCardsForPlayer(state, item.actor, 1, 'Sorcerers G/R (Use): 3 MP → Draw 1');
      }
      case 'MACHINES_S_GENERATE': {
        const nextMat = actor.resources.machineMaterial + 1;
        let next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [item.actor]: {
              ...actor,
              resources: {
                ...actor.resources,
                machineMaterial: nextMat,
              },
            },
          },
        };
        next = pushEvent(
          next,
          item.actor,
          'RESOLVE',
          `Resolved Machines S (Use): +1 Material (${nextMat}M) & +4 Power.`
        );
        return grantMachinePower(next, item.actor, 4, 'Machines S (Use)');
      }
      case 'ARENA_D_SIDELINE': {
        const actorP = state.players[item.actor];
        const hasHand = actorP.hand.length > 0;
        const hasFront = actorP.frontSlots.some((s) => s !== null);
        const arenaRuleCard: CardDefinition = {
          num: '',
          id: 'ARENA_RULE',
          linkedCardId: null,
          layout: 'Rules',
          name: 'Arena D (Use) Sideline',
          faction: 'Arena',
          region: 'None',
          type: 'Rules',
          loyaltyLevel: 0,
          cost: '0',
          atk: null,
          hp: null,
          spd: null,
          dur: null,
          effects: '',
          source: 'seed',
        };
        if (hasHand && hasFront) {
          return runEffectOps(
            state,
            [
              {
                op: 'CHOOSE_ONE',
                promptTitle: 'Arena D (Use) — Sideline Source',
                options: [
                  {
                    label: 'Sideline 1 from Hand (unexhausted Crowd Member)',
                    ops: [{ op: 'SIDELINE_FROM_HAND', count: 1, unexhausted: true }],
                  },
                  {
                    label: 'Sideline 1 from Front (unexhausted Crowd Member)',
                    ops: [
                      {
                        op: 'SIDELINE_TARGET',
                        filter: 'OWN_FRONT_CARD',
                        minTargets: 1,
                        maxTargets: 1,
                        unexhausted: true,
                      },
                    ],
                  },
                ],
              },
            ],
            { actor: item.actor, sourceCard: arenaRuleCard, sourceInstanceId: null },
            cardCatalog
          );
        }
        return runEffectOps(
          state,
          hasHand
            ? [{ op: 'SIDELINE_FROM_HAND', count: 1, unexhausted: true }]
            : [
                {
                  op: 'SIDELINE_TARGET',
                  filter: 'OWN_FRONT_CARD',
                  minTargets: 1,
                  maxTargets: 1,
                  unexhausted: true,
                },
              ],
          { actor: item.actor, sourceCard: arenaRuleCard, sourceInstanceId: null },
          cardCatalog
        );
      }
      case 'ARENA_D_HEADLINE': {
        const arenaRuleCard: CardDefinition = {
          num: '',
          id: 'ARENA_RULE',
          linkedCardId: null,
          layout: 'Rules',
          name: 'Arena L2 D (Use) Headline',
          faction: 'Arena',
          region: 'None',
          type: 'Rules',
          loyaltyLevel: 2,
          cost: '0',
          atk: null,
          hp: null,
          spd: null,
          dur: null,
          effects: '',
          source: 'seed',
        };
        return runEffectOps(
          state,
          [{ op: 'HEADLINE_TARGET', filter: 'OWN_BACK_CARD', free: false, unexhausted: true, minTargets: 1 }],
          { actor: item.actor, sourceCard: arenaRuleCard, sourceInstanceId: null },
          cardCatalog
        );
      }
      case 'ARENA_GR_BOOS_TO_CHEER': {
        return gainArenaResource(
          state,
          item.actor,
          'CHEER',
          1,
          'Arena G/R (Use): 2 Boos → +1 Cheer',
          getEngineOpsApi()
        );
      }
      case 'ARENA_GR_CHEERS_TO_BOO': {
        return gainArenaResource(
          state,
          item.actor,
          'BOO',
          1,
          'Arena G/R (Use): 2 Cheers → +1 Boo',
          getEngineOpsApi()
        );
      }
      case 'ARENA_L1_GS_SIDELINE': {
        const afterDraw = drawCardsForPlayer(state, item.actor, 1, 'Arena [L1] GS (Use)');
        const arenaRuleCard: CardDefinition = {
          num: '',
          id: 'ARENA_RULE',
          linkedCardId: null,
          layout: 'Rules',
          name: 'Arena [L1] GS (Use)',
          faction: 'Arena',
          region: 'None',
          type: 'Rules',
          loyaltyLevel: 1,
          cost: '0',
          atk: null,
          hp: null,
          spd: null,
          dur: null,
          effects: '',
          source: 'seed',
        };
        return runEffectOps(
          afterDraw,
          [{ op: 'SIDELINE_FROM_HAND', count: 1, unexhausted: false }],
          { actor: item.actor, sourceCard: arenaRuleCard, sourceInstanceId: null },
          cardCatalog
        );
      }
      case 'CHRONITES_L4_GS_SET_ASIDE': {
        return resolveChronitesFactionRule(state, item, cardCatalog);
      }
      case 'MACHINES_D_RECYCLE':
      case 'MACHINES_G_EXHAUST_FOR_POWER':
      case 'MACHINES_R_DISCHARGE_SPELL':
      case 'MACHINES_E_DISCARD_DRONE': {
        return resolveMachinesFactionRule(state, item, cardCatalog);
      }
      case 'GENE_GR_HAND_TO_HUSK':
      case 'GENE_GR_ABSORB_BOARD':
      case 'GENE_L3_MOVE_ANY': {
        return resolveGeneHuntersFactionRule(state, item, cardCatalog);
      }
      case 'SORCERERS_GR_HAND_TO_MP':
      case 'SORCERERS_GR_FIELD_TO_MP':
      case 'SORCERERS_GR_ATTACH_MP':
      case 'CHRONITES_C_PAST_ATTACK': {
        return state;
      }
    }
  }

  if (item.kind === 'PLAY_CARD') {
    const preCostSlotCheck = resolvePlayCardDestinationSlot(state, item, {
      allowFullIfAbsorbFreesSlot: true,
    });
    if (preCostSlotCheck.kind === 'BLOCKED') {
      if (!item.costsAlreadyPaid) {
        return returnFizzledPlayCardToOrigin(state, item, preCostSlotCheck.reason);
      }
    }

    const costRes = resolvePlayCardStackCosts(state, item, undefined, getEngineOpsApi());
    if (costRes.status === 'PROMPT') {
      return costRes.state;
    }
    if (costRes.status === 'UNAFFORDABLE') {
      return returnFizzledPlayCardToOrigin(state, item, costRes.reason);
    }

    const paidItem: PlayCardStackItem = {
      ...item,
      costsAlreadyPaid: true,
      attachedMpOnPlay: costRes.attachedMpCards,
      absorbedOnPlay: costRes.absorbedOnPlay,
      playModeFlags: {
        ...item.playModeFlags,
        ...(costRes.usedAlternateCost ? { asAlternateBury: true } : {}),
      },
    };
    return completeResolvedPlayCardPlacement(
      costRes.state,
      paidItem,
      costRes.costNote,
      cardCatalog
    );
  }

  if (item.kind === 'FINALIZE_BATTLE') {
    return resolveFinalizeBattleItem(state, item);
  }

  if (item.kind === 'CONTINUE_ZERO_DUR') {
    return resolveZeroDurForPlayer(state, item.targetPlayerId, cardCatalog, {
      promptOnMultipleChronites: !item.skipOrderPrompt,
      remainingCandidateIds: item.remainingCandidateIds,
    });
  }

  if (item.kind === 'CONTINUE_PHASE_AUTOS') {
    if (item.collectFresh) {
      return runBoardPhaseAutoEffects(state, item.actor, item.phase, cardCatalog);
    }
    return runPhaseAutoEntries(
      state,
      item.actor,
      item.phase,
      item.remainingBoardEntries,
      item.remainingDiscardEntries,
      cardCatalog
    );
  }

  if (item.kind === 'CONTINUE_END_PHASE') {
    let next = state;
    const active = item.actor;
    const opp = otherPlayer(active);
    if (item.step === 'OPP_ZERO_DUR') {
      if (!hasFactionAccess(next.players[opp], 'Chronites', 4, undefined, next)) {
        next = resolveZeroDurForPlayer(next, opp, cardCatalog, {
          promptOnMultipleChronites: true,
        });
        if (next.pendingPrompt || next.replyChain.active) {
          return {
            ...next,
            resolutionQueue: [
              ...next.resolutionQueue,
              {
                kind: 'CONTINUE_END_PHASE',
                id: `end-cont-${next.nextEventSeq}`,
                actor: active,
                step: 'ORPHANS_AND_NEXT_TURN',
              },
            ],
          };
        }
      } else {
        const oppHasZero = [...next.players[opp].frontSlots, ...next.players[opp].backSlots].some(
          (s) => s !== null && s.currentDur !== null && s.currentDur <= 0
        );
        if (oppHasZero) {
          next = pushEvent(
            next,
            opp,
            'DUR',
            `Chronites L4: ${next.players[opp].name}'s 0 DUR cards are protected during opponent's End phase.`
          );
        }
      }
    }
    next = resolveOrphansForPlayer(next, active);
    next = resolveOrphansForPlayer(next, opp);
    const nextActive = opp;
    const nextTurn = nextActive === next.firstPlayer ? next.turnNumber + 1 : next.turnNumber;
    return enterStartPhase(next, nextActive, nextTurn, cardCatalog);
  }

  return resolveAttackStackItem(state, item);
}

export function drainResolutionQueue(
  state: MatchState,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = drainTriggeredEffectQueue(state, cardCatalog);
  while (
    next.resolutionQueue.length > 0 &&
    !next.pendingPrompt &&
    !next.replyChain.active &&
    next.stage !== 'GAME_OVER'
  ) {
    const [head, ...rest] = next.resolutionQueue;
    next = { ...next, resolutionQueue: rest };
    next = resolveSingleStackItem(next, head, cardCatalog);
    next = drainTriggeredEffectQueue(next, cardCatalog);
  }
  if (
    next.resolutionQueue.length === 0 &&
    !next.pendingPrompt &&
    !next.replyChain.active
  ) {
    next = drainTriggeredEffectQueue(next, cardCatalog);
  }
  if (
    next.resolutionQueue.length === 0 &&
    !next.pendingPrompt &&
    !next.replyChain.active &&
    (next.players.P1.replyLockedForChain || next.players.P2.replyLockedForChain)
  ) {
    next = {
      ...next,
      players: {
        P1: next.players.P1.replyLockedForChain
          ? { ...next.players.P1, replyLockedForChain: false }
          : next.players.P1,
        P2: next.players.P2.replyLockedForChain
          ? { ...next.players.P2, replyLockedForChain: false }
          : next.players.P2,
      },
    };
  }
  return next;
}

export function resolveReplyChain(
  state: MatchState,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  if (!state.replyChain.active || state.replyChain.items.length === 0) {
    return state;
  }

  const stackTopDown = [...state.replyChain.items].reverse();
  let next: MatchState = {
    ...state,
    replyChain: {
      active: false,
      speedFloor: 0,
      items: [],
      passedBy: [],
    },
    resolutionQueue: [...stackTopDown, ...state.resolutionQueue],
    priorityPlayer: state.activePlayer,
  };

  next = pushEvent(
    next,
    'SYSTEM',
    'RESOLVE',
    `Both players passed consecutively — resolving ${stackTopDown.length} item${stackTopDown.length > 1 ? 's' : ''} in LIFO order.`
  );

  return drainResolutionQueue(next, cardCatalog);
}
