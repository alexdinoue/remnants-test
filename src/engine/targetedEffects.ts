import {
  gainArenaResource,
  headlineBoardCard,
  notifyCardExhausted,
  notifyCardUnexhausted,
  playCardAsClownFromDiscard,
  sidelineBoardCard,
  sidelineFromHand,
} from './arena';
import {
  PHASE_LABELS,
  applyLivingOnNonDrawHandEntry,
  checkDeckEmptiedHooks,
  collectSortedActiveBoardInstances,
  drawCardsForPlayer,
  findBoardInstance,
  findControlledUniqueConflict,
  findOrExpandOverflowSlot,
  getCardAverageCost,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  hasOutsideFieldPlayDiscardTax,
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
import { getCardHooks, getCardScript, getCustomOpHandler, getEffectiveHooksForInstance } from './cards';
import { detachAndPayBoardPlayCosts } from './chronites';
import { getAttackLegality, resolveAttackStackItem } from './combat';
import {
  applyChosenDrainSources,
  applyNonHandMpSpend,
  buildHandCostCandidates,
  collectDrainSourceCandidates,
  collectMpCostCandidates,
  drainAttachedMp,
  getReserveMpForPlayer,
  parseMpCostSourceIds,
} from './costs';
import {
  applyDamageToBoardCard,
  applyDamageToPlayer,
  checkAttachedMpEmptyHook,
  checkBeforeNonDestroyLeaveField,
  convertBoardCardToMp,
  destroyBoardCard,
  destroyBoardCardByInstanceId,
  getEngineOpsApi,
  markAffectedByEffectNotified,
  notifyAttachedMpDepleted,
  obliterateBoardCardByInstanceId,
  releaseBanishedUnder,
} from './damage';
import { shuffleCards } from './decks';
import { collectTargetCandidates, describeEffectOp } from './effects';
import { hasFactionAccess } from './factionAccess';
import {
  canPayHeadlineCrowdMemberCost,
  computePayDiscountForCard,
  doesCardIgnoreSlotLimit,
  doesCardMatchPayFilter,
  doesInstanceIgnoreSlotLimit,
  getEffectivePlayCost,
  getEffectiveSpd,
  getEffectiveSpdInState,
  getRowSlotCapacity,
  isCardUnique,
  isMinionCard,
  isSpellCard,
  parseKingdomLevelCost,
} from './factions';
import {
  detachOrphanedAbsorbedCardsFromHost,
  fireOnCardAbsorbedHooks,
  rescueOrphanedHusksL3,
} from './geneHunters';
import {
  getStoreCapacityForInstance,
  openMachineStoreWindow,
  spendAvailableMachinePower,
} from './machines';
import { buryCard } from './reanimators';
import { withEffectScope } from './triggerQueue';
import type {
  AttackStackItem,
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

import {
  checkTargetInterceptHooks,
  collectLegalAttackTargets,
  completeMimicTransform,
  enqueueAttackOnChain,
  promptZoneSelection,
  replayBoardCardInstance,
} from './effectHelpers';
import { runEffectOps } from './effectRunner';

export function applyTargetedEffectOp(
  state: MatchState,
  op: EffectOp,
  refs: TargetRef[],
  context: EffectContext,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  const boardTargetIds = refs
    .filter((r): r is { kind: 'BOARD_CARD'; instanceId: string } => r.kind === 'BOARD_CARD')
    .map((r) => r.instanceId);
  return withEffectScope(
    state,
    context.sourceInstanceId,
    boardTargetIds.length > 0 ? boardTargetIds : undefined,
    (scopedState) => applyTargetedEffectOpScoped(scopedState, op, refs, context, cardCatalog)
  );
}

function applyTargetedEffectOpScoped(
  state: MatchState,
  op: EffectOp,
  refs: TargetRef[],
  context: EffectContext,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = state;
  const api = getEngineOpsApi();
  const sourceIsSpell = isSpellCard(context.sourceCard);
  const sourceFound = context.sourceInstanceId
    ? findBoardInstance(next, context.sourceInstanceId)
    : null;
  const sourceIsFront = sourceFound?.row === 'front';
  const sourceIsBack = sourceFound?.row === 'back';
  const trackDestroySourceId =
    sourceFound &&
    getEffectiveHooksForInstance(sourceFound.instance).some((h) => h.tracksSourceDestroys) &&
    context.sourceInstanceId
      ? context.sourceInstanceId
      : getCardHooks(context.sourceCard)?.tracksSourceDestroys && context.sourceInstanceId
        ? context.sourceInstanceId
        : undefined;

  const cleanups: Array<() => void> = [];
  if (op.op !== 'DEAL_DAMAGE' && op.op !== 'NOBLE_REDIRECT_EFFECT') {
    const sourceKey = context.sourceInstanceId ?? context.sourceCard.id;
    for (const ref of refs) {
      if (ref.kind !== 'BOARD_CARD') continue;
      const tgtFound = findBoardInstance(next, ref.instanceId);
      if (
        tgtFound &&
        tgtFound.instance.controller !== context.actor &&
        !isBoardCardInactive(tgtFound.instance)
      ) {
        cleanups.push(markAffectedByEffectNotified(sourceKey, ref.instanceId));
        for (const h of getEffectiveHooksForInstance(tgtFound.instance)) {
          if (h.onAffectedByEffect) {
            const latestTgt = findBoardInstance(next, ref.instanceId)?.instance;
            if (!latestTgt) break;
            next = h.onAffectedByEffect({
              state: next,
              self: latestTgt,
              owner: latestTgt.controller,
              actor: context.actor,
              sourceCard: context.sourceCard,
              sourceInstanceId: context.sourceInstanceId ?? null,
              api,
            });
          }
        }
      }
    }
  }

  try {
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
              isBackSource: sourceIsBack,
              trackDestroySourceInstanceId: trackDestroySourceId,
              sourceInstanceId: context.sourceInstanceId ?? undefined,
              sourceCard: context.sourceCard,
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
        const wasExhausted = found.instance.exhausted;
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
        if (!wasExhausted) {
          next = notifyCardExhausted(next, ref.instanceId, api);
        }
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
        const activeMudslideLock = [
          ...next.players.P1.frontSlots,
          ...next.players.P1.backSlots,
          ...next.players.P2.frontSlots,
          ...next.players.P2.backSlots,
        ].some(
          (b) =>
            b !== null &&
            !isBoardCardInactive(b) &&
            !b.effectsDisabled &&
            b.lockedExhaustedIds.includes(ref.instanceId)
        );
        if (
          found.instance.lockedUntilStartOfPlayer ||
          found.instance.lockedUntilEndOfPlayer ||
          activeMudslideLock
        ) {
          next = pushEvent(
            next,
            context.actor,
            'INFO',
            `${found.instance.card.name} cannot unexhaust yet (locked).`
          );
          continue;
        }
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({ ...inst, exhausted: false }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} unexhausted ${found.instance.card.name}.`
        );
        if (found.instance.exhausted) {
          next = notifyCardUnexhausted(next, found.instance.controller, found.instance.card, api);
        }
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
        if (before > 0 && after === 0) {
          const updatedFound = findBoardInstance(next, ref.instanceId);
          if (updatedFound) {
            for (const h of getEffectiveHooksForInstance(updatedFound.instance)) {
              if (h.onZeroDurOverride) {
                const res = h.onZeroDurOverride({
                  state: next,
                  self: updatedFound.instance,
                  owner: updatedFound.instance.controller,
                  api,
                });
                next = res.state;
              }
            }
          }
        }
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
        next = destroyBoardCardByInstanceId(
          next,
          ref.instanceId,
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
        next = obliterateBoardCardByInstanceId(
          next,
          ref.instanceId,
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
            found.instance.controller,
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
          const cardToDiscard =
            canceled.origin?.zone === 'HAND'
              ? canceled.origin.originalHandCard
              : canceled.origin?.zone === 'DISCARD' ||
                  canceled.origin?.zone === 'DECK' ||
                  canceled.origin?.zone === 'OBLIVION'
                ? canceled.origin.rawCard
                : canceled.card;
          const trueOwner =
            canceled.placementExtras?.trueOwner ??
            cardToDiscard.originalOwner ??
            canceled.actor;
          next = sendCardToDiscard(next, canceled.actor, {
            ...cardToDiscard,
            originalOwner: trueOwner,
          });
          if (canceled.origin?.zone === 'HEADLINE_CROWD') {
            const prevInst = canceled.origin.previousInstance;
            if (prevInst.attachedMp.length > 0) {
              next = orphanCardsForPlayer(next, prevInst.controller, prevInst.attachedMp, {
                forceMp: true,
                reason: `${canceled.card.name} canceled`,
              });
            }
            if ((prevInst.absorbedCards ?? []).length > 0) {
              next = detachOrphanedAbsorbedCardsFromHost(
                next,
                prevInst,
                `${canceled.card.name} canceled`,
                'ORPHANED',
                api
              );
            }
            if (prevInst.banishedUnder.length > 0) {
              next = releaseBanishedUnder(next, prevInst, `${canceled.card.name} canceled`);
            }
          }
          if (canceled.costsAlreadyPaid) {
            for (const mp of canceled.attachedMpOnPlay ?? []) {
              next = orphanCardsForPlayer(next, canceled.actor, [mp], {
                forceMp: true,
                reason: `${canceled.card.name} canceled`,
              });
            }
            for (const abs of canceled.absorbedOnPlay ?? []) {
              const absCard = abs.faceDownHusk
                ? {
                    ...abs.card,
                    originalFace: abs.card.originalFace ?? abs.card,
                    faceState: 'HUSK' as const,
                  }
                : abs.card;
              next = rescueOrphanedHusksL3(next, canceled.actor, [absCard], {
                reason: `${canceled.card.name} canceled`,
                api,
              });
            }
          }
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name} canceled ${canceled.card.name} on the Reply Chain → sent to Discard (0 play cost paid)!`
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
      const deckWasNonEmpty = actor.deck.length > 0;
      const picked = applyLivingOnNonDrawHandEntry(
        { ...actor.deck[ref.index], isMpCard: false },
        actor
      );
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
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: searched Deck for ${picked.name} → added to Hand & shuffled Deck.`
      );
      if (deckWasNonEmpty && shuffled.length === 0) {
        next = checkDeckEmptiedHooks(next, context.actor);
      }
      return next;
    }

    case 'SHELTER_TARGETS': {
      if (!context.sourceInstanceId) return next;
      const shelteredIds = refs
        .filter((r): r is { kind: 'BOARD_CARD'; instanceId: string } => r.kind === 'BOARD_CARD')
        .map((r) => r.instanceId);
      for (const sid of shelteredIds) {
        const sf = findBoardInstance(next, sid);
        if (sf) {
          next = removeFromShelterLists(next, sf.playerId, sid);
        }
      }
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
      if (
        !getAttackLegality(
          next,
          context.actor,
          chargerFound.instance.instanceId,
          targetFound.playerId,
          targetFound.instance.instanceId,
          { fromEffect: true }
        ).legal
      ) {
        return next;
      }

      const wasExhausted = chargerFound.instance.exhausted;
      next = updateBoardInstance(next, chargerFound.instance.instanceId, (inst) => ({
        ...inst,
        exhausted: true,
        customCounters: {
          ...inst.customCounters,
          tempBattleDamageBonus: op.bonusDamage,
        },
      }));
      if (!wasExhausted) {
        next = notifyCardExhausted(next, chargerFound.instance.instanceId, api);
      }
      if (!findBoardInstance(next, chargerFound.instance.instanceId) || !findBoardInstance(next, targetFound.instance.instanceId)) {
        return next;
      }

      const spd = getEffectiveSpdInState(
        next,
        chargerFound.instance.card,
        context.actor,
        chargerFound.instance
      );
      const attackItem: AttackStackItem = {
        kind: 'DECLARE_ATTACK',
        id: `charge-attack-${next.nextEventSeq}`,
        actor: context.actor,
        attackerInstanceId: chargerFound.instance.instanceId,
        attackerName: chargerFound.instance.card.name,
        targetPlayer: targetFound.playerId,
        targetInstanceId: targetFound.instance.instanceId,
        targetName: targetFound.instance.card.name,
        spd,
      };
      next = pushEvent(
        next,
        context.actor,
        'COMBAT',
        `${chargerFound.instance.card.name} (Play): initiated battle against ${targetFound.instance.card.name} (+${op.bonusDamage} damage to target in that battle)!`
      );
      next = resolveAttackStackItem(next, attackItem);
      if (!next.pendingPrompt && findBoardInstance(next, chargerFound.instance.instanceId)) {
        next = updateBoardInstance(next, chargerFound.instance.instanceId, (inst) => {
          if ((inst.customCounters?.tempBattleDamageBonus ?? 0) === 0) return inst;
          const nextCounters = { ...inst.customCounters };
          delete nextCounters.tempBattleDamageBonus;
          return { ...inst, customCounters: nextCounters };
        });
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
        idx === ref.index ? revertCardToOriginalFace(c) : c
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
      const picked = applyLivingOnNonDrawHandEntry(
        revertCardToOriginalFace(p.discard[ref.index]),
        p
      );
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
      if (!found || found.instance.controller !== context.actor) return next;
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
      const reverted = revertCardToOriginalFace(p.oblivion[ref.index]);
      const picked =
        op.op === 'RETURN_OBLIVION_TO_HAND'
          ? applyLivingOnNonDrawHandEntry(reverted, p)
          : reverted;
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
      const picked = revertCardToOriginalFace(p.discard[ref.index]);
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
      const deckWasNonEmpty = targetP.deck.length > 0;
      const take = Math.min(op.count, targetP.deck.length);
      if (take > 0) {
        const milled = targetP.deck.slice(0, take).map((c) => revertCardToOriginalFace(c));
        const remDeck = targetP.deck.slice(take);
        next = {
          ...next,
          players: {
            ...next.players,
            [ref.playerId]: {
              ...targetP,
              deck: remDeck,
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
        if (deckWasNonEmpty && remDeck.length === 0) {
          next = checkDeckEmptiedHooks(next, ref.playerId);
        }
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
      const picked = revertCardToOriginalFace(targetP.hand[ref.index]);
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
      if (!found || found.instance.controller !== context.actor) return next;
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
      const mpDetachByHost = new Map<string, number[]>();
      const absDetachByHost = new Map<string, number[]>();
      const actDetachList: Array<{ hostId: string; attId: string }> = [];
      const boardIds: string[] = [];

      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD' || ref.instanceId === context.sourceInstanceId) continue;
        if (ref.instanceId.startsWith('field-att-mp:')) {
          const [, hostId, rawIdx] = ref.instanceId.split(':');
          const idx = Number(rawIdx);
          if (hostId && Number.isInteger(idx)) {
            const arr = mpDetachByHost.get(hostId) ?? [];
            arr.push(idx);
            mpDetachByHost.set(hostId, arr);
          }
        } else if (ref.instanceId.startsWith('field-att-abs:')) {
          const [, hostId, rawIdx] = ref.instanceId.split(':');
          const idx = Number(rawIdx);
          if (hostId && Number.isInteger(idx)) {
            const arr = absDetachByHost.get(hostId) ?? [];
            arr.push(idx);
            absDetachByHost.set(hostId, arr);
          }
        } else if (ref.instanceId.startsWith('field-att-act:')) {
          const [, hostId, attId] = ref.instanceId.split(':');
          if (hostId && attId) {
            actDetachList.push({ hostId, attId });
          }
        } else {
          boardIds.push(ref.instanceId);
        }
      }

      // 1. Detach chosen attached MP cards from other controlled field hosts
      for (const [hostId, indices] of mpDetachByHost.entries()) {
        const hostFound = findBoardInstance(next, hostId);
        if (!hostFound || hostFound.instance.controller !== context.actor) continue;
        const removeSet = new Set(indices);
        const picked: CardDefinition[] = [];
        hostFound.instance.attachedMp.forEach((mp, idx) => {
          if (!removeSet.has(idx) || mp.faceState === 'VOID') return;
          const trueOwner = mp.originalOwner ?? hostFound.instance.controller;
          const rev = revertCardToOriginalFace({ ...mp, originalOwner: trueOwner });
          picked.push({ ...rev, isMpCard: true });
        });
        if (picked.length > 0) {
          const hadAttachedBefore = hostFound.instance.attachedMp.length > 0;
          const remainingCount = hostFound.instance.attachedMp.filter((_, idx) => !removeSet.has(idx)).length;
          next = updateBoardInstance(next, hostId, (inst) => ({
            ...inst,
            attachedMp: inst.attachedMp.filter((_, idx) => !removeSet.has(idx)),
          }));
          attachedCards.push(...picked);
          if (hadAttachedBefore && remainingCount === 0) {
            next = notifyAttachedMpDepleted(next, hostId);
          }
          next = checkAttachedMpEmptyHook(next, hostId);
        }
      }

      // 2. Detach chosen absorbed cards from other controlled field hosts
      for (const [hostId, indices] of absDetachByHost.entries()) {
        const hostFound = findBoardInstance(next, hostId);
        if (!hostFound || hostFound.instance.controller !== context.actor) continue;
        const removeSet = new Set(indices);
        const picked: CardDefinition[] = [];
        (hostFound.instance.absorbedCards ?? []).forEach((abs, idx) => {
          if (!removeSet.has(idx) || abs.card.faceState === 'VOID') return;
          const trueOwner = abs.originalOwner ?? abs.card.originalOwner ?? hostFound.instance.controller;
          const rev = revertCardToOriginalFace({ ...abs.card, originalOwner: trueOwner });
          picked.push({ ...rev, isMpCard: true });
        });
        if (picked.length > 0) {
          next = updateBoardInstance(next, hostId, (inst) => ({
            ...inst,
            absorbedCards: (inst.absorbedCards ?? []).filter((_, idx) => !removeSet.has(idx)),
          }));
          attachedCards.push(...picked);
        }
      }

      // 3. Detach chosen attached active cards from other controlled field hosts
      for (const { hostId, attId } of actDetachList) {
        const hostFound = findBoardInstance(next, hostId);
        if (!hostFound || hostFound.instance.controller !== context.actor) continue;
        const attInst = (hostFound.instance.attachedActiveCards ?? []).find(
          (a) => a.instanceId === attId && a.controller === context.actor
        );
        if (!attInst || attInst.card.faceState === 'VOID') continue;
        for (const h of getEffectiveHooksForInstance(attInst)) {
          if (h.onBeforeLeaveField) {
            next = h.onBeforeLeaveField({
              state: next,
              self: attInst,
              owner: attInst.controller,
              reason: `${context.sourceCard.name} attached as MP`,
              api,
            });
          }
        }
        next = updateBoardInstance(next, hostId, (inst) => ({
          ...inst,
          attachedActiveCards: (inst.attachedActiveCards ?? []).filter((a) => a.instanceId !== attId),
        }));
        const trueOwner = attInst.owner ?? attInst.card.originalOwner ?? attInst.controller;
        const baseCard = attInst.mimicOriginalCard ?? attInst.card;
        const rev = revertCardToOriginalFace({ ...baseCard, originalOwner: trueOwner });
        attachedCards.push({ ...rev, isMpCard: true });
      }

      // 4. Detach chosen controlled board cards from slots
      for (const boardId of boardIds) {
        if (boardId === context.sourceInstanceId) continue;
        let found = findBoardInstance(next, boardId);
        if (!found || found.instance.controller !== context.actor) continue;
        if (found.instance.card.faceState === 'VOID') continue;
        if (isSlotLocked(next, found.playerId, found.row, found.slotIndex)) {
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: ${found.instance.card.name} cannot leave its locked slot.`
          );
          continue;
        }
        for (const h of getEffectiveHooksForInstance(found.instance)) {
          if (h.onBeforeLeaveField) {
            const latestSelf = findBoardInstance(next, boardId)?.instance ?? found.instance;
            next = h.onBeforeLeaveField({
              state: next,
              self: latestSelf,
              owner: latestSelf.controller,
              reason: `${context.sourceCard.name} attached as MP`,
              api,
            });
          }
        }
        found = findBoardInstance(next, boardId);
        if (!found) continue;
        const p = next.players[found.playerId];
        const slots = found.row === 'front' ? [...p.frontSlots] : [...p.backSlots];
        slots[found.slotIndex] = null;
        next = {
          ...next,
          zoneTransitionCountThisTurn: (next.zoneTransitionCountThisTurn ?? 0) + 1,
          players: {
            ...next.players,
            [found.playerId]: {
              ...p,
              frontSlots: found.row === 'front' ? slots : p.frontSlots,
              backSlots: found.row === 'back' ? slots : p.backSlots,
            },
          },
        };
        next = removeFromShelterLists(next, found.playerId, found.instance.instanceId);
        next = normalizePlayerBoardSlots(next, found.playerId);
        if (found.instance.attachedMp.length > 0) {
          next = orphanCardsForPlayer(next, found.instance.controller, found.instance.attachedMp, {
            forceMp: true,
            reason: `${found.instance.card.name} attached as MP`,
          });
        }
        if ((found.instance.absorbedCards ?? []).length > 0) {
          next = detachOrphanedAbsorbedCardsFromHost(
            next,
            found.instance,
            `${found.instance.card.name} attached as MP`,
            'ORPHANED',
            api
          );
        }
        if ((found.instance.attachedActiveCards ?? []).length > 0) {
          for (const att of found.instance.attachedActiveCards) {
            for (const h of getEffectiveHooksForInstance(att)) {
              if (h.onBeforeLeaveField) {
                next = h.onBeforeLeaveField({
                  state: next,
                  self: att,
                  owner: att.controller,
                  reason: `host ${found.instance.card.name} attached as MP`,
                  api,
                });
              }
            }
            const attOwner = att.owner ?? att.controller;
            next = orphanCardsForPlayer(next, attOwner, [{ ...att.card, originalOwner: attOwner }], {
              reason: `host ${found.instance.card.name} attached as MP`,
            });
          }
        }
        if (found.instance.banishedUnder.length > 0) {
          next = releaseBanishedUnder(next, found.instance, `${found.instance.card.name} attached as MP`);
        }
        const trueOwner = found.instance.owner ?? found.instance.card.originalOwner ?? found.instance.controller;
        const baseCard = found.instance.mimicOriginalCard ?? found.instance.card;
        const rev = revertCardToOriginalFace({ ...baseCard, originalOwner: trueOwner });
        attachedCards.push({ ...rev, isMpCard: true });
      }
      if (attachedCards.length === 0) return next;
      if (!findBoardInstance(next, context.sourceInstanceId)) {
        return orphanCardsForPlayer(next, context.actor, attachedCards, {
          forceMp: true,
          reason: `${context.sourceCard.name} left field before attachment completed`,
        });
      }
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
      let found = findBoardInstance(next, ref.instanceId);
      if (!found) return next;
      if (isSlotLocked(next, found.playerId, found.row, found.slotIndex)) {
        return pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: ${found.instance.card.name} cannot be banished from its locked slot.`
        );
      }
      const leaveRes = checkBeforeNonDestroyLeaveField(
        next,
        ref.instanceId,
        'BANISH',
        `${context.sourceCard.name} banished`,
        { api }
      );
      next = leaveRes.state;
      if (leaveRes.preventLeave) return next;
      found = findBoardInstance(next, ref.instanceId);
      if (!found) return next;
      for (const h of getEffectiveHooksForInstance(found.instance)) {
        if (h.onBeforeLeaveField) {
          const latestSelf = findBoardInstance(next, ref.instanceId)?.instance ?? found.instance;
          next = h.onBeforeLeaveField({
            state: next,
            self: latestSelf,
            owner: latestSelf.controller,
            reason: `${context.sourceCard.name} banished`,
            api,
          });
        }
      }
      found = findBoardInstance(next, ref.instanceId);
      if (!found) return next;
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
      next = normalizePlayerBoardSlots(next, found.playerId);
      if (found.instance.attachedMp.length > 0) {
        next = orphanCardsForPlayer(next, found.instance.controller, found.instance.attachedMp, {
          forceMp: true,
          reason: `${found.instance.card.name} banished`,
        });
      }
      if ((found.instance.absorbedCards ?? []).length > 0) {
        next = detachOrphanedAbsorbedCardsFromHost(
          next,
          found.instance,
          `${found.instance.card.name} banished (absorbed)`,
          'ORPHANED',
          api
        );
      }
      if ((found.instance.attachedActiveCards ?? []).length > 0) {
        for (const att of found.instance.attachedActiveCards) {
          for (const h of getEffectiveHooksForInstance(att)) {
            if (h.onBeforeLeaveField) {
              next = h.onBeforeLeaveField({
                state: next,
                self: att,
                owner: att.controller,
                reason: `host ${found.instance.card.name} banished`,
                api,
              });
            }
          }
          const attOwner = att.owner ?? att.controller;
          next = orphanCardsForPlayer(next, attOwner, [{ ...att.card, originalOwner: attOwner }], {
            reason: `host ${found.instance.card.name} banished`,
          });
        }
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
      const outerQueueIds = new Set(next.resolutionQueue.map((q) => q.id));
      const applied = applyTargetedEffectOp(
        next,
        op.activeOp,
        refs,
        op.originalContext,
        cardCatalog
      );
      const redirectedIds = refs
        .filter((r): r is Extract<TargetRef, { kind: 'BOARD_CARD' }> => r.kind === 'BOARD_CARD')
        .map((r) => r.instanceId);
      const nextContext: EffectContext =
        'excludePreviouslyTargeted' in op.activeOp &&
        op.activeOp.excludePreviouslyTargeted &&
        redirectedIds.length > 0
          ? {
              ...op.originalContext,
              excludedTargetInstanceIds: [
                ...(op.originalContext.excludedTargetInstanceIds ?? []),
                ...redirectedIds,
              ],
            }
          : op.originalContext;
      if (applied.pendingPrompt || (!next.replyChain.active && applied.replyChain.active)) {
        if (op.remainingOps.length === 0) return applied;
        const innerItems = applied.resolutionQueue.filter((q) => !outerQueueIds.has(q.id));
        const outerItems = applied.resolutionQueue.filter((q) => outerQueueIds.has(q.id));
        const contItem = {
          kind: 'ACTIVATE_CARD_EFFECT' as const,
          id: `redirect-cont-${applied.nextEventSeq}`,
          actor: nextContext.actor,
          sourceCard: nextContext.sourceCard,
          sourceInstanceId: nextContext.sourceInstanceId,
          abilityId: `redirect-cont-${applied.nextEventSeq}`,
          label: `${nextContext.sourceCard.name} (continued)`,
          spd: 0,
          ops: op.remainingOps,
          isOuterContinuation: true,
        };
        return {
          ...applied,
          nextEventSeq: applied.nextEventSeq + 1,
          resolutionQueue: [...innerItems, contItem, ...outerItems],
        };
      }
      return runEffectOps(applied, op.remainingOps, nextContext, cardCatalog);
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
        for (const h of getEffectiveHooksForInstance(tgtFound.instance)) {
          if (!h.onTargetedByAttack) continue;
          const allOther = collectLegalAttackTargets(
            next,
            op.attackerOwner,
            op.attackerInstanceId,
            ref.instanceId,
            { fromEffect: true }
          );
          const intercepted = h.onTargetedByAttack({
            state: next,
            self: tgtFound.instance,
            owner: tgtFound.instance.controller,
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
          tgtFound.instance.controller,
          ref.instanceId
        );
      }
      return next;
    }

    case 'SIDELINE_TARGET': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        next = sidelineBoardCard(
          next,
          ref.instanceId,
          {
            unexhausted: op.unexhausted,
            actor: context.actor,
            reason: context.sourceCard.name,
          },
          api
        );
      }
      return next;
    }

    case 'SIDELINE_FROM_HAND': {
      const indices = refs
        .filter((r): r is Extract<TargetRef, { kind: 'HAND_INDEX' }> => r.kind === 'HAND_INDEX')
        .map((r) => r.index)
        .sort((a, b) => b - a);
      for (const idx of indices) {
        next = sidelineFromHand(
          next,
          context.actor,
          idx,
          { unexhausted: op.unexhausted, reason: context.sourceCard.name },
          api
        );
      }
      return next;
    }

    case 'HEADLINE_TARGET': {
      for (let idx = 0; idx < refs.length; idx++) {
        const ref = refs[idx];
        if (ref.kind !== 'BOARD_CARD') continue;
        const preFound = findBoardInstance(next, ref.instanceId);
        if (!preFound) continue;
        if (
          !op.free &&
          preFound.instance.card.faceState === 'CROWD_MEMBER' &&
          preFound.instance.controller === context.actor
        ) {
          const check = canPayHeadlineCrowdMemberCost(next, context.actor, preFound.instance);
          if (!check.legal) {
            next = pushEvent(
              next,
              context.actor,
              'ERROR',
              `Cannot Headline ${preFound.instance.card.name}: ${check.reason ?? 'unable to pay play cost.'}`
            );
            continue;
          }
        }
        const prevChainLen = next.replyChain.items.length;
        const wasChainActive = next.replyChain.active;
        next = headlineBoardCard(
          next,
          ref.instanceId,
          {
            free: op.free,
            unexhausted: op.unexhausted ?? true,
            reason: context.sourceCard.name,
            cardCatalog,
          },
          api
        );

        const openedHeadlinePlay =
          (!wasChainActive && next.replyChain.active) ||
          (next.replyChain.active && next.replyChain.items.length > prevChainLen);

        if (openedHeadlinePlay) {
          const postOps: EffectOp[] = [];
          if (op.thenAttack && context.sourceInstanceId) {
            postOps.push({
              op: 'FACTION_CUSTOM',
              handlerId: 'ARENA_POST_HEADLINE_ATTACK',
              payload: {
                attackerInstanceId: context.sourceInstanceId,
                targetInstanceId: ref.instanceId,
              },
            });
          }
          const restRefs = refs.slice(idx + 1).filter((r) => r.kind === 'BOARD_CARD');
          for (const remRef of restRefs) {
            if (remRef.kind === 'BOARD_CARD') {
              postOps.push({
                op: 'FACTION_CUSTOM',
                handlerId: 'AR_HEADLINE_DIRECT_INSTANCE',
                payload: {
                  targetInstanceId: remRef.instanceId,
                  free: op.free,
                  unexhausted: op.unexhausted ?? true,
                  thenAttack: op.thenAttack,
                },
              });
            }
          }
          if (postOps.length > 0) {
            const contItem: StackItem = {
              kind: 'ACTIVATE_CARD_EFFECT',
              id: `hl-cont-${next.nextEventSeq}`,
              actor: context.actor,
              sourceCard: context.sourceCard,
              sourceInstanceId: context.sourceInstanceId,
              abilityId: 'headline-continuation',
              label: `${context.sourceCard.name} (continued)`,
              spd: 0,
              ops: postOps,
              isActivatable: context.isActivatable,
              isOuterContinuation: true,
            };
            next = {
              ...next,
              nextEventSeq: next.nextEventSeq + 1,
              resolutionQueue: [contItem, ...next.resolutionQueue],
            };
          }
          return next;
        }

        if (op.thenAttack && context.sourceInstanceId) {
          const tgtNow = findBoardInstance(next, ref.instanceId);
          if (tgtNow && findBoardInstance(next, context.sourceInstanceId)) {
            next = enqueueAttackOnChain(
              next,
              context.actor,
              context.sourceInstanceId,
              tgtNow.instance.controller,
              tgtNow.instance.instanceId
            );
          }
        }
      }
      return next;
    }

    case 'MANEATER_PLAY': {
      let minionsDestroyed = 0;
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found) continue;
        const wasMinion = isMinionCard(found.instance.card);
        next = destroyBoardCard(
          next,
          found.playerId,
          found.row,
          found.slotIndex,
          context.actor,
          context.sourceCard.name,
          { fromCardOrFactionEffect: true }
        );
        if (wasMinion && !findBoardInstance(next, ref.instanceId)) {
          minionsDestroyed += 1;
        }
      }
      if (minionsDestroyed < 3 && !next.pendingPrompt) {
        const ownOtherMinions = collectTargetCandidates(next, 'OWN_OTHER_MINION', context);
        if (ownOtherMinions.length > 0) {
          const sacrificeOp: EffectOp = {
            op: 'DESTROY_TARGET',
            filter: 'OWN_OTHER_MINION',
            minTargets: 1,
            maxTargets: 1,
          };
          const res = promptZoneSelection(
            next,
            sacrificeOp,
            [],
            context,
            ownOtherMinions,
            'no other own minion to destroy.',
            {
              title: `${context.sourceCard.name} — Destroy Own Minion`,
              description: `Destroyed ${minionsDestroyed}/3 minions — destroy another minion you control.`,
            }
          );
          next = res.state;
        }
      }
      return next;
    }

    case 'SEARCH_DECK_BY_NAME': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DECK_INDEX') return next;
      const actorP = next.players[context.actor];
      if (ref.index < 0 || ref.index >= actorP.deck.length) return next;
      const deckWasNonEmpty = actorP.deck.length > 0;
      const picked = actorP.deck[ref.index];
      const remDeck = actorP.deck.filter((_, i) => i !== ref.index);
      const shuf = shuffleCards(remDeck, next.rngSeed);

      if (op.playForFree) {
        const targetRow: BoardRow =
          picked.region === 'Back' || picked.region === 'Past' ? 'back' : 'front';
        const curSlots = targetRow === 'front' ? actorP.frontSlots : actorP.backSlots;
        const rowCap = getRowSlotCapacity(next, actorP, targetRow);
        const ignoresLimit = doesCardIgnoreSlotLimit(picked, targetRow);
        let openIdx = -1;
        let nextSlots: Array<NonNullable<typeof curSlots[number]> | null> = [...curSlots];
        if (ignoresLimit) {
          const ov = findOrExpandOverflowSlot(next, context.actor, targetRow);
          nextSlots = ov.nextSlots;
          openIdx = ov.slotIndex;
        } else {
          const nonIgnoredOccupied = curSlots.filter(
            (s) => s !== null && !doesInstanceIgnoreSlotLimit(s, targetRow)
          ).length;
          if (nonIgnoredOccupied < rowCap) {
            while (nextSlots.length < rowCap) nextSlots.push(null);
            for (let i = 0; i < rowCap; i++) {
              if (nextSlots[i] === null && !isSlotLocked(next, context.actor, targetRow, i)) {
                openIdx = i;
                break;
              }
            }
          }
        }
        const arenaCapBlocked =
          targetRow === 'front' &&
          picked.faction === 'Arena' &&
          actorP.frontSlots.filter(
            (s) =>
              s !== null &&
              !isBoardCardInactive(s) &&
              s.card.faction === 'Arena' &&
              !doesInstanceIgnoreSlotLimit(s, 'front')
          ).length >= (hasFactionAccess(actorP, 'Arena', 3, undefined, next) ? 3 : 1);
        const uniqueBlocked =
          isCardUnique(picked) && findControlledUniqueConflict(next, context.actor, picked) !== null;
        if (openIdx === -1 || arenaCapBlocked || uniqueBlocked) {
          const pickedForHand = applyLivingOnNonDrawHandEntry(picked, actorP);
          next = {
            ...next,
            rngSeed: shuf.nextSeed,
            players: {
              ...next.players,
              [context.actor]: {
                ...actorP,
                deck: shuf.shuffled,
                hand: [...actorP.hand, pickedForHand],
              },
            },
          };
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: found ${picked.name} (${uniqueBlocked ? 'Unique already on field' : arenaCapBlocked ? 'Arena Front cap reached' : `no open ${targetRow} slot`} — added to hand).`
          );
          if (deckWasNonEmpty && shuf.shuffled.length === 0) {
            next = checkDeckEmptiedHooks(next, context.actor);
          }
          return next;
        }
        const isMinion = isMinionCard(picked);
        const arenaL2 = hasFactionAccess(actorP, 'Arena', 2, undefined, next) && picked.faction === 'Arena';
        const newInst = makeBoardInstance(
          `inst-${next.nextInstanceSeq}`,
          picked,
          context.actor,
          targetRow,
          openIdx,
          isMinion ? !arenaL2 : false
        );
        nextSlots[openIdx] = newInst;
        next = {
          ...next,
          rngSeed: shuf.nextSeed,
          nextInstanceSeq: next.nextInstanceSeq + 1,
          players: {
            ...next.players,
            [context.actor]: {
              ...actorP,
              deck: shuf.shuffled,
              frontSlots: targetRow === 'front' ? nextSlots : actorP.frontSlots,
              backSlots: targetRow === 'back' ? nextSlots : actorP.backSlots,
            },
          },
        };
        next = normalizePlayerBoardSlots(next, context.actor);
        const livePlayed = findBoardInstance(next, newInst.instanceId)?.instance ?? newInst;
        if (!isBoardCardInactive(livePlayed) && getStoreCapacityForInstance(livePlayed) > 0) {
          next = openMachineStoreWindow(next, context.actor);
        }
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: searched and played ${picked.name} for free into ${targetRow} #${livePlayed.slotIndex + 1}!`
        );
        if (deckWasNonEmpty && shuf.shuffled.length === 0) {
          next = checkDeckEmptiedHooks(next, context.actor);
        }
        const watcherIds = collectSortedActiveBoardInstances(next)
          .filter((b) => b.instanceId !== newInst.instanceId && b.controller === context.actor)
          .map((b) => b.instanceId);
        for (const wId of watcherIds) {
          const freshW = findBoardInstance(next, wId);
          const freshPlayed = findBoardInstance(next, newInst.instanceId);
          if (!freshW || !freshPlayed) break;
          for (const h of getEffectiveHooksForInstance(freshW.instance)) {
            if (h.onOwnerPlayedCard) {
              next = h.onOwnerPlayedCard({
                state: next,
                self: freshW.instance,
                owner: freshW.instance.controller,
                playedInst: freshPlayed.instance,
                api,
              });
            }
          }
        }
        const postHookFound = findBoardInstance(next, newInst.instanceId);
        const script = getCardScript(picked);
        if (
          postHookFound &&
          postHookFound.instance.card.faceState !== 'CROWD_MEMBER' &&
          script?.onPlay &&
          script.onPlay.length > 0 &&
          !next.pendingPrompt
        ) {
          next = runEffectOps(
            next,
            script.onPlay,
            { actor: context.actor, sourceCard: picked, sourceInstanceId: newInst.instanceId },
            cardCatalog
          );
        }
        return next;
      }

      const pickedForHand = applyLivingOnNonDrawHandEntry(picked, actorP);
      next = {
        ...next,
        rngSeed: shuf.nextSeed,
        players: {
          ...next.players,
          [context.actor]: {
            ...actorP,
            deck: shuf.shuffled,
            hand: [...actorP.hand, pickedForHand],
          },
        },
      };
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: added ${picked.name} from deck to hand and shuffled.`
      );
      if (deckWasNonEmpty && shuf.shuffled.length === 0) {
        next = checkDeckEmptiedHooks(next, context.actor);
      }
      return next;
    }

    case 'GRANT_PERMANENT_BUFF': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found) continue;
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({
          ...inst,
          card: {
            ...inst.card,
            permAtkBonus: (inst.card.permAtkBonus ?? 0) + op.atk,
            permHpBonus: (inst.card.permHpBonus ?? 0) + op.hp,
          },
          currentAtk: inst.currentAtk !== null ? inst.currentAtk + op.atk : null,
          currentHp: inst.currentHp !== null ? inst.currentHp + op.hp : null,
          maxHp: inst.maxHp !== null ? inst.maxHp + op.hp : null,
        }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: permanently granted ${found.instance.card.name} +${op.atk}/+${op.hp} for the rest of the game!`
        );
      }
      return next;
    }

    case 'SUMMON_CLOWNS_FROM_DISCARD': {
      const indices = refs
        .filter((r): r is Extract<TargetRef, { kind: 'DISCARD_INDEX' }> => r.kind === 'DISCARD_INDEX')
        .map((r) => r.index)
        .sort((a, b) => b - a);
      for (const idx of indices) {
        next = playCardAsClownFromDiscard(next, context.actor, idx);
      }
      return next;
    }

    case 'PLAY_CROWD_MEMBERS_FROM_DISCARD': {
      const indices = refs
        .filter((r): r is Extract<TargetRef, { kind: 'DISCARD_INDEX' }> => r.kind === 'DISCARD_INDEX')
        .map((r) => r.index)
        .sort((a, b) => b - a);
      for (const idx of indices) {
        const p = next.players[context.actor];
        if (idx < 0 || idx >= p.discard.length) continue;
        const picked = p.discard[idx];
        if (picked.faceState === 'VOID') continue;
        if (hasOutsideFieldPlayDiscardTax(next, context.actor) && p.hand.length === 0) break;
        const remDiscard = p.discard.filter((_, i) => i !== idx);
        const afterPop: MatchState = {
          ...next,
          players: {
            ...next.players,
            [context.actor]: { ...p, discard: remDiscard },
          },
        };
        const taxPaid = payOutsideFieldPlayDiscardTax(afterPop, context.actor, context.sourceCard.name);
        if (!taxPaid.paid) break;
        next = taxPaid.state;
        const taxedP = next.players[context.actor];
        const { nextSlots, slotIndex } = findOrExpandOverflowSlot(next, context.actor, 'back');
        const arenaL2 = hasFactionAccess(taxedP, 'Arena', 2, undefined, next);
        const inst = makeBoardInstance(
          `inst-${next.nextInstanceSeq}`,
          {
            ...picked,
            isMpCard: false,
            faceState: 'CROWD_MEMBER',
            originalOwner: picked.originalOwner ?? context.actor,
          },
          context.actor,
          'back',
          slotIndex,
          !arenaL2,
          { currentAtk: null, currentHp: null, maxHp: null, currentDur: null }
        );
        nextSlots[slotIndex] = inst;
        next = {
          ...next,
          nextInstanceSeq: next.nextInstanceSeq + 1,
          players: {
            ...next.players,
            [context.actor]: { ...taxedP, backSlots: nextSlots },
          },
        };
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: played ${picked.name} from discard as a Crowd Member (Back #${slotIndex + 1}).`
        );
      }
      return next;
    }

    case 'GRANT_COMBAT_ATK_BUFF': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found) continue;
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({
          ...inst,
          tempAtkDeltaUntilCombatEnd: inst.tempAtkDeltaUntilCombatEnd + op.amount,
        }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: gave ${found.instance.card.name} +${op.amount} ATK for this Combat phase!`
        );
      }
      return next;
    }

    case 'CONFIDENT_OPPONENT_TARGET_ATTACK': {
      if (!context.sourceInstanceId) return next;
      const ref = refs[0];
      if (!ref) return next;
      if (ref.kind === 'PLAYER') {
        return enqueueAttackOnChain(
          next,
          context.actor,
          context.sourceInstanceId,
          ref.playerId,
          null
        );
      }
      if (ref.kind === 'BOARD_CARD') {
        const tgt = findBoardInstance(next, ref.instanceId);
        if (!tgt) return next;
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          customCounters: {
            ...inst.customCounters,
            tempAtkDeltaUntilBattleEnd: (inst.customCounters?.tempAtkDeltaUntilBattleEnd ?? 0) + 2,
          },
        }));
        return enqueueAttackOnChain(
          next,
          context.actor,
          context.sourceInstanceId,
          tgt.playerId,
          ref.instanceId
        );
      }
      return next;
    }

    case 'OPENING_IMMEDIATE_ATTACK': {
      if (!context.sourceInstanceId) return next;
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return next;
      const tgt = findBoardInstance(next, ref.instanceId);
      if (!tgt) return next;
      return enqueueAttackOnChain(
        next,
        context.actor,
        context.sourceInstanceId,
        tgt.instance.controller,
        ref.instanceId
      );
    }

    case 'GS_REANIMATORS_DISCARD_HAND': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'HAND_INDEX') return next;
      const p = next.players[context.actor];
      if (ref.index < 0 || ref.index >= p.hand.length) return next;
      const discarded = p.hand[ref.index];
      next = {
        ...next,
        players: {
          ...next.players,
          [context.actor]: {
            ...p,
            hand: p.hand.filter((_, i) => i !== ref.index),
          },
        },
      };
      next = sendCardToDiscard(next, context.actor, discarded, { fromHand: true });
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `Reanimators [L2] GS (Auto): ${p.name} discarded ${discarded.name} to Discard.`
      );
    }

    case 'FACTION_CUSTOM': {
      const handler = getCustomOpHandler(op.handlerId);
      if (!handler?.applyTargets) return next;
      return handler.applyTargets({
        state: next,
        op,
        refs,
        remainingOps: [],
        context,
        cardCatalog,
        api,
      });
    }

    default:
      return next;
  }
  } finally {
    for (const cleanup of cleanups) {
      cleanup();
    }
  }
}

/**
 * ARR02: "Headlined Crowd Members are treated as played (you must pay their cost)."
 * Validates and deducts the revealed Crowd Member's play costs before flipping it to Front.
 */
export function payHeadlineCrowdMemberCost(
  state: MatchState,
  actorId: PlayerId,
  inst: import('./types').BoardCardInstance,
  api: import('./types').EngineOpsApi
): { state: MatchState; paid: boolean; reason: string | null } {
  if (inst.card.faceState !== 'CROWD_MEMBER') {
    return { state, paid: true, reason: null };
  }
  const check = canPayHeadlineCrowdMemberCost(state, actorId, inst);
  if (!check.legal) {
    return { state, paid: false, reason: check.reason };
  }
  const revealedCard: CardDefinition = { ...inst.card, faceState: 'NORMAL' };
  const paidRes = detachAndPayBoardPlayCosts(state, actorId, revealedCard, {
    excludeAbsorbInstanceId: inst.instanceId,
    fromOutsideField: false,
  });
  let next = paidRes.state;
  if (paidRes.absorbedEntries.length > 0 && findBoardInstance(next, inst.instanceId)) {
    next = updateBoardInstance(next, inst.instanceId, (b) => ({
      ...b,
      absorbedCards: [...(b.absorbedCards ?? []), ...paidRes.absorbedEntries],
    }));
    for (const entry of paidRes.absorbedEntries) {
      next = fireOnCardAbsorbedHooks(next, inst.instanceId, entry.card, api);
    }
  }

  return { state: next, paid: true, reason: null };
}

