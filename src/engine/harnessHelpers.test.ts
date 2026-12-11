import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedDataset } from '../data/tabs';
import { createEmptyLoyalty } from './factions';
import { getPlayerFactionEffects } from './factionEffects';
import {
  dispatchWithAutoPass,
  getBoardCardActivations,
  getBoardCardAttackReadiness,
  getHandCardActivations,
  isHandCardPlayableNow,
  passBothAndResolve,
} from './harnessHelpers';
import { createInitialMatchState, dispatchMatchAction, makeBoardInstance } from './reducer';
import type { CardDefinition, MatchState } from './types';

const dataset = createSeedDataset();
const cardCatalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));

function cardById(id: string): CardDefinition {
  const card = cardCatalog.get(id);
  assert.ok(card, `Card ${id} should exist in seed dataset`);
  return card;
}

function makeActiveMatch(
  p1Loyalty = { ...createEmptyLoyalty(), Kingdom: 4 },
  p2Loyalty = { ...createEmptyLoyalty(), Sorcerers: 4 },
  phase: MatchState['phase'] = 'G'
): MatchState {
  const base = createInitialMatchState(p1Loyalty, p2Loyalty, 'MATCH');
  return {
    ...base,
    stage: 'ACTIVE',
    phase,
    activePlayer: 'P1',
    priorityPlayer: 'P1',
  };
}

test('dispatchWithAutoPass resolves card plays in one step when ON and keeps Undo clean', () => {
  let state = makeActiveMatch();
  const wealth = cardById('KG007'); // LV2 Back Spell
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        resources: { ...state.players.P1.resources, kingdomLv: 2 },
        hand: [wealth],
        deck: [cardById('KG026')],
      },
    },
  };

  // Auto-pass OFF: playing opens reply chain without resolving yet
  const manualNext = dispatchWithAutoPass(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    cardCatalog,
    false
  );
  assert.equal(manualNext.replyChain.active, true);
  assert.equal(manualNext.players.P1.backSlots[0], null);

  // Pass Both resolves manual chain cleanly
  const manualResolved = passBothAndResolve(manualNext, cardCatalog);
  assert.equal(manualResolved.replyChain.active, false);
  assert.equal(manualResolved.players.P1.backSlots[0]?.card.id, 'KG007');

  // Auto-pass ON: playing resolves immediately onto board
  const autoNext = dispatchWithAutoPass(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    cardCatalog,
    true
  );
  assert.equal(autoNext.replyChain.active, false);
  assert.equal(autoNext.players.P1.backSlots[0]?.card.id, 'KG007');
  assert.equal(autoNext.history.length, 1, 'Should store a single clean history entry');

  // Undo restores directly to pre-play state without re-triggering auto-pass
  const undone = dispatchWithAutoPass(autoNext, { type: 'UNDO' }, cardCatalog, true);
  assert.equal(undone.replyChain.active, false);
  assert.equal(undone.players.P1.backSlots[0], null);
  assert.equal(undone.players.P1.hand.length, 1);
});

test('dispatchWithAutoPass pauses cleanly when a resolving card opens a target prompt', () => {
  let state = makeActiveMatch();
  const arrow = cardById('KG026');
  const barrier = cardById('KG002'); // LV7 Back Spell
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        resources: { ...state.players.P1.resources, kingdomLv: 7 },
        hand: [barrier, arrow],
      },
    },
  };

  const afterPlay = dispatchWithAutoPass(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    cardCatalog,
    true
  );

  assert.equal(afterPlay.replyChain.active, false);
  assert.equal(afterPlay.players.P1.backSlots[0]?.card.id, 'KG002');
  assert.ok(afterPlay.pendingPrompt !== null, 'Barrier (Play) should pause at target prompt');
  assert.equal(afterPlay.pendingPrompt?.kind, 'CHOOSE_TARGETS');
});

