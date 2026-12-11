import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlaytestDecks } from '../../data/playtestDecks';
import { createSeedDataset } from '../../data/tabs';
import { makeBoardInstance } from '../../engine/board';
import { createInitialMatchState, dispatchMatchAction } from '../../engine/reducer';
import type { CardDefinition, MatchState } from '../../engine/types';
import {
  BOT_LAB_GENERATIONS,
  baselineBot,
  championBot,
  gen002Bot,
  gen006Bot,
  gen008Bot,
  getBotByName,
  guidelineBot,
  heuristicBot,
  hybridBot,
  randomBot,
} from '../bots';
import { getLegalActions } from '../legalActions';
import {
  classifyDeckProfile,
  computeMatchupContext,
  inferOpponentProfile,
} from './archetype';
import { evaluateState } from './evaluateState';
import {
  BASELINE_GENOME,
  CHAMPION_GENOME,
  GEN_002_GENOME,
  GEN_006_GENOME,
  GEN_008_GENOME,
  GUIDELINE_GENOME,
  WEIGHT_BOUNDS,
  mutateGenome,
  type BotGenomeWeights,
} from './genome';
import { createHybridBot } from './hybridBot';
import {
  DeadEndTracker,
  computeBradleyTerryElo,
  computeDeadEndPenalty,
  runMatchWithTelemetry,
} from './telemetry';

const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));
const playtestDecks = createPlaytestDecks(dataset.playableCards);

