import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createPlaytestDecks, getDeckScriptCoverage } from '../data/playtestDecks';
import { createSeedDataset } from '../data/tabs';
import { heuristicBot, randomBot } from '../sim/bots';
import { runBatchSimulation } from '../sim/runner';
import { drawCardsForPlayer, sendCardToDiscard } from './board';
import { CARD_EFFECT_REGISTRY } from './cards';
import { applyDamageToBoardCard, destroyBoardCard } from './damage';
import { createStarterDecks } from './decks';
import { runEffectOps } from './effectRunner';
import { createEmptyLoyalty, getRowSlotCapacity, parseCardCost } from './factions';
import {
  allocatePowerToStores,
  deployDroneFromCard,
  getStoreCapacityForInstance,
  getStoredMachinePowerForPlayer,
  getTotalAvailableMachinePower,
  makeDroneCardDefinition,
  runMachinesDrawPhaseAuto,
  spendAvailableMachinePower,
} from './machines';
import {
  createInitialMatchState,
  dispatchMatchAction,
  findBoardInstance,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  makeBoardInstance,
} from './reducer';
import type { CardDefinition, MatchState } from './types';

const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));
const starterDecks = createStarterDecks(dataset.playableCards);
const playtestDecks = createPlaytestDecks(dataset.playableCards);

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

test('Machines Coverage & Architecture Guardrail: all 29 non-textless MC cards scripted & zero card IDs / Math.random in machines.ts', () => {
  const machinesPlayable = dataset.playableCards.filter((c) => c.faction === 'Machines');
  assert.equal(machinesPlayable.length, 30);

  const nonTextless = machinesPlayable.filter((c) => c.layout !== 'Textless');
  assert.equal(nonTextless.length, 29);

  const missing = nonTextless.filter((c) => !CARD_EFFECT_REGISTRY[c.id]).map((c) => c.id);
  assert.deepEqual(missing, [], `Missing Machines scripts: ${missing.join(', ')}`);

  const machinesCoreSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/engine/machines.ts'),
    'utf8'
  );
  const cardIdHits = machinesCoreSrc.match(/\b(KG|SR|MC|RA|RM|AR|GH|CN|ZL)\d{3}\b/g) ?? [];
  assert.deepEqual(cardIdHits, [], 'src/engine/machines.ts must not hardcode card IDs');

  const machinesCardsSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/engine/cards/machines.ts'),
    'utf8'
  );
  assert.equal(/\b(Math\.random|Date\.now)\b/.test(machinesCoreSrc), false);
  assert.equal(/\b(Math\.random|Date\.now)\b/.test(machinesCardsSrc), false);

  const fullMachines = playtestDecks.find((d) => d.id === 'playtest-full-machines');
  const droneSpam = playtestDecks.find((d) => d.id === 'playtest-drone-spam');
  assert.ok(fullMachines, 'playtest-full-machines deck must exist');
  assert.ok(droneSpam, 'playtest-drone-spam deck must exist');
  assert.equal(getDeckScriptCoverage(fullMachines, catalog).fullyScripted, true);
});

test('Machines Store, Discharge, Start-phase unstored Power wipe, Transfer, & Store leave rescue', () => {
  const cCost = parseCardCost(cardById('MC001'), 1);
  assert.equal(cCost.machineMaterial, 1);
  assert.equal(cCost.machinePower, 3);

  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  state = {
    ...state,
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        resources: { ...state.players.P1.resources, machineMaterial: 5, machinePower: 4 },
      },
    },
  };

  // Play MC018 Battery (Store 8, Play: +2P) -> auto-stores 4 pool + 2 created = 6P on Battery!
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC018'), row: 'front', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  const battery = state.players.P1.frontSlots[0]!;
  assert.ok(battery);
  assert.equal(getStoreCapacityForInstance(battery), 8);
  assert.equal(getStoredMachinePowerForPlayer(state.players.P1), 6);
  assert.equal(state.players.P1.resources.machinePower, 0);

  // Add 3 unstored Power (2 stores on Battery to cap 8, 1 remains unstored in pool)
  state = dispatchMatchAction(
    state,
    { type: 'ADJUST_RESOURCE', player: 'P1', key: 'machinePower', delta: 3 },
    catalog
  );
  state = allocatePowerToStores(state, 'P1');
  assert.equal(getStoredMachinePowerForPlayer(state.players.P1), 8);
  assert.equal(state.players.P1.resources.machinePower, 1);
  assert.equal(getTotalAvailableMachinePower(state.players.P1), 9);

  // Advance through P1 E -> P2 S..E -> P1 S: unstored 1P is wiped at P1 Start, stored 8P survives!
  for (let i = 0; i < 10; i++) {
    state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  }
  assert.equal(state.activePlayer, 'P1');
  assert.equal(state.phase, 'S');
  assert.equal(state.players.P1.resources.machinePower, 0, 'Unstored Power wiped at P1 Start');
  assert.equal(getStoredMachinePowerForPlayer(state.players.P1), 8, 'Stored Power preserved');

  // Transfer 3P out of Battery to Pool, then play MC017 Zapper and transfer 5P into Zapper
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // S -> D
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // D -> G
  state = dispatchMatchAction(
    state,
    {
      type: 'TRANSFER_MACHINE_POWER',
      player: 'P1',
      fromInstanceId: battery.instanceId,
      toInstanceId: 'POOL',
      amount: 3,
    },
    catalog
  );
  assert.equal(state.lastError, null);
  assert.equal(state.players.P1.resources.machinePower, 3);
  assert.equal(getStoredMachinePowerForPlayer(state.players.P1), 5);

  // Destroy Battery -> remaining 5P is rescued into pool!
  state = destroyBoardCard(state, 'P1', 'front', 0, 'P2', 'Test Store leave rescue');
  assert.equal(state.players.P1.frontSlots[0], null);
  assert.equal(state.players.P1.resources.machinePower, 8, 'Stored Power rescued to pool on leave');

  // Spend Power from pool
  const spent = spendAvailableMachinePower(state, 'P1', 5);
  assert.equal(spent.spent, 5);
  assert.equal(spent.state.players.P1.resources.machinePower, 3);
});

