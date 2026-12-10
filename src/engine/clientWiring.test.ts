import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedDataset } from '../data/tabs';
import { createEmptyLoyalty } from './factions';
import { getPlayerFactionEffects } from './factionEffects';
import {
  canExhaustCrowdMemberNow,
  canPlayCardAsPurityToken,
  canPlayCardWithAlternateCost,
  canReturnSidelinedNow,
  canTransferMachinePowerNow,
  dispatchWithAutoPass,
  getDisplayFaceInfo,
} from './harnessHelpers';
import { createInitialMatchState, dispatchMatchAction } from './reducer';
import { makeBoardInstance } from './board';
import type { CardDefinition, FactionRuleActionId, MatchState } from './types';

const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));

function cardById(id: string): CardDefinition {
  const c = catalog.get(id);
  assert.ok(c, `Card ${id} missing`);
  return { ...c, originalOwner: 'P1' };
}

function activeState(
  p1Loyalty: ReturnType<typeof createEmptyLoyalty>,
  phase: MatchState['phase']
): MatchState {
  const base = createInitialMatchState(p1Loyalty, { ...createEmptyLoyalty(), Kingdom: 4 }, 'MATCH');
  return { ...base, stage: 'ACTIVE', phase, activePlayer: 'P1', priorityPlayer: 'P1' };
}

test('Client UI contract: Crowd Member, Drone, Husk, and Void display faces + direct actions', () => {
  let state = activeState({ ...createEmptyLoyalty(), Arena: 4 }, 'G');
  const crowdCard: CardDefinition = { ...cardById('AR001'), faceState: 'CROWD_MEMBER' };
  const droneCard: CardDefinition = { ...cardById('MC001'), faceState: 'DRONE' };
  const huskCard: CardDefinition = { ...cardById('GH001'), faceState: 'HUSK' };
  const voidCard: CardDefinition = { ...cardById('KG030'), faceState: 'VOID' };

  const crowdInst = makeBoardInstance('crowd-1', crowdCard, 'P1', 'back', 0, false);
  const sidelinedInst = makeBoardInstance('side-1', cardById('AR001'), 'P1', 'back', 1, false, {
    customFlags: { sidelinedOpponentCard: true },
  });
  const droneInst = makeBoardInstance('drone-1', droneCard, 'P1', 'front', 0, false);
  const huskInst = makeBoardInstance('husk-1', huskCard, 'P1', 'front', 1, false);

  assert.equal(getDisplayFaceInfo(crowdCard, crowdInst).displayName, 'Crowd Member');
  assert.equal(getDisplayFaceInfo(droneCard, droneInst).displayName, 'Drone');
  assert.equal(getDisplayFaceInfo(huskCard, huskInst).displayName, 'Husk');
  assert.equal(getDisplayFaceInfo(voidCard).displayName, 'Void Card');

  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        backSlots: [crowdInst, sidelinedInst, null, null, null],
        frontSlots: [null, null, null, null, null],
      },
    },
  };

  assert.equal(canExhaustCrowdMemberNow(state, 'P1', crowdInst), true);
  assert.equal(canReturnSidelinedNow(state, 'P1', sidelinedInst), true);

  // Exhaust Crowd Member for +1 Cheer
  const afterCheer = dispatchWithAutoPass(
    state,
    { type: 'EXHAUST_CROWD_MEMBER', player: 'P1', instanceId: 'crowd-1', resource: 'CHEER' },
    catalog,
    true
  );
  assert.equal(afterCheer.lastError, null);
  assert.equal(afterCheer.players.P1.resources.arenaCheers, 1);
  assert.equal(afterCheer.players.P1.backSlots[0]?.exhausted, true);

  // Return Sidelined card to Front
  const afterReturn = dispatchWithAutoPass(
    afterCheer,
    { type: 'RETURN_SIDELINED_TO_FRONT', player: 'P1', instanceId: 'side-1' },
    catalog,
    true
  );
  assert.equal(afterReturn.lastError, null);
  assert.equal(afterReturn.players.P1.frontSlots[0]?.instanceId, 'side-1');
  assert.equal(afterReturn.players.P1.backSlots[1], null);
});

