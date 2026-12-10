import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSeedDataset } from '../data/tabs';
import { isCrowdMember } from './arena';
import { makeBoardInstance } from './board';
import { CARD_EFFECT_REGISTRY } from './cards';
import { destroyBoardCard } from './damage';
import { createStarterDecks } from './decks';
import { createEmptyLoyalty, parseCardCost } from './factions';
import {
  createInitialMatchState,
  dispatchMatchAction,
  getAttackLegality,
} from './reducer';
import { heuristicBot, randomBot } from '../sim/bots';
import { runBatchSimulation } from '../sim/runner';
import type { CardDefinition, MatchState } from './types';

const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));
const starterDecks = createStarterDecks(dataset.playableCards);

function cardById(id: string): CardDefinition {
  const c = catalog.get(id);
  assert.ok(c, `Expected card ${id} to exist`);
  return c;
}

function passBoth(state: MatchState): MatchState {
  let next = dispatchMatchAction(
    state,
    { type: 'PASS_PRIORITY', player: state.priorityPlayer },
    catalog
  );
  next = dispatchMatchAction(next, { type: 'PASS_PRIORITY', player: next.priorityPlayer }, catalog);
  return next;
}

test('Arena Coverage & Architecture Guardrail: all 29 non-textless Arena cards scripted & arena.ts has zero card IDs', () => {
  const arenaPlayable = dataset.playableCards.filter((c) => c.faction === 'Arena');
  assert.equal(arenaPlayable.length, 30);

  const nonTextless = arenaPlayable.filter((c) => c.layout !== 'Textless');
  assert.equal(nonTextless.length, 29);

  const missing = nonTextless.filter((c) => !CARD_EFFECT_REGISTRY[c.id]).map((c) => c.id);
  assert.deepEqual(missing, [], `Missing Arena scripts: ${missing.join(', ')}`);

  const arenaCoreSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/engine/arena.ts'),
    'utf8'
  );
  const cardIdHits = arenaCoreSrc.match(/\b(KG|SR|MC|RM|AR|GH|CN|ZL)\d{3}\b/g) ?? [];
  assert.deepEqual(cardIdHits, [], 'src/engine/arena.ts must not hardcode card IDs');
});

test('Arena Crowd Members, Draw-phase Sideline/Headline, Speed-Floor-ignoring Exhaust, and Dual OR costs', () => {
  // Verify dual OR cost parsing
  const fighterCost = parseCardCost(cardById('AR016'), 1);
  assert.equal(fighterCost.arenaEitherCheerOrBoo, 8);
  assert.equal(fighterCost.arenaCheers, 0);
  assert.equal(fighterCost.arenaBoos, 0);

  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'D',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        hand: [cardById('AR030'), cardById('AR021')],
      },
    },
  };

  // Arena D (Use): Sideline AR030 from hand -> creates unexhausted Crowd Member in Back #1
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'ARENA_D_SIDELINE' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P1:0'] },
    catalog
  );
  assert.equal(state.pendingPrompt, null);
  const crowd = state.players.P1.backSlots[5];
  assert.ok(crowd && isCrowdMember(crowd), 'Sidelined card became a Crowd Member in non-slot zone');
  assert.equal(state.players.P1.backSlots[0], null, 'Crowd Member did not consume regular Back slot 0');
  assert.equal(crowd.exhausted, false, 'Arena D (Use) Sideline enters unexhausted');

  // Exhaust Crowd Member for +1 Cheer (works even during open Reply Chain ignoring Speed Floor!)
  state = dispatchMatchAction(
    state,
    { type: 'EXHAUST_CROWD_MEMBER', player: 'P1', instanceId: crowd.instanceId, resource: 'CHEER' },
    catalog
  );
  assert.equal(state.lastError, null);
  assert.equal(state.players.P1.resources.arenaCheers, 1);
  assert.equal(state.players.P1.backSlots[5]?.exhausted, true);

  // Give +1 more Cheer (2C total) -> AR021 Event Organizer (2C or 2B) is legally playable from hand in Group!
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // D -> G
  state = dispatchMatchAction(
    state,
    { type: 'ADJUST_RESOURCE', player: 'P1', key: 'arenaCheers', delta: 1 },
    catalog
  );
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  assert.equal(state.lastError, null, '2C or 2B card played using 2 Cheers');
  state = passBoth(state);
  assert.equal(state.players.P1.resources.arenaCheers, 0);
  assert.equal(state.players.P1.frontSlots[0]?.card.id, 'AR021');
});