function makeTestRng(initialSeed = 1337): () => number {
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

function getPlaytestDeckOrThrow(id: string) {
  const d = playtestDecks.find((deck) => deck.id === id);
  assert.ok(d, `Expected playtest deck ${id}`);
  return d;
}

test('mutateGenome is deterministic, JSON-serializable, and obeys all WEIGHT_BOUNDS', () => {
  const childA = mutateGenome(GUIDELINE_GENOME, makeTestRng(20261210), {
    generation: 2,
    id: 'gen-002-a',
    mutationRate: 0.75,
    mutationScale: 0.35,
  });
  const childB = mutateGenome(GUIDELINE_GENOME, makeTestRng(20261210), {
    generation: 2,
    id: 'gen-002-a',
    mutationRate: 0.75,
    mutationScale: 0.35,
  });

  assert.deepEqual(childA, childB);
  assert.equal(childA.parentId, GUIDELINE_GENOME.id);
  assert.equal(childA.generation, 2);

  // Round-trip JSON serialization must preserve exact structure
  assert.deepEqual(JSON.parse(JSON.stringify(childA)), childA);

  // Stress-test 25 chained aggressive mutations to verify strict bounds & zero NaN
  let cur = GUIDELINE_GENOME;
  const rng = makeTestRng(99991);
  for (let gen = 2; gen <= 26; gen++) {
    cur = mutateGenome(cur, rng, {
      generation: gen,
      id: `gen-${gen}`,
      mutationRate: 1.0,
      mutationScale: 0.6,
    });
    for (const key of Object.keys(WEIGHT_BOUNDS) as Array<keyof BotGenomeWeights>) {
      const [lo, hi] = WEIGHT_BOUNDS[key];
      const val = cur.weights[key];
      assert.ok(Number.isFinite(val), `Expected finite weight for ${key}, got ${val}`);
      assert.ok(val >= lo && val <= hi, `Weight ${key}=${val} out of bounds [${lo}, ${hi}]`);
    }
    assert.ok(cur.search.beamWidth >= 5 && cur.search.beamWidth <= 12);
    assert.ok(cur.search.promptBeamWidth >= 4 && cur.search.promptBeamWidth <= 9);
  }
});

test('classifyDeckProfile accurately classifies canonical playtest decks', () => {
  const classify = (deckId: string) => {
    const deck = getPlaytestDeckOrThrow(deckId);
    const cards = deck.cardIds.map((id) => getCardOrThrow(id));
    return classifyDeckProfile(cards, deck.loyalty);
  };

  const agroArenaKg = classify('playtest-agro-arena-kingdom');
  assert.equal(agroArenaKg.archetype, 'BLITZ_AGRO');
  assert.equal(agroArenaKg.crowdBuildStyle, 'BLITZ_LOW');
  assert.ok(agroArenaKg.speedScore >= 7.2, `Expected fast speedScore, got ${agroArenaKg.speedScore}`);

  const minionSorcs = classify('playtest-minion-sorcs');
  assert.equal(minionSorcs.archetype, 'SCALER');
  assert.ok(minionSorcs.speedScore <= 5.0, `Expected slow Sorcs speedScore, got ${minionSorcs.speedScore}`);

  const handDestSorcs = classify('playtest-hand-destruction-sorcs');
  assert.equal(handDestSorcs.archetype, 'GIMMICK');

  const fullMachines = classify('playtest-full-machines');
  assert.equal(fullMachines.archetype, 'SCALER');
  assert.equal(fullMachines.hasPingThreat, true);

  const kingdomChronites = classify('playtest-kingdom-chronites');
  assert.equal(kingdomChronites.archetype, 'PING');
  assert.equal(kingdomChronites.hasPingThreat, true);

  const arenaRamp = classify('playtest-arena-ramp');
  assert.equal(arenaRamp.archetype, 'AGRO_MIDRANGE');
  assert.equal(arenaRamp.crowdBuildStyle, 'COMBO_HIGH');
});

test('inferOpponentProfile uses strictly public info (no hidden deck peeking) and computeMatchupContext computes dangerHpThreshold', () => {
  const agroDeck = getPlaytestDeckOrThrow('playtest-agro-arena-kingdom');
  const sorcDeck = getPlaytestDeckOrThrow('playtest-minion-sorcs');

  const base = createInitialMatchState(sorcDeck.loyalty, agroDeck.loyalty, 'MATCH');
  const stateA: MatchState = {
    ...base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    players: {
      P1: {
        ...base.players.P1,
        deck: sorcDeck.cardIds.map((id) => getCardOrThrow(id)),
      },
      P2: {
        ...base.players.P2,
        deck: agroDeck.cardIds.map((id) => getCardOrThrow(id)),
        hand: [getCardOrThrow('KG028')], // unrevealed!
      },
    },
  };

  // Replace P2's hidden deck & unrevealed hand completely — inferOpponentProfile MUST return the exact same result!
  const stateB: MatchState = {
    ...stateA,
    players: {
      ...stateA.players,
      P2: {
        ...stateA.players.P2,
        deck: [getCardOrThrow('SR003'), getCardOrThrow('SR025')],
        hand: [getCardOrThrow('MC001')],
      },
    },
  };

  assert.deepEqual(inferOpponentProfile(stateA, 'P2'), inferOpponentProfile(stateB, 'P2'));

  // Slow Sorcs vs Fast Agro Arena Kingdom -> SLOW_VS_FAST, higher danger threshold with empty Front vs 2 blockers
  const ctxEmpty = computeMatchupContext(stateA, 'P1');
  assert.equal(ctxEmpty.posture, 'SLOW_VS_FAST');
  assert.equal(ctxEmpty.isFaster, false);

  const blocker1 = makeBoardInstance('blk-1', getCardOrThrow('KG021'), 'P1', 'front', 0, false);
  const blocker2 = makeBoardInstance('blk-2', getCardOrThrow('KG021'), 'P1', 'front', 1, false);
  const stateTwoBlockers: MatchState = {
    ...stateA,
    players: {
      ...stateA.players,
      P1: {
        ...stateA.players.P1,
        frontSlots: [blocker1, blocker2, null],
      },
    },
  };
  const ctxFull = computeMatchupContext(stateTwoBlockers, 'P1');
  assert.ok(
    ctxEmpty.dangerHpThreshold >= ctxFull.dangerHpThreshold + 3,
    `Expected empty Front dangerHp (${ctxEmpty.dangerHpThreshold}) >> 2-blocker dangerHp (${ctxFull.dangerHpThreshold})`
  );
});

test('computeBradleyTerryElo satisfies symmetry, analytic odds, transitivity, and mean=1500 anchor', () => {
  // 1. Exact symmetry -> both 1500
  const tied = computeBradleyTerryElo([{ playerA: 'botA', playerB: 'botB', winsA: 10, winsB: 10 }]);
  assert.equal(tied.botA, 1500);
  assert.equal(tied.botB, 1500);

  // 2. Analytic 75-25 odds -> diff = 400 * log10(3) ≈ 190.8485
  const odds75 = computeBradleyTerryElo([{ playerA: 'strong', playerB: 'weak', winsA: 75, winsB: 25 }]);
  const expectedDiff = 400 * Math.log10(3);
  const actualDiff = odds75.strong - odds75.weak;
  assert.ok(
    Math.abs(actualDiff - expectedDiff) < 0.05,
    `Expected Elo diff ~${expectedDiff.toFixed(2)}, got ${actualDiff.toFixed(2)}`
  );
  assert.ok(Math.abs((odds75.strong + odds75.weak) / 2 - 1500) < 0.05);

  // 3. Transitivity & ordering invariance
  const tri1 = computeBradleyTerryElo([
    { playerA: 'A', playerB: 'B', winsA: 7, winsB: 3 },
    { playerA: 'B', playerB: 'C', winsA: 8, winsB: 2 },
    { playerA: 'A', playerB: 'C', winsA: 9, winsB: 1 },
  ]);
  const tri2 = computeBradleyTerryElo([
    { playerA: 'C', playerB: 'A', winsA: 1, winsB: 9 },
    { playerA: 'B', playerB: 'A', winsA: 3, winsB: 7 },
    { playerA: 'C', playerB: 'B', winsA: 2, winsB: 8 },
  ]);
  assert.deepEqual(tri1, tri2);
  assert.ok(tri1.A > tri1.B && tri1.B > tri1.C);
  assert.ok(Math.abs((tri1.A + tri1.B + tri1.C) / 3 - 1500) < 0.1);

  // 4. Undefeated player doesn't produce NaN / Infinity
  const undefeated = computeBradleyTerryElo([
    { playerA: 'champ', playerB: 'rookie', winsA: 10, winsB: 0 },
  ]);
  assert.ok(Number.isFinite(undefeated.champ) && Number.isFinite(undefeated.rookie));
  assert.ok(undefeated.champ > undefeated.rookie);
});

test('DeadEndTracker catches Kingdom orphan S (Use), Machines Material hoard, and Altar self-loss', () => {
  // --- A. Kingdom Orphan S (Use) ---
  const kgBase = createInitialMatchState(
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const kgS: MatchState = {
    ...kgBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'S',
    turnNumber: 2,
    players: {
      ...kgBase.players,
      P1: {
        ...kgBase.players.P1,
        resources: { ...kgBase.players.P1.resources, kingdomLv: 1 },
        hand: [getCardOrThrow('KG027')], // LV1 card only — cannot level at E after jumping to LV2!
      },
    },
  };
  const afterSUse: MatchState = {
    ...kgS,
    players: {
      ...kgS.players,
      P1: {
        ...kgS.players.P1,
        kingdomSkippedBattleAndDraw: true,
        resources: { ...kgS.players.P1.resources, kingdomLv: 2 },
      },
    },
  };
  const endToP2: MatchState = {
    ...afterSUse,
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    phase: 'S',
    turnNumber: 3,
  };

  const trackerKg = new DeadEndTracker();
  trackerKg.observeStep(
    kgS,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'KINGDOM_S_LEVEL_UP' },
    afterSUse,
    'P1'
  );
  trackerKg.observeStep(afterSUse, { type: 'ADVANCE_PHASE' }, endToP2, 'P1');
  assert.equal(trackerKg.getMetrics('P1').kingdomOrphanStartLevelUps, 1);
  assert.ok(computeDeadEndPenalty(trackerKg.getMetrics('P1')) >= 4.0);

  // Verify non-orphan (leveled again at E to LV3) is NOT flagged!
  const trackerKgOk = new DeadEndTracker();
  const afterELevel: MatchState = {
    ...afterSUse,
    phase: 'E',
    players: {
      ...afterSUse.players,
      P1: {
        ...afterSUse.players.P1,
        resources: { ...afterSUse.players.P1.resources, kingdomLv: 3 },
      },
    },
  };
  trackerKgOk.observeStep(
    kgS,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'KINGDOM_S_LEVEL_UP' },
    afterSUse,
    'P1'
  );
  trackerKgOk.observeStep(afterSUse, { type: 'ADVANCE_PHASE' }, afterELevel, 'P1');
  trackerKgOk.observeStep(afterELevel, { type: 'ADVANCE_PHASE' }, { ...endToP2, players: afterELevel.players }, 'P1');
  assert.equal(trackerKgOk.getMetrics('P1').kingdomOrphanStartLevelUps, 0);

  // --- B. Machines Material Hoard ---
  const mcBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 4, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const mcEnd: MatchState = {
    ...mcBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'E',
    turnNumber: 6,
    players: {
      ...mcBase.players,
      P1: {
        ...mcBase.players.P1,
        frontSlots: [null, null, null],
        backSlots: [null, null, null],
        resources: { ...mcBase.players.P1.resources, machineMaterial: 6 },
      },
    },
  };
  const mcNextTurn: MatchState = {
    ...mcEnd,
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    phase: 'S',
    turnNumber: 7,
  };
  const trackerMc = new DeadEndTracker();
  trackerMc.observeStep(mcEnd, { type: 'ADVANCE_PHASE' }, mcNextTurn, 'P1');
  assert.equal(trackerMc.getMetrics('P1').machineMaterialHoardTurns, 1);

  // --- C. Altar of Desire Self-Loss ---
  const altarLoss: MatchState = {
    ...kgBase,
    stage: 'GAME_OVER',
    winner: 'P2',
    winReason: "Altar of Desire's DUR reached 0 (Altar of Desire loss condition).",
  };
  const trackerAltar = new DeadEndTracker();
  trackerAltar.finalizeMatch(altarLoss);
  assert.equal(trackerAltar.getMetrics('P1').altarSelfLosses, 1);
  assert.equal(trackerAltar.getMetrics('P2').altarSelfLosses, 0);
});

