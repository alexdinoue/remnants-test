import {
  PHASE_LABELS,
  drawCardsForPlayer,
  findBoardInstance,
  findOrExpandOverflowSlot,
  getCardAverageCost,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  isBoardCardInactive,
  isSlotLocked,
  makeBoardInstance,
  normalizePlayerBoardSlots,
  orphanCardsForPlayer,
  otherPlayer,
  pushEvent,
  revertCardToOriginalFace,
  sendCardToDiscard,
  updateBoardInstance,
} from './board';
import { getCardScript, getEffectiveHooksForInstance } from './cards';
import { getAttackLegality } from './combat';
import { computeCardAverageCost, validateLoyalty } from './factions';
import {
  applyChosenDrainSources,
  buildHandCostCandidates,
  collectDrainSourceCandidates,
  drainAttachedMp,
  getReserveMpForPlayer,
} from './costs';
import {
  applyDamageToBoardCard,
  applyDamageToPlayer,
  checkAttachedMpEmptyHook,
  convertBoardCardToMp,
  destroyBoardCard,
  getEngineOpsApi,
  obliterateBoardCard,
  releaseBanishedUnder,
} from './damage';
import { shuffleCards } from './decks';
import { collectTargetCandidates, describeEffectOp } from './effects';
import { hasFactionAccess } from './factionAccess';
import { getStoreCapacityForInstance, openMachineStoreWindow } from './machines';
import { enqueueOrDrainTriggeredEffects } from './triggerQueue';
import {
  computePayDiscountForCard,
  doesCardIgnoreSlotLimit,
  doesCardMatchPayFilter,
  getEffectiveSpdInState,
  getRowSlotCapacity,
  isMinionCard,
  parseKingdomLevelCost,
} from './factions';
import type {
  BoardRow,
  CardDefinition,
  CostChoiceContinuation,
  EffectContext,
  EffectOp,
  MatchState,
  PlayerId,
  PromptCandidate,
  StackItem,
  TargetFilter,
  TargetRef,
} from './types';

import { runEffectOps } from './effectRunner';

export function promptZoneSelection(
  state: MatchState,
  op: EffectOp,
  remainingOps: EffectOp[],
  context: EffectContext,
  candidates: PromptCandidate[],
  emptyMessage: string,
  options?: { player?: PlayerId; minTargets?: number; maxTargets?: number; title?: string; description?: string }
): { paused: true; state: MatchState } | { paused: false; state: MatchState } {
  if (candidates.length === 0) {
    return {
      paused: false,
      state: pushEvent(state, context.actor, 'EFFECT', `${context.sourceCard.name}: ${emptyMessage}`),
    };
  }
  const meta = describeEffectOp(op, context.sourceCard.name);
  return {
    paused: true,
    state: {
      ...state,
      pendingPrompt: {
        kind: 'CHOOSE_TARGETS',
        player: options?.player ?? context.actor,
        title: options?.title ?? meta.title,
        description: options?.description ?? meta.description,
        minTargets: options?.minTargets ?? 1,
        maxTargets: Math.min(options?.maxTargets ?? 1, candidates.length),
        candidates,
        activeOp: op,
        remainingOps,
        context,
      },
    },
  };
}

/**
 * Helper to enqueue an attack onto the Reply Chain without importing stack.ts.
 */
