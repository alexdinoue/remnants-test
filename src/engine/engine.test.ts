import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeZalTaxCost,
  createEmptyLoyalty,
  getBoardTopology,
  getEffectiveSpd,
  validateLoyalty,
} from './factions';
import {
  createInitialMatchState,
  dispatchMatchAction,
  getAttackLegality,
} from './reducer';
import { createSeedDataset } from '../data/tabs';
import type { CardDefinition } from './types';

const seedDataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(seedDataset.cards.map((c) => [c.id, c]));

function cardById(id: string): CardDefinition {
  const card = catalog.get(id);
  assert.ok(card, `Expected seed card ${id} to exist`);
  return card;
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

test('SPD Speed Floor Reply Chain blocks slower replies, accepts equal/faster replies, and resolves LIFO', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Chronites: 4 }
  );

  // Raise Kingdom LV to 6 so P1 can play Counter (LV6, SPD 3) and Fireball (LV3, SPD 2)
  state = dispatchMatchAction(state, { type: 'ADJUST_RESOURCE', player: 'P1', key: 'kingdomLv', delta: 5 }, catalog);

  // P1 plays Fireball (SPD 2) into Back Slot 0 -> Speed Floor becomes 2
  const fireball = cardById('KG006'); // SPD 2, Back
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: fireball, row: 'back', slotIndex: 0 }, catalog);
  assert.equal(state.replyChain.active, true);
  assert.equal(state.replyChain.speedFloor, 2);
  assert.equal(state.priorityPlayer, 'P2');

  // P2 attempts to Reply with Extend (CN003, SPD 1) -> BLOCKED (< 2)
  const extend = cardById('CN003'); // SPD 1, Past (Back)
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P2', card: extend, row: 'back', slotIndex: 0 }, catalog);
  assert.equal(state.replyChain.items.length, 1);
  assert.ok(state.lastError?.includes('Speed Floor'));

  // P2 replies with Chronite Looper (CN027, SPD 3, Past/Back) -> ALLOWED, raises floor to 3
  const looper = cardById('CN027'); // SPD 3, Past
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P2', card: looper, row: 'back', slotIndex: 0 }, catalog);
  assert.equal(state.replyChain.items.length, 2);
  assert.equal(state.replyChain.speedFloor, 3);
  assert.equal(state.priorityPlayer, 'P1');

  // P1 replies with Counter (KG003, SPD 3, Back) -> ALLOWED (equal to 3)
  const counter = cardById('KG003'); // SPD 3, Back
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: counter, row: 'back', slotIndex: 1 }, catalog);
  assert.equal(state.replyChain.items.length, 3);
  assert.equal(state.replyChain.speedFloor, 3);

  // Both players pass -> resolves LIFO (Counter -> Looper -> Fireball)
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P2' }, catalog);
  assert.equal(state.replyChain.active, true);
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  assert.equal(state.replyChain.active, false);

  assert.equal(state.players.P1.backSlots[1]?.card.id, 'KG003');
  assert.equal(state.players.P2.backSlots[0]?.card.id, 'CN027');
  assert.equal(state.players.P1.backSlots[0]?.card.id, 'KG006');
});

