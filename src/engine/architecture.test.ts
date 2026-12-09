import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSeedDataset } from '../data/tabs';
import { sendCardToDiscard } from './board';
import { destroyBoardCard, obliterateBoardCard } from './damage';
import { createStarterDecks } from './decks';
import {
  adjustLoyaltyModifier,
  compareRulePriority,
  getEffectiveFactionTier,
  grantTemporaryFactionRule,
  hasFactionAccess,
} from './factionAccess';
import { getPlayerFactionEffects } from './factionEffects';
import { createEmptyLoyalty, getEndPhaseHandLimit } from './factions';
import {
  createInitialMatchState,
  dispatchMatchAction,
  findBoardInstance,
  stealCardToHand,
  transferBoardCardControl,
} from './reducer';
import type { CardDefinition, MatchState } from './types';

const seedDataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(seedDataset.cards.map((c) => [c.id, c]));
const starterDecks = createStarterDecks(seedDataset.playableCards);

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

test('Owner vs. Controller (GA #7 / GA #14): stolen board cards return to original owner discard & oblivion', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'SANDBOX'
  );

  // P1 plays KG030 Peasant onto P1 Front Slot 0
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('KG030'), row: 'front', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);

  const peasant = state.players.P1.frontSlots[0];
  assert.ok(peasant);
  assert.equal(peasant.owner, 'P1');
  assert.equal(peasant.controller, 'P1');

  // Transfer control to P2 (Sorcerers L4)
  const transfer = transferBoardCardControl(state, peasant.instanceId, 'P2', {
    targetRow: 'front',
    targetSlotIndex: 0,
    reason: 'Control transfer test',
  });
  assert.equal(transfer.transferred, true);
  state = transfer.state;

  assert.equal(state.players.P1.frontSlots[0], null, 'Removed from old controller board');
  const stolenOnBoard = state.players.P2.frontSlots[0];
  assert.ok(stolenOnBoard, 'Placed on new controller board');
  assert.equal(stolenOnBoard.owner, 'P1', 'Original owner preserved');
  assert.equal(stolenOnBoard.controller, 'P2', 'Controller updated to P2');
  assert.equal(stolenOnBoard.card.originalOwner, 'P1');

  // Destroy stolen card on P2's field -> must return to P1's discard (GA #7), faceup!
  state = destroyBoardCard(state, 'P2', 'front', 0, 'P1', 'Destroyed stolen minion');
  assert.equal(state.players.P2.frontSlots[0], null);
  assert.equal(state.players.P2.discard.length, 0, 'Does not enter thief discard');
  assert.equal(state.players.P1.discard.length, 1, 'Returns to original owner discard');
  assert.equal(state.players.P1.discard[0].id, 'KG030');
  assert.equal(state.players.P1.discard[0].isMpCard, false);

  // Also test Obliterate on a stolen card -> enters original owner Oblivion
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_CARD',
      player: 'P1',
      card: cardById('KG027'),
      row: 'front',
      slotIndex: 1,
      bypassCostChecks: true,
    },
    catalog
  );
  state = passBoth(state);
  const militia = state.players.P1.frontSlots[1]!;
  state = transferBoardCardControl(state, militia.instanceId, 'P2').state;
  const moved = findBoardInstance(state, militia.instanceId)!;
  state = obliterateBoardCard(state, moved.playerId, moved.row, moved.slotIndex, 'P2', 'Obliterated stolen card');
  assert.equal(state.players.P2.oblivion.length, 0);
  assert.equal(state.players.P1.oblivion.length, 1);
  assert.equal(state.players.P1.oblivion[0].id, 'KG027');
});

