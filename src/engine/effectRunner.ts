import {
  completeHeadlinedUniquePlacement,
  findOpenRegularOrOverflowSlot,
  gainArenaResource,
  notifyCardExhausted,
  notifyCardUnexhausted,
  sidelineBoardCard,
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
  revertCardToOriginalFace,
  sendCardToDiscard,
  updateBoardInstance,
} from './board';
import { getCardHooks, getCardScript, getCustomOpHandler, getEffectiveHooksForInstance } from './cards';
import {
  completeChroniteFlipUniquePlacement,
  completeHeraldUniquePlacement,
} from './chronites';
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
  destroyUnplacedBoardCandidate,
  getEngineOpsApi,
  obliterateBoardCard,
  releaseBanishedUnder,
} from './damage';
import { shuffleCards } from './decks';
import { collectTargetCandidates, describeEffectOp } from './effects';
import { hasFactionAccess } from './factionAccess';
import {
  canPayHeadlineCrowdMemberCost,
  cardHasFaction,
  cardMatchesNameSubstring,
  computePayDiscountForCard,
  doesCardIgnoreSlotLimit,
  doesCardMatchPayFilter,
  doesInstanceIgnoreSlotLimit,
  getEffectiveSpd,
  getRowSlotCapacity,
  isBuildingCard,
  isMinionCard,
  isSpellCard,
  parseKingdomLevelCost,
} from './factions';
import {
  absorbTargetOntoHost,
  fireOnCardAbsorbedHooks,
  notifyBoardCardPlayed,
  rescueOrphanedHusksL3,
} from './geneHunters';
import {
  allocatePowerToStores,
  getStoreCapacityForInstance,
  openMachineStoreWindow,
} from './machines';
import { getDeclaredFactionCount } from './zal';
import { completeReanimateUniquePlacement } from './reanimators';
import type {
  BoardCardInstance,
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
  completePuppetedGolemDiscard,
  completeRecklessCasterObliterate,
  enqueueAttackOnChain,
  promptZoneSelection,
  replayBoardCardInstance,
} from './effectHelpers';
import { applyTargetedEffectOp } from './targetedEffects';

// eslint-disable-next-line no-var
var registeredZeroDurEntryRunner:
  | ((
      state: MatchState,
      instanceId: string,
      targetPlayerId: PlayerId,
      cardCatalog?: Map<string, CardDefinition>
    ) => MatchState)
  | undefined;

export function registerZeroDurEntryRunner(
  runner: NonNullable<typeof registeredZeroDurEntryRunner>
): void {
  registeredZeroDurEntryRunner = runner;
}