test('Machines Drones bypass Front 5-slot cap, enter unexhausted at L3, block VOID (GA #67), & revert on discard', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 3 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  state = { ...state, stage: 'ACTIVE', phase: 'G', activePlayer: 'P1', priorityPlayer: 'P1' };

  // Fill all 5 normal Front slots
  for (let i = 0; i < 5; i++) {
    state = dispatchMatchAction(
      state,
      {
        type: 'PLAY_CARD',
        player: 'P1',
        card: cardById('MC030'),
        row: 'front',
        slotIndex: i,
        bypassCostChecks: true,
      },
      catalog
    );
    state = passBoth(state);
  }
  assert.equal(state.players.P1.frontSlots.length, 5);

  // Deploy 2 Drones beyond Front 5-slot cap -> unexhausted at Machines L3!
  const d1 = deployDroneFromCard(state, 'P1', cardById('MC001'), { reason: 'Cap test 1' });
  state = d1.state;
  const d2 = deployDroneFromCard(state, 'P1', cardById('MC004'), { reason: 'Cap test 2' });
  state = d2.state;
  assert.equal(state.players.P1.frontSlots.length, 7);
  assert.equal(d1.instance?.card.faceState, 'DRONE');
  assert.equal(d1.instance?.exhausted, false, 'Machines L3 Drones enter play unexhausted');
  assert.equal(d1.instance?.card.atk, 1);
  assert.equal(d1.instance?.card.hp, 1);

  // GA #67: VOID cards cannot become Drones
  const voidCard: CardDefinition = { ...cardById('MC030'), faceState: 'VOID' };
  const blocked = deployDroneFromCard(state, 'P1', voidCard);
  assert.equal(blocked.instance, null);
  assert.equal(state.players.P1.frontSlots.length, 7);

  // Destroy Drone -> reverts to original face MC001 in Discard
  state = destroyBoardCard(state, 'P1', 'front', 5, 'P2', 'Drone destroyed');
  assert.equal(state.players.P1.discard[0].id, 'MC001');
  assert.equal(state.players.P1.discard[0].faceState, 'NORMAL');
  assert.equal(state.players.P1.discard[0].type, 'Building');

  // Verify makeDroneCardDefinition shape
  const dDef = makeDroneCardDefinition(cardById('MC030'), 'P1');
  assert.equal(dDef.faction, 'Machines');
  assert.equal(dDef.region, 'Front');
  assert.equal(dDef.originalFace?.id, 'MC030');
});

test('Machines L0-L4 Faction Rules: S Generate, L2 D Recycle, L2 G Exhaust->P, L2 R Discharge Spell, L3 D Auto Drone, L4 Reshuffle Draw 4, L4 E Drone', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'S',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        deck: [cardById('MC001'), cardById('MC002'), cardById('MC003'), cardById('MC004'), cardById('MC018')],
        hand: [cardById('MC030')],
        discard: [cardById('MC011')],
      },
    },
  };

  // S (Use): +1M / +4P (2M -> 3M, 0P -> 4P)
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'MACHINES_S_GENERATE' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.players.P1.resources.machineMaterial, 3);
  assert.equal(state.players.P1.resources.machinePower, 4);

  // L3 D (Auto) helper: plays top of deck (MC001) as unexhausted Drone in non-slot zone
  state = runMachinesDrawPhaseAuto(state, 'P1');
  const autoDrone = state.players.P1.frontSlots[5]!;
  assert.ok(autoDrone, 'Auto Drone placed in Front non-slot zone');
  assert.equal(state.players.P1.frontSlots[0], null, 'Auto Drone did not consume regular Front slot 0');
  assert.equal(autoDrone.card.faceState, 'DRONE');
  assert.equal(autoDrone.exhausted, false);

  // L2 D (Use): Discard 1 hand card -> +1M
  state = { ...state, phase: 'D' };
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'MACHINES_D_RECYCLE' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P1:0'] },
    catalog
  );
  assert.equal(state.players.P1.resources.machineMaterial, 4);

  // L2 G (Use) Repeatable: Exhaust 1/1 Drone -> +1P
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // D -> G
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'MACHINES_G_EXHAUST_FOR_POWER' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${autoDrone.instanceId}`] },
    catalog
  );
  assert.equal(state.players.P1.frontSlots[5]?.exhausted, true);
  assert.equal(state.players.P1.resources.machinePower, 5);

  // L2 R (Use) Repeatable: play MC002 (0 DUR Back Spell) then Discharge 1 to destroy it!
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // G -> C
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // C -> R
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC002'), row: 'back', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  // Choose discard card as Drone if prompted
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [state.pendingPrompt.candidates[0].id] },
      catalog
    );
  }
  const jumpInst = state.players.P1.backSlots[0]!;
  assert.ok(jumpInst);
  const pBeforeDisch = state.players.P1.resources.machinePower;
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'MACHINES_R_DISCHARGE_SPELL' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${jumpInst.instanceId}`] },
    catalog
  );
  assert.equal(state.players.P1.backSlots[0], null, '0-DUR Back spell destroyed');
  assert.equal(state.players.P1.resources.machinePower, pBeforeDisch - 1);
  assert.equal(state.players.P1.life, 8, 'Jumpstart dealt 2 dmg to controller on leave');

  // L4 E (Use): Play card from discard as Drone
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // R -> E
  assert.ok(state.players.P1.discard.length > 0);
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'MACHINES_E_DISCARD_DRONE' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const firstDiscCand = state.pendingPrompt.candidates[0].id;
  const frontBeforeE = state.players.P1.frontSlots.filter(Boolean).length;
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [firstDiscCand] },
    catalog
  );
  assert.equal(state.players.P1.frontSlots.filter(Boolean).length, frontBeforeE + 1);

  // L4 Reshuffle OPT: reshuffling discard into empty deck draws 4 extra cards
  let reshuffleState = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  reshuffleState = {
    ...reshuffleState,
    players: {
      ...reshuffleState.players,
      P1: {
        ...reshuffleState.players.P1,
        deck: [],
        hand: [],
        discard: [
          cardById('MC001'),
          cardById('MC002'),
          cardById('MC003'),
          cardById('MC004'),
          cardById('MC011'),
          cardById('MC030'),
        ],
      },
    },
  };
  reshuffleState = drawCardsForPlayer(reshuffleState, 'P1', 1, 'L4 reshuffle test');
  assert.equal(reshuffleState.players.P1.hand.length, 5, '1 initial draw + 4 L4 reshuffle bonus');
});