test('Guideline behavior: Immortal Mausoleum buries Living minion instead of itself, and passes when alone', () => {
  const base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 4, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );

  const mausoleum = getCardOrThrow('RA005'); // Immortal Mausoleum (R Use: Bury 1 from your field)
  const livingMinion: CardDefinition = { ...getCardOrThrow('RA006'), hasLiving: true }; // Sacrificial Soul (Living)

  const mausInst = makeBoardInstance('inst-maus', mausoleum, 'P1', 'back', 0, false);
  const livingInst = makeBoardInstance('inst-living', livingMinion, 'P1', 'front', 0, false);

  // Case 1: Immortal Mausoleum + Living minion on field -> MUST bury the Living minion, NOT itself!
  const stateWithLiving: MatchState = {
    ...base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'R',
    turnNumber: 3,
    fastSim: true,
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        life: 6,
        deck: [getCardOrThrow('RA010'), getCardOrThrow('RA012'), getCardOrThrow('RA014'), getCardOrThrow('RA001'), getCardOrThrow('RA002')],
        frontSlots: [livingInst, null, null],
        backSlots: [mausInst, null, null],
      },
    },
  };

  // Trigger Immortal Mausoleum's R (Use) to open CHOOSE_TARGETS prompt
  const prompted = dispatchMatchAction(
    stateWithLiving,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'inst-maus', abilityId: 'ra005-r-bury-field' },
    catalog
  );
  // Resolve stack if reply chain opened
  let targetPromptState = prompted;
  while (targetPromptState.replyChain.active && !targetPromptState.pendingPrompt) {
    targetPromptState = dispatchMatchAction(
      targetPromptState,
      { type: 'PASS_PRIORITY', player: targetPromptState.priorityPlayer },
      catalog
    );
  }
  assert.equal(targetPromptState.pendingPrompt?.kind, 'CHOOSE_TARGETS');

  const bot = createHybridBot({ genome: GUIDELINE_GENOME });
  const { actions: promptActions } = getLegalActions(targetPromptState, catalog);
  const chosenTarget = bot.chooseAction(targetPromptState, promptActions, 'P1', makeTestRng(), catalog);
  assert.equal(chosenTarget.type, 'RESOLVE_EFFECT_PROMPT');
  if (chosenTarget.type === 'RESOLVE_EFFECT_PROMPT') {
    const ids = chosenTarget.selectedTargetIds ?? [];
    assert.ok(
      ids.some((id) => id.includes('inst-living')),
      `Expected Immortal Mausoleum to bury Living minion, got ${ids.join(',')}`
    );
    assert.ok(
      !ids.some((id) => id.includes('inst-maus')),
      `Expected Immortal Mausoleum NOT to bury itself, got ${ids.join(',')}`
    );
  }

  // Case 2: Immortal Mausoleum ALONE on field -> MUST pass ADVANCE_PHASE instead of burying itself!
  const stateAlone: MatchState = {
    ...stateWithLiving,
    players: {
      ...stateWithLiving.players,
      P1: {
        ...stateWithLiving.players.P1,
        frontSlots: [null, null, null],
        backSlots: [mausInst, null, null],
      },
    },
  };

  const { actions: aloneActions } = getLegalActions(stateAlone, catalog);
  assert.ok(aloneActions.some((a) => a.type === 'ACTIVATE_BOARD_ABILITY'));
  assert.ok(aloneActions.some((a) => a.type === 'ADVANCE_PHASE'));

  const chosenAlone = bot.chooseAction(stateAlone, aloneActions, 'P1', makeTestRng(), catalog);
  assert.equal(
    chosenAlone.type,
    'ADVANCE_PHASE',
    `Expected Immortal Mausoleum alone on board to pass instead of self-burying, got ${chosenAlone.type}`
  );
});