test('Client UI contract: Machines Store power transfer + Purity Token & Alternate Cost helpers', () => {
  let state = activeState({ ...createEmptyLoyalty(), Machines: 4 }, 'G');
  const collector = makeBoardInstance('mc-col', cardById('MC001'), 'P1', 'back', 0, false);
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        resources: { ...state.players.P1.resources, machinePower: 2 },
        backSlots: [collector, null, null, null, null],
        machineStoreWindowOpen: false,
      },
    },
  };

  // MCR01 ruling: outside a Store enter/leave/Power-creation window, transfers are blocked in MATCH mode
  const closedInfo = canTransferMachinePowerNow(state, 'P1', collector);
  assert.equal(closedInfo.canStore, false);
  assert.equal(closedInfo.canWithdraw, false);

  // Inside a Store enter/leave/Power-creation window, transfers are enabled
  state = {
    ...state,
    players: {
      ...state.players,
      P1: { ...state.players.P1, machineStoreWindowOpen: true },
    },
  };
  const info = canTransferMachinePowerNow(state, 'P1', collector);
  assert.equal(info.capacity, 3);
  assert.equal(info.canStore, true);
  assert.equal(info.canWithdraw, false);

  const afterStore = dispatchMatchAction(
    state,
    { type: 'TRANSFER_MACHINE_POWER', player: 'P1', fromInstanceId: 'POOL', toInstanceId: 'mc-col', amount: 2 },
    catalog
  );
  assert.equal(afterStore.lastError, null);
  assert.equal(afterStore.players.P1.resources.machinePower, 0);
  assert.equal(afterStore.players.P1.backSlots[0]?.customCounters?.storedPower, 2);

  // Purity Token helper
  const purity = makeBoardInstance('zl-pur', cardById('ZL003'), 'P1', 'back', 0, false, {
    customFlags: { grantsPurityTokenPlay: true },
  });
  const purityState: MatchState = {
    ...activeState({ ...createEmptyLoyalty(), Kingdom: 4 }, 'G'),
    players: {
      ...activeState({ ...createEmptyLoyalty(), Kingdom: 4 }, 'G').players,
      P1: {
        ...activeState({ ...createEmptyLoyalty(), Kingdom: 4 }, 'G').players.P1,
        backSlots: [purity, null, null, null, null],
      },
    },
  };
  assert.equal(
    canPlayCardAsPurityToken(purityState, 'P1', { ...cardById('KG030'), faceState: 'VOID' }),
    true
  );

  // Alternate cost helper (RA025 Embalmed King)
  const kingInst = makeBoardInstance('ra-king', cardById('RA025'), 'P1', 'front', 0, false);
  const altBase = activeState({ ...createEmptyLoyalty(), Reanimators: 4 }, 'G');
  const altState: MatchState = {
    ...altBase,
    players: {
      ...altBase.players,
      P1: {
        ...altBase.players.P1,
        frontSlots: [kingInst, null, null, null, null],
      },
    },
  };
  assert.equal(canPlayCardWithAlternateCost(altState, 'P1', cardById('KG021')), true);
});

