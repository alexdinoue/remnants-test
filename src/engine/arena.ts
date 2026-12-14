import {
  describeUniqueConflict,
  findAllControlledUniqueConflicts,
  findBoardInstance,
  findOrExpandOverflowSlot,
  hasOutsideFieldPlayDiscardTax,
  isBoardCardInactive,
  isSlotLocked,
  makeBoardInstance,
  normalizePlayerBoardSlots,
  payOutsideFieldPlayDiscardTax,
  pushEvent,
  removeFromShelterLists,
  updateBoardInstance,
} from './board';
import { getCardScript, getEffectiveHooksForInstance } from './cards';
import { destroyUnplacedBoardCandidate } from './damage';
import { hasFactionAccess } from './factionAccess';
import {
  doesCardIgnoreSlotLimit,
  doesInstanceIgnoreSlotLimit,
  getRowSlotCapacity,
  instHasFaction,
} from './factions';
import { getStoreCapacityForInstance, openMachineStoreWindow } from './machines';
import type {
  AbsorbedCardEntry,
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  EngineOpsApi,
  MatchState,
  PlayerId,
} from './types';

export function isCrowdMember(inst: BoardCardInstance | null | undefined): boolean {
  return Boolean(inst && inst.card.faceState === 'CROWD_MEMBER');
}

export function isArenaNonSlotBackCard(inst: BoardCardInstance | null | undefined): boolean {
  if (!inst) return false;
  return isCrowdMember(inst) || inst.card.faction === 'Arena';
}

export function findOpenRegularOrOverflowSlot(
  state: MatchState,
  playerId: PlayerId,
  row: BoardRow,
  slotsOverride?: Array<BoardCardInstance | null>
): { nextSlots: Array<BoardCardInstance | null>; slotIndex: number } {
  const p = state.players[playerId];
  const rowCap = getRowSlotCapacity(state, p, row);
  const raw = slotsOverride ?? (row === 'front' ? p.frontSlots : p.backSlots);
  const nextSlots = [...raw];
  while (nextSlots.length < rowCap) {
    nextSlots.push(null);
  }
  for (let i = 0; i < rowCap; i++) {
    if (nextSlots[i] === null && !isSlotLocked(state, playerId, row, i)) {
      return { nextSlots, slotIndex: i };
    }
  }
  return findOrExpandOverflowSlot(state, playerId, row, { slotsOverride: nextSlots });
}

export function notifyCardExhausted(
  state: MatchState,
  instanceId: string,
  api: EngineOpsApi
): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found || isCrowdMember(found.instance) || isBoardCardInactive(found.instance)) return state;
  let next = state;
  for (const h of getEffectiveHooksForInstance(found.instance)) {
    if (h.onSelfExhausted) {
      const latest = findBoardInstance(next, instanceId)?.instance ?? found.instance;
      next = h.onSelfExhausted({
        state: next,
        self: latest,
        owner: latest.controller,
        api,
      });
    }
  }
  return next;
}

export function notifyCardUnexhausted(
  state: MatchState,
  owner: PlayerId,
  targetCard: CardDefinition,
  api: EngineOpsApi
): MatchState {
  let next = state;
  const watchers: BoardCardInstance[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    for (const b of [...next.players[pid].frontSlots, ...next.players[pid].backSlots]) {
      if (
        b !== null &&
        b.controller === owner &&
        !isCrowdMember(b) &&
        !isBoardCardInactive(b) &&
        getEffectiveHooksForInstance(b).some((h) => Boolean(h.onCardUnexhausted))
      ) {
        watchers.push(b);
      }
    }
  }
  for (const w of watchers) {
    const fresh = findBoardInstance(next, w.instanceId);
    if (!fresh || isBoardCardInactive(fresh.instance)) continue;
    for (const h of getEffectiveHooksForInstance(fresh.instance)) {
      if (h.onCardUnexhausted) {
        next = h.onCardUnexhausted({
          state: next,
          self: fresh.instance,
          owner: fresh.instance.controller,
          targetCard,
          api,
        });
      }
    }
  }
  return next;
}

/**
 * Grants Cheers or Boos to `playerId`, honoring board replacement/consumption hooks
 * (e.g. Excite Crowd Boos->Cheers, Rile Crowd Cheers->Boos, Crowd-Fueled Fighter absorption).
 */