test('Guideline behavior: Kingdom avoids orphan S (Use) when unable to also level up at E', () => {
  const base = createInitialMatchState(
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );

  // At LV 2 with only LV 1 cards in hand -> S (Use) jumps to LV 3, skips Draw & Combat,
  // and has NO LV >= 3 Kingdom card to level at E! Must advance to D instead.
  const state: MatchState = {
    ...base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'S',
    turnNumber: 3,
    fastSim: true,
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        life: 8,
        deck: [getCardOrThrow('KG021'), getCardOrThrow('KG008'), getCardOrThrow('KG007')],
        hand: [getCardOrThrow('KG027'), getCardOrThrow('KG028')], // LV1 cards only
        resources: { ...base.players.P1.resources, kingdomLv: 2 },
      },
    },
  };

  const { actions } = getLegalActions(state, catalog);
  assert.ok(
    actions.some((a) => a.type === 'ACTIVATE_FACTION_RULE' && a.ruleId === 'KINGDOM_S_LEVEL_UP'),
    'Expected KINGDOM_S_LEVEL_UP to be legal'
  );
  assert.ok(actions.some((a) => a.type === 'ADVANCE_PHASE'));

  const bot = createHybridBot({ genome: GUIDELINE_GENOME });
  const chosen = bot.chooseAction(state, actions, 'P1', makeTestRng(), catalog);
  assert.notEqual(
    chosen.type === 'ACTIVATE_FACTION_RULE' ? chosen.ruleId : '',
    'KINGDOM_S_LEVEL_UP',
    'Expected GUIDELINE_GENOME bot to avoid orphan Kingdom S (Use) when unable to level at E'
  );
});

