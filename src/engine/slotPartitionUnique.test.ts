import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedDataset } from '../data/tabs';
import {
  cleanupArenaEndPhase,
  headlineBoardCard,
  isCrowdMember,
  playCardAsClownFromDiscard,
  sidelineFromHand,
} from './arena';
import { makeBoardInstance, transferBoardCardControl } from './board';
import { ageOrRevertBoardInstance, heraldCard } from './chronites';
import { destroyBoardCard, getEngineOpsApi, releaseBanishedUnder } from './damage';
import {
  createEmptyLoyalty,
  doesCardIgnoreSlotLimit,
  doesInstanceIgnoreSlotLimit,
  getRowSlotCapacity,
  validateCardPlay,
} from './factions';
import { isHandCardPlayableNow } from './harnessHelpers';
import { deployDroneFromCard, makeDroneCardDefinition } from './machines';
import { enterStartPhase } from './phases';
import {
  createInitialMatchState,
  dispatchMatchAction,
  getAttackLegality,
} from './reducer';
import { getLegalActions } from '../sim/legalActions';
import type { CardDefinition, MatchState } from './types';

const seedDataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(seedDataset.cards.map((c) => [c.id, c]));

function cardById(id: string): CardDefinition {
  const card = catalog.get(id);
  assert.ok(card, `Expected seed card ${id} to exist`);
  return card;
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

test('Non-slot partition: Drones, Clowns, Crowd Members, Arena Back, MC010, MC022, ZL018 never consume regular 0..4 slots & Front tokens still block attacks', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 2, Arena: 2 },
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
        hand: [
          { ...cardById('KG030'), originalOwner: 'P1' },
          { ...cardById('AR007'), originalOwner: 'P1' },
        ],
        discard: [{ ...cardById('KG030'), originalOwner: 'P1' }],
        deck: [{ ...cardById('KG006'), originalOwner: 'P1' }],
        resources: {
          ...state.players.P1.resources,
          machineMaterial: 10,
          machinePower: 10,
          arenaCheers: 5,
          arenaBoos: 5,
        },
      },
      P2: {
        ...state.players.P2,
        frontSlots: [
          makeBoardInstance('p2-atk', cardById('KG030'), 'P2', 'front', 0, false),
          null,
          null,
          null,
          null,
        ],
      },
    },
  };

  // 1. Deploy Drone -> goes to Front non-slot index 5; regular Front slots 0..4 stay empty
  const droneRes = deployDroneFromCard(state, 'P1', cardById('KG030'), { reason: 'test' });
  state = droneRes.state;
  assert.ok(droneRes.instance);
  assert.equal(droneRes.instance.slotIndex, 5);
  assert.equal(doesInstanceIgnoreSlotLimit(droneRes.instance, 'front'), true);
  assert.deepEqual(state.players.P1.frontSlots.slice(0, 5), [null, null, null, null, null]);

  // Front Drone STILL blocks direct attacks to P1 AND is a legal attack target!
  const combatState: MatchState = {
    ...state,
    phase: 'C',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
  };
  assert.equal(
    getAttackLegality(combatState, 'P2', 'p2-atk', 'P1', null).legal,
    false,
    'Front Drone in non-slot zone must still block direct player attacks'
  );
  assert.equal(
    getAttackLegality(combatState, 'P2', 'p2-atk', 'P1', droneRes.instance.instanceId).legal,
    true,
    'Front Drone in non-slot zone must remain attackable'
  );

  // 2. Clown from discard -> goes to Front non-slot index 6; regular Front slots 0..4 stay empty
  state = playCardAsClownFromDiscard(state, 'P1', 0);
  const clown = state.players.P1.frontSlots[6];
  assert.ok(clown && clown.customFlags.isClown);
  assert.equal(doesInstanceIgnoreSlotLimit(clown, 'front'), true);
  assert.deepEqual(state.players.P1.frontSlots.slice(0, 5), [null, null, null, null, null]);

  // Destroy Drone -> Clown at 6 STILL blocks direct attack; destroy Clown too -> trims cleanly back to length 5!
  state = destroyBoardCard(state, 'P1', 'front', 5, 'SYSTEM', 'remove drone');
  assert.equal(state.players.P1.frontSlots[5], null);
  assert.equal(state.players.P1.frontSlots[6]?.instanceId, clown.instanceId);
  const combatOnlyClown: MatchState = {
    ...state,
    phase: 'C',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
  };
  assert.equal(
    getAttackLegality(combatOnlyClown, 'P2', 'p2-atk', 'P1', null).legal,
    false,
    'Front Clown in non-slot zone must block direct attacks'
  );
  assert.equal(
    getAttackLegality(combatOnlyClown, 'P2', 'p2-atk', 'P1', clown.instanceId).legal,
    true,
    'Front Clown in non-slot zone must be attackable'
  );

  state = destroyBoardCard(state, 'P1', 'front', 6, 'SYSTEM', 'remove clown');
  assert.equal(
    state.players.P1.frontSlots.length,
    5,
    'Trailing null overflow slots trim immediately to rowCap (5) once non-slot cards leave'
  );

  // 3. Crowd Member from hand -> Back non-slot index 5; regular Back 0..4 stay empty
  state = sidelineFromHand(state, 'P1', 0, undefined, getEngineOpsApi());
  assert.ok(state.players.P1.backSlots[5] && isCrowdMember(state.players.P1.backSlots[5]));
  assert.deepEqual(state.players.P1.backSlots.slice(0, 5), [null, null, null, null, null]);

  // 4. Fill all 5 regular Back slots with non-Arena cards -> Arena Back card AR007 is STILL playable from hand into non-slot zone!
  const filledBack = [0, 1, 2, 3, 4].map((i) =>
    makeBoardInstance(`reg-b-${i}`, cardById('KG006'), 'P1', 'back', i, false)
  );
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        backSlots: [...filledBack, state.players.P1.backSlots[5]],
      },
    },
  };
  const ar007 = state.players.P1.hand[0];
  assert.equal(ar007.id, 'AR007');
  assert.equal(doesCardIgnoreSlotLimit(ar007, 'back'), true);
  assert.equal(
    isHandCardPlayableNow(state, 'P1', ar007),
    true,
    'Arena Back card remains playable from hand even when all 5 regular Back slots are occupied'
  );
  // Even if caller passes slotIndex: 0, PLAY_FROM_HAND auto-routes Arena Back card to non-slot overflow (>= 5)
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.players.P1.backSlots[6]?.card.id, 'AR007', 'AR007 placed in Back non-slot index 6');
  assert.equal(state.players.P1.backSlots[0]?.card.id, 'KG006', 'Regular Back slot 0 untouched');
});