export function gainArenaResource(
  state: MatchState,
  playerId: PlayerId,
  kind: 'CHEER' | 'BOO',
  amount: number,
  reason: string | undefined,
  api: EngineOpsApi
): MatchState {
  if (amount <= 0 || state.stage === 'GAME_OVER') return state;

  let next = state;
  let curKind = kind;
  let curAmount = amount;

  const interceptors: BoardCardInstance[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    for (const b of [...next.players[pid].frontSlots, ...next.players[pid].backSlots]) {
      if (
        b !== null &&
        b.controller === playerId &&
        !isCrowdMember(b) &&
        !isBoardCardInactive(b) &&
        getEffectiveHooksForInstance(b).some((h) => Boolean(h.interceptArenaResourceGain))
      ) {
        interceptors.push(b);
      }
    }
  }

  // Run conversion hooks first (Excite/Rile Crowd), then consumption hooks (Crowd-Fueled Fighter)
  // Using two passes ensures converted Cheers/Boos feed into Crowd-Fueled Fighter accurately!
  const sortedInterceptors = [...interceptors].sort((a, b) => {
    const aIsSpell = a.card.type.toLowerCase().includes('spell') ? 0 : 1;
    const bIsSpell = b.card.type.toLowerCase().includes('spell') ? 0 : 1;
    return aIsSpell - bIsSpell;
  });

  for (const b of sortedInterceptors) {
    if (curAmount <= 0) break;
    const fresh = findBoardInstance(next, b.instanceId);
    if (!fresh || isBoardCardInactive(fresh.instance)) continue;
    for (const h of getEffectiveHooksForInstance(fresh.instance)) {
      if (!h.interceptArenaResourceGain || curAmount <= 0) continue;
      const res = h.interceptArenaResourceGain({
        state: next,
        self: fresh.instance,
        owner: playerId,
        kind: curKind,
        amount: curAmount,
        api,
      });
      if (res) {
        next = res.state;
        curKind = res.kind;
        curAmount = res.amount;
      }
    }
  }

  if (curAmount <= 0) return next;

  const p = next.players[playerId];
  const nextCheers =
    curKind === 'CHEER' ? p.resources.arenaCheers + curAmount : p.resources.arenaCheers;
  const nextBoos =
    curKind === 'BOO' ? p.resources.arenaBoos + curAmount : p.resources.arenaBoos;

  next = {
    ...next,
    players: {
      ...next.players,
      [playerId]: {
        ...p,
        gainedCheersThisTurn: p.gainedCheersThisTurn || curKind === 'CHEER',
        resources: {
          ...p.resources,
          arenaCheers: nextCheers,
          arenaBoos: nextBoos,
        },
      },
    },
  };

  return pushEvent(
    next,
    playerId,
    'EFFECT',
    `${p.name} gained +${curAmount} ${curKind === 'CHEER' ? 'Cheer' : 'Boo'}${curAmount > 1 ? 's' : ''}${reason ? ` (${reason})` : ''} (${nextCheers}C / ${nextBoos}B).`
  );
}

/**
 * Sidelines a card from `playerId`'s hand into their Back as a facedown Crowd Member.
 */
export function sidelineFromHand(
  state: MatchState,
  playerId: PlayerId,
  handIndex: number,
  options: { unexhausted?: boolean; reason?: string } | undefined,
  api: EngineOpsApi
): MatchState {
  const p = state.players[playerId];
  if (handIndex < 0 || handIndex >= p.hand.length) return state;

  const rawCard = p.hand[handIndex];
  const nextHand = p.hand.filter((_, i) => i !== handIndex);
  const { nextSlots, slotIndex } = findOrExpandOverflowSlot(state, playerId, 'back');
  const arenaL2 = hasFactionAccess(p, 'Arena', 2, undefined, state);
  const exhausted = options?.unexhausted ? false : !arenaL2;

  const crowdCard: CardDefinition = {
    ...rawCard,
    isMpCard: false,
    faceState: 'CROWD_MEMBER',
    originalOwner: rawCard.originalOwner ?? playerId,
  };

  const inst = makeBoardInstance(
    `inst-${state.nextInstanceSeq}`,
    crowdCard,
    playerId,
    'back',
    slotIndex,
    exhausted,
    {
      currentAtk: null,
      currentHp: null,
      maxHp: null,
      currentDur: null,
    }
  );
  nextSlots[slotIndex] = inst;

  let next: MatchState = {
    ...state,
    nextInstanceSeq: state.nextInstanceSeq + 1,
    players: {
      ...state.players,
      [playerId]: {
        ...p,
        hand: nextHand,
        backSlots: nextSlots,
        sidelinedOrRemovedThisTurn: true,
      },
    },
  };

  next = pushEvent(
    next,
    playerId,
    'EFFECT',
    `${p.name} Sidelined ${rawCard.name} from hand as a Crowd Member (Back #${slotIndex + 1}, ${exhausted ? 'exhausted' : 'unexhausted'}${options?.reason ? ` — ${options.reason}` : ''}).`
  );

  next = fireOnCardSidelinedHooks(next, inst.instanceId, rawCard, playerId, api);
  return next;
}