test('Client UI contract: Every FactionEffectsPanel button activates cleanly with zero extra params', () => {
  const cases: Array<{
    name: string;
    ruleId: FactionRuleActionId;
    setup: () => MatchState;
  }> = [
    {
      name: 'ARENA_D_SIDELINE',
      ruleId: 'ARENA_D_SIDELINE',
      setup: () => {
        const s = activeState({ ...createEmptyLoyalty(), Arena: 4 }, 'D');
        return {
          ...s,
          players: { ...s.players, P1: { ...s.players.P1, hand: [cardById('AR001')] } },
        };
      },
    },
    {
      name: 'ARENA_D_HEADLINE',
      ruleId: 'ARENA_D_HEADLINE',
      setup: () => {
        const s = activeState({ ...createEmptyLoyalty(), Arena: 4 }, 'D');
        // ARR02 ruling: Headlined Crowd Members must pay their play cost (AR001 costs 1B)
        const crowd = makeBoardInstance('c1', { ...cardById('AR001'), faceState: 'CROWD_MEMBER' }, 'P1', 'back', 0, false);
        return {
          ...s,
          players: {
            ...s.players,
            P1: {
              ...s.players.P1,
              resources: { ...s.players.P1.resources, arenaBoos: 2 },
              backSlots: [crowd, null, null, null, null],
            },
          },
        };
      },
    },
    {
      name: 'ARENA_GR_BOOS_TO_CHEER',
      ruleId: 'ARENA_GR_BOOS_TO_CHEER',
      setup: () => {
        const s = activeState({ ...createEmptyLoyalty(), Arena: 4 }, 'G');
        return {
          ...s,
          players: { ...s.players, P1: { ...s.players.P1, resources: { ...s.players.P1.resources, arenaBoos: 2 } } },
        };
      },
    },
    {
      name: 'ARENA_GR_CHEERS_TO_BOO',
      ruleId: 'ARENA_GR_CHEERS_TO_BOO',
      setup: () => {
        const s = activeState({ ...createEmptyLoyalty(), Arena: 4 }, 'G');
        return {
          ...s,
          players: { ...s.players, P1: { ...s.players.P1, resources: { ...s.players.P1.resources, arenaCheers: 2 } } },
        };
      },
    },
    {
      name: 'MACHINES_S_GENERATE',
      ruleId: 'MACHINES_S_GENERATE',
      setup: () => activeState({ ...createEmptyLoyalty(), Machines: 4 }, 'S'),
    },
    {
      name: 'MACHINES_D_RECYCLE',
      ruleId: 'MACHINES_D_RECYCLE',
      setup: () => {
        const s = activeState({ ...createEmptyLoyalty(), Machines: 4 }, 'D');
        return {
          ...s,
          players: {
            ...s.players,
            P1: { ...s.players.P1, hand: [cardById('MC001')], deck: [cardById('MC030')] },
          },
        };
      },
    },
    {
      name: 'MACHINES_G_EXHAUST_FOR_POWER',
      ruleId: 'MACHINES_G_EXHAUST_FOR_POWER',
      setup: () => {
        const s = activeState({ ...createEmptyLoyalty(), Machines: 4 }, 'G');
        const unit = makeBoardInstance('m1', cardById('MC030'), 'P1', 'front', 0, false);
        return {
          ...s,
          players: { ...s.players, P1: { ...s.players.P1, frontSlots: [unit, null, null, null, null] } },
        };
      },
    },
    {
      name: 'MACHINES_R_DISCHARGE_SPELL',
      ruleId: 'MACHINES_R_DISCHARGE_SPELL',
      setup: () => {
        const s = activeState({ ...createEmptyLoyalty(), Machines: 4 }, 'R');
        const spell = makeBoardInstance('ms1', cardById('MC026'), 'P1', 'back', 0, false, { currentDur: 0 });
        return {
          ...s,
          players: {
            ...s.players,
            P1: {
              ...s.players.P1,
              resources: { ...s.players.P1.resources, machinePower: 4 },
              backSlots: [spell, null, null, null, null],
            },
          },
        };
      },
    },
    {
      name: 'MACHINES_E_DISCARD_DRONE',
      ruleId: 'MACHINES_E_DISCARD_DRONE',
      setup: () => {
        const s = activeState({ ...createEmptyLoyalty(), Machines: 4 }, 'E');
        return {
          ...s,
          players: { ...s.players, P1: { ...s.players.P1, discard: [cardById('MC030')] } },
        };
      },
    },
    {
      name: 'GENE_GR_HAND_TO_HUSK',
      ruleId: 'GENE_GR_HAND_TO_HUSK',
      setup: () => {
        const s = activeState({ ...createEmptyLoyalty(), 'Gene Hunters': 4 }, 'G');
        return {
          ...s,
          players: { ...s.players, P1: { ...s.players.P1, hand: [cardById('GH001')] } },
        };
      },
    },
    {
      name: 'GENE_GR_ABSORB_BOARD',
      ruleId: 'GENE_GR_ABSORB_BOARD',
      setup: () => {
        const s = activeState({ ...createEmptyLoyalty(), 'Gene Hunters': 4 }, 'G');
        const host = makeBoardInstance('gh1', cardById('GH001'), 'P1', 'front', 0, false);
        const fodder = makeBoardInstance('gh2', { ...cardById('GH001'), faceState: 'HUSK' }, 'P1', 'front', 1, false);
        return {
          ...s,
          players: { ...s.players, P1: { ...s.players.P1, frontSlots: [host, fodder, null, null, null] } },
        };
      },
    },
    {
      name: 'GENE_L3_MOVE_ANY',
      ruleId: 'GENE_L3_MOVE_ANY',
      setup: () => {
        const s = activeState({ ...createEmptyLoyalty(), 'Gene Hunters': 4 }, 'G');
        const anyCard = dataset.playableCards.find(
          (c) => c.faction === 'Gene Hunters' && c.region === 'Any'
        )!;
        const host = makeBoardInstance('gh1', { ...anyCard, originalOwner: 'P1' }, 'P1', 'front', 0, false);
        return {
          ...s,
          players: { ...s.players, P1: { ...s.players.P1, frontSlots: [host, null, null, null, null] } },
        };
      },
    },
  ];

  for (const tc of cases) {
    const state = tc.setup();
    const entries = getPlayerFactionEffects(state, 'P1');
    const entry = entries.find((e) => e.actionRuleId === tc.ruleId);
    assert.ok(entry, `${tc.name} must appear in FactionEffectsPanel`);
    assert.equal(entry.status, 'READY', `${tc.name} must show READY in FactionEffectsPanel (got ${entry.status}: ${entry.statusLabel})`);
    const after = dispatchWithAutoPass(
      state,
      { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: tc.ruleId },
      catalog,
      true
    );
    assert.equal(after.lastError, null, `${tc.name} must activate cleanly from FactionEffectsPanel without extra params (got: ${after.lastError})`);
  }
});
