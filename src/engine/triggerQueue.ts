import {
  findBoardInstance,
  isBoardCardInactive,
  normalizePlayerBoardSlots,
  orphanCardsForPlayer,
  pushEvent,
  removeFromShelterLists,
  revertCardToOriginalFace,
} from './board';
import { getCardHooks, getEffectiveHooksForInstance } from './cards';
import { hasFactionAccess } from './factionAccess';
import { detachOrphanedAbsorbedCardsFromHost } from './geneHunters';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  EngineOpsApi,
  EffectContext,
  EffectOp,
  MatchState,
  PlayerId,
  QueuedTriggeredEffect,
} from './types';

// eslint-disable-next-line no-var
var registeredEffectOpsRunner:
  | ((
      state: MatchState,
      ops: EffectOp[],
      context: EffectContext,
      cardCatalog?: Map<string, CardDefinition>
    ) => MatchState)
  | undefined;

// eslint-disable-next-line no-var
var registeredEngineOpsProvider: (() => EngineOpsApi) | undefined;

// eslint-disable-next-line no-var
var registeredPostPlayLeaveHelpers:
  | {
      checkBeforeNonDestroyLeaveField: (
        state: MatchState,
        instanceId: string,
        leaveKind: 'BOUNCE_HAND' | 'TUCK_DECK' | 'BANISH' | 'BURY',
        reason: string,
        options?: { bypassLeaveReplacement?: boolean; api?: EngineOpsApi }
      ) => { state: MatchState; preventLeave: boolean };
      releaseBanishedUnder: (
        state: MatchState,
        sourceInst: BoardCardInstance,
        reason: string
      ) => MatchState;
      destroyUnplacedBoardCandidate: (
        state: MatchState,
        owner: PlayerId,
        controller: PlayerId,
        card: CardDefinition,
        row: BoardRow,
        reason: string,
        options?: {
          flippedFromId?: string | null;
          flippedFromStats?: BoardCardInstance['flippedFromStats'];
        }
      ) => MatchState;
    }
  | undefined;

export function registerTriggerQueueBindings(bindings: {
  runEffectOps: NonNullable<typeof registeredEffectOpsRunner>;
  getEngineOpsApi: () => EngineOpsApi;
  checkBeforeNonDestroyLeaveField: NonNullable<
    typeof registeredPostPlayLeaveHelpers
  >['checkBeforeNonDestroyLeaveField'];
  releaseBanishedUnder: NonNullable<typeof registeredPostPlayLeaveHelpers>['releaseBanishedUnder'];
  destroyUnplacedBoardCandidate: NonNullable<
    typeof registeredPostPlayLeaveHelpers
  >['destroyUnplacedBoardCandidate'];
}): void {
  registeredEffectOpsRunner = bindings.runEffectOps;
  registeredEngineOpsProvider = bindings.getEngineOpsApi;
  registeredPostPlayLeaveHelpers = {
    checkBeforeNonDestroyLeaveField: bindings.checkBeforeNonDestroyLeaveField,
    releaseBanishedUnder: bindings.releaseBanishedUnder,
    destroyUnplacedBoardCandidate: bindings.destroyUnplacedBoardCandidate,
  };
}

/**
 * Returns true while an outer card effect is still actively resolving (synchronously on the call
 * stack, paused on an interactive prompt, waiting on a nested card-play Reply Window, or with
 * remaining outer-effect continuation ops at the head of `resolutionQueue`).
 * Per General Rule #16, newly triggered `(Play)` and `"when X happens"` `(Auto)` effects wait
 * in `triggeredEffectQueue` until the active outer effect finishes completely.
 */
export function isOuterEffectInProgress(state: MatchState): boolean {
  if (state.stage === 'GAME_OVER') return false;
  if ((state.activeEffectDepth ?? 0) > 0) return true;
  if (state.pendingPrompt !== null) return true;
  if (state.replyChain.active) return true;
  const head = state.resolutionQueue[0];
  if (head && head.kind === 'ACTIVATE_CARD_EFFECT' && head.isOuterContinuation) {
    return true;
  }
  return false;
}

