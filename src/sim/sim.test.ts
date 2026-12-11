import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlaytestDecks } from '../data/playtestDecks';
import { createSeedDataset } from '../data/tabs';
import { createInitialMatchState, dispatchMatchAction } from '../engine/reducer';
import type { CardDefinition } from '../engine/types';
import { heuristicBot, randomBot } from './bots';
import { getLegalActions } from './legalActions';
import { runBatchSimulation, runSingleMatch } from './runner';

const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));
const playtestDecks = createPlaytestDecks(dataset.playableCards);
const kingdomDeck = playtestDecks.find((d) => d.id === 'playtest-even-kingdom')!;
const sorcerersDeck = playtestDecks.find((d) => d.id === 'playtest-minion-sorcs')!;

test('getLegalActions soundness: every enumerated action dispatches with zero errors across live turns', () => {
  const base = createInitialMatchState(kingdomDeck.loyalty, sorcerersDeck.loyalty, 'MATCH');
  let state = dispatchMatchAction(
    base,
    {
      type: 'START_MATCH',
      p1Deck: kingdomDeck,
      p2Deck: sorcerersDeck,
      firstPlayer: 'P1',
      seed: 1337,
      fastSim: true,
    },
    catalog
  );

  let rngSeed = 777;
  const rng = () => {
    rngSeed = (rngSeed * 1664525 + 1013904223) >>> 0;
    return rngSeed / 4294967296;
  };

  let checkedActions = 0;
  for (let step = 0; step < 60 && state.stage !== 'GAME_OVER'; step++) {
    const { actor, actions } = getLegalActions(state, catalog);
    assert.ok(actor, `Expected an active actor at step ${step}`);
    assert.ok(actions.length > 0, `Expected >= 1 legal action at step ${step}`);

    for (const candidate of actions) {
      const probe = dispatchMatchAction(state, candidate, catalog);
      assert.equal(
        probe.lastError,
        null,
        `Legal action ${candidate.type} failed at step ${step} (T${state.turnNumber} ${state.stage}/${state.phase}): ${probe.lastError}`
      );
      checkedActions += 1;
    }

    const chosen = heuristicBot.chooseAction(state, actions, actor, rng, catalog);
    state = dispatchMatchAction(state, chosen, catalog);
  }

  assert.ok(checkedActions > 100, `Expected to validate >100 candidate actions, checked ${checkedActions}`);
});

test('runSingleMatch is 100% deterministic for identical seeds', () => {
  const a = runSingleMatch({
    p1Deck: kingdomDeck,
    p2Deck: sorcerersDeck,
    p1Bot: heuristicBot,
    p2Bot: heuristicBot,
    cardCatalog: catalog,
    firstPlayer: 'P1',
    seed: 98765,
  });
  const b = runSingleMatch({
    p1Deck: kingdomDeck,
    p2Deck: sorcerersDeck,
    p1Bot: heuristicBot,
    p2Bot: heuristicBot,
    cardCatalog: catalog,
    firstPlayer: 'P1',
    seed: 98765,
  });

  assert.deepEqual(a, b);
});

test('Random fuzzer runs 20 full games with zero crashes, stuck states, or invariant violations', () => {
  const report = runBatchSimulation({
    p1Deck: kingdomDeck,
    p2Deck: sorcerersDeck,
    p1Bot: randomBot,
    p2Bot: randomBot,
    cardCatalog: catalog,
    games: 20,
    baseSeed: 202601,
    maxTurns: 25,
    maxActions: 800,
    checkInvariants: true,
  });

  assert.equal(report.terminationCounts.STUCK, 0, 'Zero stuck states');
  assert.equal(report.terminationCounts.ENGINE_ERROR, 0, 'Zero engine errors');
  assert.equal(report.terminationCounts.INVARIANT_VIOLATION, 0, 'Zero invariant violations');
  assert.equal(report.sampleFailures.length, 0);
});

test('Heuristic bot batch completes Kingdom vs Sorcerers games cleanly with card telemetry', () => {
  const report = runBatchSimulation({
    p1Deck: kingdomDeck,
    p2Deck: sorcerersDeck,
    p1Bot: heuristicBot,
    p2Bot: heuristicBot,
    cardCatalog: catalog,
    games: 20,
    baseSeed: 202699,
    maxTurns: 30,
    maxActions: 1800,
    checkInvariants: true,
  });

  assert.equal(report.terminationCounts.STUCK, 0);
  assert.equal(report.terminationCounts.ENGINE_ERROR, 0);
  assert.equal(report.terminationCounts.INVARIANT_VIOLATION, 0);
  assert.ok(
    report.terminationCounts.GAME_OVER >= 15,
    `Expected most heuristic games to finish cleanly, got ${report.terminationCounts.GAME_OVER}/20`
  );
  assert.ok(report.p1CardStats.length > 0, 'Expected P1 card telemetry');
  assert.ok(report.p2CardStats.length > 0, 'Expected P2 card telemetry');
});