test('Machines Cards: Initialize (MC001/MC029), Zapper (MC017), Command Expansion (MC022), Nuclear Plant (MC028), Merger (MC009)', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  state = {
    ...state,
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        deck: [cardById('MC030'), cardById('MC030'), cardById('MC030')],
      },
    },
  };

  // MC001 Collector: Initialize triggers D (Auto) -> +3P (stored in Collector) + Draw 1 without Reply Opportunity
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('MC001'),
      row: 'back',
      slotIndex: 0,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.replyChain.active, false);
  assert.equal(state.players.P1.hand.length, 1, 'MC001 Initialize drew 1 card');
  assert.equal(state.players.P1.backSlots[0]?.customCounters?.storedPower, 3, 'MC001 stored 3P');

  // MC022 Command Expansion: +1 Front & Back slot, ignores Back limit
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('MC022'),
      row: 'back',
      slotIndex: 1,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  assert.equal(getRowSlotCapacity(state, state.players.P1, 'front'), 6);
  assert.equal(getRowSlotCapacity(state, state.players.P1, 'back'), 6);

  // MC017 Zapper: Store 5 & dynamic ATK = storedPower
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('MC017'),
      row: 'front',
      slotIndex: 0,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  const zapper = state.players.P1.frontSlots[0]!;
  assert.equal(getEffectiveBoardAtk(state, 'P1', zapper), 0);
  state = dispatchMatchAction(
    state,
    {
      type: 'TRANSFER_MACHINE_POWER',
      player: 'P1',
      fromInstanceId: state.players.P1.backSlots[0]!.instanceId,
      toInstanceId: zapper.instanceId,
      amount: 3,
    },
    catalog
  );
  assert.equal(
    getEffectiveBoardAtk(state, 'P1', state.players.P1.frontSlots[0]!),
    3,
    'Zapper ATK equals storedPower'
  );

  // MC029 Forcefielder: Play (+1 Temp HP) + Initialize (+1 Perm HP) => 3 HP; reverts to 2 HP at next Start
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('MC029'),
      row: 'front',
      slotIndex: 1,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  assert.equal(getEffectiveBoardHp(state.players.P1.frontSlots[1]!), 3);

  // MC009 Merger: merge MC017 Zapper (0/5, Store 5) and MC029 Forcefielder (2/3)
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('MC009'),
      row: 'front',
      slotIndex: 2,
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
      selectedTargetIds: [`board:${zapper.instanceId}`],
    },
    catalog
  );
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const forcefielder = state.players.P1.frontSlots[1]!;
  state = dispatchMatchAction(
    state,
    {
      type: 'RESOLVE_EFFECT_PROMPT',
      player: 'P1',
      selectedTargetIds: [`board:${forcefielder.instanceId}`],
    },
    catalog
  );
  const merger = state.players.P1.frontSlots[2]!;
  assert.ok(merger);
  assert.equal(merger.mergedCards.length, 2);
  assert.equal(state.players.P1.frontSlots[0], null, 'Zapper destroyed by Merger');
  assert.equal(state.players.P1.frontSlots[1], null, 'Forcefielder destroyed by Merger');
  assert.equal(getEffectiveBoardHp(merger), 2 + 5 + 3, 'Merger gained HP of both');
  assert.equal(getStoreCapacityForInstance(merger), 5, 'Merger inherited Store 5 from Zapper');

  // MC028 Nuclear Plant: destroyed -> in Discard E (Auto) deals 1 DMG to everything!
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('MC028'),
      row: 'back',
      slotIndex: 2,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  const plant = state.players.P1.backSlots[2]!;
  state = destroyBoardCard(state, 'P1', 'back', 2, 'P2', 'Nuclear test');
  assert.equal(state.players.P1.discard[0].id, 'MC028');
  assert.equal(state.players.P1.discard[0].destroyedBeforeDiscard, true);
  assert.ok(plant);
  const p1LifeBefore = state.players.P1.life;
  const p2LifeBefore = state.players.P2.life;
  const mergerHpBefore = getEffectiveBoardHp(findBoardInstance(state, merger.instanceId)!.instance)!;
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // G -> C
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // C -> R
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // R -> E
  assert.equal(state.players.P1.life, p1LifeBefore - 1, 'Nuclear Plant hit P1 in End');
  assert.equal(state.players.P2.life, p2LifeBefore - 1, 'Nuclear Plant hit P2 in End');
  assert.equal(
    getEffectiveBoardHp(findBoardInstance(state, merger.instanceId)!.instance),
    mergerHpBefore - 1,
    'Nuclear Plant hit board card in End'
  );
});