export {
  applyTargetedEffectOp,
  checkTargetInterceptHooks,
  collectLegalAttackTargets,
  completeMimicTransform,
  completePuppetedGolemDiscard,
  completeRecklessCasterObliterate,
};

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
          const curFound = findBoardInstance(next, context.sourceInstanceId);
          if (
            curFound &&
            !curFound.instance.lockedUntilStartOfPlayer &&
            !curFound.instance.lockedUntilEndOfPlayer
          ) {
            const wasExhausted = curFound.instance.exhausted;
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
            if (wasExhausted) {
              next = notifyCardUnexhausted(
                next,
                curFound.instance.controller,
                curFound.instance.card,
                api
              );
            }
          }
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
        if (op.key === 'machinePower' && op.delta > 0) {
          next = allocatePowerToStores(next, context.actor);
        }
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
        const deckWasNonEmpty = actor.deck.length > 0;
        const take = Math.min(op.count, actor.deck.length);
        if (take > 0) {
          const drawnMp = actor.deck.slice(0, take).map((c) => ({ ...c, isMpCard: true }));
          const remDeck = actor.deck.slice(take);
          next = {
            ...next,
            players: {
              ...next.players,
              [context.actor]: {
                ...actor,
                deck: remDeck,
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
          if (deckWasNonEmpty && remDeck.length === 0) {
            next = checkDeckEmptiedHooks(next, context.actor);
          }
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
        const deckWasNonEmpty = targetP.deck.length > 0;
        const take = Math.min(op.count, targetP.deck.length);
        if (take > 0) {
          const milled = targetP.deck
            .slice(0, take)
            .map((c) => revertCardToOriginalFace(c));
          const remDeck = targetP.deck.slice(take);
          next = {
            ...next,
            zoneTransitionCountThisTurn: (next.zoneTransitionCountThisTurn ?? 0) + take,
            players: {
              ...next.players,
              [pid]: {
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
            next = checkDeckEmptiedHooks(next, pid);
          }
        }
        break;
      }

      case 'OBLITERATE_SELF_AND_DRAW': {
        let leftBoard = !context.sourceInstanceId;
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
            leftBoard = !findBoardInstance(next, context.sourceInstanceId);
          }
        }
        if (leftBoard) {
          next = drawCardsForPlayer(next, context.actor, op.count, context.sourceCard.name);
        }
        break;
      }

      case 'RETURN_BOTTOM_DISCARD_TO_HAND': {
        const actor = next.players[context.actor];
        if (actor.discard.length > 0) {
          const bottomCard = applyLivingOnNonDrawHandEntry(
            actor.discard[actor.discard.length - 1],
            actor
          );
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
            excludePreviouslyTargeted: true,
          },
          {
            op: 'DEAL_DAMAGE',
            amount: 2,
            filter: 'ANY_BOARD_CARD',
            minTargets: 0,
            maxTargets: 1,
            optionalChainGroup: 'firestorm-dmg',
            excludePreviouslyTargeted: true,
          },
          {
            op: 'DEAL_DAMAGE',
            amount: 1,
            filter: 'ANY_BOARD_CARD',
            minTargets: 0,
            maxTargets: 1,
            optionalChainGroup: 'firestorm-dmg',
            excludePreviouslyTargeted: true,
          },
          {
            op: 'DESTROY_TARGET',
            filter: 'OTHER_SPELL',
            minTargets: 0,
            maxTargets: 1,
            excludePreviouslyTargeted: true,
          },
        ];
        return runEffectOps(next, [...barrageOps, ...remainingOps], context, cardCatalog);
      }

      case 'PLAY_FIRESTORM_DISCOUNTED': {
        const actor = next.players[context.actor];
        if (actor.blockCostReductionUntilStartOf !== null) {
          next = sendCardToDiscard(next, context.actor, context.sourceCard);
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `${context.sourceCard.name} (Hand) Pay 1 failed: cost reductions are currently blocked → sent to Discard.`
          );
          break;
        }
        const backCap = getRowSlotCapacity(next, actor, 'back');
        const openBack = actor.backSlots.findIndex(
          (s, idx) => idx < backCap && s === null && !isSlotLocked(next, context.actor, 'back', idx)
        );
        if (openBack === -1) {
          next = sendCardToDiscard(next, context.actor, context.sourceCard);
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `${context.sourceCard.name} (Hand) Pay 1 failed: no open unlocked Back slot → sent to Discard.`
          );
          break;
        }
        const baseLv = parseKingdomLevelCost(context.sourceCard.cost) ?? 9;
        const extraPay = computePayDiscountForCard(actor, context.sourceCard);
        const effLv = Math.max(0, baseLv - (1 + extraPay));
        if (effLv > actor.resources.kingdomLv) {
          next = sendCardToDiscard(next, context.actor, context.sourceCard);
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `${context.sourceCard.name} (Hand) Pay 1 requires Kingdom LV ${effLv} (current LV: ${actor.resources.kingdomLv}) → sent to Discard.`
          );
          break;
        }
        const fsTax = payOutsideFieldPlayDiscardTax(
          next,
          context.actor,
          `${context.sourceCard.name} (Hand) Pay 1`
        );
        if (!fsTax.paid) {
          next = sendCardToDiscard(next, context.actor, context.sourceCard);
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `${context.sourceCard.name} (Hand) Pay 1 failed: requires 1 card in hand to discard to play from outside the field → sent to Discard.`
          );
          break;
        }
        next = fsTax.state;
        const taxedActor = next.players[context.actor];
        const inst = makeBoardInstance(
          `inst-${next.nextInstanceSeq}`,
          context.sourceCard,
          context.actor,
          'back',
          openBack,
          false,
          { firestormSelfFinalHit: true }
        );
        const nextBack = [...taxedActor.backSlots];
        nextBack[openBack] = inst;
        next = {
          ...next,
          nextInstanceSeq: next.nextInstanceSeq + 1,
          cardsPlayedThisTurn: (next.cardsPlayedThisTurn ?? 0) + 1,
          players: {
            ...next.players,
            [context.actor]: {
              ...taxedActor,
              backSlots: nextBack,
              activePayDiscount:
                taxedActor.activePayDiscount &&
                doesCardMatchPayFilter(context.sourceCard, taxedActor.activePayDiscount.filter)
                  ? null
                  : taxedActor.activePayDiscount,
              playedMaxKingdomLvThisTurn: Math.max(taxedActor.playedMaxKingdomLvThisTurn, baseLv),
            },
          },
        };
        next = normalizePlayerBoardSlots(next, context.actor);
        const liveInst = findBoardInstance(next, inst.instanceId)?.instance ?? inst;
        if (!isBoardCardInactive(liveInst) && getStoreCapacityForInstance(liveInst) > 0) {
          next = openMachineStoreWindow(next, liveInst.controller);
        }
        next = pushEvent(
          next,
          context.actor,
          'RESOLVE',
          `${context.sourceCard.name} entered Back Slot ${liveInst.slotIndex + 1} via (Hand) Pay 1 (final barrage hit targets ${taxedActor.name} & destroys self)!`
        );
        const oppId = otherPlayer(context.actor);
        const allWatchers = collectSortedActiveBoardInstances(next).filter(
          (b) => b.instanceId !== inst.instanceId
        );
        for (const watcher of allWatchers) {
          const latestWatcher = findBoardInstance(next, watcher.instanceId);
          if (!latestWatcher) continue;
          const latestPlayed = findBoardInstance(next, inst.instanceId)?.instance ?? liveInst;
          for (const h of getEffectiveHooksForInstance(latestWatcher.instance)) {
            if (latestWatcher.instance.controller === context.actor && h.onOwnerPlayedCard) {
              next = h.onOwnerPlayedCard({
                state: next,
                self: latestWatcher.instance,
                owner: context.actor,
                playedInst: latestPlayed,
                api,
              });
            }
            if (latestWatcher.instance.controller === oppId && h.onOpponentPlayedCard) {
              next = h.onOpponentPlayedCard({
                state: next,
                self: latestWatcher.instance,
                owner: oppId,
                playedInst: latestPlayed,
                api,
              });
            }
          }
        }
        break;
      }

      case 'CHOOSE_ONE': {
        let filteredOptions = op.options;
        if (context.sourceInstanceId) {
          const srcFound = findBoardInstance(next, context.sourceInstanceId);
          if (srcFound) {
            const availDrain =
              srcFound.instance.attachedMp.length + getReserveMpForPlayer(next.players[context.actor]);
            const affordable = op.options.filter((opt) => {
              const firstOp = opt.ops[0];
              if (firstOp && firstOp.op === 'DRAIN_EXACT') {
                return availDrain >= firstOp.amount;
              }
              return true;
            });
            if (affordable.length > 0) {
              filteredOptions = affordable;
            }
          }
        }
        return {
          ...next,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: context.actor,
            title: op.promptTitle,
            description: `Choose one effect for ${context.sourceCard.name}.`,
            options: filteredOptions,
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
          const matchesKeyword =
            kw === 'minion'
              ? isMinionCard(card)
              : kw === 'building'
                ? isBuildingCard(card)
                : kw === 'spell'
                  ? isSpellCard(card)
                  : card.faceState !== 'VOID' && !card.isMpCard && card.type.toLowerCase().includes(kw);
          if (matchesKeyword) {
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
        const candidates: PromptCandidate[] = opp.discard
          .map((c, index) => ({ c, index }))
          .filter(({ c }) => c.faceState !== 'VOID')
          .map(({ c, index }) => ({
            id: `disc:${oppId}:${index}`,
            label: c.name,
            sublabel: `${opp.name} Discard · ${c.type}`,
            ref: { kind: 'DISCARD_INDEX', owner: oppId, index },
          }));
        const exactCount = Math.min(op.count, candidates.length);
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'opponent Discard is empty.',
          { minTargets: exactCount, maxTargets: exactCount }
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
        const boardCandidates = collectTargetCandidates(next, 'OWN_OTHER_BOARD_CARD', context, {
          bypassProtection: true,
        }).filter((c) => {
          if (c.ref.kind !== 'BOARD_CARD') return false;
          const f = findBoardInstance(next, c.ref.instanceId);
          if (!f) return false;
          if (isSlotLocked(next, f.playerId, f.row, f.slotIndex)) return false;
          return f.instance.card.faceState !== 'VOID';
        });

        const attachedSubCandidates: PromptCandidate[] = [];
        for (const pid of ['P1', 'P2'] as PlayerId[]) {
          const bp = next.players[pid];
          for (const b of [...bp.frontSlots, ...bp.backSlots]) {
            if (!b || b.instanceId === context.sourceInstanceId || b.controller !== context.actor) {
              continue;
            }
            b.attachedMp.forEach((mp, idx) => {
              if (mp.faceState === 'VOID') return;
              const encId = `field-att-mp:${b.instanceId}:${idx}`;
              attachedSubCandidates.push({
                id: encId,
                label: `${(mp.originalFace ?? mp).name} (Attached MP on ${b.card.name})`,
                sublabel: 'Attached MP on your field',
                ref: { kind: 'BOARD_CARD', instanceId: encId },
              });
            });
            (b.absorbedCards ?? []).forEach((abs, idx) => {
              if (abs.card.faceState === 'VOID') return;
              const encId = `field-att-abs:${b.instanceId}:${idx}`;
              const cardLabel = abs.faceDownHusk
                ? `Husk (${(abs.card.originalFace ?? abs.card).name})`
                : abs.card.name;
              attachedSubCandidates.push({
                id: encId,
                label: `${cardLabel} (Attached on ${b.card.name})`,
                sublabel: 'Attached card on your field',
                ref: { kind: 'BOARD_CARD', instanceId: encId },
              });
            });
            (b.attachedActiveCards ?? []).forEach((att) => {
              if (
                att.instanceId === context.sourceInstanceId ||
                att.controller !== context.actor ||
                att.card.faceState === 'VOID'
              ) {
                return;
              }
              const encId = `field-att-act:${b.instanceId}:${att.instanceId}`;
              attachedSubCandidates.push({
                id: encId,
                label: `${att.card.name} (Attached on ${b.card.name})`,
                sublabel: 'Attached active card on your field',
                ref: { kind: 'BOARD_CARD', instanceId: encId },
              });
            });
          }
        }

        const candidates = [...boardCandidates, ...attachedSubCandidates];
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
        const handMpCount = actor.hand.filter((c) => c.isMpCard).length;
        const candidates = collectTargetCandidates(next, 'ANY_FRONT_WITH_HP', context, {
          requireHpStat: true,
          isDamageEffect: false,
        }).filter((c) => {
          if (c.ref.kind !== 'BOARD_CARD') return false;
          const tf = findBoardInstance(next, c.ref.instanceId);
          if (!tf) return false;
          const reqMp = Math.max(0, (getEffectiveBoardHp(tf.instance) ?? 1) - 1);
          return reqMp <= handMpCount;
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
        const backCap = getRowSlotCapacity(next, actor, 'back');
        const openBack = actor.backSlots.findIndex(
          (s, idx) => idx < backCap && s === null && !isSlotLocked(next, context.actor, 'back', idx)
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
        if (hasOutsideFieldPlayDiscardTax(next, context.actor) && actor.hand.length < 1) {
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `${context.sourceCard.name} D (Obl): requires 1 card in hand to discard to play from outside the field.`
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
        const oblTax = payOutsideFieldPlayDiscardTax(
          next,
          context.actor,
          `${context.sourceCard.name} D (Obl)`
        );
        if (!oblTax.paid) break;
        next = oblTax.state;
        const taxedOblActor = next.players[context.actor];
        const card = { ...taxedOblActor.oblivion[obIdx], isMpCard: false };
        const freshInst = makeBoardInstance(
          `inst-${next.nextInstanceSeq}`,
          card,
          context.actor,
          'back',
          openBack,
          false
        );
        const nextBack = [...taxedOblActor.backSlots];
        nextBack[openBack] = freshInst;
        next = {
          ...next,
          phase: 'R',
          nextInstanceSeq: next.nextInstanceSeq + 1,
          players: {
            ...next.players,
            [context.actor]: {
              ...taxedOblActor,
              oblivion: taxedOblActor.oblivion.filter((_, idx) => idx !== obIdx),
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
        const deckWasNonEmpty = actor.deck.length > 0;
        const returnedCard = applyLivingOnNonDrawHandEntry(
          { ...actor.oblivion[obIdx], isMpCard: false },
          actor
        );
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
        if (deckWasNonEmpty && restDeck.length === 0) {
          next = checkDeckEmptiedHooks(next, context.actor);
        }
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
        const exclSet =
          'excludePreviouslyTargeted' in op.activeOp &&
          op.activeOp.excludePreviouslyTargeted &&
          op.originalContext.excludedTargetInstanceIds
            ? new Set(op.originalContext.excludedTargetInstanceIds)
            : null;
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
          (c) =>
            !(
              c.ref.kind === 'BOARD_CARD' &&
              (c.ref.instanceId === op.nobleInstanceId || Boolean(exclSet?.has(c.ref.instanceId)))
            )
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
        const nextContext: EffectContext =
          'excludePreviouslyTargeted' in op.activeOp && op.activeOp.excludePreviouslyTargeted
            ? {
                ...op.originalContext,
                excludedTargetInstanceIds: [
                  ...(op.originalContext.excludedTargetInstanceIds ?? []),
                  op.nobleInstanceId,
                ],
              }
            : op.originalContext;
        return runEffectOps(applied, op.remainingOps, nextContext, cardCatalog);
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
          op.nobleInstanceId,
          { fromEffect: true }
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
        const item = op.stackItem;
        const asPurity = Boolean(item.playModeFlags?.asPurityToken);
        const purityStat = getDeclaredFactionCount(next.players[item.actor]) === 0 ? 2 : 1;
        const discardIncomingForUnique = (reasonMsg: string) => {
          const candCard: CardDefinition = asPurity
            ? {
                ...item.card,
                originalFace: item.card.originalFace ?? item.card,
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
          next = destroyUnplacedBoardCandidate(
            next,
            item.card.originalOwner ?? item.actor,
            item.actor,
            candCard,
            item.targetRow,
            reasonMsg,
            {
              attachedMp: item.attachedMpOnPlay,
              absorbedCards: item.absorbedOnPlay,
              effectsDisabled: asPurity,
            }
          );
          next = pushEvent(next, item.actor, 'RESOLVE', reasonMsg);
        };

        const idsToDestroy =
          op.existingInstanceIds !== undefined
            ? op.existingInstanceIds
            : [op.existingInstanceId];
        for (let dIdx = 0; dIdx < idsToDestroy.length; dIdx++) {
          const existingId = idsToDestroy[dIdx];
          const existingFound = findBoardInstance(next, existingId);
          if (
            existingFound &&
            !isSlotLocked(next, existingFound.playerId, existingFound.row, existingFound.slotIndex)
          ) {
            next = destroyBoardCard(
              next,
              existingFound.playerId,
              existingFound.row,
              existingFound.slotIndex,
              'SYSTEM',
              `Unique rule conflict (${item.card.name})`
            );
            if (next.pendingPrompt) {
              const remainingExisting = idsToDestroy.slice(dIdx + 1);
              const resumeOp: EffectOp = {
                op: 'UNIQUE_DESTROY_EXISTING',
                existingInstanceId: remainingExisting[0] ?? '__POST_UNIQUE_PROMPT__',
                existingInstanceIds: remainingExisting,
                stackItem: item,
              };
              const resumeStackItem: StackItem = {
                id: `unique-resume-${next.nextInstanceSeq}`,
                kind: 'ACTIVATE_CARD_EFFECT',
                actor: item.actor,
                sourceCard: item.card,
                sourceInstanceId: null,
                abilityId: 'unique-conflict-resume',
                label: `${item.card.name} — Unique Rule Placement`,
                ops: [resumeOp, ...remainingOps],
                spd: 0,
              };
              return {
                ...next,
                nextInstanceSeq: next.nextInstanceSeq + 1,
                resolutionQueue: [resumeStackItem, ...next.resolutionQueue],
              };
            }
          }
        }

        // Verify all conflicting existing Uniques actually left the board (could be locked or saved by a replacement effect)
        const existingStillPresent = idsToDestroy.some((id) => Boolean(findBoardInstance(next, id)));
        const otherUniqueConflict =
          !asPurity && findControlledUniqueConflict(next, item.actor, item.card) !== null;
        if (existingStillPresent || otherUniqueConflict) {
          discardIncomingForUnique(
            `Unique rule: existing conflicting Unique card remained on the field — incoming ${item.card.name} was destroyed before (Play) effects.`
          );
          break;
        }

        const actorState = next.players[item.actor];
        const rowCap = getRowSlotCapacity(next, actorState, item.targetRow);
        const cardIgnoresLimit = Boolean(
          !asPurity && doesCardIgnoreSlotLimit(item.card, item.targetRow)
        );
        let targetSlots =
          item.targetRow === 'front' ? [...actorState.frontSlots] : [...actorState.backSlots];
        let resolvedSlotIndex = item.targetSlotIndex;
        let slotFizzleReason: string | null = null;

        if (cardIgnoresLimit) {
          if (
            resolvedSlotIndex >= rowCap &&
            !isSlotLocked(next, item.actor, item.targetRow, resolvedSlotIndex) &&
            (targetSlots[resolvedSlotIndex] ?? null) === null
          ) {
            while (targetSlots.length <= resolvedSlotIndex) {
              targetSlots.push(null);
            }
          } else {
            const ov = findOrExpandOverflowSlot(next, item.actor, item.targetRow);
            targetSlots = ov.nextSlots;
            resolvedSlotIndex = ov.slotIndex;
          }
        } else {
          while (targetSlots.length < rowCap) {
            targetSlots.push(null);
          }
          const nonIgnoredOccupied = targetSlots.filter(
            (s) => s !== null && !doesInstanceIgnoreSlotLimit(s, item.targetRow)
          ).length;
          if (resolvedSlotIndex < 0 || resolvedSlotIndex >= rowCap) {
            slotFizzleReason = `${item.targetRow} slot ${resolvedSlotIndex + 1} is out of bounds (cap ${rowCap})`;
          } else if (isSlotLocked(next, item.actor, item.targetRow, resolvedSlotIndex)) {
            slotFizzleReason = `${item.targetRow} slot ${resolvedSlotIndex + 1} is locked`;
          } else if (targetSlots[resolvedSlotIndex] !== null) {
            slotFizzleReason = `${item.targetRow} slot ${resolvedSlotIndex + 1} is no longer open`;
          } else if (nonIgnoredOccupied >= rowCap) {
            slotFizzleReason = `${item.targetRow} row slot cap (${rowCap}) reached`;
          }
        }

        if (slotFizzleReason) {
          if (item.fromHand) {
            next = sendCardToDiscard(next, item.actor, item.card);
          }
          for (const mp of item.attachedMpOnPlay ?? []) {
            next = sendCardToDiscard(next, item.actor, mp, { forceMp: true });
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
            next = rescueOrphanedHusksL3(next, item.actor, [orphanCard], {
              reason: `${item.card.name} fizzled`,
              api,
            });
          }
          next = pushEvent(
            next,
            item.actor,
            'ERROR',
            `${item.card.name} fizzled on resolution: ${slotFizzleReason}${item.fromHand ? ' → sent to Discard' : ''}.`
          );
          break;
        }

        const resolvedCard: CardDefinition = asPurity
          ? {
              ...item.card,
              originalFace: item.card.originalFace ?? item.card,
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
          cardHasFaction(resolvedCard, 'Arena') && hasFactionAccess(actorState, 'Arena', 2, undefined, next);
        const droneL3Unexhausted =
          resolvedCard.faceState === 'DRONE' && hasFactionAccess(actorState, 'Machines', 3, undefined, next);

        const isMinion = isMinionCard(resolvedCard);
        const inst = makeBoardInstance(
          `inst-${next.nextInstanceSeq}`,
          resolvedCard,
          item.actor,
          item.targetRow,
          resolvedSlotIndex,
          isMinion ? !(arenaL2Unexhausted || droneL3Unexhausted) : false,
          {
            attachedMp: item.attachedMpOnPlay ? [...item.attachedMpOnPlay] : [],
            absorbedCards: item.absorbedOnPlay ? [...item.absorbedOnPlay] : [],
            effectsDisabled: asPurity || Boolean(item.effectsDisabledUntilStartOf),
            firestormSelfFinalHit: Boolean(item.firestormSelfFinalHit),
            customFlags: {
              ...(item.playModeFlags?.free ? { playedForFree: true } : {}),
              ...(asPurity ? { isPurityToken: true } : {}),
            },
            customStringFlags: item.effectsDisabledUntilStartOf
              ? { effectsDisabledUntilStartOf: item.effectsDisabledUntilStartOf }
              : {},
          }
        );
        targetSlots[resolvedSlotIndex] = inst;
        const playedLv =
          resolvedCard.faction === 'Kingdom' && !asPurity
            ? parseKingdomLevelCost(resolvedCard.cost) ?? 0
            : 0;
        next = {
          ...next,
          nextInstanceSeq: next.nextInstanceSeq + 1,
          cardsPlayedThisTurn: (next.cardsPlayedThisTurn ?? 0) + 1,
          players: {
            ...next.players,
            [item.actor]: {
              ...actorState,
              frontSlots: item.targetRow === 'front' ? targetSlots : actorState.frontSlots,
              backSlots: item.targetRow === 'back' ? targetSlots : actorState.backSlots,
              playedMaxKingdomLvThisTurn: Math.max(actorState.playedMaxKingdomLvThisTurn, playedLv),
            },
          },
        };
        next = normalizePlayerBoardSlots(next, item.actor);
        const liveInst = findBoardInstance(next, inst.instanceId)?.instance ?? inst;
        if (!isBoardCardInactive(liveInst) && getStoreCapacityForInstance(liveInst) > 0) {
          next = openMachineStoreWindow(next, liveInst.controller);
        }
        next = pushEvent(
          next,
          item.actor,
          'RESOLVE',
          `Unique rule: replaced existing copy — ${resolvedCard.name} entered ${item.targetRow} Slot ${liveInst.slotIndex + 1}.`
        );

        const oppId = otherPlayer(item.actor);
        const allWatchers = collectSortedActiveBoardInstances(next).filter(
          (b) => b.instanceId !== inst.instanceId
        );

        for (const watcher of allWatchers) {
          const latestWatcher = findBoardInstance(next, watcher!.instanceId);
          if (!latestWatcher) continue;
          for (const h of getEffectiveHooksForInstance(latestWatcher.instance)) {
            if (latestWatcher.instance.controller === item.actor && h.onOwnerPlayedCard) {
              next = h.onOwnerPlayedCard({
                state: next,
                self: latestWatcher.instance,
                owner: item.actor,
                playedInst: inst,
                api,
              });
            }
            if (latestWatcher.instance.controller === oppId && h.onOpponentPlayedCard) {
              next = h.onOpponentPlayedCard({
                state: next,
                self: latestWatcher.instance,
                owner: oppId,
                playedInst: inst,
                api,
              });
            }
          }
        }

        if (inst.absorbedCards && inst.absorbedCards.length > 0) {
          for (const absEntry of inst.absorbedCards) {
            const freshAll = [
              ...next.players.P1.frontSlots,
              ...next.players.P1.backSlots,
              ...next.players.P2.frontSlots,
              ...next.players.P2.backSlots,
            ].filter((b) => b !== null && !isBoardCardInactive(b));
            for (const w of freshAll) {
              const latestW = findBoardInstance(next, w!.instanceId);
              if (!latestW) continue;
              const latestSelf = findBoardInstance(next, inst.instanceId)?.instance ?? inst;
              for (const h of getEffectiveHooksForInstance(latestW.instance)) {
                if (h.onCardAbsorbed) {
                  next = h.onCardAbsorbed({
                    state: next,
                    self: latestW.instance,
                    owner: latestW.instance.controller,
                    absorberInst: latestSelf,
                    absorbedCard: absEntry.card,
                    api,
                  });
                }
              }
            }
          }
        }

        next = checkAttachedMpEmptyHook(next, inst.instanceId);
        const script = getCardScript(resolvedCard);
        if (
          !item.playModeFlags?.skipPlayEffects &&
          !asPurity &&
          !inst.effectsDisabled &&
          script?.onPlay &&
          script.onPlay.length > 0 &&
          !next.pendingPrompt
        ) {
          next = runEffectOps(
            next,
            script.onPlay,
            { actor: item.actor, sourceCard: resolvedCard, sourceInstanceId: inst.instanceId },
            cardCatalog
          );
        }
        break;
      }

      case 'UNIQUE_DESTROY_NEW': {
        const item = op.stackItem;
        const asPurity = Boolean(item.playModeFlags?.asPurityToken);
        const purityStatNew = getDeclaredFactionCount(next.players[item.actor]) === 0 ? 2 : 1;
        const candCard: CardDefinition = asPurity
          ? {
              ...item.card,
              originalFace: item.card.originalFace ?? item.card,
              faceState: 'NORMAL',
              type: 'Minion',
              region: 'Front',
              cost: '0',
              atk: purityStatNew,
              hp: purityStatNew,
              dur: null,
              effects: '',
            }
          : item.card;
        const reasonMsg = `Unique rule: newly played ${item.card.name} was destroyed before (Play) effects.`;
        next = destroyUnplacedBoardCandidate(
          next,
          item.card.originalOwner ?? item.actor,
          item.actor,
          candCard,
          item.targetRow,
          reasonMsg,
          {
            attachedMp: item.attachedMpOnPlay,
            absorbedCards: item.absorbedOnPlay,
            effectsDisabled: asPurity,
          }
        );
        next = pushEvent(next, item.actor, 'RESOLVE', reasonMsg);
        break;
      }

      case 'UNIQUE_RESOLVE_DIRECT': {
        const discardIncomingDirect = (reasonMsg: string) => {
          next = destroyUnplacedBoardCandidate(
            next,
            op.trueOwner,
            op.owner,
            op.card,
            op.destRow,
            reasonMsg,
            {
              attachedMp: op.attachedMp,
              absorbedCards: op.absorbedOnPlay,
              effectsDisabled: op.effectsDisabled,
              customFlags: op.customFlags,
              customCounters: op.customCounters,
              flippedFromId: op.flippedFromId,
              flippedFromStats: op.flippedFromStats,
            }
          );
          next = pushEvent(next, op.owner, 'RESOLVE', reasonMsg);
        };

        if (op.mode === 'DESTROY_NEW') {
          const kindLabel =
            op.placementKind === 'HEADLINE'
              ? 'Headlined'
              : op.placementKind === 'HERALD'
                ? 'Heralded'
                : op.placementKind === 'REANIMATE'
                  ? 'Reanimated'
                  : op.placementKind === 'FREE_PLAY'
                    ? 'played'
                    : 'flipped';
          discardIncomingDirect(
            `Unique rule: newly ${kindLabel} ${op.card.name} was destroyed before (Play) effects.`
          );
          break;
        }

        const idsToDestroy =
          op.existingInstanceIds && op.existingInstanceIds.length > 0
            ? op.existingInstanceIds
            : [op.existingInstanceId];
        for (const existingId of idsToDestroy) {
          const existingFound = findBoardInstance(next, existingId);
          if (
            existingFound &&
            !isSlotLocked(next, existingFound.playerId, existingFound.row, existingFound.slotIndex)
          ) {
            next = destroyBoardCard(
              next,
              existingFound.playerId,
              existingFound.row,
              existingFound.slotIndex,
              'SYSTEM',
              `Unique rule conflict (${op.card.name})`
            );
          }
        }

        if (
          idsToDestroy.some((id) => Boolean(findBoardInstance(next, id))) ||
          findControlledUniqueConflict(next, op.owner, op.card)
        ) {
          discardIncomingDirect(
            `Unique rule: existing conflicting Unique card remained on the field — incoming ${op.card.name} was destroyed before (Play) effects.`
          );
          break;
        }

        if (op.placementKind === 'HEADLINE') {
          next = completeHeadlinedUniquePlacement(
            next,
            op.owner,
            op.trueOwner,
            op.card,
            {
              exhausted: op.exhausted,
              wasExhausted: op.wasExhausted,
              attachedMp: op.attachedMp,
              absorbedOnPlay: op.absorbedOnPlay,
              setAtk: op.setAtk,
              setHp: op.setHp,
              customFlags: op.customFlags,
              reason: op.reason,
            },
            api,
            (s, inst) => {
              const sc = getCardScript(inst.card);
              if (!sc?.onPlay || sc.onPlay.length === 0) return s;
              return runEffectOps(
                s,
                sc.onPlay,
                { actor: op.owner, sourceCard: inst.card, sourceInstanceId: inst.instanceId },
                cardCatalog
              );
            }
          );
        } else if (op.placementKind === 'HERALD') {
          next = completeHeraldUniquePlacement(next, {
            owner: op.owner,
            trueOwner: op.trueOwner,
            actor: op.actor,
            card: op.card,
            destRow: op.destRow,
            exhausted: op.exhausted,
            setAtk: op.setAtk,
            setHp: op.setHp,
            effectsDisabled: op.effectsDisabled,
            skipPlayEffects: op.skipPlayEffects,
            customFlags: op.customFlags,
            customCounters: op.customCounters,
            afterPlayOps: op.afterPlayOps,
            reason: op.reason,
            cardCatalog,
          });
        } else if (op.placementKind === 'REANIMATE') {
          next = completeReanimateUniquePlacement(
            next,
            {
              actingPlayer: op.owner,
              trueOwner: op.trueOwner,
              resolvedCard: op.card,
              free: op.free,
              attachedMp: op.attachedMp,
              absorbedOnPlay: op.absorbedOnPlay,
              costNote: op.costNote,
            },
            cardCatalog,
            api
          );
        } else if (op.placementKind === 'FREE_PLAY') {
          const destPlayer = next.players[op.owner];
          const ignoresLimit = doesCardIgnoreSlotLimit(op.card, op.destRow, op.customFlags);
          let nextSlots: Array<BoardCardInstance | null> | null = null;
          let slotIndex = -1;
          if (ignoresLimit) {
            const ov = findOrExpandOverflowSlot(next, op.owner, op.destRow);
            nextSlots = [...ov.nextSlots];
            slotIndex = ov.slotIndex;
          } else {
            const rowCap = getRowSlotCapacity(next, destPlayer, op.destRow);
            const raw = op.destRow === 'front' ? [...destPlayer.frontSlots] : [...destPlayer.backSlots];
            while (raw.length < rowCap) raw.push(null);
            const openIdx = raw.findIndex(
              (s, idx) => idx < rowCap && s === null && !isSlotLocked(next, op.owner, op.destRow, idx)
            );
            if (openIdx !== -1) {
              nextSlots = raw;
              slotIndex = openIdx;
            }
          }
          if (!nextSlots || slotIndex === -1) {
            discardIncomingDirect(
              `${op.card.name} fizzled after Unique conflict: no open ${op.destRow} slot remained.`
            );
            break;
          }
          const inst = makeBoardInstance(
            `inst-${next.nextInstanceSeq}`,
            op.card,
            op.owner,
            op.destRow,
            slotIndex,
            op.exhausted,
            {
              owner: op.trueOwner,
              controller: op.owner,
              customFlags: op.customFlags,
              absorbedCards: op.absorbedOnPlay ? [...op.absorbedOnPlay] : [],
            }
          );
          nextSlots[slotIndex] = inst;
          next = {
            ...next,
            nextInstanceSeq: next.nextInstanceSeq + 1,
            cardsPlayedThisTurn: (next.cardsPlayedThisTurn ?? 0) + 1,
            players: {
              ...next.players,
              [op.owner]: {
                ...destPlayer,
                frontSlots: op.destRow === 'front' ? nextSlots : destPlayer.frontSlots,
                backSlots: op.destRow === 'back' ? nextSlots : destPlayer.backSlots,
              },
            },
          };
          next = normalizePlayerBoardSlots(next, op.owner);
          for (const absId of op.absorbSourceInstanceIds ?? []) {
            next = absorbTargetOntoHost(
              next,
              absId,
              inst.instanceId,
              { reason: `${op.reason ?? op.card.name} Absorb cost` },
              api
            ).state;
          }
          const liveInst = findBoardInstance(next, inst.instanceId)?.instance ?? inst;
          if (!isBoardCardInactive(liveInst) && getStoreCapacityForInstance(liveInst) > 0) {
            next = openMachineStoreWindow(next, liveInst.controller);
          }
          next = pushEvent(
            next,
            op.owner,
            'RESOLVE',
            `Played ${op.card.name} into ${op.destRow} Slot ${liveInst.slotIndex + 1}${op.skipPlayEffects ? ' without (Play) effects' : ''}.`
          );
          for (const a of op.absorbedOnPlay ?? []) {
            next = fireOnCardAbsorbedHooks(next, liveInst.instanceId, a.card, api);
          }
          next = notifyBoardCardPlayed(next, op.owner, liveInst, api);
          if (!op.skipPlayEffects) {
            const sc = getCardScript(op.card);
            if (sc?.onPlay && sc.onPlay.length > 0 && !next.pendingPrompt) {
              next = runEffectOps(
                next,
                sc.onPlay,
                { actor: op.owner, sourceCard: op.card, sourceInstanceId: liveInst.instanceId },
                cardCatalog
              );
            }
          }
        } else {
          next = completeChroniteFlipUniquePlacement(next, {
            owner: op.owner,
            trueOwner: op.trueOwner,
            card: op.card,
            destRow: op.destRow,
            exhausted: op.exhausted,
            flippedFromId: op.flippedFromId,
            flippedFromStats: op.flippedFromStats,
            flipDirection: op.flipDirection,
            cardCatalog,
          });
        }

        if (next.pendingPrompt) {
          if (remainingOps.length > 0) {
            const contItem: StackItem = {
              kind: 'ACTIVATE_CARD_EFFECT',
              id: `unique-cont-${next.nextEventSeq}`,
              actor: context.actor,
              sourceCard: context.sourceCard,
              sourceInstanceId: context.sourceInstanceId,
              abilityId: 'unique-cont',
              label: `${context.sourceCard.name} (continued)`,
              spd: 0,
              ops: remainingOps,
            };
            next = {
              ...next,
              nextEventSeq: next.nextEventSeq + 1,
              resolutionQueue: [...next.resolutionQueue, contItem],
            };
          }
          return next;
        }
        break;
      }

      case 'GAIN_ARENA_RESOURCE': {
        next = gainArenaResource(
          next,
          context.actor,
          op.kind,
          op.amount,
          context.sourceCard.name,
          api
        );
        break;
      }

      case 'SIDELINE_TARGET': {
        const candidates = collectTargetCandidates(next, op.filter, context, {
          bypassProtection: op.filter.startsWith('OWN_'),
        });
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'no legal cards to Sideline.',
          {
            minTargets: op.minTargets ?? 1,
            maxTargets: op.maxTargets ?? 1,
            title: `${context.sourceCard.name} — Sideline Target`,
            description: `Choose card(s) to Sideline.`,
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'SIDELINE_FROM_HAND': {
        const actorP = next.players[context.actor];
        const candidates: PromptCandidate[] = actorP.hand.map((c, idx) => ({
          id: `hand:${context.actor}:${idx}`,
          label: `${c.name}`,
          sublabel: `${c.faction} · Cost ${c.cost || '0'}`,
          ref: { kind: 'HAND_INDEX', owner: context.actor, index: idx },
        }));
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'hand is empty — cannot Sideline from hand.',
          {
            minTargets: op.optional ? 0 : Math.min(op.count, candidates.length),
            maxTargets: Math.min(op.count, candidates.length),
            title: `${context.sourceCard.name} — Sideline from Hand`,
            description: `Select up to ${op.count} card(s) from hand to play as Crowd Member(s).`,
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'SIDELINE_ALL_OWN_FRONT': {
        const actorP = next.players[context.actor];
        const frontIds = actorP.frontSlots
          .filter(
            (s): s is NonNullable<typeof s> =>
              s !== null && (!op.excludeSelf || s.instanceId !== context.sourceInstanceId)
          )
          .map((s) => s.instanceId);
        for (const id of frontIds) {
          next = sidelineBoardCard(
            next,
            id,
            { actor: context.actor, reason: context.sourceCard.name },
            api
          );
        }
        break;
      }

      case 'HEADLINE_TARGET': {
        let candidates = collectTargetCandidates(next, op.filter, context, {
          bypassProtection: op.filter === 'OWN_BACK_CARD',
        });
        if (!op.free) {
          candidates = candidates.filter((c) => {
            if (c.ref.kind !== 'BOARD_CARD') return true;
            const found = findBoardInstance(next, c.ref.instanceId);
            if (!found) return false;
            return canPayHeadlineCrowdMemberCost(next, context.actor, found.instance).legal;
          });
        }
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          op.free
            ? 'no Back cards available to Headline.'
            : 'no affordable Back cards available to Headline.',
          {
            minTargets: op.minTargets ?? 1,
            maxTargets: 1,
            title: `${context.sourceCard.name} — Headline Target`,
            description: op.free
              ? 'Choose a Back card to Headline to the Front for free.'
              : 'Choose a Back card to Headline to the Front (Crowd Members require paying their cost).',
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'ENCORE_CHANT_SEQUENCE': {
        const opsSeq: EffectOp[] = [
          { op: 'SIDELINE_TARGET', filter: 'ANY_FRONT_CARD', minTargets: 1, maxTargets: 1 },
          { op: 'HEADLINE_TARGET', filter: 'ANY_BACK_CARD', free: false, minTargets: 1 },
          { op: 'ENCORE_CHANT_FINISH' },
        ];
        return runEffectOps(next, [...opsSeq, ...remainingOps], context, cardCatalog);
      }

      case 'ENCORE_CHANT_FINISH': {
        const afterP = next.players[context.actor];
        const remainingFront = afterP.frontSlots.filter(
          (s): s is NonNullable<typeof s> => s !== null
        );
        if (remainingFront.length === 1) {
          const solo = remainingFront[0];
          const wasExh = solo.exhausted;
          if (!solo.lockedUntilStartOfPlayer && !solo.lockedUntilEndOfPlayer) {
            next = updateBoardInstance(next, solo.instanceId, (inst) => ({
              ...inst,
              exhausted: false,
            }));
            if (wasExh) {
              next = notifyCardUnexhausted(next, solo.controller, solo.card, api);
            }
          }
          const updatedP = next.players[context.actor];
          next = {
            ...next,
            players: {
              ...next.players,
              [context.actor]: {
                ...updatedP,
                extraCombatPhasesQueued: updatedP.extraCombatPhasesQueued + 1,
              },
            },
          };
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: solo Front ${solo.card.name} unexhausted — queued an extra Combat phase after Regroup!`
          );
        }
        break;
      }

      case 'MANEATER_PLAY': {
        const candidates = collectTargetCandidates(next, 'ANY_BOARD_CARD', context, {
          maxHp: 1,
          requireHpStat: true,
        });
        if (candidates.length === 0) {
          next = applyTargetedEffectOp(next, op, [], context, cardCatalog);
          if (next.pendingPrompt) return next;
          break;
        }
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'no cards with <=1 HP.',
          {
            minTargets: Math.min(3, candidates.length),
            maxTargets: Math.min(3, candidates.length),
            title: `${context.sourceCard.name} — Destroy up to 3 Cards (<=1 HP)`,
            description:
              'Destroy 3 cards with 1 or less HP (if fewer than 3 minions destroyed, destroy another own minion).',
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'DESTROY_ALL_OWN_BOARD': {
        const actorP = next.players[context.actor];
        const targets = [...actorP.frontSlots, ...actorP.backSlots]
          .filter(
            (s): s is NonNullable<typeof s> =>
              s !== null && (!op.excludeSelf || s.instanceId !== context.sourceInstanceId)
          )
          .map((s) => s.instanceId);
        for (const id of targets) {
          const found = findBoardInstance(next, id);
          if (!found) continue;
          next = destroyBoardCard(
            next,
            found.playerId,
            found.row,
            found.slotIndex,
            context.actor,
            context.sourceCard.name,
            { fromCardOrFactionEffect: true }
          );
        }
        break;
      }

      case 'SEARCH_DECK_BY_NAME': {
        const actorP = next.players[context.actor];
        const needle = op.nameSubstring.toLowerCase();
        const candidates: PromptCandidate[] = [];
        const seenIds = new Set<string>();
        actorP.deck.forEach((c, idx) => {
          if (!cardMatchesNameSubstring(c, needle)) return;
          if (seenIds.has(c.id)) return;
          seenIds.add(c.id);
          candidates.push({
            id: `deck:${idx}`,
            label: c.name,
            sublabel: `${c.id} · Cost ${c.cost || '0'} · ${c.atk ?? '—'}/${c.hp ?? '—'}`,
            ref: { kind: 'DECK_INDEX', index: idx },
          });
        });
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          `no "${op.nameSubstring}" cards found in deck.`,
          {
            minTargets: 0,
            maxTargets: 1,
            title: `${context.sourceCard.name} — Search "${op.nameSubstring}"`,
            description: op.playForFree
              ? `Choose a "${op.nameSubstring}" card from your deck to play for free.`
              : `Choose a "${op.nameSubstring}" card from your deck to add to hand.`,
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'MOVE_SELF_TO_BACK': {
        if (!context.sourceInstanceId) break;
        const found = findBoardInstance(next, context.sourceInstanceId);
        if (!found || found.row === 'back') break;
        const actorP = next.players[found.playerId];
        const nextFront = [...actorP.frontSlots];
        nextFront[found.slotIndex] = null;
        const backIsNonSlot = doesInstanceIgnoreSlotLimit(found.instance, 'back');
        const { nextSlots: nextBack, slotIndex: destIdx } = backIsNonSlot
          ? findOrExpandOverflowSlot(next, found.playerId, 'back')
          : findOpenRegularOrOverflowSlot(next, found.playerId, 'back');
        nextBack[destIdx] = {
          ...found.instance,
          row: 'back',
          slotIndex: destIdx,
        };
        next = {
          ...next,
          players: {
            ...next.players,
            [found.playerId]: {
              ...actorP,
              frontSlots: nextFront,
              backSlots: nextBack,
            },
          },
        };
        next = normalizePlayerBoardSlots(next, found.playerId);
        const liveMoved = findBoardInstance(next, found.instance.instanceId)?.instance;
        next = pushEvent(
          next,
          found.playerId,
          'EFFECT',
          `${found.instance.card.name} moved to Back #${(liveMoved?.slotIndex ?? destIdx) + 1}.`
        );
        break;
      }

      case 'MODIFY_SELF_ATK_EOT': {
        if (!context.sourceInstanceId) break;
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          tempAtkDeltaUntilEot: inst.tempAtkDeltaUntilEot + op.delta,
        }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} gained ${op.delta >= 0 ? '+' : ''}${op.delta} ATK until End of Turn.`
        );
        break;
      }

      case 'CONFIDENT_PLAY_CHECK': {
        if (!context.sourceInstanceId) break;
        const actorP = next.players[context.actor];
        if (!actorP.sidelinedOrRemovedThisTurn) {
          next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
            ...inst,
            currentAtk: inst.currentAtk !== null ? Math.max(0, inst.currentAtk - 1) : null,
            currentHp: inst.currentHp !== null ? Math.max(1, inst.currentHp - 1) : null,
            maxHp: inst.maxHp !== null ? Math.max(1, inst.maxHp - 1) : null,
          }));
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name} (Play): no card Sidelined or removed this turn → -1 ATK / -1 HP.`
          );
        }
        break;
      }

      case 'CONFIDENT_OPPONENT_TARGET_ATTACK': {
        if (!context.sourceInstanceId) break;
        const legalTargets = collectLegalAttackTargets(
          next,
          context.actor,
          context.sourceInstanceId
        );
        const opp = otherPlayer(context.actor);
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          legalTargets,
          'no legal attack targets available.',
          {
            player: opp,
            minTargets: 1,
            maxTargets: 1,
            title: `${context.sourceCard.name} — Opponent Chooses Target`,
            description: `Choose a legal target for ${context.sourceCard.name} to attack (+2 ATK if attacking a card).`,
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'OPENING_IMMEDIATE_ATTACK': {
        if (!context.sourceInstanceId) break;
        const selfFound = findBoardInstance(next, context.sourceInstanceId);
        if (!selfFound) break;
        const cardTargets = collectLegalAttackTargets(
          next,
          context.actor,
          context.sourceInstanceId,
          undefined,
          { fromEffect: true }
        ).filter((c) => c.ref.kind === 'BOARD_CARD');
        if (cardTargets.length === 0) {
          const battleView: MatchState = { ...next, inActiveBattle: true };
          const myAtk = getEffectiveBoardAtk(battleView, context.actor, selfFound.instance) ?? 1;
          const dmgRes = applyDamageToPlayer(
            next,
            context.actor,
            myAtk,
            `${context.sourceCard.name} (no legal target card)`,
            context.actor,
            { isBattleDamage: true }
          );
          next = dmgRes.state;
          next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
            ...inst,
            exhausted: true,
          }));
          next = notifyCardExhausted(next, context.sourceInstanceId, api);
          if (dmgRes.dealt > 0 && next.stage !== 'GAME_OVER') {
            const latestSelf = findBoardInstance(next, context.sourceInstanceId)?.instance;
            if (latestSelf) {
              for (const h of getEffectiveHooksForInstance(latestSelf)) {
                if (h.onBattleDamageToPlayer) {
                  next = h.onBattleDamageToPlayer({
                    state: next,
                    self: latestSelf,
                    attackerOwner: context.actor,
                    targetPlayer: context.actor,
                    dealt: dmgRes.dealt,
                    api,
                  });
                }
                if (h.onBattleDamageDealt) {
                  const curSelf =
                    findBoardInstance(next, context.sourceInstanceId)?.instance ?? latestSelf;
                  next = h.onBattleDamageDealt({
                    state: next,
                    self: curSelf,
                    attackerOwner: context.actor,
                    target: curSelf,
                    targetOwner: context.actor,
                    dealt: dmgRes.dealt,
                    api,
                  });
                }
              }
            }
          }
          break;
        }
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          cardTargets,
          'no target card.',
          {
            minTargets: 1,
            maxTargets: 1,
            title: `${context.sourceCard.name} (Play) — Immediate Attack`,
            description: 'Choose a legal opponent card to immediately attack.',
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'SKIP_TO_REGROUP': {
        if (next.phase === 'G' && next.activePlayer === context.actor) {
          next = { ...next, phase: 'R' };
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name} G (Play): skipped directly to Regroup (R) phase!`
          );
        }
        break;
      }

      case 'GRANT_PERMANENT_BUFF': {
        const actorP = next.players[context.actor];
        const oppP = next.players[otherPlayer(context.actor)];
        const killerIds = new Set([
          ...actorP.destroyedInBattleInstanceIdsThisTurn,
          ...oppP.destroyedInBattleInstanceIdsThisTurn,
        ]);
        const allCandidates = collectTargetCandidates(next, op.filter, context, {
          requireHpStat: true,
          bypassProtection: true,
        });
        const filtered = allCandidates.filter(
          (c) => c.ref.kind === 'BOARD_CARD' && killerIds.has(c.ref.instanceId)
        );
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          filtered,
          'no card destroyed another card in battle this turn.',
          {
            minTargets: 1,
            maxTargets: 1,
            title: `${context.sourceCard.name} — Grant Permanent +${op.atk}/+${op.hp}`,
            description: 'Choose a card that destroyed another card in battle this turn.',
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'SUMMON_CLOWNS_FROM_DISCARD': {
        const actorP = next.players[context.actor];
        const candidates: PromptCandidate[] = actorP.discard
          .map((c, idx) => ({ c, idx }))
          .filter(({ c }) => c.faceState !== 'VOID')
          .map(({ c, idx }) => ({
            id: `discard:${context.actor}:${idx}`,
            label: `${c.name}`,
            sublabel: 'Play as 1/1 Clown Minion (exhausted)',
            ref: { kind: 'DISCARD_INDEX', owner: context.actor, index: idx },
          }));
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'discard pile is empty.',
          {
            minTargets: 0,
            maxTargets: Math.min(op.maxCount, candidates.length),
            title: `${context.sourceCard.name} — Summon up to ${op.maxCount} Clowns`,
            description: 'Choose up to 3 cards from your discard to play into Front as 1/1 Clowns.',
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'PLAY_CROWD_MEMBERS_FROM_DISCARD': {
        const actorP = next.players[context.actor];
        const candidates: PromptCandidate[] = actorP.discard
          .map((c, idx) => ({ c, idx }))
          .filter(({ c }) => c.faceState !== 'VOID')
          .map(({ c, idx }) => ({
            id: `discard:${context.actor}:${idx}`,
            label: `${c.name}`,
            sublabel: 'Play from Discard as Crowd Member',
            ref: { kind: 'DISCARD_INDEX', owner: context.actor, index: idx },
          }));
        const maxPick = Math.min(op.count, candidates.length);
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'discard pile is empty.',
          {
            minTargets: maxPick,
            maxTargets: maxPick,
            title: `${context.sourceCard.name} — Play Crowd Members from Discard`,
            description: `Play ${maxPick} Crowd Member(s) from your discard.`,
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'HALFTIME_SHOW_MODAL': {
        const opp = otherPlayer(context.actor);
        const modalEffects: Array<{ label: string; forActor: EffectOp[]; forOpp: EffectOp[] }> = [
          {
            label: 'Gain 2 HP',
            forActor: [{ op: 'GAIN_PLAYER_HP', amount: 2, target: 'actor' }],
            forOpp: [{ op: 'GAIN_PLAYER_HP', amount: 2, target: 'opponent' }],
          },
          {
            label: 'Draw 2 cards',
            forActor: [{ op: 'DRAW_CARDS', count: 2, target: 'actor' }],
            forOpp: [{ op: 'DRAW_CARDS', count: 2, target: 'opponent' }],
          },
          {
            label: 'Heal a card 5 missing HP',
            forActor: [{ op: 'HEAL_TARGET_FULL', filter: 'OWN_BOARD_CARD', amount: 5 }],
            forOpp: [{ op: 'HEAL_TARGET_FULL', filter: 'OPPONENT_BOARD_CARD', amount: 5, chooser: 'opponent' }],
          },
        ];

        if (op.firstChosenIndex === undefined) {
          return {
            ...next,
            pendingPrompt: {
              kind: 'CHOOSE_OPTION',
              player: context.actor,
              title: `${context.sourceCard.name} — Choose First Effect`,
              description: 'Pick one effect (then opponent picks a different effect; you get both!).',
              options: modalEffects.map((m, idx) => ({
                label: m.label,
                ops: [...m.forActor, { op: 'HALFTIME_SHOW_MODAL', firstChosenIndex: idx }],
              })),
              remainingOps,
              context,
            },
          };
        }
        return {
          ...next,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: opp,
            title: `${context.sourceCard.name} — Opponent Chooses Second Effect`,
            description: 'Pick a different effect (both you and the caster receive your choice).',
            options: modalEffects
              .map((m, idx) => ({ m, idx }))
              .filter(({ idx }) => idx !== op.firstChosenIndex)
              .map(({ m }) => ({
                label: m.label,
                ops: [...m.forActor, ...m.forOpp],
              })),
            remainingOps,
            context,
          },
        };
      }

      case 'EXHAUST_SELF_AND_LOCK_ATTACK_THIS_TURN': {
        if (!context.sourceInstanceId) break;
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          exhausted: true,
          customFlags: { ...inst.customFlags, lockedAttackThisTurn: true },
        }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} (Play): exhausted itself and cannot attack this turn.`
        );
        next = notifyCardExhausted(next, context.sourceInstanceId, api);
        break;
      }

      case 'GRANT_COMBAT_ATK_BUFF': {
        const candidates = collectTargetCandidates(next, op.filter, context, {
          requireAtkStat: true,
          bypassProtection: true,
        });
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'no unexhausted minion available.',
          {
            minTargets: 1,
            maxTargets: 1,
            title: `${context.sourceCard.name} — +${op.amount} ATK This Combat`,
            description: `Choose an unexhausted minion to gain +${op.amount} ATK for this Combat phase.`,
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'DESTROY_UNPLACED_CANDIDATE': {
        next = destroyUnplacedBoardCandidate(
          next,
          op.owner,
          op.controller,
          op.card,
          op.row,
          op.reason,
          {
            flippedFromId: op.flippedFromId,
            flippedFromStats: op.flippedFromStats,
          }
        );
        break;
      }

      case 'GS_REANIMATORS_DISCARD_HAND': {
        const actorP = next.players[context.actor];
        const allHandIndices = actorP.hand.map((_, idx) => idx);
        const candidates = buildHandCostCandidates(actorP, allHandIndices, 'ra-l2-gs-disc');
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'hand is empty.',
          {
            minTargets: 1,
            maxTargets: 1,
            title: `${actorP.name} — Reanimators [L2] GS (Auto): Discard 1 Card`,
            description: 'Choose 1 card from your post-mulligan hand to discard to your Discard pile.',
          }
        );
        if (res.paused) return res.state;
        next = res.state;
        break;
      }

      case 'FACTION_CUSTOM': {
        const handler = getCustomOpHandler(op.handlerId);
        if (!handler) {
          next = pushEvent(
            next,
            context.actor,
            'ERROR',
            `Missing custom effect handler "${op.handlerId}" for ${context.sourceCard.name}.`
          );
          break;
        }
        next = handler.run({
          state: next,
          op,
          remainingOps,
          context,
          cardCatalog,
          api,
        });
        if (next.pendingPrompt || next.stage === 'GAME_OVER') {
          return next;
        }
        break;
      }

      case 'RESOLVE_ZERO_DUR_ENTRY': {
        let stripped = false;
        const nextQueue = next.resolutionQueue.map((item) => {
          if (
            !stripped &&
            item.kind === 'CONTINUE_ZERO_DUR' &&
            item.targetPlayerId === op.targetPlayerId &&
            item.remainingCandidateIds
          ) {
            stripped = true;
            return {
              ...item,
              remainingCandidateIds: item.remainingCandidateIds.filter(
                (id) => id !== op.instanceId
              ),
            };
          }
          return item;
        });
        if (stripped) {
          next = { ...next, resolutionQueue: nextQueue };
        }
        if (registeredZeroDurEntryRunner) {
          next = registeredZeroDurEntryRunner(next, op.instanceId, op.targetPlayerId, cardCatalog);
          if (next.pendingPrompt) return next;
        }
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
                ? hasFactionAccess(next.players[context.actor], 'Arena', 4, undefined, next)
                  ? 'ANY_FRONT_WITH_HP'
                  : 'ENEMY_FRONT_CARD'
                : op.op === 'REPLAY_OWN_BOARD_CARD'
                  ? 'OWN_BOARD_CARD'
                  : op.filter;

        if (op.op === 'CHARGER_PLAY_ATTACK') {
          if (!context.sourceInstanceId || !findBoardInstance(next, context.sourceInstanceId)) {
            break;
          }
          const battlesBlocked =
            next.players[context.actor].kingdomSkippedBattleAndDraw ||
            next.players[context.actor].cannotAttackUntilStartOf !== null ||
            (['P1', 'P2'] as PlayerId[]).some((pid) =>
              [...next.players[pid].frontSlots, ...next.players[pid].backSlots].some(
                (b) =>
                  b !== null &&
                  !isBoardCardInactive(b) &&
                  getEffectiveHooksForInstance(b).some((h) => Boolean(h.blocksAllBattles))
              )
            );
          if (battlesBlocked) {
            next = pushEvent(
              next,
              context.actor,
              'EFFECT',
              `${context.sourceCard.name}: battles are currently blocked — charge attack skipped.`
            );
            break;
          }
        }

        let candidates = collectTargetCandidates(next, filter, context, {
          maxHp:
            op.op === 'DESTROY_TARGET' || op.op === 'EXHAUST_TARGET'
              ? op.maxHp
              : undefined,
          requireDurStat: op.op === 'MODIFY_DUR',
          requireHpStat:
            op.op === 'DEAL_DAMAGE' ||
            op.op === 'HEAL_TARGET_FULL' ||
            op.op === 'GAIN_TARGET_HP' ||
            op.op === 'CHARGER_PLAY_ATTACK',
          requireAtkStat: op.op === 'MODIFY_TARGET_ATK',
          isDamageEffect: op.op === 'DEAL_DAMAGE' || op.op === 'CHARGER_PLAY_ATTACK',
          bypassProtection:
            op.op === 'SHELTER_TARGETS' ||
            op.op === 'LINK_PROTECT_TARGET' ||
            op.op === 'CHARGER_PLAY_ATTACK',
        });

        if (
          'excludePreviouslyTargeted' in op &&
          op.excludePreviouslyTargeted &&
          context.excludedTargetInstanceIds &&
          context.excludedTargetInstanceIds.length > 0
        ) {
          const excl = new Set(context.excludedTargetInstanceIds);
          candidates = candidates.filter(
            (c) => !(c.ref.kind === 'BOARD_CARD' && excl.has(c.ref.instanceId))
          );
        }

        if (op.op === 'CHARGER_PLAY_ATTACK') {
          candidates = candidates.filter((c) => {
            if (c.ref.kind !== 'BOARD_CARD' || !context.sourceInstanceId) return false;
            if (c.ref.instanceId === context.sourceInstanceId) return false;
            const tf = findBoardInstance(next, c.ref.instanceId);
            if (!tf || tf.row !== 'front' || getEffectiveBoardHp(tf.instance) === null) {
              return false;
            }
            return getAttackLegality(
              next,
              context.actor,
              context.sourceInstanceId,
              tf.playerId,
              tf.instance.instanceId,
              { fromEffect: true }
            ).legal;
          });
        }

        if (op.op === 'UNEXHAUST_TARGET') {
          candidates = candidates.filter((c) => {
            if (c.ref.kind !== 'BOARD_CARD') return false;
            const tf = findBoardInstance(next, c.ref.instanceId);
            return Boolean(tf && tf.instance.exhausted);
          });
        }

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
        const promptPlayer =
          op.op === 'HEAL_TARGET_FULL' && op.chooser === 'opponent'
            ? otherPlayer(context.actor)
            : context.actor;
        const res = promptZoneSelection(
          next,
          op,
          remainingOps,
          context,
          candidates,
          'no legal targets available — effect skipped.',
          {
            player: promptPlayer,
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
      for (const h of getEffectiveHooksForInstance(srcFound.instance)) {
        if (h.onEffectPipelineComplete) {
          const latestSelf = findBoardInstance(next, context.sourceInstanceId)?.instance;
          if (!latestSelf) break;
          next = h.onEffectPipelineComplete({
            state: next,
            self: latestSelf,
            context,
            api,
          });
        }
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


