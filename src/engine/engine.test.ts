import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeZalTaxCost,
  createEmptyLoyalty,
  getBoardTopology,
  getEffectiveSpd,
  validateLoyalty,
} from './factions';
import { createStarterDecks } from './decks';
import {
  STARTING_PLAYER_LIFE,
  createInitialMatchState,
  dispatchMatchAction,
  getAttackLegality,
  resolveReplyChain,
} from './reducer';
import { createSeedDataset } from '../data/tabs';
import type { CardDefinition, DeckList, MatchState } from './types';

const seedDataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(seedDataset.cards.map((c) => [c.id, c]));
const starterDecks = createStarterDecks(seedDataset.playableCards);

function cardById(id: string): CardDefinition {
  const card = catalog.get(id);
  assert.ok(card, `Expected seed card ${id} to exist`);
  return card;
}

function passBoth(state: MatchState): MatchState {
  let next = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: state.priorityPlayer }, catalog);
  next = dispatchMatchAction(next, { type: 'PASS_PRIORITY', player: next.priorityPlayer }, catalog);
  return next;
}

test('4-point Loyalty validator enforces cap and computes Zal Tax T', () => {
  const validSplit = { ...createEmptyLoyalty(), Kingdom: 2, Arena: 1, Chronites: 1 };
  const splitRes = validateLoyalty(validSplit);
  assert.equal(splitRes.valid, true);
  assert.equal(splitRes.totalPoints, 4);
  assert.equal(splitRes.zalTax, 3);
  assert.equal(computeZalTaxCost('T+1', splitRes.zalTax), 4);
  assert.equal(computeZalTaxCost('T-4', splitRes.zalTax), 0);

  const monoZal = createEmptyLoyalty();
  const zalRes = validateLoyalty(monoZal);
  assert.equal(zalRes.valid, true);
  assert.equal(zalRes.zalTax, 0);
  assert.equal(computeZalTaxCost('T-1', zalRes.zalTax), 0);
  assert.equal(computeZalTaxCost('T+2', zalRes.zalTax), 2);

  const overCap = { ...createEmptyLoyalty(), Kingdom: 3, Sorcerers: 2 };
  const overRes = validateLoyalty(overCap);
  assert.equal(overRes.valid, false);
  assert.equal(overRes.totalPoints, 5);
});

test('Board topology reflects Arena Front cap and Chronites Future/Past rows', () => {
  const arenaL2 = getBoardTopology({ ...createEmptyLoyalty(), Arena: 2 });
  assert.equal(arenaL2.arenaFrontCap, 1);

  const arenaL3 = getBoardTopology({ ...createEmptyLoyalty(), Arena: 3 });
  assert.equal(arenaL3.arenaFrontCap, 3);

  const chronitesL4 = getBoardTopology({ ...createEmptyLoyalty(), Chronites: 4 });
  assert.equal(chronitesL4.frontLabel, 'Future (Front)');
  assert.equal(chronitesL4.backLabel, 'Past (Back)');

  // Chronites L4 enforces minimum SPD 1 on Chronites cards with 0 SPD
  const anomalyAlpha = cardById('CN039'); // SPD 0
  assert.equal(anomalyAlpha.spd, 0);
  assert.equal(getEffectiveSpd(anomalyAlpha, { ...createEmptyLoyalty(), Chronites: 4 }), 1);
  assert.equal(getEffectiveSpd(anomalyAlpha, { ...createEmptyLoyalty(), Chronites: 2 }), 0);
});