function fireOnCardSidelinedHooks(
  state: MatchState,
  sidelinedInstanceId: string,
  sidelinedCard: CardDefinition,
  sidelinedOwner: PlayerId,
  api: EngineOpsApi
): MatchState {
  let next = state;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const watchers = [...next.players[pid].frontSlots, ...next.players[pid].backSlots].filter(
      (b): b is BoardCardInstance =>
        b !== null &&
        !isCrowdMember(b) &&
        !isBoardCardInactive(b) &&
        getEffectiveHooksForInstance(b).some((h) => Boolean(h.onCardSidelined))
    );
    for (const w of watchers) {
      const fresh = findBoardInstance(next, w.instanceId);
      if (!fresh || isBoardCardInactive(fresh.instance)) continue;
      for (const h of getEffectiveHooksForInstance(fresh.instance)) {
        if (h.onCardSidelined) {
          next = h.onCardSidelined({
            state: next,
            self: fresh.instance,
            owner: fresh.instance.controller,
            sidelinedInstanceId,
            sidelinedCard,
            sidelinedOwner,
            api,
          });
        }
      }
    }
  }
  return next;
}

/**
 * Sidelines a board card (usually Front -> Back).
 * - On the acting player's own field: flips into a Crowd Member (unless `keepFaceup`).
 * - On an opponent's field: remains faceup & exhausted in opponent's Back, and opponent
 *   may return it to Front during their Group phase by exhausting it.
 */
export function sidelineBoardCard(
  state: MatchState,
  targetInstanceId: string,
  options:
    | {
        unexhausted?: boolean;
        actor?: PlayerId;
        keepFaceup?: boolean;
        reason?: string;
      }
    | undefined,
  api: EngineOpsApi
): MatchState {
  const found = findBoardInstance(state, targetInstanceId);
  if (!found) return state;

  const owner = found.playerId;
  if (isSlotLocked(state, owner, found.row, found.slotIndex)) {
    return pushEvent(
      state,
      owner,
      'EFFECT',
      `Locked slot prevented ${found.instance.card.name} from being Sidelined.`
    );
  }

  const p = state.players[owner];
  const isOpponentTarget = Boolean(options?.actor && options.actor !== owner);
  const becomesCrowdMember = !isOpponentTarget && !options?.keepFaceup;

  // Remove from old slot
  const nextFront = [...p.frontSlots];
  const nextBackBase = [...p.backSlots];
  if (found.row === 'front') {
    nextFront[found.slotIndex] = null;
  } else {
    nextBackBase[found.slotIndex] = null;
  }

  const destIsNonSlot =
    becomesCrowdMember || doesInstanceIgnoreSlotLimit(found.instance, 'back');
  const { nextSlots: nextBack, slotIndex: destIdx } = destIsNonSlot
    ? findOrExpandOverflowSlot(state, owner, 'back', { slotsOverride: nextBackBase })
    : findOpenRegularOrOverflowSlot(state, owner, 'back', nextBackBase);
  const arenaL2 = hasFactionAccess(p, 'Arena', 2, undefined, state);
  const exhausted = isOpponentTarget
    ? true
    : options?.unexhausted
      ? false
      : becomesCrowdMember
        ? !arenaL2
        : true;

  const hadTempHeadlineHp = Boolean(found.instance.customFlags?.tempHeadlineHp);
  const movedInst: BoardCardInstance = {
    ...found.instance,
    row: 'back',
    slotIndex: destIdx,
    exhausted,
    card: becomesCrowdMember
      ? { ...found.instance.card, faceState: 'CROWD_MEMBER' }
      : found.instance.card,
    currentHp: hadTempHeadlineHp ? null : found.instance.currentHp,
    maxHp: hadTempHeadlineHp ? null : found.instance.maxHp,
    customFlags: {
      ...found.instance.customFlags,
      tempHeadlineHp: false,
      ...(isOpponentTarget ? { sidelinedOpponentCard: true } : {}),
    },
  };
  nextBack[destIdx] = movedInst;

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [owner]: {
        ...p,
        frontSlots: nextFront,
        backSlots: nextBack,
        sidelinedOrRemovedThisTurn: true,
      },
    },
  };

  if (options?.actor && options.actor !== owner) {
    next = {
      ...next,
      players: {
        ...next.players,
        [options.actor]: {
          ...next.players[options.actor],
          sidelinedOrRemovedThisTurn: true,
        },
      },
    };
  }

  next = removeFromShelterLists(next, owner, targetInstanceId);
  next = normalizePlayerBoardSlots(next, owner);
  next = pushEvent(
    next,
    owner,
    'EFFECT',
    `Sidelined ${found.instance.card.name} to ${p.name}'s Back #${destIdx + 1}${becomesCrowdMember ? ' (as Crowd Member)' : ' (faceup, exhausted)'}${options?.reason ? ` — ${options.reason}` : ''}.`
  );

  if (exhausted && !found.instance.exhausted && !becomesCrowdMember) {
    next = notifyCardExhausted(next, movedInst.instanceId, api);
  }
  next = fireOnCardSidelinedHooks(next, movedInst.instanceId, found.instance.card, owner, api);
  return next;
}

