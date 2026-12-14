import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlaytestDecks } from '../../data/playtestDecks';
import { createSeedDataset } from '../../data/tabs';
import { makeBoardInstance } from '../../engine/board';
import { makeHuskCardDefinition } from '../../engine/geneHunters';
import { createInitialMatchState, dispatchMatchAction } from '../../engine/reducer';
import type { CardDefinition, MatchState } from '../../engine/types';
import { getLegalActions } from '../legalActions';
import { runBatchSimulation, runSingleMatch } from '../runner';
import { evaluateState } from './evaluateState';
import { createHybridBot, hybridBot, simulateAction } from './hybridBot';
import { createUnstuckGuard } from './unstuck';

const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));
const playtestDecks = createPlaytestDecks(dataset.playableCards);

function makeTestRng(initialSeed = 424242): () => number {
  let seed = initialSeed >>> 0;
  return () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function getCardOrThrow(id: string): CardDefinition {
  const c = catalog.get(id);
  assert.ok(c, `Expected card ${id} in catalog`);
  return { ...c };
}

test('hybridBot is 100% deterministic for identical seeds (including singleton reuse)', () => {
  const arenaDeck = playtestDecks.find((d) => d.id === 'playtest-arena-ramp')!;
  const kingdomDeck = playtestDecks.find((d) => d.id === 'playtest-even-kingdom')!;

  const runA = runSingleMatch({
    p1Deck: arenaDeck,
    p2Deck: kingdomDeck,
    p1Bot: hybridBot,
    p2Bot: hybridBot,
    cardCatalog: catalog,
    firstPlayer: 'P1',
    seed: 20261210,
    maxTurns: 25,
  });

  const runB = runSingleMatch({
    p1Deck: arenaDeck,
    p2Deck: kingdomDeck,
    p1Bot: hybridBot,
    p2Bot: hybridBot,
    cardCatalog: catalog,
    firstPlayer: 'P1',
    seed: 20261210,
    maxTurns: 25,
  });

  assert.deepEqual(runA, runB);
});

test('hybridBot produces zero STUCK, ENGINE_ERROR, and INVARIANT_VIOLATION across all factions', () => {
  const pairs: Array<[string, string]> = [
    ['playtest-arena-ramp', 'playtest-even-kingdom'],
    ['playtest-full-machines', 'playtest-ra-l4-summoning-stone-cadaver-foundation-blitz'],
    ['playtest-gh-l4-human-2-starter-husk-jelleagle-cube-lifeform', 'playtest-full-chronites'],
    [
      'playtest-sr-l4-15-spell-overload-siphon-wraith-construct',
      'playtest-zal-core-pure-0-loyalty-barracks-monument-teleporter',
    ],
  ];

  const allDecks = [...playtestDecks];

  for (let i = 0; i < pairs.length; i++) {
    const [id1, id2] = pairs[i];
    const d1 = allDecks.find((d) => d.id === id1)!;
    const d2 = allDecks.find((d) => d.id === id2)!;
    assert.ok(d1 && d2, `Missing decks ${id1} / ${id2}`);

    const report = runBatchSimulation({
      p1Deck: d1,
      p2Deck: d2,
      p1Bot: hybridBot,
      p2Bot: hybridBot,
      cardCatalog: catalog,
      games: 4,
      baseSeed: 9001 + i * 101,
      maxTurns: 25,
      maxActions: 1200,
      checkInvariants: true,
    });

    assert.equal(report.terminationCounts.STUCK, 0, `${d1.name} vs ${d2.name} had STUCK`);
    assert.equal(
      report.terminationCounts.ENGINE_ERROR,
      0,
      `${d1.name} vs ${d2.name} had ENGINE_ERROR`
    );
    assert.equal(
      report.terminationCounts.INVARIANT_VIOLATION,
      0,
      `${d1.name} vs ${d2.name} had INVARIANT_VIOLATION`
    );
    assert.equal(report.sampleFailures.length, 0);
  }
});

test('Golden tactical check: hybridBot takes obvious Combat lethal instead of passing', () => {
  const base = createInitialMatchState(
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );

  const knight = getCardOrThrow('KG021'); // 3/3 Front minion
  const militia = getCardOrThrow('KG027');

  const frontSlots: MatchState['players']['P1']['frontSlots'] = [
    makeBoardInstance('inst-p1-lethal', knight, 'P1', 'front', 0, false),
    null,
    null,
  ];

  const state: MatchState = {
    ...base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...base.players.P1,
        life: 6,
        hand: [militia],
        frontSlots,
        resources: { ...base.players.P1.resources, kingdomLv: 3 },
      },
      P2: {
        ...base.players.P2,
        life: 2, // Lethal for Knight's 3 ATK!
        frontSlots: [null, null, null],
      },
    },
  };

  const { actor, actions } = getLegalActions(state, catalog);
  assert.equal(actor, 'P1');
  assert.ok(actions.some((a) => a.type === 'ADVANCE_PHASE'));
  assert.ok(actions.some((a) => a.type === 'DECLARE_ATTACK' && a.targetInstanceId === null));

  const bot = createHybridBot();
  const chosen = bot.chooseAction(state, actions, 'P1', makeTestRng(), catalog);
  assert.equal(chosen.type, 'DECLARE_ATTACK');
  if (chosen.type === 'DECLARE_ATTACK') {
    assert.equal(chosen.targetInstanceId, null);
    assert.equal(chosen.attackerInstanceId, 'inst-p1-lethal');
  }

  const after = simulateAction(state, chosen, 'P1', catalog);
  assert.equal(after.ok, true);
  assert.equal(after.state.stage, 'GAME_OVER');
  assert.equal(after.state.winner, 'P1');
});