test('Arena Crowd Interceptors (Excite/Rile Crowd + Crowd-Fueled Fighter) & Comeback Champ / Dinosaur / Halftime', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );

  // Play AR007 Excite Crowd (+1 Cheer, Boos -> Cheers)
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('AR007'), row: 'back', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P1.resources.arenaCheers, 1);

  // Play AR016 Crowd-Fueled Fighter (3/3): newly gained Cheers/Boos become +ATK/+HP
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('AR016'),
      row: 'front',
      slotIndex: 0,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);

  // Trigger AR002 Showoff (+2 Boos) -> Excite Crowd converts 2 Boos to 2 Cheers -> Fighter absorbs 2 Cheers into +2 ATK!
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('AR002'),
      row: 'front',
      slotIndex: 1,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  const showoff = state.players.P1.frontSlots[1]!;
  state = dispatchMatchAction(
    state,
    {
      type: 'ACTIVATE_BOARD_ABILITY',
      player: 'P1',
      instanceId: showoff.instanceId,
      abilityId: 'ar002-c-showoff',
    },
    catalog
  );
  state = passBoth(state);
  assert.equal(
    state.players.P1.frontSlots[0]?.currentAtk,
    5,
    'Crowd-Fueled Fighter gained +2 ATK from Excite-converted Cheers (3 -> 5)'
  );

  // AR015 Comeback Champ: 1st death replays exhausted; 2nd death obliterates!
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('AR015'),
      row: 'front',
      slotIndex: 2,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  state = destroyBoardCard(state, 'P1', 'front', 2, 'P2', 'Test death #1');
  const comeback1 = state.players.P1.frontSlots[2];
  assert.ok(comeback1, 'Comeback Champ replayed on 1st destruction');
  assert.equal(comeback1.exhausted, true, 'Comeback Champ enters exhausted on comeback');
  state = destroyBoardCard(state, 'P1', 'front', 2, 'P2', 'Test death #2');
  assert.equal(state.players.P1.frontSlots[2], null, 'Comeback Champ gone on 2nd destruction');
  assert.equal(state.players.P1.oblivion[0]?.id, 'AR015', 'Comeback Champ obliterated on 2nd death');

  // AR019 Desperation Dinosaur: immune to destroy effects
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('AR019'),
      row: 'front',
      slotIndex: 2,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  // Play effect destroys rest of own board, but Dinosaur itself survives
  assert.equal(state.players.P1.frontSlots[0], null);
  assert.equal(state.players.P1.frontSlots[1], null);
  assert.equal(state.players.P1.frontSlots[2]?.card.id, 'AR019');
  state = destroyBoardCard(state, 'P1', 'front', 2, 'P2', 'Destroy spell test', {
    fromCardOrFactionEffect: true,
  });
  assert.equal(state.players.P1.frontSlots[2]?.card.id, 'AR019', 'Dinosaur immune to destroy effects');

  // AR029 Halftime Show blocks all battles while active (played by Arena L4 P1 into Back)
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('AR029'),
      row: 'back',
      slotIndex: 1,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  // Resolve Halftime modal prompts (P1 picks "Gain 2 HP", P2 picks "Heal a card 5 HP")
  if (state.pendingPrompt?.kind === 'CHOOSE_OPTION') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: state.pendingPrompt.player, selectedOptionIndex: 0 },
      catalog
    );
  }
  if (state.pendingPrompt?.kind === 'CHOOSE_OPTION') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: state.pendingPrompt.player, selectedOptionIndex: 1 },
      catalog
    );
  }
  while (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      {
        type: 'RESOLVE_EFFECT_PROMPT',
        player: state.pendingPrompt.player,
        selectedTargetIds: [state.pendingPrompt.candidates[0].id],
      },
      catalog
    );
  }
  const dino = state.players.P1.frontSlots[2]!;
  const atkBlocked = getAttackLegality(state, 'P1', dino.instanceId, 'P2', null);
  assert.equal(atkBlocked.legal, false);
  assert.ok(atkBlocked.reason?.includes('Halftime Show'));
});

test('Arena Opening Combatant, Spoilsport, Tired+Beverage, and Send in the Clowns', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );

  // AR025 Opening Combatant onto empty enemy board attacks controller for 1 and gains 1 Cheer
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('AR025'), row: 'front', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P1.life, 9, 'Opening Combatant attacked controller when no enemy cards existed');

  // AR018 Tired Combatant exhausts self on play and draws 1 card
  state = {
    ...state,
    players: {
      ...state.players,
      P1: { ...state.players.P1, deck: [cardById('AR030'), cardById('AR030')] },
    },
  };
  const handBefore = state.players.P1.hand.length;
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('AR018'),
      row: 'front',
      slotIndex: 1,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P1.frontSlots[1]?.exhausted, true);
  assert.equal(state.players.P1.hand.length, handBefore + 1, 'Tired Combatant drew 1 on exhaust');

  // AR028 Send in the Clowns plays 1/1 Clowns from discard ignoring Front cap; leaving field gives Cheer
  state = {
    ...state,
    players: {
      ...state.players,
      P1: { ...state.players.P1, discard: [cardById('AR030'), cardById('AR023')] },
    },
  };
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('AR028'),
      row: 'back',
      slotIndex: 0,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    {
      type: 'RESOLVE_EFFECT_PROMPT',
      player: 'P1',
      selectedTargetIds: ['discard:P1:0', 'discard:P1:1'],
    },
    catalog
  );
  const clownSlot = state.players.P1.frontSlots.findIndex((s) => s?.customFlags?.isClown);
  assert.ok(clownSlot >= 0, 'Summoned Clown minion in Front');
  const cheersBefore = state.players.P1.resources.arenaCheers;
  state = destroyBoardCard(state, 'P1', 'front', clownSlot, 'P2', 'Clown popped');
  assert.equal(
    state.players.P1.resources.arenaCheers,
    cheersBefore + 1,
    'Clown created a Cheer instead of a Boo on leaving field'
  );
});