test('5x2 Spatial Geometry protects Back slots & Player until Front is cleared', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 }
  );

  // Play Peasant (KG030, LV1, 1/2) on P1 Front 0 and P2 Front 0, plus Quarry (LV2) on P2 Back 0
  const peasant = cardById('KG030');
  const quarry = cardById('KG008');

  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: peasant, row: 'front', slotIndex: 0 }, catalog);
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P2' }, catalog);
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);

  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P2', card: peasant, row: 'front', slotIndex: 0 }, catalog);
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P2' }, catalog);

  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: quarry, row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P2' }, catalog);

  // Unexhaust P1 Peasant for combat test
  state = dispatchMatchAction(state, { type: 'TOGGLE_EXHAUST', player: 'P1', row: 'front', slotIndex: 0 }, catalog);

  const attackerId = state.players.P1.frontSlots[0]!.instanceId;
  const enemyFrontId = state.players.P2.frontSlots[0]!.instanceId;
  const enemyBackId = state.players.P2.backSlots[0]!.instanceId;

  // Direct attack on P2 player -> blocked by Front
  assert.equal(getAttackLegality(state, 'P1', attackerId, 'P2', null).legal, false);
  // Attack on P2 Back -> blocked by Front
  assert.equal(getAttackLegality(state, 'P1', attackerId, 'P2', enemyBackId).legal, false);
  // Attack on P2 Front -> legal
  assert.equal(getAttackLegality(state, 'P1', attackerId, 'P2', enemyFrontId).legal, true);

  // Remove P2 Front card -> Direct attack on P2 player becomes legal
  state = dispatchMatchAction(state, { type: 'REMOVE_BOARD_CARD', player: 'P2', row: 'front', slotIndex: 0 }, catalog);
  assert.equal(getAttackLegality(state, 'P1', attackerId, 'P2', null).legal, true);
});

test('DUR clock destroys standard cards at 0 DUR and Ages/Reverts Chronites via linked_card_id', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 }
  );

  // Anomaly α (CN039, Past/Back, DUR 1, linked -> CN040 Anomaly β Future/Front)
  const anomalyAlpha = cardById('CN039');
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: anomalyAlpha, row: 'back', slotIndex: 0 }, catalog);
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P2' }, catalog);
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);

  assert.equal(state.players.P1.backSlots[0]?.card.id, 'CN039');
  assert.equal(state.players.P1.frontSlots[0], null);

  // Tick DUR -> CN039 hits 0 DUR -> Ages to CN040 in Future (Front) Slot 0!
  state = dispatchMatchAction(state, { type: 'TICK_DUR', player: 'P1' }, catalog);
  assert.equal(state.players.P1.backSlots[0], null);
  assert.equal(state.players.P1.frontSlots[0]?.card.id, 'CN040');
  assert.equal(state.players.P1.frontSlots[0]?.card.name, 'Anomaly β');
  assert.equal(state.players.P1.frontSlots[0]?.currentDur, 2);

  // Undo restores CN039 in Past (Back) Slot 0 cleanly
  state = dispatchMatchAction(state, { type: 'UNDO' }, catalog);
  assert.equal(state.players.P1.backSlots[0]?.card.id, 'CN039');
  assert.equal(state.players.P1.frontSlots[0], null);
});

test('Arena L1 Front cap enforces 1 active fighter and Crowd hooks award Cheers/Boos', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 1 },
    { ...createEmptyLoyalty(), Arena: 3 }
  );

  const openingCombatant = cardById('AR025'); // LR 0, 1/1 Front
  const spoilsport = cardById('AR026'); // LR 0, 1/1 Front

  // P1 (Arena L1) plays 1st Front Arena card -> OK
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: openingCombatant, row: 'front', slotIndex: 0 }, catalog);
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P2' }, catalog);
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);

  // P1 tries 2nd Front Arena card -> Blocked by L1 cap of 1
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: spoilsport, row: 'front', slotIndex: 1 }, catalog);
  assert.ok(state.lastError?.includes('Arena Front limit reached'));

  // P2 (Arena L3) plays 1st card and battles P1's unit
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P2', card: openingCombatant, row: 'front', slotIndex: 0 }, catalog);
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P2' }, catalog);

  // P2 is Arena L3 (>= L2), so Arena card enters unexhausted!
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
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P2' }, catalog);

  // Both 1/1 units mutually destroy each other -> both Arena players gain 1 Cheer and 1 Boo!
  assert.equal(state.players.P1.frontSlots[0], null);
  assert.equal(state.players.P2.frontSlots[0], null);
  assert.equal(state.players.P2.resources.arenaCheers, 1);
  assert.equal(state.players.P2.resources.arenaBoos, 1);
  assert.equal(state.players.P1.resources.arenaCheers, 1);
  assert.equal(state.players.P1.resources.arenaBoos, 1);
});