test('Golden tactical check: hybridBot plays Reply Counter to save itself from lethal spell on stack', () => {
  const base = createInitialMatchState(
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );

  const counterCard = getCardOrThrow('KG003'); // (Re, Play): Destroy a card being played
  const fireballCard = getCardOrThrow('KG006'); // Fireball (deals 2 DMG to target)

  const preStack: MatchState = {
    ...base,
    stage: 'ACTIVE',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    phase: 'G',
    turnNumber: 5,
    fastSim: true,
    players: {
      P1: {
        ...base.players.P1,
        life: 1, // Fireball's 1-DMG any-target hit is lethal!
        hand: [counterCard],
        resources: { ...base.players.P1.resources, kingdomLv: 6 },
      },
      P2: {
        ...base.players.P2,
        life: 8,
        hand: [fireballCard],
        resources: { ...base.players.P2.resources, kingdomLv: 6 },
      },
    },
  };

  // P2 plays Fireball onto the stack, then passes priority to P1
  const afterPlay = dispatchMatchAction(
    preStack,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  assert.equal(afterPlay.lastError, null);
  assert.equal(afterPlay.replyChain.active, true);

  const p1Window =
    afterPlay.priorityPlayer === 'P2'
      ? dispatchMatchAction(afterPlay, { type: 'PASS_PRIORITY', player: 'P2' }, catalog)
      : afterPlay;
  assert.equal(p1Window.priorityPlayer, 'P1');
  assert.equal(p1Window.replyChain.active, true);

  // Sanity check: passing loses the game when P2 targets P1 for lethal
  const passPreview = simulateAction(
    p1Window,
    { type: 'PASS_PRIORITY', player: 'P1' },
    'P1',
    catalog
  );
  assert.equal(passPreview.ok, true);
  assert.equal(passPreview.state.winner, 'P2');

  // hybridBot must recognize lethal on stack and reply with Counter!
  const { actor, actions } = getLegalActions(p1Window, catalog);
  assert.equal(actor, 'P1');
  assert.ok(actions.some((a) => a.type === 'PASS_PRIORITY'));
  assert.ok(actions.some((a) => a.type === 'PLAY_FROM_HAND'));

  const bot = createHybridBot();
  const chosen = bot.chooseAction(p1Window, actions, 'P1', makeTestRng(), catalog);
  assert.equal(chosen.type, 'PLAY_FROM_HAND', 'Expected hybridBot to counter lethal Fireball');

  const replyPreview = simulateAction(p1Window, chosen, 'P1', catalog);
  assert.equal(replyPreview.ok, true);
  assert.notEqual(replyPreview.state.winner, 'P2');
  assert.equal(replyPreview.state.players.P1.life, 1);
});

test('Golden tactical check: hybridBot chooses optimal Future side (Chronites) for immediate Front threat', () => {
  // Find a Chronites Past card with a linked Future side that has higher ATK and costs <= 2 CN
  const pastCard = dataset.playableCards.find((c) => {
    if (c.faction !== 'Chronites' || !c.linkedCardId) return false;
    const fut = catalog.get(c.linkedCardId);
    if (!fut) return false;
    return c.region === 'Past' && fut.region === 'Future' && (fut.atk ?? 0) >= 3 && (fut.atk ?? 0) > (c.atk ?? 0);
  });
  assert.ok(pastCard, 'Expected a linked Chronites Past->Future card with >= 3 Future ATK');
  const futureCard = catalog.get(pastCard.linkedCardId!)!;

  const base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 4 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );

  const state: MatchState = {
    ...base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...base.players.P1,
        life: 8,
        hand: [{ ...pastCard }],
        // Enough CN pool so both Past and Future are cleanly affordable without discarding hand
        resources: { ...base.players.P1.resources, chroniteCn: 4 },
      },
      P2: {
        ...base.players.P2,
        life: futureCard.atk ?? 3, // Playing Future side sets up immediate Combat lethal!
        frontSlots: [null, null, null],
      },
    },
  };

  const { actor, actions } = getLegalActions(state, catalog);
  assert.equal(actor, 'P1');
  const pastAction = actions.find((a) => a.type === 'PLAY_FROM_HAND' && !a.playFutureSide);
  const futureAction = actions.find((a) => a.type === 'PLAY_FROM_HAND' && a.playFutureSide);
  assert.ok(pastAction && futureAction, 'Expected both Past and Future PLAY_FROM_HAND options');

  const bot = createHybridBot();
  const chosen = bot.chooseAction(state, actions, 'P1', makeTestRng(), catalog);
  assert.equal(chosen.type, 'PLAY_FROM_HAND');
  if (chosen.type === 'PLAY_FROM_HAND') {
    assert.equal(
      Boolean(chosen.playFutureSide),
      true,
      `Expected hybridBot to play Future side (${futureCard.name}) for immediate lethal setup instead of Past (${pastCard.name})`
    );
  }
});