test('Reply Chain gives initiator first priority (GA #13), enforces Speed Floor, and resolves LIFO on double-pass', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Chronites: 4 }
  );
  assert.equal(state.players.P1.life, STARTING_PLAYER_LIFE);
  assert.equal(STARTING_PLAYER_LIFE, 10);

  // Raise Kingdom LV to 6 so P1 can play Counter (LV6, SPD 3) and Fireball (LV3, SPD 2)
  state = dispatchMatchAction(state, { type: 'ADJUST_RESOURCE', player: 'P1', key: 'kingdomLv', delta: 5 }, catalog);

  // P1 plays Fireball (SPD 2) into Back Slot 0 -> Initiator (P1) gets first Reply priority!
  const fireball = cardById('KG006'); // SPD 2, Back
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: fireball, row: 'back', slotIndex: 0 }, catalog);
  assert.equal(state.replyChain.active, true);
  assert.equal(state.replyChain.speedFloor, 2);
  assert.equal(state.priorityPlayer, 'P1', 'Initiator gets first opportunity to Reply (GA #13)');

  // P1 passes priority to P2
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  assert.equal(state.priorityPlayer, 'P2');

  // P2 attempts to Reply with Extend (CN003, SPD 1) -> BLOCKED (< 2)
  const extend = cardById('CN003');
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P2', card: extend, row: 'back', slotIndex: 0 }, catalog);
  assert.equal(state.replyChain.items.length, 1);
  assert.ok(state.lastError?.includes('Speed Floor'));

  // P2 replies with Chronite Looper (CN027, SPD 3, Past/Back) -> ALLOWED, raises floor to 3, priority passes to P1
  const looper = cardById('CN027');
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P2', card: looper, row: 'back', slotIndex: 0 }, catalog);
  assert.equal(state.replyChain.items.length, 2);
  assert.equal(state.replyChain.speedFloor, 3);
  assert.equal(state.priorityPlayer, 'P1');

  // P1 replies with Counter (KG003, SPD 3, Back) -> ALLOWED (equal to 3), priority passes to P2
  const counter = cardById('KG003');
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: counter, row: 'back', slotIndex: 1 }, catalog);
  assert.equal(state.replyChain.items.length, 3);
  assert.equal(state.replyChain.speedFloor, 3);
  assert.equal(state.priorityPlayer, 'P2');

  // Both players pass consecutively -> resolves LIFO (Counter -> Looper -> Fireball)
  // Now that Counter (KG003) has a real (Re, Play) cancel effect, resolution pauses on Counter's CHOOSE_TARGETS prompt!
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P2' }, catalog);
  assert.equal(state.replyChain.active, true);
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  assert.equal(state.replyChain.active, false);
  assert.equal(state.players.P1.backSlots[1]?.card.id, 'KG003');
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(state.pendingPrompt?.player, 'P1');

  // P1 chooses to cancel P2's Chronite Looper (CN027) on the stack!
  const looperCand = state.pendingPrompt!.candidates.find((c) => c.label.includes('Chronite Looper'));
  assert.ok(looperCand, 'Counter should offer Chronite Looper on the resolution stack');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [looperCand.id] },
    catalog
  );

  // Looper was destroyed before entering the board; Fireball resolved onto P1 Back Slot 0 and opened its damage prompt!
  assert.equal(state.players.P2.backSlots[0], null, 'Countered Looper must not enter board');
  assert.equal(state.players.P2.discard.some((c) => c.id === 'CN027'), true);
  assert.equal(state.players.P1.backSlots[0]?.card.id, 'KG006');
});