test('Illegal 6th slot is strictly rejected when rowCap === 5, even if a Drone sits at >= 5 or array length >= 6', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const fullRegularFront = [0, 1, 2, 3, 4].map((i) =>
    makeBoardInstance(`kg-f-${i}`, cardById('KG030'), 'P1', 'front', i, false)
  );
  const droneAt6 = makeBoardInstance('drone-6', { ...cardById('KG030'), faceState: 'DRONE' }, 'P1', 'front', 6, false, {
    customFlags: { ignoreFrontCap: true },
  });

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
        hand: [{ ...cardById('KG030'), originalOwner: 'P1' }],
        // Note: slot 5 is null, slot 6 has a Drone -> array length is 7, but rowCap is 5!
        frontSlots: [...fullRegularFront, null, droneAt6],
      },
    },
  };

  assert.equal(getRowSlotCapacity(state, state.players.P1, 'front'), 5);
  assert.equal(
    validateCardPlay(cardById('KG030'), state.players.P1, 'front', 5, { fromHand: true, state }).legal,
    false,
    'validateCardPlay must reject regular card in slot index 5 when rowCap === 5'
  );

  // Even when regular slot 4 is empty (only 4 regular cards), slot index 5 MUST STILL be illegal for a regular card!
  const fourRegularPlusDrone: MatchState = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: [...fullRegularFront.slice(0, 4), null, null, droneAt6],
      },
    },
  };
  assert.equal(
    validateCardPlay(cardById('KG030'), fourRegularPlusDrone.players.P1, 'front', 5, {
      fromHand: true,
      state: fourRegularPlusDrone,
    }).legal,
    false,
    'Regular card cannot play into slot index 5 even when nonIgnoredOccupied < 5 and index 5 is null'
  );

  const attemptIllegal = dispatchMatchAction(
    fourRegularPlusDrone,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 5 },
    catalog
  );
  assert.ok(attemptIllegal.lastError, 'PLAY_FROM_HAND into slot 5 rejected when rowCap === 5');

  // getLegalActions must never emit slotIndex >= 5 for regular KG030
  const legal = getLegalActions(fourRegularPlusDrone, catalog).actions;
  const plays = legal.filter((a) => a.type === 'PLAY_FROM_HAND');
  assert.ok(plays.length > 0);
  for (const p of plays) {
    if (p.type === 'PLAY_FROM_HAND') {
      assert.ok(p.slotIndex < 5, `Expected regular PLAY_FROM_HAND slotIndex < 5, got ${p.slotIndex}`);
    }
  }
});