test('Golden tactical check: hybridBot chooses cheap Husk over valuable 3/3 minion for Gene Absorb cost', () => {
  const absorbCard = dataset.playableCards.find(
    (c) => c.faction === 'Gene Hunters' && /\bA1\b/i.test(c.cost)
  );
  assert.ok(absorbCard, 'Expected an A1 Gene Hunters card');
  const strongMinion = getCardOrThrow('KG021'); // 3/3 Knight

  const base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 4, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );

  const huskDef = makeHuskCardDefinition(getCardOrThrow('KG027'), 'P1');
  const huskInst = makeBoardInstance('inst-cheap-husk', huskDef, 'P1', 'back', 0, false);
  const strongInst = makeBoardInstance('inst-strong-ally', strongMinion, 'P1', 'front', 0, false);

  const state: MatchState = {
    ...base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...base.players.P1,
        life: 8,
        hand: [{ ...absorbCard }],
        frontSlots: [strongInst, null, null],
        backSlots: [huskInst, null, null],
      },
      P2: {
        ...base.players.P2,
        life: 8,
      },
    },
  };

  // Play the A1 Gene Hunter to open CHOOSE_COST_CARDS (PLAY_FROM_HAND_ABSORB)
  const targetRow = absorbCard.region === 'Back' ? 'back' : 'front';
  const targetSlot = targetRow === 'front' ? 1 : 1;
  const prompted = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: targetRow, slotIndex: targetSlot },
    catalog
  );
  assert.equal(prompted.lastError, null);
  assert.equal(prompted.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');

  const { actor, actions } = getLegalActions(prompted, catalog);
  assert.equal(actor, 'P1');
  const bot = createHybridBot();
  const chosen = bot.chooseAction(prompted, actions, 'P1', makeTestRng(), catalog);
  assert.equal(chosen.type, 'RESOLVE_EFFECT_PROMPT');
  if (chosen.type === 'RESOLVE_EFFECT_PROMPT') {
    const selected = chosen.selectedTargetIds ?? [];
    assert.ok(
      selected.some((id) => id.includes('inst-cheap-husk')),
      `Expected hybridBot to absorb Husk, got ${selected.join(',')}`
    );
    assert.ok(
      !selected.some((id) => id.includes('inst-strong-ally')),
      `Expected hybridBot NOT to absorb strong ally, got ${selected.join(',')}`
    );
  }
});

test('unstuck guard blocks repeated identical non-progress state-actions and resets cleanly on new match', () => {
  const base = createInitialMatchState(
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const state: MatchState = {
    ...base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    nextInstanceSeq: 12,
  };

  const guard = createUnstuckGuard(16);
  const loopAct = { type: 'ACTIVATE_FACTION_RULE' as const, player: 'P1' as const, ruleId: 'GENE_L3_MOVE_ANY' as const };
  const advAct = { type: 'ADVANCE_PHASE' as const };

  guard.syncMatch(state);
  assert.equal(guard.isBlocked(state, 'P1', loopAct), false);
  guard.recordAction(state, 'P1', loopAct);
  assert.equal(guard.isBlocked(state, 'P1', loopAct), false);
  guard.recordAction(state, 'P1', loopAct);
  assert.equal(guard.isBlocked(state, 'P1', loopAct), true);
  assert.equal(guard.isBlocked(state, 'P1', advAct), false);

  const filtered = guard.filterLoopingActions(state, 'P1', [loopAct, advAct]);
  assert.deepEqual(filtered, [advAct]);

  // New match reset (turnNumber drops back to 1)
  const newMatchState: MatchState = { ...state, turnNumber: 1, nextInstanceSeq: 1 };
  guard.syncMatch(newMatchState);
  assert.equal(guard.isBlocked(state, 'P1', loopAct), false);
});

test('evaluateState respects terminal win/loss ordering and faster-win preference', () => {
  const base = createInitialMatchState(
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const fastWin: MatchState = { ...base, stage: 'GAME_OVER', winner: 'P1', turnNumber: 4 };
  const slowWin: MatchState = { ...base, stage: 'GAME_OVER', winner: 'P1', turnNumber: 12 };
  const fastLoss: MatchState = { ...base, stage: 'GAME_OVER', winner: 'P2', turnNumber: 4 };
  const slowLoss: MatchState = { ...base, stage: 'GAME_OVER', winner: 'P2', turnNumber: 12 };

  assert.ok(evaluateState(fastWin, 'P1') > evaluateState(slowWin, 'P1'));
  assert.ok(evaluateState(slowLoss, 'P1') > evaluateState(fastLoss, 'P1'));
  assert.ok(evaluateState(slowWin, 'P1') > 9000);
  assert.ok(evaluateState(slowLoss, 'P1') < -9000);
});