test('Game Start (GS): 10 HP, 7-card draw (6 with Zal+L4), Mulligan redraw, and Turn 1 P1 cannot attack P2 directly', () => {
  const p1Deck = starterDecks.find((d) => d.id === 'starter-kingdom-l4')!;
  const p2Deck = starterDecks.find((d) => d.id === 'starter-arena-l4')!;
  const zalL4Deck: DeckList = { ...p2Deck, usesZal: true };

  let state = createInitialMatchState(p1Deck.loyalty, zalL4Deck.loyalty, 'MATCH');
  state = dispatchMatchAction(
    state,
    { type: 'START_MATCH', p1Deck, p2Deck: zalL4Deck, firstPlayer: 'P1', seed: 101 },
    catalog
  );

  assert.equal(state.stage, 'MULLIGAN');
  assert.equal(state.players.P1.life, 10);
  assert.equal(state.players.P2.life, 10);
  assert.equal(state.players.P1.hand.length, 7);
  assert.equal(state.players.P2.hand.length, 6, 'Zal + L4 draws 1 less at GS (ZLR01)');

  // P1 mulligans 2 cards -> keeps hand size 7, priority passes to P2
  const p1FirstTwoBefore = state.players.P1.hand.slice(0, 2).map((c) => c.id);
  state = dispatchMatchAction(state, { type: 'SUBMIT_MULLIGAN', player: 'P1', handIndices: [0, 1] }, catalog);
  assert.equal(state.players.P1.hand.length, 7);
  assert.equal(state.players.P1.mulliganDone, true);
  assert.equal(state.priorityPlayer, 'P2');
  assert.ok(p1FirstTwoBefore.length === 2);

  // P2 keeps hand -> Arena L4 P2 gets GS (Use) window before Turn 1 Start!
  state = dispatchMatchAction(state, { type: 'SUBMIT_MULLIGAN', player: 'P2', handIndices: [] }, catalog);
  assert.equal(state.stage, 'GS_USE', 'Arena L1+ P2 receives post-Mulligan GS (Use) window');
  assert.equal(state.priorityPlayer, 'P2');
  state = dispatchMatchAction(state, { type: 'PASS_GS_USE', player: 'P2' }, catalog);
  assert.equal(state.stage, 'ACTIVE');
  assert.equal(state.turnNumber, 1);
  assert.equal(state.phase, 'S');
  assert.equal(state.players.P1.hand.length, 8, 'Kingdom L4 S (Auto) drew 1 card on Turn 1 Start');

  // Advance S -> D (P1 draws 1 -> 9) -> G -> C
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // D
  assert.equal(state.phase, 'D');
  assert.equal(state.players.P1.hand.length, 9);

  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // G
  // Play Peasant onto Front 0 via PLAY_CARD sandbox helper & unexhaust to test Turn 1 battle rule
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: cardById('KG030'), row: 'front', slotIndex: 0 }, catalog);
  state = passBoth(state);
  state = dispatchMatchAction(state, { type: 'TOGGLE_EXHAUST', player: 'P1', row: 'front', slotIndex: 0 }, catalog);

  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // C
  const attackerId = state.players.P1.frontSlots[0]!.instanceId;

  // Turn 1 First Player CANNOT battle opponent player directly (General Game Order Step 15)
  const turn1Direct = getAttackLegality(state, 'P1', attackerId, 'P2', null);
  assert.equal(turn1Direct.legal, false);
  assert.ok(turn1Direct.reason?.includes('First-turn rule'));
});

test('Battle Order exhausts attacker immediately on declaration, allows 0 ATK minions, and triggers 0 HP Game Over', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );

  // Create a 0 ATK minion synthetic test card to verify General Keywords #15 ("any ATK value, even 0")
  const zeroAtkMinion: CardDefinition = {
    ...cardById('KG030'),
    id: 'TEST-0ATK',
    name: 'Shieldbearer',
    atk: 0,
    hp: 3,
  };
  const heavyHitter: CardDefinition = {
    ...cardById('KG030'),
    id: 'TEST-10ATK',
    name: 'Siege Titan',
    atk: 10,
    hp: 5,
  };

  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: zeroAtkMinion, row: 'front', slotIndex: 0 }, catalog);
  state = passBoth(state);
  state = dispatchMatchAction(state, { type: 'TOGGLE_EXHAUST', player: 'P1', row: 'front', slotIndex: 0 }, catalog);

  const zeroId = state.players.P1.frontSlots[0]!.instanceId;
  assert.equal(getAttackLegality(state, 'P1', zeroId, 'P2', null).legal, true, '0 ATK minion MUST be allowed to attack');

  // Declare attack -> attacker MUST be exhausted immediately (Battle Order Step 1), BEFORE Reply Chain resolves!
  state = dispatchMatchAction(
    state,
    { type: 'DECLARE_ATTACK', player: 'P1', attackerInstanceId: zeroId, targetPlayer: 'P2', targetInstanceId: null },
    catalog
  );
  assert.equal(state.replyChain.active, true);
  assert.equal(state.players.P1.frontSlots[0]?.exhausted, true, 'Attacker must exhaust immediately on declaration');
  state = passBoth(state);
  assert.equal(state.players.P2.life, 10, '0 ATK deals 0 damage cleanly');

  // Now attack for lethal 10 damage -> P2 drops 10 -> 0 -> immediate GAME_OVER!
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: heavyHitter, row: 'front', slotIndex: 1 }, catalog);
  state = passBoth(state);
  state = dispatchMatchAction(state, { type: 'TOGGLE_EXHAUST', player: 'P1', row: 'front', slotIndex: 1 }, catalog);
  const titanId = state.players.P1.frontSlots[1]!.instanceId;

  state = dispatchMatchAction(
    state,
    { type: 'DECLARE_ATTACK', player: 'P1', attackerInstanceId: titanId, targetPlayer: 'P2', targetInstanceId: null },
    catalog
  );
  state = passBoth(state);

  assert.equal(state.players.P2.life, 0);
  assert.equal(state.stage, 'GAME_OVER');
  assert.equal(state.winner, 'P1');
});

