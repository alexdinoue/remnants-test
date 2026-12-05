import {
  PHASE_LABELS,
  drawCardsForPlayer,
  findBoardInstance,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  makeBoardInstance,
  otherPlayer,
  pushEvent,
  sendCardToDiscard,
  updateBoardInstance,
} from './board';
import { getCardHooks, getCardScript } from './cards';
import { drainAttachedMp, getReserveMpForPlayer } from './costs';
import {
  applyDamageToBoardCard,
  applyDamageToPlayer,
  convertBoardCardToMp,
  destroyBoardCard,
  getEngineOpsApi,
  obliterateBoardCard,
} from './damage';
import { shuffleCards } from './decks';
import { collectTargetCandidates, describeEffectOp } from './effects';
import { computePayDiscountForCard, doesCardMatchPayFilter } from './factions';
import type {
  CardDefinition,
  EffectContext,
  EffectOp,
  MatchState,
  PlayerId,
  PromptCandidate,
  TargetRef,
} from './types';

function promptZoneSelection(
  state: MatchState,
  op: EffectOp,
  remainingOps: EffectOp[],
  context: EffectContext,
  candidates: PromptCandidate[],
  emptyMessage: string,
  options?: { player?: PlayerId; minTargets?: number; maxTargets?: number }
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
        title: meta.title,
        description: meta.description,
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

export function applyTargetedEffectOp(
  state: MatchState,
  op: EffectOp,
  refs: TargetRef[],
  context: EffectContext,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = state;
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
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({ ...inst, exhausted: true }));
        lockedIds.push(ref.instanceId);
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} exhausted ${found.instance.card.name}${
            op.lockWhileActive ? ' (locked while active)' : ''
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
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found || found.instance.currentHp === null) continue;
        const maxHp = found.instance.maxHp ?? found.instance.card.hp ?? found.instance.currentHp;
        const healed = Math.max(0, maxHp - found.instance.currentHp);
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({
          ...inst,
          currentHp: maxHp,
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
          `${context.sourceCard.name} healed ${found.instance.card.name} for ${healed} HP (now ${maxHp} HP)${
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
        if (op.untilEot) {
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
          }${op.untilEot ? ' until End of Turn' : ''}.`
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
          `destroyed by ${context.sourceCard.name}`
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
          `obliterated by ${context.sourceCard.name}`
        );
        if (op.dealControllerHpDamage && targetHp > 0 && next.stage !== 'GAME_OVER') {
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
        { isFrontSource: true, isBattleDamage: true }
      ).state;
      if (counterAtk > 0 && findBoardInstance(next, chargerFound.instance.instanceId)) {
        next = applyDamageToBoardCard(
          next,
          chargerFound.instance.instanceId,
          counterAtk,
          targetFound.instance.card.name,
          targetFound.playerId,
          { isFrontSource: targetFound.row === 'front', isBattleDamage: true }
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
      if (!context.sourceInstanceId) return next;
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

    case 'OBLITERATE_HAND_CARD': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'HAND_INDEX') return next;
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

    case 'REPLAY_OWN_BOARD_CARD': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return next;
      const found = findBoardInstance(next, ref.instanceId);
      if (!found || found.playerId !== context.actor) return next;
      const p = next.players[context.actor];
      const freshInst = makeBoardInstance(
        `inst-${next.nextInstanceSeq}`,
        found.instance.card,
        context.actor,
        found.row,
        found.slotIndex,
        found.instance.card.type.toLowerCase().includes('minion')
      );
      const slots = found.row === 'front' ? [...p.frontSlots] : [...p.backSlots];
      slots[found.slotIndex] = freshInst;
      next = {
        ...next,
        nextInstanceSeq: next.nextInstanceSeq + 1,
        players: {
          ...next.players,
          [context.actor]: {
            ...p,
            frontSlots: found.row === 'front' ? slots : p.frontSlots,
            backSlots: found.row === 'back' ? slots : p.backSlots,
          },
        },
      };
      for (const mp of found.instance.attachedMp) {
        next = sendCardToDiscard(next, context.actor, mp, { forceMp: true });
      }
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: replayed ${found.instance.card.name} fresh in ${found.row} Slot ${found.slotIndex + 1}.`
      );
      if (!op.skipPlayTrigger) {
        const script = getCardScript(found.instance.card);
        if (script?.onPlay && script.onPlay.length > 0) {
          next = runEffectOps(
            next,
            script.onPlay,
            {
              actor: context.actor,
              sourceCard: found.instance.card,
              sourceInstanceId: freshInst.instanceId,
            },
            cardCatalog
          );
        }
      }
      return next;
    }

    default:
      return next;
  }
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
              `destroyed by ${context.sourceCard.name} Pay`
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
        const actor = next.players[context.actor];
        const take = Math.min(op.count, actor.deck.length);
        if (take > 0) {
          const milled = actor.deck.slice(0, take).map((c) => ({ ...c, isMpCard: false }));
          next = {
            ...next,
            players: {
              ...next.players,
              [context.actor]: {
                ...actor,
                deck: actor.deck.slice(take),
                oblivion: [...milled.reverse(), ...actor.oblivion],
              },
            },
          };
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: obliterated top ${take} card(s) of Deck.`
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
              `self-obliterated by ${context.sourceCard.name}`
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
              label: `Drain ${x} MP → Raise a Minion's HP by +${x + 1}`,
              ops: [
                {
                  op: 'DRAIN_EXACT',
                  amount: x,
                  thenOps: [{ op: 'GAIN_TARGET_HP', amount: x + 1, filter: 'ANY_MINION' }],
                },
              ],
            });
          }
        }
        return {
          ...next,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: context.actor,
            title: `${context.sourceCard.name} — Choose Drain Amount`,
            description: `Select how many attached MP to Drain (1–${maxAvail}).`,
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
          { op: 'DEAL_DAMAGE', amount: 3, filter: 'ANY_BOARD_CARD', maxTargets: 1 },
          { op: 'DEAL_DAMAGE', amount: 2, filter: 'ANY_BOARD_CARD', maxTargets: 1 },
          { op: 'DEAL_DAMAGE', amount: 1, filter: 'ANY_BOARD_CARD', maxTargets: 1 },
          { op: 'DESTROY_TARGET', filter: 'OTHER_SPELL', maxTargets: 1 },
        ];
        return runEffectOps(next, [...barrageOps, ...remainingOps], context, cardCatalog);
      }

      case 'PLAY_FIRESTORM_DISCOUNTED': {
        const actor = next.players[context.actor];
        const openBack = actor.backSlots.findIndex((s) => s === null);
        if (openBack === -1) {
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `${context.sourceCard.name} (Hand) Pay 2 failed: no open Back slot.`
          );
          break;
        }
        const extraPay = computePayDiscountForCard(actor, context.sourceCard);
        const effLv = Math.max(0, 5 - (2 + extraPay));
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
              playedMaxKingdomLvThisTurn: Math.max(actor.playedMaxKingdomLvThisTurn, 5),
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

      case 'SHELTER_TARGETS':
      case 'LINK_PROTECT_TARGET':
      case 'CHARGER_PLAY_ATTACK':
      case 'REPLAY_OWN_BOARD_CARD':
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
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'no legal targets available — effect skipped.',
          {
            minTargets: op.op === 'SHELTER_TARGETS' ? 0 : 1,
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