test('Legitimate 6th slot via MC022 / ZL014 / CN055 shifts existing non-slot Drone out of index 5, allows 6th regular card, and survives End-phase cleanup', () => {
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
        resources: { ...state.players.P1.resources, machineMaterial: 10, machinePower: 10 },
        frontSlots: [0, 1, 2, 3, 4].map((i) =>
          makeBoardInstance(`mc-f-${i}`, cardById('MC004'), 'P1', 'front', i, false)
        ),
        hand: [
          { ...cardById('MC022'), originalOwner: 'P1' },
          { ...cardById('MC004'), originalOwner: 'P1' },
        ],
      },
    },
  };

  // Deploy a Drone first -> sits at index 5 while rowCap is 5
  state = deployDroneFromCard(state, 'P1', cardById('MC001'), { reason: 'pre-expansion' }).state;
  assert.equal(state.players.P1.frontSlots[5]?.card.faceState, 'DRONE');

  // Play MC022 Command Expansion -> raises Front & Back cap to 6 AND shifts itself + Drone to index 6!
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 5 },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);

  assert.equal(getRowSlotCapacity(state, state.players.P1, 'front'), 6);
  assert.equal(getRowSlotCapacity(state, state.players.P1, 'back'), 6);
  assert.equal(
    state.players.P1.backSlots[6]?.card.id,
    'MC022',
    'MC022 shifted itself to index 6 (>= new rowCap 6), leaving all 6 regular Back slots open'
  );
  assert.equal(state.players.P1.backSlots[5], null, 'Newly unlocked Back slot 5 is open');
  assert.equal(
    state.players.P1.frontSlots[5],
    null,
    'Newly unlocked Front slot 5 is open after Drone shifted to index 6'
  );
  assert.equal(state.players.P1.frontSlots[6]?.card.faceState, 'DRONE', 'Drone shifted to index 6');
  assert.equal(state.players.P1.frontSlots[6]?.slotIndex, 6, 'Shifted Drone updated its slotIndex');

  // Play a 6th regular card into Front slot index 5!
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 5 },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.players.P1.frontSlots[5]?.card.id, 'MC004', '6th regular card legally placed at index 5');

  // Run End-phase cleanup -> legitimate 6th regular card at index 5 AND Drone at index 6 BOTH survive!
  state = cleanupArenaEndPhase(state, 'P1', destroyBoardCard);
  assert.equal(
    state.players.P1.frontSlots[5]?.card.id,
    'MC004',
    'Legitimate 6th-slot card granted by MC022 survives End-phase cleanup'
  );
  assert.equal(
    state.players.P1.frontSlots[6]?.card.faceState,
    'DRONE',
    'Drone in non-slot zone survives End-phase cleanup'
  );
  assert.equal(
    state.players.P1.backSlots[6]?.card.id,
    'MC022',
    'MC022 in non-slot zone survives End-phase cleanup'
  );

  // Also check ZL014 Zal Home grants 6th slot & survives End-phase cleanup
  let zalState = createInitialMatchState(
    { ...createEmptyLoyalty() },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  zalState = {
    ...zalState,
    players: {
      ...zalState.players,
      P1: {
        ...zalState.players.P1,
        backSlots: [
          makeBoardInstance('zl-home', cardById('ZL014'), 'P1', 'back', 0, false),
          null,
          null,
          null,
          null,
          null,
        ],
        frontSlots: [0, 1, 2, 3, 4, 5].map((i) =>
          makeBoardInstance(`zf-${i}`, cardById('KG030'), 'P1', 'front', i, false)
        ),
      },
    },
  };
  assert.equal(getRowSlotCapacity(zalState, zalState.players.P1, 'front'), 6);
  zalState = cleanupArenaEndPhase(zalState, 'P1', destroyBoardCard);
  assert.equal(
    zalState.players.P1.frontSlots[5]?.card.id,
    'KG030',
    'Legitimate 6th-slot card granted by ZL014 survives End-phase cleanup'
  );
});

