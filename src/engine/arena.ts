import {
  findBoardInstance,
  isBoardCardInactive,
  isSlotLocked,
  makeBoardInstance,
  pushEvent,
  removeFromShelterLists,
  updateBoardInstance,
} from './board';
import { getCardHooks, getCardScript } from './cards';
import { hasFactionAccess } from './factionAccess';
import { getEffectiveLoyalty } from './factions';
import type {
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

export function findOrExpandSlot(slots: Array<BoardCardInstance | null>): {
  nextSlots: Array<BoardCardInstance | null>;
  slotIndex: number;
} {
  const openIdx = slots.findIndex((s) => s === null);
  if (openIdx !== -1) {
    return { nextSlots: [...slots], slotIndex: openIdx };
  }
  return { nextSlots: [...slots, null], slotIndex: slots.length };
}

export function notifyCardExhausted(
  state: MatchState,
  instanceId: string,
  api: EngineOpsApi
): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found || isCrowdMember(found.instance)) return state;
  const hook = getCardHooks(found.instance.card)?.onSelfExhausted;
  if (!hook) return state;
  return hook({
    state,
    self: found.instance,
    owner: found.playerId,
    api,
  });
}

export function notifyCardUnexhausted(
  state: MatchState,
  owner: PlayerId,
  targetCard: CardDefinition,
  api: EngineOpsApi
): MatchState {
  let next = state;
  const p = next.players[owner];
  const watchers = [...p.frontSlots, ...p.backSlots].filter(
    (b) => b !== null && !isCrowdMember(b) && Boolean(getCardHooks(b.card)?.onCardUnexhausted)
  );
  for (const w of watchers) {
    const fresh = findBoardInstance(next, w!.instanceId);
    if (!fresh) continue;
    const hook = getCardHooks(fresh.instance.card)?.onCardUnexhausted;
    if (hook) {
      next = hook({
        state: next,
        self: fresh.instance,
        owner,
        targetCard,
        api,
      });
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

  const p0 = next.players[playerId];
  const interceptors = [...p0.frontSlots, ...p0.backSlots].filter(
    (b) =>
      b !== null &&
      !isCrowdMember(b) &&
      !isBoardCardInactive(b) &&
      Boolean(getCardHooks(b.card)?.interceptArenaResourceGain)
  );

  // Run conversion hooks first (Excite/Rile Crowd), then consumption hooks (Crowd-Fueled Fighter)
  // Using two passes ensures converted Cheers/Boos feed into Crowd-Fueled Fighter accurately!
  const sortedInterceptors = [...interceptors].sort((a, b) => {
    const aIsSpell = a!.card.type.toLowerCase().includes('spell') ? 0 : 1;
    const bIsSpell = b!.card.type.toLowerCase().includes('spell') ? 0 : 1;
    return aIsSpell - bIsSpell;
  });

  for (const b of sortedInterceptors) {
    if (curAmount <= 0) break;
    const fresh = findBoardInstance(next, b!.instanceId);
    if (!fresh) continue;
    const hook = getCardHooks(fresh.instance.card)?.interceptArenaResourceGain;
    if (!hook) continue;
    const res = hook({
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
  const { nextSlots, slotIndex } = findOrExpandSlot(p.backSlots);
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
      (b) => b !== null && !isCrowdMember(b) && Boolean(getCardHooks(b.card)?.onCardSidelined)
    );
    for (const w of watchers) {
      const fresh = findBoardInstance(next, w!.instanceId);
      if (!fresh) continue;
      const hook = getCardHooks(fresh.instance.card)?.onCardSidelined;
      if (hook) {
        next = hook({
          state: next,
          self: fresh.instance,
          owner: pid,
          sidelinedInstanceId,
          sidelinedCard,
          sidelinedOwner,
          api,
        });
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

  const { nextSlots: nextBack, slotIndex: destIdx } = findOrExpandSlot(nextBackBase);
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
  const { nextSlots: nextFront, slotIndex: destIdx } = findOrExpandSlot(p.frontSlots);

  const restoredCard: CardDefinition = {
    ...found.instance.card,
    faceState: 'NORMAL',
  };

  const baseAtk = restoredCard.atk !== null ? restoredCard.atk + (restoredCard.permAtkBonus ?? 0) : null;
  const baseHp = restoredCard.hp !== null ? restoredCard.hp + (restoredCard.permHpBonus ?? 0) : null;
  const needsTempHp = baseHp === null;

  const movedInst: BoardCardInstance = {
    ...found.instance,
    card: restoredCard,
    row: 'front',
    slotIndex: destIdx,
    exhausted: options?.unexhausted === false ? found.instance.exhausted : false,
    currentAtk: wasCrowdMember ? baseAtk : found.instance.currentAtk,
    currentHp: wasCrowdMember ? (needsTempHp ? 1 : baseHp) : (found.instance.currentHp ?? 1),
    maxHp: wasCrowdMember ? (needsTempHp ? 1 : baseHp) : (found.instance.maxHp ?? 1),
    currentDur: wasCrowdMember ? restoredCard.dur : found.instance.currentDur,
    customFlags: {
      ...found.instance.customFlags,
      sidelinedOpponentCard: false,
      ...(needsTempHp ? { tempHeadlineHp: true } : {}),
    },
  };
  nextFront[destIdx] = movedInst;

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [owner]: {
        ...p,
        frontSlots: nextFront,
        backSlots: nextBack,
      },
    },
  };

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
      (b) =>
        b !== null &&
        b.instanceId !== movedInst.instanceId &&
        !isCrowdMember(b) &&
        Boolean(getCardHooks(b.card)?.onCardHeadlined)
    );
    for (const w of watchers) {
      const fresh = findBoardInstance(next, w!.instanceId);
      if (!fresh) continue;
      const hook = getCardHooks(fresh.instance.card)?.onCardHeadlined;
      if (hook) {
        next = hook({
          state: next,
          self: fresh.instance,
          owner: pid,
          headlinedInstanceId: movedInst.instanceId,
          headlinedOwner: owner,
          api,
        });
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
  const openFront = p.frontSlots.findIndex((s) => s === null);
  if (openFront === -1) {
    return { state, error: 'No open Front slot available to return this Sidelined card.' };
  }

  const nextBack = [...p.backSlots];
  nextBack[found.slotIndex] = null;
  const nextFront = [...p.frontSlots];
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
  next = pushEvent(
    next,
    playerId,
    'EFFECT',
    `${p.name} exhausted Sidelined ${found.instance.card.name} to return it to Front Slot ${openFront + 1}.`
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
  const nextDiscard = p.discard.filter((_, i) => i !== discardIndex);
  const { nextSlots: nextFront, slotIndex } = findOrExpandSlot(p.frontSlots);

  const clownCard: CardDefinition = {
    ...rawCard,
    isMpCard: false,
    faceState: 'NORMAL',
    type: 'Minion',
    region: 'Front',
    cost: '0',
    atk: 1,
    hp: 1,
    effects: '(Auto): Create a Cheer instead of a Boo when this card leaves the field',
  };

  const inst = makeBoardInstance(
    `inst-${state.nextInstanceSeq}`,
    clownCard,
    playerId,
    'front',
    slotIndex,
    true,
    {
      mimicOriginalCard: rawCard,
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
    ...state,
    nextInstanceSeq: state.nextInstanceSeq + 1,
    players: {
      ...state.players,
      [playerId]: {
        ...p,
        discard: nextDiscard,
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
    hasFactionAccess(p, 'Arena', 0) &&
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
  if (hasFactionAccess(latestP, 'Arena', 0)) {
    const arenaLv = getEffectiveLoyalty(latestP, 'Arena');
    const arenaCap = arenaLv >= 3 ? 3 : 1;
    const arenaFrontIndices: number[] = [];
    latestP.frontSlots.forEach((slot, idx) => {
      if (slot && slot.card.faction === 'Arena' && !slot.customFlags?.ignoreFrontCap) {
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

  // 3. Destroy any Front cards past slot 5 (excluding ignoreFrontCap Clowns)
  const afterFront = next.players[playerId];
  for (let i = afterFront.frontSlots.length - 1; i >= 5; i--) {
    const slot = afterFront.frontSlots[i];
    if (slot && !slot.customFlags?.ignoreFrontCap) {
      next = destroyCard(
        next,
        playerId,
        'front',
        i,
        'SYSTEM',
        'Arena E (Auto) Front 5-slot overflow'
      );
    }
  }

  // Trim trailing null overflow slots back down to 5
  const trimmedP = next.players[playerId];
  const trimToFive = (slots: Array<BoardCardInstance | null>) => {
    const copy = [...slots];
    while (copy.length > 5 && copy[copy.length - 1] === null) {
      copy.pop();
    }
    return copy;
  };
  const trimmedFront = trimToFive(trimmedP.frontSlots);
  const trimmedBack = trimToFive(trimmedP.backSlots);
  if (
    trimmedFront.length !== trimmedP.frontSlots.length ||
    trimmedBack.length !== trimmedP.backSlots.length
  ) {
    next = {
      ...next,
      players: {
        ...next.players,
        [playerId]: {
          ...trimmedP,
          frontSlots: trimmedFront,
          backSlots: trimmedBack,
        },
      },
    };
  }

  return next;
}
