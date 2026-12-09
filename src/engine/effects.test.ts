import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyLoyalty } from './factions';
import { createInitialMatchState, dispatchMatchAction } from './reducer';
import { getScriptedCardCount } from './effects';
import { createSeedDataset } from '../data/tabs';
import type { CardDefinition, MatchState } from './types';

const seedDataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(seedDataset.cards.map((c) => [c.id, c]));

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

test('Card Effect Registry covers core cards across Kingdom, Chronites, Arena, and Sorcerers', () => {
  assert.ok(getScriptedCardCount() >= 25, 'Expected at least 25 scripted cards in Milestone #2');
});

test('(Play) auto-ops: Archer enters unexhausted; Excite Crowd & Rile Crowd award Cheer/Boo', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Arena: 4 },
    'SANDBOX'
  );

  // Raise Kingdom LV to 2 and play KG028 Archer -> enters UNEXHAUSTED via (Play): UNEXHAUST_SELF
  state = dispatchMatchAction(state, { type: 'ADJUST_RESOURCE', player: 'P1', key: 'kingdomLv', delta: 1 }, catalog);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('KG028'), row: 'front', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P1.frontSlots[0]?.card.id, 'KG028');
  assert.equal(state.players.P1.frontSlots[0]?.exhausted, false, 'Archer (Play) unexhausts itself');

  // Switch priority to P2 and play AR007 Excite Crowd (+1 Cheer) and AR010 Rile Crowd (+1 Boo)
  state = dispatchMatchAction(state, { type: 'SET_PRIORITY_PLAYER', player: 'P2' }, catalog);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('AR007'), row: 'back', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P2.resources.arenaCheers, 1);

  state = dispatchMatchAction(state, { type: 'SET_PRIORITY_PLAYER', player: 'P2' }, catalog);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('AR010'), row: 'back', slotIndex: 1 },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P2.resources.arenaBoos, 1);
});

test('Sequential multi-op targeting: KG006 Fireball deals 2 DMG to a card then prompts 1 DMG to any target', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Arena: 4 },
    'SANDBOX'
  );
  state = dispatchMatchAction(state, { type: 'ADJUST_RESOURCE', player: 'P1', key: 'kingdomLv', delta: 3 }, catalog);

  // Put a 1-HP vanilla Arena fighter on P2 Front Slot 0 (AR030 Lost Crowd Member is 2/1 -> dies to 2 DMG)
  state = dispatchMatchAction(state, { type: 'SET_PRIORITY_PLAYER', player: 'P2' }, catalog);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('AR030'), row: 'front', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  assert.ok(state.players.P2.frontSlots[0]);

  // P1 plays KG006 Fireball
  state = dispatchMatchAction(state, { type: 'SET_PRIORITY_PLAYER', player: 'P1' }, catalog);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('KG006'), row: 'back', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);

  // Step 1 prompt: Deal 2 DMG to a board card -> target P2's Lost Crowd Member
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const combatantCand = state.pendingPrompt!.candidates.find((c) =>
    c.label.includes('Lost Crowd Member')
  );
  assert.ok(combatantCand);

  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [combatantCand.id] },
    catalog
  );

  // Opening Combatant destroyed! And Step 2 prompt immediately opens for 1 DMG to ANY_TARGET
  assert.equal(state.players.P2.frontSlots[0], null);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const p2PlayerCand = state.pendingPrompt!.candidates.find((c) => c.id === 'player:P2');
  assert.ok(p2PlayerCand);

  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [p2PlayerCand.id] },
    catalog
  );

  assert.equal(state.pendingPrompt, null);
  assert.equal(state.players.P2.life, 9, 'Fireball second hit dealt 1 damage to P2 player HP');
});