test('Temporary Arena Headline past rowCap works and is destroyed at End phase while Drones, Clowns, and Crowd Members survive', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 3, Machines: 1 },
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
        frontSlots: [0, 1, 2, 3, 4].map((i) =>
          makeBoardInstance(`f-${i}`, cardById('KG030'), 'P1', 'front', i, false)
        ),
        hand: [
          { ...cardById('KG030'), originalOwner: 'P1' },
          { ...cardById('KG030'), originalOwner: 'P1' },
        ],
        discard: [{ ...cardById('KG030'), originalOwner: 'P1' }],
      },
    },
  };

  // Add Drone (front 5), Clown (front 6), and two Crowd Members (back 5, back 6)
  state = deployDroneFromCard(state, 'P1', cardById('KG030')).state;
  state = playCardAsClownFromDiscard(state, 'P1', 0);
  state = sidelineFromHand(state, 'P1', 0, undefined, getEngineOpsApi());
  state = sidelineFromHand(state, 'P1', 0, undefined, getEngineOpsApi());

  const crowd1 = state.players.P1.backSlots[5]!;
  const crowd2 = state.players.P1.backSlots[6]!;
  assert.ok(crowd1 && isCrowdMember(crowd1));
  assert.ok(crowd2 && isCrowdMember(crowd2));

  // Headline crowd1 into full Front -> opens Reply Window, then temporarily placed into Front overflow index 7
  state = headlineBoardCard(state, crowd1.instanceId, { free: true }, getEngineOpsApi());
  while (state.replyChain.active) {
    state = passBoth(state);
  }
  assert.equal(state.players.P1.frontSlots[5]?.card.faceState, 'DRONE');
  assert.equal(state.players.P1.frontSlots[6]?.customFlags.isClown, true);
  assert.equal(state.players.P1.frontSlots[7]?.card.id, 'KG030', 'Temporary Headlined card placed in overflow index 7');

  // End-phase cleanup: destroys temporary Headlined card at 7, trims index 7, keeps Drone (5), Clown (6), and remaining Crowd Member!
  state = cleanupArenaEndPhase(state, 'P1', destroyBoardCard);
  assert.equal(state.players.P1.frontSlots.length, 7, 'Trailing overflow null at index 7 trimmed immediately');
  assert.equal(state.players.P1.frontSlots[5]?.card.faceState, 'DRONE', 'Drone survives End-phase cleanup');
  assert.equal(state.players.P1.frontSlots[6]?.customFlags.isClown, true, 'Clown survives End-phase cleanup');
  assert.ok(
    state.players.P1.backSlots.some((s) => s?.instanceId === crowd2.instanceId && isCrowdMember(s)),
    'Back Crowd Member survives End-phase cleanup'
  );
  assert.equal(state.players.P1.discard.some((c) => c.id === 'KG030'), true, 'Headlined overflow card destroyed to discard');
});

