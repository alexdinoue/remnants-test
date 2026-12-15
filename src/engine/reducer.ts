import {
  exhaustCrowdMember,
  notifyCardExhausted,
  returnSidelinedOpponentCard,
} from './arena';
import {
  OPENING_HAND_SIZE,
  STARTING_PLAYER_LIFE,
  applyLivingOnNonDrawHandEntry,
  captureCancelSnapshot,
  checkDeckEmptiedHooks,
  createPlayerState,
  drawCardsForPlayer,
  findBoardInstance,
  findOrExpandOverflowSlot,
  isBoardCardInactive,
  isSlotLocked,
  markPlayerDefeated,
  normalizePlayerBoardSlots,
  otherPlayer,
  pushEvent,
  sendCardToDiscard,
  snapshotHistory,
  updateBoardInstance,
} from './board';
import {
  getCardHooks,
  getCustomOpHandler,
  getDiscardAbilitiesForCard,
  getEffectiveAbilitiesForInstance,
  getEffectiveHooksForInstance,
  getHandAbilitiesForCard,
  getOblivionAbilitiesForCard,
} from './cards';
import { hasPendingChronitesGsUse, validateChronitesFactionRule } from './chronites';
import { getAttackLegality } from './combat';
import {
  applyNonHandMpSpend,
  buildHandCostCandidates,
  collectCnCostCandidates,
  collectMpCostCandidates,
  collectStorePowerCostCandidates,
  formatMpSpendNote,
  getReserveMpForPlayer,
  parseCnCostSourceIds,
  parseMpCostSourceIds,
  parseStorePowerSourceIds,
  shouldPromptCnPayment,
  shouldPromptMpPayment,
  shouldPromptStorePowerPayment,
} from './costs';
import {
  applyDamageToBoardCard,
  convertBoardCardToMp,
  destroyBoardCard,
  getEngineOpsApi,
} from './damage';
import { shuffleCards } from './decks';
import {
  applyTargetedEffectOp,
  checkTargetInterceptHooks,
  collectLegalAttackTargets,
  completeDrainSourcesContinuation,
  completeMimicTransform,
  completePuppetedGolemDiscard,
  completeRecklessCasterObliterate,
  runEffectOps,
} from './effectRunner';
import { hasFactionAccess } from './factionAccess';
import {
  canCardConsumeLockedPay,
  canPayHeadlineCrowdMemberCost,
  cardHasFaction,
  computePayDiscountForCard,
  createEmptyLoyalty,
  doesCardIgnoreSlotLimit,
  doesCardMatchPayFilter,
  getEffectiveLoyalty,
  getEffectivePlayCost,
  getEffectiveSpdInState,
  getHandMpCardsCount,
  getReanimatorHandPlayLimit,
  getRowSlotCapacity,
  isCardCombatPlayable,
  isCardRepliable,
  normalizeLeadingOrder,
  parseKingdomLevelCost,
  validateCardPlay,
  validateLoyalty,
} from './factions';
import {
  getAbsorbableUnitCountForInstance,
  validateGeneHuntersFactionRule,
} from './geneHunters';
import {
  allocatePowerToStores,
  closeMachineStoreWindows,
  resolveTransferMachinePower,
  validateMachinesFactionRule,
} from './machines';
import { buryCard } from './reanimators';
import {
  advanceGsOpeningSetup,
  advancePhase,
  advancePostMulliganGs,
  enqueueOrRunReanimatorsGsDiscard,
  enterStartPhase,
  finalizeEndPhaseAndStartNextTurn,
  registerForcedRuleRunner,
  tickDurationForPlayer,
} from './phases';
import {
  canReplyWithSpeed,
  continueStackPlayCostResolution,
  drainResolutionQueue,
  pushStackItem,
  resolveReplyChain,
  resolveSingleStackItem,
} from './stack';
import { drainTriggeredEffectQueue, withEffectScope } from './triggerQueue';
import type {
  AbsorbedCardEntry,
  BoardRow,
  CardDefinition,
  DeckList,
  LoyaltyAllocation,
  MatchAction,
  MatchMode,
  MatchState,
  PayDiscount,
  PlayCardOrigin,
  PlayCardStackItem,
  PlayerId,
  PlayerResources,
  PlayerState,
  PreselectedPlayCosts,
  PromptCandidate,
  StackItem,
  TargetRef,
} from './types';

// Re-export public engine API so UI components and tests keep stable imports
export {
  OPENING_HAND_SIZE,
  PHASE_LABELS,
  PHASE_SEQUENCE,
  STARTING_PLAYER_LIFE,
  drawCardsForPlayer,
  findBoardInstance,
  getCardAverageCost,
  getCardOwner,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  getShelterProvider,
  isBoardCardInactive,
  isSlotLocked,
  makeBoardInstance,
  otherPlayer,
  stealCardToHand,
  transferBoardCardControl,
} from './board';
export { getOblivionAbilitiesForCard } from './cards';
export { getAttackLegality } from './combat';
export { checkBeforeBecomeInactive, convertBoardCardToMp } from './damage';
export {
  advancePostMulliganGs,
  decrementDurForPlayer,
  enqueueOrRunReanimatorsGsDiscard,
  resolveZeroDurForPlayer,
  tickDurationForPlayer,
} from './phases';
export {
  adjustLoyaltyModifier,
  compareRulePriority,
  getActiveFactionsForPlayer,
  getEffectiveFactionTier,
  getEffectiveLoyalty,
  getEffectiveLoyaltyAllocation,
  grantTemporaryFactionRule,
  hasFactionAccess,
  hasFactionComponent,
} from './factionAccess';
export { canReplyWithSpeed, resolveReplyChain } from './stack';

function buildDeckCards(
  deckList: DeckList,
  owner: PlayerId,
  cardCatalog?: Map<string, CardDefinition>
): CardDefinition[] {
  if (!cardCatalog) return [];
  const cards: CardDefinition[] = [];
  for (const id of deckList.cardIds) {
    const def = cardCatalog.get(id);
    if (def) cards.push({ ...def, originalOwner: owner });
  }
  return cards;
}

function failAction(state: MatchState, actor: PlayerId | 'SYSTEM', msg: string): MatchState {
  return pushEvent({ ...state, lastError: msg }, actor, 'ERROR', msg);
}

/**
 * Shared helper for both Sandbox PLAY_CARD and Match PLAY_FROM_HAND stack enqueueing.
 */
function enqueueCardPlay(args: {
  state: MatchState;
  player: PlayerId;
  card: CardDefinition;
  row: BoardRow;
  slotIndex: number;
  spd: number;
  isReply: boolean;
  fromHand: boolean;
  origin?: PlayCardOrigin;
  committedPay?: PayDiscount | null;
  costsAlreadyPaid?: boolean;
  costOptions?: PlayCardStackItem['costOptions'];
  attachedMpOnPlay?: CardDefinition[];
  absorbedOnPlay?: AbsorbedCardEntry[];
  firestormSelfFinalHit?: boolean;
  playModeFlags?: {
    free?: boolean;
    skipPlayEffects?: boolean;
    asPurityToken?: boolean;
    asAlternateBury?: boolean;
  };
  costNote?: string;
  cardCatalog?: Map<string, CardDefinition>;
}): MatchState {
  const {
    state,
    player,
    card,
    row,
    slotIndex,
    spd,
    isReply,
    fromHand,
    origin,
    committedPay,
    costsAlreadyPaid,
    costOptions,
    attachedMpOnPlay,
    absorbedOnPlay,
    firestormSelfFinalHit,
    playModeFlags,
    costNote,
  } = args;
  const actorName = state.players[player].name;
  const newSpeedFloor = isReply ? Math.max(state.replyChain.speedFloor, spd) : spd;
  const stackItem: StackItem = {
    kind: 'PLAY_CARD',
    id: `stack-${state.nextEventSeq}`,
    actor: player,
    card,
    targetRow: row,
    targetSlotIndex: slotIndex,
    spd,
    isReply,
    fromHand,
    origin,
    committedPay,
    costsAlreadyPaid,
    costOptions,
    firestormSelfFinalHit,
    attachedMpOnPlay: attachedMpOnPlay && attachedMpOnPlay.length > 0 ? attachedMpOnPlay : undefined,
    absorbedOnPlay: absorbedOnPlay && absorbedOnPlay.length > 0 ? absorbedOnPlay : undefined,
    playModeFlags,
  };
  const handTag = fromHand ? ' from hand' : '';
  const suffix = costNote ?? '';

  const next = pushStackItem(state, player, stackItem, newSpeedFloor);
  return pushEvent(
    next,
    player,
    isReply ? 'REPLY' : 'PLAY',
    isReply
      ? `${actorName} Replied${handTag} with ${card.name}${suffix} (SPD ${spd} → Speed Floor ${newSpeedFloor}). Priority passed to ${next.players[next.priorityPlayer].name}.`
      : `${actorName} played ${card.name}${handTag}${suffix} (SPD ${spd}) targeting ${row === 'front' ? 'Front' : 'Back'} Slot ${slotIndex + 1}. Speed Floor ${newSpeedFloor} (${actorName} may Reply first or Pass).`
  );
}

export function createInitialMatchState(
  p1Loyalty?: LoyaltyAllocation,
  p2Loyalty?: LoyaltyAllocation,
  mode: MatchMode = 'SANDBOX'
): MatchState {
  const l1: LoyaltyAllocation = p1Loyalty
    ? { ...p1Loyalty }
    : { ...createEmptyLoyalty(), Kingdom: 4 };
  const l2: LoyaltyAllocation = p2Loyalty
    ? { ...p2Loyalty }
    : { ...createEmptyLoyalty(), Chronites: 4 };

  const base: MatchState = {
    mode,
    stage: mode === 'MATCH' ? 'PRE_GAME' : 'ACTIVE',
    firstPlayer: 'P1',
    winner: null,
    winReason: null,
    rngSeed: 20261204,
    turnNumber: 1,
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: mode === 'MATCH' ? 'S' : 'G',
    players: {
      P1: createPlayerState('P1', 'Player 1', l1),
      P2: createPlayerState('P2', 'Player 2', l2),
    },
    replyChain: {
      active: false,
      speedFloor: 0,
      items: [],
      passedBy: [],
    },
    resolutionQueue: [],
    pendingPrompt: null,
    lockedSlots: [],
    lastTurnLockedSlots: [],
    discardToOblivionAuras: [],
    actionLog: [],
    lastError: null,
    nextInstanceSeq: 1,
    nextEventSeq: 1,
    cardsPlayedThisTurn: 0,
    zoneTransitionCountThisTurn: 0,
    revealedTopDeck: { P1: false, P2: false },
    removedSlotCount: { P1: { front: 0, back: 0 }, P2: { front: 0, back: 0 } },
    history: [],
  };

  return pushEvent(
    base,
    'SYSTEM',
    'INFO',
    mode === 'MATCH'
      ? 'Match workbench ready (Pre-Game). Select two validated decks and start the match.'
      : 'Sandbox initialized (Turn 1 · Group · 10 HP). P1: Kingdom L4 (LV 1); P2: Chronites L4.'
  );
}

export function dispatchMatchAction(
  state: MatchState,
  action: MatchAction,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  const result = dispatchMatchActionCore(state, action, cardCatalog);
  if (
    result.lastError === null &&
    (result.stage === 'ACTIVE' || result.stage === 'GS_USE') &&
    !result.pendingPrompt &&
    !result.replyChain.active &&
    (result.triggeredEffectQueue?.length ?? 0) > 0
  ) {
    return drainTriggeredEffectQueue(result, cardCatalog);
  }
  return result;
}

const PAY_LOCKED_BLOCKED_ACTIONS = new Set<MatchAction['type']>([
  'CONVERT_HAND_CARD_TO_MP',
  'CONVERT_BOARD_CARD_TO_MP',
  'ATTACH_MP_TO_BOARD_CARD',
  'OPEN_ATTACH_MP_PROMPT',
  'ATTACH_MP_BATCH',
  'ACTIVATE_BOARD_ABILITY',
  'ACTIVATE_OBLIVION_ABILITY',
  'ACTIVATE_DISCARD_ABILITY',
  'TRANSFER_MACHINE_POWER',
  'DECLARE_ATTACK',
  'ACTIVATE_FACTION_RULE',
  'EXHAUST_CROWD_MEMBER',
  'RETURN_SIDELINED_TO_FRONT',
]);