test('Steal to Hand (GA #7 + Sorcerers L1): stolen card turned into MP reverts when discarded to owner', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'SANDBOX'
  );
  // Seed P1's hand with KG030
  state = {
    ...state,
    phase: 'G',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...state.players,
      P1: { ...state.players.P1, hand: [{ ...cardById('KG030'), originalOwner: 'P1' }] },
    },
  };

  // P2 steals KG030 from P1's hand
  const stealRes = stealCardToHand(state, 'P1', 'hand', 0, 'P2', 'Acquire test');
  assert.ok(stealRes.stolenCard);
  state = stealRes.state;
  assert.equal(state.players.P1.hand.length, 0);
  assert.equal(state.players.P2.hand.length, 1);
  assert.equal(state.players.P2.hand[0].originalOwner, 'P1');

  // P2 turns stolen card into facedown MP
  state = dispatchMatchAction(state, { type: 'CONVERT_HAND_CARD_TO_MP', player: 'P2', handIndex: 0 }, catalog);
  assert.equal(state.lastError, null);
  assert.equal(state.players.P2.hand[0].isMpCard, true);

  // P2 discards the stolen MP card -> returns to P1's discard AND reverts from MP to faceup (Sorcerers L1)
  const mpCard = state.players.P2.hand[0];
  state = sendCardToDiscard(state, 'P2', mpCard);
  assert.equal(state.players.P2.discard.length, 0);
  assert.equal(state.players.P1.discard.length, 1);
  assert.equal(state.players.P1.discard[0].id, 'KG030');
  assert.equal(state.players.P1.discard[0].isMpCard, false, 'MP reverts upon entering opponent discard');
});

test('Dynamic LR0 Faction Access: stealing a card or gaining a resource unlocks LR0 rules mid-game', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'SANDBOX'
  );
  state = {
    ...state,
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: { ...state.players.P1, hand: [{ ...cardById('KG030'), originalOwner: 'P1' }] },
      P2: { ...state.players.P2, hand: [{ ...cardById('SR030'), originalOwner: 'P2' }] },
    },
  };

  // Before stealing: Pure Kingdom P1 has NO Sorcerers access
  assert.equal(getEffectiveFactionTier(state.players.P1, 'Sorcerers'), null);
  const blockedMp = dispatchMatchAction(
    state,
    { type: 'CONVERT_HAND_CARD_TO_MP', player: 'P1', handIndex: 0 },
    catalog
  );
  assert.ok(blockedMp.lastError?.includes('Sorcerers'));

  // P1 steals SR030 Essence from P2 -> P1 dynamically gains Sorcerers LR0 (tier 0)!
  state = stealCardToHand(state, 'P2', 'hand', 0, 'P1', 'Steal Sorcerers card').state;
  assert.equal(getEffectiveFactionTier(state.players.P1, 'Sorcerers'), 0);
  assert.equal(hasFactionAccess(state.players.P1, 'Sorcerers', 0), true);
  assert.equal(hasFactionAccess(state.players.P1, 'Sorcerers', 1), false);

  // P1 can now use Sorcerers LR0 G/R (Use): flip hand card to MP!
  state = dispatchMatchAction(state, { type: 'CONVERT_HAND_CARD_TO_MP', player: 'P1', handIndex: 0 }, catalog);
  assert.equal(state.lastError, null);
  assert.equal(state.players.P1.hand[0].isMpCard, true);

  // Faction effects inspector surfaces Sorcerers LR0 as READY while L1+ rules remain LOCKED
  const p1Effects = getPlayerFactionEffects(state, 'P1');
  const handToMp = p1Effects.find((e) => e.id === 'sr-gr-hand-mp');
  const draw3Mp = p1Effects.find((e) => e.id === 'sr-gr-3mp-draw');
  assert.equal(handToMp?.status, 'READY');
  assert.equal(draw3Mp?.status, 'LOCKED');

  // Resource component also unlocks LR0: gaining 1 Machine Material unlocks Machines LR0 S (Use)
  assert.equal(getEffectiveFactionTier(state.players.P1, 'Machines'), null);
  state = dispatchMatchAction(
    state,
    { type: 'ADJUST_RESOURCE', player: 'P1', key: 'machineMaterial', delta: 1 },
    catalog
  );
  assert.equal(getEffectiveFactionTier(state.players.P1, 'Machines'), 0);
  state = { ...state, phase: 'S' };
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'MACHINES_S_GENERATE' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.players.P1.resources.machineMaterial, 2);
  assert.equal(state.players.P1.resources.machinePower, 4);

  // Pure Sorcerers P2 stealing a Kingdom card dynamically unlocks Kingdom LR0 E (Use) Discard -> +1 LV
  state = {
    ...state,
    phase: 'E',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...state.players,
      P2: { ...state.players.P2, hand: [{ ...cardById('KG030'), originalOwner: 'P1' }] },
    },
  };
  assert.equal(getEffectiveFactionTier(state.players.P2, 'Kingdom'), 0);
  state = dispatchMatchAction(
    state,
    {
      type: 'ACTIVATE_FACTION_RULE',
      player: 'P2',
      ruleId: 'KINGDOM_E_DISCARD_LEVEL',
      discardHandIndex: 0,
    },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.players.P2.resources.kingdomLv, 2);
  assert.equal(state.players.P1.discard[0]?.id, 'KG030', 'Stolen Kingdom card returned to P1 discard');
});

