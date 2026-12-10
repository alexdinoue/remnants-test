import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSeedDataset } from '../data/tabs';
import { makeBoardInstance } from './board';
import { createEmptyLoyalty } from './factions';
import {
  HIDDEN_CARD_ID,
  getOpponentPromptLabel,
  isHiddenCard,
  projectStateForSeat,
} from './projection';
import { createInitialMatchState } from './reducer';
import type { CardDefinition, MatchState, PlayerId } from './types';

const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));

function pickCard(predicate: (c: CardDefinition) => boolean, owner: PlayerId): CardDefinition {
  const found = dataset.playableCards.find(predicate);
  assert.ok(found, 'Expected matching playable card in seed dataset');
  return { ...found, originalOwner: owner };
}

function makeFixtureState(): MatchState {
  const base = createInitialMatchState(undefined, undefined, 'MATCH');
  const p1Normal = pickCard((c) => c.faction === 'Kingdom' && c.atk !== null, 'P1');
  const p1DeckTop = pickCard((c) => c.faction === 'Chronites' && c.region === 'Past', 'P1');
  const p1DeckSecond = pickCard((c) => c.faction === 'Machines' && c.atk !== null, 'P1');

  const p2Secret = pickCard((c) => c.faction === 'Kingdom' && c.type.includes('Spell'), 'P2');
  const p2Revealed: CardDefinition = {
    ...pickCard((c) => c.faction === 'Arena' && c.atk !== null, 'P2'),
    revealedInHand: true,
  };
  const p2Mp: CardDefinition = {
    ...pickCard((c) => c.faction === 'Sorcerers' && c.atk !== null, 'P2'),
    isMpCard: true,
    faceState: 'MP',
  };
  const p2HuskInHand: CardDefinition = {
    ...pickCard((c) => c.faction === 'Gene Hunters' && c.atk !== null, 'P2'),
    faceState: 'HUSK',
  };
  const p2DeckTop = pickCard((c) => c.faction === 'Reanimators' && c.atk !== null, 'P2');
  const p2DeckSecond = pickCard((c) => c.faction === 'Sorcerers' && c.type.includes('Spell'), 'P2');

  const p2SetAsideSecret = pickCard((c) => c.faction === 'Chronites' && c.region === 'Past', 'P2');
  const p2SetAsideFlipped: CardDefinition = {
    ...pickCard((c) => c.faction === 'Sorcerers' && c.atk !== null, 'P2'),
    isMpCard: true,
    faceState: 'MP',
  };

  // Board tokens & attachments (must remain public)
  const p2HuskBoardCard: CardDefinition = {
    ...pickCard((c) => c.faction === 'Gene Hunters' && c.atk !== null, 'P2'),
    faceState: 'HUSK',
  };
  const p2CrowdBoardCard: CardDefinition = {
    ...pickCard((c) => c.faction === 'Arena' && c.atk !== null, 'P2'),
    faceState: 'CROWD_MEMBER',
  };
  const p2DroneBoardCard: CardDefinition = {
    ...pickCard((c) => c.faction === 'Machines' && c.atk !== null, 'P2'),
    faceState: 'DRONE',
  };
  const attachedMpCard: CardDefinition = {
    ...pickCard((c) => c.faction === 'Sorcerers' && c.atk !== null, 'P2'),
    isMpCard: true,
    faceState: 'MP',
  };
  const absorbedCard = pickCard((c) => c.faction === 'Gene Hunters' && c.type.includes('Minion'), 'P2');
  const banishedCard = pickCard((c) => c.faction === 'Kingdom' && c.type.includes('Minion'), 'P1');

  const huskInst = makeBoardInstance('inst-husk', p2HuskBoardCard, 'P2', 'front', 0, false, {
    absorbedCards: [
      {
        card: absorbedCard,
        faceDownHusk: true,
        originalOwner: 'P2',
        attachedAtSeq: 1,
      },
    ],
    attachedMp: [attachedMpCard],
    banishedUnder: [
      {
        card: banishedCard,
        originalOwner: 'P1',
        originalRow: 'front',
        originalSlotIndex: 0,
        returnAtNextEnd: true,
      },
    ],
  });
  const crowdInst = makeBoardInstance('inst-crowd', p2CrowdBoardCard, 'P2', 'back', 0, false);
  const droneInst = makeBoardInstance('inst-drone', p2DroneBoardCard, 'P2', 'front', 1, false);

  const p2DiscardCard = pickCard((c) => c.faction === 'Reanimators', 'P2');
  const p2OblivionCard = pickCard((c) => c.faction === 'Sorcerers', 'P2');

  const state: MatchState = {
    ...base,
    stage: 'ACTIVE',
    rngSeed: 987654321,
    players: {
      P1: {
        ...base.players.P1,
        hand: [p1Normal],
        deck: [p1DeckTop, p1DeckSecond],
        chroniteSetAsideCards: [p1DeckSecond],
      },
      P2: {
        ...base.players.P2,
        hand: [p2Secret, p2Revealed, p2Mp, p2HuskInHand],
        deck: [p2DeckTop, p2DeckSecond],
        frontSlots: [huskInst, droneInst, null, null, null],
        backSlots: [crowdInst, null, null, null, null],
        discard: [p2DiscardCard],
        oblivion: [p2OblivionCard],
        chroniteSetAsideCards: [p2SetAsideSecret, p2SetAsideFlipped],
      },
    },
    resolutionQueue: [
      {
        kind: 'ACTIVATE_FACTION_RULE',
        id: 'stack-1',
        actor: 'P2',
        ruleId: 'KINGDOM_S_LEVEL_UP',
        label: 'Secret queue item',
        spd: 1,
      },
    ],
    history: [{ ...base }],
    pendingPrompt: {
      kind: 'CHOOSE_TARGETS',
      player: 'P2',
      title: `Secret Prompt for ${p2Secret.name}`,
      description: 'Pick a target',
      minTargets: 1,
      maxTargets: 1,
      candidates: [],
      activeOp: { op: 'DEAL_DAMAGE', amount: 1, filter: 'ANY_TARGET' },
      remainingOps: [],
      context: { actor: 'P2', sourceCard: p2Secret, sourceInstanceId: null },
    },
  };

  return state;
}

