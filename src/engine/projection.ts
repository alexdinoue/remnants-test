import { hasFactionAccess } from './factionAccess';
import type { CardDefinition, MatchState, PlayerId, PlayerState } from './types';

export type ViewerSeat = PlayerId | 'SPECTATOR';

export const HIDDEN_CARD_ID = '__HIDDEN__';

/**
 * Returns true if the given card definition is a redacted hidden-card placeholder.
 */
export function isHiddenCard(card: CardDefinition | null | undefined): boolean {
  return Boolean(card && card.id === HIDDEN_CARD_ID);
}

/**
 * Canonical Public-Knowledge Rule:
 * Any card flipped into a cardback (MP, Husk, Drone, Crowd Member, Void, etc.) or
 * explicitly revealed in hand retains a public face until it reverts and returns
 * to a hand or enters a deck.
 */
function isPublicInPrivateZone(card: CardDefinition): boolean {
  if (card.revealedInHand === true) return true;
  if (card.isMpCard === true) return true;
  if (card.faceState !== undefined && card.faceState !== 'NORMAL') return true;
  return false;
}

function createHiddenPlaceholder(
  owner: PlayerId,
  zone: 'hand' | 'deck' | 'cn',
  index: number
): CardDefinition {
  return {
    num: `hidden-${owner}-${zone}-${index}`,
    id: HIDDEN_CARD_ID,
    linkedCardId: null,
    layout: 'Back',
    name: 'Hidden Card',
    faction: 'Zal',
    region: 'None',
    type: 'Hidden',
    loyaltyLevel: null,
    cost: '',
    atk: null,
    hp: null,
    spd: null,
    dur: null,
    effects: '',
    source: 'seed',
    isMpCard: false,
    faceState: 'NORMAL',
    originalOwner: owner,
    revealedInHand: false,
  };
}

function projectPlayerForSeat(
  state: MatchState,
  playerId: PlayerId,
  seat: ViewerSeat
): PlayerState {
  const player = state.players[playerId];
  const isOwner = seat === playerId;

  const projectedHand = isOwner
    ? player.hand.slice()
    : player.hand.map((card, idx) =>
        isPublicInPrivateZone(card) ? card : createHiddenPlaceholder(playerId, 'hand', idx)
      );

  const canSeeTopDeck =
    Boolean(state.revealedTopDeck?.[playerId]) ||
    (isOwner && hasFactionAccess(player, 'Chronites', 2, undefined, state));

  const projectedDeck = player.deck.map((card, idx) =>
    idx === 0 && canSeeTopDeck ? card : createHiddenPlaceholder(playerId, 'deck', idx)
  );

  const setAside = player.chroniteSetAsideCards ?? [];
  const projectedSetAside = isOwner
    ? setAside.slice()
    : setAside.map((card, idx) =>
        isPublicInPrivateZone(card) ? card : createHiddenPlaceholder(playerId, 'cn', idx)
      );

  return {
    ...player,
    hand: projectedHand,
    deck: projectedDeck,
    chroniteSetAsideCards: projectedSetAside,
  };
}

/**
 * Projects a canonical MatchState for a specific viewer seat ('P1', 'P2', or 'SPECTATOR'),
 * enforcing Remnants public-knowledge and hidden-information rules without mutating input state.
 */
export function projectStateForSeat(state: MatchState, seat: ViewerSeat): MatchState {
  const projectedP1 = projectPlayerForSeat(state, 'P1', seat);
  const projectedP2 = projectPlayerForSeat(state, 'P2', seat);

  const projectedPrompt =
    state.pendingPrompt !== null && state.pendingPrompt.player === seat
      ? state.pendingPrompt
      : null;

  return {
    ...state,
    rngSeed: 0,
    players: {
      P1: projectedP1,
      P2: projectedP2,
    },
    pendingPrompt: projectedPrompt,
    resolutionQueue: [],
    triggeredEffectQueue: [],
    activeEffectDepth: 0,
    activeSourceInstanceId: null,
    activeTargetInstanceIds: undefined,
    promptCancelSnapshot: null,
    preActivationCancelMeta: null,
    history: [],
  };
}

function projectPlayerForObserver(state: MatchState, playerId: PlayerId): PlayerState {
  const player = state.players[playerId];
  const canSeeTopDeck =
    Boolean(state.revealedTopDeck?.[playerId]) ||
    hasFactionAccess(player, 'Chronites', 2, undefined, state);

  const projectedDeck = player.deck.map((card, idx) =>
    idx === 0 && canSeeTopDeck ? card : createHiddenPlaceholder(playerId, 'deck', idx)
  );

  return {
    ...player,
    hand: player.hand.slice(),
    deck: projectedDeck,
    chroniteSetAsideCards: (player.chroniteSetAsideCards ?? []).slice(),
  };
}

/**
 * Projects a MatchState for local AI-vs-AI / omniscient replay observation:
 * both players' hands and set-aside zones are visible for inspection, while
 * unrevealed deck orders, RNG seed, resolutionQueue, and undo history stay redacted.
 * Never used for online multiplayer rooms.
 */
export function projectStateForObserver(state: MatchState): MatchState {
  return {
    ...state,
    rngSeed: 0,
    players: {
      P1: projectPlayerForObserver(state, 'P1'),
      P2: projectPlayerForObserver(state, 'P2'),
    },
    pendingPrompt: state.pendingPrompt,
    resolutionQueue: [],
    triggeredEffectQueue: [],
    activeEffectDepth: 0,
    activeSourceInstanceId: null,
    activeTargetInstanceIds: undefined,
    promptCancelSnapshot: null,
    preActivationCancelMeta: null,
    history: [],
  };
}

/**
 * Returns a concise, non-leaking waiting label when another seat currently holds
 * an active pendingPrompt; returns null when no prompt is active or it belongs to viewerSeat.
 */
export function getOpponentPromptLabel(
  state: MatchState,
  viewerSeat: ViewerSeat
): string | null {
  const prompt = state.pendingPrompt;
  if (!prompt || prompt.player === viewerSeat) {
    return null;
  }

  const subject = viewerSeat === 'SPECTATOR' ? prompt.player : 'Opponent';

  switch (prompt.kind) {
    case 'CHOOSE_TARGETS':
      return prompt.maxTargets > 1
        ? `${subject} is choosing targets...`
        : `${subject} is choosing a target...`;
    case 'CHOOSE_OPTION':
      return `${subject} is resolving a choice...`;
    case 'CHOOSE_COST_CARDS':
      return `${subject} is paying a cost...`;
    case 'DISCARD_TO_HAND_LIMIT':
      return `${subject} is discarding to hand limit...`;
    case 'SORCERERS_GS_CHOOSE_CARD':
      return `${subject} is choosing a starting card...`;
  }
}
