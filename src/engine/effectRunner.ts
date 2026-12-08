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

function promptZoneSelection(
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
function enqueueAttackOnChain(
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

function replayBoardCardInstance(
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

export function applyTargetedEffectOp(
  state: MatchState,
  op: EffectOp,
  refs: TargetRef[],
  context: EffectContext,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = state;
  const api = getEngineOpsApi();
  const sourceIsSpell = context.sourceCard.type.toLowerCase().includes('spell');
  const sourceFound = context.sourceInstanceId
    ? findBoardInstance(next, context.sourceInstanceId)
    : null;
  const sourceIsFront = sourceFound?.row === 'front';
  const trackDestroySourceId =
    getCardHooks(context.sourceCard)?.tracksSourceDestroys && context.sourceInstanceId
      ? context.sourceInstanceId
      : undefined;

  switch (op.op) {
    case 'DEAL_DAMAGE': {
      for (const ref of refs) {
        if (next.stage === 'GAME_OVER') break;
        if (ref.kind === 'PLAYER') {
          next = applyDamageToPlayer(
            next,
            ref.playerId,
            op.amount,
            context.sourceCard.name,
            context.actor
          ).state;
        } else if (ref.kind === 'BOARD_CARD') {
          next = applyDamageToBoardCard(
            next,
            ref.instanceId,
            op.amount,
            context.sourceCard.name,
            context.actor,
            {
              isSpellDamage: sourceIsSpell,
              isFrontSource: sourceIsFront,
              trackDestroySourceInstanceId: trackDestroySourceId,
              sourceInstanceId: context.sourceInstanceId ?? undefined,
            }
          ).state;
        }
      }
      return next;
    }

    case 'EXHAUST_TARGET': {
      const lockedIds: string[] = [];
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found) continue;
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({
          ...inst,
          exhausted: true,
          lockedUntilStartOfPlayer: op.lockUntilActorNextStart
            ? context.actor
            : inst.lockedUntilStartOfPlayer,
          markedByInstanceIds:
            op.markBySource && context.sourceInstanceId
              ? Array.from(new Set([...inst.markedByInstanceIds, context.sourceInstanceId]))
              : inst.markedByInstanceIds,
        }));
        lockedIds.push(ref.instanceId);
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} exhausted ${found.instance.card.name}${
            op.lockWhileActive
              ? ' (locked while active)'
              : op.lockUntilActorNextStart
                ? ` (locked until ${next.players[context.actor].name}'s next Start phase)`
                : op.markBySource
                  ? ' (marked)'
                  : ''
          }.`
        );
      }
      if (op.lockWhileActive && context.sourceInstanceId && lockedIds.length > 0) {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          lockedExhaustedIds: Array.from(new Set([...inst.lockedExhaustedIds, ...lockedIds])),
        }));
      }
      return next;
    }

    case 'UNEXHAUST_TARGET': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found) continue;
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({ ...inst, exhausted: false }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} unexhausted ${found.instance.card.name}.`
        );
      }
      return next;
    }

    case 'HEAL_TARGET_FULL': {
      for (const ref of refs) {
        if (ref.kind === 'PLAYER') {
          const tp = next.players[ref.playerId];
          const missing = Math.max(0, tp.maxLife - tp.life);
          const healAmt = op.amount !== undefined ? Math.min(missing, op.amount) : missing;
          const newLife = tp.life + healAmt;
          next = {
            ...next,
            players: {
              ...next.players,
              [ref.playerId]: { ...tp, life: newLife },
            },
          };
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name} healed ${tp.name} for ${healAmt} missing HP (${tp.life} → ${newLife}/${tp.maxLife}).`
          );
          continue;
        }
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found || found.instance.currentHp === null) continue;
        const maxHp = found.instance.maxHp ?? found.instance.card.hp ?? found.instance.currentHp;
        const missing = Math.max(0, maxHp - found.instance.currentHp);
        const healed = op.amount !== undefined ? Math.min(missing, op.amount) : missing;
        const afterHp = found.instance.currentHp + healed;
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({
          ...inst,
          currentHp: afterHp,
        }));
        if (op.linkForReplayOnDestroy && context.sourceInstanceId) {
          next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
            ...inst,
            linkedTargetInstanceId: ref.instanceId,
          }));
        }
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} healed ${found.instance.card.name} for ${healed} missing HP (now ${afterHp}/${maxHp} HP)${
            op.linkForReplayOnDestroy ? ' and linked auto-replay on destroy' : ''
          }.`
        );
      }
      return next;
    }

    case 'GAIN_TARGET_HP': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found || found.instance.currentHp === null) continue;
        const newHp = found.instance.currentHp + op.amount;
        const newMax = Math.max(found.instance.maxHp ?? newHp, newHp);
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({
          ...inst,
          currentHp: newHp,
          maxHp: newMax,
        }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} raised ${found.instance.card.name}'s HP by +${op.amount} (now ${newHp} HP).`
        );
      }
      return next;
    }

    case 'MODIFY_DUR': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found || found.instance.currentDur === null) continue;
        const before = found.instance.currentDur;
        const after = Math.max(0, before + op.delta);
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({
          ...inst,
          currentDur: after,
        }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} changed ${found.instance.card.name}'s DUR (${before} → ${after}).`
        );
      }
      return next;
    }

    case 'MODIFY_TARGET_ATK': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found) continue;
        if (getEffectiveBoardAtk(next, found.playerId, found.instance) === null) continue;
        if (op.untilCombatEnd) {
          next = updateBoardInstance(next, ref.instanceId, (inst) => ({
            ...inst,
            tempAtkDeltaUntilCombatEnd: inst.tempAtkDeltaUntilCombatEnd + op.delta,
          }));
        } else if (op.untilEot) {
          next = updateBoardInstance(next, ref.instanceId, (inst) => ({
            ...inst,
            tempAtkDeltaUntilEot: inst.tempAtkDeltaUntilEot + op.delta,
          }));
        } else if (found.instance.currentAtk !== null) {
          next = updateBoardInstance(next, ref.instanceId, (inst) => ({
            ...inst,
            currentAtk: Math.max(0, (inst.currentAtk ?? 0) + op.delta),
          }));
        }
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} modified ${found.instance.card.name}'s ATK by ${
            op.delta >= 0 ? `+${op.delta}` : op.delta
          }${
            op.untilCombatEnd
              ? ' for this Combat phase'
              : op.untilEot
                ? ' until End of Turn'
                : ''
          }.`
        );
      }
      return next;
    }

    case 'DESTROY_TARGET': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found) continue;
        next = destroyBoardCard(
          next,
          found.playerId,
          found.row,
          found.slotIndex,
          context.actor,
          `destroyed by ${context.sourceCard.name}`,
          {
            fromCardOrFactionEffect: true,
            destroyerInstanceId: context.sourceInstanceId ?? undefined,
          }
        );
        if (trackDestroySourceId && !findBoardInstance(next, ref.instanceId)) {
          next = updateBoardInstance(next, trackDestroySourceId, (inst) => ({
            ...inst,
            firestormDestroysThisTurn: inst.firestormDestroysThisTurn + 1,
          }));
        }
      }
      return next;
    }

    case 'OBLITERATE_TARGET': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found) continue;
        const targetHp = getEffectiveBoardHp(found.instance) ?? 0;
        next = obliterateBoardCard(
          next,
          found.playerId,
          found.row,
          found.slotIndex,
          context.actor,
          `obliterated by ${context.sourceCard.name}`,
          { fromCardOrFactionEffect: true }
        );
        if (
          op.dealControllerHpDamage &&
          targetHp > 0 &&
          !findBoardInstance(next, ref.instanceId) &&
          next.stage !== 'GAME_OVER'
        ) {
          next = applyDamageToPlayer(
            next,
            found.playerId,
            targetHp,
            context.sourceCard.name,
            context.actor
          ).state;
        }
      }
      return next;
    }

    case 'CANCEL_STACK_PLAY': {
      for (const ref of refs) {
        if (ref.kind !== 'STACK_ITEM') continue;
        const idx = next.resolutionQueue.findIndex((it) => it.id === ref.stackItemId);
        if (idx === -1) continue;
        const canceled = next.resolutionQueue[idx];
        const remainingQueue = next.resolutionQueue.filter((_, i) => i !== idx);
        next = { ...next, resolutionQueue: remainingQueue };
        if (canceled.kind === 'PLAY_CARD') {
          next = sendCardToDiscard(next, canceled.actor, canceled.card);
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name} canceled ${canceled.card.name} on the Reply Chain → sent to Discard!`
          );
        }
      }
      return next;
    }

    case 'SEARCH_DECK_TO_HAND': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DECK_INDEX') return next;
      const actor = next.players[context.actor];
      if (ref.index < 0 || ref.index >= actor.deck.length) return next;
      const picked = { ...actor.deck[ref.index], isMpCard: false };
      const remainingDeck = actor.deck.filter((_, i) => i !== ref.index);
      const { shuffled, nextSeed } = shuffleCards(remainingDeck, next.rngSeed);
      next = {
        ...next,
        rngSeed: nextSeed,
        players: {
          ...next.players,
          [context.actor]: {
            ...actor,
            deck: shuffled,
            hand: [...actor.hand, picked],
          },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: searched Deck for ${picked.name} → added to Hand & shuffled Deck.`
      );
    }

    case 'SHELTER_TARGETS': {
      if (!context.sourceInstanceId) return next;
      const shelteredIds = refs
        .filter((r): r is { kind: 'BOARD_CARD'; instanceId: string } => r.kind === 'BOARD_CARD')
        .map((r) => r.instanceId);
      next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        shelteredIds,
      }));
      const names = shelteredIds
        .map((id) => findBoardInstance(next, id)?.instance.card.name ?? id)
        .join(', ');
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} Sheltered ${names || '0 minions'} (protected from battle).`
      );
    }

    case 'LINK_PROTECT_TARGET': {
      if (!context.sourceInstanceId || refs.length === 0) return next;
      const ref = refs[0];
      if (ref.kind === 'PLAYER') {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          linkedTargetPlayerId: ref.playerId,
          linkedTargetInstanceId: null,
        }));
        return pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} linked to protect ${next.players[ref.playerId].name}.`
        );
      }
      if (ref.kind === 'BOARD_CARD') {
        const target = findBoardInstance(next, ref.instanceId);
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          linkedTargetInstanceId: ref.instanceId,
          linkedTargetPlayerId: null,
        }));
        return pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} linked to protect ${target?.instance.card.name ?? ref.instanceId}.`
        );
      }
      return next;
    }

    case 'CHARGER_PLAY_ATTACK': {
      if (!context.sourceInstanceId) return next;
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return next;
      const chargerFound = findBoardInstance(next, context.sourceInstanceId);
      const targetFound = findBoardInstance(next, ref.instanceId);
      if (!chargerFound || !targetFound) return next;
      const atk =
        (getEffectiveBoardAtk(next, chargerFound.playerId, chargerFound.instance) ?? 0) +
        op.bonusDamage;
      const counterAtk = getEffectiveBoardAtk(next, targetFound.playerId, targetFound.instance) ?? 0;
      next = pushEvent(
        next,
        context.actor,
        'COMBAT',
        `${chargerFound.instance.card.name} (Play): charged ${targetFound.instance.card.name} for ${atk} DMG (+${op.bonusDamage} bonus)!`
      );
      next = applyDamageToBoardCard(
        next,
        targetFound.instance.instanceId,
        atk,
        `${chargerFound.instance.card.name} (Charge)`,
        context.actor,
        {
          isFrontSource: true,
          isBattleDamage: true,
          sourceInstanceId: chargerFound.instance.instanceId,
        }
      ).state;
      if (counterAtk > 0 && findBoardInstance(next, chargerFound.instance.instanceId)) {
        next = applyDamageToBoardCard(
          next,
          chargerFound.instance.instanceId,
          counterAtk,
          targetFound.instance.card.name,
          targetFound.playerId,
          {
            isFrontSource: targetFound.row === 'front',
            isBattleDamage: true,
            sourceInstanceId: targetFound.instance.instanceId,
          }
        ).state;
      }
      return next;
    }

    case 'RECOVER_MP_FROM_DISCARD': {
      const indices = refs
        .filter((r): r is { kind: 'DISCARD_INDEX'; owner: PlayerId; index: number } => r.kind === 'DISCARD_INDEX')
        .map((r) => r.index)
        .sort((a, b) => b - a);
      const p = next.players[context.actor];
      const nextDiscard = [...p.discard];
      const recovered: CardDefinition[] = [];
      for (const idx of indices) {
        if (idx >= 0 && idx < nextDiscard.length) {
          const [card] = nextDiscard.splice(idx, 1);
          recovered.push({ ...card, isMpCard: true });
        }
      }
      if (recovered.length === 0) return next;
      next = {
        ...next,
        players: {
          ...next.players,
          [context.actor]: {
            ...p,
            discard: nextDiscard,
            hand: [...p.hand, ...recovered],
          },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: returned ${recovered.length} MP card(s) from Discard to Hand.`
      );
    }

    case 'REVERT_HAND_MP': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'HAND_INDEX') return next;
      const p = next.players[ref.owner];
      if (ref.index < 0 || ref.index >= p.hand.length) return next;
      const target = p.hand[ref.index];
      const nextHand = p.hand.map((c, idx) =>
        idx === ref.index ? { ...c, isMpCard: false } : c
      );
      next = {
        ...next,
        players: {
          ...next.players,
          [ref.owner]: { ...p, hand: nextHand },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: reverted MP card back into ${target.name} in Hand.`
      );
    }

    case 'RECOVER_DISCARD_REVERT_TO_HAND': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DISCARD_INDEX') return next;
      const p = next.players[ref.owner];
      if (ref.index < 0 || ref.index >= p.discard.length) return next;
      const picked = { ...p.discard[ref.index], isMpCard: false };
      next = {
        ...next,
        players: {
          ...next.players,
          [ref.owner]: {
            ...p,
            discard: p.discard.filter((_, i) => i !== ref.index),
            hand: [...p.hand, picked],
          },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: reverted ${picked.name} from Discard back into Hand.`
      );
    }

    case 'ATTACH_OPPONENT_DISCARD_AS_MP': {
      const indices = refs
        .filter((r): r is { kind: 'DISCARD_INDEX'; owner: PlayerId; index: number } => r.kind === 'DISCARD_INDEX')
        .sort((a, b) => b.index - a.index);
      const attached: CardDefinition[] = [];
      for (const r of indices) {
        const oppP = next.players[r.owner];
        if (r.index < 0 || r.index >= oppP.discard.length) continue;
        const picked = { ...oppP.discard[r.index], isMpCard: true };
        attached.push(picked);
        next = {
          ...next,
          players: {
            ...next.players,
            [r.owner]: {
              ...oppP,
              discard: oppP.discard.filter((_, i) => i !== r.index),
            },
          },
        };
      }
      if (attached.length === 0) return next;
      if (context.sourceInstanceId) {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          attachedMp: [...inst.attachedMp, ...attached],
        }));
        return pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: attached ${attached.length} card(s) from opponent's Discard as MP.`
        );
      }
      // Activated from hand (e.g. Sap Mana): choose a card on actor's field to receive the stolen MP
      return runEffectOps(
        next,
        [
          {
            op: 'MANA_LEECH_ATTACH_STOLEN',
            stolenCards: attached,
            fromPlayer: otherPlayer(context.actor),
          },
        ],
        context,
        cardCatalog
      );
    }

    case 'MANA_LEECH_ATTACH_STOLEN': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return next;
      const found = findBoardInstance(next, ref.instanceId);
      if (!found || found.playerId !== context.actor) return next;
      const asMp = op.stolenCards.map((c) => ({ ...c, isMpCard: true }));
      next = updateBoardInstance(next, ref.instanceId, (inst) => ({
        ...inst,
        attachedMp: [...inst.attachedMp, ...asMp],
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: attached ${asMp.length} stolen card(s) (${asMp.map((c) => c.name).join(', ')}) as MP to ${found.instance.card.name}!`
      );
    }

    case 'OBLITERATE_ANY_DISCARD_CARD': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DISCARD_INDEX') return next;
      const targetP = next.players[ref.owner];
      if (ref.index < 0 || ref.index >= targetP.discard.length) return next;
      const picked = { ...targetP.discard[ref.index], isMpCard: false };
      next = {
        ...next,
        players: {
          ...next.players,
          [ref.owner]: {
            ...targetP,
            discard: targetP.discard.filter((_, i) => i !== ref.index),
            oblivion: [picked, ...targetP.oblivion],
          },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: obliterated ${picked.name} from ${targetP.name}'s Discard.`
      );
    }

    case 'RETURN_OBLIVION_TO_DECK_TOP':
    case 'RETURN_OBLIVION_TO_HAND': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'OBLIVION_INDEX') return next;
      const p = next.players[ref.owner];
      if (ref.index < 0 || ref.index >= p.oblivion.length) return next;
      const picked = { ...p.oblivion[ref.index], isMpCard: false };
      const remOb = p.oblivion.filter((_, i) => i !== ref.index);
      next = {
        ...next,
        players: {
          ...next.players,
          [ref.owner]: {
            ...p,
            oblivion: remOb,
            deck: op.op === 'RETURN_OBLIVION_TO_DECK_TOP' ? [picked, ...p.deck] : p.deck,
            hand: op.op === 'RETURN_OBLIVION_TO_HAND' ? [...p.hand, picked] : p.hand,
          },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: returned ${picked.name} from Oblivion to ${
          op.op === 'RETURN_OBLIVION_TO_DECK_TOP' ? 'top of Deck' : 'Hand'
        }.`
      );
    }

    case 'RETURN_DISCARD_TO_DECK_BOTTOM': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DISCARD_INDEX') return next;
      const p = next.players[ref.owner];
      if (ref.index < 0 || ref.index >= p.discard.length) return next;
      const picked = { ...p.discard[ref.index], isMpCard: false };
      next = {
        ...next,
        players: {
          ...next.players,
          [ref.owner]: {
            ...p,
            discard: p.discard.filter((_, i) => i !== ref.index),
            deck: [...p.deck, picked],
          },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: returned ${picked.name} from Discard to bottom of Deck.`
      );
    }

    case 'MILL_TO_OBLIVION': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'PLAYER') return next;
      const targetP = next.players[ref.playerId];
      const take = Math.min(op.count, targetP.deck.length);
      if (take > 0) {
        const milled = targetP.deck.slice(0, take).map((c) => ({ ...c, isMpCard: false }));
        next = {
          ...next,
          players: {
            ...next.players,
            [ref.playerId]: {
              ...targetP,
              deck: targetP.deck.slice(take),
              oblivion: [...milled.reverse(), ...targetP.oblivion],
            },
          },
        };
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: obliterated top ${take} card(s) of ${targetP.name}'s Deck.`
        );
      }
      return next;
    }

    case 'OBLITERATE_HAND_CARD': {
      const ref = refs[0];
      if (!ref) return next;
      if (ref.kind === 'PLAYER') {
        const subOp: EffectOp = {
          op: 'OBLITERATE_HAND_CARD',
          targetPlayer: ref.playerId === context.actor ? 'actor' : 'opponent',
        };
        return runEffectOps(next, [subOp], context, cardCatalog);
      }
      if (ref.kind !== 'HAND_INDEX') return next;
      const targetP = next.players[ref.owner];
      if (ref.index < 0 || ref.index >= targetP.hand.length) return next;
      const picked = { ...targetP.hand[ref.index], isMpCard: false };
      next = {
        ...next,
        players: {
          ...next.players,
          [ref.owner]: {
            ...targetP,
            hand: targetP.hand.filter((_, i) => i !== ref.index),
            oblivion: [picked, ...targetP.oblivion],
          },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: obliterated ${picked.name} from ${targetP.name}'s Hand.`
      );
    }

    case 'STEAL_HAND_CARD_AS_MP': {
      const ref = refs[0];
      if (!ref) return next;
      if (ref.kind === 'PLAYER') {
        const tp = next.players[ref.playerId];
        const handCands: PromptCandidate[] = tp.hand.map((c, index) => ({
          id: `hand:${ref.playerId}:${index}`,
          label: c.isMpCard ? `MP (${c.name})` : c.name,
          sublabel: `${tp.name} Hand · ${c.type}`,
          ref: { kind: 'HAND_INDEX', owner: ref.playerId, index },
        }));
        const res = promptZoneSelection(
          next,
          op,
          [],
          context,
          handCands,
          `${tp.name}'s Hand is empty.`,
          {
            player: ref.playerId,
            title: `${context.sourceCard.name} — ${tp.name} Chooses Hand Card`,
            description: `${tp.name}: choose a card from your hand to surrender as MP to ${next.players[context.actor].name}.`,
          }
        );
        return res.state;
      }
      if (ref.kind !== 'HAND_INDEX') return next;
      const victim = next.players[ref.owner];
      if (ref.index < 0 || ref.index >= victim.hand.length) return next;
      const stolen = { ...victim.hand[ref.index], isMpCard: true };
      const remVictimHand = victim.hand.filter((_, i) => i !== ref.index);
      if (ref.owner === context.actor) {
        next = {
          ...next,
          players: {
            ...next.players,
            [ref.owner]: {
              ...victim,
              hand: [...remVictimHand, stolen],
            },
          },
        };
      } else {
        const thief = next.players[context.actor];
        next = {
          ...next,
          players: {
            ...next.players,
            [ref.owner]: { ...victim, hand: remVictimHand },
            [context.actor]: { ...thief, hand: [...thief.hand, stolen] },
          },
        };
      }
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: took ${stolen.name} from ${victim.name}'s hand into ${next.players[context.actor].name}'s hand as MP!`
      );
    }

    case 'REPLAY_OWN_BOARD_CARD': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return next;
      const found = findBoardInstance(next, ref.instanceId);
      if (!found || found.playerId !== context.actor) return next;
      return replayBoardCardInstance(
        next,
        found,
        context.actor,
        context.sourceCard.name,
        Boolean(op.skipPlayTrigger),
        cardCatalog
      );
    }

    case 'REPLAY_TARGET_BOARD_CARD': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return next;
      const found = findBoardInstance(next, ref.instanceId);
      if (!found) return next;
      return replayBoardCardInstance(
        next,
        found,
        context.actor,
        context.sourceCard.name,
        Boolean(op.skipPlayTrigger),
        cardCatalog
      );
    }

    case 'ATTACH_OWN_BOARD_CARDS_TO_SELF': {
      if (!context.sourceInstanceId) return next;
      const attachedCards: CardDefinition[] = [];
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD' || ref.instanceId === context.sourceInstanceId) continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found || found.playerId !== context.actor) continue;
        if (isSlotLocked(next, found.playerId, found.row, found.slotIndex)) {
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: ${found.instance.card.name} cannot leave its locked slot.`
          );
          continue;
        }
        const p = next.players[found.playerId];
        const slots = found.row === 'front' ? [...p.frontSlots] : [...p.backSlots];
        slots[found.slotIndex] = null;
        next = {
          ...next,
          players: {
            ...next.players,
            [found.playerId]: {
              ...p,
              frontSlots: found.row === 'front' ? slots : p.frontSlots,
              backSlots: found.row === 'back' ? slots : p.backSlots,
            },
          },
        };
        if (found.instance.attachedMp.length > 0) {
          next = orphanCardsForPlayer(next, found.playerId, found.instance.attachedMp, {
            forceMp: true,
            reason: `${found.instance.card.name} attached as MP`,
          });
        }
        if (found.instance.banishedUnder.length > 0) {
          next = releaseBanishedUnder(next, found.instance, `${found.instance.card.name} attached as MP`);
        }
        const baseCard = found.instance.mimicOriginalCard ?? found.instance.card;
        attachedCards.push({ ...baseCard, isMpCard: true });
      }
      if (attachedCards.length === 0) return next;
      next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        attachedMp: [...inst.attachedMp, ...attachedCards],
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: attached ${attachedCards.length} field card(s) (${attachedCards.map((c) => c.name).join(', ')}) underneath self!`
      );
    }

    case 'MIMIC_CHOOSE_FRONT_CARD': {
      if (!context.sourceInstanceId) return next;
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return next;
      const tgtFound = findBoardInstance(next, ref.instanceId);
      if (!tgtFound) return next;
      const hp = getEffectiveBoardHp(tgtFound.instance);
      if (hp === null) return next;
      const requiredMp = Math.max(0, hp - 1);
      if (requiredMp === 0) {
        return completeMimicTransform(next, context.sourceInstanceId, ref.instanceId, []);
      }
      const actor = next.players[context.actor];
      const mpIndices: number[] = [];
      actor.hand.forEach((c, idx) => {
        if (c.isMpCard) mpIndices.push(idx);
      });
      if (mpIndices.length < requiredMp) {
        return pushEvent(
          next,
          context.actor,
          'ERROR',
          `${context.sourceCard.name}: copying ${tgtFound.instance.card.name} (${hp} HP) requires attaching ${requiredMp} MP from hand (only ${mpIndices.length} in hand).`
        );
      }
      return {
        ...next,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: context.actor,
          title: `${context.sourceCard.name} — Attach ${requiredMp} MP to Copy ${tgtFound.instance.card.name}`,
          description: `Choose ${requiredMp} MP card(s) from your hand to attach to ${context.sourceCard.name} (${hp} HP → attach ${hp}-1 = ${requiredMp} MP).`,
          minTargets: requiredMp,
          maxTargets: requiredMp,
          candidates: buildHandCostCandidates(actor, mpIndices, 'mimic-mp'),
          continuation: {
            kind: 'MIMIC_ATTACH_MP',
            sourceInstanceId: context.sourceInstanceId,
            targetInstanceId: ref.instanceId,
            requiredCount: requiredMp,
          },
        },
      };
    }

    case 'LOCKDOWN_MARK_SLOT': {
      if (!context.sourceInstanceId) return next;
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_SLOT') return next;
      const wasLastTurn = next.lastTurnLockedSlots.some(
        (m) =>
          m.controller === context.actor &&
          m.owner === ref.owner &&
          m.row === ref.row &&
          m.slotIndex === ref.slotIndex
      );
      const drainNeeded = wasLastTurn ? 4 : 1;
      const drainInfo = collectDrainSourceCandidates(next, context.sourceInstanceId, drainNeeded);
      if (drainInfo.totalAvailable < drainNeeded) {
        return pushEvent(
          next,
          context.actor,
          'ERROR',
          `${context.sourceCard.name} needed Drain ${drainNeeded} MP to lock ${next.players[ref.owner].name}'s ${ref.row} Slot ${ref.slotIndex + 1} (only ${drainInfo.totalAvailable} available).`
        );
      }
      if (drainInfo.needsChoice) {
        return {
          ...next,
          lastError: null,
          pendingPrompt: {
            kind: 'CHOOSE_COST_CARDS',
            player: context.actor,
            title: `${context.sourceCard.name} — Choose ${drainNeeded} MP to Drain`,
            description: `Choose which ${drainNeeded} attached MP or reserve HP point${drainNeeded > 1 ? 's' : ''} to spend for Drain ${drainNeeded}.`,
            minTargets: drainNeeded,
            maxTargets: drainNeeded,
            candidates: drainInfo.candidates,
            continuation: {
              kind: 'DRAIN_SOURCES',
              sourceInstanceId: context.sourceInstanceId,
              amount: drainNeeded,
              thenOps: [],
              remainingOps: [],
              context,
              mode: {
                kind: 'LOCKDOWN_MARK_SLOT',
                owner: ref.owner,
                row: ref.row,
                slotIndex: ref.slotIndex,
                wasLastTurn,
              },
            },
          },
        };
      }
      const drained = drainAttachedMp(next, context.sourceInstanceId, drainNeeded, api);
      if (drained.drained < drainNeeded) {
        return pushEvent(
          next,
          context.actor,
          'ERROR',
          `${context.sourceCard.name} needed Drain ${drainNeeded} MP to lock ${next.players[ref.owner].name}'s ${ref.row} Slot ${ref.slotIndex + 1} (only ${drained.drained} available).`
        );
      }
      next = {
        ...drained.state,
        lockedSlots: [
          ...drained.state.lockedSlots,
          {
            owner: ref.owner,
            row: ref.row,
            slotIndex: ref.slotIndex,
            sourceInstanceId: context.sourceInstanceId,
            controller: context.actor,
          },
        ],
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: Drained ${drainNeeded} MP${wasLastTurn ? ' (repeat slot +3)' : ''} and locked ${next.players[ref.owner].name}'s ${ref.row} Slot ${ref.slotIndex + 1} until ${next.players[context.actor].name}'s next Start phase!`
      );
    }

    case 'VOID_ANCHOR_AURA': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'PLAYER') return next;
      next = {
        ...next,
        discardToOblivionAuras: [
          ...next.discardToOblivionAuras,
          {
            sourceInstanceId: context.sourceInstanceId ?? 'void-anchor',
            controller: context.actor,
            targetPlayer: ref.playerId,
            expiresOnEndOf: context.actor,
          },
        ],
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: until ${next.players[context.actor].name}'s next End phase, cards entering ${next.players[ref.playerId].name}'s Discard are obliterated instead!`
      );
    }

    case 'BANISH_UNDER_SELF_UNTIL_END': {
      if (!context.sourceInstanceId) return next;
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return next;
      const found = findBoardInstance(next, ref.instanceId);
      if (!found) return next;
      if (isSlotLocked(next, found.playerId, found.row, found.slotIndex)) {
        return pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: ${found.instance.card.name} cannot be banished from its locked slot.`
        );
      }
      const p = next.players[found.playerId];
      const slots = found.row === 'front' ? [...p.frontSlots] : [...p.backSlots];
      slots[found.slotIndex] = null;
      next = {
        ...next,
        players: {
          ...next.players,
          [found.playerId]: {
            ...p,
            frontSlots: found.row === 'front' ? slots : p.frontSlots,
            backSlots: found.row === 'back' ? slots : p.backSlots,
          },
        },
      };
      if (found.instance.attachedMp.length > 0) {
        next = orphanCardsForPlayer(next, found.playerId, found.instance.attachedMp, {
          forceMp: true,
          reason: `${found.instance.card.name} banished`,
        });
      }
      if (found.instance.banishedUnder.length > 0) {
        next = releaseBanishedUnder(next, found.instance, `${found.instance.card.name} banished`);
      }
      const baseCard = found.instance.mimicOriginalCard ?? found.instance.card;
      next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        banishedUnder: [
          ...inst.banishedUnder,
          {
            card: baseCard,
            originalOwner: found.playerId,
            originalRow: found.row,
            originalSlotIndex: found.slotIndex,
            returnAtNextEnd: true,
          },
        ],
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: banished ${baseCard.name} underneath ${context.sourceCard.name} (will replay at start of next End phase).`
      );
    }

    case 'IMMORTAL_CONSTRUCT_RETALIATE_AND_DRAIN': {
      const ref = refs[0];
      if (ref && ref.kind === 'BOARD_CARD' && next.stage !== 'GAME_OVER') {
        next = applyDamageToBoardCard(
          next,
          ref.instanceId,
          op.amount,
          `${context.sourceCard.name} (Auto Retaliate)`,
          context.actor,
          { sourceInstanceId: context.sourceInstanceId ?? undefined }
        ).state;
      }
      if (context.sourceInstanceId && findBoardInstance(next, context.sourceInstanceId)) {
        const drainInfo = collectDrainSourceCandidates(next, context.sourceInstanceId, op.amount);
        const effDrain = Math.min(op.amount, drainInfo.totalAvailable);
        if (effDrain > 0 && drainInfo.needsChoice) {
          return {
            ...next,
            lastError: null,
            pendingPrompt: {
              kind: 'CHOOSE_COST_CARDS',
              player: context.actor,
              title: `${context.sourceCard.name} — Choose ${effDrain} MP to Drain`,
              description: `Choose which ${effDrain} attached MP or reserve HP point${effDrain > 1 ? 's' : ''} to Drain after retaliating.`,
              minTargets: effDrain,
              maxTargets: effDrain,
              candidates: drainInfo.candidates,
              continuation: {
                kind: 'DRAIN_SOURCES',
                sourceInstanceId: context.sourceInstanceId,
                amount: effDrain,
                thenOps: [],
                remainingOps: [],
                context,
                mode: {
                  kind: 'IMMORTAL_RETALIATE_DONE',
                  sourceLabel: op.sourceLabel,
                  actor: op.actor,
                  isBattleDamage: op.isBattleDamage,
                },
              },
            },
          };
        }
        const drained = drainAttachedMp(next, context.sourceInstanceId, op.amount, api);
        next = pushEvent(
          drained.state,
          op.actor,
          op.isBattleDamage ? 'COMBAT' : 'EFFECT',
          `${context.sourceCard.name} took ${op.amount} damage from ${op.sourceLabel} → retaliated & Drained ${drained.drained} MP.`
        );
      }
      return next;
    }

    case 'NOBLE_REDIRECT_EFFECT': {
      const applied = applyTargetedEffectOp(
        next,
        op.activeOp,
        refs,
        op.originalContext,
        cardCatalog
      );
      if (applied.pendingPrompt) return applied;
      return runEffectOps(applied, op.remainingOps, op.originalContext, cardCatalog);
    }

    case 'NOBLE_REDIRECT_ATTACK': {
      const ref = refs[0];
      if (!ref) return next;
      if (ref.kind === 'PLAYER') {
        return enqueueAttackOnChain(
          next,
          op.attackerOwner,
          op.attackerInstanceId,
          ref.playerId,
          null
        );
      }
      if (ref.kind === 'BOARD_CARD') {
        const tgtFound = findBoardInstance(next, ref.instanceId);
        if (!tgtFound) return next;
        // Check if redirected onto ANOTHER Noble (repeatable!)
        const hook = getCardHooks(tgtFound.instance.card)?.onTargetedByAttack;
        if (hook) {
          const allOther = collectLegalAttackTargets(
            next,
            op.attackerOwner,
            op.attackerInstanceId,
            ref.instanceId
          );
          const intercepted = hook({
            state: next,
            self: tgtFound.instance,
            owner: tgtFound.playerId,
            attackerInstanceId: op.attackerInstanceId,
            attackerOwner: op.attackerOwner,
            hasOtherLegalTarget: allOther.length > 0,
          });
          if (intercepted) return intercepted;
        }
        return enqueueAttackOnChain(
          next,
          op.attackerOwner,
          op.attackerInstanceId,
          tgtFound.playerId,
          ref.instanceId
        );
      }
      return next;
    }

    default:
      return next;
  }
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