export function enqueueAttackOnChain(
  state: MatchState,
  attackerOwner: PlayerId,
  attackerInstanceId: string,
  targetPlayer: PlayerId,
  targetInstanceId: string | null
): MatchState {
  const foundAttacker = findBoardInstance(state, attackerInstanceId);
  if (!foundAttacker) return state;
  const actorState = state.players[attackerOwner];
  const spd = getEffectiveSpdInState(state, foundAttacker.instance.card, attackerOwner, foundAttacker.instance);
  const newFloor = state.replyChain.active
    ? Math.max(state.replyChain.speedFloor, spd)
    : spd;
  const targetName =
    targetInstanceId === null
      ? state.players[targetPlayer].name
      : findBoardInstance(state, targetInstanceId)?.instance.card.name ?? 'Target';

  const fieldOwnerState = state.players[foundAttacker.playerId];
  const actorSlots =
    foundAttacker.row === 'front' ? [...fieldOwnerState.frontSlots] : [...fieldOwnerState.backSlots];
  actorSlots[foundAttacker.slotIndex] = { ...foundAttacker.instance, exhausted: true };

  const stackItem: StackItem = {
    kind: 'DECLARE_ATTACK',
    id: `stack-${state.nextEventSeq}`,
    actor: attackerOwner,
    attackerInstanceId,
    attackerName: foundAttacker.instance.card.name,
    targetPlayer,
    targetInstanceId,
    targetName,
    spd,
  };

  const nextPriority = state.replyChain.active ? otherPlayer(attackerOwner) : attackerOwner;
  const next: MatchState = {
    ...state,
    lastError: null,
    priorityPlayer: nextPriority,
    players: {
      ...state.players,
      [foundAttacker.playerId]: {
        ...fieldOwnerState,
        frontSlots: foundAttacker.row === 'front' ? actorSlots : fieldOwnerState.frontSlots,
        backSlots: foundAttacker.row === 'back' ? actorSlots : fieldOwnerState.backSlots,
      },
    },
    replyChain: {
      active: true,
      speedFloor: newFloor,
      items: [...state.replyChain.items, stackItem],
      passedBy: [],
    },
  };

  return pushEvent(
    next,
    attackerOwner,
    'COMBAT',
    `${actorState.name} exhausted ${foundAttacker.instance.card.name} to attack ${targetName} (SPD ${spd}, Speed Floor ${newFloor}). ${next.players[next.priorityPlayer].name} has Reply priority.`
  );
}

/**
 * Completes Mimic's transformation after the player attaches X-1 MP from hand.
 */
export function completeMimicTransform(
  state: MatchState,
  sourceInstanceId: string,
  targetInstanceId: string,
  mpHandIndices: number[]
): MatchState {
  const srcFound = findBoardInstance(state, sourceInstanceId);
  const tgtFound = findBoardInstance(state, targetInstanceId);
  if (!srcFound || !tgtFound) return state;

  const owner = srcFound.playerId;
  const ownerState = state.players[owner];
  const frontCap = getRowSlotCapacity(state, ownerState, 'front');
  const targetIgnoresLimit = doesCardIgnoreSlotLimit(tgtFound.instance.card, 'front');

  let openFrontIdx = -1;
  let nextFront = [...ownerState.frontSlots];
  if (targetIgnoresLimit) {
    const ov = findOrExpandOverflowSlot(state, owner, 'front');
    nextFront = ov.nextSlots;
    openFrontIdx = ov.slotIndex;
  } else {
    for (let i = 0; i < frontCap; i++) {
      if ((ownerState.frontSlots[i] ?? null) === null && !isSlotLocked(state, owner, 'front', i)) {
        openFrontIdx = i;
        break;
      }
    }
    if (openFrontIdx === -1) {
      return pushEvent(
        state,
        owner,
        'ERROR',
        `${srcFound.instance.card.name}: no open unlocked Front slot to move into.`
      );
    }
    while (nextFront.length <= openFrontIdx) {
      nextFront.push(null);
    }
  }

  const removeSet = new Set(mpHandIndices);
  const attachedFromHand = mpHandIndices
    .filter((idx) => idx >= 0 && idx < ownerState.hand.length)
    .map((idx) => ({ ...ownerState.hand[idx], isMpCard: true }));
  const nextHand = ownerState.hand.filter((_, idx) => !removeSet.has(idx));

  const targetEffectiveAtk = getEffectiveBoardAtk(state, tgtFound.playerId, tgtFound.instance);
  const targetEffectiveHp = getEffectiveBoardHp(tgtFound.instance);
  const originalCard = srcFound.instance.mimicOriginalCard ?? srcFound.instance.card;

  const transformedInst = {
    ...srcFound.instance,
    card: { ...tgtFound.instance.card },
    row: 'front' as const,
    slotIndex: openFrontIdx,
    currentAtk: targetEffectiveAtk,
    currentHp: targetEffectiveHp,
    maxHp: targetEffectiveHp,
    currentDur: tgtFound.instance.currentDur,
    tempAtkRestore: null,
    tempAtkDeltaUntilEot: 0,
    tempAtkDeltaUntilCombatEnd: 0,
    attachedMp: [...srcFound.instance.attachedMp, ...attachedFromHand],
    mimicOriginalCard: originalCard,
  };

  const nextBack = [...ownerState.backSlots];
  if (srcFound.row === 'back') {
    nextBack[srcFound.slotIndex] = null;
  } else {
    nextFront[srcFound.slotIndex] = null;
  }
  nextFront[openFrontIdx] = transformedInst;

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [owner]: {
        ...ownerState,
        hand: nextHand,
        frontSlots: nextFront,
        backSlots: nextBack,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, owner);
  const liveTransformed = findBoardInstance(next, transformedInst.instanceId)?.instance ?? transformedInst;
  next = pushEvent(
    next,
    owner,
    'EFFECT',
    `${originalCard.name} attached ${attachedFromHand.length} MP, moved to Front Slot ${liveTransformed.slotIndex + 1}, and transformed into a copy of ${tgtFound.instance.card.name} (${targetEffectiveAtk ?? '—'}/${targetEffectiveHp ?? '—'})!`
  );
  return next;
}