/**
 * Headlines a Back card to the Front row, unexhausting it, reverting Crowd Member back to
 * its faceup card, granting 1 temporary HP if it has no HP stat, and firing Headline hooks.
 */
export function headlineBoardCard(
  state: MatchState,
  targetInstanceId: string,
  options: { free?: boolean; unexhausted?: boolean; reason?: string } | undefined,
  api: EngineOpsApi,
  runPlayOps?: (state: MatchState, inst: BoardCardInstance) => MatchState
): MatchState {
  const found = findBoardInstance(state, targetInstanceId);
  if (!found || found.row !== 'back') return state;

  const owner = found.playerId;
  if (isSlotLocked(state, owner, found.row, found.slotIndex)) {
    return pushEvent(
      state,
      owner,
      'EFFECT',
      `Locked slot prevented ${found.instance.card.name} from being Headlined.`
    );
  }

  const p = state.players[owner];
  const wasCrowdMember = isCrowdMember(found.instance);
  const wasExhausted = found.instance.exhausted;

  const nextBack = [...p.backSlots];
  nextBack[found.slotIndex] = null;

  let afterBackRemoved: MatchState = {
    ...state,
    players: {
      ...state.players,
      [owner]: {
        ...p,
        backSlots: nextBack,
      },
    },
  };
  afterBackRemoved = normalizePlayerBoardSlots(afterBackRemoved, owner);

  const restoredCard: CardDefinition = {
    ...found.instance.card,
    faceState: 'NORMAL',
  };

  const baseAtk = restoredCard.atk !== null ? restoredCard.atk + (restoredCard.permAtkBonus ?? 0) : null;
  const baseHp = restoredCard.hp !== null ? restoredCard.hp + (restoredCard.permHpBonus ?? 0) : null;
  const needsTempHp = baseHp === null;
  const resolvedExhausted = options?.unexhausted === false ? found.instance.exhausted : false;
  const resolvedCustomFlags: Record<string, boolean> = {
    ...found.instance.customFlags,
    sidelinedOpponentCard: false,
    ...(needsTempHp ? { tempHeadlineHp: true } : {}),
  };

  // Keyword #66 (Unique): flipping a facedown Crowd Member faceup into a Unique card
  // triggers Unique conflict resolution if controller already controls that Unique name.
  if (wasCrowdMember) {
    const uniqueConflicts = findAllControlledUniqueConflicts(
      afterBackRemoved,
      owner,
      restoredCard,
      found.instance.instanceId
    );
    if (uniqueConflicts.length > 0) {
      const trueOwner = found.instance.owner ?? restoredCard.originalOwner ?? owner;
      const lockedConflict = uniqueConflicts.find((c) =>
        isSlotLocked(afterBackRemoved, c.playerId, c.row, c.slotIndex)
      );
      if (lockedConflict) {
        const destroyedIncoming = destroyUnplacedBoardCandidate(
          afterBackRemoved,
          trueOwner,
          owner,
          restoredCard,
          'front',
          `Unique rule conflict (${restoredCard.name})`,
          {
            attachedMp: found.instance.attachedMp,
            absorbedCards: found.instance.absorbedCards,
            customFlags: resolvedCustomFlags,
          }
        );
        return pushEvent(
          destroyedIncoming,
          owner,
          'RESOLVE',
          `Unique rule: existing ${lockedConflict.instance.card.name} is in a locked slot — newly Headlined ${restoredCard.name} was destroyed before (Play) effects.`
        );
      }
      const copy = describeUniqueConflict(restoredCard, uniqueConflicts, 'Headline');
      const baseDirectOp = {
        op: 'UNIQUE_RESOLVE_DIRECT' as const,
        existingInstanceId: uniqueConflicts[0].instance.instanceId,
        existingInstanceIds: uniqueConflicts.map((c) => c.instance.instanceId),
        placementKind: 'HEADLINE' as const,
        owner,
        trueOwner,
        actor: owner,
        card: restoredCard,
        destRow: 'front' as const,
        exhausted: resolvedExhausted,
        wasExhausted,
        attachedMp: found.instance.attachedMp,
        absorbedOnPlay: found.instance.absorbedCards,
        setAtk: baseAtk ?? undefined,
        setHp: needsTempHp ? 1 : (baseHp ?? undefined),
        customFlags: resolvedCustomFlags,
        reason: options?.reason,
      };
      return {
        ...afterBackRemoved,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: owner,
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
          remainingOps: [],
          context: {
            actor: owner,
            sourceCard: restoredCard,
            sourceInstanceId: null,
          },
        },
      };
    }
  }

  const frontIsNonSlot = doesCardIgnoreSlotLimit(restoredCard, 'front', resolvedCustomFlags);
  const { nextSlots: nextFront, slotIndex: destIdx } = frontIsNonSlot
    ? findOrExpandOverflowSlot(afterBackRemoved, owner, 'front')
    : findOpenRegularOrOverflowSlot(afterBackRemoved, owner, 'front');

  const movedInst: BoardCardInstance = {
    ...found.instance,
    card: restoredCard,
    row: 'front',
    slotIndex: destIdx,
    exhausted: resolvedExhausted,
    currentAtk: wasCrowdMember ? baseAtk : found.instance.currentAtk,
    currentHp: wasCrowdMember ? (needsTempHp ? 1 : baseHp) : (found.instance.currentHp ?? 1),
    maxHp: wasCrowdMember ? (needsTempHp ? 1 : baseHp) : (found.instance.maxHp ?? 1),
    currentDur: wasCrowdMember ? restoredCard.dur : found.instance.currentDur,
    customFlags: resolvedCustomFlags,
  };
  nextFront[destIdx] = movedInst;

  const latestP = afterBackRemoved.players[owner];
  let next: MatchState = {
    ...afterBackRemoved,
    players: {
      ...afterBackRemoved.players,
      [owner]: {
        ...latestP,
        frontSlots: nextFront,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, owner);
  if (wasCrowdMember) {
    const liveMoved = findBoardInstance(next, movedInst.instanceId)?.instance ?? movedInst;
    if (!isBoardCardInactive(liveMoved) && getStoreCapacityForInstance(liveMoved) > 0) {
      next = openMachineStoreWindow(next, liveMoved.controller);
    }
  }

  next = pushEvent(
    next,
    owner,
    'EFFECT',
    `Headlined ${restoredCard.name} to ${p.name}'s Front #${destIdx + 1}${wasCrowdMember ? ' (flipped faceup)' : ''}${options?.reason ? ` — ${options.reason}` : ''}.`
  );

  if (wasExhausted && !movedInst.exhausted) {
    next = notifyCardUnexhausted(next, owner, restoredCard, api);
  }

  // Trigger onCardHeadlined hooks across both boards (e.g. Taunting Combatant +1 ATK, Solo Champion auto-Sideline)
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const watchers = [...next.players[pid].frontSlots, ...next.players[pid].backSlots].filter(
      (b): b is BoardCardInstance =>
        b !== null &&
        b.instanceId !== movedInst.instanceId &&
        !isCrowdMember(b) &&
        !isBoardCardInactive(b) &&
        getEffectiveHooksForInstance(b).some((h) => Boolean(h.onCardHeadlined))
    );
    for (const w of watchers) {
      const fresh = findBoardInstance(next, w.instanceId);
      if (!fresh || isBoardCardInactive(fresh.instance)) continue;
      for (const h of getEffectiveHooksForInstance(fresh.instance)) {
        if (h.onCardHeadlined) {
          next = h.onCardHeadlined({
            state: next,
            self: fresh.instance,
            owner: fresh.instance.controller,
            headlinedInstanceId: movedInst.instanceId,
            headlinedOwner: owner,
            api,
          });
        }
      }
    }
  }

  // If a Crowd Member was Headlined and is still in Front, treat it as played (trigger onPlay)
  if (wasCrowdMember && runPlayOps) {
    const stillOnFront = findBoardInstance(next, movedInst.instanceId);
    if (stillOnFront && stillOnFront.row === 'front') {
      const script = getCardScript(stillOnFront.instance.card);
      if (script?.onPlay && script.onPlay.length > 0) {
        next = runPlayOps(next, stillOnFront.instance);
      }
    }
  }

  return next;
}