test('Guideline behavior: Altar of Desire 1-DUR instant-loss risk is heavily penalized & tracked matches run cleanly', () => {
  const base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 4, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const altar = getCardOrThrow('RA018'); // Altar of Desire
  const altarDur1 = {
    ...makeBoardInstance('inst-altar', altar, 'P1', 'back', 0, false),
    currentDur: 1,
  };
  const stateSafe: MatchState = {
    ...base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'R',
    turnNumber: 4,
  };
  const stateDanger: MatchState = {
    ...stateSafe,
    players: {
      ...stateSafe.players,
      P1: {
        ...stateSafe.players.P1,
        backSlots: [altarDur1, null, null],
      },
    },
  };

  const scoreSafe = evaluateState(stateSafe, 'P1', GUIDELINE_GENOME);
  const scoreDanger = evaluateState(stateDanger, 'P1', GUIDELINE_GENOME);
  assert.ok(
    scoreDanger < scoreSafe - 80,
    `Expected 1-DUR Altar of Desire (${scoreDanger.toFixed(1)}) to be heavily penalized vs safe (${scoreSafe.toFixed(1)})`
  );

  // Smoke-test runMatchWithTelemetry comparing GUIDELINE_GENOME vs BASELINE_GENOME
  const d1 = getPlaytestDeckOrThrow('playtest-even-kingdom');
  const d2 = getPlaytestDeckOrThrow('playtest-full-machines');
  const tracked = runMatchWithTelemetry({
    p1Deck: d1,
    p2Deck: d2,
    p1Bot: createHybridBot({ name: 'guideline', genome: GUIDELINE_GENOME }),
    p2Bot: createHybridBot({ name: 'baseline', genome: BASELINE_GENOME }),
    cardCatalog: catalog,
    seed: 20261210,
    maxTurns: 25,
  });
  assert.notEqual(tracked.report.termination, 'ENGINE_ERROR');
  assert.notEqual(tracked.report.termination, 'STUCK');
  assert.notEqual(tracked.report.termination, 'INVARIANT_VIOLATION');
  assert.ok(Number.isFinite(computeDeadEndPenalty(tracked.combinedMetrics)));
});