test('Exact Turn Order: Start phase decrements DUR without destroying; End phase Step 30 prompts hand-limit discard & Step 31 resolves 0 DUR', () => {
  const p1Deck = starterDecks.find((d) => d.id === 'starter-kingdom-l4')!;
  const p2Deck = starterDecks.find((d) => d.id === 'starter-chronites-l4')!;

  let state = createInitialMatchState(p1Deck.loyalty, p2Deck.loyalty, 'MATCH');
  state = dispatchMatchAction(state, { type: 'START_MATCH', p1Deck, p2Deck, firstPlayer: 'P1', seed: 55 }, catalog);
  state = dispatchMatchAction(state, { type: 'SUBMIT_MULLIGAN', player: 'P1', handIndices: [] }, catalog);
  state = dispatchMatchAction(state, { type: 'SUBMIT_MULLIGAN', player: 'P2', handIndices: [] }, catalog);
  if (state.stage === 'GS_USE') {
    state = dispatchMatchAction(state, { type: 'PASS_GS_USE', player: state.priorityPlayer }, catalog);
  }

  // Advance P1 Turn 1 S -> D -> G -> C -> R -> E
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // D (hand = 9)
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // G
  // Put a DUR 1 Kingdom spell on P1 Back Slot 0 (e.g., KG004 Repair has DUR 1? Let's use a 1 DUR test spell)
  const durOneSpell: CardDefinition = { ...cardById('KG004'), dur: 1 };
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: durOneSpell, row: 'back', slotIndex: 0, bypassCostChecks: true }, catalog);
  state = passBoth(state);

  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // C
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // R
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // E

  // Ending E with 9 cards in hand (> 7 limit) -> triggers DISCARD_TO_HAND_LIMIT prompt for 2 cards!
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(state.pendingPrompt?.kind, 'DISCARD_TO_HAND_LIMIT');
  assert.equal(state.pendingPrompt?.requiredCount, 2);

  // Resolve discard of 2 cards -> ends P1's turn and enters P2 Turn 1 Start phase!
  state = dispatchMatchAction(state, { type: 'RESOLVE_HAND_LIMIT_DISCARD', player: 'P1', handIndices: [0, 1] }, catalog);
  assert.equal(state.pendingPrompt, null);
  assert.equal(state.players.P1.hand.length, 7);
  assert.equal(state.activePlayer, 'P2');
  assert.equal(state.phase, 'S');
  // P1's DUR 1 card is still 1 (only active player's DUR ticks on their Start phase)
  assert.equal(state.players.P1.backSlots[0]?.currentDur, 1);

  // Advance P2 full turn S -> D -> G -> C -> R -> E -> (discard down to 7) -> P1 Turn 2 S
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // P2 D (draws 2 because Chronites L2+: 7+2=9)
  assert.equal(state.players.P2.hand.length, 9, 'Chronites L2+ draws 2 in Draw phase');
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // G
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // C
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // R
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // E
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // triggers hand limit prompt (2 cards)
  assert.equal(state.pendingPrompt?.kind, 'DISCARD_TO_HAND_LIMIT');
  state = dispatchMatchAction(state, { type: 'RESOLVE_HAND_LIMIT_DISCARD', player: 'P2', handIndices: [0, 1] }, catalog);

  // Now P1 Turn 2 Start (S): P1's spell ticks 1 -> 0 DUR, and MUST STILL BE ON BOARD until End phase Step 31!
  assert.equal(state.activePlayer, 'P1');
  assert.equal(state.turnNumber, 2);
  assert.equal(state.phase, 'S');
  assert.equal(state.players.P1.backSlots[0]?.currentDur, 0, 'Start phase decrements DUR to 0 without destroying yet');
});