test('getBoardCardActivations and getHandCardActivations accurately reflect phase, exhaust, MP, and reply legality', () => {
  let state = makeActiveMatch();
  const wealth = cardById('KG007'); // LV2 Back Spell with G/R (Hand) & G (Use) board ability
  const siphon = cardById('SR002'); // 1MP Back Spell with G/R (Exh) Drain up to 3

  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        resources: { ...state.players.P1.resources, kingdomLv: 2 },
        hand: [wealth],
        deck: [cardById('KG015')],
      },
    },
  };

  // In G phase, Wealth in P1 hand has an activatable (Hand) ability
  const handEvalG = getHandCardActivations(state, 'P1', wealth);
  assert.equal(handEvalG.length, 1);
  assert.equal(handEvalG[0].activatableNow, true);
  assert.equal(isHandCardPlayableNow(state, 'P1', wealth), true);

  // In C phase, Wealth in P1 hand is NOT activatable (G/R only)
  const stateC: MatchState = { ...state, phase: 'C' };
  const handEvalC = getHandCardActivations(stateC, 'P1', wealth);
  assert.equal(handEvalC[0].activatableNow, false);
  assert.match(handEvalC[0].disabledReason ?? '', /G\/R/);

  // Place Wealth on P1 back slot via auto-pass
  const withWealthOnBoard = dispatchWithAutoPass(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    cardCatalog,
    true
  );
  const wealthInst = withWealthOnBoard.players.P1.backSlots[0]!;
  const boardEvalG = getBoardCardActivations(withWealthOnBoard, 'P1', wealthInst);
  assert.equal(boardEvalG.length, 1);
  assert.equal(boardEvalG[0].activatableNow, true);

  // In R phase, Wealth's G (Use) is not activatable
  const boardEvalR = getBoardCardActivations({ ...withWealthOnBoard, phase: 'R' }, 'P1', wealthInst);
  assert.equal(boardEvalR[0].activatableNow, false);
  assert.match(boardEvalR[0].disabledReason ?? '', /G only/);

  // Place Siphon on P2 back slot with 0 MP vs 1 attached MP on P2's G turn
  let p2State = makeActiveMatch(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'G'
  );
  p2State = {
    ...p2State,
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...p2State.players,
      P2: {
        ...p2State.players.P2,
        hand: [siphon, { ...cardById('SR001'), isMpCard: true }],
      },
    },
  };
  p2State = dispatchWithAutoPass(
    p2State,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'back', slotIndex: 0 },
    cardCatalog,
    true
  );
  const siphonInst = p2State.players.P2.backSlots[0]!;
  // 0 attached MP -> disabled with Needs 1 MP
  const siphonEvalNoMp = getBoardCardActivations(p2State, 'P2', siphonInst);
  assert.equal(siphonEvalNoMp[0].activatableNow, false);
  assert.match(siphonEvalNoMp[0].disabledReason ?? '', /Needs 1 MP/);

  // Attach 1 MP -> now activatable!
  const withMp: MatchState = {
    ...p2State,
    players: {
      ...p2State.players,
      P2: {
        ...p2State.players.P2,
        backSlots: [
          { ...siphonInst, attachedMp: [{ ...cardById('SR001'), isMpCard: true }] },
          null,
          null,
          null,
          null,
        ],
      },
    },
  };
  const siphonEvalWithMp = getBoardCardActivations(withMp, 'P2', withMp.players.P2.backSlots[0]!);
  assert.equal(siphonEvalWithMp[0].activatableNow, true);

  // Ready Front minion in Combat phase can attack; exhausted cannot
  const frontMinion = cardById('KG021');
  let combatState = makeActiveMatch(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'G'
  );
  combatState = {
    ...combatState,
    players: {
      ...combatState.players,
      P1: {
        ...combatState.players.P1,
        resources: { ...combatState.players.P1.resources, kingdomLv: 5 },
        hand: [frontMinion],
      },
    },
  };
  combatState = dispatchWithAutoPass(
    combatState,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    cardCatalog,
    true
  );
  const minionInst = combatState.players.P1.frontSlots[0]!;
  const exhCheck = getBoardCardAttackReadiness({ ...combatState, phase: 'C' }, 'P1', minionInst);
  assert.equal(exhCheck.canAttackNow, false);
  assert.equal(exhCheck.blockReason, 'Exhausted');

  const readyCheck = getBoardCardAttackReadiness(
    { ...combatState, phase: 'C' },
    'P1',
    { ...minionInst, exhausted: false }
  );
  assert.equal(readyCheck.canAttackNow, true);
});