/**
 * Scopes synchronous execution of a card effect or triggered hook:
 * - Increments `activeEffectDepth` so any nested triggers queue FIFO instead of interrupting inline
 * - Populates `activeSourceInstanceId` / `activeTargetInstanceIds` so `pushEvent` attributes
 *   resulting `EngineEvent` entries to the exact triggering board instance and targets
 */
export function withEffectScope(
  state: MatchState,
  sourceInstanceId: string | null | undefined,
  targetInstanceIds: string[] | undefined,
  fn: (scoped: MatchState) => MatchState
): MatchState {
  const prevDepth = state.activeEffectDepth ?? 0;
  const prevSource = state.activeSourceInstanceId ?? null;
  const prevTargets = state.activeTargetInstanceIds;

  const scopedInput: MatchState = {
    ...state,
    activeEffectDepth: prevDepth + 1,
    activeSourceInstanceId:
      sourceInstanceId !== undefined ? sourceInstanceId : prevSource,
    activeTargetInstanceIds:
      targetInstanceIds && targetInstanceIds.length > 0 ? targetInstanceIds : prevTargets,
  };

  const result = fn(scopedInput);
  if (result.stage === 'GAME_OVER') {
    return {
      ...result,
      activeEffectDepth: 0,
      activeSourceInstanceId: null,
      activeTargetInstanceIds: undefined,
    };
  }
  return {
    ...result,
    activeEffectDepth: prevDepth,
    activeSourceInstanceId: prevSource,
    activeTargetInstanceIds: prevTargets,
  };
}

export function enqueueTriggeredEffects(
  state: MatchState,
  items: QueuedTriggeredEffect[]
): MatchState {
  if (items.length === 0 || state.stage === 'GAME_OVER') return state;
  return {
    ...state,
    triggeredEffectQueue: [...(state.triggeredEffectQueue ?? []), ...items],
  };
}

export function enqueueOrDrainTriggeredEffects(
  state: MatchState,
  items: QueuedTriggeredEffect[],
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  const queued = enqueueTriggeredEffects(state, items);
  if (isOuterEffectInProgress(queued)) {
    return queued;
  }
  return drainTriggeredEffectQueue(queued, cardCatalog);
}

function executePostPlayRemoveFromGame(state: MatchState, instanceId: string): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found || !registeredEngineOpsProvider || !registeredPostPlayLeaveHelpers) {
    return state;
  }
  const api = registeredEngineOpsProvider();
  const reason = 'Removed from game after (Play)';
  const leaveRep = registeredPostPlayLeaveHelpers.checkBeforeNonDestroyLeaveField(
    state,
    found.instance.instanceId,
    'BANISH',
    reason,
    { api }
  );
  if (leaveRep.preventLeave) {
    return leaveRep.state;
  }

  let next = leaveRep.state;
  const preHookFound = findBoardInstance(next, instanceId);
  if (!preHookFound) return next;

  for (const h of getEffectiveHooksForInstance(preHookFound.instance)) {
    if (h.onBeforeLeaveField) {
      const latestSelf = findBoardInstance(next, instanceId)?.instance ?? preHookFound.instance;
      next = withEffectScope(next, latestSelf.instanceId, undefined, (s) =>
        h.onBeforeLeaveField!({
          state: s,
          self: latestSelf,
          owner: latestSelf.controller,
          reason,
          api,
        })
      );
    }
  }

  const latestFound = findBoardInstance(next, instanceId);
  if (!latestFound) return next;

  const { playerId: boardOwner, row, slotIndex, instance: inst } = latestFound;
  const trueOwner = inst.owner ?? inst.card.originalOwner ?? inst.controller;
  const bp = next.players[boardOwner];
  const slots = row === 'front' ? [...bp.frontSlots] : [...bp.backSlots];
  if (slots[slotIndex]?.instanceId === inst.instanceId) {
    slots[slotIndex] = null;
    next = {
      ...next,
      players: {
        ...next.players,
        [boardOwner]: {
          ...bp,
          frontSlots: row === 'front' ? slots : bp.frontSlots,
          backSlots: row === 'back' ? slots : bp.backSlots,
        },
      },
    };
  }
  next = removeFromShelterLists(next, boardOwner, inst.instanceId);
  next = normalizePlayerBoardSlots(next, boardOwner);
  if (inst.attachedMp.length > 0) {
    next = orphanCardsForPlayer(next, inst.controller, inst.attachedMp, {
      forceMp: true,
      reason,
    });
  }
  if ((inst.absorbedCards ?? []).length > 0) {
    next = detachOrphanedAbsorbedCardsFromHost(next, inst, reason, 'ORPHANED', api);
  }
  if ((inst.attachedActiveCards ?? []).length > 0) {
    for (const att of inst.attachedActiveCards) {
      for (const h of getEffectiveHooksForInstance(att)) {
        if (h.onBeforeLeaveField) {
          next = withEffectScope(next, att.instanceId, undefined, (s) =>
            h.onBeforeLeaveField!({
              state: s,
              self: att,
              owner: att.controller,
              reason,
              api,
            })
          );
        }
      }
      next = orphanCardsForPlayer(next, att.owner ?? att.controller, [att.card], {
        reason,
      });
    }
  }
  if (inst.banishedUnder.length > 0) {
    next = registeredPostPlayLeaveHelpers.releaseBanishedUnder(next, inst, reason);
  }

  const ownerP = next.players[trueOwner];
  const rfgCard = revertCardToOriginalFace({ ...inst.card, originalOwner: trueOwner });
  next = {
    ...next,
    zoneTransitionCountThisTurn: (next.zoneTransitionCountThisTurn ?? 0) + 1,
    players: {
      ...next.players,
      [trueOwner]: {
        ...ownerP,
        removedFromGame: [...ownerP.removedFromGame, rfgCard],
      },
    },
  };

  return pushEvent(
    next,
    inst.controller,
    'EFFECT',
    `${inst.card.name}: removed from the game after Play effects resolved.`,
    { sourceInstanceId: inst.instanceId }
  );
}