/**
 * Completes Puppeted Golem's OPT damage prevention after discarding X hand cards.
 */
export function completePuppetedGolemDiscard(
  state: MatchState,
  sourceInstanceId: string,
  amount: number,
  sourceLabel: string,
  handIndices: number[]
): MatchState {
  const found = findBoardInstance(state, sourceInstanceId);
  if (!found) return state;
  const owner = found.playerId;
  const p = state.players[owner];
  const removeSet = new Set(handIndices);
  const discarded = handIndices
    .filter((i) => i >= 0 && i < p.hand.length)
    .map((i) => p.hand[i]);
  const atkBonus = amount + 1;

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [owner]: {
        ...p,
        hand: p.hand.filter((_, i) => !removeSet.has(i)),
      },
    },
  };
  for (const dc of discarded) {
    next = sendCardToDiscard(next, owner, dc, { fromHand: true });
  }
  next = updateBoardInstance(next, sourceInstanceId, (inst) => ({
    ...inst,
    damagePreventOptUsedThisTurn: true,
    tempAtkDeltaUntilEot: inst.tempAtkDeltaUntilEot + atkBonus,
  }));
  return pushEvent(
    next,
    owner,
    'EFFECT',
    `${found.instance.card.name} (Auto): discarded ${discarded.length} card(s) to prevent ${amount} damage from ${sourceLabel} and gained +${atkBonus} ATK until End of Turn!`
  );
}

/**
 * Completes Reckless Caster C (Use) after obliterating X MP from hand/discard.
 */