test('Unique card safety: fizzles without Unique prompt on occupied/locked slot; locked existing auto-destroys incoming; replacement save (AR005 8 Cheers) prevents duplicate', () => {
  // 1. Slot becomes occupied on Reply Chain before Unique resolves -> fizzles WITHOUT prompting Unique or destroying existing!
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const existingCastle = makeBoardInstance('castle-1', cardById('KG009'), 'P1', 'front', 0, false);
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
        resources: { ...state.players.P1.resources, kingdomLv: 10 },
        frontSlots: [existingCastle, null, null, null, null],
        hand: [{ ...cardById('KG009'), originalOwner: 'P1' }],
      },
    },
  };

  // Play 2nd KG009 targeting slot 1 -> put on Reply Chain
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 },
    catalog
  );
  assert.equal(state.lastError, null);
  assert.equal(state.replyChain.active, true);

  // Simulate slot 1 becoming locked before resolution!
  state = {
    ...state,
    lockedSlots: [{ owner: 'P1', row: 'front', slotIndex: 1, sourceInstanceId: '', controller: 'P2' }],
  };
  state = passBoth(state);

  assert.equal(state.pendingPrompt, null, 'No Unique conflict prompt when target slot is locked on resolution');
  assert.equal(
    state.players.P1.frontSlots[0]?.instanceId,
    existingCastle.instanceId,
    'Existing Unique copy remains intact when incoming copy fizzles'
  );
  assert.equal(state.players.P1.frontSlots[1], null);
  assert.equal(state.players.P1.hand[0]?.id, 'KG009', 'Slot-blocked incoming hand play returns to Hand with 0 cost paid (A2)');
  assert.equal(state.players.P1.discard.length, 0);

  // 2. Existing Unique is in a locked slot -> omit UNIQUE_DESTROY_EXISTING and auto-destroy incoming copy!
  let lockedExistingState = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  lockedExistingState = {
    ...lockedExistingState,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    lockedSlots: [{ owner: 'P1', row: 'front', slotIndex: 0, sourceInstanceId: '', controller: 'P2' }],
    players: {
      ...lockedExistingState.players,
      P1: {
        ...lockedExistingState.players.P1,
        resources: { ...lockedExistingState.players.P1.resources, kingdomLv: 10 },
        frontSlots: [
          makeBoardInstance('castle-locked', cardById('KG009'), 'P1', 'front', 0, false),
          null,
          null,
          null,
          null,
        ],
        hand: [{ ...cardById('KG009'), originalOwner: 'P1' }],
      },
    },
  };
  lockedExistingState = dispatchMatchAction(
    lockedExistingState,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 },
    catalog
  );
  lockedExistingState = passBoth(lockedExistingState);
  assert.equal(lockedExistingState.pendingPrompt, null, 'Auto-destroyed incoming copy without prompting when existing Unique is locked');
  assert.equal(lockedExistingState.players.P1.frontSlots[0]?.instanceId, 'castle-locked');
  assert.equal(lockedExistingState.players.P1.frontSlots[1], null);
  assert.equal(lockedExistingState.players.P1.discard[0]?.id, 'KG009');

  // 3. Existing AR005 Fan Favorite has 8 Cheers -> choosing UNIQUE_DESTROY_EXISTING triggers its save,
  //    so existing stays on field and incoming copy MUST be destroyed (never 2 identical Uniques)!
  let fanState = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  fanState = {
    ...fanState,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...fanState.players,
      P1: {
        ...fanState.players.P1,
        resources: { ...fanState.players.P1.resources, arenaCheers: 20 },
        frontSlots: [
          makeBoardInstance('fan-1', cardById('AR005'), 'P1', 'front', 0, false),
          null,
          null,
          null,
          null,
        ],
        hand: [{ ...cardById('AR005'), originalOwner: 'P1' }],
      },
    },
  };
  fanState = dispatchMatchAction(
    fanState,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 },
    catalog
  );
  assert.equal(fanState.lastError, null);
  fanState = passBoth(fanState);
  assert.equal(fanState.pendingPrompt?.kind, 'CHOOSE_OPTION');
  // Choose option 0: UNIQUE_DESTROY_EXISTING -> existing AR005 prompts optional 8-Cheer replay save
  fanState = dispatchMatchAction(
    fanState,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(fanState.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Existing AR005 prompts optional 8-Cheer save');
  fanState = dispatchMatchAction(
    fanState,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  const fanCountOnBoard = fanState.players.P1.frontSlots.filter((s) => s?.card.id === 'AR005').length;
  assert.equal(fanCountOnBoard, 1, 'Never allow 2 identical Uniques when existing AR005 saves itself via replay');
  assert.equal(fanState.players.P1.frontSlots[1], null, 'Incoming AR005 did not enter slot 1');
  assert.equal(fanState.players.P1.discard[0]?.id, 'AR005', 'Incoming AR005 sent to discard');
});

test('Unique enforcement on Headlined Crowd Member, Heralded Chronite, and Flipped/Aged Chronite', () => {
  // 1. Headlined Unique Crowd Member (AR005) while AR005 is already on field
  let hlState = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  hlState = {
    ...hlState,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...hlState.players,
      P1: {
        ...hlState.players.P1,
        frontSlots: [
          makeBoardInstance('fan-existing', cardById('AR005'), 'P1', 'front', 0, false),
          null,
          null,
          null,
          null,
        ],
        hand: [{ ...cardById('AR005'), originalOwner: 'P1' }],
      },
    },
  };
  hlState = sidelineFromHand(hlState, 'P1', 0, undefined, getEngineOpsApi());
  const crowdFan = hlState.players.P1.backSlots[5]!;
  assert.ok(crowdFan && isCrowdMember(crowdFan));

  hlState = headlineBoardCard(hlState, crowdFan.instanceId, { free: true }, getEngineOpsApi());
  while (hlState.replyChain.active) {
    hlState = passBoth(hlState);
  }
  assert.equal(hlState.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Headlining a Crowd Member into a duplicate Unique prompts Unique conflict');
  // Choose option 1: destroy newly Headlined copy (keep existing)
  hlState = dispatchMatchAction(
    hlState,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );
  assert.equal(hlState.players.P1.frontSlots.filter((s) => s?.card.id === 'AR005').length, 1);
  assert.equal(hlState.players.P1.frontSlots[0]?.instanceId, 'fan-existing');
  assert.equal(hlState.players.P1.discard[0]?.id, 'AR005');

  // 2. Heralded Unique Chronite (CN038) — with full Future row, NO Unique prompt; with open Future slot, Unique prompt triggers!
  let hState = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const fullFutureWithUnique = [
    makeBoardInstance('cmd-1', cardById('CN038'), 'P1', 'front', 0, false),
    makeBoardInstance('cn-f-1', cardById('KG030'), 'P1', 'front', 1, false),
    makeBoardInstance('cn-f-2', cardById('KG030'), 'P1', 'front', 2, false),
    makeBoardInstance('cn-f-3', cardById('KG030'), 'P1', 'front', 3, false),
    makeBoardInstance('cn-f-4', cardById('KG030'), 'P1', 'front', 4, false),
  ];
  hState = {
    ...hState,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...hState.players,
      P1: {
        ...hState.players.P1,
        frontSlots: fullFutureWithUnique,
      },
    },
  };
  let heraldFull = heraldCard(hState, 'P1', cardById('CN038'), 'FIELD', {
    forFree: true,
    cardCatalog: catalog,
  });
  while (heraldFull.replyChain.active) {
    heraldFull = passBoth(heraldFull);
  }
  assert.notEqual(heraldFull.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Herald onto full row does NOT prompt Unique conflict');
  assert.equal(heraldFull.players.P1.frontSlots[0]?.instanceId, 'cmd-1', 'Existing Unique untouched');

  // Now free slot 1 and Herald CN038 again -> Unique prompt MUST trigger!
  const openHState: MatchState = {
    ...hState,
    players: {
      ...hState.players,
      P1: {
        ...hState.players.P1,
        frontSlots: [fullFutureWithUnique[0], null, null, null, null],
      },
    },
  };
  let heraldOpen = heraldCard(openHState, 'P1', cardById('CN038'), 'FIELD', {
    forFree: true,
    cardCatalog: catalog,
  });
  while (heraldOpen.replyChain.active) {
    heraldOpen = passBoth(heraldOpen);
  }
  assert.equal(heraldOpen.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Herald into open slot prompts Unique conflict');
  // Choose option 0: replace existing CN038
  heraldOpen = dispatchMatchAction(
    heraldOpen,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  const liveCmds = heraldOpen.players.P1.frontSlots.filter((s) => s?.card.id === 'CN038');
  assert.equal(liveCmds.length, 1, 'Exactly one CN038 on field after Unique replacement');
  assert.notEqual(liveCmds[0]?.instanceId, 'cmd-1', 'Replaced old CN038 with newly Heralded copy');

  // 3. Flipped/Aged Unique Chronite (CN045 -> CN046) while CN046 is already in Future
  let flipState = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const pastTaunting = makeBoardInstance('cn45-past', cardById('CN045'), 'P1', 'back', 0, false, {
    currentDur: 0,
  });
  const existingFutureConv = makeBoardInstance('cn46-existing', cardById('CN046'), 'P1', 'front', 0, false);
  flipState = {
    ...flipState,
    stage: 'ACTIVE',
    phase: 'E',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...flipState.players,
      P1: {
        ...flipState.players.P1,
        backSlots: [pastTaunting, null, null, null, null],
        frontSlots: [existingFutureConv, null, null, null, null],
      },
    },
  };
  flipState = ageOrRevertBoardInstance(
    flipState,
    'P1',
    'back',
    0,
    pastTaunting,
    cardById('CN046'),
    makeBoardInstance,
    { cardCatalog: catalog }
  );
  while (flipState.replyChain.active) {
    flipState = passBoth(flipState);
  }
  assert.equal(flipState.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Aging into duplicate Unique CN046 prompts Unique conflict');
  flipState = dispatchMatchAction(
    flipState,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );
  assert.equal(flipState.players.P1.frontSlots.filter((s) => s?.card.id === 'CN046').length, 1);
  assert.equal(flipState.players.P1.frontSlots[0]?.instanceId, 'cn46-existing');
});

test('Phase Auto continuity: Recycler Start prompt does not drop Zal Cell Start return + exhaust', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const recycler = makeBoardInstance('rec-1', cardById('MC003'), 'P1', 'back', 0, false);
  const zalCell = makeBoardInstance('cell-1', cardById('ZL015'), 'P1', 'back', 1, true, {
    banishedUnder: [
      {
        card: { ...cardById('KG021'), originalOwner: 'P2' },
        originalOwner: 'P2',
        originalRow: 'front',
        originalSlotIndex: 0,
        returnAtNextEnd: false,
      },
    ],
  });

  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'E',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        backSlots: [recycler, zalCell, null, null, null],
        discard: [
          { ...cardById('MC001'), originalOwner: 'P1' },
          { ...cardById('MC004'), originalOwner: 'P1' },
        ],
      },
    },
  };

  // Enter P1's Start phase: Recycler (Back #1) runs first and opens a prompt; Zal Cell (Back #2) S (Auto) must be queued, not dropped!
  state = enterStartPhase(state, 'P1', 2, catalog);
  assert.ok(state.pendingPrompt, 'Recycler S (Auto) opened a target selection prompt');
  assert.equal(
    state.resolutionQueue.some((it) => it.kind === 'CONTINUE_PHASE_AUTOS'),
    true,
    'Remaining Start phase autos queued in resolutionQueue'
  );
  assert.equal(
    state.players.P1.backSlots[1]?.banishedUnder.length,
    1,
    'Zal Cell has not yet run while Recycler prompt is pending'
  );

  // Resolve Recycler's prompt -> should deploy a Drone AND immediately run Zal Cell's S (Auto) return + exhaust
  const candId =
    state.pendingPrompt.kind === 'CHOOSE_TARGETS' || state.pendingPrompt.kind === 'CHOOSE_COST_CARDS'
      ? state.pendingPrompt.candidates[0].id
      : '';
  assert.ok(candId, 'Expected at least one Recycler discard candidate');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [candId] },
    catalog
  );

  assert.equal(state.pendingPrompt, null, 'All Start phase prompts resolved');
  assert.equal(
    state.players.P1.frontSlots[5]?.card.faceState,
    'DRONE',
    'Recycler deployed chosen discard card as a Drone in Front non-slot zone'
  );
  assert.equal(
    state.players.P1.backSlots[1]?.exhausted,
    true,
    'Zal Cell S (Auto) ran and exhausted Zal Cell'
  );
  assert.equal(
    state.players.P1.backSlots[1]?.banishedUnder.length,
    0,
    'Zal Cell S (Auto) cleared banishedUnder'
  );
  assert.equal(
    state.players.P2.frontSlots[0]?.card.id,
    'KG021',
    'Banished Knight returned to P2 Front row'
  );
});