test('getPlayerFactionEffects tracks Kingdom L4 and Sorcerers L4 active, ready, used, inactive, and locked states', () => {
  // Start phase for Kingdom L4 P1
  let state = makeActiveMatch(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'S'
  );

  const kgEffectsS = getPlayerFactionEffects(state, 'P1');
  const kgSLevelUp = kgEffectsS.find((e) => e.actionRuleId === 'KINGDOM_S_LEVEL_UP');
  const kgEDiscard = kgEffectsS.find((e) => e.actionRuleId === 'KINGDOM_E_DISCARD_LEVEL');
  const kgL4Draw = kgEffectsS.find((e) => e.id === 'kg-l4-s-draw');

  assert.equal(kgSLevelUp?.status, 'READY', 'Kingdom L2 S (Use) should be READY in Start phase');
  assert.equal(kgEDiscard?.status, 'INACTIVE', 'Kingdom E (Use) should be INACTIVE in Start phase');
  assert.equal(kgL4Draw?.status, 'USED', 'Kingdom L4 S (Auto) already ran on turn start');

  // Activate Kingdom L2 S (Use) via auto-pass -> transitions to USED
  state = dispatchWithAutoPass(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'KINGDOM_S_LEVEL_UP' },
    cardCatalog,
    true
  );
  const kgEffectsAfterS = getPlayerFactionEffects(state, 'P1');
  assert.equal(
    kgEffectsAfterS.find((e) => e.actionRuleId === 'KINGDOM_S_LEVEL_UP')?.status,
    'USED'
  );
  assert.equal(
    kgEffectsAfterS.find((e) => e.actionRuleId === 'KINGDOM_E_DISCARD_LEVEL')?.status,
    'USED',
    'Once leveled this turn, Kingdom E (Use) should show as already leveled/USED'
  );

  // Check Sorcerers L4 on P2's G phase with 3 Hand MP and deck cards
  let srState = makeActiveMatch(
    { ...createEmptyLoyalty(), Kingdom: 1 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'G'
  );
  srState = {
    ...srState,
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...srState.players,
      P2: {
        ...srState.players.P2,
        hand: [
          { ...cardById('SR001'), isMpCard: true },
          { ...cardById('SR002'), isMpCard: true },
          { ...cardById('SR003'), isMpCard: true },
          cardById('SR004'),
        ],
        deck: [cardById('SR005')],
      },
    },
  };

  // Kingdom L1 P1 should show L2 and L4 rules as LOCKED
  const kgL1Effects = getPlayerFactionEffects(srState, 'P1');
  assert.equal(kgL1Effects.find((e) => e.id === 'kg-l2-s-use')?.status, 'LOCKED');
  assert.equal(kgL1Effects.find((e) => e.id === 'kg-l4-s-draw')?.status, 'LOCKED');

  // Sorcerers L4 P2 should show 3 MP -> Draw 1 READY and Hand -> MP READY
  const srEffectsG = getPlayerFactionEffects(srState, 'P2');
  assert.equal(
    srEffectsG.find((e) => e.actionRuleId === 'SORCERERS_GR_DISCARD_3MP_DRAW_1')?.status,
    'READY'
  );
  assert.equal(srEffectsG.find((e) => e.id === 'sr-gr-hand-mp')?.status, 'READY');
  assert.equal(srEffectsG.find((e) => e.id === 'sr-l4-back-draw')?.status, 'ACTIVE');

  // Check Sorcerers L1 Field -> MP OPT spent transitions to USED
  let srL1State = makeActiveMatch(
    { ...createEmptyLoyalty(), Sorcerers: 1 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  srL1State = {
    ...srL1State,
    players: {
      ...srL1State.players,
      P1: {
        ...srL1State.players.P1,
        optUsed: { SORCERERS_FIELD_TO_MP: 1 },
      },
    },
  };
  const srL1Effects = getPlayerFactionEffects(srL1State, 'P1');
  assert.equal(srL1Effects.find((e) => e.id === 'sr-gr-field-mp')?.status, 'USED');
  assert.equal(srL1Effects.find((e) => e.id === 'sr-l4-back-draw')?.status, 'LOCKED');

  // Sanity check standard reducer still untouched when autoPass is off
  const noOp = dispatchMatchAction(srL1State, { type: 'PASS_PRIORITY', player: 'P1' }, cardCatalog);
  assert.equal(noOp.priorityPlayer, 'P2');
});

test('Multi-step Cancel: Deconstructor skipping optional Drain still deals base 1 damage; mandatory Drain prompt cannot be silently cancelled', () => {
  const deconstructor = cardById('SR018'); // G/R (Use) OPT: Deal 1 DMG; vs Building may Drain 1 for +3 DMG
  const battery = cardById('SR003'); // Mana Battery (2MP Front Minion) so Drain 1 opens source picker
  const stoneWall = cardById('KG013'); // Kingdom Front Building (4 HP, LV4)
  const mpCard = { ...cardById('SR001'), isMpCard: true };

  let state = makeActiveMatch(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        hand: [deconstructor, mpCard],
      },
      P2: {
        ...state.players.P2,
        resources: { ...state.players.P2.resources, kingdomLv: 6 },
        hand: [stoneWall],
      },
    },
  };

  // Put Stone Wall on P2 front slot 0, Deconstructor on P1 front slot 0, Mana Battery on P1 front slot 1
  state = dispatchWithAutoPass(
    { ...state, activePlayer: 'P2', priorityPlayer: 'P2' },
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'front', slotIndex: 0 },
    cardCatalog,
    true
  );
  state = { ...state, activePlayer: 'P1', priorityPlayer: 'P1' };
  state = dispatchWithAutoPass(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    cardCatalog,
    true
  );
  // Now give P1 Battery + exact 2 MP and play Battery onto front slot 1
  state = {
    ...state,
    players: {
      ...state.players,
      P1: { ...state.players.P1, hand: [battery, mpCard, mpCard] },
    },
  };
  state = dispatchWithAutoPass(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 },
    cardCatalog,
    true
  );
  // Attach 1 MP to Deconstructor (so both attached MP & Mana Battery reserve exist -> triggers DRAIN_SOURCES picker!)
  const decInst = state.players.P1.frontSlots[0]!;
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: [
          { ...decInst, attachedMp: [mpCard] },
          state.players.P1.frontSlots[1],
          null,
          null,
          null,
        ],
      },
    },
  };

  const wallBeforeHp = state.players.P2.frontSlots[0]!.currentHp!;
  // Step 1: Activate Deconstructor G/R (Use): Deal 1 damage to a target
  state = dispatchWithAutoPass(
    state,
    {
      type: 'ACTIVATE_BOARD_ABILITY',
      player: 'P1',
      instanceId: decInst.instanceId,
      abilityId: 'sr018-use-ping',
    },
    cardCatalog,
    true
  );
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const wallCand = state.pendingPrompt!.candidates.find((c) => c.label.includes('Stone Wall'));
  assert.ok(wallCand, 'Stone Wall should be a valid target candidate');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [wallCand.id] },
    cardCatalog
  );

  // Step 2: Deconstructor asks whether to Drain 1 MP for +3 DMG (CHOOSE_OPTION)
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    cardCatalog
  );

  // Step 3: Choosing Drain 1 opens CHOOSE_COST_CARDS (DRAIN_SOURCES / DECONSTRUCTOR_BOOST) because both attached MP & Mana Battery exist
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  assert.equal(state.pendingPrompt?.continuation.kind, 'DRAIN_SOURCES');
  assert.equal(
    state.pendingPrompt?.continuation.kind === 'DRAIN_SOURCES'
      ? state.pendingPrompt.continuation.mode?.kind
      : null,
    'DECONSTRUCTOR_BOOST'
  );

  // Hitting Cancel/Skip on Deconstructor Drain prompt deals base 1 damage and keeps attached MP & Mana Battery intact!
  state = dispatchMatchAction(state, { type: 'CANCEL_COST_PROMPT', player: 'P1' }, cardCatalog);
  assert.equal(state.pendingPrompt, null);
  assert.equal(state.lastError, null);
  assert.equal(
    state.players.P2.frontSlots[0]!.currentHp,
    wallBeforeHp - 1,
    'Canceling Deconstructor optional Drain should still deal the base 1 damage'
  );
  assert.equal(
    state.players.P1.frontSlots[0]!.attachedMp.length,
    1,
    'Attached MP should remain untouched when optional Drain is skipped'
  );
  assert.equal(
    state.players.P1.frontSlots[1]!.currentHp,
    4,
    'Mana Battery HP should remain untouched when optional Drain is skipped'
  );

  // Verify a committed mandatory Drain prompt (Enforcer with attached MP + Mana Battery) rejects CANCEL_COST_PROMPT
  const enforcer = cardById('SR008'); // C (Use): Drain 1 MP -> -2 ATK
  let mandatoryState = makeActiveMatch(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  mandatoryState = {
    ...mandatoryState,
    players: {
      ...mandatoryState.players,
      P1: {
        ...mandatoryState.players.P1,
        hand: [enforcer, mpCard, mpCard],
      },
    },
  };
  mandatoryState = dispatchWithAutoPass(
    mandatoryState,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    cardCatalog,
    true
  );
  // Give P1 Battery + exact 2 MP and play Battery onto front slot 1
  mandatoryState = {
    ...mandatoryState,
    players: {
      ...mandatoryState.players,
      P1: { ...mandatoryState.players.P1, hand: [battery, mpCard, mpCard] },
    },
  };
  mandatoryState = dispatchWithAutoPass(
    mandatoryState,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 },
    cardCatalog,
    true
  );
  const enfInst = mandatoryState.players.P1.frontSlots[0]!;
  mandatoryState = {
    ...mandatoryState,
    phase: 'C',
    players: {
      ...mandatoryState.players,
      P1: {
        ...mandatoryState.players.P1,
        frontSlots: [
          { ...enfInst, attachedMp: [mpCard, mpCard] },
          mandatoryState.players.P1.frontSlots[1],
          null,
          null,
          null,
        ],
      },
    },
  };
  mandatoryState = dispatchWithAutoPass(
    mandatoryState,
    {
      type: 'ACTIVATE_BOARD_ABILITY',
      player: 'P1',
      instanceId: enfInst.instanceId,
      abilityId: 'sr008-c-weaken',
    },
    cardCatalog,
    true
  );
  assert.equal(mandatoryState.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  assert.equal(mandatoryState.pendingPrompt?.continuation.kind, 'DRAIN_SOURCES');
  assert.equal(
    mandatoryState.pendingPrompt?.continuation.kind === 'DRAIN_SOURCES'
      ? (mandatoryState.pendingPrompt.continuation.mode?.kind ?? 'STANDARD')
      : null,
    'STANDARD'
  );
  const blockedCancel = dispatchMatchAction(
    mandatoryState,
    { type: 'CANCEL_COST_PROMPT', player: 'P1' },
    cardCatalog
  );
  assert.ok(blockedCancel.lastError !== null, 'Mandatory committed Drain prompt cannot be silently cancelled');
  assert.equal(blockedCancel.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
});

