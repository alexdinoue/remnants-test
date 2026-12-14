import { gainArenaResource } from './arena';
import {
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
  sendCardToDiscard,
} from './board';
import { getCardHooks, getCardScript, getEffectiveHooksForInstance } from './cards';
import { resolveChronitesFactionRule } from './chronites';
import { resolveAttackStackItem, resolveFinalizeBattleItem } from './combat';
import { checkAttachedMpEmptyHook, getEngineOpsApi } from './damage';
import { runEffectOps } from './effectRunner';
import { hasFactionAccess } from './factionAccess';
import {
  cardHasFaction,
  doesCardIgnoreSlotLimit,
  doesInstanceIgnoreSlotLimit,
  getRowSlotCapacity,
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
import { getDeclaredFactionCount } from './zal';
import type {
  CardDefinition,
  MatchState,
  PlayerId,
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

  return {
    ...state,
    lastError: null,
    priorityPlayer: nextPriority,
    replyChain: {
      active: true,
      speedFloor: newSpeedFloor,
      items: [...state.replyChain.items, item],
      passedBy: [],
    },
  };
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
      `Resolving ${item.sourceCard.name} — ${item.label}.`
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
    if (!next.pendingPrompt && next.stage !== 'GAME_OVER') {
      const api = getEngineOpsApi();
      const watchers = collectSortedActiveBoardInstances(next);
      for (const w of watchers) {
        const fresh = findBoardInstance(next, w.instanceId);
        if (!fresh) continue;
        for (const h of getEffectiveHooksForInstance(fresh.instance)) {
          if (h.onCardActivatedEffect) {
            next = h.onCardActivatedEffect({
              state: next,
              self: fresh.instance,
              owner: fresh.instance.controller,
              sourceInstanceId: item.sourceInstanceId,
              actor: item.actor,
              api,
            });
          }
        }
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
    const actorState = state.players[item.actor];
    const asPurity = Boolean(item.playModeFlags?.asPurityToken);
    const rowCap = getRowSlotCapacity(state, actorState, item.targetRow);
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
        !isSlotLocked(state, item.actor, item.targetRow, resolvedSlotIndex) &&
        (targetSlots[resolvedSlotIndex] ?? null) === null
      ) {
        while (targetSlots.length <= resolvedSlotIndex) {
          targetSlots.push(null);
        }
      } else {
        const overflow = findOrExpandOverflowSlot(state, item.actor, item.targetRow);
        targetSlots = overflow.nextSlots;
        resolvedSlotIndex = overflow.slotIndex;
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
      } else if (isSlotLocked(state, item.actor, item.targetRow, resolvedSlotIndex)) {
        slotFizzleReason = `${item.targetRow} slot ${resolvedSlotIndex + 1} is locked`;
      } else if (targetSlots[resolvedSlotIndex] !== null) {
        slotFizzleReason = `${item.targetRow} slot ${resolvedSlotIndex + 1} is no longer open`;
      } else if (nonIgnoredOccupied >= rowCap) {
        slotFizzleReason = `${item.targetRow} row slot cap (${rowCap}) reached`;
      }
    }

    if (slotFizzleReason) {
      let fizzled = state;
      if (item.fromHand) {
        fizzled = sendCardToDiscard(fizzled, item.actor, item.card);
      }
      for (const mp of item.attachedMpOnPlay ?? []) {
        fizzled = sendCardToDiscard(fizzled, item.actor, mp, { forceMp: true });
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
        fizzled = rescueOrphanedHusksL3(fizzled, item.actor, [orphanCard], {
          reason: `${item.card.name} fizzled`,
          api: getEngineOpsApi(),
        });
      }
      return pushEvent(
        fizzled,
        item.actor,
        'ERROR',
        `${item.card.name} fizzled on resolution: ${slotFizzleReason}${item.fromHand ? ' → sent to Discard' : ''}.`
      );
    }

    // Keyword #66 (Unique): only check after confirming a legal open/unlocked target slot
    if (isCardUnique(item.card) && !asPurity) {
      const uniqueConflicts = findAllControlledUniqueConflicts(state, item.actor, item.card);
      if (uniqueConflicts.length > 0) {
        const resolvedItem =
          resolvedSlotIndex === item.targetSlotIndex
            ? item
            : { ...item, targetSlotIndex: resolvedSlotIndex };
        const lockedConflict = uniqueConflicts.find((c) =>
          isSlotLocked(state, c.playerId, c.row, c.slotIndex)
        );
        if (lockedConflict) {
          const destroyedNew = runEffectOps(
            state,
            [{ op: 'UNIQUE_DESTROY_NEW', stackItem: resolvedItem }],
            { actor: item.actor, sourceCard: item.card, sourceInstanceId: null },
            cardCatalog
          );
          return pushEvent(
            destroyedNew,
            item.actor,
            'RESOLVE',
            `Unique rule: existing ${lockedConflict.instance.card.name} is in a locked slot — incoming ${item.card.name} destroyed automatically.`
          );
        }
        const copy = describeUniqueConflict(item.card, uniqueConflicts, 'play');
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: item.actor,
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
              actor: item.actor,
              sourceCard: item.card,
              sourceInstanceId: null,
            },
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

    const instance = makeBoardInstance(
      `inst-${state.nextInstanceSeq}`,
      resolvedCard,
      item.actor,
      item.targetRow,
      resolvedSlotIndex,
      isMinionCard(resolvedCard) ? !(arenaL2Unexhausted || droneL3Unexhausted) : false,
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

    targetSlots[resolvedSlotIndex] = instance;

    // Kingdom: Pay temporarily reduces LV when playing, then LV reverts to printed cost after play
    const kingdomLv =
      resolvedCard.faction === 'Kingdom' && !asPurity
        ? parseKingdomLevelCost(resolvedCard.cost) ?? 0
        : 0;

    let next: MatchState = {
      ...state,
      nextInstanceSeq: state.nextInstanceSeq + 1,
      cardsPlayedThisTurn: (state.cardsPlayedThisTurn ?? 0) + 1,
      players: {
        ...state.players,
        [item.actor]: {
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
    next = normalizePlayerBoardSlots(next, item.actor);
    const livePlaced = findBoardInstance(next, instance.instanceId)?.instance ?? instance;

    const rowLabel = item.targetRow === 'front' ? 'Front' : 'Back';
    next = pushEvent(
      next,
      item.actor,
      'RESOLVE',
      `Resolved ${resolvedCard.name} (SPD ${item.spd}) into ${actorState.name} ${rowLabel} Slot ${livePlaced.slotIndex + 1}${
        livePlaced.attachedMp.length > 0 ? ` with ${livePlaced.attachedMp.length} attached MP` : ''
      }${livePlaced.absorbedCards.length > 0 ? ` with ${livePlaced.absorbedCards.length} absorbed` : ''}.`
    );

    if (getStoreCapacityForInstance(instance) > 0) {
      next = openMachineStoreWindow(next, instance.controller);
    }

    // Invoke active board hooks for onOwnerPlayedCard and onOpponentPlayedCard
    const api = getEngineOpsApi();
    const oppId = otherPlayer(item.actor);
    const allWatchers = collectSortedActiveBoardInstances(next).filter(
      (b) => b.instanceId !== instance.instanceId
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
            playedInst: instance,
            api,
          });
        }
        if (latestWatcher.instance.controller === oppId && h.onOpponentPlayedCard) {
          next = h.onOpponentPlayedCard({
            state: next,
            self: latestWatcher.instance,
            owner: oppId,
            playedInst: instance,
            api,
          });
        }
      }
    }

    if (instance.absorbedCards && instance.absorbedCards.length > 0) {
      for (const absEntry of instance.absorbedCards) {
        const freshAll = [
          ...next.players.P1.frontSlots,
          ...next.players.P1.backSlots,
          ...next.players.P2.frontSlots,
          ...next.players.P2.backSlots,
        ].filter((b) => b !== null && !isBoardCardInactive(b));
        for (const w of freshAll) {
          const latestW = findBoardInstance(next, w!.instanceId);
          if (!latestW) continue;
          const latestSelf = findBoardInstance(next, instance.instanceId)?.instance ?? instance;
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
        const absOwnHook = getCardHooks(absEntry.card)?.onCardAbsorbed;
        if (absOwnHook) {
          const latestSelf = findBoardInstance(next, instance.instanceId)?.instance ?? instance;
          next = absOwnHook({
            state: next,
            self: latestSelf,
            owner: latestSelf.controller,
            absorberInst: latestSelf,
            absorbedCard: absEntry.card,
            api,
          });
        }
      }
    }

    // Trigger onAttachedMpEmpty if newly played card starts with 0 attached MP (e.g. Starved Wraith)
    next = checkAttachedMpEmptyHook(next, instance.instanceId);

    // Fire declarative (Play) EffectOps if registered for this card (only if still active & not sidelined to Crowd Member)
    const livePlayed = findBoardInstance(next, instance.instanceId);
    const stillPlayFace =
      livePlayed !== null && livePlayed.instance.card.faceState !== 'CROWD_MEMBER';
    const script = getCardScript(resolvedCard);
    if (
      stillPlayFace &&
      !item.playModeFlags?.skipPlayEffects &&
      !asPurity &&
      !instance.effectsDisabled &&
      script?.onPlay &&
      script.onPlay.length > 0
    ) {
      if (next.pendingPrompt) {
        const queuedPlay: StackItem = {
          kind: 'ACTIVATE_CARD_EFFECT',
          id: `play-q-${next.nextEventSeq}`,
          actor: item.actor,
          sourceCard: resolvedCard,
          sourceInstanceId: instance.instanceId,
          abilityId: `onPlay-${resolvedCard.id}`,
          label: `${resolvedCard.name} (Play)`,
          spd: 0,
          ops: script.onPlay,
        };
        next = {
          ...next,
          nextEventSeq: next.nextEventSeq + 1,
          resolutionQueue: [queuedPlay, ...next.resolutionQueue],
        };
      } else {
        next = runEffectOps(
          next,
          script.onPlay,
          {
            actor: item.actor,
            sourceCard: resolvedCard,
            sourceInstanceId: instance.instanceId,
          },
          cardCatalog
        );
      }
    }

    return next;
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
        if (next.pendingPrompt) {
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
  let next = state;
  while (
    next.resolutionQueue.length > 0 &&
    !next.pendingPrompt &&
    next.stage !== 'GAME_OVER'
  ) {
    const [head, ...rest] = next.resolutionQueue;
    next = { ...next, resolutionQueue: rest };
    next = resolveSingleStackItem(next, head, cardCatalog);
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
    resolutionQueue: stackTopDown,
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
