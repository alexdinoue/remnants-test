import {
  drawCardsForPlayer,
  findBoardInstance,
  isBoardCardInactive,
  makeBoardInstance,
  otherPlayer,
  pushEvent,
  sendCardToDiscard,
} from './board';
import { getCardHooks, getCardScript } from './cards';
import { resolveAttackStackItem, resolveFinalizeBattleItem } from './combat';
import { checkAttachedMpEmptyHook, getEngineOpsApi } from './damage';
import { runEffectOps } from './effectRunner';
import { hasFactionAccess } from './factionAccess';
import { parseKingdomLevelCost } from './factions';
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
    const next = pushEvent(
      state,
      item.actor,
      'RESOLVE',
      `Resolving ${item.sourceCard.name} — ${item.label}.`
    );
    return runEffectOps(
      next,
      item.ops,
      {
        actor: item.actor,
        sourceCard: item.sourceCard,
        sourceInstanceId: item.sourceInstanceId,
      },
      cardCatalog
    );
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
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [item.actor]: {
              ...actor,
              resources: {
                ...actor.resources,
                machineMaterial: actor.resources.machineMaterial + 1,
                machinePower: actor.resources.machinePower + 4,
              },
            },
          },
        };
        return pushEvent(
          next,
          item.actor,
          'RESOLVE',
          `Resolved Machines S (Use): +1 Material (${actor.resources.machineMaterial + 1}M) & +4 Power (${actor.resources.machinePower + 4}P).`
        );
      }
      case 'ARENA_GR_BOOS_TO_CHEER': {
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [item.actor]: {
              ...actor,
              resources: {
                ...actor.resources,
                arenaCheers: actor.resources.arenaCheers + 1,
              },
            },
          },
        };
        return pushEvent(
          next,
          item.actor,
          'RESOLVE',
          `Resolved Arena G/R (Use): +1 Cheer (${actor.resources.arenaCheers + 1}C).`
        );
      }
      case 'ARENA_GR_CHEERS_TO_BOO': {
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [item.actor]: {
              ...actor,
              resources: {
                ...actor.resources,
                arenaBoos: actor.resources.arenaBoos + 1,
              },
            },
          },
        };
        return pushEvent(
          next,
          item.actor,
          'RESOLVE',
          `Resolved Arena G/R (Use): +1 Boo (${actor.resources.arenaBoos + 1}B).`
        );
      }
    }
  }

  if (item.kind === 'PLAY_CARD') {
    const actorState = state.players[item.actor];

    // Keyword #66 (Unique): only one card with the exact same Unique name per player on field
    if (item.card.type.toLowerCase().includes('unique')) {
      const existingUnique = [...actorState.frontSlots, ...actorState.backSlots].find(
        (b) => b !== null && b.card.name === item.card.name
      );
      if (existingUnique) {
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: item.actor,
            title: `Unique Card Conflict — ${item.card.name}`,
            description: `You already control a Unique "${item.card.name}" on the field. Destroy the existing one to play the new copy, or destroy the newly played copy before its (Play) effects trigger.`,
            options: [
              {
                label: `Destroy existing ${item.card.name} (${existingUnique.row} #${existingUnique.slotIndex + 1}) & play new copy`,
                ops: [
                  {
                    op: 'UNIQUE_DESTROY_EXISTING',
                    existingInstanceId: existingUnique.instanceId,
                    stackItem: item,
                  },
                ],
              },
              {
                label: `Destroy newly played ${item.card.name} (keep existing)`,
                ops: [{ op: 'UNIQUE_DESTROY_NEW', stackItem: item }],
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

    const targetSlots =
      item.targetRow === 'front' ? [...actorState.frontSlots] : [...actorState.backSlots];

    if (targetSlots[item.targetSlotIndex] !== null) {
      let fizzled = state;
      if (item.fromHand) {
        fizzled = sendCardToDiscard(fizzled, item.actor, item.card);
      }
      for (const mp of item.attachedMpOnPlay ?? []) {
        fizzled = sendCardToDiscard(fizzled, item.actor, mp, { forceMp: true });
      }
      return pushEvent(
        fizzled,
        item.actor,
        'ERROR',
        `${item.card.name} fizzled on resolution: ${item.targetRow} slot ${item.targetSlotIndex + 1} is no longer open${item.fromHand ? ' → sent to Discard' : ''}.`
      );
    }

    const arenaL2Unexhausted =
      item.card.faction === 'Arena' && hasFactionAccess(actorState, 'Arena', 2);

    const instance = makeBoardInstance(
      `inst-${state.nextInstanceSeq}`,
      item.card,
      item.actor,
      item.targetRow,
      item.targetSlotIndex,
      item.card.type.toLowerCase().includes('minion') ? !arenaL2Unexhausted : false,
      {
        attachedMp: item.attachedMpOnPlay ? [...item.attachedMpOnPlay] : [],
        firestormSelfFinalHit: Boolean(item.firestormSelfFinalHit),
      }
    );

    targetSlots[item.targetSlotIndex] = instance;

    // Kingdom: Pay temporarily reduces LV when playing, then LV reverts to printed cost after play
    const kingdomLv =
      item.card.faction === 'Kingdom' ? parseKingdomLevelCost(item.card.cost) ?? 0 : 0;

    let next: MatchState = {
      ...state,
      nextInstanceSeq: state.nextInstanceSeq + 1,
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

    const rowLabel = item.targetRow === 'front' ? 'Front' : 'Back';
    next = pushEvent(
      next,
      item.actor,
      'RESOLVE',
      `Resolved ${item.card.name} (SPD ${item.spd}) into ${actorState.name} ${rowLabel} Slot ${item.targetSlotIndex + 1}${
        instance.attachedMp.length > 0 ? ` with ${instance.attachedMp.length} attached MP` : ''
      }.`
    );

    // Invoke active board hooks for onOwnerPlayedCard (e.g. Keep draws 1 when playing a textless card)
    const api = getEngineOpsApi();
    const playWatchers = [
      ...next.players[item.actor].frontSlots,
      ...next.players[item.actor].backSlots,
    ].filter(
      (b) =>
        b !== null &&
        b.instanceId !== instance.instanceId &&
        !isBoardCardInactive(b) &&
        Boolean(getCardHooks(b.card)?.onOwnerPlayedCard)
    );
    for (const watcher of playWatchers) {
      const latestWatcher = findBoardInstance(next, watcher!.instanceId);
      if (!latestWatcher) continue;
      const hook = getCardHooks(latestWatcher.instance.card)?.onOwnerPlayedCard;
      if (hook) {
        next = hook({
          state: next,
          self: latestWatcher.instance,
          owner: item.actor,
          playedInst: instance,
          api,
        });
      }
    }

    // Trigger onAttachedMpEmpty if newly played card starts with 0 attached MP (e.g. Starved Wraith)
    next = checkAttachedMpEmptyHook(next, instance.instanceId);

    // Fire declarative (Play) EffectOps if registered for this card
    const script = getCardScript(item.card);
    if (script?.onPlay && script.onPlay.length > 0 && !next.pendingPrompt) {
      next = runEffectOps(
        next,
        script.onPlay,
        {
          actor: item.actor,
          sourceCard: item.card,
          sourceInstanceId: instance.instanceId,
        },
        cardCatalog
      );
    }

    return next;
  }

  if (item.kind === 'FINALIZE_BATTLE') {
    return resolveFinalizeBattleItem(state, item);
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