test('Orphans: Orphaned MP is destroyed immediately (SRR02) while non-MP orphans wait until End phase Step 31', () => {
  const scholar = cardById('SR016'); // 2MP Front Minion
  const mp1 = { ...cardById('SR001'), isMpCard: true };
  const mp2 = { ...cardById('SR002'), isMpCard: true };
  const nonMpAttached = makeBoardInstance('att-non-mp', cardById('KG030'), 'P1', 'front', 0, false);

  let state = makeActiveMatch(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        hand: [scholar, mp1, mp2],
        deck: [cardById('SR004'), cardById('SR005')],
      },
      P2: {
        ...state.players.P2,
        deck: [cardById('KG015'), cardById('KG026')],
      },
    },
  };
  state = dispatchWithAutoPass(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    cardCatalog,
    true
  );
  const inst = state.players.P1.frontSlots[0]!;
  // Reset discard to empty and attach both 2 MP cards AND 1 non-MP active card so we verify both paths!
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        discard: [],
        frontSlots: [
          { ...inst, attachedMp: [mp1, mp2], attachedActiveCards: [nonMpAttached] },
          null,
          null,
          null,
          null,
        ],
      },
    },
  };

  // Convert the board card into Hand MP
  state = dispatchMatchAction(
    state,
    { type: 'CONVERT_BOARD_CARD_TO_MP', player: 'P1', instanceId: inst.instanceId },
    cardCatalog
  );
  assert.equal(state.lastError, null);
  assert.equal(state.players.P1.frontSlots[0], null);
  assert.equal(
    state.players.P1.hand.filter((c) => c.isMpCard).length,
    1,
    'Converted board card became 1 Hand MP'
  );
  assert.equal(
    state.players.P1.discard.length,
    2,
    'Orphaned MP cards are destroyed immediately and enter Discard right away'
  );
  assert.equal(
    state.players.P1.discard.every((c) => c.isMpCard && c.destroyedBeforeDiscard === true),
    true,
    'Immediately destroyed orphaned MP stays MP in Sorcerers discard with destroyedBeforeDiscard'
  );
  assert.equal(state.players.P1.orphans.length, 1, 'Non-MP orphan waits in Orphans until End phase Step 31');
  assert.equal(state.players.P1.orphans[0]?.id, 'KG030');

  // Advance G -> C -> R -> E: non-MP orphan remains in Orphans until End phase Step 31 completes!
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, cardCatalog); // C
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, cardCatalog); // R
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, cardCatalog); // E
  assert.equal(state.phase, 'E');
  assert.equal(state.players.P1.orphans.length, 1, 'Non-MP orphan stays set aside during E until Step 31');

  // Complete End phase (Step 31 runs) -> non-MP orphan is destroyed to Discard!
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, cardCatalog);
  assert.equal(state.activePlayer, 'P2');
  assert.equal(state.players.P1.orphans.length, 0, 'Orphans cleared at End phase Step 31');
  assert.equal(state.players.P1.discard.length, 3, 'Non-MP orphan moved to Discard at End phase Step 31');
});