test('Board activatable abilities: Archer (Exh), Crossbowman OPT (Use), Quarry deck search, and Farmstead CHOOSE_ONE + E (Auto)', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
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
        resources: { ...state.players.P1.resources, kingdomLv: 5 },
        deck: [cardById('KG030'), cardById('KG012'), cardById('KG028')],
        hand: [],
      },
    },
  };

  // Place Archer (KG028), Crossbowman (KG026), Quarry (KG008), Farmstead (KG012)
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: cardById('KG028'), row: 'front', slotIndex: 0 }, catalog);
  state = passBoth(state);
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: cardById('KG026'), row: 'front', slotIndex: 1 }, catalog);
  state = passBoth(state);
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: cardById('KG008'), row: 'back', slotIndex: 0 }, catalog);
  state = passBoth(state);
  state = dispatchMatchAction(state, { type: 'PLAY_CARD', player: 'P1', card: cardById('KG012'), row: 'back', slotIndex: 1 }, catalog);
  state = passBoth(state);

  const archerId = state.players.P1.frontSlots[0]!.instanceId;
  const crossbowId = state.players.P1.frontSlots[1]!.instanceId;
  const quarryId = state.players.P1.backSlots[0]!.instanceId;
  const farmsteadId = state.players.P1.backSlots[1]!.instanceId;

  // 1. Archer G/R (Exh): exhausts Archer immediately & deals 1 DMG to P2 after priority passes
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: archerId, abilityId: 'kg028-exh-ping' },
    catalog
  );
  assert.equal(state.players.P1.frontSlots[0]?.exhausted, true, 'Exh ability exhausts card on activation');
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['player:P2'] },
    catalog
  );
  assert.equal(state.players.P2.life, 9);

  // 2. Crossbowman G/R (Use) OPT: activates once, blocked second time same turn
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: crossbowId, abilityId: 'kg026-use-bolt' },
    catalog
  );
  state = passBoth(state);
  // Target Archer (2 HP) -> destroys Archer
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const archerTarget = state.pendingPrompt!.candidates.find((c) => c.label.includes('Archer'));
  assert.ok(archerTarget);
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [archerTarget.id] },
    catalog
  );
  assert.equal(state.players.P1.frontSlots[0], null, 'Crossbowman 2 DMG destroyed Archer');

  // Second Crossbowman activation blocked by OPT
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: crossbowId, abilityId: 'kg026-use-bolt' },
    catalog
  );
  assert.ok(state.lastError?.includes('OPT'));

  // 3. Quarry G (Use): searches deck for Building (KG012 Farmstead) and adds it to hand
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: quarryId, abilityId: 'kg008-search-building' },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const farmCand = state.pendingPrompt!.candidates.find((c) => c.label.includes('Farmstead'));
  assert.ok(farmCand);
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [farmCand.id] },
    catalog
  );
  assert.equal(state.players.P1.hand.some((c) => c.id === 'KG012'), true);

  // 4. Advance G -> C -> R; Farmstead (Building) entered ready -> activate R (Exh) CHOOSE_ONE (+1 Player HP)
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // C
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // R
  assert.equal(state.players.P1.backSlots[1]?.exhausted, false, 'Building enters play unexhausted');
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: farmsteadId, abilityId: 'kg012-r-boost' },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(state.players.P1.life, 11, 'Farmstead Option 0 raised P1 HP from 10 to 11');

  // 5. Advance R -> E -> Farmstead E (Auto) draws 1 card!
  const handBeforeEnd = state.players.P1.hand.length;
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // E
  assert.equal(state.players.P1.hand.length, handBeforeEnd + 1, 'Farmstead E (Auto) drew 1 card');
});