export function completeRecklessCasterObliterate(
  state: MatchState,
  sourceInstanceId: string,
  selectedRefs: TargetRef[]
): MatchState {
  const found = findBoardInstance(state, sourceInstanceId);
  if (!found) return state;
  const actor = found.playerId;
  const handIndicesToRemove: number[] = [];
  const discardIndicesToRemove: number[] = [];

  for (const ref of selectedRefs) {
    if (ref.kind !== 'MP_ZONE_CARD') continue;
    if (ref.zone === 'HAND') handIndicesToRemove.push(ref.index);
    else discardIndicesToRemove.push(ref.index);
  }

  const p = state.players[actor];
  const obCards: CardDefinition[] = [];
  const handSet = new Set(handIndicesToRemove);
  const discSet = new Set(discardIndicesToRemove);

  const obByOwner: Record<PlayerId, CardDefinition[]> = { P1: [], P2: [] };
  p.hand.forEach((c, idx) => {
    if (handSet.has(idx)) {
      const trueOwner = c.originalOwner ?? actor;
      const rev = revertCardToOriginalFace({ ...c, originalOwner: trueOwner });
      obCards.push(rev);
      obByOwner[trueOwner].push(rev);
    }
  });
  p.discard.forEach((c, idx) => {
    if (discSet.has(idx)) {
      const trueOwner = c.originalOwner ?? actor;
      const rev = revertCardToOriginalFace({ ...c, originalOwner: trueOwner });
      obCards.push(rev);
      obByOwner[trueOwner].push(rev);
    }
  });

  const x = obCards.length;
  if (x === 0) return state;

  const otherId = otherPlayer(actor);
  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [actor]: {
        ...p,
        hand: p.hand.filter((_, idx) => !handSet.has(idx)),
        discard: p.discard.filter((_, idx) => !discSet.has(idx)),
        oblivion: [...obByOwner[actor].reverse(), ...p.oblivion],
      },
      ...(obByOwner[otherId].length > 0
        ? {
            [otherId]: {
              ...state.players[otherId],
              oblivion: [...obByOwner[otherId].reverse(), ...state.players[otherId].oblivion],
            },
          }
        : {}),
    },
  };
  next = pushEvent(
    next,
    actor,
    'EFFECT',
    `${found.instance.card.name}: obliterated ${x} MP from hand/discard (can obliterate field card with average cost <= ${x - 1}).`
  );

  const maxAvgCost = x - 1;
  const context: EffectContext = {
    actor,
    sourceCard: found.instance.card,
    sourceInstanceId,
  };
  const allBoardCands = collectTargetCandidates(next, 'ANY_BOARD_CARD', context, {
    isDamageEffect: false,
  });
  const eligibleCands = allBoardCands.filter((c) => {
    if (c.ref.kind !== 'BOARD_CARD') return false;
    const f = findBoardInstance(next, c.ref.instanceId);
    if (!f) return false;
    const targetZalTax = validateLoyalty(next.players[f.instance.controller].loyalty).zalTax;
    return computeCardAverageCost(f.instance.card, targetZalTax) <= maxAvgCost;
  });

  const op: EffectOp = { op: 'OBLITERATE_TARGET', filter: 'ANY_BOARD_CARD' };
  const prompted = promptZoneSelection(
    next,
    op,
    [],
    context,
    eligibleCands,
    `no field cards with average cost <= ${maxAvgCost}.`,
    {
      title: `${found.instance.card.name} — Obliterate Field Card (Avg Cost <= ${maxAvgCost})`,
      description: `Choose a card on the field with average cost <= ${maxAvgCost} to obliterate.`,
    }
  );
  return prompted.state;
}

/**
 * Checks if a single chosen BOARD_CARD target has an onTargetedByEffect hook (e.g. Noble redirect).
 * Returns the redirected/prompted MatchState if intercepted, or null if targeting proceeds normally.
 */
export function checkTargetInterceptHooks(
  state: MatchState,
  activeOp: EffectOp,
  refs: TargetRef[],
  remainingOps: EffectOp[],
  context: EffectContext,
  promptCandidates: PromptCandidate[]
): MatchState | null {
  if (refs.length === 0) return null;
  if (
    activeOp.op === 'SHELTER_TARGETS' ||
    activeOp.op === 'LINK_PROTECT_TARGET' ||
    activeOp.op === 'NOBLE_REDIRECT_EFFECT' ||
    activeOp.op === 'NOBLE_REDIRECT_ATTACK' ||
    activeOp.op === 'MANA_LEECH_ATTACH_STOLEN'
  ) {
    return null;
  }

  // Single-target direct onTargetedByEffect hooks (e.g. Noble interactive redirect)
  if (refs.length === 1 && refs[0].kind === 'BOARD_CARD') {
    const targetId = refs[0].instanceId;
    const found = findBoardInstance(state, targetId);
    if (!found) return null;
    const hasOtherLegalTarget = promptCandidates.some(
      (c) => !(c.ref.kind === 'BOARD_CARD' && c.ref.instanceId === targetId)
    );
    for (const h of getEffectiveHooksForInstance(found.instance)) {
      if (!h.onTargetedByEffect) continue;
      const intercepted = h.onTargetedByEffect({
        state,
        self: found.instance,
        owner: found.instance.controller,
        activeOp,
        remainingOps,
        originalContext: context,
        hasOtherLegalTarget,
      });
      if (intercepted) return intercepted;
    }
  }

  // Check onAllyTargetedByEffect hooks across all targeted BOARD_CARD refs (supports both single and multi-target ops)
  const api = getEngineOpsApi();
  for (let i = 0; i < refs.length; i++) {
    const ref = refs[i];
    if (ref.kind !== 'BOARD_CARD') continue;
    const targetId = ref.instanceId;
    const found = findBoardInstance(state, targetId);
    if (!found) continue;
    const otherRefs = refs.filter((_, idx) => idx !== i);
    const hasOtherLegalTarget = promptCandidates.some(
      (c) => !(c.ref.kind === 'BOARD_CARD' && c.ref.instanceId === targetId)
    );
    const targetController = found.instance.controller;
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const bp = state.players[pid];
      for (const ally of [...bp.frontSlots, ...bp.backSlots]) {
        if (
          !ally ||
          ally.instanceId === targetId ||
          ally.controller !== targetController ||
          isBoardCardInactive(ally)
        ) {
          continue;
        }
        for (const h of getEffectiveHooksForInstance(ally)) {
          if (!h.onAllyTargetedByEffect) continue;
          const intercepted = h.onAllyTargetedByEffect({
            state,
            self: ally,
            owner: ally.controller,
            targetInst: found.instance,
            activeOp,
            remainingOps,
            originalContext: context,
            hasOtherLegalTarget,
            otherRefs,
            api,
          });
          if (intercepted) return intercepted;
        }
      }
    }
  }
  return null;
}