test('Repliable timing & KG019 Sapper: blocked outside Reply windows on opponent turn, and blows up battle opponent when defending (lethal or non-lethal) or pre-armed', () => {
  const sapper = cardById('KG019'); // 0/3 Front Minion, SPD 2, C (Use): Mutual Destroy on Battle until EOT. Repliable
  const heavyAttacker = cardById('KG021'); // Knight: 2 ATK / 4 HP Front Minion, SPD 1 (we will buff to 3 ATK in lethal scenario or test non-lethal)
  const lightAttacker = cardById('KG024'); // Squire: 1 ATK / 3 HP Front Minion, SPD 2

  let state = makeActiveMatch(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        resources: { ...state.players.P1.resources, kingdomLv: 6 },
        hand: [sapper],
      },
      P2: {
        ...state.players.P2,
        resources: { ...state.players.P2.resources, kingdomLv: 6 },
        hand: [heavyAttacker, lightAttacker],
      },
    },
  };

  // Place P1 Sapper on P1 front slot 0
  state = dispatchWithAutoPass(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    cardCatalog,
    true
  );
  // Place P2 heavy & light attackers on P2 front slots 0 & 1
  state = { ...state, activePlayer: 'P2', priorityPlayer: 'P2', phase: 'G' };
  state = dispatchWithAutoPass(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'front', slotIndex: 0 },
    cardCatalog,
    true
  );
  state = dispatchWithAutoPass(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'front', slotIndex: 1 },
    cardCatalog,
    true
  );
  // Ready all minions, give heavy attacker +1 ATK (3 ATK total = lethal to Sapper's 3 HP), and move to P2 Combat (C)
  const readyState: MatchState = {
    ...state,
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    phase: 'C',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: state.players.P1.frontSlots.map((s) => (s ? { ...s, exhausted: false } : null)),
      },
      P2: {
        ...state.players.P2,
        frontSlots: state.players.P2.frontSlots.map((s, idx) =>
          s ? { ...s, exhausted: false, atkDeltaUntilEot: idx === 0 ? 1 : 0 } : null
        ),
      },
    },
  };

  const sapperInst = readyState.players.P1.frontSlots[0]!;
  const p2Heavy = readyState.players.P2.frontSlots[0]!;
  const p2Light = readyState.players.P2.frontSlots[1]!;

  // 1) During P2's Combat with NO Reply Chain open, P1's Sapper is NOT activatable!
  const noReplyEval = getBoardCardActivations(readyState, 'P1', sapperInst);
  assert.equal(noReplyEval[0].activatableNow, false, 'Sapper must not light up outside Reply windows on opponent turn');
  const blockedOutsideReply = dispatchMatchAction(
    readyState,
    {
      type: 'ACTIVATE_BOARD_ABILITY',
      player: 'P1',
      instanceId: sapperInst.instanceId,
      abilityId: 'kg019-c-sabotage',
    },
    cardCatalog
  );
  assert.ok(blockedOutsideReply.lastError !== null, 'Sapper cannot activate outside Reply Opportunity on opponent turn');

  // 2) Scenario A: P2 attacks P1's Sapper for lethal 3 DMG -> P1 activates Sapper IN REPLY -> destroys both attacker & Sapper!
  let sA = dispatchMatchAction(
    readyState,
    {
      type: 'DECLARE_ATTACK',
      player: 'P2',
      attackerInstanceId: p2Heavy.instanceId,
      targetPlayer: 'P1',
      targetInstanceId: sapperInst.instanceId,
    },
    cardCatalog
  );
  assert.equal(sA.replyChain.active, true);
  // P2 passes priority to P1
  sA = dispatchMatchAction(sA, { type: 'PASS_PRIORITY', player: 'P2' }, cardCatalog);
  assert.equal(sA.priorityPlayer, 'P1');
  const replyEval = getBoardCardActivations(sA, 'P1', sA.players.P1.frontSlots[0]!);
  assert.equal(replyEval[0].activatableNow, true, 'Sapper must light up in Reply to being attacked during Combat');

  // P1 activates Sapper in reply
  sA = dispatchMatchAction(
    sA,
    {
      type: 'ACTIVATE_BOARD_ABILITY',
      player: 'P1',
      instanceId: sapperInst.instanceId,
      abilityId: 'kg019-c-sabotage',
    },
    cardCatalog
  );
  assert.equal(sA.lastError, null);
  // Resolve chain: Sapper arms LIFO, then Battle executes -> BOTH lethal 3-ATK attacker and Sapper are destroyed!
  sA = passBothAndResolve(sA, cardCatalog);
  assert.equal(sA.players.P2.frontSlots[0], null, 'Lethal attacker must be destroyed by defending Sapper demolition');
  assert.equal(sA.players.P1.frontSlots[0], null, 'Defending Sapper must be destroyed');

  // 3) Scenario B: Sapper was ALREADY armed before being attacked (non-lethal 1 ATK hit) -> destroys both attacker & Sapper!
  let sB: MatchState = {
    ...readyState,
    players: {
      ...readyState.players,
      P1: {
        ...readyState.players.P1,
        frontSlots: [
          { ...sapperInst, deathtouchUntilEot: true },
          null,
          null,
          null,
          null,
        ],
      },
    },
  };
  sB = dispatchWithAutoPass(
    sB,
    {
      type: 'DECLARE_ATTACK',
      player: 'P2',
      attackerInstanceId: p2Light.instanceId,
      targetPlayer: 'P1',
      targetInstanceId: sapperInst.instanceId,
    },
    cardCatalog,
    true
  );
  assert.equal(sB.players.P2.frontSlots[1], null, 'Pre-armed defending Sapper must destroy non-lethal attacker');
  assert.equal(sB.players.P1.frontSlots[0], null, 'Pre-armed defending Sapper must destroy itself even if it survived battle DMG');

  // 4) Scenario C: During P2's Group (G) WITH an open Reply Chain, Sapper C (Use) is still blocked by its C phase restriction!
  let sC: MatchState = {
    ...readyState,
    phase: 'G',
    players: {
      ...readyState.players,
      P2: {
        ...readyState.players.P2,
        hand: [cardById('KG007')],
      },
    },
  };
  sC = dispatchMatchAction(
    sC,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'back', slotIndex: 0 },
    cardCatalog
  );
  sC = dispatchMatchAction(sC, { type: 'PASS_PRIORITY', player: 'P2' }, cardCatalog);
  assert.equal(sC.replyChain.active, true);
  assert.equal(sC.priorityPlayer, 'P1');
  const sapperInG = getBoardCardActivations(sC, 'P1', sC.players.P1.frontSlots[0]!);
  assert.equal(sapperInG[0].activatableNow, false, 'Sapper C (Use) Repliable must still obey C-phase restriction during G Reply');
});