function executeWatcherHookItem(
  state: MatchState,
  item: Extract<QueuedTriggeredEffect, { kind: 'WATCHER_HOOK' }>
): MatchState {
  if (!registeredEngineOpsProvider) return state;
  const api = registeredEngineOpsProvider();
  const payload = item.payload ?? {};

  // 1. Post-departure self hooks that execute using the snapshot captured at departure time
  if (item.hook === 'onDestroyed') {
    const selfSnap = item.watcherSnapshot;
    if (!selfSnap) return state;
    const destroyer = (payload.destroyer as PlayerId | 'SYSTEM' | undefined) ?? 'SYSTEM';
    const destroyerInstanceId = payload.destroyerInstanceId as string | undefined;
    const reason = String(payload.reason ?? 'destroyed');
    let next = state;
    for (const h of getEffectiveHooksForInstance(selfSnap)) {
      if (h.onDestroyed) {
        next = withEffectScope(next, selfSnap.instanceId, undefined, (s) =>
          h.onDestroyed!({
            state: s,
            self: selfSnap,
            owner: item.owner,
            destroyer,
            destroyerInstanceId,
            reason,
            api,
          })
        );
      }
    }
    return next;
  }

  if (item.hook === 'onConvertedToMp') {
    const selfSnap = item.watcherSnapshot;
    const origCard = (payload.originalCard as CardDefinition | undefined) ?? selfSnap?.card;
    if (!selfSnap || !origCard) return state;
    const hookFn = getCardHooks(origCard)?.onConvertedToMp;
    if (!hookFn) return state;
    const liveSelf = findBoardInstance(state, item.watcherInstanceId)?.instance ?? selfSnap;
    return withEffectScope(state, liveSelf.instanceId, undefined, (s) =>
      hookFn({
        state: s,
        self: liveSelf,
        owner: item.owner,
        api,
      })
    );
  }

  if (item.hook === 'onAbsorbedSelfHook') {
    const absorbedCard = payload.absorbedCard as CardDefinition | undefined;
    const absorberInstanceId = payload.absorberInstanceId as string | undefined;
    if (!absorbedCard || !absorberInstanceId) return state;
    const hookFn = getCardHooks(absorbedCard)?.onCardAbsorbed;
    if (!hookFn) return state;
    const hostFound = findBoardInstance(state, absorberInstanceId);
    if (!hostFound) return state;
    const selfInst = item.watcherSnapshot ?? hostFound.instance;
    return withEffectScope(state, selfInst.instanceId, undefined, (s) =>
      hookFn({
        state: s,
        self: selfInst,
        owner: item.owner,
        absorberInst: hostFound.instance,
        absorbedCard,
        api,
      })
    );
  }

  if (item.hook === 'onCardBuried' && item.watcherInstanceId.startsWith('buried-self:')) {
    const buriedCard = payload.buriedCard as CardDefinition | undefined;
    const selfSnap = item.watcherSnapshot;
    if (!buriedCard || !selfSnap) return state;
    const selfHook = getCardHooks(buriedCard)?.onCardBuried;
    if (!selfHook) return state;
    const fromZone = String(payload.fromZone ?? 'HAND');
    const byPlayer = (payload.byPlayer as PlayerId | undefined) ?? item.owner;
    const sourceInstanceId = (payload.sourceInstanceId as string | null | undefined) ?? null;
    return withEffectScope(state, selfSnap.instanceId, undefined, (s) =>
      selfHook({
        state: s,
        self: selfSnap,
        owner: item.owner,
        buriedCard,
        fromZone,
        byPlayer,
        sourceInstanceId,
        api,
      })
    );
  }

  // 2. Active board watcher hooks — verify the watcher is still active on the field
  // (onAttachedMpEmpty / onAttachedMpDepleted run right as losing the last MP makes the card Inactive)
  const fresh = findBoardInstance(state, item.watcherInstanceId);
  const allowInactiveForMpEmpty =
    item.hook === 'onAttachedMpEmpty' || item.hook === 'onAttachedMpDepleted';
  if (
    !fresh ||
    (!allowInactiveForMpEmpty && isBoardCardInactive(fresh.instance)) ||
    (allowInactiveForMpEmpty &&
      (fresh.instance.card.isMpCard ||
        fresh.instance.card.faceState === 'VOID' ||
        fresh.instance.effectsDisabled)) ||
    fresh.instance.card.faceState === 'CROWD_MEMBER'
  ) {
    return state;
  }

  let next = state;
  const hooks = getEffectiveHooksForInstance(fresh.instance);
  if (hooks.length === 0) return next;

  return withEffectScope(next, fresh.instance.instanceId, undefined, (scoped) => {
    let cur = scoped;
    for (const h of hooks) {
      if (cur.stage === 'GAME_OVER') break;
      const latest = findBoardInstance(cur, item.watcherInstanceId);
      if (
        !latest ||
        (!allowInactiveForMpEmpty && isBoardCardInactive(latest.instance)) ||
        (allowInactiveForMpEmpty &&
          (latest.instance.card.isMpCard ||
            latest.instance.card.faceState === 'VOID' ||
            latest.instance.effectsDisabled))
      ) {
        break;
      }
      const self = latest.instance;
      const owner = self.controller;

      switch (item.hook) {
        case 'onOwnerPlayedCard': {
          if (!h.onOwnerPlayedCard || owner !== item.owner) break;
          const playedId = payload.playedInstanceId as string | undefined;
          const playedSnap = payload.playedSnapshot as BoardCardInstance | undefined;
          const playedInst =
            (playedId ? findBoardInstance(cur, playedId)?.instance : undefined) ?? playedSnap;
          if (!playedInst) break;
          cur = h.onOwnerPlayedCard({ state: cur, self, owner, playedInst, api });
          break;
        }
        case 'onOpponentPlayedCard': {
          if (!h.onOpponentPlayedCard || owner !== item.owner) break;
          const playedId = payload.playedInstanceId as string | undefined;
          const playedSnap = payload.playedSnapshot as BoardCardInstance | undefined;
          const playedInst =
            (playedId ? findBoardInstance(cur, playedId)?.instance : undefined) ?? playedSnap;
          if (!playedInst) break;
          cur = h.onOpponentPlayedCard({ state: cur, self, owner, playedInst, api });
          break;
        }
        case 'onCardAbsorbed': {
          if (!h.onCardAbsorbed) break;
          const absorberId = payload.absorberInstanceId as string | undefined;
          const absorberSnap = payload.absorberSnapshot as BoardCardInstance | undefined;
          const absorbedCard = payload.absorbedCard as CardDefinition | undefined;
          const absorberInst =
            (absorberId ? findBoardInstance(cur, absorberId)?.instance : undefined) ?? absorberSnap;
          if (!absorberInst || !absorbedCard) break;
          cur = h.onCardAbsorbed({
            state: cur,
            self,
            owner,
            absorberInst,
            absorbedCard,
            api,
          });
          break;
        }
        case 'onAttachedMpEmpty': {
          if (!h.onAttachedMpEmpty || self.attachedMp.length > 0) break;
          cur = h.onAttachedMpEmpty({ state: cur, self, owner, api });
          break;
        }
        case 'onAttachedMpDepleted': {
          if (!h.onAttachedMpDepleted || self.attachedMp.length > 0) break;
          cur = h.onAttachedMpDepleted({ state: cur, self, owner, api });
          break;
        }
        case 'onCardHeadlined': {
          if (!h.onCardHeadlined) break;
          const headlinedInstanceId = String(payload.headlinedInstanceId ?? '');
          const headlinedOwner = (payload.headlinedOwner as PlayerId | undefined) ?? owner;
          if (!headlinedInstanceId) break;
          cur = h.onCardHeadlined({
            state: cur,
            self,
            owner,
            headlinedInstanceId,
            headlinedOwner,
            api,
          });
          break;
        }
        case 'onCardSidelined': {
          if (!h.onCardSidelined) break;
          const sidelinedInstanceId = String(payload.sidelinedInstanceId ?? '');
          const sidelinedCard = payload.sidelinedCard as CardDefinition | undefined;
          const sidelinedOwner = (payload.sidelinedOwner as PlayerId | undefined) ?? owner;
          if (!sidelinedCard) break;
          cur = h.onCardSidelined({
            state: cur,
            self,
            owner,
            sidelinedInstanceId,
            sidelinedCard,
            sidelinedOwner,
            api,
          });
          break;
        }
        case 'onCardUnexhausted': {
          if (!h.onCardUnexhausted || owner !== item.owner) break;
          const targetCard = payload.targetCard as CardDefinition | undefined;
          if (!targetCard) break;
          cur = h.onCardUnexhausted({ state: cur, self, owner, targetCard, api });
          break;
        }
        case 'onSelfExhausted': {
          if (!h.onSelfExhausted) break;
          cur = h.onSelfExhausted({ state: cur, self, owner, api });
          break;
        }
        case 'onCardHeralded': {
          if (!h.onCardHeralded) break;
          const heraldActor = payload.heraldActor as PlayerId | undefined;
          const heraldedCard = payload.heraldedCard as CardDefinition | undefined;
          const toZone = String(payload.toZone ?? 'FIELD');
          if (!heraldedCard) break;
          cur = h.onCardHeralded({
            state: cur,
            self,
            owner,
            heraldActor,
            heraldedCard,
            toZone,
            api,
          });
          break;
        }
        case 'onCardAgedOrReverted': {
          if (!h.onCardAgedOrReverted) break;
          const targetId = payload.targetInstanceId as string | undefined;
          const targetSnap = payload.targetSnapshot as BoardCardInstance | undefined;
          const direction = (payload.direction as 'AGE' | 'REVERT' | undefined) ?? 'AGE';
          const targetInst =
            (targetId ? findBoardInstance(cur, targetId)?.instance : undefined) ?? targetSnap;
          if (!targetInst) break;
          cur = h.onCardAgedOrReverted({
            state: cur,
            self,
            owner,
            targetInst,
            direction,
            api,
          });
          break;
        }
        case 'onControlledCardDestroyed': {
          if (!h.onControlledCardDestroyed) break;
          const destroyedInst = payload.destroyedInst as BoardCardInstance | undefined;
          if (!destroyedInst || owner !== destroyedInst.controller) break;
          cur = h.onControlledCardDestroyed({
            state: cur,
            self,
            owner,
            destroyedInst,
            destroyer: (payload.destroyer as PlayerId | 'SYSTEM' | undefined) ?? 'SYSTEM',
            destroyerInstanceId: payload.destroyerInstanceId as string | undefined,
            reason: String(payload.reason ?? 'destroyed'),
            api,
          });
          break;
        }
        case 'onAnyCardDestroyed': {
          if (!h.onAnyCardDestroyed) break;
          const destroyedInst = payload.destroyedInst as BoardCardInstance | undefined;
          if (!destroyedInst) break;
          cur = h.onAnyCardDestroyed({
            state: cur,
            self,
            owner,
            destroyedInst,
            fieldOwner: payload.fieldOwner as PlayerId | undefined,
            destroyer: (payload.destroyer as PlayerId | 'SYSTEM' | undefined) ?? 'SYSTEM',
            destroyerInstanceId: payload.destroyerInstanceId as string | undefined,
            reason: String(payload.reason ?? 'destroyed'),
            api,
          });
          break;
        }
        case 'onOwnerDestroyedCard': {
          if (!h.onOwnerDestroyedCard || owner !== item.owner) break;
          cur = h.onOwnerDestroyedCard({
            state: cur,
            self,
            owner,
            destroyerInstanceId: payload.destroyerInstanceId as string | undefined,
            api,
          });
          break;
        }
        case 'onLinkedTargetDestroyed': {
          if (!h.onLinkedTargetDestroyed) break;
          const destroyedInst = payload.destroyedInst as BoardCardInstance | undefined;
          const row = (payload.row as BoardRow | undefined) ?? 'back';
          const slotIndex = Number(payload.slotIndex ?? 0);
          if (!destroyedInst) break;
          cur = h.onLinkedTargetDestroyed({
            state: cur,
            self,
            owner,
            destroyedInst,
            row,
            slotIndex,
            api,
          });
          break;
        }
        case 'onCardDiscarded': {
          if (!h.onCardDiscarded) break;
          const discardedCard = payload.discardedCard as CardDefinition | undefined;
          const fromPlayer = (payload.fromPlayer as PlayerId | undefined) ?? owner;
          const fromZone = String(payload.fromZone ?? 'HAND');
          if (!discardedCard) break;
          cur = h.onCardDiscarded({
            state: cur,
            self,
            owner,
            discardedCard,
            fromPlayer,
            fromZone,
            api,
          });
          break;
        }
        case 'onCardBuried': {
          if (!h.onCardBuried) break;
          const buriedCard = payload.buriedCard as CardDefinition | undefined;
          const fromZone = String(payload.fromZone ?? 'HAND');
          const byPlayer = (payload.byPlayer as PlayerId | undefined) ?? owner;
          const sourceInstanceId = (payload.sourceInstanceId as string | null | undefined) ?? null;
          if (!buriedCard) break;
          cur = h.onCardBuried({
            state: cur,
            self,
            owner,
            buriedCard,
            fromZone,
            byPlayer,
            sourceInstanceId,
            api,
          });
          break;
        }
        case 'onCardMoved': {
          if (!h.onCardMoved) break;
          const movedId = payload.movedInstanceId as string | undefined;
          const movedSnap = payload.movedSnapshot as BoardCardInstance | undefined;
          const movedInst =
            (movedId ? findBoardInstance(cur, movedId)?.instance : undefined) ?? movedSnap;
          if (!movedInst) break;
          cur = h.onCardMoved({ state: cur, self, owner, movedInst, api });
          break;
        }
        case 'onCardActivatedEffect': {
          if (!h.onCardActivatedEffect) break;
          const sourceInstanceId = (payload.sourceInstanceId as string | null | undefined) ?? null;
          const actor = (payload.actor as PlayerId | undefined) ?? owner;
          cur = h.onCardActivatedEffect({
            state: cur,
            self,
            owner,
            sourceInstanceId,
            actor,
            api,
          });
          break;
        }
        case 'onPlayerTookDamage': {
          if (!h.onPlayerTookDamage) break;
          const damagedPlayer = (payload.damagedPlayer as PlayerId | undefined) ?? owner;
          const amount = Number(payload.amount ?? 0);
          cur = h.onPlayerTookDamage({
            state: cur,
            self,
            owner,
            damagedPlayer,
            amount,
            api,
          });
          break;
        }
        case 'onOwnerDrewCard': {
          if (!h.onOwnerDrewCard || owner !== item.owner) break;
          const drawnCard = payload.drawnCard as CardDefinition | undefined;
          if (!drawnCard) break;
          cur = h.onOwnerDrewCard({ state: cur, self, owner, drawnCard, api });
          break;
        }
        case 'onOwnerDeckEmptied': {
          if (!h.onOwnerDeckEmptied || owner !== item.owner) break;
          if (cur.players[owner].deck.length !== 0) break;
          cur = h.onOwnerDeckEmptied({ state: cur, self, owner, api });
          break;
        }
      }
    }
    return cur;
  });
}