test('Machines Cards: MC005 Lightning Rod damage reduction, MC006 Firewall hook, MC010 Infiltrator, MC013 Defender intercept, MC024 Oblivion Virus', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  state = {
    ...state,
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        resources: { ...state.players.P1.resources, machineMaterial: 5, machinePower: 6 },
      },
      P2: {
        ...state.players.P2,
        hand: [cardById('KG030')],
      },
    },
  };

  // MC005 Lightning Rod: -1 damage from all sources
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('MC005'),
      row: 'back',
      slotIndex: 0,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  const rod = state.players.P1.backSlots[0]!;
  const rodScript = CARD_EFFECT_REGISTRY['MC005'];
  assert.equal(rodScript.hooks?.getIncomingDamageReduction?.({ self: rod }), 1);

  // MC006 Firewall: real DECLARE_ATTACK against 0-ATK MC018 Battery deals 2 DMG to attacker before battle
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('MC006'),
      row: 'back',
      slotIndex: 1,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('MC018'),
      row: 'front',
      slotIndex: 0,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  // P2 plays two KG030s: slot 0 for Defender test later, slot 1 for Firewall DECLARE_ATTACK test
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P2',
      card: cardById('KG030'),
      row: 'front',
      slotIndex: 0,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P2',
      card: { ...cardById('KG030'), hp: 1 },
      row: 'front',
      slotIndex: 1,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  const battery0Atk = state.players.P1.frontSlots[0]!;
  const p2Attacker = state.players.P2.frontSlots[0]!;
  const fwAttacker = state.players.P2.frontSlots[1]!;
  state = {
    ...state,
    phase: 'C',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...state.players,
      P2: {
        ...state.players.P2,
        frontSlots: state.players.P2.frontSlots.map((s) => (s ? { ...s, exhausted: false } : null)),
      },
    },
  };
  state = dispatchMatchAction(
    state,
    {
      type: 'DECLARE_ATTACK',
      player: 'P2',
      attackerInstanceId: fwAttacker.instanceId,
      targetPlayer: 'P1',
      targetInstanceId: battery0Atk.instanceId,
    },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(
    state.players.P2.frontSlots[1],
    null,
    'Firewall dealt 1 DMG before battle, destroying 1-HP attacker before Step 4'
  );
  assert.equal(
    getEffectiveBoardHp(findBoardInstance(state, battery0Atk.instanceId)!.instance),
    4,
    'Battery took 0 battle damage because attacker died before joining battle'
  );
  state = { ...state, phase: 'G', activePlayer: 'P1', priorityPlayer: 'P1' };

  // MC010 Infiltrator: moves to P2 Back, controller P1, reveals P2 hand card, deals 2 DMG to P2 on leave
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('MC010'),
      row: 'back',
      slotIndex: 2,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P2:0'] },
    catalog
  );
  assert.equal(state.players.P2.hand[0].revealedInHand, true, 'Infiltrator revealed P2 hand card');
  const infInP2Back = state.players.P2.backSlots[5]!;
  assert.ok(infInP2Back, 'Infiltrator placed in P2 Back non-slot zone');
  assert.equal(state.players.P2.backSlots[0], null, 'Infiltrator did not consume P2 regular Back slot 0');
  assert.equal(infInP2Back.controller, 'P1');
  assert.equal(infInP2Back.customFlags.occupiesOpponentField, true);
  const p2LifeBeforeInf = state.players.P2.life;
  state = destroyBoardCard(state, 'P2', 'back', infInP2Back.slotIndex, 'P2', 'Destroy Infiltrator');
  assert.equal(state.players.P2.life, p2LifeBeforeInf - 2, 'Infiltrator dealt 2 DMG to field owner');

  // MC013 Defender intercept
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('MC013'),
      row: 'front',
      slotIndex: 1,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  const defender = state.players.P1.frontSlots[1]!;
  state = {
    ...state,
    phase: 'C',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...state.players,
      P2: {
        ...state.players.P2,
        frontSlots: state.players.P2.frontSlots.map((s) => (s ? { ...s, exhausted: false } : null)),
      },
    },
  };
  state = dispatchMatchAction(
    state,
    {
      type: 'DECLARE_ATTACK',
      player: 'P2',
      attackerInstanceId: p2Attacker.instanceId,
      targetPlayer: 'P1',
      targetInstanceId: battery0Atk.instanceId,
    },
    catalog
  );
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Defender prompts to intercept');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(state.replyChain.active, true);
  const atkStack = state.replyChain.items[0];
  assert.equal(atkStack.kind, 'DECLARE_ATTACK');
  if (atkStack.kind === 'DECLARE_ATTACK') {
    assert.equal(atkStack.targetInstanceId, defender.instanceId, 'Attack redirected to Defender');
  }
  state = passBoth(state);

  // MC024 Oblivion Virus: real DECLARE_ATTACK triggers onBeforeJoinBattle attach prompt & pauses battle until resolved
  state = { ...state, phase: 'G', activePlayer: 'P1', priorityPlayer: 'P1' };
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('MC024'),
      row: 'front',
      slotIndex: 2,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('MC030'),
      row: 'front',
      slotIndex: 3,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P2',
      card: cardById('KG030'),
      row: 'front',
      slotIndex: 1,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  const virus = state.players.P1.frontSlots[2]!;
  const host = state.players.P1.frontSlots[3]!;
  const p2Target = state.players.P2.frontSlots[1]!;
  assert.ok(virus && host && p2Target);

  state = {
    ...state,
    phase: 'C',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: state.players.P1.frontSlots.map((s) => (s ? { ...s, exhausted: false } : null)),
      },
    },
  };
  state = dispatchMatchAction(
    state,
    {
      type: 'DECLARE_ATTACK',
      player: 'P1',
      attackerInstanceId: host.instanceId,
      targetPlayer: 'P2',
      targetInstanceId: p2Target.instanceId,
    },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(
    state.pendingPrompt?.kind,
    'CHOOSE_OPTION',
    'Oblivion Virus C (Auto) opens attach prompt on onBeforeJoinBattle'
  );
  assert.equal(
    findBoardInstance(state, host.instanceId)?.instance.currentHp,
    4,
    'Battle pauses before Step 5 damage while Oblivion Virus prompt is open'
  );
  assert.equal(
    findBoardInstance(state, p2Target.instanceId)?.instance.currentHp,
    2,
    'Target has not taken battle damage while Oblivion Virus prompt is open'
  );
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(state.players.P1.frontSlots[2], null, 'Oblivion Virus moved off slot into attachedActiveCards');
  const hostAfterBattle = findBoardInstance(state, host.instanceId)?.instance;
  assert.ok(hostAfterBattle, 'Host survived battle');
  assert.equal(hostAfterBattle.attachedActiveCards.length, 1, 'Oblivion Virus attached to host');
  assert.equal(hostAfterBattle.attachedActiveCards[0].instanceId, virus.instanceId);
  assert.equal(hostAfterBattle.currentHp, 3, 'Battle resumed after attach prompt resolved (4 - 1 = 3 HP)');
  assert.equal(findBoardInstance(state, p2Target.instanceId), null, 'Battle target destroyed after attach prompt resolved');

  // Tick DUR -> Start ticks MC024 DUR 1 -> 0, End destroys MC024 which obliterates host!
  state = dispatchMatchAction(state, { type: 'TICK_DUR', player: 'P1' }, catalog);
  assert.equal(findBoardInstance(state, host.instanceId), null, 'Host obliterated when attached Virus hit 0 DUR');
  assert.ok(state.players.P1.oblivion.some((c) => c.id === 'MC030'), 'Host sent to Oblivion');
});