test('Coach Fix 1: Reanimators stacked Discard is never outscored by a self-reshuffle wipe', () => {
  const base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 4, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const filler = Array.from({ length: 20 }, () => getCardOrThrow('RA010'));
  const stackedDiscardState: MatchState = {
    ...base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 8,
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        deck: [getCardOrThrow('RA001'), getCardOrThrow('RA002')],
        discard: filler,
      },
    },
  };
  const reshuffledEmptyDiscardState: MatchState = {
    ...stackedDiscardState,
    players: {
      ...stackedDiscardState.players,
      P1: {
        ...stackedDiscardState.players.P1,
        deck: [...filler, getCardOrThrow('RA001'), getCardOrThrow('RA002')],
        discard: [],
      },
    },
  };

  const scoreStacked = evaluateState(stackedDiscardState, 'P1', GUIDELINE_GENOME);
  const scoreReshuffled = evaluateState(reshuffledEmptyDiscardState, 'P1', GUIDELINE_GENOME);
  assert.ok(
    scoreStacked > scoreReshuffled + 8,
    `Expected stacked Reanimator Discard (${scoreStacked.toFixed(1)}) >> reshuffled empty Discard (${scoreReshuffled.toFixed(1)})`
  );
});

test('Coach Fix 2: Machines values spending 6 Stored Power to Vaporize an enemy threat over hoarding', () => {
  const base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 4, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 0, Machines: 4, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const collector = {
    ...makeBoardInstance('mc-col', getCardOrThrow('MC001'), 'P1', 'back', 0, false),
    customCounters: { storedPower: 6 },
  };
  const collectorSpent = {
    ...collector,
    customCounters: { storedPower: 0 },
  };
  const enemyCannon = makeBoardInstance('opp-can', getCardOrThrow('MC004'), 'P2', 'front', 0, false);

  const beforeVaporize: MatchState = {
    ...base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 5,
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        resources: { ...base.players.P1.resources, machineMaterial: 5, machinePower: 0 },
        hand: [getCardOrThrow('MC014')],
        backSlots: [collector, null, null],
      },
      P2: {
        ...base.players.P2,
        frontSlots: [enemyCannon, null, null],
      },
    },
  };

  const afterVaporize: MatchState = {
    ...beforeVaporize,
    players: {
      ...beforeVaporize.players,
      P1: {
        ...beforeVaporize.players.P1,
        hand: [],
        backSlots: [collectorSpent, null, null],
        discard: [getCardOrThrow('MC014')],
      },
      P2: {
        ...beforeVaporize.players.P2,
        frontSlots: [null, null, null],
        discard: [getCardOrThrow('MC004')],
      },
    },
  };

  const scoreBefore = evaluateState(beforeVaporize, 'P1', GUIDELINE_GENOME);
  const scoreAfter = evaluateState(afterVaporize, 'P1', GUIDELINE_GENOME);
  assert.ok(
    scoreAfter > scoreBefore + 3,
    `Expected spending 6 Stored Power to destroy enemy Drone Cannon (${scoreAfter.toFixed(1)}) > hoarding (${scoreBefore.toFixed(1)})`
  );
});