function executeSingleTriggeredEffect(
  state: MatchState,
  item: QueuedTriggeredEffect,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  if (state.stage === 'GAME_OVER') return state;

  if (item.kind === 'POST_PLAY_RFG') {
    return executePostPlayRemoveFromGame(state, item.instanceId);
  }

  if (item.kind === 'FULL_ROW_DESTROY_AFTER_PLAY') {
    if (!registeredPostPlayLeaveHelpers) return state;
    const canKeepOnBoard =
      hasFactionAccess(state.players[item.controller], 'Chronites', 2, undefined, state);
    void canKeepOnBoard;
    return registeredPostPlayLeaveHelpers.destroyUnplacedBoardCandidate(
      state,
      item.owner,
      item.controller,
      item.card,
      item.row,
      item.reason,
      {
        flippedFromId: item.flippedFromId,
        flippedFromStats: item.flippedFromStats,
      }
    );
  }

  if (item.kind === 'ON_PLAY') {
    const followUps: QueuedTriggeredEffect[] = [];
    if (item.postPlayRemoveFromGame && item.instanceId) {
      followUps.push({ kind: 'POST_PLAY_RFG', instanceId: item.instanceId });
    }
    if (item.fullRowDestroyAfter) {
      followUps.push({
        kind: 'FULL_ROW_DESTROY_AFTER_PLAY',
        card: item.sourceCard,
        ...item.fullRowDestroyAfter,
      });
    }
    let next: MatchState =
      followUps.length > 0
        ? {
            ...state,
            triggeredEffectQueue: [...followUps, ...(state.triggeredEffectQueue ?? [])],
          }
        : state;

    if (item.ops.length === 0 || !registeredEffectOpsRunner) {
      return next;
    }

    if (item.instanceId !== null) {
      const live = findBoardInstance(next, item.instanceId);
      const stillPlayableFace =
        live !== null &&
        !live.instance.effectsDisabled &&
        !live.instance.card.isMpCard &&
        live.instance.card.faceState !== 'VOID' &&
        live.instance.card.faceState !== 'CROWD_MEMBER' &&
        live.instance.card.faceState !== 'DRONE' &&
        live.instance.card.faceState !== 'HUSK' &&
        (!item.requireFrontRow || live.row === 'front');
      if (!stillPlayableFace) {
        return next;
      }
    }

    return registeredEffectOpsRunner(
      next,
      item.ops,
      {
        actor: item.actor,
        sourceCard: item.sourceCard,
        sourceInstanceId: item.instanceId,
      },
      cardCatalog
    );
  }

  return executeWatcherHookItem(state, item);
}

/**
 * Drains queued `(Play)` and triggered `(Auto)` effects strictly FIFO one complete effect at a
 * time whenever no outer card effect, prompt, or Reply Chain is active.
 */
export function drainTriggeredEffectQueue(
  state: MatchState,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = state;
  let safety = 0;
  while (
    (next.triggeredEffectQueue?.length ?? 0) > 0 &&
    !isOuterEffectInProgress(next) &&
    next.stage !== 'GAME_OVER' &&
    safety < 500
  ) {
    safety += 1;
    const [head, ...rest] = next.triggeredEffectQueue!;
    next = { ...next, triggeredEffectQueue: rest };
    next = executeSingleTriggeredEffect(next, head, cardCatalog);
  }
  return next;
}