test('Machines Cards: Repair Spire (MC007), Scrubber (MC012), Vaporize (MC014), Striker (MC016), Sapper (MC023), Destruction Protocol (MC026), Forcefielder expire (MC029)', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        deck: Array.from({ length: 10 }, () => cardById('MC030')),
        resources: { ...state.players.P1.resources, machineMaterial: 5, machinePower: 12 },
        hand: [cardById('MC030')],
      },
      P2: {
        ...state.players.P2,
        deck: Array.from({ length: 10 }, () => cardById('KG030')),
        life: 10,
      },
    },
  };

  // Play MC029 Forcefielder (2/1 +1 Temp +1 Perm = 2/3), then advance to next P1 S -> temp HP expires back to 2/2!
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC029'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  assert.equal(getEffectiveBoardHp(state.players.P1.frontSlots[0]!), 3);
  for (let i = 0; i < 10; i++) {
    state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  }
  assert.equal(state.activePlayer, 'P1');
  assert.equal(state.phase, 'S');
  assert.equal(getEffectiveBoardHp(state.players.P1.frontSlots[0]!), 2, 'Forcefielder temp HP expired at Start');

  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // S -> D
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // D -> G
  state = {
    ...state,
    players: {
      ...state.players,
      P1: { ...state.players.P1, resources: { ...state.players.P1.resources, machinePower: 12 } },
    },
  };

  // MC007 Repair Spire: banish Forcefielder, then G/R (Use) replay it for free!
  const ffId = state.players.P1.frontSlots[0]!.instanceId;
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC007'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${ffId}`] },
    catalog
  );
  assert.equal(state.players.P1.frontSlots[0], null, 'Forcefielder banished under Repair Spire');
  const spire = state.players.P1.backSlots[0]!;
  assert.equal(spire.banishedUnder.length, 1);

  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: spire.instanceId, abilityId: 'mc007-gr-replay' },
    catalog
  );
  state = passBoth(state);
  assert.ok(state.players.P1.frontSlots[0], 'Forcefielder replayed for free by Repair Spire');
  assert.equal(state.players.P1.backSlots[0]!.banishedUnder.length, 0);

  // MC014 Vaporize: Discharge 2 -> remove active card from game
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG030'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  const p2Peasant = state.players.P2.frontSlots[0]!;
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC014'), row: 'back', slotIndex: 1, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${p2Peasant.instanceId}`] },
    catalog
  );
  assert.equal(state.players.P2.frontSlots[0], null);
  assert.equal(state.players.P2.removedFromGame.some((c) => c.id === 'KG030'), true, 'Vaporize removed target from game');

  // Verify Machines L3 D (Auto) deployed top-deck Drone into Front non-slot zone on S -> D
  assert.equal(state.players.P1.frontSlots[1], null, 'Drone did not consume regular Front slot 1');
  assert.equal(state.players.P1.frontSlots[5]?.card.faceState, 'DRONE', 'L3 D (Auto) deployed top-deck Drone in non-slot zone');

  // MC016 Striker: Repeatable 2 (+3 ATK in Combat) + Overkill damage to opponent
  const strikerSlot = state.players.P1.frontSlots.findIndex((s) => s === null);
  assert.ok(strikerSlot >= 0);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC016'), row: 'front', slotIndex: strikerSlot, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  const striker = state.players.P1.frontSlots[strikerSlot]!;
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG030'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  const p2Peasant2 = state.players.P2.frontSlots[0]!;
  state = {
    ...state,
    phase: 'C',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: state.players.P1.frontSlots.map((s) => (s ? { ...s, exhausted: false } : null)),
      },
    },
  };
  for (let i = 0; i < 3; i++) {
    state = dispatchMatchAction(
      state,
      { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: striker.instanceId, abilityId: 'mc016-c-use' },
      catalog
    );
    assert.equal(state.lastError, null);
    state = passBoth(state);
  }
  assert.equal(getEffectiveBoardAtk(state, 'P1', state.players.P1.frontSlots[strikerSlot]!), 4, 'Striker 1 + 3 = 4 ATK');
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: striker.instanceId, abilityId: 'mc016-c-use' },
    catalog
  );
  assert.ok(state.lastError, '4th Striker activation blocked by Repeatable 2 limit');
  state = { ...state, lastError: null };
  const p2LifeBeforeOverkill = state.players.P2.life;
  state = dispatchMatchAction(
    state,
    {
      type: 'DECLARE_ATTACK',
      player: 'P1',
      attackerInstanceId: striker.instanceId,
      targetPlayer: 'P2',
      targetInstanceId: p2Peasant2.instanceId,
    },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P2.life, p2LifeBeforeOverkill - 2, 'Striker dealt 4 DMG to 2-HP Peasant -> 2 overkill DMG to P2');

  // MC026 Destruction Protocol: destroys active Drone and deals 1 DMG to P2 when no opposing HP cards exist
  state = { ...state, phase: 'G' };
  const p2LifeBeforeDp = state.players.P2.life;
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC026'), row: 'back', slotIndex: 2, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  // Two active Drones (L3 D Auto Drone + any others) trigger Destruction Protocol
  let dpTriggers = 0;
  while (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    dpTriggers += 1;
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['player:P2'] },
      catalog
    );
  }
  assert.ok(dpTriggers >= 1, 'Destruction Protocol triggered on destroyed Drone(s)');
  assert.equal(state.players.P2.life, p2LifeBeforeDp - dpTriggers, 'Destruction Protocol dealt 1 DMG per destroyed Drone');
});