test('Architecture Guardrail: src/engine/projection.ts contains zero card IDs and zero non-deterministic RNG/time calls', () => {
  const src = fs.readFileSync(path.resolve('src/engine/projection.ts'), 'utf8');
  assert.doesNotMatch(
    src,
    /\b(KG|SR|AR|MC|RA|CN|GH|ZL)\d{3}\b/,
    'projection.ts must never reference card IDs'
  );
  assert.doesNotMatch(src, /Math\.random\s*\(/, 'projection.ts must never call Math.random()');
  assert.doesNotMatch(src, /Date\.now\s*\(/, 'projection.ts must never call Date.now()');
});

test('Opponent hand redacts normal cards while preserving revealedInHand, isMpCard, and non-NORMAL faceState tokens', () => {
  const state = makeFixtureState();
  const projected = projectStateForSeat(state, 'P1');

  // Own hand fully visible
  assert.equal(projected.players.P1.hand.length, 1);
  assert.equal(isHiddenCard(projected.players.P1.hand[0]), false);
  assert.equal(projected.players.P1.hand[0].id, state.players.P1.hand[0].id);

  // Opponent hand length preserved
  assert.equal(projected.players.P2.hand.length, 4);

  // [0] Normal unrevealed card -> redacted
  const hiddenCard = projected.players.P2.hand[0];
  assert.equal(isHiddenCard(hiddenCard), true);
  assert.equal(hiddenCard.id, HIDDEN_CARD_ID);
  assert.equal(hiddenCard.name, 'Hidden Card');
  assert.equal(hiddenCard.effects, '');
  assert.equal(hiddenCard.originalOwner, 'P2');
  assert.equal(hiddenCard.isMpCard, false);
  assert.equal(hiddenCard.faceState, 'NORMAL');

  // [1] revealedInHand -> visible
  const revCard = projected.players.P2.hand[1];
  assert.equal(isHiddenCard(revCard), false);
  assert.equal(revCard.id, state.players.P2.hand[1].id);
  assert.equal(revCard.revealedInHand, true);

  // [2] isMpCard (GA #10) -> visible with original face
  const mpCard = projected.players.P2.hand[2];
  assert.equal(isHiddenCard(mpCard), false);
  assert.equal(mpCard.id, state.players.P2.hand[2].id);
  assert.equal(mpCard.name, state.players.P2.hand[2].name);
  assert.equal(mpCard.isMpCard, true);

  // [3] non-NORMAL faceState (HUSK) in opponent hand -> visible with original face
  const huskCard = projected.players.P2.hand[3];
  assert.equal(isHiddenCard(huskCard), false);
  assert.equal(huskCard.id, state.players.P2.hand[3].id);
  assert.equal(huskCard.name, state.players.P2.hand[3].name);
  assert.equal(huskCard.faceState, 'HUSK');
});

test('Both decks are redacted unless revealedTopDeck is true or own Chronites L2+ access applies', () => {
  const base = makeFixtureState();

  // Default: neither player can inspect own or opponent deck
  const p1Default = projectStateForSeat(base, 'P1');
  assert.equal(p1Default.players.P1.deck.length, 2);
  assert.equal(p1Default.players.P2.deck.length, 2);
  assert.ok(p1Default.players.P1.deck.every((c) => isHiddenCard(c)));
  assert.ok(p1Default.players.P2.deck.every((c) => isHiddenCard(c)));

  // revealedTopDeck.P2 = true exposes P2.deck[0] to P1, P2, and SPECTATOR, keeping deck[1] hidden
  const revealedState: MatchState = {
    ...base,
    revealedTopDeck: { P1: false, P2: true },
  };
  for (const seat of ['P1', 'P2', 'SPECTATOR'] as const) {
    const view = projectStateForSeat(revealedState, seat);
    assert.equal(isHiddenCard(view.players.P2.deck[0]), false, `${seat} should see revealed P2 top deck`);
    assert.equal(view.players.P2.deck[0].id, base.players.P2.deck[0].id);
    assert.equal(isHiddenCard(view.players.P2.deck[1]), true, `${seat} should not see P2 deck[1]`);
    assert.equal(isHiddenCard(view.players.P1.deck[0]), true, `${seat} should not see P1 deck[0]`);
  }

  // Chronites L2+ exposes own deck[0] ONLY to owner
  const cnL2State: MatchState = {
    ...base,
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        loyalty: { ...createEmptyLoyalty(), Chronites: 2 },
      },
    },
  };
  const p1CnView = projectStateForSeat(cnL2State, 'P1');
  assert.equal(isHiddenCard(p1CnView.players.P1.deck[0]), false);
  assert.equal(p1CnView.players.P1.deck[0].id, cnL2State.players.P1.deck[0].id);
  assert.equal(isHiddenCard(p1CnView.players.P1.deck[1]), true);

  const p2CnView = projectStateForSeat(cnL2State, 'P2');
  assert.equal(isHiddenCard(p2CnView.players.P1.deck[0]), true);

  const specCnView = projectStateForSeat(cnL2State, 'SPECTATOR');
  assert.equal(isHiddenCard(specCnView.players.P1.deck[0]), true);

  // Chronites L1 does NOT expose own top deck
  const cnL1State: MatchState = {
    ...base,
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        loyalty: { ...createEmptyLoyalty(), Chronites: 1 },
      },
    },
  };
  assert.equal(isHiddenCard(projectStateForSeat(cnL1State, 'P1').players.P1.deck[0]), true);

  // Suppressed Chronites L2 does NOT expose own top deck
  const cnSuppressedState: MatchState = {
    ...cnL2State,
    players: {
      ...cnL2State.players,
      P1: {
        ...cnL2State.players.P1,
        suppressedFactionTiers: [{ faction: 'Chronites', tier: 2 }],
      },
    },
  };
  assert.equal(isHiddenCard(projectStateForSeat(cnSuppressedState, 'P1').players.P1.deck[0]), true);
});