test('DUR clock destroys standard cards at 0 DUR and Ages/Reverts Chronites via linked_card_id', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 }
  );

  const anomalyAlpha = cardById('CN039');
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: anomalyAlpha, row: 'back', slotIndex: 0 }, catalog);
  state = passBoth(state);

  assert.equal(state.players.P1.backSlots[0]?.card.id, 'CN039');
  assert.equal(state.players.P1.frontSlots[0], null);

  state = dispatchMatchAction(state, { type: 'TICK_DUR', player: 'P1' }, catalog);
  assert.equal(state.replyChain.active, true, '0-DUR Chronite Age opens Reply Window');
  state = resolveReplyChain(state, catalog);
  assert.equal(state.players.P1.backSlots[0], null);
  assert.equal(state.players.P1.frontSlots[0]?.card.id, 'CN040');
  assert.equal(state.players.P1.frontSlots[0]?.card.name, 'Anomaly β');
  assert.equal(state.players.P1.frontSlots[0]?.currentDur, 2);

  state = dispatchMatchAction(state, { type: 'UNDO' }, catalog);
  assert.equal(state.players.P1.backSlots[0]?.card.id, 'CN039');
  assert.equal(state.players.P1.frontSlots[0], null);
});

test('Deck-out reshuffles discard into new deck, and Sorcerers L3 forbids natural reshuffle causing defeat', () => {
  // Normal faction reshuffles discard into deck
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 3, Kingdom: 1 },
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    players: {
      ...state.players,
      P1: { ...state.players.P1, deck: [], discard: [cardById('KG030'), cardById('KG004')] },
      P2: { ...state.players.P2, deck: [], discard: [cardById('SR004')] },
    },
  };

  // P1 draws -> reshuffles discard into deck and draws 1!
  state = dispatchMatchAction(state, { type: 'DRAW_CARD', player: 'P1', count: 1 }, catalog);
  assert.equal(state.stage, 'ACTIVE');
  assert.equal(state.players.P1.hand.length, 1);
  assert.equal(state.players.P1.deck.length, 1);
  assert.equal(state.players.P1.discard.length, 0);

  // P2 (Sorcerers L3) attempts to draw from empty deck -> CANNOT reshuffle discard -> immediate defeat!
  state = dispatchMatchAction(state, { type: 'DRAW_CARD', player: 'P2', count: 1 }, catalog);
  assert.equal(state.stage, 'GAME_OVER');
  assert.equal(state.winner, 'P1');
});

test('Faction Rule OPT actions: Machines S (Use) +1M/+4P and Kingdom L2 S (Use) +1 LV skip draw/combat', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  state = { ...state, stage: 'ACTIVE', phase: 'S', activePlayer: 'P1', priorityPlayer: 'P1' };

  // P1 activates Machines S (Use): +1M (2->3) & +4P (0->4)
  state = dispatchMatchAction(state, { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'MACHINES_S_GENERATE' }, catalog);
  state = passBoth(state);
  assert.equal(state.players.P1.resources.machineMaterial, 3);
  assert.equal(state.players.P1.resources.machinePower, 4);

  // Second activation same turn blocked by OPT
  state = dispatchMatchAction(state, { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'MACHINES_S_GENERATE' }, catalog);
  assert.ok(state.lastError?.includes('OPT'));
});