export function runEffectOps(
  state: MatchState,
  ops: EffectOp[],
  context: EffectContext,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = state;
  const api = getEngineOpsApi();

  for (let i = 0; i < ops.length; i++) {
    if (next.stage === 'GAME_OVER') return next;
    const op = ops[i];
    const remainingOps = ops.slice(i + 1);

    switch (op.op) {
      case 'UNEXHAUST_SELF': {
        if (context.sourceInstanceId) {
          next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
            ...inst,
            exhausted: false,
          }));
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name} (Play): entered play unexhausted.`
          );
        }
        break;
      }

      case 'GAIN_SELF_HP': {
        if (context.sourceInstanceId) {
          const found = findBoardInstance(next, context.sourceInstanceId);
          if (found && found.instance.currentHp !== null) {
            const newHp = found.instance.currentHp + op.amount;
            const newMax = Math.max(found.instance.maxHp ?? newHp, newHp);
            next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
              ...inst,
              currentHp: newHp,
              maxHp: newMax,
            }));
            next = pushEvent(
              next,
              context.actor,
              'EFFECT',
              `${context.sourceCard.name} gained +${op.amount} HP (now ${newHp} HP).`
            );
          }
        }
        break;
      }

      case 'GAIN_PLAYER_HP': {
        const pid = op.target === 'actor' ? context.actor : otherPlayer(context.actor);
        const targetP = next.players[pid];
        const newLife = targetP.life + op.amount;
        next = {
          ...next,
          players: {
            ...next.players,
            [pid]: {
              ...targetP,
              life: newLife,
              maxLife: Math.max(targetP.maxLife, newLife),
            },
          },
        };
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} raised ${targetP.name}'s HP by +${op.amount} (${targetP.life} → ${newLife}).`
        );
        break;
      }

      case 'SET_SELF_ATK_TEMP': {
        if (context.sourceInstanceId) {
          const found = findBoardInstance(next, context.sourceInstanceId);
          if (found) {
            const prevAtk = found.instance.tempAtkRestore
              ? found.instance.tempAtkRestore.prevAtk
              : found.instance.currentAtk;
            next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
              ...inst,
              currentAtk: op.value,
              tempAtkRestore: { prevAtk, untilPhase: op.untilPhase },
            }));
            next = pushEvent(
              next,
              context.actor,
              'EFFECT',
              `${context.sourceCard.name} temporarily set ATK to ${op.value} (until ${
                op.untilPhase === 'END_OF_TURN' ? 'End of Turn' : PHASE_LABELS[op.untilPhase]
              }).`
            );
          }
        }
        break;
      }

      case 'DRAW_CARDS': {
        if (op.ifSelfHpAtLeast !== undefined && context.sourceInstanceId) {
          const found = findBoardInstance(next, context.sourceInstanceId);
          if (!found || (found.instance.currentHp ?? 0) < op.ifSelfHpAtLeast) {
            break;
          }
        }
        const pid = op.target === 'actor' ? context.actor : otherPlayer(context.actor);
        next = drawCardsForPlayer(next, pid, op.count, context.sourceCard.name);
        break;
      }

      case 'ADJUST_RESOURCE': {
        const actor = next.players[context.actor];
        const minVal = op.key === 'kingdomLv' ? 1 : 0;
        const nextVal = Math.max(minVal, actor.resources[op.key] + op.delta);
        next = {
          ...next,
          players: {
            ...next.players,
            [context.actor]: {
              ...actor,
              kingdomLeveledThisTurn:
                op.key === 'kingdomLv' && op.delta > 0 ? true : actor.kingdomLeveledThisTurn,
              resources: {
                ...actor.resources,
                [op.key]: nextVal,
              },
            },
          },
        };
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: ${op.key} ${op.delta >= 0 ? `+${op.delta}` : op.delta} (now ${nextVal}).`
        );
        break;
      }

      case 'ADD_DUR_TO_NAMED_CARD': {
        const actor = next.players[context.actor];
        const match = [...actor.frontSlots, ...actor.backSlots].find(
          (inst) => inst !== null && inst.card.id === op.cardId && inst.currentDur !== null
        );
        if (match) {
          const after = Math.max(0, (match.currentDur ?? 0) + op.delta);
          next = updateBoardInstance(next, match.instanceId, (inst) => ({
            ...inst,
            currentDur: after,
          }));
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: added +${op.delta} DUR to active ${match.card.name} (now ${after} DUR).`
          );
        }
        break;
      }

      case 'GRANT_PAY': {
        const actor = next.players[context.actor];
        if (actor.activePayDiscount !== null) {
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `Cannot stack activatable Pay: ${actor.activePayDiscount.sourceName} Pay ${actor.activePayDiscount.amount} is already pending.`
          );
          break;
        }
        next = {
          ...next,
          players: {
            ...next.players,
            [context.actor]: {
              ...actor,
              activePayDiscount: {
                amount: op.amount,
                filter: op.filter,
                sourceName: context.sourceCard.name,
              },
            },
          },
        };
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: granted Pay ${op.amount} (${op.filter}) for next eligible card play.`
        );
        if (op.destroySelfAfter && context.sourceInstanceId) {
          const selfFound = findBoardInstance(next, context.sourceInstanceId);
          if (selfFound) {
            next = destroyBoardCard(
              next,
              selfFound.playerId,
              selfFound.row,
              selfFound.slotIndex,
              'SYSTEM',
              `destroyed by ${context.sourceCard.name} Pay`,
              { fromCardOrFactionEffect: true }
            );
          }
        }
        break;
      }

      case 'GRANT_DEATHTOUCH_EOT': {
        if (context.sourceInstanceId) {
          next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
            ...inst,
            deathtouchUntilEot: true,
          }));
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: armed demolition charge (next battle destroys opponent & self).`
          );
        }
        break;
      }

      case 'GRANT_PREVENT_DAMAGE_CHARGE': {
        if (context.sourceInstanceId) {
          next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
            ...inst,
            preventDamageCharges: inst.preventDamageCharges + op.count,
          }));
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: gained ${op.count} damage-prevention charge.`
          );
        }
        break;
      }

      case 'PREVENT_BATTLE_DAMAGE_UNTIL_START': {
        const actor = next.players[context.actor];
        next = {
          ...next,
          players: {
            ...next.players,
            [context.actor]: { ...actor, preventBattleDamageUntilStart: true },
          },
        };
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: ${actor.name} will prevent battle damage until their next Start phase.`
        );
        break;
      }

      case 'CREATE_MP_FROM_DECK_TOP': {
        const actor = next.players[context.actor];
        const take = Math.min(op.count, actor.deck.length);
        if (take > 0) {
          const drawnMp = actor.deck.slice(0, take).map((c) => ({ ...c, isMpCard: true }));
          next = {
            ...next,
            players: {
              ...next.players,
              [context.actor]: {
                ...actor,
                deck: actor.deck.slice(take),
                hand: [...actor.hand, ...drawnMp],
              },
            },
          };
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: turned top ${take} Deck card(s) into MP in Hand.`
          );
        }
        break;
      }

      case 'MILL_TO_OBLIVION': {
        if (op.targetPlayer === 'choose') {
          const candidates = collectTargetCandidates(next, 'PLAYER_ONLY', context, {
            isDamageEffect: false,
          });
          const res = promptZoneSelection(
            next,
            op,
            remainingOps,
            context,
            candidates,
            'no legal player target available.'
          );
          if (res.paused) return res.state;
          next = res.state;
          break;
        }
        const pid =
          op.targetPlayer === 'opponent' ? otherPlayer(context.actor) : context.actor;
        const targetP = next.players[pid];
        const take = Math.min(op.count, targetP.deck.length);
        if (take > 0) {
          const milled = targetP.deck.slice(0, take).map((c) => ({ ...c, isMpCard: false }));
          next = {
            ...next,
            players: {
              ...next.players,
              [pid]: {
                ...targetP,
                deck: targetP.deck.slice(take),
                oblivion: [...milled.reverse(), ...targetP.oblivion],
              },
            },
          };
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: obliterated top ${take} card(s) of ${targetP.name}'s Deck.`
          );
        }
        break;
      }

      case 'OBLITERATE_SELF_AND_DRAW': {
        if (context.sourceInstanceId) {
          const found = findBoardInstance(next, context.sourceInstanceId);
          if (found) {
            next = obliterateBoardCard(
              next,
              found.playerId,
              found.row,
              found.slotIndex,
              context.actor,
              `self-obliterated by ${context.sourceCard.name}`,
              { fromCardOrFactionEffect: true }
            );
          }
        }
        next = drawCardsForPlayer(next, context.actor, op.count, context.sourceCard.name);
        break;
      }

      case 'RETURN_BOTTOM_DISCARD_TO_HAND': {
        const actor = next.players[context.actor];
        if (actor.discard.length > 0) {
          const bottomCard = actor.discard[actor.discard.length - 1];
          next = {
            ...next,
            players: {
              ...next.players,
              [context.actor]: {
                ...actor,
                discard: actor.discard.slice(0, -1),
                hand: [...actor.hand, bottomCard],
              },
            },
          };
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: returned bottom Discard card (${bottomCard.name}) to Hand.`
          );
        }
        break;
      }

      case 'MERCENARY_SURVIVE': {
        const actor = next.players[context.actor];
        const newLv = Math.max(1, actor.resources.kingdomLv - 2);
        next = {
          ...next,
          players: {
            ...next.players,
            [context.actor]: {
              ...actor,
              resources: { ...actor.resources, kingdomLv: newLv },
            },
          },
        };
        if (context.sourceInstanceId) {
          next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
            ...inst,
            currentHp: Math.max(1, inst.currentHp ?? 1),
          }));
        }
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} survived! Lowered Kingdom LV ${actor.resources.kingdomLv} → ${newLv}.`
        );
        break;
      }

      case 'MERCENARY_DIE': {
        if (context.sourceInstanceId) {
          const found = findBoardInstance(next, context.sourceInstanceId);
          if (found) {
            if (op.obliterate) {
              next = obliterateBoardCard(
                next,
                found.playerId,
                found.row,
                found.slotIndex,
                op.destroyer,
                op.reason,
                { bypassSave: true }
              );
            } else {
              next = destroyBoardCard(
                next,
                found.playerId,
                found.row,
                found.slotIndex,
                op.destroyer,
                op.reason,
                { bypassSave: true }
              );
            }
          }
        }
        break;
      }

      case 'CONVERT_SELF_TO_MP': {
        if (context.sourceInstanceId) {
          next = convertBoardCardToMp(next, context.actor, context.sourceInstanceId, {
            fromEffect: true,
          });
        }
        break;
      }

      case 'DRAIN_EXACT': {
        if (!context.sourceInstanceId) break;
        const drainInfo = collectDrainSourceCandidates(next, context.sourceInstanceId, op.amount);
        if (drainInfo.totalAvailable < op.amount) {
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `${context.sourceCard.name} needed Drain ${op.amount} MP (only ${drainInfo.totalAvailable} available).`
          );
          break;
        }
        if (drainInfo.needsChoice) {
          return {
            ...next,
            lastError: null,
            pendingPrompt: {
              kind: 'CHOOSE_COST_CARDS',
              player: context.actor,
              title: `${context.sourceCard.name} — Choose ${op.amount} MP to Drain`,
              description: `Choose which ${op.amount} attached MP or reserve HP point${op.amount > 1 ? 's' : ''} to spend for Drain ${op.amount}.`,
              minTargets: op.amount,
              maxTargets: op.amount,
              candidates: drainInfo.candidates,
              continuation: {
                kind: 'DRAIN_SOURCES',
                sourceInstanceId: context.sourceInstanceId,
                amount: op.amount,
                thenOps: op.thenOps,
                remainingOps,
                context,
                mode: { kind: 'STANDARD' },
              },
            },
          };
        }
        const drained = drainAttachedMp(next, context.sourceInstanceId, op.amount, api);
        if (drained.drained < op.amount) {
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `${context.sourceCard.name} needed Drain ${op.amount} MP (only ${drained.drained} available).`
          );
          break;
        }
        next = pushEvent(
          drained.state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} Drained ${drained.drained} MP.`
        );
        return runEffectOps(next, [...op.thenOps, ...remainingOps], context, cardCatalog);
      }

      case 'DRAIN_UP_TO': {
        if (!context.sourceInstanceId) break;
        const found = findBoardInstance(next, context.sourceInstanceId);
        if (!found) break;
        const reserveMp = getReserveMpForPlayer(next.players[context.actor]);
        const maxAvail = Math.min(op.maxDrain, found.instance.attachedMp.length + reserveMp);
        if (maxAvail <= 0) {
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: no attached MP available to Drain.`
          );
          break;
        }
        const options: Array<{ label: string; ops: EffectOp[] }> = [];
        for (let x = 1; x <= maxAvail; x++) {
          if (op.mode === 'SIPHON_DAMAGE_AND_RECOVER_MP') {
            options.push({
              label: `Drain ${x} MP → Deal ${x} DMG to another card & recover 1 MP from Discard`,
              ops: [
                {
                  op: 'DRAIN_EXACT',
                  amount: x,
                  thenOps: [
                    { op: 'DEAL_DAMAGE', amount: x, filter: 'OTHER_BOARD_CARD', maxTargets: 1 },
                    { op: 'RECOVER_MP_FROM_DISCARD', count: 1 },
                  ],
                },
              ],
            });
          } else {
            options.push({
              label: `Drain ${x} MP → Heal a target up to ${x + 1} missing HP`,
              ops: [
                {
                  op: 'DRAIN_EXACT',
                  amount: x,
                  thenOps: [{ op: 'HEAL_TARGET_FULL', amount: x + 1, filter: 'ANY_TARGET' }],
                },
              ],
            });
          }
        }
        options.push({
          label: 'Skip (Drain 0 MP)',
          ops: [],
        });
        return {
          ...next,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: context.actor,
            title: `${context.sourceCard.name} — Choose Drain Amount`,
            description: `Select how many attached MP to Drain (0–${maxAvail}).`,
            options,
            remainingOps,
            context,
          },
        };
      }

      case 'FIRESTORM_BARRAGE': {
        if (context.sourceInstanceId) {
          next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
            ...inst,
            firestormDestroysThisTurn: 0,
          }));
        }
        const barrageOps: EffectOp[] = [
          {
            op: 'DEAL_DAMAGE',
            amount: 3,
            filter: 'ANY_BOARD_CARD',
            minTargets: 0,
            maxTargets: 1,
            optionalChainGroup: 'firestorm-dmg',
          },
          {
            op: 'DEAL_DAMAGE',
            amount: 2,
            filter: 'ANY_BOARD_CARD',
            minTargets: 0,
            maxTargets: 1,
            optionalChainGroup: 'firestorm-dmg',
          },
          {
            op: 'DEAL_DAMAGE',
            amount: 1,
            filter: 'ANY_BOARD_CARD',
            minTargets: 0,
            maxTargets: 1,
            optionalChainGroup: 'firestorm-dmg',
          },
          { op: 'DESTROY_TARGET', filter: 'OTHER_SPELL', minTargets: 0, maxTargets: 1 },
        ];
        return runEffectOps(next, [...barrageOps, ...remainingOps], context, cardCatalog);
      }

      case 'PLAY_FIRESTORM_DISCOUNTED': {
        const actor = next.players[context.actor];
        const openBack = actor.backSlots.findIndex(
          (s, idx) => s === null && !isSlotLocked(next, context.actor, 'back', idx)
        );
        if (openBack === -1) {
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `${context.sourceCard.name} (Hand) Pay 2 failed: no open unlocked Back slot.`
          );
          break;
        }
        const baseLv = parseKingdomLevelCost(context.sourceCard.cost) ?? 9;
        const extraPay = computePayDiscountForCard(actor, context.sourceCard);
        const effLv = Math.max(0, baseLv - (2 + extraPay));
        if (effLv > actor.resources.kingdomLv) {
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `${context.sourceCard.name} (Hand) Pay 2 requires Kingdom LV ${effLv} (current LV: ${actor.resources.kingdomLv}).`
          );
          break;
        }
        const inst = makeBoardInstance(
          `inst-${next.nextInstanceSeq}`,
          context.sourceCard,
          context.actor,
          'back',
          openBack,
          false,
          { firestormSelfFinalHit: true }
        );
        const nextBack = [...actor.backSlots];
        nextBack[openBack] = inst;
        next = {
          ...next,
          nextInstanceSeq: next.nextInstanceSeq + 1,
          players: {
            ...next.players,
            [context.actor]: {
              ...actor,
              backSlots: nextBack,
              activePayDiscount:
                actor.activePayDiscount &&
                doesCardMatchPayFilter(context.sourceCard, actor.activePayDiscount.filter)
                  ? null
                  : actor.activePayDiscount,
              playedMaxKingdomLvThisTurn: Math.max(actor.playedMaxKingdomLvThisTurn, baseLv),
            },
          },
        };
        next = pushEvent(
          next,
          context.actor,
          'RESOLVE',
          `${context.sourceCard.name} entered Back Slot ${openBack + 1} via (Hand) Pay 2 (final barrage hit targets ${actor.name} & destroys self)!`
        );
        break;
      }

      case 'CHOOSE_ONE': {
        return {
          ...next,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: context.actor,
            title: op.promptTitle,
            description: `Choose one effect for ${context.sourceCard.name}.`,
            options: op.options,
            remainingOps,
            context,
          },
        };
      }

      case 'SEARCH_DECK_TO_HAND': {
        const actor = next.players[context.actor];
        const kw = op.typeKeyword.toLowerCase();
        const candidates: PromptCandidate[] = [];
        actor.deck.forEach((card, index) => {
          if (card.type.toLowerCase().includes(kw)) {
            candidates.push({
              id: `deck:${index}`,
              label: `${card.name} (${card.id})`,
              sublabel: `${card.type} · Cost ${card.cost || '0'} · ${card.region}`,
              ref: { kind: 'DECK_INDEX', index },
            });
          }
        });
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          `no ${op.typeKeyword} cards found in Deck.`
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'RECOVER_MP_FROM_DISCARD': {
        const actor = next.players[context.actor];
        const candidates: PromptCandidate[] = [];
        actor.discard.forEach((c, index) => {
          if (c.isMpCard) {
            candidates.push({
              id: `disc:${context.actor}:${index}`,
              label: `MP (${c.name})`,
              sublabel: 'Facedown MP in Discard',
              ref: { kind: 'DISCARD_INDEX', owner: context.actor, index },
            });
          }
        });
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'no MP cards in Discard to recover.',
          { maxTargets: op.count }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'REVERT_HAND_MP': {
        const actor = next.players[context.actor];
        const candidates: PromptCandidate[] = [];
        actor.hand.forEach((c, index) => {
          if (c.isMpCard) {
            candidates.push({
              id: `hand:${context.actor}:${index}`,
              label: `MP (${c.name})`,
              sublabel: `${c.type} · Cost ${c.cost || '0'}`,
              ref: { kind: 'HAND_INDEX', owner: context.actor, index },
            });
          }
        });
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'no MP cards in Hand to revert.'
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'RECOVER_DISCARD_REVERT_TO_HAND':
      case 'RETURN_DISCARD_TO_DECK_BOTTOM': {
        const actor = next.players[context.actor];
        const candidates: PromptCandidate[] = actor.discard.map((c, index) => ({
          id: `disc:${context.actor}:${index}`,
          label: c.isMpCard ? `MP (${c.name})` : c.name,
          sublabel: `${c.type} · Cost ${c.cost || '0'}`,
          ref: { kind: 'DISCARD_INDEX', owner: context.actor, index },
        }));
        const res = promptZoneSelection(next, op, remainingOps, context, candidates, 'Discard is empty.');
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'ATTACH_OPPONENT_DISCARD_AS_MP': {
        const oppId = otherPlayer(context.actor);
        const opp = next.players[oppId];
        const candidates: PromptCandidate[] = opp.discard.map((c, index) => ({
          id: `disc:${oppId}:${index}`,
          label: c.name,
          sublabel: `${opp.name} Discard · ${c.type}`,
          ref: { kind: 'DISCARD_INDEX', owner: oppId, index },
        }));
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'opponent Discard is empty.',
          { maxTargets: op.count }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'MANA_LEECH_ATTACH_STOLEN': {
        const candidates = collectTargetCandidates(next, 'OWN_BOARD_CARD', context, {
          bypassProtection: true,
        });
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'no card on your field to attach stolen MP to.'
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'OBLITERATE_ANY_DISCARD_CARD': {
        const candidates: PromptCandidate[] = [];
        for (const pid of ['P1', 'P2'] as PlayerId[]) {
          const p = next.players[pid];
          p.discard.forEach((c, index) => {
            candidates.push({
              id: `disc:${pid}:${index}`,
              label: c.isMpCard ? `MP (${c.name})` : c.name,
              sublabel: `${p.name} Discard · ${c.type}`,
              ref: { kind: 'DISCARD_INDEX', owner: pid, index },
            });
          });
        }
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'both Discards are empty.'
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'RETURN_OBLIVION_TO_DECK_TOP':
      case 'RETURN_OBLIVION_TO_HAND': {
        const actor = next.players[context.actor];
        const candidates: PromptCandidate[] = actor.oblivion.map((c, index) => ({
          id: `ob:${context.actor}:${index}`,
          label: c.name,
          sublabel: `Oblivion · ${c.type} · Cost ${c.cost || '0'}`,
          ref: { kind: 'OBLIVION_INDEX', owner: context.actor, index },
        }));
        const res = promptZoneSelection(next, op, remainingOps, context, candidates, 'Oblivion is empty.');
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'OBLITERATE_HAND_CARD': {
        if (op.targetPlayer === 'choose') {
          const playerCands = collectTargetCandidates(next, 'PLAYER_ONLY', context, {
            isDamageEffect: false,
          }).filter((c) => c.ref.kind === 'PLAYER' && next.players[c.ref.playerId].hand.length > 0);
          const res = promptZoneSelection(
            next,
            op,
            remainingOps,
            context,
            playerCands,
            'no legal player with cards in hand.'
          );
          if (res.paused) return res.state;
          next = res.state;
          break;
        }
        const pid = op.targetPlayer === 'actor' ? context.actor : otherPlayer(context.actor);
        const p = next.players[pid];
        const candidates: PromptCandidate[] = p.hand.map((c, index) => ({
          id: `hand:${pid}:${index}`,
          label: c.isMpCard ? `MP (${c.name})` : c.name,
          sublabel: `${p.name} Hand · ${c.type}`,
          ref: { kind: 'HAND_INDEX', owner: pid, index },
        }));
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'target hand is empty.',
          { player: pid }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'STEAL_HAND_CARD_AS_MP': {
        const playerCands = collectTargetCandidates(next, 'PLAYER_ONLY', context, {
          isDamageEffect: false,
        }).filter((c) => c.ref.kind === 'PLAYER' && next.players[c.ref.playerId].hand.length > 0);
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          playerCands,
          'no legal player with cards in hand.'
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'ATTACH_OWN_BOARD_CARDS_TO_SELF': {
        const candidates = collectTargetCandidates(next, 'OWN_OTHER_BOARD_CARD', context, {
          bypassProtection: true,
        });
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'no other field cards to attach.',
          { minTargets: op.minTargets ?? 0, maxTargets: op.maxTargets }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'MIMIC_CHOOSE_FRONT_CARD': {
        const actor = next.players[context.actor];
        const hasOpenFront = actor.frontSlots.some(
          (s, idx) => s === null && !isSlotLocked(next, context.actor, 'front', idx)
        );
        if (!hasOpenFront) {
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `${context.sourceCard.name}: requires an open Front slot to transform into.`
          );
          break;
        }
        const candidates = collectTargetCandidates(next, 'ANY_FRONT_WITH_HP', context, {
          requireHpStat: true,
          isDamageEffect: false,
        });
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'no Front card with HP available to mimic.'
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'LOCKDOWN_MARK_SLOT': {
        if (!context.sourceInstanceId) break;
        const srcFound = findBoardInstance(next, context.sourceInstanceId);
        if (!srcFound) break;
        const availDrain =
          srcFound.instance.attachedMp.length + getReserveMpForPlayer(next.players[context.actor]);
        const candidates: PromptCandidate[] = [];
        for (const pid of ['P1', 'P2'] as PlayerId[]) {
          const p = next.players[pid];
          for (const row of ['front', 'back'] as BoardRow[]) {
            const slots = row === 'front' ? p.frontSlots : p.backSlots;
            slots.forEach((inst, slotIndex) => {
              const wasLastTurn = next.lastTurnLockedSlots.some(
                (m) =>
                  m.controller === context.actor &&
                  m.owner === pid &&
                  m.row === row &&
                  m.slotIndex === slotIndex
              );
              const cost = wasLastTurn ? 4 : 1;
              if (availDrain < cost) return;
              candidates.push({
                id: `slot:${pid}:${row}:${slotIndex}`,
                label: `${p.name} ${row === 'front' ? 'Front' : 'Back'} #${slotIndex + 1} (${inst ? inst.card.name : 'Empty'})`,
                sublabel: wasLastTurn ? 'Locked last turn → Drain 4 MP' : 'Drain 1 MP',
                ref: { kind: 'BOARD_SLOT', owner: pid, row, slotIndex },
              });
            });
          }
        }
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'not enough attached MP to lock any slot.'
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'RECKLESS_CASTER_OBLITERATE': {
        if (!context.sourceInstanceId) break;
        const actor = next.players[context.actor];
        const mpCands: PromptCandidate[] = [];
        actor.hand.forEach((c, idx) => {
          if (c.isMpCard) {
            mpCands.push({
              id: `mp-hand:${idx}`,
              label: `Hand MP (${c.name})`,
              sublabel: 'Hand MP Card',
              ref: { kind: 'MP_ZONE_CARD', zone: 'HAND', owner: context.actor, index: idx },
            });
          }
        });
        actor.discard.forEach((c, idx) => {
          if (c.isMpCard) {
            mpCands.push({
              id: `mp-disc:${idx}`,
              label: `Discard MP (${c.name})`,
              sublabel: 'Discard MP Card',
              ref: { kind: 'MP_ZONE_CARD', zone: 'DISCARD', owner: context.actor, index: idx },
            });
          }
        });
        if (mpCands.length === 0) {
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: no MP cards in Hand or Discard to obliterate.`
          );
          break;
        }
        return {
          ...next,
          pendingPrompt: {
            kind: 'CHOOSE_COST_CARDS',
            player: context.actor,
            title: `${context.sourceCard.name} — Obliterate X MP`,
            description: `Choose 1 to ${mpCands.length} MP card(s) from Hand or Discard to obliterate (will obliterate a field card with average cost <= X-1).`,
            minTargets: 1,
            maxTargets: mpCands.length,
            candidates: mpCands,
            continuation: {
              kind: 'RECKLESS_OBLITERATE_MP',
              sourceInstanceId: context.sourceInstanceId,
            },
          },
        };
      }

      case 'VOID_ANCHOR_AURA': {
        if (op.targetScope === 'ALL') {
          next = {
            ...next,
            discardToOblivionAuras: [
              ...next.discardToOblivionAuras,
              {
                sourceInstanceId: context.sourceInstanceId ?? 'void-anchor',
                controller: context.actor,
                targetPlayer: 'ALL',
                expiresOnEndOf: context.actor,
              },
            ],
          };
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: until ${next.players[context.actor].name}'s next End phase, any card entering any Discard is obliterated instead!`
          );
          break;
        }
        const playerCands = collectTargetCandidates(next, 'PLAYER_ONLY', context, {
          isDamageEffect: false,
        });
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          playerCands,
          'no legal player target for Void Anchor.'
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'BANISH_UNDER_SELF_UNTIL_END': {
        const candidates = collectTargetCandidates(next, 'OTHER_BOARD_CARD', context, {
          isDamageEffect: false,
        });
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'no legal board card to banish.'
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'CONJURE_OBL_SKIP_TO_REGROUP_REPLAY': {
        const actor = next.players[context.actor];
        const openBack = actor.backSlots.findIndex(
          (s, idx) => s === null && !isSlotLocked(next, context.actor, 'back', idx)
        );
        if (openBack === -1) {
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `${context.sourceCard.name} D (Obl): no open unlocked Back slot to replay into.`
          );
          break;
        }
        const obIdx =
          op.oblivionIndex >= 0 &&
          op.oblivionIndex < actor.oblivion.length &&
          actor.oblivion[op.oblivionIndex].id === context.sourceCard.id
            ? op.oblivionIndex
            : actor.oblivion.findIndex((c) => c.id === context.sourceCard.id);
        if (obIdx === -1) break;
        const card = { ...actor.oblivion[obIdx], isMpCard: false };
        const freshInst = makeBoardInstance(
          `inst-${next.nextInstanceSeq}`,
          card,
          context.actor,
          'back',
          openBack,
          false
        );
        const nextBack = [...actor.backSlots];
        nextBack[openBack] = freshInst;
        next = {
          ...next,
          phase: 'R',
          nextInstanceSeq: next.nextInstanceSeq + 1,
          players: {
            ...next.players,
            [context.actor]: {
              ...actor,
              oblivion: actor.oblivion.filter((_, idx) => idx !== obIdx),
              backSlots: nextBack,
            },
          },
        };
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${card.name} D (Obl): skipped to Regroup (R) phase and replayed ${card.name} for free into Back Slot ${openBack + 1}!`
        );
        break;
      }

      case 'OVERLOAD_OBL_RETURN_TO_HAND': {
        const actor = next.players[context.actor];
        if (actor.deck.length < 1 || actor.discard.length < 1) {
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `${context.sourceCard.name} E (Obl): requires at least 1 card in Deck and 1 card in Discard.`
          );
          break;
        }
        const obIdx =
          op.oblivionIndex >= 0 &&
          op.oblivionIndex < actor.oblivion.length &&
          actor.oblivion[op.oblivionIndex].id === context.sourceCard.id
            ? op.oblivionIndex
            : actor.oblivion.findIndex((c) => c.id === context.sourceCard.id);
        if (obIdx === -1) break;
        const returnedCard = { ...actor.oblivion[obIdx], isMpCard: false };
        const [topDeck, ...restDeck] = actor.deck;
        const [topDiscard, ...restDiscard] = actor.discard;
        const remOb = actor.oblivion.filter((_, idx) => idx !== obIdx);
        next = {
          ...next,
          players: {
            ...next.players,
            [context.actor]: {
              ...actor,
              deck: restDeck,
              discard: restDiscard,
              hand: [...actor.hand, returnedCard],
              oblivion: [
                { ...topDeck, isMpCard: false },
                { ...topDiscard, isMpCard: false },
                ...remOb,
              ],
            },
          },
        };
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${returnedCard.name} E (Obl): obliterated ${topDeck.name} (Deck) and ${topDiscard.name} (Discard), returning ${returnedCard.name} to Hand!`
        );
        break;
      }

      case 'DECONSTRUCTOR_BOOST_BUILDING_DMG': {
        let totalDmg = op.baseAmount;
        if (op.drainCost > 0 && context.sourceInstanceId) {
          const drainInfo = collectDrainSourceCandidates(next, context.sourceInstanceId, op.drainCost);
          if (drainInfo.totalAvailable >= op.drainCost && drainInfo.needsChoice) {
            return {
              ...next,
              lastError: null,
              pendingPrompt: {
                kind: 'CHOOSE_COST_CARDS',
                player: context.actor,
                title: `${context.sourceCard.name} — Choose ${op.drainCost} MP to Drain`,
                description: `Choose which ${op.drainCost} attached MP or reserve HP point${op.drainCost > 1 ? 's' : ''} to Drain for +${op.bonusAmount} building damage.`,
                minTargets: op.drainCost,
                maxTargets: op.drainCost,
                candidates: drainInfo.candidates,
                continuation: {
                  kind: 'DRAIN_SOURCES',
                  sourceInstanceId: context.sourceInstanceId,
                  amount: op.drainCost,
                  thenOps: [],
                  remainingOps,
                  context,
                  mode: {
                    kind: 'DECONSTRUCTOR_BOOST',
                    targetInstanceId: op.targetInstanceId,
                    baseAmount: op.baseAmount,
                    bonusAmount: op.bonusAmount,
                    sourceLabel: op.sourceLabel,
                    actor: op.actor,
                    isBattleDamage: op.isBattleDamage,
                    isFrontSource: op.isFrontSource,
                  },
                },
              },
            };
          }
          const drained = drainAttachedMp(next, context.sourceInstanceId, op.drainCost, api);
          if (drained.drained >= op.drainCost) {
            next = drained.state;
            totalDmg += op.bonusAmount;
            next = pushEvent(
              next,
              context.actor,
              'EFFECT',
              `${context.sourceCard.name} (Auto): Drained ${op.drainCost} MP for +${op.bonusAmount} building damage (${totalDmg} total)!`
            );
          }
        }
        next = applyDamageToBoardCard(
          next,
          op.targetInstanceId,
          totalDmg,
          op.sourceLabel,
          op.actor,
          {
            isBattleDamage: op.isBattleDamage,
            isFrontSource: op.isFrontSource,
            sourceInstanceId: context.sourceInstanceId ?? undefined,
            bypassDeconstructorPrompt: true,
          }
        ).state;
        break;
      }

      case 'PUPPETED_GOLEM_PREVENT': {
        if (!context.sourceInstanceId) break;
        const ownerState = next.players[context.actor];
        const allHandIndices = ownerState.hand.map((_, idx) => idx);
        if (allHandIndices.length < op.amount) {
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `${context.sourceCard.name}: need ${op.amount} cards in hand to discard.`
          );
          break;
        }
        return {
          ...next,
          pendingPrompt: {
            kind: 'CHOOSE_COST_CARDS',
            player: context.actor,
            title: `${context.sourceCard.name} — Discard ${op.amount} Card(s) to Prevent Damage`,
            description: `Choose ${op.amount} card(s) from your hand to discard, preventing ${op.amount} damage and gaining +${op.amount + 1} ATK until End of Turn.`,
            minTargets: op.amount,
            maxTargets: op.amount,
            candidates: buildHandCostCandidates(ownerState, allHandIndices, 'puppet-hand'),
            continuation: {
              kind: 'PUPPETED_DISCARD_X',
              sourceInstanceId: context.sourceInstanceId,
              amount: op.amount,
              sourceLabel: op.sourceLabel,
              actor: op.actor,
            },
          },
        };
      }

      case 'PUPPETED_GOLEM_TAKE': {
        if (!context.sourceInstanceId) break;
        next = applyDamageToBoardCard(
          next,
          context.sourceInstanceId,
          op.amount,
          op.sourceLabel,
          op.actor,
          {
            isBattleDamage: op.isBattleDamage,
            isFrontSource: op.isFrontSource,
            isSpellDamage: op.isSpellDamage,
            sourceInstanceId: op.sourceInstanceId,
            bypassPuppetedPrompt: true,
          }
        ).state;
        break;
      }

      case 'IMMORTAL_CONSTRUCT_RETALIATE_AND_DRAIN': {
        const candidates = collectTargetCandidates(next, 'OTHER_BOARD_CARD', context, {
          requireHpStat: true,
          isDamageEffect: true,
        });
        if (candidates.length === 0) {
          if (context.sourceInstanceId && findBoardInstance(next, context.sourceInstanceId)) {
            const drainInfo = collectDrainSourceCandidates(next, context.sourceInstanceId, op.amount);
            const effDrain = Math.min(op.amount, drainInfo.totalAvailable);
            if (effDrain > 0 && drainInfo.needsChoice) {
              return {
                ...next,
                lastError: null,
                pendingPrompt: {
                  kind: 'CHOOSE_COST_CARDS',
                  player: context.actor,
                  title: `${context.sourceCard.name} — Choose ${effDrain} MP to Drain`,
                  description: `Choose which ${effDrain} attached MP or reserve HP point${effDrain > 1 ? 's' : ''} to Drain.`,
                  minTargets: effDrain,
                  maxTargets: effDrain,
                  candidates: drainInfo.candidates,
                  continuation: {
                    kind: 'DRAIN_SOURCES',
                    sourceInstanceId: context.sourceInstanceId,
                    amount: effDrain,
                    thenOps: [],
                    remainingOps,
                    context,
                    mode: {
                      kind: 'IMMORTAL_RETALIATE_DONE',
                      sourceLabel: op.sourceLabel,
                      actor: op.actor,
                      isBattleDamage: op.isBattleDamage,
                    },
                  },
                },
              };
            }
            const drained = drainAttachedMp(next, context.sourceInstanceId, op.amount, api);
            next = pushEvent(
              drained.state,
              op.actor,
              op.isBattleDamage ? 'COMBAT' : 'EFFECT',
              `${context.sourceCard.name} took ${op.amount} damage from ${op.sourceLabel} → Drained ${drained.drained} MP.`
            );
          }
          break;
        }
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'no other card with HP to deal damage to.'
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'NOBLE_REDIRECT_EFFECT': {
        const nobleFound = findBoardInstance(next, op.nobleInstanceId);
        if (!nobleFound) break;
        const owner = nobleFound.playerId;
        const p = next.players[owner];
        if (p.resources.kingdomLv <= 1) {
          next = pushEvent(
            next,
            owner,
            'ERROR',
            `${nobleFound.instance.card.name}: Kingdom LV must be > 1 to lower LV by 1.`
          );
          break;
        }
        const newLv = p.resources.kingdomLv - 1;
        next = {
          ...next,
          players: {
            ...next.players,
            [owner]: { ...p, resources: { ...p.resources, kingdomLv: newLv } },
          },
        };
        next = pushEvent(
          next,
          owner,
          'EFFECT',
          `${nobleFound.instance.card.name} (Auto): lowered ${p.name}'s LV (${p.resources.kingdomLv} → ${newLv}) to redirect ${op.originalContext.sourceCard.name}!`
        );
        const origFilter: TargetFilter =
          'filter' in op.activeOp && op.activeOp.op !== 'GRANT_PAY'
            ? op.activeOp.filter
            : 'ANY_BOARD_CARD';
        const allCands = collectTargetCandidates(next, origFilter, op.originalContext, {
          maxHp: op.activeOp.op === 'DESTROY_TARGET' ? op.activeOp.maxHp : undefined,
          requireDurStat: op.activeOp.op === 'MODIFY_DUR',
          requireHpStat:
            op.activeOp.op === 'DEAL_DAMAGE' ||
            op.activeOp.op === 'HEAL_TARGET_FULL' ||
            op.activeOp.op === 'GAIN_TARGET_HP' ||
            op.activeOp.op === 'CHARGER_PLAY_ATTACK',
          requireAtkStat: op.activeOp.op === 'MODIFY_TARGET_ATK',
          isDamageEffect:
            op.activeOp.op === 'DEAL_DAMAGE' || op.activeOp.op === 'CHARGER_PLAY_ATTACK',
        }).filter(
          (c) => !(c.ref.kind === 'BOARD_CARD' && c.ref.instanceId === op.nobleInstanceId)
        );
        const res = promptZoneSelection(
          next,
          op,
          [],
          { actor: owner, sourceCard: nobleFound.instance.card, sourceInstanceId: op.nobleInstanceId },
          allCands,
          'no other legal target to redirect to.',
          {
            player: owner,
            title: `${nobleFound.instance.card.name} — Choose Redirect Target`,
            description: `Choose a different legal target for ${op.originalContext.sourceCard.name}.`,
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'NOBLE_ACCEPT_EFFECT': {
        const applied = applyTargetedEffectOp(
          next,
          op.activeOp,
          [{ kind: 'BOARD_CARD', instanceId: op.nobleInstanceId }],
          op.originalContext,
          cardCatalog
        );
        if (applied.pendingPrompt) return applied;
        return runEffectOps(applied, op.remainingOps, op.originalContext, cardCatalog);
      }

      case 'NOBLE_REDIRECT_ATTACK': {
        const nobleFound = findBoardInstance(next, op.nobleInstanceId);
        if (!nobleFound) break;
        const owner = nobleFound.playerId;
        const p = next.players[owner];
        if (p.resources.kingdomLv <= 1) break;
        const newLv = p.resources.kingdomLv - 1;
        next = {
          ...next,
          players: {
            ...next.players,
            [owner]: { ...p, resources: { ...p.resources, kingdomLv: newLv } },
          },
        };
        next = pushEvent(
          next,
          owner,
          'EFFECT',
          `${nobleFound.instance.card.name} (Auto): lowered ${p.name}'s LV (${p.resources.kingdomLv} → ${newLv}) to redirect the attack!`
        );
        const cands = collectLegalAttackTargets(
          next,
          op.attackerOwner,
          op.attackerInstanceId,
          op.nobleInstanceId
        );
        const res = promptZoneSelection(
          next,
          op,
          [],
          { actor: owner, sourceCard: nobleFound.instance.card, sourceInstanceId: op.nobleInstanceId },
          cands,
          'no other legal attack target.',
          {
            player: owner,
            title: `${nobleFound.instance.card.name} — Redirect Attack Target`,
            description: 'Choose a different legal target for the incoming attack.',
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'NOBLE_ACCEPT_ATTACK': {
        const nobleFound = findBoardInstance(next, op.nobleInstanceId);
        if (!nobleFound) break;
        next = enqueueAttackOnChain(
          next,
          op.attackerOwner,
          op.attackerInstanceId,
          nobleFound.playerId,
          op.nobleInstanceId
        );
        break;
      }

      case 'NUMB_KEEP_EXHAUSTED': {
        const drainInfo = collectDrainSourceCandidates(next, op.numbInstanceId, 3);
        if (drainInfo.totalAvailable >= 3 && drainInfo.needsChoice) {
          return {
            ...next,
            lastError: null,
            pendingPrompt: {
              kind: 'CHOOSE_COST_CARDS',
              player: context.actor,
              title: `${context.sourceCard.name} — Choose 3 MP to Drain`,
              description:
                'Choose which 3 attached MP or reserve HP points to spend to keep the marked card exhausted.',
              minTargets: 3,
              maxTargets: 3,
              candidates: drainInfo.candidates,
              continuation: {
                kind: 'DRAIN_SOURCES',
                sourceInstanceId: op.numbInstanceId,
                amount: 3,
                thenOps: [],
                remainingOps,
                context,
                mode: { kind: 'NUMB_KEEP_EXHAUSTED', targetInstanceId: op.targetInstanceId },
              },
            },
          };
        }
        const drained = drainAttachedMp(next, op.numbInstanceId, 3, api);
        if (drained.drained < 3) {
          next = updateBoardInstance(next, op.targetInstanceId, (inst) => ({
            ...inst,
            exhausted: false,
          }));
          break;
        }
        next = drained.state;
        // Reset all marks placed by this Numb instance across both boards
        for (const pid of ['P1', 'P2'] as PlayerId[]) {
          const p = next.players[pid];
          const clearMark = (s: typeof p.frontSlots[number]) =>
            s
              ? {
                  ...s,
                  markedByInstanceIds: s.markedByInstanceIds.filter((id) => id !== op.numbInstanceId),
                }
              : null;
          next = {
            ...next,
            players: {
              ...next.players,
              [pid]: {
                ...p,
                frontSlots: p.frontSlots.map(clearMark),
                backSlots: p.backSlots.map(clearMark),
              },
            },
          };
        }
        const targetFound = findBoardInstance(next, op.targetInstanceId);
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} (Auto): Drained 3 MP to keep ${targetFound?.instance.card.name ?? 'target'} exhausted and reset all marks!`
        );
        break;
      }

      case 'NUMB_ALLOW_UNEXHAUST': {
        const targetFound = findBoardInstance(next, op.targetInstanceId);
        if (targetFound) {
          next = updateBoardInstance(next, op.targetInstanceId, (inst) => ({
            ...inst,
            exhausted: false,
          }));
          next = pushEvent(
            next,
            context.actor,
            'INFO',
            `${targetFound.instance.card.name} unexhausted (mark not triggered).`
          );
        }
        break;
      }

      case 'UNIQUE_DESTROY_EXISTING': {
        const existingFound = findBoardInstance(next, op.existingInstanceId);
        if (existingFound) {
          next = destroyBoardCard(
            next,
            existingFound.playerId,
            existingFound.row,
            existingFound.slotIndex,
            'SYSTEM',
            `Unique rule conflict (${op.stackItem.card.name})`
          );
        }
        const item = op.stackItem;
        const actor = next.players[item.actor];
        const slots = item.targetRow === 'front' ? [...actor.frontSlots] : [...actor.backSlots];
        if (slots[item.targetSlotIndex] !== null) {
          next = sendCardToDiscard(next, item.actor, item.card);
          break;
        }
        const isMinion = item.card.type.toLowerCase().includes('minion');
        const inst = makeBoardInstance(
          `inst-${next.nextInstanceSeq}`,
          item.card,
          item.actor,
          item.targetRow,
          item.targetSlotIndex,
          isMinion,
          {
            attachedMp: item.attachedMpOnPlay ? [...item.attachedMpOnPlay] : [],
            firestormSelfFinalHit: Boolean(item.firestormSelfFinalHit),
          }
        );
        slots[item.targetSlotIndex] = inst;
        const playedLv =
          item.card.faction === 'Kingdom' ? parseKingdomLevelCost(item.card.cost) ?? 0 : 0;
        next = {
          ...next,
          nextInstanceSeq: next.nextInstanceSeq + 1,
          players: {
            ...next.players,
            [item.actor]: {
              ...actor,
              frontSlots: item.targetRow === 'front' ? slots : actor.frontSlots,
              backSlots: item.targetRow === 'back' ? slots : actor.backSlots,
              playedMaxKingdomLvThisTurn: Math.max(actor.playedMaxKingdomLvThisTurn, playedLv),
            },
          },
        };
        next = pushEvent(
          next,
          item.actor,
          'RESOLVE',
          `Unique rule: replaced existing copy — ${item.card.name} entered ${item.targetRow} Slot ${item.targetSlotIndex + 1}.`
        );
        next = checkAttachedMpEmptyHook(next, inst.instanceId);
        const script = getCardScript(item.card);
        if (script?.onPlay && script.onPlay.length > 0) {
          next = runEffectOps(
            next,
            script.onPlay,
            { actor: item.actor, sourceCard: item.card, sourceInstanceId: inst.instanceId },
            cardCatalog
          );
        }
        break;
      }

      case 'UNIQUE_DESTROY_NEW': {
        const item = op.stackItem;
        next = sendCardToDiscard(next, item.actor, item.card);
        if (item.attachedMpOnPlay) {
          for (const mp of item.attachedMpOnPlay) {
            next = sendCardToDiscard(next, item.actor, mp, { forceMp: true });
          }
        }
        next = pushEvent(
          next,
          item.actor,
          'RESOLVE',
          `Unique rule: newly played ${item.card.name} was destroyed before (Play) effects.`
        );
        break;
      }

      case 'SHELTER_TARGETS':
      case 'LINK_PROTECT_TARGET':
      case 'CHARGER_PLAY_ATTACK':
      case 'REPLAY_OWN_BOARD_CARD':
      case 'REPLAY_TARGET_BOARD_CARD':
      case 'MODIFY_TARGET_ATK':
      case 'OBLITERATE_TARGET':
      case 'DEAL_DAMAGE':
      case 'EXHAUST_TARGET':
      case 'UNEXHAUST_TARGET':
      case 'HEAL_TARGET_FULL':
      case 'GAIN_TARGET_HP':
      case 'MODIFY_DUR':
      case 'DESTROY_TARGET':
      case 'CANCEL_STACK_PLAY': {
        const filter =
          op.op === 'CANCEL_STACK_PLAY'
            ? op.spellsOnly
              ? 'STACK_SPELL_PLAY'
              : 'STACK_CARD_PLAY'
            : op.op === 'SHELTER_TARGETS'
              ? 'OWN_MINION'
              : op.op === 'CHARGER_PLAY_ATTACK'
                ? 'ENEMY_FRONT_CARD'
                : op.op === 'REPLAY_OWN_BOARD_CARD'
                  ? 'OWN_BOARD_CARD'
                  : op.filter;

        const candidates = collectTargetCandidates(next, filter, context, {
          maxHp: op.op === 'DESTROY_TARGET' ? op.maxHp : undefined,
          requireDurStat: op.op === 'MODIFY_DUR',
          requireHpStat:
            op.op === 'DEAL_DAMAGE' ||
            op.op === 'HEAL_TARGET_FULL' ||
            op.op === 'GAIN_TARGET_HP' ||
            op.op === 'CHARGER_PLAY_ATTACK',
          requireAtkStat: op.op === 'MODIFY_TARGET_ATK',
          isDamageEffect: op.op === 'DEAL_DAMAGE' || op.op === 'CHARGER_PLAY_ATTACK',
          bypassProtection: op.op === 'SHELTER_TARGETS' || op.op === 'LINK_PROTECT_TARGET',
        });

        const requestedMax =
          op.op === 'DEAL_DAMAGE' ||
          op.op === 'EXHAUST_TARGET' ||
          op.op === 'DESTROY_TARGET' ||
          op.op === 'MODIFY_TARGET_ATK' ||
          op.op === 'SHELTER_TARGETS'
            ? op.maxTargets ?? 1
            : 1;
        const requestedMin =
          op.op === 'SHELTER_TARGETS'
            ? 0
            : op.op === 'DEAL_DAMAGE' ||
                op.op === 'EXHAUST_TARGET' ||
                op.op === 'DESTROY_TARGET' ||
                op.op === 'MODIFY_TARGET_ATK'
              ? op.minTargets ?? 1
              : 1;
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'no legal targets available — effect skipped.',
          {
            minTargets: requestedMin,
            maxTargets: requestedMax,
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }
    }
  }

  // Invoke card-specific post-pipeline completion hook (e.g. Firestorm final barrage burn)
  if (context.sourceInstanceId && !next.pendingPrompt && next.stage !== 'GAME_OVER') {
    const srcFound = findBoardInstance(next, context.sourceInstanceId);
    if (srcFound) {
      const completeHook = getCardHooks(srcFound.instance.card)?.onEffectPipelineComplete;
      if (completeHook) {
        next = completeHook({
          state: next,
          self: srcFound.instance,
          context,
          api,
        });
      }
    }
  }

  return next;
}

export function completeDrainSourcesContinuation(
  state: MatchState,
  cont: Extract<CostChoiceContinuation, { kind: 'DRAIN_SOURCES' }>,
  selectedIds: string[],
  validCandidates: PromptCandidate[],
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  const api = getEngineOpsApi();
  const res = applyChosenDrainSources(
    state,
    cont.sourceInstanceId,
    selectedIds,
    validCandidates,
    api
  );
  let next = res.state;
  const mode = cont.mode ?? { kind: 'STANDARD' };

  if (mode.kind === 'STANDARD') {
    if (res.drained < cont.amount) {
      next = pushEvent(
        next,
        cont.context.actor,
        'ERROR',
        `${cont.context.sourceCard.name} needed Drain ${cont.amount} MP (only ${res.drained} available).`
      );
      return next;
    }
    next = pushEvent(
      next,
      cont.context.actor,
      'EFFECT',
      `${cont.context.sourceCard.name} Drained ${res.drained} MP.`
    );
    return runEffectOps(next, [...cont.thenOps, ...cont.remainingOps], cont.context, cardCatalog);
  }

  if (mode.kind === 'LOCKDOWN_MARK_SLOT') {
    if (res.drained < cont.amount) {
      return pushEvent(
        next,
        cont.context.actor,
        'ERROR',
        `${cont.context.sourceCard.name} needed Drain ${cont.amount} MP to lock slot.`
      );
    }
    next = {
      ...next,
      lockedSlots: [
        ...next.lockedSlots,
        {
          owner: mode.owner,
          row: mode.row,
          slotIndex: mode.slotIndex,
          sourceInstanceId: cont.sourceInstanceId,
          controller: cont.context.actor,
        },
      ],
    };
    next = pushEvent(
      next,
      cont.context.actor,
      'EFFECT',
      `${cont.context.sourceCard.name}: Drained ${cont.amount} MP${mode.wasLastTurn ? ' (repeat slot +3)' : ''} and locked ${next.players[mode.owner].name}'s ${mode.row} Slot ${mode.slotIndex + 1} until ${next.players[cont.context.actor].name}'s next Start phase!`
    );
    return runEffectOps(next, cont.remainingOps, cont.context, cardCatalog);
  }

  if (mode.kind === 'DECONSTRUCTOR_BOOST') {
    const totalDmg =
      res.drained >= cont.amount ? mode.baseAmount + mode.bonusAmount : mode.baseAmount;
    if (res.drained >= cont.amount) {
      next = pushEvent(
        next,
        cont.context.actor,
        'EFFECT',
        `${cont.context.sourceCard.name} (Auto): Drained ${cont.amount} MP for +${mode.bonusAmount} building damage (${totalDmg} total)!`
      );
    }
    next = applyDamageToBoardCard(
      next,
      mode.targetInstanceId,
      totalDmg,
      mode.sourceLabel,
      mode.actor,
      {
        isBattleDamage: mode.isBattleDamage,
        isFrontSource: mode.isFrontSource,
        sourceInstanceId: cont.context.sourceInstanceId ?? undefined,
        bypassDeconstructorPrompt: true,
      }
    ).state;
    return runEffectOps(next, cont.remainingOps, cont.context, cardCatalog);
  }

  if (mode.kind === 'NUMB_KEEP_EXHAUSTED') {
    if (res.drained < cont.amount) {
      next = updateBoardInstance(next, mode.targetInstanceId, (inst) => ({
        ...inst,
        exhausted: false,
      }));
      return runEffectOps(next, cont.remainingOps, cont.context, cardCatalog);
    }
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const p = next.players[pid];
      const clearMark = (s: (typeof p.frontSlots)[number]) =>
        s
          ? {
              ...s,
              markedByInstanceIds: s.markedByInstanceIds.filter(
                (id) => id !== cont.sourceInstanceId
              ),
            }
          : null;
      next = {
        ...next,
        players: {
          ...next.players,
          [pid]: {
            ...p,
            frontSlots: p.frontSlots.map(clearMark),
            backSlots: p.backSlots.map(clearMark),
          },
        },
      };
    }
    next = pushEvent(
      next,
      cont.context.actor,
      'EFFECT',
      `${cont.context.sourceCard.name} (Auto): Drained 3 MP to prevent target from unexhausting & reset all marks!`
    );
    return runEffectOps(next, cont.remainingOps, cont.context, cardCatalog);
  }

  // IMMORTAL_RETALIATE_DONE
  next = pushEvent(
    next,
    mode.actor,
    mode.isBattleDamage ? 'COMBAT' : 'EFFECT',
    `${cont.context.sourceCard.name} took ${cont.amount} damage from ${mode.sourceLabel} → retaliated & Drained ${res.drained} MP.`
  );
  return runEffectOps(next, cont.remainingOps, cont.context, cardCatalog);
}