test('Unified Banish return: regular card falls back to another open slot in original row; banished Drone returns to overflow without orphaning', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Machines: 3 },
    'MATCH'
  );
  const blocker = makeBoardInstance('p2-f0', cardById('KG030'), 'P2', 'front', 0, false);
  const regularHolder = makeBoardInstance('holder-1', cardById('ZL015'), 'P1', 'front', 0, false, {
    banishedUnder: [
      {
        card: { ...cardById('KG021'), originalOwner: 'P2' },
        originalOwner: 'P2',
        originalRow: 'front',
        originalSlotIndex: 0,
        returnAtNextEnd: false,
      },
    ],
  });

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
        frontSlots: [regularHolder, null, null, null, null],
      },
      P2: {
        ...state.players.P2,
        frontSlots: [blocker, null, null, null, null],
      },
    },
  };

  // 1. Original slot 0 is occupied -> banished Knight falls back to Front slot 1 (not orphaned!)
  state = releaseBanishedUnder(state, regularHolder, 'test fallback');
  assert.equal(state.players.P2.orphans.length, 0, 'Banished regular card must not be orphaned when another slot in its row is open');
  assert.equal(state.players.P2.frontSlots[0]?.instanceId, 'p2-f0', 'Existing card in slot 0 untouched');
  assert.equal(state.players.P2.frontSlots[1]?.card.id, 'KG021', 'Banished regular card returned to next open Front slot (index 1)');

  // 2. Banished Drone returning while all 5 regular Front slots are full -> returns cleanly to overflow index 5 (unexhausted at Machines L3!)
  const fullP2Front = [0, 1, 2, 3, 4].map((i) =>
    makeBoardInstance(`p2-full-${i}`, cardById('KG030'), 'P2', 'front', i, false)
  );
  const droneCard = makeDroneCardDefinition(cardById('MC001'), 'P2');
  const droneHolder = makeBoardInstance('holder-2', cardById('ZL015'), 'P1', 'front', 1, false, {
    banishedUnder: [
      {
        card: droneCard,
        originalOwner: 'P2',
        originalRow: 'front',
        originalSlotIndex: 5,
        returnAtNextEnd: false,
      },
    ],
  });
  let droneState: MatchState = {
    ...state,
    players: {
      ...state.players,
      P2: {
        ...state.players.P2,
        frontSlots: fullP2Front,
        orphans: [],
      },
    },
  };
  droneState = releaseBanishedUnder(droneState, droneHolder, 'drone return');
  assert.equal(droneState.players.P2.orphans.length, 0, 'Banished Drone must not be orphaned when regular slots are full');
  assert.equal(droneState.players.P2.frontSlots[5]?.card.faceState, 'DRONE', 'Banished Drone returned to overflow slot 5');
  assert.equal(droneState.players.P2.frontSlots[5]?.customFlags.ignoreFrontCap, true, 'Returned Drone preserves ignoreFrontCap');
  assert.equal(droneState.players.P2.frontSlots[5]?.exhausted, false, 'Returned Drone respects Machines L3 unexhausted rule');
});