test('Machines M0.1 Hooks: MC005 Lightning Rod redirect, MC011 Dampener Back reduction, MC015 Waste Reprocesser, & MC026 onControlledCardDestroyed', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        deck: Array.from({ length: 10 }, () => cardById('MC030')),
        resources: { ...state.players.P1.resources, machineMaterial: 5, machinePower: 8 },
      },
      P2: {
        ...state.players.P2,
        deck: Array.from({ length: 10 }, () => cardById('KG030')),
        resources: { ...state.players.P2.resources, kingdomLv: 4 },
      },
    },
  };

  // P1 fields MC005 Lightning Rod (Back 0), MC011 Dampener (Front 0, 1/3), MC030 Warrior (Front 1, 4/4)
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC005'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC011'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC030'), row: 'front', slotIndex: 1, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);

  const warrior = state.players.P1.frontSlots[1]!;

  // P2 plays Back Spell KG006 Fireball (2 DMG to a card, then 1 DMG to a target) targeting P1's Warrior -> Lightning Rod redirects to itself!
  state = { ...state, activePlayer: 'P2', priorityPlayer: 'P2', phase: 'G' };
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG006'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`board:${warrior.instanceId}`] },
    catalog
  );
  // Resolve KG006's second op (1 DMG to a target) -> target P2 self or Warrior (redirected again)
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`board:${warrior.instanceId}`] },
      catalog
    );
  }
  assert.equal(state.players.P1.frontSlots[1]?.currentHp, 4, 'Warrior took 0 damage because Lightning Rod redirected Fireball');
  assert.ok(
    state.players.P1.backSlots[0] !== null,
    'Lightning Rod remained intact after redirecting Fireball (has no HP stat)'
  );

  // Remove Lightning Rod and test MC011 Dampener: opponent Back card KG006 Fireball (2 DMG) to Warrior -> reduced by 1 to 1 DMG!
  state = destroyBoardCard(state, 'P1', 'back', 0, 'SYSTEM', 'Remove rod for Dampener test');
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG006'), row: 'back', slotIndex: 1, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`board:${warrior.instanceId}`] },
    catalog
  );
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: ['player:P2'] },
      catalog
    );
  }
  assert.equal(state.players.P1.frontSlots[1]?.currentHp, 3, 'Dampener reduced 2 DMG Back card to 1 DMG on allied Warrior (4 -> 3)');

  // MC026 Destruction Protocol (onControlledCardDestroyed) + MC015 Waste Reprocesser (onAnyCardDestroyed)
  state = { ...state, activePlayer: 'P1', priorityPlayer: 'P1', phase: 'G' };
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC026'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC015'), row: 'front', slotIndex: 2, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);

  // Opponent destroys P1's Warrior -> MC026 triggers (1 DMG to P2's KG030 or P2)!
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG030'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  const p2Front = state.players.P2.frontSlots[0]!;
  state = destroyBoardCard(state, 'P1', 'front', 1, 'P2', 'Opponent destroyed Warrior');
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'MC026 Destruction Protocol triggered on opponent destruction of controlled card');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${p2Front.instanceId}`] },
    catalog
  );
  assert.equal(state.players.P2.frontSlots[0]?.currentHp, 1, 'MC026 dealt 1 DMG to P2 KG030');

  // Destroy P2's KG030 -> MC015 Waste Reprocesser triggers Discharge 4P -> +1M & Draw 1!
  const matBefore = state.players.P1.resources.machineMaterial;
  const handBefore = state.players.P1.hand.length;
  state = destroyBoardCard(state, 'P2', 'front', 0, 'SYSTEM', 'Opponent card destroyed by 0 DUR/effect');
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION', 'MC015 Waste Reprocesser triggered on opponent card destruction');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(state.players.P1.resources.machineMaterial, matBefore + 1, 'Waste Reprocesser granted +1 Material');
  assert.equal(state.players.P1.hand.length, handBefore + 1, 'Waste Reprocesser drew 1 card');

  // MC015 OPT guard: destroying a second opponent card in the same turn must NOT re-trigger MC015
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        resources: { ...state.players.P1.resources, machinePower: 8 },
      },
    },
  };
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG030'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  state = destroyBoardCard(state, 'P2', 'front', 0, 'SYSTEM', 'Second opponent destruction same turn');
  assert.equal(state.pendingPrompt, null, 'MC015 Waste Reprocesser OPT blocks second trigger on same turn');
});

test('Machines Repairs: MC014 Vaporize RFGs attached card cleanly & MC020 Emergency Protocol locks Drones until controller next End phase', () => {
  // 1. MC014 Vaporize RFGs an attached active card (MC024) from host.attachedActiveCards
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  state = {
    ...state,
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        deck: Array.from({ length: 8 }, () => cardById('MC030')),
        hand: [cardById('MC001')],
        resources: { ...state.players.P1.resources, machineMaterial: 5, machinePower: 10 },
      },
      P2: {
        ...state.players.P2,
        deck: Array.from({ length: 8 }, () => cardById('KG030')),
      },
    },
  };

  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC030'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC024'), row: 'front', slotIndex: 1, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG030'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);

  const host = state.players.P1.frontSlots[0]!;
  const virus = state.players.P1.frontSlots[1]!;
  const p2Target = state.players.P2.frontSlots[0]!;
  state = {
    ...state,
    phase: 'C',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: state.players.P1.frontSlots.map((s) => (s ? { ...s, exhausted: false } : null)),
      },
    },
  };
  state = dispatchMatchAction(
    state,
    {
      type: 'DECLARE_ATTACK',
      player: 'P1',
      attackerInstanceId: host.instanceId,
      targetPlayer: 'P2',
      targetInstanceId: p2Target.instanceId,
    },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(findBoardInstance(state, host.instanceId)?.instance.attachedActiveCards.length, 1);

  // Vaporize Discharge 2 -> RFG attached MC024
  state = { ...state, phase: 'G' };
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC014'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${virus.instanceId}`] },
    catalog
  );
  const hostAfterVaporize = findBoardInstance(state, host.instanceId)?.instance;
  assert.ok(hostAfterVaporize, 'Host remains on field after attached MC024 is Vaporized');
  assert.equal(hostAfterVaporize.attachedActiveCards.length, 0, 'Attached MC024 removed from host.attachedActiveCards');
  assert.equal(findBoardInstance(state, virus.instanceId), null, 'Attached MC024 no longer on board');
  assert.equal(state.players.P1.removedFromGame.some((c) => c.id === 'MC024'), true, 'MC024 moved to removedFromGame');

  // 2. MC020 Emergency Protocol: Drones cannot unexhaust until start of controller's next End phase
  state = { ...state, phase: 'G', activePlayer: 'P1', priorityPlayer: 'P1' };
  const dronesBefore = state.players.P1.frontSlots.filter((s) => s?.card.faceState === 'DRONE').length;
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('MC020'), row: 'back', slotIndex: 1, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  const deployedDrones = state.players.P1.frontSlots.filter(
    (s): s is NonNullable<typeof s> => s !== null && s.card.faceState === 'DRONE'
  );
  assert.equal(deployedDrones.length, dronesBefore + 2, 'MC020 played 1 deck Drone + 1 hand Drone');
  for (const d of deployedDrones) {
    assert.equal(d.exhausted, true, 'MC020 Drone entered exhausted');
    assert.equal(d.lockedUntilStartOfPlayer, null, 'MC020 does not use lockedUntilStartOfPlayer');
    assert.equal(
      (d as { lockedUntilEndOfPlayer?: string | null }).lockedUntilEndOfPlayer,
      'P1',
      'MC020 Drone sets lockedUntilEndOfPlayer to controller'
    );
  }
  // Advance from P1 G -> P1 C -> P1 R -> P1 E (controller's next End phase clears lock)
  // First test via P2 G so P1's next Start phase happens BEFORE P1's next End phase!
  state = { ...state, phase: 'R', activePlayer: 'P2', priorityPlayer: 'P2' };
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // P2 R -> P2 E
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // P2 E -> P1 S
  assert.equal(state.activePlayer, 'P1');
  assert.equal(state.phase, 'S');
  for (const d of deployedDrones) {
    const cur = findBoardInstance(state, d.instanceId)!.instance;
    assert.equal(cur.exhausted, true, 'MC020 Drone stays exhausted at P1 Start phase');
    assert.equal(
      (cur as { lockedUntilEndOfPlayer?: string | null }).lockedUntilEndOfPlayer,
      'P1',
      'MC020 lock persists through P1 Start phase'
    );
  }
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // P1 S -> P1 D
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // P1 D -> P1 G
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // P1 G -> P1 C
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // P1 C -> P1 R
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // P1 R -> P1 E
  assert.equal(state.activePlayer, 'P1');
  assert.equal(state.phase, 'E');
  for (const d of deployedDrones) {
    const cur = findBoardInstance(state, d.instanceId)!.instance;
    assert.equal(
      (cur as { lockedUntilEndOfPlayer?: string | null }).lockedUntilEndOfPlayer ?? null,
      null,
      'MC020 lock cleared at start of controller End phase'
    );
  }
});