test('Dynamic Loyalty Modifiers & Temporarily Granted Opponent Faction Rules', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'SANDBOX'
  );
  state = { ...state, phase: 'S', activePlayer: 'P2', priorityPlayer: 'P2' };

  // P2 (Sorcerers L4) cannot normally use Kingdom L2 S (Use)
  const denied = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P2', ruleId: 'KINGDOM_S_LEVEL_UP' },
    catalog
  );
  assert.ok(denied.lastError?.includes('Kingdom Loyalty 2'));

  // Grant Kingdom L2 S (Use) temporarily until P1's next Start phase
  state = grantTemporaryFactionRule(state, 'P2', {
    ruleId: 'KINGDOM_S_LEVEL_UP',
    faction: 'Kingdom',
    minTier: 2,
    expiresOnStartOf: 'P1',
  });
  assert.equal(hasFactionAccess(state.players.P2, 'Kingdom', 2, 'KINGDOM_S_LEVEL_UP'), true);

  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P2', ruleId: 'KINGDOM_S_LEVEL_UP' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.players.P2.resources.kingdomLv, 2);

  // Dynamic Loyalty Modifier: raising P2 Machines loyalty modifier to +3 changes hand limit to 5
  assert.equal(getEndPhaseHandLimit(state.players.P2), 7);
  state = adjustLoyaltyModifier(state, 'P2', 'Machines', 3);
  assert.equal(getEffectiveFactionTier(state.players.P2, 'Machines'), 3);
  assert.equal(getEndPhaseHandLimit(state.players.P2), 5);
});

test('GA #15 Timing Priority Comparator orders Higher Loyalty > Leading > General > Faster > Older > Active', () => {
  const state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 2, Arena: 2 },
    { ...createEmptyLoyalty(), Sorcerers: 3, Machines: 1 },
    'SANDBOX'
  );
  const tuned: MatchState = {
    ...state,
    activePlayer: 'P1',
    players: {
      ...state.players,
      P1: { ...state.players.P1, leadingLoyaltyOrder: ['Arena', 'Kingdom'] },
    },
  };

  // Higher loyalty (Sorcerers L3) beats lower loyalty (Arena L2)
  assert.ok(
    compareRulePriority(
      { kind: 'FACTION_RULE', playerId: 'P2', faction: 'Sorcerers' },
      { kind: 'FACTION_RULE', playerId: 'P1', faction: 'Arena' },
      tuned
    ) < 0
  );

  // Tied loyalty (L2 vs L2): Leading Loyalty (Arena) beats non-leading (Kingdom)
  assert.ok(
    compareRulePriority(
      { kind: 'FACTION_RULE', playerId: 'P1', faction: 'Arena' },
      { kind: 'FACTION_RULE', playerId: 'P1', faction: 'Kingdom' },
      tuned
    ) < 0
  );

  // Faction rule > General rule > Card effect
  assert.ok(
    compareRulePriority(
      { kind: 'FACTION_RULE', playerId: 'P2', faction: 'Machines' },
      { kind: 'GENERAL_RULE', playerId: 'P1' },
      tuned
    ) < 0
  );
  assert.ok(
    compareRulePriority(
      { kind: 'GENERAL_RULE', playerId: 'P2' },
      { kind: 'CARD_EFFECT', playerId: 'P1', spd: 5, ageSeq: 1 },
      tuned
    ) < 0
  );

  // Faster card > slower card; same SPD -> older card; same everything -> active player
  assert.ok(
    compareRulePriority(
      { kind: 'CARD_EFFECT', playerId: 'P2', spd: 3, ageSeq: 10 },
      { kind: 'CARD_EFFECT', playerId: 'P1', spd: 2, ageSeq: 1 },
      tuned
    ) < 0
  );
  assert.ok(
    compareRulePriority(
      { kind: 'CARD_EFFECT', playerId: 'P2', spd: 2, ageSeq: 1 },
      { kind: 'CARD_EFFECT', playerId: 'P1', spd: 2, ageSeq: 5 },
      tuned
    ) < 0
  );
  assert.ok(
    compareRulePriority(
      { kind: 'CARD_EFFECT', playerId: 'P1', spd: 2, ageSeq: 5 },
      { kind: 'CARD_EFFECT', playerId: 'P2', spd: 2, ageSeq: 5 },
      tuned
    ) < 0
  );
});