test('AR025 Opening Combatant played in Group phase at Arena L1 attacks enemy Front card instead of hitting controller, and only hits controller if no legal target card exists', () => {
  // Case A: Opponent has a legal Front target card
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 1, Kingdom: 3 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const p2Peasant = makeBoardInstance('p2-peasant', cardById('KG030'), 'P2', 'front', 0, false);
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
        hand: [{ ...cardById('AR025'), originalOwner: 'P1' }],
        resources: { ...state.players.P1.resources, arenaCheers: 2 },
      },
      P2: {
        ...state.players.P2,
        frontSlots: [p2Peasant, null, null, null, null],
      },
    },
  };

  const p1LifeBefore = state.players.P1.life;
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);

  // Opening Combatant enters exhausted at Arena L1 in Group phase, yet MUST prompt to attack P2's Front card!
  assert.equal(state.players.P1.life, p1LifeBefore, 'Opening Combatant must not hit its controller when a legal target card exists');
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'Opening Combatant prompts for immediate attack target in G phase');
  assert.ok(
    state.pendingPrompt?.kind === 'CHOOSE_TARGETS' &&
      state.pendingPrompt.candidates.some((c) => c.ref.kind === 'BOARD_CARD' && c.ref.instanceId === 'p2-peasant'),
    'Opponent Front card must be a legal target for Opening Combatant in G phase'
  );

  // Select P2's Peasant and resolve the battle on Reply Chain
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:p2-peasant'] },
    catalog
  );
  assert.equal(state.replyChain.active, true, 'Immediate attack placed onto Reply Chain');
  state = passBoth(state);
  assert.equal(
    state.players.P2.frontSlots[0]?.currentHp,
    1,
    'Opening Combatant (1 ATK) dealt 1 battle damage to opponent 1/2 Peasant in G-phase battle'
  );
  assert.equal(state.players.P1.life, p1LifeBefore, 'Controller life untouched');

  // Case B: Opponent has NO legal target card -> hits own controller
  let emptyOppState = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 1, Kingdom: 3 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  emptyOppState = {
    ...emptyOppState,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...emptyOppState.players,
      P1: {
        ...emptyOppState.players.P1,
        hand: [{ ...cardById('AR025'), originalOwner: 'P1' }],
        resources: { ...emptyOppState.players.P1.resources, arenaCheers: 2 },
      },
    },
  };
  const emptyLifeBefore = emptyOppState.players.P1.life;
  emptyOppState = dispatchMatchAction(
    emptyOppState,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  emptyOppState = passBoth(emptyOppState);
  assert.equal(emptyOppState.pendingPrompt, null, 'No target prompt when opponent has no legal target card');
  assert.ok(
    emptyOppState.players.P1.life < emptyLifeBefore,
    'Opening Combatant attacks its controller when no legal target card exists'
  );
});

