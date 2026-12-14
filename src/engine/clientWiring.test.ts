import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedDataset } from '../data/tabs';
import { playCardAsClownFromDiscard } from './arena';
import { destroyBoardCard, obliterateBoardCard } from './damage';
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

test('Token placeholder faces & other-side inspection: Clown uses originalFace (not mimicOriginalCard), plus Purity 1/1 & 2/2, Barracks Recruit, and Generator Spell', () => {
  // 1. Clown token created from discard sets name='Clown', mimicOriginalCard=null, originalFace=rawCard, and reverts cleanly on leave
  let state = activeState({ ...createEmptyLoyalty(), Arena: 4 }, 'G');
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        discard: [cardById('AR001'), cardById('KG006')],
      },
    },
  };
  state = playCardAsClownFromDiscard(state, 'P1', 0);
  const clownSlotIdx = state.players.P1.frontSlots.findIndex((s) => s?.customFlags?.isClownToken);
  assert.ok(clownSlotIdx >= 0, 'Clown token placed in Front overflow slot');
  const clownInst = state.players.P1.frontSlots[clownSlotIdx]!;
  assert.equal(clownInst.card.name, 'Clown');
  assert.equal(clownInst.mimicOriginalCard, null, 'Clown never sets mimicOriginalCard');
  assert.equal(clownInst.card.originalFace?.id, 'AR001');
  assert.equal(clownInst.card.originalFace?.name, 'Taunting Combatant');

  const clownFace = getDisplayFaceInfo(clownInst.card, clownInst);
  assert.equal(clownFace.displayName, 'Clown');
  assert.equal(clownFace.tokenBadge, 'Clown');
  assert.equal(clownFace.underlyingName, 'Taunting Combatant');
  assert.equal(clownFace.underlyingCard?.id, 'AR001');
  assert.equal(clownFace.isTokenFace, true);

  // Destroy Clown #1 -> reverts cleanly to original card in Discard
  state = destroyBoardCard(state, 'P1', 'front', clownSlotIdx, 'P2', 'Clown destroyed');
  assert.equal(state.players.P1.discard[0]?.id, 'AR001');
  assert.equal(state.players.P1.discard[0]?.name, 'Taunting Combatant');
  assert.equal(state.players.P1.discard[0]?.originalFace, undefined);

  // Summon Clown #2 (from KG006) and Obliterate it -> reverts cleanly in Oblivion
  const kg006Idx = state.players.P1.discard.findIndex((c) => c.id === 'KG006');
  state = playCardAsClownFromDiscard(state, 'P1', kg006Idx);
  const clown2Idx = state.players.P1.frontSlots.findIndex((s) => s?.customFlags?.isClownToken);
  state = obliterateBoardCard(state, 'P1', 'front', clown2Idx, 'P2', 'Clown obliterated');
  assert.equal(state.players.P1.oblivion[0]?.id, 'KG006');
  assert.equal(state.players.P1.oblivion[0]?.name, 'Fireball');
  assert.equal(state.players.P1.oblivion[0]?.originalFace, undefined);

  // 2. Purity Token sets customFlags.isPurityToken=true in stack resolution and formats dynamic 1/1 vs 2/2 descriptions
  let zeroFactionState = activeState(createEmptyLoyalty(), 'G');
  const purityGranter = makeBoardInstance('pur-grant', cardById('ZL003'), 'P1', 'back', 0, false, {
    customFlags: { grantsPurityTokenPlay: true },
  });
  zeroFactionState = {
    ...zeroFactionState,
    players: {
      ...zeroFactionState.players,
      P1: {
        ...zeroFactionState.players.P1,
        usesZal: true,
        backSlots: [purityGranter, null, null, null, null],
        hand: [cardById('KG009')], // L4 Kingdom card -> playable as 2/2 Purity Token in 0-faction Zal!
      },
    },
  };
  zeroFactionState = dispatchWithAutoPass(
    zeroFactionState,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0, asPurityToken: true },
    catalog,
    true
  );
  const purity22 = zeroFactionState.players.P1.frontSlots[0]!;
  assert.equal(purity22.customFlags.isPurityToken, true);
  const purity22Face = getDisplayFaceInfo(purity22.card, purity22);
  assert.equal(purity22Face.displayName, 'Purity Token');
  assert.equal(purity22Face.underlyingName, 'Castle');
  assert.equal(purity22Face.underlyingCard?.id, 'KG009');
  assert.match(purity22Face.displayEffects, /^2\/2 /);

  const purity11Card: CardDefinition = {
    ...cardById('AR005'),
    originalFace: cardById('AR005'),
    atk: 1,
    hp: 1,
    effects: '',
  };
  const purity11Inst = makeBoardInstance('pur-11', purity11Card, 'P1', 'front', 1, true, {
    customFlags: { isPurityToken: true },
    effectsDisabled: true,
  });
  const purity11Face = getDisplayFaceInfo(purity11Inst.card, purity11Inst);
  assert.equal(purity11Face.displayName, 'Purity Token');
  assert.equal(purity11Face.underlyingName, 'Fan Favorite');
  assert.match(purity11Face.displayEffects, /^1\/1 /);

  // 3. ZL013 Barracks Recruit (1/2) & ZL018 Generator Spell (3-SPD) display faces + underlyingCard
  let zalState = activeState(createEmptyLoyalty(), 'G');
  zalState = {
    ...zalState,
    players: {
      ...zalState.players,
      P1: {
        ...zalState.players.P1,
        usesZal: true,
        discard: [cardById('KG011')],
        deck: [cardById('KG006'), cardById('KG028')],
      },
    },
  };
  zalState = dispatchWithAutoPass(
    zalState,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('ZL013'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog,
    true
  );
  const recruitInst = zalState.players.P1.frontSlots[0]!;
  const recruitFace = getDisplayFaceInfo(recruitInst.card, recruitInst);
  assert.equal(recruitFace.displayName, 'Barracks Recruit');
  assert.equal(recruitFace.tokenBadge, 'Recruit');
  assert.equal(recruitFace.underlyingName, 'Keep');
  assert.equal(recruitFace.underlyingCard?.id, 'KG011');

  zalState = dispatchWithAutoPass(
    zalState,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('ZL018'), row: 'back', slotIndex: 1, bypassCostChecks: true },
    catalog,
    true
  );
  zalState = { ...zalState, phase: 'S', activePlayer: 'P1', priorityPlayer: 'P1' };
  zalState = dispatchMatchAction(zalState, { type: 'ADVANCE_PHASE' }, catalog);
  const genInst = zalState.players.P1.backSlots[5]!;
  // Advancing S -> D draws top card (KG006), then ZL018 D (Auto) plays next top card (KG028 Archer) as Generator Spell
  const genFace = getDisplayFaceInfo(genInst.card, genInst);
  assert.equal(genFace.displayName, 'Generator Spell');
  assert.equal(genFace.tokenBadge, 'Generator');
  assert.equal(genFace.underlyingName, 'Archer');
  assert.equal(genFace.underlyingCard?.id, 'KG028');
});