/**
 * Completes placing a Crowd Member Headlined into Front after Unique conflict resolution
 * confirmed the existing Unique copy left the field.
 */
export function completeHeadlinedUniquePlacement(
  state: MatchState,
  owner: PlayerId,
  trueOwner: PlayerId,
  restoredCard: CardDefinition,
  options: {
    exhausted: boolean;
    wasExhausted?: boolean;
    attachedMp?: CardDefinition[];
    absorbedOnPlay?: AbsorbedCardEntry[];
    setAtk?: number;
    setHp?: number;
    customFlags?: Record<string, boolean>;
    reason?: string;
  },
  api: EngineOpsApi,
  runPlayOps?: (state: MatchState, inst: BoardCardInstance) => MatchState
): MatchState {
  const customFlags = options.customFlags ? { ...options.customFlags } : {};
  const frontIsNonSlot = doesCardIgnoreSlotLimit(restoredCard, 'front', customFlags);
  const { nextSlots: nextFront, slotIndex: destIdx } = frontIsNonSlot
    ? findOrExpandOverflowSlot(state, owner, 'front')
    : findOpenRegularOrOverflowSlot(state, owner, 'front');

  const movedInst = makeBoardInstance(
    `inst-${state.nextInstanceSeq}`,
    restoredCard,
    owner,
    'front',
    destIdx,
    options.exhausted,
    {
      owner: trueOwner,
      controller: owner,
      attachedMp: options.attachedMp ? [...options.attachedMp] : [],
      absorbedCards: options.absorbedOnPlay ? [...options.absorbedOnPlay] : [],
      currentAtk: options.setAtk !== undefined ? options.setAtk : restoredCard.atk,
      currentHp: options.setHp !== undefined ? options.setHp : (restoredCard.hp ?? 1),
      maxHp: options.setHp !== undefined ? options.setHp : (restoredCard.hp ?? 1),
      customFlags,
    }
  );
  nextFront[destIdx] = movedInst;

  const p = state.players[owner];
  let next: MatchState = {
    ...state,
    nextInstanceSeq: state.nextInstanceSeq + 1,
    players: {
      ...state.players,
      [owner]: {
        ...p,
        frontSlots: nextFront,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, owner);
  const liveMoved = findBoardInstance(next, movedInst.instanceId)?.instance ?? movedInst;
  if (!isBoardCardInactive(liveMoved) && getStoreCapacityForInstance(liveMoved) > 0) {
    next = openMachineStoreWindow(next, liveMoved.controller);
  }
  next = pushEvent(
    next,
    owner,
    'EFFECT',
    `Unique rule: replaced existing copy — Headlined ${restoredCard.name} to ${p.name}'s Front #${destIdx + 1} (flipped faceup)${options.reason ? ` — ${options.reason}` : ''}.`
  );

  if (options.wasExhausted && !movedInst.exhausted) {
    next = notifyCardUnexhausted(next, owner, restoredCard, api);
  }

  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const watchers = [...next.players[pid].frontSlots, ...next.players[pid].backSlots].filter(
      (b): b is BoardCardInstance =>
        b !== null &&
        b.instanceId !== movedInst.instanceId &&
        !isCrowdMember(b) &&
        !isBoardCardInactive(b) &&
        getEffectiveHooksForInstance(b).some((h) => Boolean(h.onCardHeadlined))
    );
    for (const w of watchers) {
      const fresh = findBoardInstance(next, w.instanceId);
      if (!fresh || isBoardCardInactive(fresh.instance)) continue;
      for (const h of getEffectiveHooksForInstance(fresh.instance)) {
        if (h.onCardHeadlined) {
          next = h.onCardHeadlined({
            state: next,
            self: fresh.instance,
            owner: fresh.instance.controller,
            headlinedInstanceId: movedInst.instanceId,
            headlinedOwner: owner,
            api,
          });
        }
      }
    }
  }

  if (runPlayOps) {
    const stillOnFront = findBoardInstance(next, movedInst.instanceId);
    if (stillOnFront && stillOnFront.row === 'front') {
      const script = getCardScript(stillOnFront.instance.card);
      if (script?.onPlay && script.onPlay.length > 0 && !next.pendingPrompt) {
        next = runPlayOps(next, stillOnFront.instance);
      }
    }
  }

  return next;
}

/**
 * Exhausts a Crowd Member to generate 1 Cheer or 1 Boo (Repliable, ignores Speed Floor per ARR02).
 */
export function exhaustCrowdMember(
  state: MatchState,
  playerId: PlayerId,
  instanceId: string,
  resource: 'CHEER' | 'BOO',
  api: EngineOpsApi
): { state: MatchState; error: string | null } {
  const found = findBoardInstance(state, instanceId);
  if (!found || found.playerId !== playerId) {
    return { state, error: 'You can only exhaust your own Crowd Members.' };
  }
  if (!isCrowdMember(found.instance)) {
    return { state, error: `${found.instance.card.name} is not a Crowd Member.` };
  }
  if (found.instance.exhausted) {
    return { state, error: 'This Crowd Member is already exhausted.' };
  }

  let next = updateBoardInstance(state, instanceId, (inst) => ({
    ...inst,
    exhausted: true,
  }));
  next = gainArenaResource(next, playerId, resource, 1, 'Crowd Member (Exh)', api);
  return { state: next, error: null };
}

/**
 * Returns a faceup Sidelined Front card in Back back to an open Front slot during Group phase
 * by exhausting it (ARR02 Sideline opponent rule).
 */
export function returnSidelinedOpponentCard(
  state: MatchState,
  playerId: PlayerId,
  instanceId: string
): { state: MatchState; error: string | null } {
  if (state.phase !== 'G' || state.activePlayer !== playerId || state.replyChain.active) {
    return {
      state,
      error: 'Sidelined cards can only return to the Front during your open Group (G) phase.',
    };
  }
  const found = findBoardInstance(state, instanceId);
  if (!found || found.playerId !== playerId || found.row !== 'back') {
    return { state, error: 'Selected Sidelined card is not in your Back row.' };
  }
  if (!found.instance.customFlags?.sidelinedOpponentCard) {
    return { state, error: `${found.instance.card.name} is not a faceup Sidelined card.` };
  }
  if (found.instance.exhausted) {
    return { state, error: `${found.instance.card.name} must be unexhausted to exhaust and return to Front.` };
  }
  const p = state.players[playerId];
  const frontCap = getRowSlotCapacity(state, p, 'front');
  const isNonSlot = doesInstanceIgnoreSlotLimit(found.instance, 'front');

  let nextFront: Array<BoardCardInstance | null>;
  let openFront = -1;
  if (isNonSlot) {
    const ov = findOrExpandOverflowSlot(state, playerId, 'front');
    nextFront = ov.nextSlots;
    openFront = ov.slotIndex;
  } else {
    for (let i = 0; i < frontCap; i++) {
      if ((p.frontSlots[i] ?? null) === null && !isSlotLocked(state, playerId, 'front', i)) {
        openFront = i;
        break;
      }
    }
    if (openFront === -1) {
      return { state, error: 'No open Front slot available to return this Sidelined card.' };
    }
    nextFront = [...p.frontSlots];
    while (nextFront.length < frontCap) {
      nextFront.push(null);
    }
  }

  const nextBack = [...p.backSlots];
  nextBack[found.slotIndex] = null;
  nextFront[openFront] = {
    ...found.instance,
    row: 'front',
    slotIndex: openFront,
    exhausted: true,
    customFlags: { ...found.instance.customFlags, sidelinedOpponentCard: false },
  };

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [playerId]: {
        ...p,
        frontSlots: nextFront,
        backSlots: nextBack,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, playerId);
  const liveReturned = findBoardInstance(next, found.instance.instanceId)?.instance;
  const finalSlot = liveReturned?.slotIndex ?? openFront;
  next = pushEvent(
    next,
    playerId,
    'EFFECT',
    `${p.name} exhausted Sidelined ${found.instance.card.name} to return it to Front Slot ${finalSlot + 1}.`
  );
  return { state: next, error: null };
}

/**
 * Plays a card from `playerId`'s discard as an exhausted 1/1 Clown Minion in Front
 * (ignoring Front slot restrictions, creating a Cheer instead of Boo when leaving field).
 */
export function playCardAsClownFromDiscard(
  state: MatchState,
  playerId: PlayerId,
  discardIndex: number
): MatchState {
  const p = state.players[playerId];
  if (discardIndex < 0 || discardIndex >= p.discard.length) return state;

  const rawCard = p.discard[discardIndex];
  if (rawCard.faceState === 'VOID') return state;
  if (hasOutsideFieldPlayDiscardTax(state, playerId) && p.hand.length === 0) {
    return pushEvent(
      state,
      playerId,
      'INFO',
      `${p.name} has no cards in hand to discard — could not play ${rawCard.name} from discard as a Clown.`
    );
  }
  const nextDiscard = p.discard.filter((_, i) => i !== discardIndex);
  const afterPop: MatchState = {
    ...state,
    players: {
      ...state.players,
      [playerId]: { ...p, discard: nextDiscard },
    },
  };
  const taxPaid = payOutsideFieldPlayDiscardTax(afterPop, playerId, 'play as Clown');
  if (!taxPaid.paid) return state;
  const taxedState = taxPaid.state;
  const taxedP = taxedState.players[playerId];
  const { nextSlots: nextFront, slotIndex } = findOrExpandOverflowSlot(taxedState, playerId, 'front');

  const underlyingFace: CardDefinition = rawCard.originalFace
    ? {
        ...rawCard.originalFace,
        originalOwner:
          rawCard.originalOwner ?? rawCard.originalFace.originalOwner ?? playerId,
      }
    : {
        ...rawCard,
        originalOwner: rawCard.originalOwner ?? playerId,
      };

  const clownCard: CardDefinition = {
    ...underlyingFace,
    name: 'Clown',
    originalFace: underlyingFace,
    originalOwner: underlyingFace.originalOwner ?? playerId,
    isMpCard: false,
    faceState: 'NORMAL',
    faction: 'Arena',
    loyaltyLevel: 0,
    type: 'Minion',
    region: 'Front',
    cost: '0',
    atk: 1,
    hp: 1,
    spd: null,
    dur: null,
    effects: '(Auto): Create a Cheer instead of a Boo when this card leaves the field',
  };

  const inst = makeBoardInstance(
    `inst-${taxedState.nextInstanceSeq}`,
    clownCard,
    playerId,
    'front',
    slotIndex,
    true,
    {
      owner: clownCard.originalOwner ?? playerId,
      customFlags: {
        isClownToken: true,
        isClown: true,
        ignoreFrontCap: true,
        cheerInsteadOfBooOnLeave: true,
      },
    }
  );
  nextFront[slotIndex] = inst;

  const next: MatchState = {
    ...taxedState,
    nextInstanceSeq: taxedState.nextInstanceSeq + 1,
    players: {
      ...taxedState.players,
      [playerId]: {
        ...taxedP,
        frontSlots: nextFront,
      },
    },
  };

  return pushEvent(
    next,
    playerId,
    'EFFECT',
    `${p.name} sent in ${rawCard.name} as a 1/1 Clown in Front #${slotIndex + 1} (exhausted, ignores Front cap).`
  );
}

/**
 * End-phase Arena cleanup (ARR01 E Auto):
 * 1. Destroy all unused Cheers & Boos.
 * 2. Destroy any Headlined/Sidelined cards beyond slot limits (Arena Front cap 1 or 3,
 *    or standard 5 Front / 5 non-Arena Back slots).
 */
export function cleanupArenaEndPhase(
  state: MatchState,
  playerId: PlayerId,
  destroyCard: (
    state: MatchState,
    owner: PlayerId,
    row: BoardRow,
    slotIndex: number,
    destroyer: PlayerId | 'SYSTEM',
    reason: string
  ) => MatchState
): MatchState {
  let next = state;
  const p = next.players[playerId];

  // 1. Clear unused Cheers & Boos
  if (
    hasFactionAccess(p, 'Arena', 0, undefined, next) &&
    (p.resources.arenaCheers > 0 || p.resources.arenaBoos > 0)
  ) {
    next = {
      ...next,
      players: {
        ...next.players,
        [playerId]: {
          ...p,
          resources: {
            ...p.resources,
            arenaCheers: 0,
            arenaBoos: 0,
          },
        },
      },
    };
    next = pushEvent(
      next,
      playerId,
      'INFO',
      `Arena E (Auto): Cleared unused Cheers/Boos for ${p.name}.`
    );
  }

  // 2. Enforce Arena Front cap (1 at LR0-L2, 3 at L3-L4) for excess Headlined Arena Front cards
  const latestP = next.players[playerId];
  if (hasFactionAccess(latestP, 'Arena', 0, undefined, next)) {
    const arenaCap = hasFactionAccess(latestP, 'Arena', 3, undefined, next) ? 3 : 1;
    const arenaFrontIndices: number[] = [];
    latestP.frontSlots.forEach((slot, idx) => {
      if (
        slot &&
        !isBoardCardInactive(slot) &&
        instHasFaction(slot, 'Arena') &&
        !doesInstanceIgnoreSlotLimit(slot, 'front')
      ) {
        arenaFrontIndices.push(idx);
      }
    });
    if (arenaFrontIndices.length > arenaCap) {
      const excess = arenaFrontIndices.slice(arenaCap).reverse();
      for (const idx of excess) {
        next = destroyCard(
          next,
          playerId,
          'front',
          idx,
          'SYSTEM',
          `Arena E (Auto) Front cap (${arenaCap}) overflow`
        );
      }
    }
  }

  // 3. Destroy any temporary Front/Back overflow cards past rowCap (preserving non-slot cards)
  const frontCap = getRowSlotCapacity(next, next.players[playerId], 'front');
  for (let i = next.players[playerId].frontSlots.length - 1; i >= frontCap; i--) {
    const curSlots = next.players[playerId].frontSlots;
    if (i >= curSlots.length) continue;
    const slot = curSlots[i];
    if (slot && !doesInstanceIgnoreSlotLimit(slot, 'front')) {
      next = destroyCard(
        next,
        playerId,
        'front',
        i,
        'SYSTEM',
        `Arena E (Auto) Front ${frontCap}-slot overflow`
      );
    }
  }

  const backCap = getRowSlotCapacity(next, next.players[playerId], 'back');
  for (let i = next.players[playerId].backSlots.length - 1; i >= backCap; i--) {
    const curSlots = next.players[playerId].backSlots;
    if (i >= curSlots.length) continue;
    const slot = curSlots[i];
    if (slot && !doesInstanceIgnoreSlotLimit(slot, 'back')) {
      next = destroyCard(
        next,
        playerId,
        'back',
        i,
        'SYSTEM',
        `Arena E (Auto) Back ${backCap}-slot overflow`
      );
    }
  }

  // 4. Trim trailing null overflow slots back down to current rowCap
  next = normalizePlayerBoardSlots(next, playerId);

  return next;
}