test('Board tokens, absorbedCards, attachedMp, banishedUnder, Discard, Oblivion, and Chronites set-aside projection', () => {
  const state = makeFixtureState();
  const p1View = projectStateForSeat(state, 'P1');

  // Board facedown tokens remain public with original faces
  const husk = p1View.players.P2.frontSlots[0];
  assert.ok(husk);
  assert.equal(husk.card.faceState, 'HUSK');
  assert.equal(isHiddenCard(husk.card), false);
  assert.equal(husk.card.id, state.players.P2.frontSlots[0]!.card.id);
  assert.equal(husk.attachedMp.length, 1);
  assert.equal(isHiddenCard(husk.attachedMp[0]), false);
  assert.equal(husk.absorbedCards.length, 1);
  assert.equal(isHiddenCard(husk.absorbedCards[0].card), false);
  assert.equal(husk.banishedUnder.length, 1);
  assert.equal(isHiddenCard(husk.banishedUnder[0].card), false);

  const drone = p1View.players.P2.frontSlots[1];
  assert.ok(drone);
  assert.equal(drone.card.faceState, 'DRONE');
  assert.equal(isHiddenCard(drone.card), false);

  const crowd = p1View.players.P2.backSlots[0];
  assert.ok(crowd);
  assert.equal(crowd.card.faceState, 'CROWD_MEMBER');
  assert.equal(isHiddenCard(crowd.card), false);

  // Discard and Oblivion remain public
  assert.equal(p1View.players.P2.discard[0].id, state.players.P2.discard[0].id);
  assert.equal(p1View.players.P2.oblivion[0].id, state.players.P2.oblivion[0].id);

  // chroniteSetAsideCards: own visible, opponent length-preserved with normal cards redacted & flipped visible
  assert.equal(p1View.players.P1.chroniteSetAsideCards.length, 1);
  assert.equal(isHiddenCard(p1View.players.P1.chroniteSetAsideCards[0]), false);
  assert.equal(p1View.players.P2.chroniteSetAsideCards.length, 2);
  assert.equal(isHiddenCard(p1View.players.P2.chroniteSetAsideCards[0]), true);
  assert.equal(isHiddenCard(p1View.players.P2.chroniteSetAsideCards[1]), false);
  assert.equal(p1View.players.P2.chroniteSetAsideCards[1].isMpCard, true);
});

