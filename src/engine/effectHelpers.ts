import {
  PHASE_LABELS,
  drawCardsForPlayer,
  findBoardInstance,
  getCardAverageCost,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  isSlotLocked,
  makeBoardInstance,
  orphanCardsForPlayer,
  otherPlayer,
  pushEvent,
  sendCardToDiscard,
  updateBoardInstance,
} from './board';
import { getCardHooks, getCardScript } from './cards';
import { getAttackLegality } from './combat';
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
import {
  computePayDiscountForCard,
  doesCardMatchPayFilter,
  getEffectiveSpd,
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
  const spd = getEffectiveSpd(foundAttacker.instance.card, actorState.loyalty);
  const newFloor = state.replyChain.active
    ? Math.max(state.replyChain.speedFloor, spd)
    : spd;
  const targetName =
    targetInstanceId === null
      ? state.players[targetPlayer].name
      : findBoardInstance(state, targetInstanceId)?.instance.card.name ?? 'Target';

  const actorSlots =
    foundAttacker.row === 'front' ? [...actorState.frontSlots] : [...actorState.backSlots];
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
      [attackerOwner]: {
        ...actorState,
        frontSlots: foundAttacker.row === 'front' ? actorSlots : actorState.frontSlots,
        backSlots: foundAttacker.row === 'back' ? actorSlots : actorState.backSlots,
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
  const openFrontIdx = ownerState.frontSlots.findIndex(
    (s, idx) => s === null && !isSlotLocked(state, owner, 'front', idx)
  );
  if (openFrontIdx === -1) {
    return pushEvent(
      state,
      owner,
      'ERROR',
      `${srcFound.instance.card.name}: no open unlocked Front slot to move into.`
    );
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

  const nextFront = [...ownerState.frontSlots];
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
  next = pushEvent(
    next,
    owner,
    'EFFECT',
    `${originalCard.name} attached ${attachedFromHand.length} MP, moved to Front Slot ${openFrontIdx + 1}, and transformed into a copy of ${tgtFound.instance.card.name} (${targetEffectiveAtk ?? '—'}/${targetEffectiveHp ?? '—'})!`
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
    next = sendCardToDiscard(next, owner, dc);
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

  p.hand.forEach((c, idx) => {
    if (handSet.has(idx)) obCards.push({ ...c, isMpCard: false });
  });
  p.discard.forEach((c, idx) => {
    if (discSet.has(idx)) obCards.push({ ...c, isMpCard: false });
  });

  const x = obCards.length;
  if (x === 0) return state;

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [actor]: {
        ...p,
        hand: p.hand.filter((_, idx) => !handSet.has(idx)),
        discard: p.discard.filter((_, idx) => !discSet.has(idx)),
        oblivion: [...obCards.reverse(), ...p.oblivion],
      },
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
    return getCardAverageCost(f.instance.card) <= maxAvgCost;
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
  if (refs.length !== 1 || refs[0].kind !== 'BOARD_CARD') return null;
  if (
    activeOp.op === 'SHELTER_TARGETS' ||
    activeOp.op === 'LINK_PROTECT_TARGET' ||
    activeOp.op === 'NOBLE_REDIRECT_EFFECT' ||
    activeOp.op === 'NOBLE_REDIRECT_ATTACK' ||
    activeOp.op === 'MANA_LEECH_ATTACH_STOLEN'
  ) {
    return null;
  }
  const targetId = refs[0].instanceId;
  const found = findBoardInstance(state, targetId);
  if (!found) return null;
  const hook = getCardHooks(found.instance.card)?.onTargetedByEffect;
  if (!hook) return null;

  const hasOtherLegalTarget = promptCandidates.some(
    (c) => !(c.ref.kind === 'BOARD_CARD' && c.ref.instanceId === targetId)
  );
  return hook({
    state,
    self: found.instance,
    owner: found.playerId,
    activeOp,
    remainingOps,
    originalContext: context,
    hasOtherLegalTarget,
  });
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
  const owner = found.playerId;
  const p = next.players[owner];
  const baseCard = found.instance.mimicOriginalCard ?? found.instance.card;
  const freshInst = makeBoardInstance(
    `inst-${next.nextInstanceSeq}`,
    baseCard,
    owner,
    found.row,
    found.slotIndex,
    baseCard.type.toLowerCase().includes('minion')
  );
  const slots = found.row === 'front' ? [...p.frontSlots] : [...p.backSlots];
  slots[found.slotIndex] = freshInst;
  next = {
    ...next,
    nextInstanceSeq: next.nextInstanceSeq + 1,
    players: {
      ...next.players,
      [owner]: {
        ...p,
        frontSlots: found.row === 'front' ? slots : p.frontSlots,
        backSlots: found.row === 'back' ? slots : p.backSlots,
      },
    },
  };
  if (found.instance.attachedMp.length > 0) {
    next = orphanCardsForPlayer(next, owner, found.instance.attachedMp, {
      forceMp: true,
      reason: `${found.instance.card.name} replayed`,
    });
  }
  if (found.instance.banishedUnder.length > 0) {
    next = releaseBanishedUnder(next, found.instance, `${found.instance.card.name} replayed`);
  }
  next = pushEvent(
    next,
    actor,
    'EFFECT',
    `${sourceCardName}: replayed ${baseCard.name} fresh in ${next.players[owner].name}'s ${found.row} Slot ${found.slotIndex + 1}${
      skipPlayTrigger ? ' (without (Play) effects)' : ''
    }.`
  );
  next = checkAttachedMpEmptyHook(next, freshInst.instanceId);
  if (!skipPlayTrigger) {
    const script = getCardScript(baseCard);
    if (script?.onPlay && script.onPlay.length > 0) {
      next = runEffectOps(
        next,
        script.onPlay,
        {
          actor: owner,
          sourceCard: baseCard,
          sourceInstanceId: freshInst.instanceId,
        },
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
  excludeInstanceId?: string
): PromptCandidate[] {
  const defenderId = otherPlayer(attackerOwner);
  const defP = state.players[defenderId];
  const candidates: PromptCandidate[] = [];

  if (getAttackLegality(state, attackerOwner, attackerInstanceId, defenderId, null).legal) {
    candidates.push({
      id: `player:${defenderId}`,
      label: `${defP.name} (${defP.life} HP)`,
      sublabel: 'Direct Attack on Player',
      ref: { kind: 'PLAYER', playerId: defenderId },
    });
  }

  for (const row of ['front', 'back'] as BoardRow[]) {
    const slots = row === 'front' ? defP.frontSlots : defP.backSlots;
    slots.forEach((inst, idx) => {
      if (!inst || inst.instanceId === excludeInstanceId) return;
      if (
        getAttackLegality(state, attackerOwner, attackerInstanceId, defenderId, inst.instanceId)
          .legal
      ) {
        const effHp = getEffectiveBoardHp(inst);
        candidates.push({
          id: `board:${inst.instanceId}`,
          label: `${inst.card.name} (${defP.name} ${row === 'front' ? 'Front' : 'Back'} #${idx + 1})`,
          sublabel: `HP ${effHp ?? '—'}`,
          ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
        });
      }
    });
  }
  return candidates;
}