test('fastSim mode skips history snapshots and actionLog while preserving identical deterministic state', () => {
  const kgDeck = starterDecks.find((d) => d.id === 'starter-kingdom-l4')!;
  const srDeck = starterDecks.find((d) => d.id === 'starter-sorcerers-l4')!;

  const base = createInitialMatchState(kgDeck.loyalty, srDeck.loyalty, 'MATCH');
  let normal = dispatchMatchAction(
    base,
    { type: 'START_MATCH', p1Deck: kgDeck, p2Deck: srDeck, firstPlayer: 'P1', seed: 42 },
    catalog
  );
  let fast = dispatchMatchAction(
    base,
    { type: 'START_MATCH', p1Deck: kgDeck, p2Deck: srDeck, firstPlayer: 'P1', seed: 42, fastSim: true },
    catalog
  );

  // Resolve Sorcerers GS prompt identically in both
  assert.equal(normal.pendingPrompt?.kind, 'SORCERERS_GS_CHOOSE_CARD');
  const pickId = normal.pendingPrompt.candidates[0].id;
  normal = dispatchMatchAction(
    normal,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [pickId] },
    catalog
  );
  fast = dispatchMatchAction(
    fast,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [pickId] },
    catalog
  );

  assert.ok(normal.actionLog.length > 0);
  assert.equal(fast.actionLog.length, 0, 'fastSim skips actionLog allocations');
  assert.equal(fast.history.length, 0, 'fastSim skips history snapshots');
  assert.deepEqual(
    fast.players.P1.hand.map((c) => c.id),
    normal.players.P1.hand.map((c) => c.id)
  );
  assert.deepEqual(
    fast.players.P2.hand.map((c) => c.id),
    normal.players.P2.hand.map((c) => c.id)
  );
});

test('Architecture Guardrail: Core engine and faction helper modules contain zero hardcoded card IDs', () => {
  const coreAndHelperModules = [
    'types.ts',
    'board.ts',
    'costs.ts',
    'damage.ts',
    'combat.ts',
    'effectRunner.ts',
    'effectHelpers.ts',
    'targetedEffects.ts',
    'stack.ts',
    'phases.ts',
    'factions.ts',
    'factionEffects.ts',
    'effects.ts',
    'reducer.ts',
    'factionAccess.ts',
    'harnessHelpers.ts',
    'arena.ts',
    'chronites.ts',
    'reanimators.ts',
    'machines.ts',
    'geneHunters.ts',
    'zal.ts',
  ];
  const cardIdPattern = /\b(KG|SR|MC|RA|RM|AR|GH|CN|ZL)\d{3}\b/g;

  for (const filename of coreAndHelperModules) {
    const filePath = path.resolve(process.cwd(), 'src/engine', filename);
    const content = fs.readFileSync(filePath, 'utf8');
    const matches = content.match(cardIdPattern) ?? [];
    assert.deepEqual(
      matches,
      [],
      `Core engine file src/engine/${filename} must not hardcode card IDs (found: ${matches.join(', ')})`
    );
  }
});