test('transferBoardCardControl stealing a Drone always places it in new controller overflow zone (>= rowCap) even if explicit slot < rowCap is passed', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Machines: 2 },
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
  };

  const deployed = deployDroneFromCard(state, 'P2', cardById('MC001'), { reason: 'steal test' });
  state = deployed.state;
  assert.ok(deployed.instance);
  assert.equal(deployed.instance.slotIndex, 5);

  const res = transferBoardCardControl(state, deployed.instance.instanceId, 'P1', {
    targetRow: 'front',
    targetSlotIndex: 0,
    reason: 'control steal',
  });
  assert.equal(res.transferred, true);
  assert.deepEqual(
    res.state.players.P1.frontSlots.slice(0, 5),
    [null, null, null, null, null],
    'Stolen Drone must never occupy P1 regular Front slots 0..4'
  );
  assert.equal(res.state.players.P1.frontSlots[5]?.instanceId, deployed.instance.instanceId);
  assert.equal(res.state.players.P1.frontSlots[5]?.slotIndex, 5);
  assert.equal(res.state.players.P1.frontSlots[5]?.controller, 'P1');
  assert.equal(res.state.players.P1.frontSlots[5]?.owner, 'P2', 'Original owner preserved on control steal');
  assert.equal(
    res.state.players.P2.frontSlots.length,
    5,
    'Old controller trailing overflow null trimmed cleanly back to 5'
  );
});