test('pendingPrompt filtering, engine internals stripping, and getOpponentPromptLabel', () => {
  const state = makeFixtureState();

  // P2 owns pendingPrompt -> P1 gets null prompt, P2 keeps it
  const p1View = projectStateForSeat(state, 'P1');
  const p2View = projectStateForSeat(state, 'P2');
  const specView = projectStateForSeat(state, 'SPECTATOR');

  assert.equal(p1View.pendingPrompt, null);
  assert.equal(specView.pendingPrompt, null);
  assert.deepEqual(p2View.pendingPrompt, state.pendingPrompt);

  // resolutionQueue, rngSeed, history stripped for all seats
  for (const view of [p1View, p2View, specView]) {
    assert.deepEqual(view.resolutionQueue, []);
    assert.equal(view.rngSeed, 0);
    assert.deepEqual(view.history, []);
  }

  // getOpponentPromptLabel does not leak prompt title / card name
  const p1Label = getOpponentPromptLabel(state, 'P1');
  assert.equal(p1Label, 'Opponent is choosing a target...');
  assert.ok(!p1Label!.includes(state.players.P2.hand[0].name));

  assert.equal(getOpponentPromptLabel(state, 'P2'), null);
  assert.equal(getOpponentPromptLabel(state, 'SPECTATOR'), 'P2 is choosing a target...');

  // Other prompt kinds
  const choiceState: MatchState = {
    ...state,
    pendingPrompt: {
      kind: 'CHOOSE_OPTION',
      player: 'P1',
      title: 'Secret Option',
      description: 'Pick one',
      options: [],
      remainingOps: [],
      context: { actor: 'P1', sourceCard: state.players.P1.hand[0], sourceInstanceId: null },
    },
  };
  assert.equal(getOpponentPromptLabel(choiceState, 'P2'), 'Opponent is resolving a choice...');
  assert.equal(getOpponentPromptLabel(choiceState, 'SPECTATOR'), 'P1 is resolving a choice...');
  assert.equal(getOpponentPromptLabel(choiceState, 'P1'), null);

  const discardLimitState: MatchState = {
    ...state,
    pendingPrompt: {
      kind: 'DISCARD_TO_HAND_LIMIT',
      player: 'P2',
      handLimit: 7,
      requiredCount: 2,
    },
  };
  assert.equal(
    getOpponentPromptLabel(discardLimitState, 'P1'),
    'Opponent is discarding to hand limit...'
  );

  const noPromptState: MatchState = { ...state, pendingPrompt: null };
  assert.equal(getOpponentPromptLabel(noPromptState, 'P1'), null);
  assert.equal(getOpponentPromptLabel(noPromptState, 'SPECTATOR'), null);
});

test('SPECTATOR redacts both unrevealed hands and decks while keeping public info intact, and never mutates input', () => {
  const state = makeFixtureState();
  const snapshotBefore = structuredClone(state);

  const specView = projectStateForSeat(state, 'SPECTATOR');

  // P1 unrevealed hand card redacted
  assert.equal(specView.players.P1.hand.length, 1);
  assert.equal(isHiddenCard(specView.players.P1.hand[0]), true);

  // P2 normal card redacted, public cards visible
  assert.equal(specView.players.P2.hand.length, 4);
  assert.equal(isHiddenCard(specView.players.P2.hand[0]), true);
  assert.equal(isHiddenCard(specView.players.P2.hand[1]), false);
  assert.equal(isHiddenCard(specView.players.P2.hand[2]), false);
  assert.equal(isHiddenCard(specView.players.P2.hand[3]), false);

  // Both decks redacted
  assert.ok(specView.players.P1.deck.every((c) => isHiddenCard(c)));
  assert.ok(specView.players.P2.deck.every((c) => isHiddenCard(c)));

  // Public board remains visible
  assert.equal(specView.players.P2.frontSlots[0]?.card.id, state.players.P2.frontSlots[0]?.card.id);

  // Projecting for P1 & P2 as well never mutates input state
  projectStateForSeat(state, 'P1');
  projectStateForSeat(state, 'P2');

  assert.deepEqual(state, snapshotBefore, 'projectStateForSeat must never mutate input state');
  assert.equal(isHiddenCard(null), false);
  assert.equal(isHiddenCard(undefined), false);
  assert.ok(catalog.size > 0);
});