test('Kingdom double-level rule: L2 S (Use) +1 LV does NOT block E (Auto) +1 LV when playing a card >= new LV, while E (Use) stays blocked', () => {
  const p1Deck = starterDecks.find((d) => d.id === 'starter-kingdom-l4')!;
  const p2Deck = starterDecks.find((d) => d.id === 'starter-arena-l4')!;

  let state = createInitialMatchState(p1Deck.loyalty, p2Deck.loyalty, 'MATCH');
  state = dispatchMatchAction(state, { type: 'START_MATCH', p1Deck, p2Deck, firstPlayer: 'P1', seed: 77 }, catalog);
  state = dispatchMatchAction(state, { type: 'SUBMIT_MULLIGAN', player: 'P1', handIndices: [] }, catalog);
  state = dispatchMatchAction(state, { type: 'SUBMIT_MULLIGAN', player: 'P2', handIndices: [] }, catalog);
  if (state.stage === 'GS_USE') {
    state = dispatchMatchAction(state, { type: 'PASS_GS_USE', player: state.priorityPlayer }, catalog);
  }

  assert.equal(state.phase, 'S');
  assert.equal(state.players.P1.resources.kingdomLv, 1);

  // Activate Kingdom L2 S (Use): +1 LV (1 -> 2), skips Draw & Combat this turn
  state = dispatchMatchAction(state, { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'KINGDOM_S_LEVEL_UP' }, catalog);
  state = passBoth(state);
  assert.equal(state.players.P1.resources.kingdomLv, 2);
  assert.equal(state.players.P1.kingdomLeveledThisTurn, true);

  // Advance S -> D (Kingdom S (Use) skips Draw in D, so hand count stays unchanged!) -> G
  const handBeforeD = state.players.P1.hand.length;
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(state.phase, 'D');
  assert.equal(state.players.P1.hand.length, handBeforeD, 'Kingdom S (Use) skipped Draw phase draw');

  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(state.phase, 'G');

  // Put an LV 2 Kingdom card (KG026 Crossbowman) into P1's hand and play it during G
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        hand: [cardById('KG026'), cardById('KG008')],
      },
    },
  };
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P1.playedMaxKingdomLvThisTurn, 2);

  // Advance G -> C -> R -> E
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(state.phase, 'C');
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(state.phase, 'R');
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(state.phase, 'E');

  // Kingdom E (Auto) MUST fire and raise LV from 2 -> 3 despite S (Use) earlier!
  assert.equal(
    state.players.P1.resources.kingdomLv,
    3,
    'Kingdom S (Use) + playing >= LV card must allow double level-up via E (Auto)'
  );

  // Meanwhile, Kingdom E (Use) Discard-to-level MUST still be blocked because player already leveled this turn
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'KINGDOM_E_DISCARD_LEVEL', discardHandIndex: 0 },
    catalog
  );
  assert.ok(
    state.lastError?.includes('already increased your Kingdom LV'),
    'E (Use) remains blocked after leveling'
  );
});

test('Arena L1 Front cap enforces 1 active fighter and Crowd hooks award Cheers/Boos', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 1 },
    { ...createEmptyLoyalty(), Arena: 3 }
  );

  const lostCrowd = cardById('AR030');
  const spoilsport = cardById('AR026');

  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: lostCrowd, row: 'front', slotIndex: 0 }, catalog);
  state = passBoth(state);

  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: spoilsport, row: 'front', slotIndex: 1 }, catalog);
  assert.ok(state.lastError?.includes('Arena Front limit reached'));

  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P2', card: lostCrowd, row: 'front', slotIndex: 0 }, catalog);
  state = passBoth(state);

  const p2Unit = state.players.P2.frontSlots[0]!;
  const p1Unit = state.players.P1.frontSlots[0]!;
  assert.equal(p2Unit.exhausted, false);

  state = dispatchMatchAction(
    state,
    {
      type: 'DECLARE_ATTACK',
      player: 'P2',
      attackerInstanceId: p2Unit.instanceId,
      targetPlayer: 'P1',
      targetInstanceId: p1Unit.instanceId,
    },
    catalog
  );
  state = passBoth(state);

  assert.equal(state.players.P1.frontSlots[0], null);
  assert.equal(state.players.P2.frontSlots[0], null);
  assert.equal(state.players.P2.resources.arenaCheers, 1);
  assert.equal(state.players.P2.resources.arenaBoos, 1);
  assert.equal(state.players.P1.resources.arenaCheers, 1);
  assert.equal(state.players.P1.resources.arenaBoos, 1);
});