test('(Hand) Repliable abilities: SR009 Dispel cancels a Spell on stack; SR004 Regenerate returns bottom discard & +2 HP', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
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
        resources: { ...state.players.P1.resources, kingdomLv: 4 },
        hand: [cardById('KG006')],
      },
      P2: {
        ...state.players.P2,
        deck: [cardById('SR018'), cardById('SR013')],
        discard: [cardById('SR014')],
        hand: [cardById('SR009'), cardById('SR004')],
      },
    },
  };

  // P1 plays Fireball (SPD 2 Spell) from hand
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  // P1 passes priority -> P2 replies with SR009 Dispel (SPD 3 (Hand) Repliable: obliterate + mill 1)
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P2', handIndex: 0, abilityId: 'sr009-hand-dispel' },
    catalog
  );
  assert.equal(state.players.P2.oblivion.length, 2, 'Dispel obliterated itself + top card of deck');

  // Both pass -> Dispel resolves first and prompts P2 to cancel Fireball
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const fireballCand = state.pendingPrompt!.candidates.find((c) => c.label.includes('Fireball'));
  assert.ok(fireballCand);
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [fireballCand.id] },
    catalog
  );

  assert.equal(state.players.P1.backSlots[0], null, 'Dispelled Fireball never entered the board');
  assert.equal(state.players.P1.discard.some((c) => c.id === 'KG006'), true);

  // Outside a Reply Opportunity on P1's turn, P2 cannot activate Repliable SR004 Regenerate
  const illegalOppRegen = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P2', handIndex: 0, abilityId: 'sr004-hand-regen' },
    catalog
  );
  assert.ok(illegalOppRegen.lastError !== null, 'Repliable hand effect blocked on opponent turn outside Reply Opportunity');
  assert.equal(illegalOppRegen.players.P2.life, 10);

  // On P2's own turn, P2 activates SR004 Regenerate from hand (index 0) -> returns bottom discard (SR014) + gains 2 HP!
  state = { ...state, activePlayer: 'P2', priorityPlayer: 'P2' };
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P2', handIndex: 0, abilityId: 'sr004-hand-regen' },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P2.life, 12, 'Regenerate raised P2 HP from 10 to 12');
  assert.equal(state.players.P2.hand.some((c) => c.id === 'SR014'), true, 'Bottom discard card returned to hand');
  assert.equal(state.players.P2.oblivion.some((c) => c.id === 'SR004'), true);
});

test('Temporary ATK modifier & Chronites DUR modifier: AR002 Showoff reverts ATK on Regroup; CN003 Extend adds +2 DUR', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Chronites: 4 },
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
        hand: [cardById('AR002')],
        resources: { ...state.players.P1.resources, arenaBoos: 2 },
      },
    },
  };

  // Play AR002 Showoff (costs 2B, ATK 2 / HP 3) from hand onto P1 Front Slot 0
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P1.resources.arenaBoos, 0, 'Showoff spent 2 Boos');
  const showoffId = state.players.P1.frontSlots[0]!.instanceId;
  const origAtk = state.players.P1.frontSlots[0]!.currentAtk;
  assert.equal(origAtk, 2);

  // Advance G -> C and activate Showoff C (Use): ATK -> 0 until R, +2 Boos
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(state.phase, 'C');
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: showoffId, abilityId: 'ar002-c-showoff' },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P1.frontSlots[0]?.currentAtk, 0);
  assert.equal(state.players.P1.resources.arenaBoos, 2);

  // Advance C -> R -> Showoff ATK MUST automatically restore to 2!
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(state.phase, 'R');
  assert.equal(state.players.P1.frontSlots[0]?.currentAtk, 2, 'Showoff ATK restored on Regroup');

  // Switch to Sandbox P2 Chronites to test CN003 Extend (+2 DUR on CN039 Anomaly α)
  let cState = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  cState = dispatchMatchAction(
    cState,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN039'), row: 'back', slotIndex: 0 },
    catalog
  );
  cState = passBoth(cState);
  const startDur = cState.players.P1.backSlots[0]!.currentDur!;

  cState = dispatchMatchAction(
    cState,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN003'), row: 'back', slotIndex: 1 },
    catalog
  );
  cState = passBoth(cState);
  assert.equal(cState.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const anomalyCand = cState.pendingPrompt!.candidates.find((c) => c.label.includes('Anomaly'));
  assert.ok(anomalyCand);
  cState = dispatchMatchAction(
    cState,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [anomalyCand.id] },
    catalog
  );
  assert.equal(cState.players.P1.backSlots[0]?.currentDur, startDur + 2, 'CN003 Extend added +2 DUR');
});