function dispatchMatchActionCore(
  state: MatchState,
  action: MatchAction,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  if (
    'player' in action &&
    action.player &&
    state.players[action.player]?.activePayDiscount?.lockedIn &&
    PAY_LOCKED_BLOCKED_ACTIONS.has(action.type)
  ) {
    const paySource = state.players[action.player].activePayDiscount!.sourceName;
    return failAction(
      state,
      action.player,
      `Active Pay (${paySource}) locks you into playing a matching card — play a matching card or Cancel Pay first.`
    );
  }
  if (
    action.type === 'ADVANCE_PHASE' ||
    action.type === 'PLAY_CARD' ||
    action.type === 'PLAY_FROM_HAND' ||
    action.type === 'DECLARE_ATTACK' ||
    action.type === 'ACTIVATE_BOARD_ABILITY' ||
    action.type === 'ACTIVATE_HAND_ABILITY' ||
    action.type === 'ACTIVATE_FACTION_RULE' ||
    action.type === 'ACTIVATE_OBLIVION_ABILITY' ||
    action.type === 'ACTIVATE_DISCARD_ABILITY'
  ) {
    state = closeMachineStoreWindows(state);
  }
  switch (action.type) {
    case 'RESET':
      return createInitialMatchState(
        action.p1Loyalty,
        action.p2Loyalty,
        action.mode ?? state.mode
      );

    case 'SET_MODE': {
      if (action.mode === state.mode) return state;
      return createInitialMatchState(
        state.players.P1.loyalty,
        state.players.P2.loyalty,
        action.mode
      );
    }

    case 'UNDO': {
      if (state.history.length === 0) {
        return { ...state, lastError: 'Nothing to undo.' };
      }
      const prev = state.history[state.history.length - 1];
      return {
        ...structuredClone(prev),
        history: state.history.slice(0, -1),
        lastError: null,
      };
    }

    case 'START_MATCH': {
      const firstPlayer: PlayerId = action.firstPlayer ?? 'P1';
      const initialSeed = action.seed ?? 20261204;

      const p1Cards = buildDeckCards(action.p1Deck, 'P1', cardCatalog);
      const p2Cards = buildDeckCards(action.p2Deck, 'P2', cardCatalog);
      if (p1Cards.length === 0 || p2Cards.length === 0) {
        return failAction(
          state,
          'SYSTEM',
          'Both players need a non-empty deck from the loaded Card List to start a match.'
        );
      }

      const shuf1 = shuffleCards(p1Cards, initialSeed);
      const shuf2 = shuffleCards(p2Cards, shuf1.nextSeed);

      const p1 = createPlayerState('P1', 'Player 1', action.p1Deck.loyalty, {
        deckName: action.p1Deck.name,
        leadingOrder: action.p1Deck.leadingOrder,
        usesZal: action.p1Deck.usesZal,
        deck: shuf1.shuffled,
      });
      const p2 = createPlayerState('P2', 'Player 2', action.p2Deck.loyalty, {
        deckName: action.p2Deck.name,
        leadingOrder: action.p2Deck.leadingOrder,
        usesZal: action.p2Deck.usesZal,
        deck: shuf2.shuffled,
      });

      let next: MatchState = {
        mode: 'MATCH',
        stage: 'GS_SETUP',
        firstPlayer,
        winner: null,
        winReason: null,
        rngSeed: shuf2.nextSeed,
        turnNumber: 1,
        activePlayer: firstPlayer,
        priorityPlayer: firstPlayer,
        phase: 'S',
        players: { P1: p1, P2: p2 },
        replyChain: { active: false, speedFloor: 0, items: [], passedBy: [] },
        resolutionQueue: [],
        pendingPrompt: null,
        lockedSlots: [],
        lastTurnLockedSlots: [],
        discardToOblivionAuras: [],
        actionLog: [],
        lastError: null,
        nextInstanceSeq: 1,
        nextEventSeq: 1,
        cardsPlayedThisTurn: 0,
        zoneTransitionCountThisTurn: 0,
        revealedTopDeck: { P1: false, P2: false },
        removedSlotCount: { P1: { front: 0, back: 0 }, P2: { front: 0, back: 0 } },
        history: [],
        fastSim: action.fastSim ?? state.fastSim,
      };

      next = pushEvent(
        next,
        'SYSTEM',
        'INFO',
        `Game Start (GS): Both players set to ${STARTING_PLAYER_LIFE} HP. ${next.players[firstPlayer].name} goes first.`
      );

      return advanceGsOpeningSetup(next);
    }

    case 'SUBMIT_MULLIGAN': {
      if (state.stage !== 'MULLIGAN') {
        return failAction(
          state,
          action.player,
          'Mulligans can only be submitted during the Game Start Mulligan stage.'
        );
      }
      if (action.player !== state.priorityPlayer) {
        return failAction(
          state,
          action.player,
          `Waiting on ${state.players[state.priorityPlayer].name} to submit their Mulligan first.`
        );
      }

      const player = state.players[action.player];
      const uniqueIndices = Array.from(new Set(action.handIndices))
        .filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < player.hand.length)
        .sort((a, b) => b - a);

      let next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
      };

      if (uniqueIndices.length > 0) {
        const keptHand = [...player.hand];
        const returned: CardDefinition[] = [];
        for (const idx of uniqueIndices) {
          returned.push(keptHand.splice(idx, 1)[0]);
        }
        const { shuffled, nextSeed } = shuffleCards([...player.deck, ...returned], next.rngSeed);
        next = {
          ...next,
          rngSeed: nextSeed,
          players: {
            ...next.players,
            [action.player]: { ...player, hand: keptHand, deck: shuffled, mulliganDone: true },
          },
        };
        next = pushEvent(
          next,
          action.player,
          'INFO',
          `${player.name} mulliganed ${returned.length} card${returned.length > 1 ? 's' : ''} back into Deck.`
        );
        next = drawCardsForPlayer(next, action.player, returned.length, 'Mulligan redraw');
      } else {
        next = {
          ...next,
          players: {
            ...next.players,
            [action.player]: { ...player, mulliganDone: true },
          },
        };
        next = pushEvent(
          next,
          action.player,
          'INFO',
          `${player.name} kept their opening hand of ${player.hand.length} cards.`
        );
      }

      const opp = otherPlayer(action.player);
      if (!next.players[opp].mulliganDone) {
        next = { ...next, priorityPlayer: opp };
        return pushEvent(
          next,
          opp,
          'INFO',
          `Mulligan (GS Use): ${next.players[opp].name} may now select cards to mulligan.`
        );
      }

      return advancePostMulliganGs(next, cardCatalog);
    }

    case 'PASS_GS_USE': {
      if (state.stage !== 'GS_USE') {
        return failAction(state, action.player, 'GS (Use) pass is only valid during the post-Mulligan GS_USE stage.');
      }
      if (state.pendingPrompt || state.replyChain.active) {
        return failAction(state, action.player, 'Resolve pending prompts and Reply Chains first.');
      }
      if (action.player !== state.priorityPlayer) {
        return failAction(state, action.player, `Waiting on ${state.players[state.priorityPlayer].name} for GS (Use).`);
      }
      const p = state.players[action.player];
      let next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: {
            ...p,
            optUsed: {
              ...p.optUsed,
              CHRONITES_L4_GS_SET_ASIDE: 1,
              ARENA_L1_GS_SIDELINE: 1,
            },
          },
        },
      };
      next = pushEvent(next, action.player, 'INFO', `${p.name} passed GS (Use).`);
      return advancePostMulliganGs(next, cardCatalog);
    }

    case 'SET_PRIORITY_PLAYER':
      return { ...state, priorityPlayer: action.player, lastError: null };

    case 'SET_LOYALTY': {
      const target = state.players[action.player];
      const clamped = Math.max(0, Math.min(4, Math.floor(action.level)));
      const candidate: LoyaltyAllocation = { ...target.loyalty, [action.faction]: clamped };
      const check = validateLoyalty(candidate);
      if (!check.valid) {
        return failAction(state, action.player, check.errors[0] ?? 'Invalid Loyalty allocation.');
      }

      const nextResources: PlayerResources = {
        ...target.resources,
        machineMaterial:
          action.faction === 'Machines' && clamped >= 1 && target.loyalty.Machines === 0
            ? Math.max(target.resources.machineMaterial, 2)
            : target.resources.machineMaterial,
      };

      const updated: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: {
            ...target,
            loyalty: candidate,
            leadingLoyaltyOrder: normalizeLeadingOrder(candidate, target.leadingLoyaltyOrder),
            resources: nextResources,
          },
        },
      };

      return pushEvent(
        updated,
        action.player,
        'LOYALTY',
        `${target.name} set ${action.faction} Loyalty to L${clamped} (${check.totalPoints}/4 pts · Zal Tax T=${check.zalTax}).`
      );
    }

    case 'SET_LEADING_ORDER': {
      const target = state.players[action.player];
      const normalized = normalizeLeadingOrder(target.loyalty, action.order);
      return pushEvent(
        {
          ...state,
          history: snapshotHistory(state),
          lastError: null,
          players: {
            ...state.players,
            [action.player]: { ...target, leadingLoyaltyOrder: normalized },
          },
        },
        action.player,
        'LOYALTY',
        `${target.name} set Leading Loyalty order: ${normalized.join(' > ') || 'None'}.`
      );
    }

    case 'SET_USES_ZAL': {
      const target = state.players[action.player];
      return {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: { ...target, usesZal: action.usesZal },
        },
      };
    }

    case 'ADJUST_RESOURCE': {
      const target = state.players[action.player];
      const minVal = action.key === 'kingdomLv' ? 1 : 0;
      const nextVal = Math.max(minVal, target.resources[action.key] + action.delta);
      let next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: {
            ...target,
            resources: { ...target.resources, [action.key]: nextVal },
          },
        },
      };
      if (action.key === 'machinePower' && action.delta > 0) {
        next = allocatePowerToStores(next, action.player);
      }
      return next;
    }

    case 'ADJUST_LIFE': {
      if (state.stage === 'GAME_OVER') return state;
      const target = state.players[action.player];
      const nextLife = Math.max(0, target.life + action.delta);
      let next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: {
            ...target,
            life: nextLife,
            maxLife: Math.max(target.maxLife, nextLife),
          },
        },
      };
      next = pushEvent(
        next,
        action.player,
        'INFO',
        `${target.name} HP adjusted ${target.life} → ${nextLife}.`
      );
      if (nextLife <= 0) {
        next = markPlayerDefeated(next, action.player, `${target.name}'s HP reached 0.`);
      }
      return next;
    }

    case 'DRAW_CARD': {
      if (state.stage === 'GAME_OVER') return state;
      const withHistory: MatchState = { ...state, history: snapshotHistory(state), lastError: null };
      return drawCardsForPlayer(withHistory, action.player, action.count ?? 1, 'manual draw');
    }

    case 'TOGGLE_EXHAUST': {
      const target = state.players[action.player];
      const slots = action.row === 'front' ? [...target.frontSlots] : [...target.backSlots];
      const inst = slots[action.slotIndex];
      if (!inst) return state;
      slots[action.slotIndex] = { ...inst, exhausted: !inst.exhausted };
      const updated: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: {
            ...target,
            frontSlots: action.row === 'front' ? slots : target.frontSlots,
            backSlots: action.row === 'back' ? slots : target.backSlots,
          },
        },
      };
      return pushEvent(
        updated,
        action.player,
        'INFO',
        `${inst.card.name} ${inst.exhausted ? 'unexhausted' : 'exhausted'}.`
      );
    }

    case 'REMOVE_BOARD_CARD': {
      const withHistory: MatchState = { ...state, history: snapshotHistory(state), lastError: null };
      return destroyBoardCard(
        withHistory,
        action.player,
        action.row,
        action.slotIndex,
        'SYSTEM',
        'manually destroyed in harness'
      );
    }

    case 'PLAY_CARD': {
      if (state.stage === 'GAME_OVER') {
        return failAction(state, action.player, 'Match is already over. Start a new match or Undo.');
      }
      if (state.pendingPrompt) {
        return failAction(state, action.player, 'Resolve the pending effect prompt first.');
      }
      const actorState = state.players[action.player];
      const rowCap = getRowSlotCapacity(state, actorState, action.row);
      const targetSlots = action.row === 'front' ? actorState.frontSlots : actorState.backSlots;
      let targetSlotIndex = action.slotIndex;
      if (doesCardIgnoreSlotLimit(action.card, action.row)) {
        const requestedValidOverflow =
          targetSlotIndex >= rowCap &&
          !isSlotLocked(state, action.player, action.row, targetSlotIndex) &&
          (targetSlots[targetSlotIndex] ?? null) === null &&
          !state.replyChain.items.some(
            (it) =>
              it.kind === 'PLAY_CARD' &&
              it.actor === action.player &&
              it.targetRow === action.row &&
              it.targetSlotIndex === targetSlotIndex
          );
        if (!requestedValidOverflow) {
          targetSlotIndex = findOrExpandOverflowSlot(state, action.player, action.row, {
            excludePendingStack: true,
          }).slotIndex;
        }
      }
      if (isSlotLocked(state, action.player, action.row, targetSlotIndex)) {
        return failAction(
          state,
          action.player,
          `Cannot play into ${action.row} Slot ${targetSlotIndex + 1} — slot is locked.`
        );
      }
      const cardLegality = validateCardPlay(
        action.card,
        actorState,
        action.row,
        targetSlotIndex,
        { bypassCostChecks: action.bypassCostChecks, state }
      );
      if (!cardLegality.legal) {
        return failAction(state, action.player, cardLegality.reason ?? 'Card play is illegal.');
      }

      const spd = getEffectiveSpdInState(state, action.card, action.player);
      const speedCheck = canReplyWithSpeed(state, spd);
      if (!speedCheck.legal) {
        return failAction(state, action.player, speedCheck.reason ?? 'Speed Floor violation.');
      }

      const slotPending = state.replyChain.items.some(
        (it) =>
          it.kind === 'PLAY_CARD' &&
          it.actor === action.player &&
          it.targetRow === action.row &&
          it.targetSlotIndex === targetSlotIndex
      );
      if (slotPending) {
        return failAction(
          state,
          action.player,
          `Another card on the Reply Chain is already targeting ${action.row} Slot ${targetSlotIndex + 1}.`
        );
      }

      if (
        actorState.activePayDiscount?.lockedIn &&
        !canCardConsumeLockedPay(state, actorState, action.card)
      ) {
        return failAction(
          state,
          action.player,
          `Active Pay (${actorState.activePayDiscount.sourceName}) locks you into playing a matching card (or Cancel Pay first).`
        );
      }

      const spentPay =
        actorState.activePayDiscount !== null &&
        canCardConsumeLockedPay(state, actorState, action.card) &&
        doesCardMatchPayFilter(action.card, actorState.activePayDiscount.filter);
      const committedPay = spentPay ? actorState.activePayDiscount : null;
      const payOptKey =
        committedPay?.sourceInstanceId && committedPay?.abilityId
          ? `ability:${committedPay.sourceInstanceId}:${committedPay.abilityId}`
          : null;

      const withHistory: MatchState = {
        ...state,
        history: snapshotHistory(state),
        players:
          spentPay || (actorState.pendingSpdModifier ?? 0) !== 0
            ? {
                ...state.players,
                [action.player]: {
                  ...actorState,
                  activePayDiscount: spentPay ? null : actorState.activePayDiscount,
                  optUsed: payOptKey
                    ? { ...actorState.optUsed, [payOptKey]: 1 }
                    : actorState.optUsed,
                  pendingSpdModifier: 0,
                },
              }
            : state.players,
      };
      return enqueueCardPlay({
        state: withHistory,
        player: action.player,
        card: action.card,
        row: action.row,
        slotIndex: targetSlotIndex,
        spd,
        isReply: state.replyChain.active,
        fromHand: false,
        committedPay,
        costsAlreadyPaid: true,
        costOptions: { free: true, fromOutsideField: false },
        cardCatalog,
      });
    }

    case 'PLAY_FROM_HAND': {
      if (state.stage !== 'ACTIVE') {
        return failAction(state, action.player, 'Cards can only be played from hand during an active match.');
      }
      if (state.pendingPrompt) {
        return failAction(state, action.player, 'Resolve the pending prompt before playing cards.');
      }

      const actorState = state.players[action.player];
      if (action.handIndex < 0 || action.handIndex >= actorState.hand.length) {
        return failAction(state, action.player, 'Selected hand card is no longer in hand.');
      }

      const handCard = actorState.hand[action.handIndex];
      let cardToPlay = handCard;

      if (action.playFutureSide) {
        if (!hasFactionAccess(actorState, 'Chronites', 2, undefined, state)) {
          return failAction(
            state,
            action.player,
            'Chronites L2+ is required to play the Future side of a card from hand.'
          );
        }
        if (
          !cardHasFaction(handCard, 'Chronites') ||
          !handCard.linkedCardId ||
          !cardCatalog?.has(handCard.linkedCardId)
        ) {
          return failAction(
            state,
            action.player,
            `${handCard.name} does not have a linked Chronites Future face.`
          );
        }
        cardToPlay = cardCatalog.get(handCard.linkedCardId)!;
      }

      const asPurityToken = Boolean(action.asPurityToken);
      if (asPurityToken) {
        const hasPurityGranter = [
          ...state.players.P1.frontSlots,
          ...state.players.P1.backSlots,
          ...state.players.P2.frontSlots,
          ...state.players.P2.backSlots,
        ].some(
          (inst) =>
            inst &&
            inst.controller === action.player &&
            !inst.effectsDisabled &&
            !isBoardCardInactive(inst) &&
            (Boolean(inst.customFlags?.grantsPurityTokenPlay) ||
              getEffectiveHooksForInstance(inst).some((h) => Boolean(h.grantsPurityTokenPlay)))
        );
        if (!hasPurityGranter) {
          return failAction(state, action.player, 'No active Purity Token converter on your field.');
        }
        const lacksLoyaltyForPurity =
          cardToPlay.faction !== 'Zal' &&
          !cardToPlay.l0Override &&
          (cardToPlay.loyaltyLevel ?? 0) > getEffectiveLoyalty(actorState, cardToPlay.faction);
        if (cardToPlay.faceState !== 'VOID' && !lacksLoyaltyForPurity) {
          return failAction(
            state,
            action.player,
            `${cardToPlay.name} is not eligible to be played as a Purity Token.`
          );
        }
        if (action.row !== 'front') {
          return failAction(state, action.player, 'Purity Tokens must be played into a Front slot.');
        }
      }

      const isReply = state.replyChain.active;
      const isNormalTiming =
        !isReply &&
        action.player === state.activePlayer &&
        (state.phase === 'G' ||
          state.phase === 'R' ||
          (state.phase === 'C' && isCardCombatPlayable(cardToPlay)));

      if (!isNormalTiming) {
        if (!isReply) {
          return failAction(
            state,
            action.player,
            isCardRepliable(cardToPlay)
              ? `${cardToPlay.name} is (Re) and can only be played outside your Group (G) / Regroup (R) phase in response to a Reply Opportunity.`
              : `${cardToPlay.name} can only be played during your Group (G) or Regroup (R) phase.`
          );
        }
        if (action.player !== state.priorityPlayer) {
          return failAction(
            state,
            action.player,
            `Priority belongs to ${state.players[state.priorityPlayer].name}.`
          );
        }
        if (actorState.replyLockedForChain) {
          return failAction(
            state,
            action.player,
            'You are locked out from further Replies in this Reply Chain.'
          );
        }
        if (!isCardRepliable(cardToPlay)) {
          return failAction(
            state,
            action.player,
            `${cardToPlay.name} is not a Repliable/(Re) card and cannot be played onto a Reply Chain.`
          );
        }
      }

      const rowCap = getRowSlotCapacity(state, actorState, action.row);
      const targetSlots = action.row === 'front' ? actorState.frontSlots : actorState.backSlots;
      let targetSlotIndex = action.slotIndex;
      if (!asPurityToken && doesCardIgnoreSlotLimit(cardToPlay, action.row)) {
        const requestedValidOverflow =
          targetSlotIndex >= rowCap &&
          !isSlotLocked(state, action.player, action.row, targetSlotIndex) &&
          (targetSlots[targetSlotIndex] ?? null) === null &&
          !state.replyChain.items.some(
            (it) =>
              it.kind === 'PLAY_CARD' &&
              it.actor === action.player &&
              it.targetRow === action.row &&
              it.targetSlotIndex === targetSlotIndex
          );
        if (!requestedValidOverflow) {
          targetSlotIndex = findOrExpandOverflowSlot(state, action.player, action.row, {
            excludePendingStack: true,
          }).slotIndex;
        }
      }

      if (isSlotLocked(state, action.player, action.row, targetSlotIndex)) {
        return failAction(
          state,
          action.player,
          `Cannot play into ${action.row} Slot ${targetSlotIndex + 1} — slot is locked.`
        );
      }

      const cardLegality = validateCardPlay(
        cardToPlay,
        actorState,
        action.row,
        targetSlotIndex,
        {
          fromHand: true,
          state,
          useAlternateCost: action.useAlternateCost,
          asPurityToken,
        }
      );
      if (!cardLegality.legal) {
        return failAction(state, action.player, cardLegality.reason ?? 'Card play is illegal.');
      }

      const spd = getEffectiveSpdInState(state, cardToPlay, action.player);
      const speedCheck = canReplyWithSpeed(state, spd);
      if (!speedCheck.legal) {
        return failAction(state, action.player, speedCheck.reason ?? 'Speed Floor violation.');
      }

      const slotPending = state.replyChain.items.some(
        (it) =>
          it.kind === 'PLAY_CARD' &&
          it.actor === action.player &&
          it.targetRow === action.row &&
          it.targetSlotIndex === targetSlotIndex
      );
      if (slotPending) {
        return failAction(
          state,
          action.player,
          `Another card on the Reply Chain is already targeting ${action.row} Slot ${targetSlotIndex + 1}.`
        );
      }

      if (!asPurityToken && cardHasFaction(cardToPlay, 'Reanimators')) {
        const pendingReanimHandPlays = state.replyChain.items.filter(
          (it) =>
            it.kind === 'PLAY_CARD' &&
            it.actor === action.player &&
            it.fromHand &&
            !it.playModeFlags?.asPurityToken &&
            cardHasFaction(it.card, 'Reanimators')
        ).length;
        const cap = getReanimatorHandPlayLimit(actorState);
        if (actorState.reanimatorHandPlaysThisTurn + pendingReanimHandPlays >= cap) {
          return failAction(
            state,
            action.player,
            `Reanimators hand-play cap reached (${actorState.reanimatorHandPlaysThisTurn + pendingReanimHandPlays}/${cap} this turn).`
          );
        }
      }

      const effCost = getEffectivePlayCost(state, actorState, cardToPlay, {
        useAlternateCost: action.useAlternateCost,
        asPurityToken,
      });
      const payDiscount = computePayDiscountForCard(actorState, cardToPlay);

      const attachIndices = Array.from(new Set(action.attachMpHandIndices ?? [])).filter(
        (idx) =>
          idx !== action.handIndex &&
          idx >= 0 &&
          idx < actorState.hand.length &&
          Boolean(actorState.hand[idx].isMpCard)
      );
      if (attachIndices.length > 0 && cardToPlay.faction !== 'Sorcerers') {
        return failAction(
          state,
          action.player,
          'Only Sorcerer cards can attach MP from hand when played.'
        );
      }
      const reservedSet = new Set<number>([action.handIndex, ...attachIndices]);

      // Pre-select ambiguous cost choices before revealing onto replyChain (0 cost mutated yet per A2)
      const prePlayCancelSnap = captureCancelSnapshot(state);
      let resolvedCnCostSources: string[] | undefined = action.cnCostSources;
      let cnFromPoolPreview = 0;
      let setAsideUsedPreview = 0;
      let cnUnpaidPreview = 0;

      if (effCost.chroniteCn > 0) {
        if (action.cnCostSources) {
          const cnCands = collectCnCostCandidates(actorState, reservedSet);
          const parsedCn = parseCnCostSourceIds(action.cnCostSources, cnCands);
          if (!parsedCn.valid || action.cnCostSources.length !== effCost.chroniteCn) {
            return failAction(
              state,
              action.player,
              `Select exactly ${effCost.chroniteCn} valid CN source(s) to pay for ${cardToPlay.name}.`
            );
          }
          parsedCn.handIndices.forEach((idx) => reservedSet.add(idx));
          resolvedCnCostSources = [...action.cnCostSources];
        } else if (
          actorState.chroniteSetAsideCards.length > 0 &&
          action.useChroniteSetAsideCount === undefined &&
          !action.discardCostIndices
        ) {
          const nonCnHandReq =
            (effCost.zalTax ?? 0) +
            effCost.extraDiscard +
            effCost.sorcererObliterate +
            effCost.reanimatorBury;
          const maxHandForCn = Math.max(
            0,
            actorState.hand.length - reservedSet.size - nonCnHandReq
          );
          const rawCnCands = collectCnCostCandidates(actorState, reservedSet);
          const cnCands = rawCnCands.filter((c) => {
            if (!c.id.startsWith('cn-hand:')) return true;
            if (maxHandForCn <= 0 || c.ref.kind !== 'HAND_INDEX') return false;
            if (effCost.sorcererMp > 0) {
              const testRes = new Set<number>([...reservedSet, c.ref.index]);
              if (collectMpCostCandidates(actorState, testRes).length < effCost.sorcererMp) {
                return false;
              }
            }
            return true;
          });
          if (cnCands.length < effCost.chroniteCn) {
            return failAction(
              state,
              action.player,
              `${cardToPlay.name} requires ${effCost.chroniteCn} CN (only ${cnCands.length} CN source(s) available).`
            );
          }
          if (shouldPromptCnPayment(cnCands, effCost.chroniteCn)) {
            return {
              ...state,
              lastError: null,
              promptCancelSnapshot: prePlayCancelSnap,
              pendingPrompt: {
                kind: 'CHOOSE_COST_CARDS',
                player: action.player,
                title: `${cardToPlay.name} — Pay ${effCost.chroniteCn} CN`,
                description: `Choose ${effCost.chroniteCn} CN source${effCost.chroniteCn > 1 ? 's' : ''} (Set-Aside CN cards and/or Hand cards to discard) for ${cardToPlay.name}.`,
                minTargets: effCost.chroniteCn,
                maxTargets: effCost.chroniteCn,
                candidates: cnCands,
                continuation: { kind: 'PLAY_FROM_HAND_CN', action },
                canCancel: true,
              },
            };
          }
          const autoIds = cnCands.slice(0, effCost.chroniteCn).map((c) => c.id);
          const parsedAuto = parseCnCostSourceIds(autoIds, cnCands);
          parsedAuto.handIndices.forEach((idx) => reservedSet.add(idx));
          resolvedCnCostSources = autoIds;
        } else {
          const maxSetAside = Math.min(actorState.chroniteSetAsideCards.length, effCost.chroniteCn);
          setAsideUsedPreview = Math.max(
            0,
            Math.min(maxSetAside, action.useChroniteSetAsideCount ?? maxSetAside)
          );
          const remainingCn = effCost.chroniteCn - setAsideUsedPreview;
          cnFromPoolPreview = Math.min(actorState.resources.chroniteCn, remainingCn);
          cnUnpaidPreview = remainingCn - cnFromPoolPreview;
        }
      }

      const requiredHandDiscards = cnUnpaidPreview + (effCost.zalTax ?? 0) + effCost.extraDiscard;
      const requiredObliterates = effCost.sorcererObliterate;
      const requiredBuries = effCost.reanimatorBury;
      const requiredAbsorbs = effCost.geneAbsorb;
      const totalHandCostCards = requiredHandDiscards + requiredObliterates + requiredBuries;

      const availableOtherIndices = actorState.hand
        .map((_, idx) => idx)
        .filter((idx) => !reservedSet.has(idx));
      if (availableOtherIndices.length < totalHandCostCards) {
        return failAction(
          state,
          action.player,
          `${cardToPlay.name} requires ${totalHandCostCards} other card(s) from hand to pay play costs (only ${availableOtherIndices.length} available).`
        );
      }

      const buildEligibleHandPool = (): number[] =>
        actorState.hand
          .map((_, idx) => idx)
          .filter((idx) => {
            if (reservedSet.has(idx)) return false;
            if (effCost.sorcererMp > 0 && actorState.hand[idx]?.isMpCard) {
              const testRes = new Set<number>([...reservedSet, idx]);
              if (collectMpCostCandidates(actorState, testRes).length < effCost.sorcererMp) {
                return false;
              }
            }
            return true;
          });

      let resolvedDiscardIndices: number[] | undefined;
      if (requiredHandDiscards > 0) {
        if (action.discardCostIndices) {
          const cleaned = Array.from(new Set(action.discardCostIndices)).filter(
            (idx) => !reservedSet.has(idx) && idx >= 0 && idx < actorState.hand.length
          );
          if (cleaned.length !== requiredHandDiscards) {
            return failAction(
              state,
              action.player,
              `${cardToPlay.name} requires discarding ${requiredHandDiscards} other card${requiredHandDiscards > 1 ? 's' : ''} from hand as cost.`
            );
          }
          cleaned.forEach((idx) => reservedSet.add(idx));
          resolvedDiscardIndices = cleaned;
        } else {
          const discPool = buildEligibleHandPool();
          if (discPool.length < requiredHandDiscards) {
            return failAction(
              state,
              action.player,
              `${cardToPlay.name} requires discarding ${requiredHandDiscards} other card(s) from hand while preserving required MP.`
            );
          }
          if (discPool.length === requiredHandDiscards) {
            discPool.forEach((idx) => reservedSet.add(idx));
            resolvedDiscardIndices = discPool;
          } else {
            return {
              ...state,
              lastError: null,
              promptCancelSnapshot: prePlayCancelSnap,
              pendingPrompt: {
                kind: 'CHOOSE_COST_CARDS',
                player: action.player,
                title: `${cardToPlay.name} — Choose Discard Cost`,
                description: `Select ${requiredHandDiscards} card${requiredHandDiscards > 1 ? 's' : ''} from your hand to discard as cost for ${cardToPlay.name}.`,
                minTargets: requiredHandDiscards,
                maxTargets: requiredHandDiscards,
                candidates: buildHandCostCandidates(actorState, discPool, 'cost-hand'),
                continuation: { kind: 'PLAY_FROM_HAND_DISCARD', action },
                canCancel: true,
              },
            };
          }
        }
      }

      let resolvedObliterateIndices: number[] | undefined;
      if (requiredObliterates > 0) {
        if (action.obliterateCostIndices) {
          const cleaned = Array.from(new Set(action.obliterateCostIndices)).filter(
            (idx) => !reservedSet.has(idx) && idx >= 0 && idx < actorState.hand.length
          );
          if (cleaned.length !== requiredObliterates) {
            return failAction(
              state,
              action.player,
              `${cardToPlay.name} requires obliterating ${requiredObliterates} other card(s) from hand (OB${requiredObliterates}).`
            );
          }
          cleaned.forEach((idx) => reservedSet.add(idx));
          resolvedObliterateIndices = cleaned;
        } else {
          const obPool = buildEligibleHandPool();
          if (obPool.length < requiredObliterates) {
            return failAction(
              state,
              action.player,
              `${cardToPlay.name} requires obliterating ${requiredObliterates} other card(s) from hand while preserving required MP.`
            );
          }
          if (obPool.length === requiredObliterates) {
            obPool.forEach((idx) => reservedSet.add(idx));
            resolvedObliterateIndices = obPool;
          } else {
            return {
              ...state,
              lastError: null,
              promptCancelSnapshot: prePlayCancelSnap,
              pendingPrompt: {
                kind: 'CHOOSE_COST_CARDS',
                player: action.player,
                title: `${cardToPlay.name} — Choose Obliterate Cost (OB${requiredObliterates})`,
                description: `Select ${requiredObliterates} card${requiredObliterates > 1 ? 's' : ''} from your hand to obliterate as cost for ${cardToPlay.name}.`,
                minTargets: requiredObliterates,
                maxTargets: requiredObliterates,
                candidates: buildHandCostCandidates(actorState, obPool, 'cost-hand'),
                continuation: { kind: 'PLAY_FROM_HAND_OBLITERATE', action },
                canCancel: true,
              },
            };
          }
        }
      }

      let resolvedBuryIndices: number[] | undefined;
      if (requiredBuries > 0) {
        if (action.buryCostIndices) {
          const cleaned = Array.from(new Set(action.buryCostIndices)).filter(
            (idx) => !reservedSet.has(idx) && idx >= 0 && idx < actorState.hand.length
          );
          if (cleaned.length !== requiredBuries) {
            return failAction(
              state,
              action.player,
              `${cardToPlay.name} requires burying ${requiredBuries} other card(s) from hand (B${requiredBuries}).`
            );
          }
          cleaned.forEach((idx) => reservedSet.add(idx));
          resolvedBuryIndices = cleaned;
        } else {
          const buryPool = buildEligibleHandPool();
          if (buryPool.length < requiredBuries) {
            return failAction(
              state,
              action.player,
              `${cardToPlay.name} requires burying ${requiredBuries} other card(s) from hand while preserving required MP.`
            );
          }
          if (buryPool.length === requiredBuries) {
            buryPool.forEach((idx) => reservedSet.add(idx));
            resolvedBuryIndices = buryPool;
          } else {
            return {
              ...state,
              lastError: null,
              promptCancelSnapshot: prePlayCancelSnap,
              pendingPrompt: {
                kind: 'CHOOSE_COST_CARDS',
                player: action.player,
                title: `${cardToPlay.name} — Choose Bury Cost (B${requiredBuries})`,
                description: `Select ${requiredBuries} card${requiredBuries > 1 ? 's' : ''} from your hand to bury as cost for ${cardToPlay.name}.`,
                minTargets: requiredBuries,
                maxTargets: requiredBuries,
                candidates: buildHandCostCandidates(actorState, buryPool, 'cost-hand'),
                continuation: { kind: 'PLAY_FROM_HAND_BURY', action },
                canCancel: true,
              },
            };
          }
        }
      }

      let resolvedAbsorbIds: string[] | undefined;
      if (requiredAbsorbs > 0) {
        const controlledInstances: Array<{
          inst: import('./types').BoardCardInstance;
          instId: string;
          units: number;
        }> = [];
        for (const pid of ['P1', 'P2'] as PlayerId[]) {
          const p = state.players[pid];
          p.frontSlots.forEach((inst, idx) => {
            if (!inst || inst.controller !== action.player || isBoardCardInactive(inst)) return;
            if (isSlotLocked(state, pid, 'front', idx)) return;
            controlledInstances.push({
              inst,
              instId: inst.instanceId,
              units: getAbsorbableUnitCountForInstance(inst),
            });
          });
          p.backSlots.forEach((inst, idx) => {
            if (!inst || inst.controller !== action.player || isBoardCardInactive(inst)) return;
            if (isSlotLocked(state, pid, 'back', idx)) return;
            controlledInstances.push({
              inst,
              instId: inst.instanceId,
              units: getAbsorbableUnitCountForInstance(inst),
            });
          });
        }
        const totalUnitsAvailable = controlledInstances.reduce((acc, e) => acc + e.units, 0);
        if (totalUnitsAvailable < requiredAbsorbs) {
          return failAction(
            state,
            action.player,
            `${cardToPlay.name} requires absorbing ${requiredAbsorbs} card(s) from your field (only ${totalUnitsAvailable} unit(s) available).`
          );
        }
        if (action.absorbTargetInstanceIds) {
          const cleanedIds = Array.from(new Set(action.absorbTargetInstanceIds));
          let chosenUnits = 0;
          for (const id of cleanedIds) {
            const match = controlledInstances.find((e) => e.instId === id);
            if (!match) {
              return failAction(
                state,
                action.player,
                'All Absorb targets must be cards you control on the field.'
              );
            }
            chosenUnits += match.units;
          }
          if (chosenUnits < requiredAbsorbs) {
            return failAction(
              state,
              action.player,
              `${cardToPlay.name} requires absorbing at least ${requiredAbsorbs} unit(s) (selected ${chosenUnits}).`
            );
          }
          resolvedAbsorbIds = cleanedIds;
        } else if (
          controlledInstances.length === 1 ||
          totalUnitsAvailable === requiredAbsorbs
        ) {
          resolvedAbsorbIds = controlledInstances.map((e) => e.instId);
        } else {
          const absorbCandidates: PromptCandidate[] = controlledInstances.map(({ inst, units }) => ({
            id: `cost-absorb:${inst.instanceId}`,
            label: `${inst.card.name} (${inst.row === 'front' ? 'Front' : 'Back'} #${inst.slotIndex + 1})`,
            sublabel: units > 1 ? `Counts as ${units} Absorb units` : '1 Absorb unit',
            ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
          }));
          return {
            ...state,
            lastError: null,
            promptCancelSnapshot: prePlayCancelSnap,
            pendingPrompt: {
              kind: 'CHOOSE_COST_CARDS',
              player: action.player,
              title: `${cardToPlay.name} — Choose Absorb Cost (A${requiredAbsorbs})`,
              description: `Select controlled card(s) on your field totaling at least ${requiredAbsorbs} Absorb unit${requiredAbsorbs > 1 ? 's' : ''} for ${cardToPlay.name}.`,
              minTargets: 1,
              maxTargets: Math.min(requiredAbsorbs, absorbCandidates.length),
              candidates: absorbCandidates,
              continuation: { kind: 'PLAY_FROM_HAND_ABSORB', action },
              canCancel: true,
            },
          };
        }
      }

      let resolvedMpSources: string[] | undefined;
      if (effCost.sorcererMp > 0) {
        const mpCandidates = collectMpCostCandidates(actorState, reservedSet);
        if (mpCandidates.length < effCost.sorcererMp) {
          return failAction(
            state,
            action.player,
            `${cardToPlay.name} requires ${effCost.sorcererMp} MP after reserving attached MP and hand costs (only ${mpCandidates.length} MP available).`
          );
        }
        if (action.mpCostSources) {
          const parsedMp = parseMpCostSourceIds(action.mpCostSources, mpCandidates);
          if (!parsedMp.valid || action.mpCostSources.length !== effCost.sorcererMp) {
            return failAction(
              state,
              action.player,
              `Select exactly ${effCost.sorcererMp} valid MP source${effCost.sorcererMp > 1 ? 's' : ''} to pay for ${cardToPlay.name}.`
            );
          }
          resolvedMpSources = [...action.mpCostSources];
        } else if (!shouldPromptMpPayment(mpCandidates, effCost.sorcererMp)) {
          resolvedMpSources = mpCandidates.slice(0, effCost.sorcererMp).map((c) => c.id);
        } else {
          return {
            ...state,
            lastError: null,
            promptCancelSnapshot: prePlayCancelSnap,
            pendingPrompt: {
              kind: 'CHOOSE_COST_CARDS',
              player: action.player,
              title: `${cardToPlay.name} — Choose ${effCost.sorcererMp} MP to Pay`,
              description: `Choose which ${effCost.sorcererMp} MP card${effCost.sorcererMp > 1 ? 's' : ''} (or reserve MP) to spend for ${cardToPlay.name}.`,
              minTargets: effCost.sorcererMp,
              maxTargets: effCost.sorcererMp,
              candidates: mpCandidates,
              continuation: { kind: 'PLAY_FROM_HAND_MP', action },
              canCancel: true,
            },
          };
        }
      }

      let resolvedMachinePowerSources: string[] | undefined;
      if (effCost.machinePower > 0) {
        const storePowerNeeded = Math.max(
          0,
          effCost.machinePower - Math.max(0, actorState.resources.machinePower)
        );
        if (storePowerNeeded > 0) {
          const pwrCands = collectStorePowerCostCandidates(state, action.player);
          if (action.machinePowerSources) {
            const parsedPwr = parseStorePowerSourceIds(
              action.machinePowerSources,
              pwrCands.candidates
            );
            if (!parsedPwr.valid || action.machinePowerSources.length !== storePowerNeeded) {
              return failAction(
                state,
                action.player,
                `Select exactly ${storePowerNeeded} valid Stored Power source(s) to pay for ${cardToPlay.name}.`
              );
            }
            resolvedMachinePowerSources = [...action.machinePowerSources];
          } else if (
            shouldPromptStorePowerPayment(
              pwrCands.candidates,
              pwrCands.storeInstanceCount,
              storePowerNeeded
            )
          ) {
            return {
              ...state,
              lastError: null,
              promptCancelSnapshot: prePlayCancelSnap,
              pendingPrompt: {
                kind: 'CHOOSE_COST_CARDS',
                player: action.player,
                title: `${cardToPlay.name} — Choose Stored Power (${storePowerNeeded}P)`,
                description: `Choose ${storePowerNeeded} Stored Power unit${storePowerNeeded > 1 ? 's' : ''} across your Store cards to pay for ${cardToPlay.name}.`,
                minTargets: storePowerNeeded,
                maxTargets: storePowerNeeded,
                candidates: pwrCands.candidates,
                continuation: { kind: 'PLAY_FROM_HAND_POWER', action },
                canCancel: true,
              },
            };
          } else {
            resolvedMachinePowerSources = pwrCands.candidates
              .slice(0, storePowerNeeded)
              .map((c) => c.id);
          }
        }
      }

      // Shift preselected hand indices down by 1 for indices > action.handIndex after removing the revealed card
      const shiftHandIdx = (idx: number): number =>
        idx > action.handIndex ? idx - 1 : idx;
      const shiftPrefixedHandId = (id: string, prefix: string): string => {
        if (!id.startsWith(prefix)) return id;
        const rawIdx = Number(id.slice(prefix.length));
        if (!Number.isInteger(rawIdx)) return id;
        return `${prefix}${shiftHandIdx(rawIdx)}`;
      };

      const preselectedCosts: PreselectedPlayCosts = {
        ...(attachIndices.length > 0
          ? { attachedMpHandIndices: attachIndices.map(shiftHandIdx) }
          : {}),
        ...(resolvedDiscardIndices
          ? { discardCostIndices: resolvedDiscardIndices.map(shiftHandIdx) }
          : {}),
        ...(resolvedObliterateIndices
          ? { obliterateCostIndices: resolvedObliterateIndices.map(shiftHandIdx) }
          : {}),
        ...(resolvedBuryIndices
          ? { buryCostIndices: resolvedBuryIndices.map(shiftHandIdx) }
          : {}),
        ...(resolvedAbsorbIds
          ? { absorbTargetInstanceIds: [...resolvedAbsorbIds] }
          : {}),
        ...(resolvedMpSources
          ? {
              mpCostSources: resolvedMpSources.map((id) =>
                shiftPrefixedHandId(id, 'mp-hand:')
              ),
            }
          : {}),
        ...(resolvedCnCostSources
          ? {
              cnCostSources: resolvedCnCostSources.map((id) =>
                shiftPrefixedHandId(id, 'cn-hand:')
              ),
            }
          : {}),
        ...(action.useChroniteSetAsideCount !== undefined
          ? { useChroniteSetAsideCount: action.useChroniteSetAsideCount }
          : {}),
        ...(action.arenaSpendChoice ? { arenaSpendChoice: action.arenaSpendChoice } : {}),
        ...(resolvedMachinePowerSources
          ? { machinePowerSources: [...resolvedMachinePowerSources] }
          : {}),
      };

      const consumedActivePay =
        !effCost.costReductionBlocked &&
        actorState.activePayDiscount !== null &&
        (cardHasFaction(cardToPlay, 'Kingdom') ||
          hasFactionAccess(actorState, 'Kingdom', 2, undefined, state)) &&
        doesCardMatchPayFilter(cardToPlay, actorState.activePayDiscount.filter);
      const committedPay = consumedActivePay ? actorState.activePayDiscount : null;
      const payOptKey =
        committedPay?.sourceInstanceId && committedPay?.abilityId
          ? `ability:${committedPay.sourceInstanceId}:${committedPay.abilityId}`
          : null;

      // Reveal step only: remove ONLY the played card from hand (all costs & attached MP commit post-Reply at Cost Paid!)
      const nextHandAfterReveal = actorState.hand.filter((_, idx) => idx !== action.handIndex);
      const workingState: MatchState = {
        ...state,
        history: snapshotHistory(state),
        players: {
          ...state.players,
          [action.player]: {
            ...actorState,
            hand: nextHandAfterReveal,
            activePayDiscount: consumedActivePay ? null : actorState.activePayDiscount,
            optUsed: payOptKey
              ? { ...actorState.optUsed, [payOptKey]: 1 }
              : actorState.optUsed,
            pendingSpdModifier: 0,
          },
        },
      };

      const notes: string[] = [];
      if (asPurityToken) notes.push('as Purity Token');
      if (effCost.usedAlternateCost) notes.push('alternate cost');
      if (committedPay) {
        notes.push(`using ${committedPay.sourceName} Pay ${committedPay.amount}`);
      } else if (payDiscount > 0 && !effCost.costReductionBlocked) {
        notes.push(`Pay ${payDiscount} discount`);
      }
      const revealNote = notes.length > 0 ? ` (${notes.join('; ')})` : '';

      return enqueueCardPlay({
        state: workingState,
        player: action.player,
        card: { ...cardToPlay, originalOwner: handCard.originalOwner ?? action.player },
        row: action.row,
        slotIndex: targetSlotIndex,
        spd,
        isReply,
        fromHand: true,
        costsAlreadyPaid: false,
        committedPay,
        origin: {
          zone: 'HAND',
          handOwner: action.player,
          originalHandCard: handCard,
          preselectedCosts,
        },
        costOptions: {
          useAlternateCost: Boolean(action.useAlternateCost && effCost.usedAlternateCost),
          asPurityToken,
          fromOutsideField: true,
          costPayer: action.player,
        },
        playModeFlags:
          asPurityToken || effCost.usedAlternateCost
            ? { asPurityToken, asAlternateBury: effCost.usedAlternateCost }
            : undefined,
        costNote: revealNote,
        cardCatalog,
      });
    }

    case 'CONVERT_HAND_CARD_TO_MP': {
      if (state.stage !== 'ACTIVE' || state.pendingPrompt || state.replyChain.active) {
        return failAction(
          state,
          action.player,
          'Converting a hand card into MP requires an open Group/Regroup window.'
        );
      }
      const actor = state.players[action.player];
      if (!hasFactionAccess(actor, 'Sorcerers', 0, 'SORCERERS_GR_HAND_TO_MP', state)) {
        return failAction(state, action.player, 'Requires Sorcerers access (LR0+) to convert cards into MP.');
      }
      if (
        state.mode === 'MATCH' &&
        (action.player !== state.activePlayer || (state.phase !== 'G' && state.phase !== 'R'))
      ) {
        return failAction(
          state,
          action.player,
          'Sorcerers G/R (Use): Convert hand card to MP is only legal during your Group or Regroup phase.'
        );
      }
      if (action.handIndex < 0 || action.handIndex >= actor.hand.length) {
        return failAction(state, action.player, 'Selected card is no longer in hand.');
      }
      const target = actor.hand[action.handIndex];
      if (target.isMpCard) {
        return failAction(state, action.player, `${target.name} is already a facedown MP card.`);
      }
      if (target.faceState === 'VOID') {
        return failAction(state, action.player, 'Void Cards cannot be turned into MP (GA #67).');
      }
      const nextHand = actor.hand.map((c, idx) =>
        idx === action.handIndex ? { ...c, isMpCard: true } : c
      );
      const next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: { ...actor, hand: nextHand },
        },
      };
      return pushEvent(
        next,
        action.player,
        'EFFECT',
        `Sorcerers G/R (Use): ${actor.name} flipped ${target.name} facedown into an MP card (Hand MP: ${getHandMpCardsCount(next.players[action.player])}).`
      );
    }

    case 'CONVERT_BOARD_CARD_TO_MP': {
      if (state.stage !== 'ACTIVE' || state.pendingPrompt || state.replyChain.active) {
        return failAction(
          state,
          action.player,
          'Converting a field card into MP requires an open Group/Regroup window.'
        );
      }
      const actor = state.players[action.player];
      if (!hasFactionAccess(actor, 'Sorcerers', 0, 'SORCERERS_GR_FIELD_TO_MP', state)) {
        return failAction(
          state,
          action.player,
          'Requires Sorcerers access (LR0+) to convert field cards into MP.'
        );
      }
      if (
        state.mode === 'MATCH' &&
        (action.player !== state.activePlayer || (state.phase !== 'G' && state.phase !== 'R'))
      ) {
        return failAction(
          state,
          action.player,
          'Sorcerers G/R (Use): Convert field card to MP is only legal during your Group or Regroup phase.'
        );
      }
      const optKey = 'SORCERERS_FIELD_TO_MP';
      const isRepeatable = hasFactionAccess(actor, 'Sorcerers', 4, undefined, state);
      if (!isRepeatable && (actor.optUsed[optKey] ?? 0) >= 1) {
        return failAction(
          state,
          action.player,
          'Converting a field card to MP is Once Per Turn (becomes Repeatable at Sorcerers L4).'
        );
      }
      const found = findBoardInstance(state, action.instanceId);
      if (!found || found.instance.controller !== action.player) {
        return failAction(
          state,
          action.player,
          'You can only convert your own active board cards into MP.'
        );
      }
      const withHistory: MatchState = { ...state, history: snapshotHistory(state), lastError: null };
      return convertBoardCardToMp(withHistory, action.player, action.instanceId);
    }

    case 'ATTACH_MP_TO_BOARD_CARD': {
      if (state.stage !== 'ACTIVE' || state.pendingPrompt || state.replyChain.active) {
        return failAction(state, action.player, 'Attaching MP requires an open Group/Regroup window.');
      }
      const actor = state.players[action.player];
      if (!hasFactionAccess(actor, 'Sorcerers', 0, 'SORCERERS_GR_ATTACH_MP', state)) {
        return failAction(state, action.player, 'Requires Sorcerers access (LR0+) to attach MP cards.');
      }
      if (
        state.mode === 'MATCH' &&
        (action.player !== state.activePlayer || (state.phase !== 'G' && state.phase !== 'R'))
      ) {
        return failAction(
          state,
          action.player,
          'Sorcerers G/R (Use): Attaching MP is only legal during your Group or Regroup phase.'
        );
      }
      if (action.handIndex < 0 || action.handIndex >= actor.hand.length) {
        return failAction(state, action.player, 'Selected MP card is no longer in hand.');
      }
      const mpCard = actor.hand[action.handIndex];
      if (!mpCard.isMpCard) {
        return failAction(
          state,
          action.player,
          `${mpCard.name} must be flipped into an MP card first before attaching.`
        );
      }
      const targetFound = findBoardInstance(state, action.targetInstanceId);
      if (!targetFound || targetFound.instance.controller !== action.player) {
        return failAction(state, action.player, 'You can only attach MP to your own board cards.');
      }
      if (targetFound.instance.card.faction !== 'Sorcerers') {
        return failAction(state, action.player, 'MP cards can only be attached to Sorcerer cards.');
      }
      if (state.mode === 'MATCH' && targetFound.instance.attachedMp.length > 0) {
        return failAction(
          state,
          action.player,
          `Sorcerers G/R (Use): ${targetFound.instance.card.name} already has attached MP (use Batch Attach when attaching to a 0-MP Sorcerer card).`
        );
      }
      let next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: {
            ...actor,
            hand: actor.hand.filter((_, i) => i !== action.handIndex),
          },
        },
      };
      next = updateBoardInstance(next, targetFound.instance.instanceId, (inst) => ({
        ...inst,
        attachedMp: [...inst.attachedMp, { ...mpCard, isMpCard: true }],
      }));
      const updatedInst = findBoardInstance(next, targetFound.instance.instanceId)!.instance;
      return pushEvent(
        next,
        action.player,
        'EFFECT',
        `Sorcerers G/R (Use): attached 1 MP to ${updatedInst.card.name} (now ${updatedInst.attachedMp.length} MP attached).`
      );
    }

    case 'OPEN_ATTACH_MP_PROMPT': {
      if (state.stage !== 'ACTIVE' || state.pendingPrompt || state.replyChain.active) {
        return failAction(state, action.player, 'Attaching MP requires an open Group/Regroup window.');
      }
      const actor = state.players[action.player];
      if (!hasFactionAccess(actor, 'Sorcerers', 0, 'SORCERERS_GR_ATTACH_MP', state)) {
        return failAction(state, action.player, 'Requires Sorcerers access (LR0+) to attach MP cards.');
      }
      if (
        state.mode === 'MATCH' &&
        (action.player !== state.activePlayer || (state.phase !== 'G' && state.phase !== 'R'))
      ) {
        return failAction(
          state,
          action.player,
          'Sorcerers G/R (Use): Attaching MP is only legal during your Group or Regroup phase.'
        );
      }
      const targetFound = findBoardInstance(state, action.targetInstanceId);
      if (!targetFound || targetFound.instance.controller !== action.player) {
        return failAction(state, action.player, 'You can only attach MP to your own board cards.');
      }
      if (targetFound.instance.card.faction !== 'Sorcerers') {
        return failAction(state, action.player, 'MP cards can only be attached to Sorcerer cards.');
      }
      if (state.mode === 'MATCH' && targetFound.instance.attachedMp.length > 0) {
        return failAction(
          state,
          action.player,
          `Sorcerers G/R (Use): ${targetFound.instance.card.name} already has attached MP (only 0-MP Sorcerer cards can receive attached MP).`
        );
      }
      const mpIndices: number[] = [];
      actor.hand.forEach((c, idx) => {
        if (c.isMpCard) mpIndices.push(idx);
      });
      if (mpIndices.length === 0) {
        return failAction(state, action.player, 'You have no MP cards in hand to attach.');
      }
      const preOpenSnap = captureCancelSnapshot(state);
      return {
        ...state,
        lastError: null,
        promptCancelSnapshot: preOpenSnap,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: action.player,
          title: `Attach MP to ${targetFound.instance.card.name}`,
          description: `Select any number (1–${mpIndices.length}) of MP cards from your hand to attach to ${targetFound.instance.card.name} at once.`,
          minTargets: 1,
          maxTargets: mpIndices.length,
          candidates: buildHandCostCandidates(actor, mpIndices, 'attach-mp'),
          continuation: { kind: 'ATTACH_MP_BATCH', targetInstanceId: action.targetInstanceId },
          canCancel: true,
        },
      };
    }

    case 'ATTACH_MP_BATCH': {
      if (state.stage !== 'ACTIVE' || state.pendingPrompt || state.replyChain.active) {
        return failAction(state, action.player, 'Attaching MP requires an open Group/Regroup window.');
      }
      const actor = state.players[action.player];
      if (!hasFactionAccess(actor, 'Sorcerers', 0, 'SORCERERS_GR_ATTACH_MP', state)) {
        return failAction(state, action.player, 'Requires Sorcerers access (LR0+) to attach MP cards.');
      }
      if (
        state.mode === 'MATCH' &&
        (action.player !== state.activePlayer || (state.phase !== 'G' && state.phase !== 'R'))
      ) {
        return failAction(
          state,
          action.player,
          'Sorcerers G/R (Use): Attaching MP is only legal during your Group or Regroup phase.'
        );
      }
      const targetFound = findBoardInstance(state, action.targetInstanceId);
      if (!targetFound || targetFound.instance.controller !== action.player) {
        return failAction(state, action.player, 'You can only attach MP to your own board cards.');
      }
      if (targetFound.instance.card.faction !== 'Sorcerers') {
        return failAction(state, action.player, 'MP cards can only be attached to Sorcerer cards.');
      }
      if (state.mode === 'MATCH' && targetFound.instance.attachedMp.length > 0) {
        return failAction(
          state,
          action.player,
          `Sorcerers G/R (Use): ${targetFound.instance.card.name} already has attached MP.`
        );
      }
      const validIndices = Array.from(new Set(action.handIndices)).filter(
        (idx) => idx >= 0 && idx < actor.hand.length && Boolean(actor.hand[idx].isMpCard)
      );
      if (validIndices.length === 0) {
        return failAction(state, action.player, 'Select at least 1 MP card from hand to attach.');
      }
      const removeSet = new Set(validIndices);
      const mpCards = validIndices.map((idx) => ({ ...actor.hand[idx], isMpCard: true }));
      let next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: {
            ...actor,
            hand: actor.hand.filter((_, i) => !removeSet.has(i)),
          },
        },
      };
      next = updateBoardInstance(next, targetFound.instance.instanceId, (inst) => ({
        ...inst,
        attachedMp: [...inst.attachedMp, ...mpCards],
      }));
      const updatedInst = findBoardInstance(next, targetFound.instance.instanceId)!.instance;
      return pushEvent(
        next,
        action.player,
        'EFFECT',
        `Sorcerers G/R (Use): attached ${mpCards.length} MP to ${updatedInst.card.name} (now ${updatedInst.attachedMp.length} MP attached).`
      );
    }

    case 'ACTIVATE_BOARD_ABILITY': {
      if (state.stage !== 'ACTIVE') {
        return failAction(state, action.player, 'Card abilities can only be activated during an active match.');
      }
      if (state.pendingPrompt) {
        return failAction(state, action.player, 'Resolve the pending prompt before activating card abilities.');
      }

      const found = findBoardInstance(state, action.instanceId);
      if (!found || found.instance.controller !== action.player) {
        return failAction(state, action.player, 'You can only activate abilities on cards you control.');
      }
      if (isBoardCardInactive(found.instance)) {
        return failAction(
          state,
          action.player,
          `${found.instance.card.name} is Inactive (0 attached MP) — attach MP before activating its effects.`
        );
      }

      const ability = getEffectiveAbilitiesForInstance(found.instance).find(
        (a) => a.abilityId === action.abilityId
      );
      if (!ability) {
        return failAction(
          state,
          action.player,
          `Ability "${action.abilityId}" not found on ${found.instance.card.name}.`
        );
      }

      const actor = state.players[action.player];
      if (ability.preValidate) {
        const err = ability.preValidate({
          state,
          playerId: action.player,
          card: found.instance.card,
          payDiscount: computePayDiscountForCard(actor, found.instance.card),
          sourceInstanceId: found.instance.instanceId,
        });
        if (err) return failAction(state, action.player, err);
      }

      if (ability.minAttachedMp !== undefined) {
        const availDrain = found.instance.attachedMp.length + getReserveMpForPlayer(actor);
        if (availDrain < ability.minAttachedMp) {
          return failAction(
            state,
            action.player,
            `${found.instance.card.name} requires at least ${ability.minAttachedMp} attached MP to Drain (currently ${availDrain}).`
          );
        }
      }

      const isReply = state.replyChain.active;
      if (isReply) {
        if (action.player !== state.priorityPlayer) {
          return failAction(
            state,
            action.player,
            `Priority belongs to ${state.players[state.priorityPlayer].name}.`
          );
        }
        if (actor.replyLockedForChain) {
          return failAction(
            state,
            action.player,
            'You are locked out from further Replies in this Reply Chain.'
          );
        }
        if (!ability.repliable) {
          return failAction(
            state,
            action.player,
            `${found.instance.card.name} (${ability.label}) is not Repliable.`
          );
        }
        if (
          state.mode === 'MATCH' &&
          ability.allowedPhases.length > 0 &&
          !ability.allowedPhases.includes(state.phase)
        ) {
          return failAction(
            state,
            action.player,
            `${ability.label} can only be used during phase(s): ${ability.allowedPhases.join('/')} (even as a Reply).`
          );
        }
      } else if (state.mode === 'MATCH') {
        if (action.player !== state.activePlayer) {
          return failAction(
            state,
            action.player,
            ability.repliable
              ? `${found.instance.card.name} (${ability.label}) is Repliable — on an opponent's turn it can only be activated in response to a Reply Opportunity.`
              : 'Non-Repliable abilities can only be activated during your own turn.'
          );
        }
        if (!ability.allowedPhases.includes(state.phase)) {
          return failAction(
            state,
            action.player,
            `${ability.label} is only legal during phase(s): ${ability.allowedPhases.join('/')}.`
          );
        }
      }

      const spd = getEffectiveSpdInState(state, found.instance.card, action.player, found.instance);
      const speedCheck = canReplyWithSpeed(state, spd);
      if (!speedCheck.legal) {
        return failAction(state, action.player, speedCheck.reason ?? 'Speed Floor violation.');
      }

      if (ability.activationType === 'EXH' && found.instance.exhausted) {
        return failAction(state, action.player, `${found.instance.card.name} is already exhausted.`);
      }

      const optKey = `ability:${found.instance.instanceId}:${ability.abilityId}`;
      if (ability.opt && (actor.optUsed[optKey] ?? 0) >= 1) {
        return failAction(
          state,
          action.player,
          `${found.instance.card.name} (${ability.label}) is Once Per Turn (OPT).`
        );
      }

      // Pure (Pay) board abilities stage a cancelable locked-in Pay discount without opening a Reply Chain,
      // deferring OPT commitment until card play and source destruction until Card Cost Paid!
      if (!isReply && ability.ops.length === 1 && ability.ops[0].op === 'GRANT_PAY') {
        const grantOp = ability.ops[0];
        const stagedState: MatchState = {
          ...state,
          history: snapshotHistory(state),
          lastError: null,
          players: {
            ...state.players,
            [action.player]: {
              ...actor,
              activePayDiscount: {
                amount: grantOp.amount,
                filter: grantOp.filter,
                sourceName: found.instance.card.name,
                sourceInstanceId: found.instance.instanceId,
                abilityId: ability.abilityId,
                destroySourceOnPay: Boolean(grantOp.destroySelfAfter),
                lockedIn: true,
              },
            },
          },
        };
        return pushEvent(
          stagedState,
          action.player,
          'EFFECT',
          `${actor.name} staged ${found.instance.card.name} — Pay ${grantOp.amount}${
            grantOp.filter !== 'ANY' ? ` (${grantOp.filter})` : ''
          } (select a matching card to play or Cancel Pay).`,
          { sourceInstanceId: found.instance.instanceId }
        );
      }

      const preBoardSnap = !isReply ? captureCancelSnapshot(state) : null;
      const preBoardMeta = !isReply
        ? {
            actor: action.player,
            rngSeed: state.rngSeed,
            p1DeckLen: state.players.P1.deck.length,
            p2DeckLen: state.players.P2.deck.length,
            allowPublicZoneCancel: true,
          }
        : null;

      let next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        promptCancelSnapshot: preBoardSnap,
        preActivationCancelMeta: preBoardMeta,
      };
      if (ability.activationType === 'EXH') {
        const wasExh = found.instance.exhausted;
        next = updateBoardInstance(next, found.instance.instanceId, (inst) => ({
          ...inst,
          exhausted: true,
        }));
        if (!wasExh) {
          next = notifyCardExhausted(next, found.instance.instanceId, getEngineOpsApi());
        }
      }
      if (ability.opt || (next.players[action.player].pendingSpdModifier ?? 0) !== 0) {
        const latestActor = next.players[action.player];
        next = {
          ...next,
          players: {
            ...next.players,
            [action.player]: {
              ...latestActor,
              pendingSpdModifier: 0,
              optUsed: ability.opt
                ? { ...latestActor.optUsed, [optKey]: 1 }
                : latestActor.optUsed,
            },
          },
        };
      }

      const newFloor = isReply ? Math.max(state.replyChain.speedFloor, spd) : spd;
      const stackItem: StackItem = {
        kind: 'ACTIVATE_CARD_EFFECT',
        id: `stack-${state.nextEventSeq}`,
        actor: action.player,
        sourceCard: found.instance.card,
        sourceInstanceId: found.instance.instanceId,
        abilityId: ability.abilityId,
        label: ability.label,
        spd,
        ops: ability.ops,
        isActivatable: true,
        allowPreCommitCancel: !isReply,
      };
      next = pushStackItem(next, action.player, stackItem, newFloor);
      return pushEvent(
        next,
        action.player,
        isReply ? 'REPLY' : 'PLAY',
        `${actor.name} activated ${found.instance.card.name} — ${ability.label} (SPD ${spd}, Speed Floor ${newFloor}).`
      );
    }

    case 'ACTIVATE_HAND_ABILITY': {
      if (state.stage !== 'ACTIVE') {
        return failAction(state, action.player, 'Hand abilities can only be activated during an active match.');
      }
      if (state.pendingPrompt) {
        return failAction(state, action.player, 'Resolve the pending prompt before activating hand abilities.');
      }

      const actor = state.players[action.player];
      if (action.handIndex < 0 || action.handIndex >= actor.hand.length) {
        return failAction(state, action.player, 'Selected card is no longer in hand.');
      }

      const card = actor.hand[action.handIndex];
      if (card.isMpCard) {
        return failAction(state, action.player, 'Facedown MP cards cannot activate hand abilities.');
      }
      if (card.faceState === 'VOID') {
        return failAction(state, action.player, 'Void Cards have no abilities.');
      }
      let effectiveCard = card;
      let ability = getHandAbilitiesForCard(card).find((a) => a.abilityId === action.abilityId);
      if (
        !ability &&
        cardHasFaction(card, 'Chronites') &&
        card.linkedCardId &&
        hasFactionAccess(actor, 'Chronites', 2, undefined, state)
      ) {
        const linked = cardCatalog?.get(card.linkedCardId);
        if (linked) {
          const linkedAbility = getHandAbilitiesForCard(linked).find(
            (a) => a.abilityId === action.abilityId
          );
          if (linkedAbility) {
            ability = linkedAbility;
            effectiveCard = linked;
          }
        }
      }
      if (!ability) {
        return failAction(state, action.player, `Hand ability "${action.abilityId}" not found on ${card.name}.`);
      }

      const isDiscountedHandSelfPlay =
        ability.ops.length === 1 && ability.ops[0].op === 'PLAY_FIRESTORM_DISCOUNTED';
      if (
        actor.activePayDiscount?.lockedIn &&
        (!isDiscountedHandSelfPlay || !canCardConsumeLockedPay(state, actor, effectiveCard))
      ) {
        return failAction(
          state,
          action.player,
          `Active Pay (${actor.activePayDiscount.sourceName}) locks you into playing a matching card — play a matching card or Cancel Pay first.`
        );
      }

      if (effectiveCard.faction !== 'Zal' && !effectiveCard.l0Override) {
        const req = effectiveCard.loyaltyLevel ?? 0;
        if (req > 0 && !hasFactionAccess(actor, effectiveCard.faction, req, undefined, state)) {
          const effectiveTier = getEffectiveLoyalty(actor, effectiveCard.faction);
          return failAction(
            state,
            action.player,
            `Requires ${effectiveCard.faction} Loyalty ${req} (effective: ${effectiveTier}).`
          );
        }
      }

      if (ability.preValidate) {
        const err = ability.preValidate({
          state,
          playerId: action.player,
          card: effectiveCard,
          payDiscount: computePayDiscountForCard(actor, effectiveCard),
        });
        if (err) return failAction(state, action.player, err);
      }

      const isReply = state.replyChain.active;
      if (isReply) {
        if (action.player !== state.priorityPlayer) {
          return failAction(
            state,
            action.player,
            `Priority belongs to ${state.players[state.priorityPlayer].name}.`
          );
        }
        if (actor.replyLockedForChain) {
          return failAction(
            state,
            action.player,
            'You are locked out from further Replies in this Reply Chain.'
          );
        }
        if (!ability.repliable) {
          return failAction(state, action.player, `${effectiveCard.name} (${ability.label}) is not Repliable.`);
        }
        if (
          state.mode === 'MATCH' &&
          ability.allowedPhases.length > 0 &&
          !ability.allowedPhases.includes(state.phase)
        ) {
          return failAction(
            state,
            action.player,
            `${ability.label} can only be used during phase(s): ${ability.allowedPhases.join('/')} (even as a Reply).`
          );
        }
      } else if (state.mode === 'MATCH') {
        if (action.player !== state.activePlayer) {
          return failAction(
            state,
            action.player,
            ability.repliable
              ? `${effectiveCard.name} (${ability.label}) is Repliable — on an opponent's turn it can only be activated in response to a Reply Opportunity.`
              : `${effectiveCard.name} (${ability.label}) requires your turn.`
          );
        }
        if (ability.allowedPhases.length > 0 && !ability.allowedPhases.includes(state.phase)) {
          return failAction(
            state,
            action.player,
            `${ability.label} is only legal during phase(s): ${ability.allowedPhases.join('/')}.`
          );
        }
      }

      const spd = getEffectiveSpdInState(state, effectiveCard, action.player);
      const speedCheck = canReplyWithSpeed(state, spd);
      if (!speedCheck.legal) {
        return failAction(state, action.player, speedCheck.reason ?? 'Speed Floor violation.');
      }

      if (isDiscountedHandSelfPlay) {
        const backCap = getRowSlotCapacity(state, actor, 'back');
        const openBack = actor.backSlots.findIndex(
          (s, idx) =>
            idx < backCap &&
            s === null &&
            !isSlotLocked(state, action.player, 'back', idx) &&
            !state.replyChain.items.some(
              (it) =>
                it.kind === 'PLAY_CARD' &&
                it.actor === action.player &&
                it.targetRow === 'back' &&
                it.targetSlotIndex === idx
            )
        );
        if (openBack === -1) {
          return failAction(
            state,
            action.player,
            `${effectiveCard.name} (Hand) Pay 1 requires an open unlocked Back slot.`
          );
        }

        const costReductionBlocked = actor.blockCostReductionUntilStartOf !== null;
        const consumedPay =
          !costReductionBlocked &&
          actor.activePayDiscount !== null &&
          canCardConsumeLockedPay(state, actor, effectiveCard) &&
          doesCardMatchPayFilter(effectiveCard, actor.activePayDiscount.filter)
            ? actor.activePayDiscount
            : null;
        const payOptKey =
          consumedPay?.sourceInstanceId && consumedPay?.abilityId
            ? `ability:${consumedPay.sourceInstanceId}:${consumedPay.abilityId}`
            : null;

        const workingState: MatchState = {
          ...state,
          history: snapshotHistory(state),
          lastError: null,
          players: {
            ...state.players,
            [action.player]: {
              ...actor,
              hand: actor.hand.filter((_, i) => i !== action.handIndex),
              activePayDiscount: consumedPay ? null : actor.activePayDiscount,
              optUsed: payOptKey
                ? { ...actor.optUsed, [payOptKey]: 1 }
                : actor.optUsed,
              pendingSpdModifier: 0,
            },
          },
        };

        return enqueueCardPlay({
          state: workingState,
          player: action.player,
          card: { ...effectiveCard, originalOwner: card.originalOwner ?? action.player },
          row: 'back',
          slotIndex: openBack,
          spd,
          isReply,
          fromHand: true,
          costsAlreadyPaid: false,
          committedPay: consumedPay,
          firestormSelfFinalHit: true,
          origin: {
            zone: 'HAND',
            handOwner: action.player,
            originalHandCard: card,
          },
          costOptions: {
            extraPayAmount: 1,
            fromOutsideField: true,
            costPayer: action.player,
          },
          costNote: ` ((Hand) Pay 1${
            consumedPay ? ` + ${consumedPay.sourceName} Pay ${consumedPay.amount}` : ''
          })`,
          cardCatalog,
        });
      }

      const nextHand =
        ability.handCost === 'REVEAL_SELF'
          ? actor.hand.map((c, i) =>
              i === action.handIndex ? { ...c, revealedInHand: true } : c
            )
          : actor.hand.filter((_, i) => i !== action.handIndex);
      let nextOblivion = actor.oblivion;
      let nextDeck = actor.deck;
      let discardCardOnCost = false;
      let resolvedOps = ability.ops;

      if (ability.handCost === 'DISCARD_SELF') {
        discardCardOnCost = true;
      } else if (ability.handCost === 'OBLITERATE_SELF') {
        nextOblivion = [{ ...card, isMpCard: false }, ...actor.oblivion];
      } else if (ability.handCost === 'OBLITERATE_SELF_AND_MILL_1') {
        if (actor.deck.length === 0) {
          return failAction(
            state,
            action.player,
            `${card.name} requires obliterating the top card of your deck, but your deck is empty.`
          );
        }
        const [topCard, ...restDeck] = actor.deck;
        nextDeck = restDeck;
        nextOblivion = [{ ...topCard, isMpCard: false }, { ...card, isMpCard: false }, ...actor.oblivion];
      } else if (ability.handCost === 'OBLITERATE_SELF_AND_ANOTHER_HAND') {
        if (nextHand.length === 0) {
          return failAction(
            state,
            action.player,
            `${card.name} requires obliterating another card from your hand.`
          );
        }
        nextOblivion = [{ ...card, isMpCard: false }, ...actor.oblivion];
        resolvedOps = [{ op: 'OBLITERATE_HAND_CARD', targetPlayer: 'actor' }, ...ability.ops];
      }

      const deckEmptiedByHandCost = actor.deck.length > 0 && nextDeck.length === 0;
      const newFloor = isReply ? Math.max(state.replyChain.speedFloor, spd) : spd;
      const stackItem: StackItem = {
        kind: 'ACTIVATE_CARD_EFFECT',
        id: `stack-${state.nextEventSeq}`,
        actor: action.player,
        sourceCard: card,
        sourceInstanceId: null,
        abilityId: ability.abilityId,
        label: ability.label,
        spd,
        ops: resolvedOps,
        isActivatable: true,
      };

      let withCostPaid: MatchState = {
        ...state,
        history: snapshotHistory(state),
        players: {
          ...state.players,
          [action.player]: {
            ...actor,
            hand: nextHand,
            deck: nextDeck,
            oblivion: nextOblivion,
            pendingSpdModifier: 0,
          },
        },
      };
      if (discardCardOnCost) {
        withCostPaid = sendCardToDiscard(withCostPaid, action.player, card, { fromHand: true });
      }
      if (deckEmptiedByHandCost) {
        withCostPaid = checkDeckEmptiedHooks(withCostPaid, action.player);
      }

      const next = pushStackItem(withCostPaid, action.player, stackItem, newFloor);
      return pushEvent(
        next,
        action.player,
        isReply ? 'REPLY' : 'PLAY',
        `${actor.name} activated ${card.name} from hand — ${ability.label} (SPD ${spd}, Speed Floor ${newFloor}).`
      );
    }

    case 'ACTIVATE_OBLIVION_ABILITY': {
      if (state.stage !== 'ACTIVE') {
        return failAction(state, action.player, 'Oblivion abilities can only be activated during an active match.');
      }
      if (state.pendingPrompt) {
        return failAction(state, action.player, 'Resolve the pending prompt before activating Oblivion abilities.');
      }
      const actor = state.players[action.player];
      if (action.oblivionIndex < 0 || action.oblivionIndex >= actor.oblivion.length) {
        return failAction(state, action.player, 'Selected card is no longer in Oblivion.');
      }
      const card = actor.oblivion[action.oblivionIndex];
      if (card.faceState === 'VOID') {
        return failAction(state, action.player, 'Void Cards have no abilities.');
      }
      let effectiveCard = card;
      let ability = getOblivionAbilitiesForCard(card).find((a) => a.abilityId === action.abilityId);
      if (
        !ability &&
        cardHasFaction(card, 'Chronites') &&
        card.linkedCardId &&
        hasFactionAccess(actor, 'Chronites', 2, undefined, state)
      ) {
        const linked = cardCatalog?.get(card.linkedCardId);
        if (linked) {
          const linkedAbility = getOblivionAbilitiesForCard(linked).find(
            (a) => a.abilityId === action.abilityId
          );
          if (linkedAbility) {
            ability = linkedAbility;
            effectiveCard = linked;
          }
        }
      }
      if (!ability) {
        return failAction(state, action.player, `Oblivion ability "${action.abilityId}" not found on ${card.name}.`);
      }
      if (effectiveCard.faction !== 'Zal' && !effectiveCard.l0Override) {
        const req = effectiveCard.loyaltyLevel ?? 0;
        if (req > 0 && !hasFactionAccess(actor, effectiveCard.faction, req, undefined, state)) {
          const effectiveTier = getEffectiveLoyalty(actor, effectiveCard.faction);
          return failAction(
            state,
            action.player,
            `Requires ${effectiveCard.faction} Loyalty ${req} (effective: ${effectiveTier}).`
          );
        }
      }
      if (ability.preValidate) {
        const err = ability.preValidate({
          state,
          playerId: action.player,
          card: effectiveCard,
          payDiscount: computePayDiscountForCard(actor, effectiveCard),
        });
        if (err) return failAction(state, action.player, err);
      }

      const isReply = state.replyChain.active;
      if (isReply) {
        if (action.player !== state.priorityPlayer) {
          return failAction(state, action.player, `Priority belongs to ${state.players[state.priorityPlayer].name}.`);
        }
        if (actor.replyLockedForChain) {
          return failAction(
            state,
            action.player,
            'You are locked out from further Replies in this Reply Chain.'
          );
        }
        if (!ability.repliable) {
          return failAction(state, action.player, `${effectiveCard.name} (${ability.label}) is not Repliable.`);
        }
        if (
          state.mode === 'MATCH' &&
          ability.allowedPhases.length > 0 &&
          !ability.allowedPhases.includes(state.phase)
        ) {
          return failAction(
            state,
            action.player,
            `${ability.label} can only be used during phase(s): ${ability.allowedPhases.join('/')} (even as a Reply).`
          );
        }
      } else if (state.mode === 'MATCH') {
        if (action.player !== state.activePlayer) {
          return failAction(
            state,
            action.player,
            ability.repliable
              ? `${effectiveCard.name} (${ability.label}) is Repliable — on an opponent's turn it can only be activated in response to a Reply Opportunity.`
              : `${effectiveCard.name} (${ability.label}) requires your turn.`
          );
        }
        if (!ability.allowedPhases.includes(state.phase)) {
          return failAction(
            state,
            action.player,
            `${ability.label} is only legal during phase(s): ${ability.allowedPhases.join('/')}.`
          );
        }
      }

      const spd = getEffectiveSpdInState(state, effectiveCard, action.player);
      const speedCheck = canReplyWithSpeed(state, spd);
      if (!speedCheck.legal) {
        return failAction(state, action.player, speedCheck.reason ?? 'Speed Floor violation.');
      }

      const optKey = `obl:${card.id}:${ability.abilityId}`;
      if (ability.opt && (actor.optUsed[optKey] ?? 0) >= 1) {
        return failAction(state, action.player, `${card.name} (${ability.label}) is Once Per Turn (OPT).`);
      }

      const boundOps = ability.ops.map((op) => {
        if (op.op === 'CONJURE_OBL_SKIP_TO_REGROUP_REPLAY') {
          return { ...op, oblivionIndex: action.oblivionIndex };
        }
        if (op.op === 'OVERLOAD_OBL_RETURN_TO_HAND') {
          return { ...op, oblivionIndex: action.oblivionIndex };
        }
        return op;
      });

      const preOblSnap = !isReply ? captureCancelSnapshot(state) : null;
      const preOblMeta = !isReply
        ? {
            actor: action.player,
            rngSeed: state.rngSeed,
            p1DeckLen: state.players.P1.deck.length,
            p2DeckLen: state.players.P2.deck.length,
            allowPublicZoneCancel: true,
          }
        : null;
      const newFloor = isReply ? Math.max(state.replyChain.speedFloor, spd) : spd;
      const stackItem: StackItem = {
        kind: 'ACTIVATE_CARD_EFFECT',
        id: `stack-${state.nextEventSeq}`,
        actor: action.player,
        sourceCard: card,
        sourceInstanceId: null,
        abilityId: ability.abilityId,
        label: ability.label,
        spd,
        ops: boundOps,
        isActivatable: true,
        allowPreCommitCancel: !isReply,
      };

      let workingState: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        promptCancelSnapshot: preOblSnap,
        preActivationCancelMeta: preOblMeta,
      };
      if (ability.opt || (actor.pendingSpdModifier ?? 0) !== 0) {
        workingState = {
          ...workingState,
          players: {
            ...workingState.players,
            [action.player]: {
              ...actor,
              pendingSpdModifier: 0,
              optUsed: ability.opt ? { ...actor.optUsed, [optKey]: 1 } : actor.optUsed,
            },
          },
        };
      }
      const next = pushStackItem(workingState, action.player, stackItem, newFloor);
      return pushEvent(
        next,
        action.player,
        isReply ? 'REPLY' : 'PLAY',
        `${actor.name} activated ${card.name} from Oblivion — ${ability.label} (SPD ${spd}, Speed Floor ${newFloor}).`
      );
    }

    case 'ACTIVATE_DISCARD_ABILITY': {
      if (state.stage !== 'ACTIVE') {
        return failAction(state, action.player, 'Discard abilities can only be activated during an active match.');
      }
      if (state.pendingPrompt) {
        return failAction(state, action.player, 'Resolve the pending prompt before activating Discard abilities.');
      }
      const actor = state.players[action.player];
      if (action.discardIndex < 0 || action.discardIndex >= actor.discard.length) {
        return failAction(state, action.player, 'Selected card is no longer in Discard.');
      }
      const card = actor.discard[action.discardIndex];
      if (card.isMpCard) {
        return failAction(state, action.player, 'Facedown MP cards in Discard cannot activate abilities.');
      }
      if (card.faceState === 'VOID') {
        return failAction(state, action.player, 'Void Cards have no abilities.');
      }
      let effectiveCard = card;
      let ability = getDiscardAbilitiesForCard(card).find((a) => a.abilityId === action.abilityId);
      if (
        !ability &&
        cardHasFaction(card, 'Chronites') &&
        card.linkedCardId &&
        hasFactionAccess(actor, 'Chronites', 2, undefined, state)
      ) {
        const linked = cardCatalog?.get(card.linkedCardId);
        if (linked) {
          const linkedAbility = getDiscardAbilitiesForCard(linked).find(
            (a) => a.abilityId === action.abilityId
          );
          if (linkedAbility) {
            ability = linkedAbility;
            effectiveCard = linked;
          }
        }
      }
      if (!ability) {
        return failAction(state, action.player, `Discard ability "${action.abilityId}" not found on ${card.name}.`);
      }
      if (effectiveCard.faction !== 'Zal' && !effectiveCard.l0Override) {
        const req = effectiveCard.loyaltyLevel ?? 0;
        if (req > 0 && !hasFactionAccess(actor, effectiveCard.faction, req, undefined, state)) {
          const effectiveTier = getEffectiveLoyalty(actor, effectiveCard.faction);
          return failAction(
            state,
            action.player,
            `Requires ${effectiveCard.faction} Loyalty ${req} (effective: ${effectiveTier}).`
          );
        }
      }
      if (ability.preValidate) {
        const err = ability.preValidate({
          state,
          playerId: action.player,
          card: effectiveCard,
          payDiscount: computePayDiscountForCard(actor, effectiveCard),
        });
        if (err) return failAction(state, action.player, err);
      }

      const isReply = state.replyChain.active;
      if (isReply) {
        if (action.player !== state.priorityPlayer) {
          return failAction(state, action.player, `Priority belongs to ${state.players[state.priorityPlayer].name}.`);
        }
        if (actor.replyLockedForChain) {
          return failAction(
            state,
            action.player,
            'You are locked out from further Replies in this Reply Chain.'
          );
        }
        if (!ability.repliable) {
          return failAction(state, action.player, `${effectiveCard.name} (${ability.label}) is not Repliable.`);
        }
        if (
          state.mode === 'MATCH' &&
          ability.allowedPhases.length > 0 &&
          !ability.allowedPhases.includes(state.phase)
        ) {
          return failAction(
            state,
            action.player,
            `${ability.label} can only be used during phase(s): ${ability.allowedPhases.join('/')} (even as a Reply).`
          );
        }
      } else if (state.mode === 'MATCH') {
        if (action.player !== state.activePlayer) {
          return failAction(
            state,
            action.player,
            ability.repliable
              ? `${effectiveCard.name} (${ability.label}) is Repliable — on an opponent's turn it can only be activated in response to a Reply Opportunity.`
              : `${effectiveCard.name} (${ability.label}) requires your turn.`
          );
        }
        if (!ability.allowedPhases.includes(state.phase)) {
          return failAction(
            state,
            action.player,
            `${ability.label} is only legal during phase(s): ${ability.allowedPhases.join('/')}.`
          );
        }
      }

      const spd = getEffectiveSpdInState(state, effectiveCard, action.player);
      const speedCheck = canReplyWithSpeed(state, spd);
      if (!speedCheck.legal) {
        return failAction(state, action.player, speedCheck.reason ?? 'Speed Floor violation.');
      }

      const optKey = `dis:${effectiveCard.id}:${ability.abilityId}`;
      if (ability.opt && (actor.optUsed[optKey] ?? 0) >= 1) {
        return failAction(state, action.player, `${effectiveCard.name} (${ability.label}) is Once Per Turn (OPT).`);
      }

      const preDisSnap = !isReply ? captureCancelSnapshot(state) : null;
      const preDisMeta = !isReply
        ? {
            actor: action.player,
            rngSeed: state.rngSeed,
            p1DeckLen: state.players.P1.deck.length,
            p2DeckLen: state.players.P2.deck.length,
            allowPublicZoneCancel: true,
          }
        : null;
      const newFloor = isReply ? Math.max(state.replyChain.speedFloor, spd) : spd;
      const stackItem: StackItem = {
        kind: 'ACTIVATE_CARD_EFFECT',
        id: `stack-${state.nextEventSeq}`,
        actor: action.player,
        sourceCard: effectiveCard,
        sourceInstanceId: null,
        abilityId: ability.abilityId,
        label: ability.label,
        spd,
        ops: ability.ops,
        isActivatable: true,
        allowPreCommitCancel: !isReply,
      };

      let workingState: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        promptCancelSnapshot: preDisSnap,
        preActivationCancelMeta: preDisMeta,
      };
      if (ability.opt || (actor.pendingSpdModifier ?? 0) !== 0) {
        workingState = {
          ...workingState,
          players: {
            ...workingState.players,
            [action.player]: {
              ...actor,
              pendingSpdModifier: 0,
              optUsed: ability.opt ? { ...actor.optUsed, [optKey]: 1 } : actor.optUsed,
            },
          },
        };
      }
      const next = pushStackItem(workingState, action.player, stackItem, newFloor);
      return pushEvent(
        next,
        action.player,
        isReply ? 'REPLY' : 'PLAY',
        `${actor.name} activated ${effectiveCard.name} from Discard — ${ability.label} (SPD ${spd}, Speed Floor ${newFloor}).`
      );
    }

    case 'TRANSFER_MACHINE_POWER': {
      if (state.stage !== 'ACTIVE') {
        return failAction(state, action.player, 'Power transfer requires an active match.');
      }
      if (state.pendingPrompt || state.replyChain.active) {
        return failAction(state, action.player, 'Resolve prompts and Reply Chains before transferring Power.');
      }
      if (state.mode === 'MATCH' && action.player !== state.activePlayer) {
        return failAction(state, action.player, 'Power transfer is only legal during your own turn.');
      }
      return resolveTransferMachinePower(
        { ...state, history: snapshotHistory(state), lastError: null },
        action
      );
    }

    case 'CANCEL_PAY': {
      if (state.stage !== 'ACTIVE' || state.pendingPrompt || state.replyChain.active) {
        return failAction(state, action.player, 'Cannot cancel Pay while a prompt or Reply Chain is active.');
      }
      const actor = state.players[action.player];
      if (!actor.activePayDiscount?.lockedIn) {
        return failAction(state, action.player, 'No active Pay is currently staged.');
      }
      const sourceName = actor.activePayDiscount.sourceName;
      const cleared: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: {
            ...actor,
            activePayDiscount: null,
          },
        },
      };
      return pushEvent(cleared, action.player, 'INFO', `${actor.name} cancelled ${sourceName} Pay.`);
    }

    case 'CANCEL_PROMPT':
    case 'CANCEL_COST_PROMPT': {
      const prompt = state.pendingPrompt;
      if (!prompt) return state;
      if (action.type === 'CANCEL_COST_PROMPT' && prompt.kind !== 'CHOOSE_COST_CARDS') {
        return state;
      }
      if (action.player !== prompt.player) {
        return failAction(
          state,
          action.player,
          `Only ${state.players[prompt.player].name} can cancel this prompt.`
        );
      }

      if (prompt.kind === 'CHOOSE_COST_CARDS') {
        const cont = prompt.continuation;
        // Optional mid-resolution prompts: declining falls back cleanly to the non-boost/normal branch
        if (cont.kind === 'DRAIN_SOURCES' && cont.mode?.kind === 'DECONSTRUCTOR_BOOST') {
          const mode = cont.mode;
          let next: MatchState = {
            ...state,
            pendingPrompt: null,
            promptCancelSnapshot: null,
            preActivationCancelMeta: null,
            lastError: null,
          };
          next = pushEvent(
            next,
            cont.context.actor,
            'EFFECT',
            `${cont.context.sourceCard.name} (Auto): Declined Drain boost — dealing base ${mode.baseAmount} damage.`
          );
          next = applyDamageToBoardCard(
            next,
            mode.targetInstanceId,
            mode.baseAmount,
            mode.sourceLabel,
            mode.actor,
            {
              isBattleDamage: mode.isBattleDamage,
              isFrontSource: mode.isFrontSource,
              sourceInstanceId: cont.context.sourceInstanceId ?? undefined,
              bypassDeconstructorPrompt: true,
            }
          ).state;
          next = runEffectOps(next, cont.remainingOps, cont.context, cardCatalog);
          return next.pendingPrompt || next.replyChain.active
            ? next
            : drainResolutionQueue(next, cardCatalog);
        }

        if (cont.kind === 'DRAIN_SOURCES' && cont.mode?.kind === 'NUMB_KEEP_EXHAUSTED') {
          const mode = cont.mode;
          let next: MatchState = {
            ...state,
            pendingPrompt: null,
            promptCancelSnapshot: null,
            preActivationCancelMeta: null,
            lastError: null,
          };
          next = updateBoardInstance(next, mode.targetInstanceId, (inst) => ({
            ...inst,
            exhausted: false,
          }));
          next = pushEvent(
            next,
            cont.context.actor,
            'EFFECT',
            `${cont.context.sourceCard.name} (Auto): Declined 3 MP Drain — target unexhausted normally.`
          );
          next = runEffectOps(next, cont.remainingOps, cont.context, cardCatalog);
          return next.pendingPrompt || next.replyChain.active
            ? next
            : drainResolutionQueue(next, cardCatalog);
        }

        if (cont.kind === 'PUPPETED_DISCARD_X') {
          let next: MatchState = {
            ...state,
            pendingPrompt: null,
            promptCancelSnapshot: null,
            preActivationCancelMeta: null,
            lastError: null,
          };
          next = applyDamageToBoardCard(
            next,
            cont.sourceInstanceId,
            cont.amount,
            cont.sourceLabel,
            cont.actor,
            { bypassPuppetedPrompt: true }
          ).state;
          return next.pendingPrompt || next.replyChain.active
            ? next
            : drainResolutionQueue(next, cardCatalog);
        }

        // Legacy pre-commit cost prompts without side effects
        if (
          cont.kind === 'PLAY_FROM_HAND_DISCARD' ||
          cont.kind === 'PLAY_FROM_HAND_OBLITERATE' ||
          cont.kind === 'PLAY_FROM_HAND_BURY' ||
          cont.kind === 'PLAY_FROM_HAND_ABSORB' ||
          cont.kind === 'PLAY_FROM_HAND_MP' ||
          cont.kind === 'PLAY_FROM_HAND_CN' ||
          cont.kind === 'PLAY_FROM_HAND_POWER' ||
          cont.kind === 'KINGDOM_E_DISCARD_LEVEL' ||
          cont.kind === 'SORCERERS_GR_3MP_DRAW' ||
          cont.kind === 'ATTACH_MP_BATCH'
        ) {
          if (state.promptCancelSnapshot) {
            return {
              ...structuredClone(state.promptCancelSnapshot),
              history: state.history,
              pendingPrompt: null,
              promptCancelSnapshot: null,
              preActivationCancelMeta: null,
              lastError: null,
            };
          }
          return {
            ...state,
            pendingPrompt: null,
            promptCancelSnapshot: null,
            preActivationCancelMeta: null,
            lastError: null,
          };
        }
      }

      if (prompt.canCancel) {
        if (state.promptCancelSnapshot) {
          return {
            ...structuredClone(state.promptCancelSnapshot),
            history: state.history,
            pendingPrompt: null,
            promptCancelSnapshot: null,
            preActivationCancelMeta: null,
            lastError: null,
          };
        }
        return {
          ...state,
          pendingPrompt: null,
          promptCancelSnapshot: null,
          preActivationCancelMeta: null,
          lastError: null,
        };
      }

      return failAction(
        state,
        action.player,
        'This effect is already resolving — complete the prompt selection or use Undo in local play.'
      );
    }

    case 'RESOLVE_EFFECT_PROMPT': {
      const prompt = state.pendingPrompt;
      if (!prompt || prompt.kind === 'DISCARD_TO_HAND_LIMIT') {
        return failAction(state, action.player, 'No card effect prompt is currently active.');
      }
      if (action.player !== prompt.player) {
        return failAction(
          state,
          action.player,
          `Waiting on ${state.players[prompt.player].name} to respond to the effect prompt.`
        );
      }

      if (prompt.kind === 'SORCERERS_GS_CHOOSE_CARD') {
        const ids = Array.from(new Set(action.selectedTargetIds ?? []));
        if (ids.length !== 1) {
          return failAction(
            state,
            action.player,
            'Select exactly 1 card from your deck to keep in your starting hand.'
          );
        }
        const cand = prompt.candidates.find((c) => c.id === ids[0]);
        if (!cand || cand.ref.kind !== 'DECK_INDEX') {
          return failAction(state, action.player, 'Select a valid card from your deck.');
        }
        const p = state.players[action.player];
        const deckIdx = cand.ref.index;
        if (deckIdx < 0 || deckIdx >= p.deck.length) {
          return failAction(state, action.player, 'Selected deck card is no longer available.');
        }
        const chosenCard = applyLivingOnNonDrawHandEntry(
          { ...p.deck[deckIdx], isMpCard: false },
          p
        );
        const remainingDeck = p.deck.filter((_, i) => i !== deckIdx);
        const { shuffled, nextSeed } = shuffleCards(remainingDeck, state.rngSeed);

        const hasL4 = Object.values(p.loyalty).some((v) => v >= 4);
        const zalPenalty = p.usesZal && hasL4 ? 1 : 0;
        const drawAfter = Math.max(0, OPENING_HAND_SIZE - 1 - zalPenalty);

        let next: MatchState = {
          ...state,
          history: snapshotHistory(state),
          rngSeed: nextSeed,
          lastError: null,
          pendingPrompt: null,
          players: {
            ...state.players,
            [action.player]: {
              ...p,
              deck: shuffled,
              hand: [...p.hand, chosenCard],
              gsStartChoiceDone: true,
            },
          },
        };
        next = pushEvent(
          next,
          action.player,
          'EFFECT',
          `Sorcerers [L2] GS (Auto): ${p.name} kept ${chosenCard.name} in starting hand & shuffled deck.`
        );
        if (drawAfter > 0) {
          next = drawCardsForPlayer(
            next,
            action.player,
            drawAfter,
            zalPenalty > 0
              ? 'GS opening hand (Sorcerers L2 -1 & Zal L4 -1)'
              : 'GS opening hand (Sorcerers L2: 6 cards)'
          );
        }
        return advanceGsOpeningSetup(next);
      }

      const finalizeDrainedPrompt = (st: MatchState): MatchState =>
        st.stage === 'GS_USE' && !st.pendingPrompt && !st.replyChain.active
          ? advancePostMulliganGs(st, cardCatalog)
          : st;

      if (prompt.kind === 'CHOOSE_COST_CARDS') {
        const ids = Array.from(new Set(action.selectedTargetIds ?? []));
        if (ids.length < prompt.minTargets || ids.length > prompt.maxTargets) {
          return failAction(
            state,
            action.player,
            `Select exactly ${prompt.minTargets} card${prompt.minTargets > 1 ? 's' : ''} to pay this cost.`
          );
        }
        const candidateMap = new Map(prompt.candidates.map((c) => [c.id, c]));
        const selectedCands: PromptCandidate[] = [];
        for (const id of ids) {
          const cand = candidateMap.get(id);
          if (!cand) return failAction(state, action.player, `Invalid cost selection "${id}".`);
          selectedCands.push(cand);
        }

        const cleared: MatchState = {
          ...state,
          pendingPrompt: null,
          promptCancelSnapshot: null,
          preActivationCancelMeta: null,
          lastError: null,
        };
        const cont = prompt.continuation;
        if (cont.kind === 'COMMIT_STACK_PLAY_COST') {
          const updatedAccumulated: PreselectedPlayCosts = { ...cont.accumulated };
          switch (cont.step) {
            case 'CN':
              updatedAccumulated.cnCostSources = ids;
              break;
            case 'DISCARD':
              updatedAccumulated.discardCostIndices = selectedCands
                .map((c) => (c.ref.kind === 'HAND_INDEX' ? c.ref.index : -1))
                .filter((i) => i >= 0);
              break;
            case 'OBLITERATE':
              updatedAccumulated.obliterateCostIndices = selectedCands
                .map((c) => (c.ref.kind === 'HAND_INDEX' ? c.ref.index : -1))
                .filter((i) => i >= 0);
              break;
            case 'BURY':
              updatedAccumulated.buryCostIndices = selectedCands
                .map((c) => (c.ref.kind === 'HAND_INDEX' ? c.ref.index : -1))
                .filter((i) => i >= 0);
              break;
            case 'ABSORB': {
              const pickedIds = selectedCands
                .map((c) => (c.ref.kind === 'BOARD_CARD' ? c.ref.instanceId : ''))
                .filter((id) => id.length > 0);
              updatedAccumulated.absorbTargetInstanceIds = [
                ...(cont.accumulated.absorbTargetInstanceIds ?? []),
                ...pickedIds,
              ];
              break;
            }
            case 'MP':
              updatedAccumulated.mpCostSources = ids;
              break;
            case 'MACHINE_POWER':
              updatedAccumulated.machinePowerSources = ids;
              break;
          }
          const withHistory: MatchState = { ...cleared, history: snapshotHistory(state) };
          const afterCost = continueStackPlayCostResolution(
            withHistory,
            cont.stackItem,
            updatedAccumulated,
            cardCatalog
          );
          return finalizeDrainedPrompt(
            afterCost.pendingPrompt || afterCost.replyChain.active
              ? afterCost
              : drainResolutionQueue(afterCost, cardCatalog)
          );
        }
        if (cont.kind === 'KINGDOM_E_DISCARD_LEVEL') {
          const ref = selectedCands[0]?.ref;
          if (!ref || ref.kind !== 'HAND_INDEX') return cleared;
          return dispatchMatchAction(
            cleared,
            {
              type: 'ACTIVATE_FACTION_RULE',
              player: action.player,
              ruleId: 'KINGDOM_E_DISCARD_LEVEL',
              discardHandIndex: ref.index,
            },
            cardCatalog
          );
        }
        if (cont.kind === 'SORCERERS_GR_3MP_DRAW') {
          return dispatchMatchAction(
            cleared,
            {
              type: 'ACTIVATE_FACTION_RULE',
              player: action.player,
              ruleId: 'SORCERERS_GR_DISCARD_3MP_DRAW_1',
              mpCostSources: ids,
            },
            cardCatalog
          );
        }
        if (cont.kind === 'PLAY_FROM_HAND_DISCARD') {
          const indices = selectedCands
            .map((c) => (c.ref.kind === 'HAND_INDEX' ? c.ref.index : -1))
            .filter((i) => i >= 0);
          return dispatchMatchAction(
            cleared,
            { ...cont.action, discardCostIndices: indices },
            cardCatalog
          );
        }
        if (cont.kind === 'PLAY_FROM_HAND_OBLITERATE') {
          const indices = selectedCands
            .map((c) => (c.ref.kind === 'HAND_INDEX' ? c.ref.index : -1))
            .filter((i) => i >= 0);
          return dispatchMatchAction(
            cleared,
            { ...cont.action, obliterateCostIndices: indices },
            cardCatalog
          );
        }
        if (cont.kind === 'PLAY_FROM_HAND_MP') {
          return dispatchMatchAction(
            cleared,
            { ...cont.action, mpCostSources: ids },
            cardCatalog
          );
        }
        if (cont.kind === 'PLAY_FROM_HAND_BURY') {
          const indices = selectedCands
            .map((c) => (c.ref.kind === 'HAND_INDEX' ? c.ref.index : -1))
            .filter((i) => i >= 0);
          return dispatchMatchAction(
            cleared,
            { ...cont.action, buryCostIndices: indices },
            cardCatalog
          );
        }
        if (cont.kind === 'PLAY_FROM_HAND_ABSORB') {
          const instanceIds = selectedCands
            .map((c) => (c.ref.kind === 'BOARD_CARD' ? c.ref.instanceId : ''))
            .filter((id) => id.length > 0);
          return dispatchMatchAction(
            cleared,
            { ...cont.action, absorbTargetInstanceIds: instanceIds },
            cardCatalog
          );
        }
        if (cont.kind === 'PLAY_FROM_HAND_CN') {
          return dispatchMatchAction(
            cleared,
            { ...cont.action, cnCostSources: ids },
            cardCatalog
          );
        }
        if (cont.kind === 'PLAY_FROM_HAND_POWER') {
          return dispatchMatchAction(
            cleared,
            { ...cont.action, machinePowerSources: ids },
            cardCatalog
          );
        }
        if (cont.kind === 'FACTION_CUSTOM') {
          const handler = getCustomOpHandler(cont.handlerId);
          if (handler?.completeCost) {
            const withHistory: MatchState = { ...cleared, history: snapshotHistory(state) };
            const afterCustom = withEffectScope(
              withHistory,
              cont.context.sourceInstanceId ?? cont.sourceInstanceId,
              undefined,
              (scoped) =>
                handler.completeCost!({
                  state: scoped,
                  continuation: cont,
                  selectedIds: ids,
                  candidates: prompt.candidates,
                  api: getEngineOpsApi(),
                  cardCatalog,
                })
            );
            return finalizeDrainedPrompt(
              afterCustom.pendingPrompt || afterCustom.replyChain.active
                ? afterCustom
                : drainResolutionQueue(afterCustom, cardCatalog)
            );
          }
          return finalizeDrainedPrompt(cleared);
        }
        if (cont.kind === 'DRAIN_SOURCES') {
          const withHistory: MatchState = { ...cleared, history: snapshotHistory(state) };
          const afterDrain = withEffectScope(
            withHistory,
            cont.context.sourceInstanceId ?? cont.sourceInstanceId,
            undefined,
            (scoped) =>
              completeDrainSourcesContinuation(
                scoped,
                cont,
                ids,
                prompt.candidates,
                cardCatalog
              )
          );
          return finalizeDrainedPrompt(
            afterDrain.pendingPrompt || afterDrain.replyChain.active
              ? afterDrain
              : drainResolutionQueue(afterDrain, cardCatalog)
          );
        }
        if (cont.kind === 'ATTACH_MP_BATCH') {
          const indices = selectedCands
            .map((c) => (c.ref.kind === 'HAND_INDEX' ? c.ref.index : -1))
            .filter((i) => i >= 0);
          return dispatchMatchAction(
            cleared,
            {
              type: 'ATTACH_MP_BATCH',
              player: action.player,
              handIndices: indices,
              targetInstanceId: cont.targetInstanceId,
            },
            cardCatalog
          );
        }
        if (cont.kind === 'MIMIC_ATTACH_MP') {
          const indices = selectedCands
            .map((c) => (c.ref.kind === 'HAND_INDEX' ? c.ref.index : -1))
            .filter((i) => i >= 0);
          const withHistory: MatchState = { ...cleared, history: snapshotHistory(state) };
          const transformed = completeMimicTransform(
            withHistory,
            cont.sourceInstanceId,
            cont.targetInstanceId,
            indices
          );
          return transformed.pendingPrompt || transformed.replyChain.active
            ? transformed
            : drainResolutionQueue(transformed, cardCatalog);
        }
        if (cont.kind === 'PUPPETED_DISCARD_X') {
          const indices = selectedCands
            .map((c) => (c.ref.kind === 'HAND_INDEX' ? c.ref.index : -1))
            .filter((i) => i >= 0);
          const withHistory: MatchState = { ...cleared, history: snapshotHistory(state) };
          const prevented = completePuppetedGolemDiscard(
            withHistory,
            cont.sourceInstanceId,
            cont.amount,
            cont.sourceLabel,
            indices
          );
          return prevented.pendingPrompt || prevented.replyChain.active
            ? prevented
            : drainResolutionQueue(prevented, cardCatalog);
        }
        if (cont.kind === 'RECKLESS_OBLITERATE_MP') {
          const withHistory: MatchState = { ...cleared, history: snapshotHistory(state) };
          const nextAfterOb = completeRecklessCasterObliterate(
            withHistory,
            cont.sourceInstanceId,
            selectedCands.map((c) => c.ref)
          );
          return nextAfterOb.pendingPrompt || nextAfterOb.replyChain.active
            ? nextAfterOb
            : drainResolutionQueue(nextAfterOb, cardCatalog);
        }
        return cleared;
      }

      if (prompt.kind === 'CHOOSE_OPTION') {
        const idx = action.selectedOptionIndex ?? -1;
        if (idx < 0 || idx >= prompt.options.length) {
          return failAction(state, action.player, 'Select a valid option.');
        }
        const chosen = prompt.options[idx];
        const cleared: MatchState = {
          ...state,
          history: snapshotHistory(state),
          lastError: null,
          pendingPrompt: null,
          promptCancelSnapshot: null,
          preActivationCancelMeta: null,
        };
        const logged = pushEvent(
          cleared,
          action.player,
          'EFFECT',
          `${prompt.context.sourceCard.name}: chose "${chosen.label}".`,
          prompt.context.sourceInstanceId
            ? { sourceInstanceId: prompt.context.sourceInstanceId }
            : undefined
        );
        const afterOps = runEffectOps(
          logged,
          [...chosen.ops, ...prompt.remainingOps],
          prompt.context,
          cardCatalog
        );
        return finalizeDrainedPrompt(
          afterOps.pendingPrompt || afterOps.replyChain.active
            ? afterOps
            : drainResolutionQueue(afterOps, cardCatalog)
        );
      }

      // CHOOSE_TARGETS
      const ids = Array.from(new Set(action.selectedTargetIds ?? []));
      if (ids.length < prompt.minTargets || ids.length > prompt.maxTargets) {
        return failAction(
          state,
          action.player,
          prompt.minTargets === prompt.maxTargets
            ? `Select exactly ${prompt.minTargets} target${prompt.minTargets > 1 ? 's' : ''}.`
            : `Select between ${prompt.minTargets} and ${prompt.maxTargets} targets.`
        );
      }

      const candidateMap = new Map(prompt.candidates.map((c) => [c.id, c]));
      const refs: TargetRef[] = [];
      for (const id of ids) {
        const cand = candidateMap.get(id);
        if (!cand) return failAction(state, action.player, `Invalid target selection "${id}".`);
        refs.push(cand.ref);
      }

      const cleared: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        pendingPrompt: null,
        promptCancelSnapshot: null,
        preActivationCancelMeta: null,
      };

      if (refs.length === 0 && prompt.activeOp.op !== 'SHELTER_TARGETS') {
        const chainGroup =
          'optionalChainGroup' in prompt.activeOp ? prompt.activeOp.optionalChainGroup : undefined;
        let nextRemainingOps = prompt.remainingOps;
        if (chainGroup) {
          let skipCount = 0;
          while (skipCount < nextRemainingOps.length) {
            const candidateOp = nextRemainingOps[skipCount];
            if ('optionalChainGroup' in candidateOp && candidateOp.optionalChainGroup === chainGroup) {
              skipCount += 1;
            } else {
              break;
            }
          }
          nextRemainingOps = nextRemainingOps.slice(skipCount);
        }
        const skippedState = pushEvent(
          cleared,
          action.player,
          'EFFECT',
          `${prompt.context.sourceCard.name}: skipped optional target.`
        );
        const afterSkip = runEffectOps(skippedState, nextRemainingOps, prompt.context, cardCatalog);
        return finalizeDrainedPrompt(
          afterSkip.pendingPrompt || afterSkip.replyChain.active
            ? afterSkip
            : drainResolutionQueue(afterSkip, cardCatalog)
        );
      }

      // Check onTargetedByEffect intercept hooks (e.g. Noble -1 LV redirect)
      const intercepted = checkTargetInterceptHooks(
        cleared,
        prompt.activeOp,
        refs,
        prompt.remainingOps,
        prompt.context,
        prompt.candidates
      );
      if (intercepted) {
        return intercepted;
      }
      const pickedBoardIds =
        'excludePreviouslyTargeted' in prompt.activeOp && prompt.activeOp.excludePreviouslyTargeted
          ? refs
              .filter((r): r is { kind: 'BOARD_CARD'; instanceId: string } => r.kind === 'BOARD_CARD')
              .map((r) => r.instanceId)
          : [];
      const nextContext =
        pickedBoardIds.length > 0
          ? {
              ...prompt.context,
              excludedTargetInstanceIds: [
                ...(prompt.context.excludedTargetInstanceIds ?? []),
                ...pickedBoardIds,
              ],
            }
          : prompt.context;
      const allSelectedBoardIds = refs
        .filter((r): r is { kind: 'BOARD_CARD'; instanceId: string } => r.kind === 'BOARD_CARD')
        .map((r) => r.instanceId);
      const outerQueueIds = new Set(cleared.resolutionQueue.map((q) => q.id));
      const applied = withEffectScope(
        cleared,
        nextContext.sourceInstanceId,
        allSelectedBoardIds.length > 0 ? allSelectedBoardIds : undefined,
        (scoped) => applyTargetedEffectOp(scoped, prompt.activeOp, refs, nextContext, cardCatalog)
      );
      if (applied.pendingPrompt || (!state.replyChain.active && applied.replyChain.active)) {
        if (prompt.remainingOps.length > 0) {
          const innerItems = applied.resolutionQueue.filter((q) => !outerQueueIds.has(q.id));
          const outerItems = applied.resolutionQueue.filter((q) => outerQueueIds.has(q.id));
          const continuationItem: StackItem = {
            kind: 'ACTIVATE_CARD_EFFECT',
            id: `cont-${applied.nextEventSeq}`,
            actor: nextContext.actor,
            sourceCard: nextContext.sourceCard,
            sourceInstanceId: nextContext.sourceInstanceId,
            abilityId: 'continuation',
            label: `${nextContext.sourceCard.name} (continued)`,
            spd: 0,
            ops: prompt.remainingOps,
            isActivatable: nextContext.isActivatable,
            isOuterContinuation: true,
          };
          return {
            ...applied,
            nextEventSeq: applied.nextEventSeq + 1,
            resolutionQueue: [...innerItems, continuationItem, ...outerItems],
          };
        }
        return applied;
      }
      const afterOps = runEffectOps(applied, prompt.remainingOps, nextContext, cardCatalog);
      const drained =
        afterOps.pendingPrompt || afterOps.replyChain.active
          ? afterOps
          : drainResolutionQueue(afterOps, cardCatalog);
      return finalizeDrainedPrompt(drained);
    }

    case 'DECLARE_ATTACK': {
      const legality = getAttackLegality(
        state,
        action.player,
        action.attackerInstanceId,
        action.targetPlayer,
        action.targetInstanceId
      );
      if (!legality.legal) {
        return failAction(state, action.player, legality.reason ?? 'Attack is not legal.');
      }

      if (state.replyChain.active && state.players[action.player].replyLockedForChain) {
        return failAction(
          state,
          action.player,
          'You are locked out from further Replies in this Reply Chain.'
        );
      }

      const foundAttacker = findBoardInstance(state, action.attackerInstanceId)!;
      const spd = getEffectiveSpdInState(
        state,
        foundAttacker.instance.card,
        action.player,
        foundAttacker.instance
      );
      const speedCheck = canReplyWithSpeed(state, spd);
      if (!speedCheck.legal) {
        return failAction(state, action.player, speedCheck.reason ?? 'Speed Floor violation.');
      }

      // Check onTargetedByAttack & onAllyTargetedByAttack hooks on defenders
      if (action.targetInstanceId !== null) {
        const foundTarget = findBoardInstance(state, action.targetInstanceId);
        if (foundTarget) {
          for (const h of getEffectiveHooksForInstance(foundTarget.instance)) {
            if (h.onTargetedByAttack) {
              const otherLegal = collectLegalAttackTargets(
                state,
                action.player,
                action.attackerInstanceId,
                action.targetInstanceId,
                { fromEffect: true }
              );
              const intercepted = h.onTargetedByAttack({
                state: { ...state, history: snapshotHistory(state), lastError: null },
                self: foundTarget.instance,
                owner: foundTarget.instance.controller,
                attackerInstanceId: action.attackerInstanceId,
                attackerOwner: action.player,
                hasOtherLegalTarget: otherLegal.length > 0,
              });
              if (intercepted) return intercepted;
            }
          }
          const defenderController = foundTarget.instance.controller;
          const allAllyCards = [
            ...state.players.P1.frontSlots,
            ...state.players.P1.backSlots,
            ...state.players.P2.frontSlots,
            ...state.players.P2.backSlots,
          ].filter(
            (b): b is NonNullable<typeof b> =>
              b !== null && b.controller === defenderController && !isBoardCardInactive(b)
          );
          for (const ally of allAllyCards) {
            if (ally.instanceId === foundTarget.instance.instanceId) continue;
            for (const h of getEffectiveHooksForInstance(ally)) {
              if (h.onAllyTargetedByAttack) {
                const intercepted = h.onAllyTargetedByAttack({
                  state: { ...state, history: snapshotHistory(state), lastError: null },
                  self: ally,
                  owner: defenderController,
                  targetInst: foundTarget.instance,
                  attackerInstanceId: action.attackerInstanceId,
                  attackerOwner: action.player,
                  api: getEngineOpsApi(),
                });
                if (intercepted) return intercepted;
              }
            }
          }
        }
      }

      const targetName =
        action.targetInstanceId === null
          ? state.players[action.targetPlayer].name
          : findBoardInstance(state, action.targetInstanceId)?.instance.card.name ?? 'Target';

      const newFloor = state.replyChain.active
        ? Math.max(state.replyChain.speedFloor, spd)
        : spd;

      const actorState = state.players[action.player];
      const boardOwnerState = state.players[foundAttacker.playerId];
      const boardOwnerSlots =
        foundAttacker.row === 'front' ? [...boardOwnerState.frontSlots] : [...boardOwnerState.backSlots];
      const wasAttackerExhausted = foundAttacker.instance.exhausted;
      boardOwnerSlots[foundAttacker.slotIndex] = { ...foundAttacker.instance, exhausted: true };

      const stackItem: StackItem = {
        kind: 'DECLARE_ATTACK',
        id: `stack-${state.nextEventSeq}`,
        actor: action.player,
        attackerInstanceId: action.attackerInstanceId,
        attackerName: foundAttacker.instance.card.name,
        targetPlayer: action.targetPlayer,
        targetInstanceId: action.targetInstanceId,
        targetName,
        spd,
      };

      const nextOptUsed =
        foundAttacker.row === 'back'
          ? { ...actorState.optUsed, CHRONITES_L2_PAST_ATTACK: (actorState.optUsed['CHRONITES_L2_PAST_ATTACK'] ?? 0) + 1 }
          : actorState.optUsed;

      let withExhausted: MatchState = {
        ...state,
        history: snapshotHistory(state),
        players: {
          ...state.players,
          [foundAttacker.playerId]: {
            ...boardOwnerState,
            frontSlots: foundAttacker.row === 'front' ? boardOwnerSlots : boardOwnerState.frontSlots,
            backSlots: foundAttacker.row === 'back' ? boardOwnerSlots : boardOwnerState.backSlots,
            ...(foundAttacker.playerId === action.player ? { optUsed: nextOptUsed } : {}),
          },
          ...(foundAttacker.playerId !== action.player
            ? {
                [action.player]: {
                  ...actorState,
                  optUsed: nextOptUsed,
                },
              }
            : {}),
        },
      };
      if (!wasAttackerExhausted) {
        withExhausted = notifyCardExhausted(withExhausted, action.attackerInstanceId, getEngineOpsApi());
      }

      const next = pushStackItem(withExhausted, action.player, stackItem, newFloor);
      return pushEvent(
        next,
        action.player,
        'COMBAT',
        `[Step 1] ${actorState.name} exhausted ${foundAttacker.instance.card.name} to attack ${targetName} (SPD ${spd}, Speed Floor ${newFloor}). ${next.players[next.priorityPlayer].name} has Reply priority.`
      );
    }

    case 'ACTIVATE_FACTION_RULE': {
      const isGsUseRule =
        (action.ruleId === 'CHRONITES_L4_GS_SET_ASIDE' ||
          action.ruleId === 'ARENA_L1_GS_SIDELINE') &&
        state.stage === 'GS_USE';
      if (state.stage !== 'ACTIVE' && !isGsUseRule) {
        return failAction(state, action.player, 'Faction rules can only be activated during an active match.');
      }
      if (state.pendingPrompt) {
        return failAction(state, action.player, 'Resolve the pending prompt first.');
      }
      if (state.replyChain.active) {
        return failAction(
          state,
          action.player,
          'Faction (Use) rules cannot be activated during an active Reply Chain.'
        );
      }
      if (!isGsUseRule && action.player !== state.activePlayer) {
        return failAction(
          state,
          action.player,
          'Faction phase (Use) rules can only be activated during your own turn.'
        );
      }

      const actor = state.players[action.player];
      const usedCount = actor.optUsed[action.ruleId] ?? 0;
      const preFactionRuleSnap = captureCancelSnapshot(state);
      let workingState: MatchState = { ...state, history: snapshotHistory(state) };
      let label = '';

      switch (action.ruleId) {
        case 'KINGDOM_S_LEVEL_UP': {
          if (state.phase !== 'S') {
            return failAction(state, action.player, 'Kingdom L2 S (Use) is only legal during Start (S) phase.');
          }
          if (!hasFactionAccess(actor, 'Kingdom', 2, 'KINGDOM_S_LEVEL_UP', state)) {
            return failAction(state, action.player, 'Requires Kingdom Loyalty 2+.');
          }
          if (usedCount >= 1) {
            return failAction(state, action.player, 'Kingdom L2 S (Use) is Once Per Turn (OPT).');
          }
          workingState = {
            ...workingState,
            players: {
              ...workingState.players,
              [action.player]: { ...actor, optUsed: { ...actor.optUsed, [action.ruleId]: usedCount + 1 } },
            },
          };
          label = 'Kingdom L2 S (Use): +1 LV (skip Draw & Battles)';
          break;
        }
        case 'KINGDOM_E_DISCARD_LEVEL': {
          if (state.phase !== 'E') {
            return failAction(state, action.player, 'Kingdom E (Use) is only legal during End (E) phase.');
          }
          if (!hasFactionAccess(actor, 'Kingdom', 0, 'KINGDOM_E_DISCARD_LEVEL', state)) {
            return failAction(state, action.player, 'Requires Kingdom access (LR0+).');
          }
          if (actor.kingdomLeveledThisTurn) {
            return failAction(state, action.player, 'You already increased your Kingdom LV this turn.');
          }
          if (usedCount >= 1) {
            return failAction(state, action.player, 'Kingdom E (Use) is Once Per Turn (OPT).');
          }
          if (action.discardHandIndex === undefined) {
            const eligibleIndices: number[] = [];
            actor.hand.forEach((c, i) => {
              if (
                !c.isMpCard &&
                c.faction === 'Kingdom' &&
                (parseKingdomLevelCost(c.cost) ?? 0) >= actor.resources.kingdomLv
              ) {
                eligibleIndices.push(i);
              }
            });
            if (eligibleIndices.length === 0) {
              return failAction(
                state,
                action.player,
                `Requires discarding a Kingdom card with LV >= ${actor.resources.kingdomLv} from hand.`
              );
            }
            return {
              ...state,
              lastError: null,
              promptCancelSnapshot: preFactionRuleSnap,
              pendingPrompt: {
                kind: 'CHOOSE_COST_CARDS',
                player: action.player,
                title: `Kingdom E (Use) — Choose Card to Discard for LV ${actor.resources.kingdomLv} → ${actor.resources.kingdomLv + 1}`,
                description: `Choose which Kingdom card (LV >= ${actor.resources.kingdomLv}) to discard from your hand to raise your Kingdom LV by +1.`,
                minTargets: 1,
                maxTargets: 1,
                candidates: buildHandCostCandidates(actor, eligibleIndices, 'cost-hand'),
                continuation: { kind: 'KINGDOM_E_DISCARD_LEVEL' },
                canCancel: true,
              },
            };
          }
          const idx = action.discardHandIndex;
          if (idx < 0 || idx >= actor.hand.length) {
            return failAction(
              state,
              action.player,
              `Requires discarding a Kingdom card with LV >= ${actor.resources.kingdomLv} from hand.`
            );
          }
          const card = actor.hand[idx];
          const cardLv =
            !card.isMpCard && card.faction === 'Kingdom' ? parseKingdomLevelCost(card.cost) ?? 0 : 0;
          if (cardLv < actor.resources.kingdomLv) {
            return failAction(
              state,
              action.player,
              `${card.name} does not have LV >= ${actor.resources.kingdomLv}.`
            );
          }
          workingState = {
            ...workingState,
            players: {
              ...workingState.players,
              [action.player]: {
                ...actor,
                hand: actor.hand.filter((_, i) => i !== idx),
                optUsed: { ...actor.optUsed, [action.ruleId]: usedCount + 1 },
              },
            },
          };
          workingState = sendCardToDiscard(workingState, action.player, card, { fromHand: true });
          label = `Kingdom E (Use): Discard ${card.name} → +1 LV`;
          break;
        }
        case 'SORCERERS_GR_DISCARD_3MP_DRAW_1': {
          if (state.phase !== 'G' && state.phase !== 'R') {
            return failAction(state, action.player, 'Sorcerers G/R (Use) is only legal during Group or Regroup.');
          }
          if (!hasFactionAccess(actor, 'Sorcerers', 1, 'SORCERERS_GR_DISCARD_3MP_DRAW_1', state)) {
            return failAction(state, action.player, 'Requires Sorcerers Loyalty 1+.');
          }
          const repeatable = hasFactionAccess(actor, 'Sorcerers', 3, undefined, state);
          if (!repeatable && usedCount >= 1) {
            return failAction(
              state,
              action.player,
              'Sorcerers 3 MP → Draw 1 is OPT (becomes Repeatable at Sorcerers L3).'
            );
          }
          const mpCandidates = collectMpCostCandidates(actor, undefined, { includeReserve: true });
          if (mpCandidates.length < 3) {
            return failAction(
              state,
              action.player,
              'Requires 3 MP (Hand MP or Mana Battery HP) to draw 1 card.'
            );
          }
          let chosenMpIds: string[];
          if (action.mpCostSources) {
            const parsedMp = parseMpCostSourceIds(action.mpCostSources, mpCandidates);
            if (!parsedMp.valid || action.mpCostSources.length !== 3) {
              return failAction(
                state,
                action.player,
                'Select exactly 3 valid MP sources (Hand MP or Mana Battery HP) to draw 1 card.'
              );
            }
            chosenMpIds = action.mpCostSources;
          } else if (shouldPromptMpPayment(mpCandidates, 3)) {
            return {
              ...state,
              lastError: null,
              promptCancelSnapshot: preFactionRuleSnap,
              pendingPrompt: {
                kind: 'CHOOSE_COST_CARDS',
                player: action.player,
                title: 'Sorcerers G/R (Use) — Choose 3 MP to Draw 1',
                description: 'Choose which 3 MP (Hand MP or Mana Battery HP) to spend to draw 1 card.',
                minTargets: 3,
                maxTargets: 3,
                candidates: mpCandidates,
                continuation: { kind: 'SORCERERS_GR_3MP_DRAW' },
                canCancel: true,
              },
            };
          } else {
            chosenMpIds = mpCandidates.slice(0, 3).map((c) => c.id);
          }

          const parsedSpend = parseMpCostSourceIds(chosenMpIds, mpCandidates);
          const handRemoveSet = new Set(parsedSpend.handIndices);
          const spentHandCards = parsedSpend.handIndices.map((i) => actor.hand[i]);
          workingState = {
            ...workingState,
            players: {
              ...workingState.players,
              [action.player]: {
                ...actor,
                hand: actor.hand.filter((_, i) => !handRemoveSet.has(i)),
                optUsed: { ...actor.optUsed, [action.ruleId]: usedCount + 1 },
              },
            },
          };
          for (const mc of spentHandCards) {
            workingState = sendCardToDiscard(workingState, action.player, mc, {
              forceMp: true,
              fromHand: true,
            });
          }
          const nonHand = applyNonHandMpSpend(
            workingState,
            action.player,
            parsedSpend.poolCount,
            parsedSpend.reserveSpend,
            getEngineOpsApi()
          );
          workingState = nonHand.state;
          const spendNote = formatMpSpendNote(
            spentHandCards.length,
            nonHand.paidPool,
            nonHand.paidReserve
          );
          label = `Sorcerers G/R (Use): Discard 3 MP (${spendNote}) → Draw 1`;
          break;
        }
        case 'MACHINES_S_GENERATE': {
          if (state.phase !== 'S') {
            return failAction(state, action.player, 'Machines S (Use) is only legal during Start (S) phase.');
          }
          if (!hasFactionAccess(actor, 'Machines', 0, 'MACHINES_S_GENERATE', state)) {
            return failAction(state, action.player, 'Requires Machines access (LR0+).');
          }
          if (usedCount >= 1) {
            return failAction(state, action.player, 'Machines S (Use) is Once Per Turn (OPT).');
          }
          workingState = {
            ...workingState,
            players: {
              ...workingState.players,
              [action.player]: { ...actor, optUsed: { ...actor.optUsed, [action.ruleId]: usedCount + 1 } },
            },
          };
          label = 'Machines S (Use): +1 Material & +4 Power';
          break;
        }
        case 'ARENA_D_SIDELINE': {
          if (state.phase !== 'D') {
            return failAction(state, action.player, 'Arena D (Use) is only legal during Draw (D) phase.');
          }
          if (!hasFactionAccess(actor, 'Arena', 0, 'ARENA_D_SIDELINE', state)) {
            return failAction(state, action.player, 'Requires Arena access (LR0+).');
          }
          const dUses =
            (actor.optUsed['ARENA_D_SIDELINE'] ?? 0) + (actor.optUsed['ARENA_D_HEADLINE'] ?? 0);
          if (dUses >= 1) {
            return failAction(state, action.player, 'Arena D (Use) Sideline/Headline is Once Per Turn (OPT).');
          }
          const hasHandOrFront =
            actor.hand.length > 0 || actor.frontSlots.some((s) => s !== null);
          if (!hasHandOrFront) {
            return failAction(state, action.player, 'No card in hand or Front to Sideline.');
          }
          workingState = {
            ...workingState,
            players: {
              ...workingState.players,
              [action.player]: {
                ...actor,
                optUsed: { ...actor.optUsed, [action.ruleId]: usedCount + 1 },
              },
            },
          };
          label = 'Arena D (Use): Sideline 1 (unexhausted)';
          break;
        }
        case 'ARENA_D_HEADLINE': {
          if (state.phase !== 'D') {
            return failAction(state, action.player, 'Arena L2 D (Use) is only legal during Draw (D) phase.');
          }
          if (!hasFactionAccess(actor, 'Arena', 2, 'ARENA_D_HEADLINE', state)) {
            return failAction(state, action.player, 'Requires Arena Loyalty 2+ to Headline in Draw phase.');
          }
          const dUses =
            (actor.optUsed['ARENA_D_SIDELINE'] ?? 0) + (actor.optUsed['ARENA_D_HEADLINE'] ?? 0);
          if (dUses >= 1) {
            return failAction(state, action.player, 'Arena D (Use) Sideline/Headline is Once Per Turn (OPT).');
          }
          const hasAffordableHeadline = actor.backSlots.some(
            (s) => s !== null && canPayHeadlineCrowdMemberCost(state, action.player, s).legal
          );
          if (!hasAffordableHeadline) {
            return failAction(
              state,
              action.player,
              'No affordable Back card available to Headline (Headlined Crowd Members require paying their cost).'
            );
          }
          workingState = {
            ...workingState,
            players: {
              ...workingState.players,
              [action.player]: {
                ...actor,
                optUsed: { ...actor.optUsed, [action.ruleId]: usedCount + 1 },
              },
            },
          };
          label = 'Arena L2 D (Use): Headline 1 from Back (unexhausted)';
          break;
        }
        case 'ARENA_GR_BOOS_TO_CHEER':
        case 'ARENA_GR_CHEERS_TO_BOO': {
          if (state.phase !== 'G' && state.phase !== 'R') {
            return failAction(state, action.player, 'Arena G/R (Use) is only legal during Group or Regroup.');
          }
          if (!hasFactionAccess(actor, 'Arena', 0, action.ruleId, state)) {
            return failAction(state, action.player, 'Requires Arena access (LR0+).');
          }
          const maxUses = hasFactionAccess(actor, 'Arena', 2, undefined, state) ? 2 : 1;
          const totalConversions =
            (actor.optUsed['ARENA_GR_BOOS_TO_CHEER'] ?? 0) +
            (actor.optUsed['ARENA_GR_CHEERS_TO_BOO'] ?? 0);
          if (totalConversions >= maxUses) {
            return failAction(state, action.player, `Arena G/R conversion limit reached (${maxUses}/turn).`);
          }
          const isBoosToCheer = action.ruleId === 'ARENA_GR_BOOS_TO_CHEER';
          if (isBoosToCheer ? actor.resources.arenaBoos < 2 : actor.resources.arenaCheers < 2) {
            return failAction(
              state,
              action.player,
              isBoosToCheer
                ? 'Requires 2 Boos to convert into 1 Cheer.'
                : 'Requires 2 Cheers to convert into 1 Boo.'
            );
          }
          workingState = {
            ...workingState,
            players: {
              ...workingState.players,
              [action.player]: {
                ...actor,
                resources: isBoosToCheer
                  ? { ...actor.resources, arenaBoos: actor.resources.arenaBoos - 2 }
                  : { ...actor.resources, arenaCheers: actor.resources.arenaCheers - 2 },
                optUsed: { ...actor.optUsed, [action.ruleId]: usedCount + 1 },
              },
            },
          };
          label = isBoosToCheer
            ? 'Arena G/R (Use): 2 Boos → +1 Cheer'
            : 'Arena G/R (Use): 2 Cheers → +1 Boo';
          break;
        }
        case 'ARENA_L1_GS_SIDELINE': {
          if (state.stage !== 'GS_USE') {
            return failAction(state, action.player, 'Arena [L1] GS (Use) is only available during the post-Mulligan GS (Use) window.');
          }
          if (action.player !== state.priorityPlayer) {
            return failAction(state, action.player, `Waiting on ${state.players[state.priorityPlayer].name} for GS (Use).`);
          }
          if (!hasFactionAccess(actor, 'Arena', 1, 'ARENA_L1_GS_SIDELINE', state)) {
            return failAction(state, action.player, 'Requires Arena L1+.');
          }
          if ((actor.optUsed['ARENA_L1_GS_SIDELINE'] ?? 0) >= 1) {
            return failAction(state, action.player, 'Arena [L1] GS (Use) has already been used.');
          }
          if (actor.deck.length === 0 && actor.hand.length === 0) {
            return failAction(state, action.player, 'No cards in deck or hand to Draw & Sideline.');
          }
          workingState = {
            ...workingState,
            players: {
              ...workingState.players,
              [action.player]: {
                ...actor,
                optUsed: { ...actor.optUsed, ARENA_L1_GS_SIDELINE: 1 },
              },
            },
          };
          label = 'Arena [L1] GS (Use): Draw 1, then Sideline 1 from hand';
          break;
        }
        case 'CHRONITES_L4_GS_SET_ASIDE': {
          const res = validateChronitesFactionRule(workingState, action);
          if (res.error) return failAction(state, action.player, res.error);
          workingState = res.state;
          label = res.label;
          break;
        }
        case 'MACHINES_D_RECYCLE':
        case 'MACHINES_G_EXHAUST_FOR_POWER':
        case 'MACHINES_R_DISCHARGE_SPELL':
        case 'MACHINES_E_DISCARD_DRONE': {
          const res = validateMachinesFactionRule(workingState, action);
          if (res.error) return failAction(state, action.player, res.error);
          workingState = res.state;
          label = res.label;
          break;
        }
        case 'GENE_GR_HAND_TO_HUSK':
        case 'GENE_GR_ABSORB_BOARD':
        case 'GENE_L3_MOVE_ANY': {
          const res = validateGeneHuntersFactionRule(workingState, action);
          if (res.error) return failAction(state, action.player, res.error);
          workingState = res.state;
          label = res.label;
          break;
        }
        case 'SORCERERS_GR_HAND_TO_MP':
        case 'SORCERERS_GR_FIELD_TO_MP':
        case 'SORCERERS_GR_ATTACH_MP':
        case 'CHRONITES_C_PAST_ATTACK': {
          return failAction(
            state,
            action.player,
            `Use the dedicated board/hand/combat action to activate ${action.ruleId}.`
          );
        }
      }

      const stackItem: StackItem = {
        kind: 'ACTIVATE_FACTION_RULE',
        id: `stack-${state.nextEventSeq}`,
        actor: action.player,
        ruleId: action.ruleId,
        label,
        spd: 0,
      };
      let next = pushEvent(
        { ...workingState, lastError: null },
        action.player,
        'PLAY',
        `${actor.name} activated ${label}.`
      );
      next = resolveSingleStackItem(next, stackItem, cardCatalog);
      if (next.pendingPrompt) {
        const noHiddenInfoRevealed =
          next.rngSeed === state.rngSeed &&
          next.players.P1.deck.length === state.players.P1.deck.length &&
          next.players.P2.deck.length === state.players.P2.deck.length;
        if (noHiddenInfoRevealed) {
          next = {
            ...next,
            promptCancelSnapshot: preFactionRuleSnap,
            pendingPrompt: {
              ...next.pendingPrompt,
              canCancel: true,
            },
          };
        }
      } else if (!next.replyChain.active) {
        next = drainResolutionQueue(next, cardCatalog);
      }
      if (next.stage === 'GS_USE' && !next.pendingPrompt && !next.replyChain.active) {
        return advancePostMulliganGs(next, cardCatalog);
      }
      return next;
    }

    case 'RESOLVE_HAND_LIMIT_DISCARD': {
      if (!state.pendingPrompt || state.pendingPrompt.kind !== 'DISCARD_TO_HAND_LIMIT') {
        return failAction(state, action.player, 'No hand-limit discard is currently required.');
      }
      if (action.player !== state.pendingPrompt.player) {
        return failAction(
          state,
          action.player,
          `Waiting on ${state.players[state.pendingPrompt.player].name} to discard down to hand limit.`
        );
      }

      const player = state.players[action.player];
      const uniqueIndices = Array.from(new Set(action.handIndices)).filter(
        (idx) => Number.isInteger(idx) && idx >= 0 && idx < player.hand.length
      );
      if (uniqueIndices.length !== state.pendingPrompt.requiredCount) {
        return failAction(
          state,
          action.player,
          `Select exactly ${state.pendingPrompt.requiredCount} card${state.pendingPrompt.requiredCount > 1 ? 's' : ''} to discard down to ${state.pendingPrompt.handLimit}.`
        );
      }

      const removeSet = new Set(uniqueIndices);
      const discarded = uniqueIndices.map((idx) => player.hand[idx]);
      const keptHand = player.hand.filter((_, idx) => !removeSet.has(idx));

      let next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        pendingPrompt: null,
        players: {
          ...state.players,
          [action.player]: { ...player, hand: keptHand },
        },
      };
      for (const dc of discarded) {
        next = sendCardToDiscard(next, action.player, dc, { fromHand: true });
      }
      next = pushEvent(
        next,
        action.player,
        'INFO',
        `End phase Step 30: ${player.name} discarded ${discarded.map((c) => c.name).join(', ')} down to ${keptHand.length} cards.`
      );
      return finalizeEndPhaseAndStartNextTurn(next, cardCatalog);
    }

    case 'PASS_PRIORITY': {
      if ((state.stage !== 'ACTIVE' && state.stage !== 'GS_USE') || state.pendingPrompt) return state;
      if (!state.replyChain.active) {
        if (state.stage === 'GS_USE') return state;
        const nextPriority = otherPlayer(action.player);
        return pushEvent(
          {
            ...state,
            history: snapshotHistory(state),
            priorityPlayer: nextPriority,
            lastError: null,
          },
          action.player,
          'INFO',
          `${state.players[action.player].name} passed priority to ${state.players[nextPriority].name}.`
        );
      }

      if (action.player !== state.priorityPlayer) {
        return failAction(
          state,
          action.player,
          `Priority currently belongs to ${state.players[state.priorityPlayer].name}.`
        );
      }

      const passedSet = new Set(state.replyChain.passedBy);
      passedSet.add(action.player);
      const withHistory: MatchState = { ...state, history: snapshotHistory(state), lastError: null };

      if (passedSet.size >= 2) {
        const resolved = resolveReplyChain(withHistory, cardCatalog);
        if (resolved.stage === 'GS_USE' && !resolved.pendingPrompt && !resolved.replyChain.active) {
          return advancePostMulliganGs(resolved, cardCatalog);
        }
        return resolved;
      }

      const nextPriority = otherPlayer(action.player);
      const next: MatchState = {
        ...withHistory,
        priorityPlayer: nextPriority,
        replyChain: { ...state.replyChain, passedBy: Array.from(passedSet) },
      };
      return pushEvent(
        next,
        action.player,
        'INFO',
        `${state.players[action.player].name} passed Reply opportunity. Waiting on ${state.players[nextPriority].name}.`
      );
    }

    case 'TICK_DUR': {
      const target = action.player ?? state.activePlayer;
      const withHistory: MatchState = { ...state, history: snapshotHistory(state), lastError: null };
      return tickDurationForPlayer(withHistory, target, cardCatalog);
    }

    case 'EXHAUST_CROWD_MEMBER': {
      if (state.stage !== 'ACTIVE' || state.pendingPrompt) {
        return failAction(state, action.player, 'Cannot exhaust Crowd Member while a prompt is active.');
      }
      if (state.mode === 'MATCH') {
        if (state.replyChain.active && action.player !== state.priorityPlayer) {
          return failAction(
            state,
            action.player,
            `Priority belongs to ${state.players[state.priorityPlayer].name}.`
          );
        }
        if (!state.replyChain.active && action.player !== state.activePlayer) {
          return failAction(
            state,
            action.player,
            'Crowd Members can only be exhausted on an opponent turn during a Reply Opportunity.'
          );
        }
      }
      const withHistory: MatchState = { ...state, history: snapshotHistory(state), lastError: null };
      const res = exhaustCrowdMember(
        withHistory,
        action.player,
        action.instanceId,
        action.resource,
        getEngineOpsApi()
      );
      if (res.error) return failAction(state, action.player, res.error);
      return res.state;
    }

    case 'RETURN_SIDELINED_TO_FRONT': {
      if (state.stage !== 'ACTIVE' || state.pendingPrompt) {
        return failAction(state, action.player, 'Resolve the pending prompt first.');
      }
      const withHistory: MatchState = { ...state, history: snapshotHistory(state), lastError: null };
      const res = returnSidelinedOpponentCard(withHistory, action.player, action.instanceId);
      if (res.error) return failAction(state, action.player, res.error);
      let returnedState = res.state;
      const movedBack = findBoardInstance(returnedState, action.instanceId);
      if (movedBack) {
        returnedState = notifyCardExhausted(returnedState, movedBack.instance.instanceId, getEngineOpsApi());
      }
      return returnedState;
    }

    case 'ADVANCE_PHASE': {
      if (state.stage === 'GS_USE') {
        if (state.pendingPrompt || state.replyChain.active) {
          return failAction(state, 'SYSTEM', 'Resolve pending GS (Use) actions before advancing.');
        }
        const withHistory: MatchState = { ...state, history: snapshotHistory(state), lastError: null };
        const pCur = withHistory.players[withHistory.priorityPlayer];
        const passedGs: MatchState = {
          ...withHistory,
          players: {
            ...withHistory.players,
            [withHistory.priorityPlayer]: {
              ...pCur,
              optUsed: {
                ...pCur.optUsed,
                CHRONITES_L4_GS_SET_ASIDE: 1,
                ARENA_L1_GS_SIDELINE: 1,
              },
            },
          },
        };
        const remainingGsUse = hasPendingChronitesGsUse(passedGs);
        if (remainingGsUse !== null) {
          return { ...passedGs, priorityPlayer: remainingGsUse };
        }
        const started = enterStartPhase(
          { ...passedGs, stage: 'ACTIVE' },
          passedGs.firstPlayer,
          1,
          cardCatalog
        );
        if (started.pendingPrompt || started.stage === 'GAME_OVER') return started;
        return advancePhase(started, cardCatalog);
      }
      if (state.stage !== 'ACTIVE') {
        return failAction(state, 'SYSTEM', 'Cannot advance phase outside an active match.');
      }
      if (state.pendingPrompt) {
        return failAction(state, 'SYSTEM', 'Resolve the pending prompt before advancing.');
      }
      if (state.replyChain.active) {
        return failAction(state, 'SYSTEM', 'Resolve the active Reply Chain before advancing the phase.');
      }
      const withHistory: MatchState = { ...state, history: snapshotHistory(state), lastError: null };
      return advancePhase(withHistory, cardCatalog);
    }
  }
}

registerForcedRuleRunner((st, pid, ruleId, cat) => {
  const res = dispatchMatchAction(st, { type: 'ACTIVATE_FACTION_RULE', player: pid, ruleId }, cat);
  if (res.lastError) return st;
  return res;
});