test('Coach Fix 3: Sorcerers multi-MP payment preserves 2-HP Mana Battery instead of killing it', () => {
  const base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const manaBattery = {
    ...makeBoardInstance('inst-bat', getCardOrThrow('SR003'), 'P1', 'front', 0, false),
    currentHp: 2,
    maxHp: 2,
  };
  const mpCard1: CardDefinition = { ...getCardOrThrow('SR001'), isMpCard: true, faceState: 'MP' };
  const mpCard2: CardDefinition = { ...getCardOrThrow('SR002'), isMpCard: true, faceState: 'MP' };
  const mpCard3: CardDefinition = { ...getCardOrThrow('SR004'), isMpCard: true, faceState: 'MP' };
  const mpCard4: CardDefinition = { ...getCardOrThrow('SR005'), isMpCard: true, faceState: 'MP' };
  const secondBattery = getCardOrThrow('SR003'); // 2 MP Minion (0/4) — high board value
  const extraNonMp = getCardOrThrow('SR001');

  const state: MatchState = {
    ...base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        deck: [getCardOrThrow('SR010'), getCardOrThrow('SR011'), getCardOrThrow('SR012'), getCardOrThrow('SR013'), getCardOrThrow('SR014')],
        frontSlots: [manaBattery, null, null],
        hand: [secondBattery, extraNonMp, mpCard1, mpCard2, mpCard3, mpCard4],
      },
    },
  };

  // Trigger playing Mana Battery (2 MP) to open CHOOSE_COST_CARDS prompt
  const prompted = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 },
    catalog
  );
  assert.equal(prompted.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');

  const bot = createHybridBot({ genome: GUIDELINE_GENOME });
  const { actions } = getLegalActions(prompted, catalog);
  const chosen = bot.chooseAction(prompted, actions, 'P1', makeTestRng(), catalog);
  assert.equal(chosen.type, 'RESOLVE_EFFECT_PROMPT');
  if (chosen.type === 'RESOLVE_EFFECT_PROMPT') {
    const batPicks = (chosen.selectedTargetIds ?? []).filter((id) => id.startsWith('mp-bat:inst-bat'));
    assert.ok(
      batPicks.length <= 1,
      `Expected bot to spend at most 1 HP from 2-HP Mana Battery (preserving it!), got ${batPicks.length} picks (${(chosen.selectedTargetIds ?? []).join(',')})`
    );
  }
});