export function replayBoardCardInstance(
  state: MatchState,
  found: NonNullable<ReturnType<typeof findBoardInstance>>,
  actor: PlayerId,
  sourceCardName: string,
  skipPlayTrigger: boolean,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  if (isSlotLocked(state, found.playerId, found.row, found.slotIndex)) {
    return pushEvent(
      state,
      actor,
      'EFFECT',
      `${sourceCardName}: ${found.instance.card.name} cannot leave its locked slot.`
    );
  }
  let next = state;
  const boardOwner = found.playerId;
  const controller = found.instance.controller;
  const api = getEngineOpsApi();
  for (const h of getEffectiveHooksForInstance(found.instance)) {
    if (h.onBeforeLeaveField) {
      const latestSelf = findBoardInstance(next, found.instance.instanceId)?.instance ?? found.instance;
      next = h.onBeforeLeaveField({
        state: next,
        self: latestSelf,
        owner: latestSelf.controller,
        reason: `${sourceCardName} replayed`,
        api,
      });
    }
  }
  const latestFound = findBoardInstance(next, found.instance.instanceId);
  if (!latestFound) return next;
  const p = next.players[boardOwner];
  const baseCard = latestFound.instance.mimicOriginalCard ?? latestFound.instance.card;
  const trueOwner = baseCard.originalOwner ?? latestFound.instance.owner ?? controller;
  const prevFlags = latestFound.instance.customFlags;
  const customFlags: Record<string, boolean> = {
    ...(baseCard.faceState === 'DRONE' || prevFlags?.ignoreFrontCap ? { ignoreFrontCap: true } : {}),
    ...(prevFlags?.isClownToken
      ? {
          isClownToken: true,
          isClown: true,
          ignoreFrontCap: true,
          cheerInsteadOfBooOnLeave: true,
        }
      : {}),
    ...(prevFlags?.isPurityToken ? { isPurityToken: true } : {}),
    ...(prevFlags?.isBarracksToken ? { isBarracksToken: true } : {}),
  };
  const ignoresLimit = doesCardIgnoreSlotLimit(baseCard, latestFound.row, customFlags);
  const rowCap = getRowSlotCapacity(next, p, latestFound.row);
  const droneL3Unexhausted =
    baseCard.faceState === 'DRONE' &&
    hasFactionAccess(next.players[controller], 'Machines', 3, undefined, next);

  let slots = latestFound.row === 'front' ? [...p.frontSlots] : [...p.backSlots];
  let destSlotIdx = latestFound.slotIndex;
  if (ignoresLimit && destSlotIdx < rowCap) {
    slots[latestFound.slotIndex] = null;
    const ov = findOrExpandOverflowSlot(next, boardOwner, latestFound.row, {
      slotsOverride: slots,
    });
    slots = ov.nextSlots;
    destSlotIdx = ov.slotIndex;
  }

  const freshInst = makeBoardInstance(
    `inst-${next.nextInstanceSeq}`,
    baseCard,
    controller,
    latestFound.row,
    destSlotIdx,
    isMinionCard(baseCard) && !droneL3Unexhausted,
    {
      owner: trueOwner,
      effectsDisabled: Boolean(prevFlags?.isPurityToken || prevFlags?.isBarracksToken),
      customFlags,
      absorbedCards: [...(latestFound.instance.absorbedCards ?? [])],
      attachedActiveCards: [...(latestFound.instance.attachedActiveCards ?? [])],
    }
  );
  slots[destSlotIdx] = freshInst;
  next = {
    ...next,
    nextInstanceSeq: next.nextInstanceSeq + 1,
    players: {
      ...next.players,
      [boardOwner]: {
        ...p,
        frontSlots: latestFound.row === 'front' ? slots : p.frontSlots,
        backSlots: latestFound.row === 'back' ? slots : p.backSlots,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, boardOwner);
  const liveFresh = findBoardInstance(next, freshInst.instanceId)?.instance ?? freshInst;
  if (!isBoardCardInactive(liveFresh) && getStoreCapacityForInstance(liveFresh) > 0) {
    next = openMachineStoreWindow(next, liveFresh.controller);
  }
  if (latestFound.instance.attachedMp.length > 0) {
    next = orphanCardsForPlayer(next, controller, latestFound.instance.attachedMp, {
      forceMp: true,
      reason: `${latestFound.instance.card.name} replayed`,
    });
  }
  if (latestFound.instance.banishedUnder.length > 0) {
    next = releaseBanishedUnder(next, latestFound.instance, `${latestFound.instance.card.name} replayed`);
  }
  next = pushEvent(
    next,
    actor,
    'EFFECT',
    `${sourceCardName}: replayed ${baseCard.name} fresh in ${next.players[boardOwner].name}'s ${latestFound.row} Slot ${liveFresh.slotIndex + 1}${
      skipPlayTrigger ? ' (without (Play) effects)' : ''
    }.`
  );
  next = checkAttachedMpEmptyHook(next, liveFresh.instanceId);
  if (!skipPlayTrigger) {
    const script = getCardScript(baseCard);
    if (script?.onPlay && script.onPlay.length > 0) {
      next = enqueueOrDrainTriggeredEffects(
        next,
        [
          {
            kind: 'ON_PLAY',
            actor: controller,
            sourceCard: baseCard,
            instanceId: liveFresh.instanceId,
            ops: script.onPlay,
          },
        ],
        cardCatalog
      );
    }
  }
  return next;
}


export function collectLegalAttackTargets(
  state: MatchState,
  attackerOwner: PlayerId,
  attackerInstanceId: string,
  excludeInstanceId?: string,
  options?: { fromEffect?: boolean }
): PromptCandidate[] {
  const defenderId = otherPlayer(attackerOwner);
  const defP = state.players[defenderId];
  const candidates: PromptCandidate[] = [];

  if (getAttackLegality(state, attackerOwner, attackerInstanceId, defenderId, null, options).legal) {
    candidates.push({
      id: `player:${defenderId}`,
      label: `${defP.name} (${defP.life} HP)`,
      sublabel: 'Direct Attack on Player',
      ref: { kind: 'PLAYER', playerId: defenderId },
    });
  }

  for (const pid of [defenderId, attackerOwner] as PlayerId[]) {
    const bp = state.players[pid];
    for (const row of ['front', 'back'] as BoardRow[]) {
      const slots = row === 'front' ? bp.frontSlots : bp.backSlots;
      slots.forEach((inst, idx) => {
        if (!inst || inst.instanceId === excludeInstanceId) return;
        if (
          getAttackLegality(
            state,
            attackerOwner,
            attackerInstanceId,
            inst.controller,
            inst.instanceId,
            options
          ).legal
        ) {
          const effHp = getEffectiveBoardHp(inst);
          candidates.push({
            id: `board:${inst.instanceId}`,
            label: `${inst.card.name} (${bp.name} ${row === 'front' ? 'Front' : 'Back'} #${idx + 1})`,
            sublabel: `HP ${effHp ?? '—'}`,
            ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
          });
        }
      });
    }
  }
  return candidates;
}