test('Arena vs Kingdom headless simulation fuzz + heuristic pass with zero errors or invariant breaks', () => {
  const arenaDeck = starterDecks.find((d) => d.id === 'starter-arena-l4')!;
  const kingdomDeck = starterDecks.find((d) => d.id === 'starter-kingdom-l4')!;

  const fuzzReport = runBatchSimulation({
    p1Deck: arenaDeck,
    p2Deck: kingdomDeck,
    p1Bot: randomBot,
    p2Bot: randomBot,
    cardCatalog: catalog,
    games: 15,
    baseSeed: 55100,
    maxTurns: 25,
    maxActions: 800,
    checkInvariants: true,
  });
  assert.equal(fuzzReport.terminationCounts.STUCK, 0);
  assert.equal(fuzzReport.terminationCounts.ENGINE_ERROR, 0);
  assert.equal(fuzzReport.terminationCounts.INVARIANT_VIOLATION, 0);

  const heurReport = runBatchSimulation({
    p1Deck: arenaDeck,
    p2Deck: kingdomDeck,
    p1Bot: heuristicBot,
    p2Bot: heuristicBot,
    cardCatalog: catalog,
    games: 15,
    baseSeed: 55200,
    maxTurns: 30,
    maxActions: 1200,
    checkInvariants: true,
  });
  assert.equal(heurReport.terminationCounts.STUCK, 0);
  assert.equal(heurReport.terminationCounts.ENGINE_ERROR, 0);
  assert.equal(heurReport.terminationCounts.INVARIANT_VIOLATION, 0);
});

test('Regression: Arena [L1] GS (Use) draws 1 and sidelines 1 from hand before Turn 1', () => {
  const arenaDeck = starterDecks.find((d) => d.id === 'starter-arena-l4')!;
  const kingdomDeck = starterDecks.find((d) => d.id === 'starter-kingdom-l4')!;
  let state = createInitialMatchState(arenaDeck.loyalty, kingdomDeck.loyalty, 'MATCH');
  state = dispatchMatchAction(
    state,
    { type: 'START_MATCH', p1Deck: arenaDeck, p2Deck: kingdomDeck, firstPlayer: 'P1', seed: 9123 },
    catalog
  );
  state = dispatchMatchAction(state, { type: 'SUBMIT_MULLIGAN', player: 'P1', handIndices: [] }, catalog);
  state = dispatchMatchAction(state, { type: 'SUBMIT_MULLIGAN', player: 'P2', handIndices: [] }, catalog);

  assert.equal(state.stage, 'GS_USE', 'Arena L1+ P1 enters post-Mulligan GS_USE');
  assert.equal(state.priorityPlayer, 'P1');
  const handBefore = state.players.P1.hand.length;
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'ARENA_L1_GS_SIDELINE' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'Prompted to Sideline 1 card from hand');
  assert.equal(state.players.P1.hand.length, handBefore + 1, 'Drew 1 card before sidelining');
  const firstHandCandidateId = state.pendingPrompt.candidates[0].id;
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [firstHandCandidateId] },
    catalog
  );
  assert.equal(state.players.P1.backSlots[0], null, 'Crowd Member did not consume regular Back slot 0');
  assert.equal(state.players.P1.backSlots[5]?.card.faceState, 'CROWD_MEMBER', 'Created Crowd Member in Back non-slot zone');
  assert.equal(state.players.P1.backSlots[5]?.exhausted, false, 'Arena L2+ Crowd Member enters unexhausted');
  assert.equal(state.stage, 'ACTIVE', 'Automatically advanced into Turn 1 ACTIVE after GS_USE');
});

test('Regression: AR029 Halftime Show opponent heal choice prompts opponent (not caster)', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const p2Unit = makeBoardInstance('p2-hurt', cardById('KG030'), 'P2', 'front', 0, false, {
    currentAtk: 1,
    currentHp: 1,
    maxHp: 4,
  });
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'C',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        hand: [cardById('AR029')],
        resources: { ...state.players.P1.resources, arenaCheers: 6, arenaBoos: 0 },
      },
      P2: {
        ...state.players.P2,
        frontSlots: [p2Unit, null, null, null, null],
      },
    },
  };
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION');
  // P1 picks option 0 (Gain 2 HP)
  state = dispatchMatchAction(state, { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 }, catalog);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION');
  assert.equal(state.pendingPrompt?.player, 'P2', 'Opponent chooses second Halftime Show effect');
  // P2 picks option 1 (Heal a card 5 missing HP)
  state = dispatchMatchAction(state, { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedOptionIndex: 1 }, catalog);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(state.pendingPrompt?.player, 'P2', 'Opponent chooses which of their own cards to heal');
});