test('Coach Fix 4: Arena Combat Cheer/Boo symmetry rewards active attacker winning combat', () => {
  const base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 4, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 4, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  // Active P1 in Combat (C) holding a Cheer card & Boo card; P2 holding a Boo card.
  // Gaining +1 Cheer for P1 and +1 Boo for P2 on a combat kill must NOT be net negative for P1!
  const beforeKill: MatchState = {
    ...base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 4,
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        hand: [getCardOrThrow('AR017')], // 3C
        resources: { ...base.players.P1.resources, arenaCheers: 0, arenaBoos: 0 },
      },
      P2: {
        ...base.players.P2,
        hand: [getCardOrThrow('AR018')], // 2B
        resources: { ...base.players.P2.resources, arenaCheers: 0, arenaBoos: 0 },
      },
    },
  };
  const afterCheerBooExchange: MatchState = {
    ...beforeKill,
    players: {
      P1: {
        ...beforeKill.players.P1,
        resources: { ...beforeKill.players.P1.resources, arenaCheers: 1, arenaBoos: 0 },
      },
      P2: {
        ...beforeKill.players.P2,
        resources: { ...beforeKill.players.P2.resources, arenaCheers: 0, arenaBoos: 1 },
      },
    },
  };

  const sBefore = evaluateState(beforeKill, 'P1', GUIDELINE_GENOME);
  const sAfter = evaluateState(afterCheerBooExchange, 'P1', GUIDELINE_GENOME);
  assert.ok(
    sAfter > sBefore,
    `Expected active Arena attacker gaining +1 Cheer vs defender +1 Boo in Combat to be net positive (${sAfter.toFixed(2)} > ${sBefore.toFixed(2)})`
  );
});

test('Static JSON promoted genomes & BOT_LAB_GENERATIONS registry resolve cleanly without heuristic/random', () => {
  const promotedGenomes = [
    { genome: BASELINE_GENOME, expectedGen: 0, expectedId: 'gen-000-baseline' },
    { genome: GUIDELINE_GENOME, expectedGen: 1, expectedId: 'gen-001-guideline' },
    { genome: GEN_002_GENOME, expectedGen: 2, expectedId: 'gen-002' },
    { genome: GEN_006_GENOME, expectedGen: 6, expectedId: 'gen-006' },
    { genome: GEN_008_GENOME, expectedGen: 8, expectedId: 'gen-008' },
    { genome: CHAMPION_GENOME, expectedGen: GEN_008_GENOME.generation, expectedId: GEN_008_GENOME.id },
  ];

  for (const { genome, expectedGen, expectedId } of promotedGenomes) {
    assert.equal(genome.generation, expectedGen);
    assert.equal(genome.id, expectedId);
    for (const key of Object.keys(WEIGHT_BOUNDS) as Array<keyof BotGenomeWeights>) {
      const [lo, hi] = WEIGHT_BOUNDS[key];
      const val = genome.weights[key];
      assert.ok(Number.isFinite(val), `Expected finite weight ${key} in ${genome.id}`);
      assert.ok(val >= lo && val <= hi, `Expected ${genome.id}.${key}=${val} within [${lo}, ${hi}]`);
    }
  }

  // Ordered newest / champion first, excluding heuristic and random
  assert.deepEqual(
    BOT_LAB_GENERATIONS.map((entry) => entry.id),
    ['champion', 'gen-006', 'gen-002', 'guideline', 'baseline']
  );
  assert.deepEqual(
    BOT_LAB_GENERATIONS.map((entry) => entry.generation),
    [CHAMPION_GENOME.generation, 6, 2, 1, 0]
  );

  for (const entry of BOT_LAB_GENERATIONS) {
    assert.ok(entry.shortLabel.startsWith('Gen-'));
    assert.ok(entry.label.length > 0 && entry.tagline.length > 0);
    const resolved = getBotByName(entry.id);
    assert.notEqual(resolved.name, 'heuristic');
    assert.notEqual(resolved.name, 'random');
  }

  // Exact generation & legacy alias bindings in getBotByName
  assert.equal(getBotByName('champion'), championBot);
  assert.equal(getBotByName('gen-008'), gen008Bot);
  assert.equal(getBotByName('gen-006'), gen006Bot);
  assert.equal(getBotByName('gen-002'), gen002Bot);
  assert.equal(getBotByName('guideline'), guidelineBot);
  assert.equal(getBotByName('gen-001'), guidelineBot);
  assert.equal(getBotByName('baseline'), baselineBot);
  assert.equal(getBotByName('gen-000'), baselineBot);
  assert.equal(getBotByName('hybrid'), hybridBot);
  assert.equal(getBotByName('heuristic'), heuristicBot);
  assert.equal(getBotByName('random'), randomBot);
});