test('Machines Simulation Stability: randomBot & heuristicBot (15+ games each) across full-machines, drone-spam, and starter-machines-l4', () => {
  const fullMachines = playtestDecks.find((d) => d.id === 'playtest-full-machines')!;
  const droneSpam = playtestDecks.find((d) => d.id === 'playtest-drone-spam')!;
  const starterMachines = starterDecks.find((d) => d.id === 'starter-machines-l4')!;
  const evenKingdom = playtestDecks.find((d) => d.id === 'playtest-even-kingdom')!;
  assert.ok(fullMachines && droneSpam && starterMachines && evenKingdom);

  const pairs = [
    { name: 'Full Machines vs Even Kingdom (random)', p1: fullMachines, p2: evenKingdom, bot: randomBot, games: 16 },
    { name: 'Full Machines vs Even Kingdom (heuristic)', p1: fullMachines, p2: evenKingdom, bot: heuristicBot, games: 16 },
    { name: 'Drone Spam vs Starter Machines (random)', p1: droneSpam, p2: starterMachines, bot: randomBot, games: 16 },
    { name: 'Drone Spam vs Starter Machines (heuristic)', p1: droneSpam, p2: starterMachines, bot: heuristicBot, games: 16 },
  ];

  for (const cfg of pairs) {
    const report = runBatchSimulation({
      p1Deck: cfg.p1,
      p2Deck: cfg.p2,
      p1Bot: cfg.bot,
      p2Bot: cfg.bot,
      cardCatalog: catalog,
      games: cfg.games,
      baseSeed: 20261209,
    });
    assert.equal(
      report.terminationCounts.ENGINE_ERROR,
      0,
      `${cfg.name}: engine errors: ${JSON.stringify(report.sampleFailures)}`
    );
    assert.equal(
      report.terminationCounts.STUCK,
      0,
      `${cfg.name}: stuck games: ${JSON.stringify(report.sampleFailures)}`
    );
    assert.equal(
      report.terminationCounts.INVARIANT_VIOLATION,
      0,
      `${cfg.name}: invariant violations: ${JSON.stringify(report.sampleFailures)}`
    );
  }
});

test('Regression: MC024 onBeforeJoinBattle prompt must not skip remaining onBeforeJoinBattle watchers (e.g. MC006 Firewall)', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Machines: 4 },
    'MATCH'
  );
  const virus = makeBoardInstance('vir-reg', { ...cardById('MC024'), originalOwner: 'P1' }, 'P1', 'front', 0, false);
  const attacker = makeBoardInstance('atk-reg', { ...cardById('MC030'), originalOwner: 'P1' }, 'P1', 'front', 1, false);
  const firewall = makeBoardInstance('fw-reg', { ...cardById('MC006'), originalOwner: 'P2' }, 'P2', 'back', 0, false);
  const battery = makeBoardInstance('bat-reg', { ...cardById('MC018'), originalOwner: 'P2' }, 'P2', 'front', 0, false);
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'C',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: { ...state.players.P1, frontSlots: [virus, attacker, null, null, null] },
      P2: {
        ...state.players.P2,
        frontSlots: [battery, null, null, null, null],
        backSlots: [firewall, null, null, null, null],
      },
    },
  };

  state = dispatchMatchAction(
    state,
    {
      type: 'DECLARE_ATTACK',
      player: 'P1',
      attackerInstanceId: 'atk-reg',
      targetPlayer: 'P2',
      targetInstanceId: 'bat-reg',
    },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION', 'MC024 opens attach prompt on join battle');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );

  // P2's MC006 Firewall must still deal 1 damage to atk-reg (4 -> 3 HP) before battle damage
  assert.equal(
    findBoardInstance(state, 'atk-reg')?.instance.currentHp,
    3,
    'MC006 Firewall onBeforeJoinBattle must not be skipped when MC024 opens a prompt'
  );
});

test('Regression: MC020 Drones with lockedUntilEndOfPlayer must not unexhaust via UNEXHAUST_TARGET before End phase', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const drone = makeBoardInstance('mc20-lock-reg', { ...cardById('MC030'), originalOwner: 'P1' }, 'P1', 'front', 0, true, {
    lockedUntilEndOfPlayer: 'P1',
  });
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: { ...state.players.P1, frontSlots: [drone, null, null, null, null] },
    },
  };

  state = runEffectOps(
    state,
    [{ op: 'UNEXHAUST_TARGET', filter: 'OWN_BOARD_CARD' }],
    { actor: 'P1', sourceCard: cardById('AR015'), sourceInstanceId: null },
    catalog
  );
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:mc20-lock-reg'] },
      catalog
    );
  }

  assert.equal(
    findBoardInstance(state, 'mc20-lock-reg')?.instance.exhausted,
    true,
    'MC020 Drone locked until End phase must remain exhausted when targeted by UNEXHAUST_TARGET'
  );
});

test('Regression: MC023 Structure Sapper does NOT mark when damage is reduced to 0', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Machines: 4 },
    'MATCH'
  );
  const sapper = makeBoardInstance('mc23-sap', cardById('MC023'), 'P1', 'back', 0, false);
  const rod = makeBoardInstance('mc05-rod', cardById('MC005'), 'P2', 'back', 0, false);
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: { ...state.players.P1, backSlots: [sapper, null, null, null, null] },
      P2: { ...state.players.P2, backSlots: [rod, null, null, null, null] },
    },
  };
  // Deal 1 damage from Sapper to Lightning Rod (which reduces damage by 1 -> 0 actual damage)
  state = applyDamageToBoardCard(state, 'mc05-rod', 1, 'Structure Sapper', 'P1', {
    sourceInstanceId: 'mc23-sap',
    sourceCard: sapper.card,
  }).state;
  assert.deepEqual(
    findBoardInstance(state, 'mc05-rod')?.instance.markedByInstanceIds,
    [],
    'Reduced-to-0 damage must NOT mark target with Structure Sapper'
  );
  // Deal 2 damage -> 1 actual damage -> marks target!
  state = applyDamageToBoardCard(state, 'mc05-rod', 2, 'Structure Sapper', 'P1', {
    sourceInstanceId: 'mc23-sap',
    sourceCard: sapper.card,
  }).state;
  assert.ok(
    findBoardInstance(state, 'mc05-rod')?.instance.markedByInstanceIds.includes('mc23-sap'),
    'Actual damage > 0 marks target with Structure Sapper'
  );
});
