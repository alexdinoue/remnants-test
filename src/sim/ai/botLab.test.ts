import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlaytestDecks } from '../../data/playtestDecks';
import { createSeedDataset } from '../../data/tabs';
import { makeBoardInstance } from '../../engine/board';
import { makeHuskCardDefinition } from '../../engine/geneHunters';
import { makeDroneCardDefinition } from '../../engine/machines';
import { createInitialMatchState, dispatchMatchAction, findBoardInstance } from '../../engine/reducer';
import type { BoardCardInstance, CardDefinition, MatchAction, MatchState } from '../../engine/types';
import {
  BOT_LAB_GENERATIONS,
  baselineBot,
  championBot,
  gen002Bot,
  gen006Bot,
  gen008Bot,
  gen011Bot,
  gen017Bot,
  gen022Bot,
  gen030Bot,
  gen032Bot,
  gen035Bot,
  gen042Bot,
  gen043Bot,
  getBotByName,
  guidelineBot,
  heuristicBot,
  hybridBot,
  randomBot,
} from '../bots';
import { getLegalActions } from '../legalActions';
import {
  analyzeDeckWinPlan,
  classifyDeckProfile,
  computeMatchupContext,
  inferOpponentProfile,
} from './archetype';
import {
  computeDeckSurvivalStatus,
  computeHandCardValue,
  evaluateState,
} from './evaluateState';
import {
  BASELINE_GENOME,
  CHAMPION_GENOME,
  GEN_002_GENOME,
  GEN_006_GENOME,
  GEN_008_GENOME,
  GEN_011_GENOME,
  GEN_017_GENOME,
  GEN_022_GENOME,
  GEN_030_GENOME,
  GEN_032_GENOME,
  GEN_035_GENOME,
  GEN_042_GENOME,
  GEN_043_GENOME,
  GUIDELINE_GENOME,
  WEIGHT_BOUNDS,
  mutateGenome,
  resolveEffectiveGenome,
  type BotGenomeWeights,
} from './genome';
import { createHybridBot, simulateAction } from './hybridBot';
import {
  computeOpponentProjectedNextTurnLethal,
  computeStrategicPosture,
  detectDesperationAndScoreOuts,
  inferDeckGameplan,
  parseMinimumHandSizeToPlay,
} from './gameplan';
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

  const handDestSorcs = classify('playtest-wacky-3-void-anchor-mana-destruction-mill-lock');
  assert.equal(handDestSorcs.archetype, 'GIMMICK');

  const fullMachines = classify('playtest-full-machines');
  assert.equal(fullMachines.archetype, 'SCALER');
  assert.equal(fullMachines.hasPingThreat, true);

  const kingdomChronites = classify('playtest-hybrid-kg2-cn2-tax-collector-flatten-snipers');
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
    { genome: GEN_011_GENOME, expectedGen: 11, expectedId: 'gen-011' },
    { genome: GEN_017_GENOME, expectedGen: 17, expectedId: 'gen-017' },
    { genome: GEN_022_GENOME, expectedGen: 22, expectedId: 'gen-022' },
    { genome: GEN_030_GENOME, expectedGen: 30, expectedId: 'gen-030' },
    { genome: GEN_032_GENOME, expectedGen: 32, expectedId: 'gen-032' },
    { genome: GEN_035_GENOME, expectedGen: 35, expectedId: 'gen-035' },
    { genome: GEN_042_GENOME, expectedGen: 42, expectedId: 'gen-042' },
    { genome: GEN_043_GENOME, expectedGen: 43, expectedId: 'gen-043' },
    { genome: CHAMPION_GENOME, expectedGen: GEN_043_GENOME.generation, expectedId: GEN_043_GENOME.id },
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
    ['champion', 'gen-042', 'gen-035', 'gen-032', 'gen-030', 'gen-022', 'gen-017', 'gen-011', 'gen-008', 'gen-006', 'gen-002', 'guideline', 'baseline']
  );
  assert.deepEqual(
    BOT_LAB_GENERATIONS.map((entry) => entry.generation),
    [CHAMPION_GENOME.generation, 42, 35, 32, 30, 22, 17, 11, 8, 6, 2, 1, 0]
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
  assert.equal(getBotByName('gen-043'), gen043Bot);
  assert.equal(getBotByName('gen-042'), gen042Bot);
  assert.equal(getBotByName('gen-035'), gen035Bot);
  assert.equal(getBotByName('gen-032'), gen032Bot);
  assert.equal(getBotByName('gen-030'), gen030Bot);
  assert.equal(getBotByName('gen-022'), gen022Bot);
  assert.equal(getBotByName('gen-017'), gen017Bot);
  assert.equal(getBotByName('gen-011'), gen011Bot);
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

test('Step 1 & 2 Drone Combat: keeps Drones ready in Group phase when Power is unneeded, swings all Drones (no vanishing near-lethal cliff), and taps Drone in 2-ply when +1P unlocks a play', () => {
  const base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 4, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const fillerDeck = Array.from({ length: 12 }, () => getCardOrThrow('MC010'));
  const drone1 = {
    ...makeBoardInstance(
      'drone-1',
      makeDroneCardDefinition(getCardOrThrow('MC010'), 'P1'),
      'P1',
      'front',
      3,
      false
    ),
    customFlags: { ignoreFrontCap: true },
  };
  const drone2 = {
    ...makeBoardInstance(
      'drone-2',
      makeDroneCardDefinition(getCardOrThrow('MC010'), 'P1'),
      'P1',
      'front',
      4,
      false
    ),
    customFlags: { ignoreFrontCap: true },
  };
  const collector = makeBoardInstance('mc-col', getCardOrThrow('MC001'), 'P1', 'back', 0, false);

  // Case A: Empty hand, opponent at 3 HP with open Front -> do NOT exhaust Drones for idle Power in Group!
  const groupOpenState: MatchState = {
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
        deck: fillerDeck,
        hand: [],
        frontSlots: [null, null, null, drone1, drone2],
        backSlots: [collector, null, null],
      },
      P2: {
        ...base.players.P2,
        life: 3,
        deck: fillerDeck,
        frontSlots: [null, null, null],
      },
    },
  };

  const bot = createHybridBot({ genome: CHAMPION_GENOME });
  const { actions: gActions } = getLegalActions(groupOpenState, catalog);
  assert.ok(
    gActions.some(
      (a) => a.type === 'ACTIVATE_FACTION_RULE' && a.ruleId === 'MACHINES_G_EXHAUST_FOR_POWER'
    ),
    'Expected MACHINES_G_EXHAUST_FOR_POWER to be legal in Group phase'
  );
  const gChoice = bot.chooseAction(groupOpenState, gActions, 'P1', makeTestRng(101), catalog);
  assert.equal(
    gChoice.type,
    'ADVANCE_PHASE',
    `Expected bot to advance to Combat instead of wasting ready Drones on idle Power, got ${gChoice.type}`
  );

  // Case B: In Combat phase, BOTH Drones swing face (including last Drone knocking P2 from 3 -> 2 -> 1 HP!)
  let combatState: MatchState = { ...groupOpenState, phase: 'C' };
  for (let swing = 1; swing <= 2; swing++) {
    const { actions: cActions } = getLegalActions(combatState, catalog);
    const cChoice = bot.chooseAction(combatState, cActions, 'P1', makeTestRng(200 + swing), catalog);
    assert.equal(
      cChoice.type,
      'DECLARE_ATTACK',
      `Expected Drone #${swing} to attack face instead of passing Combat, got ${cChoice.type}`
    );
    combatState = dispatchMatchAction(combatState, cChoice, catalog);
    while (combatState.replyChain.active) {
      combatState = dispatchMatchAction(
        combatState,
        { type: 'PASS_PRIORITY', player: combatState.priorityPlayer },
        catalog
      );
    }
  }
  assert.equal(combatState.players.P2.life, 1, 'Expected both 1/1 Drones to deal 2 total face damage');

  // Case C (2-Ply Sequencer): Find a Machines card with exact Power cost > 0 (e.g. 2P or 3P, 0M)
  // and give P1 (reqPower - 1) Power in pool + bricked/high-HP opponent so tapping 1 Drone unlocks playing it!
  const powerPayoff = dataset.playableCards.find(
    (c) =>
      c.faction === 'Machines' &&
      (c.type.includes('Minion') || c.type.includes('Building')) &&
      /^\d+P$/i.test(c.cost.trim())
  );
  assert.ok(powerPayoff, 'Expected a pure-Power Machines minion/building');
  const reqPower = parseInt(powerPayoff.cost, 10);

  const groupNeedPowerState: MatchState = {
    ...groupOpenState,
    players: {
      ...groupOpenState.players,
      P1: {
        ...groupOpenState.players.P1,
        hand: [{ ...powerPayoff }],
        resources: { ...groupOpenState.players.P1.resources, machinePower: Math.max(0, reqPower - 1) },
      },
      P2: {
        ...groupOpenState.players.P2,
        life: 10,
      },
    },
  };
  const { actions: g2Actions } = getLegalActions(groupNeedPowerState, catalog);
  assert.ok(
    !g2Actions.some((a) => a.type === 'PLAY_FROM_HAND'),
    'Payoff card must not be directly affordable before tapping Drone for +1P'
  );
  const g2Choice = bot.chooseAction(groupNeedPowerState, g2Actions, 'P1', makeTestRng(303), catalog);
  assert.equal(
    g2Choice.type === 'ACTIVATE_FACTION_RULE' ? g2Choice.ruleId : g2Choice.type,
    'MACHINES_G_EXHAUST_FOR_POWER',
    'Expected 2-ply sequencer to tap 1 Drone for +1P when it unlocks playing a Machines card from hand'
  );
});

test('Step 2 Multi-Attacker Gang-Up: Drones team up in Combat to destroy 3-HP 0-ATK engines and 3/2 threats', () => {
  const base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 4, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const fillerDeck = Array.from({ length: 12 }, () => getCardOrThrow('MC010'));
  const makeDrone = (idx: number) => ({
    ...makeBoardInstance(
      `gang-drone-${idx}`,
      makeDroneCardDefinition(getCardOrThrow('MC010'), 'P1'),
      'P1',
      'front',
      2 + idx,
      false
    ),
    customFlags: { ignoreFrontCap: true },
  });

  // Case A: Three 1/1 Drones vs a 0/3 Front engine (Collector in Front with 3 HP) -> 3-hit gang takedown!
  const enemyZeroAtkEngine = {
    ...makeBoardInstance('opp-col-3hp', getCardOrThrow('MC001'), 'P2', 'front', 0, false),
    currentAtk: 0,
    currentHp: 3,
    maxHp: 3,
  };
  const stateZeroAtk: MatchState = {
    ...base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 5,
    fastSim: true,
    players: {
      P1: {
        ...base.players.P1,
        life: 8,
        deck: fillerDeck,
        frontSlots: [null, null, null, makeDrone(1), makeDrone(2), makeDrone(3)],
      },
      P2: {
        ...base.players.P2,
        life: 6,
        deck: fillerDeck,
        frontSlots: [enemyZeroAtkEngine, null, null],
      },
    },
  };

  const bot = createHybridBot({ genome: CHAMPION_GENOME });
  const { actions: actsA } = getLegalActions(stateZeroAtk, catalog);
  const chosenA = bot.chooseAction(stateZeroAtk, actsA, 'P1', makeTestRng(404), catalog);
  assert.equal(
    chosenA.type,
    'DECLARE_ATTACK',
    `Expected 3 Drones to gang-kill 0/3 enemy Collector, got ${chosenA.type}`
  );
  if (chosenA.type === 'DECLARE_ATTACK') {
    assert.equal(chosenA.targetInstanceId, 'opp-col-3hp');
  }

  // Case B: Sacrificial 2-Drone gang-up trade into a 3/2 Front threat (Knight damaged to 3/2)
  const enemyThreat32 = {
    ...makeBoardInstance('opp-knight-32', getCardOrThrow('KG021'), 'P2', 'front', 0, false),
    currentAtk: 3,
    currentHp: 2,
    maxHp: 3,
  };
  const stateSacGang: MatchState = {
    ...stateZeroAtk,
    players: {
      ...stateZeroAtk.players,
      P2: {
        ...stateZeroAtk.players.P2,
        frontSlots: [enemyThreat32, null, null],
      },
    },
  };
  const { actions: actsB } = getLegalActions(stateSacGang, catalog);
  const chosenB = bot.chooseAction(stateSacGang, actsB, 'P1', makeTestRng(405), catalog);
  assert.equal(
    chosenB.type,
    'DECLARE_ATTACK',
    `Expected 2 Drones to sacrifice-gang-kill 3/2 enemy Knight threat, got ${chosenB.type}`
  );
  if (chosenB.type === 'DECLARE_ATTACK') {
    assert.equal(chosenB.targetInstanceId, 'opp-knight-32');
  }
});

test('Step 1 Exact Deck-Out Horizon: avoids Machines L4 +4 reshuffle death trap and Kingdom/Sorcerers last-card draw', () => {
  // 1. Machines L4 at End phase with deck=1, discard=6:
  // Next D phase, Machines L3 D (Auto) turns the 1 deck card into a Drone -> deck=0 -> Machines L3 draws 2 cards
  // + Machines L4 reshuffle draws +4 bonus cards = 6 cards required! Draining discard 6 -> 5 is fatal next turn!
  const mcBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 4, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const mcCard = () => getCardOrThrow('MC010');
  const mcEndState: MatchState = {
    ...mcBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'E',
    turnNumber: 14,
    fastSim: true,
    players: {
      P1: {
        ...mcBase.players.P1,
        life: 8,
        deck: [mcCard()],
        discard: [mcCard(), mcCard(), mcCard(), mcCard(), mcCard(), mcCard()], // 6 cards = exact survival floor!
        oblivion: [mcCard(), mcCard(), mcCard(), mcCard(), mcCard(), mcCard()],
      },
      P2: {
        ...mcBase.players.P2,
        life: 10,
        deck: Array.from({ length: 15 }, mcCard),
      },
    },
  };

  assert.equal(computeDeckSurvivalStatus(mcEndState, 'P1').willDeckOutNextDraw, false);
  const mcIfDrained: MatchState = {
    ...mcEndState,
    players: {
      ...mcEndState.players,
      P1: {
        ...mcEndState.players.P1,
        discard: mcEndState.players.P1.discard.slice(1), // 5 cards -> fatal on Machines L3(2) + L4(+4) = 6 draw!
      },
    },
  };
  assert.equal(computeDeckSurvivalStatus(mcIfDrained, 'P1').willDeckOutNextDraw, true);

  const bot = createHybridBot({ genome: CHAMPION_GENOME });
  const { actions: mcActions } = getLegalActions(mcEndState, catalog);
  assert.ok(
    mcActions.some(
      (a) => a.type === 'ACTIVATE_FACTION_RULE' && a.ruleId === 'MACHINES_E_DISCARD_DRONE'
    ),
    'Expected MACHINES_E_DISCARD_DRONE to be legal'
  );
  const mcChoice = bot.chooseAction(mcEndState, mcActions, 'P1', makeTestRng(505), catalog);
  assert.equal(
    mcChoice.type,
    'ADVANCE_PHASE',
    `Expected Machines L4 bot to preserve 6-card Discard survival floor instead of draining into deck-out, got ${mcChoice.type}`
  );

  // 2. Faction Draw-phase modifier horizon accuracy:
  // - Sorcerers L4 reduces mandatory Draw-phase draw from 1 -> 0 (safe at deck=0, discard=5 unless voluntary draw).
  // - Arena L4 increases mandatory Draw-phase draw from 1 -> 2 (fatal next D phase at deck=1, discard=0!).
  const srBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 4, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const srMp = (): CardDefinition => ({ ...getCardOrThrow('SR001'), isMpCard: true, faceState: 'MP' });
  const drawModState: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'E',
    turnNumber: 15,
    fastSim: true,
    players: {
      P1: {
        ...srBase.players.P1,
        life: 8,
        deck: [],
        hand: [srMp(), srMp(), srMp(), srMp()],
        discard: [srMp(), srMp(), srMp(), srMp(), srMp()],
      },
      P2: {
        ...srBase.players.P2,
        life: 10,
        deck: [getCardOrThrow('AR001')],
        hand: [getCardOrThrow('AR001'), getCardOrThrow('AR001'), getCardOrThrow('AR001'), getCardOrThrow('AR001'), getCardOrThrow('AR001')],
        discard: [],
      },
    },
  };
  const srSurv = computeDeckSurvivalStatus(drawModState, 'P1');
  assert.equal(srSurv.mandatoryDrawCount, 0, 'Sorcerers L4 should have 0 mandatory Draw-phase draws');
  assert.equal(srSurv.willDeckOutNextDraw, false, 'Sorcerers L4 with 0 mandatory draws survives next D phase at deck=0');

  const arSurv = computeDeckSurvivalStatus(drawModState, 'P2');
  assert.equal(arSurv.mandatoryDrawCount, 2, 'Arena L4 should have 2 mandatory Draw-phase draws');
  assert.equal(arSurv.willDeckOutNextDraw, true, 'Arena L4 with deck=1, discard=0 will deck out on 2-card D phase');
});

test('Coach Pass 3: Sap Mana caps Drain attach to preserve Sorcerers L3+ 3-MP floor, Ultimate Lifeform plays Front, and specialist weights resolve cleanly', () => {
  // 1. Sorcerers L4 playing Sap Mana (SR024, Drain 2, 0 MP cost) with 5 Hand MP and 0 other faceup cards
  // MUST cap attached MP at <= 2 (instead of over-attaching 5 MP) so >= 3 Hand MP remain for Sorcerers L2/L3 permanent draw!
  // Meanwhile, non-Drain Spell Overload (SR025) does not trap unnecessary attached MP.
  const srBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const mp = (): CardDefinition => ({ ...getCardOrThrow('SR001'), isMpCard: true, faceState: 'MP' });
  const sapMana = getCardOrThrow('SR024');
  const srState: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...srBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR001')),
        hand: [sapMana, mp(), mp(), mp(), mp(), mp()],
      },
      P2: {
        ...srBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
        hand: [mp(), mp(), mp()],
      },
    },
  };
  const bot = createHybridBot({ genome: CHAMPION_GENOME });
  const { actions: srActs } = getLegalActions(srState, catalog);
  const srPlayOrPass = srActs.filter((a) => a.type === 'PLAY_FROM_HAND' || a.type === 'ADVANCE_PHASE');
  const srPlay = bot.chooseAction(srState, srPlayOrPass, 'P1', makeTestRng(707), catalog);
  assert.equal(srPlay.type, 'PLAY_FROM_HAND');
  if (srPlay.type === 'PLAY_FROM_HAND') {
    const attached = srPlay.attachMpHandIndices?.length ?? 0;
    assert.ok(
      attached >= 1 && attached <= 2,
      `Expected Sap Mana (Drain 2) to attach 1..2 MP (out of 5 available) and preserve 3-MP Sorcerers draw floor, got ${attached}`
    );
  }

  // 2. Full Gene Hunters Ultimate Lifeform (GH007, region Any, 0/1 printed) MUST play into Front row so it can attack!
  const ghBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 4, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const fodder1 = makeBoardInstance('gh-f1', getCardOrThrow('GH029'), 'P1', 'front', 0, false);
  const fodder2 = makeBoardInstance('gh-f2', getCardOrThrow('GH029'), 'P1', 'front', 1, false);
  const ghState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        hand: [getCardOrThrow('GH007')],
        frontSlots: [fodder1, fodder2, null],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const { actions: ghActs } = getLegalActions(ghState, catalog);
  const ghFirst = bot.chooseAction(ghState, ghActs, 'P1', makeTestRng(808), catalog);
  assert.ok(
    ghFirst.type === 'ACTIVATE_FACTION_RULE' || ghFirst.type === 'PLAY_FROM_HAND',
    `Expected Full Gene Hunters 2-ply sequencer to spawn free Husk fodder first or play Ultimate Lifeform, got ${ghFirst.type}`
  );
  const ghPlayOrPass = ghActs.filter((a) => a.type === 'PLAY_FROM_HAND' || a.type === 'ADVANCE_PHASE');
  const ghPlay = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    ghState,
    ghPlayOrPass,
    'P1',
    makeTestRng(808),
    catalog
  );
  assert.equal(ghPlay.type, 'PLAY_FROM_HAND');
  if (ghPlay.type === 'PLAY_FROM_HAND') {
    assert.equal(ghPlay.row, 'front', 'Expected Ultimate Lifeform to play into Front row');
  }

  // 3. Archetype & Deck-specific specialist overrides merge cleanly via resolveEffectiveGenome & mutateGenome
  const archMut = mutateGenome(CHAMPION_GENOME, makeTestRng(909), {
    generation: 12,
    id: 'gen-012-arch',
    mutationRate: 1.0,
    mutationScale: 0.3,
    targetArchetype: 'BLITZ_AGRO',
  });
  assert.deepEqual(archMut.weights, CHAMPION_GENOME.weights, 'Base weights must stay frozen during targetArchetype mutation');
  assert.ok(archMut.archetypeWeights?.BLITZ_AGRO, 'Expected BLITZ_AGRO specialist overrides');
  const resolvedBlitz = resolveEffectiveGenome(archMut, 'BLITZ_AGRO');
  const resolvedScaler = resolveEffectiveGenome(archMut, 'SCALER');
  assert.deepEqual(resolvedScaler.weights, resolveEffectiveGenome(CHAMPION_GENOME, 'SCALER').weights);
  assert.notDeepEqual(resolvedBlitz.weights, resolveEffectiveGenome(CHAMPION_GENOME, 'BLITZ_AGRO').weights);

  const deckMut = mutateGenome(archMut, makeTestRng(910), {
    generation: 13,
    id: 'gen-013-deck',
    mutationRate: 1.0,
    mutationScale: 0.3,
    targetDeckId: 'playtest-full-gene-hunters',
  });
  const resolvedByName = resolveEffectiveGenome(deckMut, 'SCALER', 'Full Gene Hunters');
  assert.notDeepEqual(resolvedByName.weights, CHAMPION_GENOME.weights);
});

test('Step 2 Runtime 40-Card Win-Con Introspection: identifies win plans & protects unique win-cons over fodder', () => {
  const analyze = (deckId: string) => {
    const deck = getPlaytestDeckOrThrow(deckId);
    assert.equal(deck.cardIds.length, 40, `Expected 40-card legal deck for ${deckId}`);
    const cards = deck.cardIds.map((id) => getCardOrThrow(id));
    const profile = classifyDeckProfile(cards, deck.loyalty);
    return analyzeDeckWinPlan(cards, deck.loyalty, profile);
  };

  const droneSpamPlan = analyze('playtest-drone-spam');
  assert.equal(droneSpamPlan.primaryWinPlan, 'DRONE_SWARM');
  assert.ok(droneSpamPlan.winConCardIds.size >= 2);

  const handDestPlan = analyze('playtest-wacky-3-void-anchor-mana-destruction-mill-lock');
  assert.equal(handDestPlan.primaryWinPlan, 'MILL_LOCKOUT');
  assert.ok(handDestPlan.winConCardIds.size >= 2);

  const kgChronPlan = analyze('playtest-hybrid-kg2-cn2-tax-collector-flatten-snipers');
  assert.equal(kgChronPlan.primaryWinPlan, 'DIRECT_BURN');

  const fullGhPlan = analyze('playtest-gh-l4-human-2-starter-husk-jelleagle-cube-lifeform');
  assert.ok(fullGhPlan.winConCardIds.size >= 2, 'Expected GH L4 40-card deck to identify key absorb scalers/finishers');

  const fullReanDeck = getPlaytestDeckOrThrow('playtest-ra-l4-summoning-stone-cadaver-foundation-blitz');
  const fullReanCards = fullReanDeck.cardIds.map((id) => getCardOrThrow(id));
  const fullReanPlan = analyzeDeckWinPlan(fullReanCards, fullReanDeck.loyalty);
  assert.ok(fullReanPlan.winConCardIds.size >= 2);

  const winConId = Array.from(fullReanPlan.winConCardIds)[0];
  const winConCard = getCardOrThrow(winConId);
  const baseState = createInitialMatchState(fullReanDeck.loyalty, fullReanDeck.loyalty, 'MATCH');
  const testState: MatchState = {
    ...baseState,
    players: {
      ...baseState.players,
      P1: {
        ...baseState.players.P1,
        hand: [winConCard],
      },
    },
  };
  const valWithoutPlan = computeHandCardValue(winConCard, testState, 'P1', GUIDELINE_GENOME);
  const valWithPlan = computeHandCardValue(
    winConCard,
    testState,
    'P1',
    GUIDELINE_GENOME,
    fullReanPlan
  );
  assert.ok(
    valWithPlan > valWithoutPlan + 1.5,
    `Expected unique win-con hand protection boost (${valWithPlan.toFixed(2)} > ${valWithoutPlan.toFixed(2)} + 1.5)`
  );
});

test('Dec 12 Rules Audit AI Polish: Whirling Golem preserves active board engines, Reanimators L2 GS discard pitches cant-play fatty over Living, and No-HP Front does not count as blocker', () => {
  const bot = createHybridBot({ genome: CHAMPION_GENOME });
  const mp = (): CardDefinition => ({ ...getCardOrThrow('SR001'), isMpCard: true, faceState: 'MP' });

  // 1. SR011 Whirling Golem G/R (Use) ("Attach up to 5 cards on your field") must NEVER scoop active own minions/engines!
  const srBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const golem = makeBoardInstance('sr-golem', getCardOrThrow('SR011'), 'P1', 'front', 0, false, {
    attachedMp: [mp()],
  });
  const leech = makeBoardInstance('sr-leech', getCardOrThrow('SR005'), 'P1', 'front', 1, false, {
    attachedMp: [mp()],
  });
  const battery = makeBoardInstance('sr-bat', getCardOrThrow('SR006'), 'P1', 'back', 0, false, {
    attachedMp: [mp()],
  });
  const srFieldState: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...srBase.players.P1,
        hand: [mp(), mp(), mp()],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR001')),
        frontSlots: [golem, leech, null],
        backSlots: [battery, null, null],
      },
      P2: {
        ...srBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const { actions: srActs } = getLegalActions(srFieldState, catalog);
  const srPlayOrAbil = srActs.filter(
    (a) => a.type === 'ACTIVATE_BOARD_ABILITY' || a.type === 'ADVANCE_PHASE'
  );
  const srChoice = bot.chooseAction(srFieldState, srPlayOrAbil, 'P1', makeTestRng(1212), catalog);
  assert.notEqual(
    srChoice.type === 'ACTIVATE_BOARD_ABILITY' ? srChoice.abilityId : '',
    'sr011-use-attach',
    'Expected Whirling Golem not to cannibalize active Mana Leech / Mana Battery'
  );

  // Even if already inside the ATTACH_OWN_BOARD_CARDS_TO_SELF prompt, bot picks 0 targets ([]) instead of eating active engines!
  const promptedState = dispatchMatchAction(
    srFieldState,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'sr-golem', abilityId: 'sr011-use-attach' },
    catalog
  );
  // Resolve reply chain if ability went onto stack first
  let curPromptState = promptedState;
  for (let step = 0; step < 4 && !curPromptState.pendingPrompt && curPromptState.replyChain.active; step++) {
    curPromptState = dispatchMatchAction(
      curPromptState,
      { type: 'PASS_PRIORITY', player: curPromptState.priorityPlayer },
      catalog
    );
  }
  if (curPromptState.pendingPrompt) {
    const { actions: pActs } = getLegalActions(curPromptState, catalog);
    const pChoice = bot.chooseAction(curPromptState, pActs, 'P1', makeTestRng(1213), catalog);
    assert.equal(pChoice.type, 'RESOLVE_EFFECT_PROMPT');
    if (pChoice.type === 'RESOLVE_EFFECT_PROMPT') {
      assert.deepEqual(
        pChoice.selectedTargetIds ?? [],
        [],
        `Expected Whirling Golem prompt to select 0 targets instead of active board engines, got ${JSON.stringify(pChoice.selectedTargetIds)}`
      );
    }
  }

  // 2. Reanimators [L2] GS (Auto): Discard 1 from hand pitches "Can't be played while in a hand" card (RA013 Ancient Archer)
  // over a Living minion (RA012 Empathic Wanderer) or spell!
  const raInit = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 4, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const cantPlayCard = getCardOrThrow('RA013');
  const livingMinion = { ...getCardOrThrow('RA012'), hasLiving: true };
  const reanimSpell = getCardOrThrow('RA020');
  const raMullState: MatchState = {
    ...raInit,
    stage: 'MULLIGAN',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    fastSim: true,
    players: {
      ...raInit.players,
      P1: {
        ...raInit.players.P1,
        hand: [livingMinion, cantPlayCard, reanimSpell],
        deck: Array.from({ length: 20 }, () => getCardOrThrow('RA012')),
      },
      P2: {
        ...raInit.players.P2,
        hand: [getCardOrThrow('KG027'), getCardOrThrow('KG027')],
        deck: Array.from({ length: 20 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  let afterMull = dispatchMatchAction(raMullState, { type: 'SUBMIT_MULLIGAN', player: 'P1', handIndices: [] }, catalog);
  afterMull = dispatchMatchAction(afterMull, { type: 'SUBMIT_MULLIGAN', player: 'P2', handIndices: [] }, catalog);
  assert.equal(afterMull.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const { actions: gsActs } = getLegalActions(afterMull, catalog);
  const gsChoice = bot.chooseAction(afterMull, gsActs, 'P1', makeTestRng(1214), catalog);
  const afterGs = dispatchMatchAction(afterMull, gsChoice, catalog);
  assert.equal(
    afterGs.players.P1.discard[0]?.id,
    'RA013',
    `Expected Reanimators L2 GS (Auto) to discard cant-play-from-hand RA013 into Turn 1 Discard while keeping Living in hand, got ${afterGs.players.P1.discard[0]?.id}`
  );

  // 3. No-HP Front card (ZL016, HP: null) does NOT count as a Front blocker against lethal ready attackers!
  const noHpFront = makeBoardInstance('zl-nohp', getCardOrThrow('ZL016'), 'P2', 'front', 0, false);
  const realBlocker = makeBoardInstance('kg-blk', getCardOrThrow('KG027'), 'P2', 'front', 0, false);
  const lethalAtk = makeBoardInstance('kg-atk', { ...getCardOrThrow('KG027'), atk: 4, hp: 4 }, 'P1', 'front', 0, false);
  const noHpState: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 5,
    fastSim: true,
    players: {
      P1: {
        ...srBase.players.P1,
        life: 10,
        frontSlots: [lethalAtk, null, null],
      },
      P2: {
        ...srBase.players.P2,
        life: 4,
        frontSlots: [noHpFront, null, null],
      },
    },
  };
  const blockedState: MatchState = {
    ...noHpState,
    players: {
      ...noHpState.players,
      P2: {
        ...noHpState.players.P2,
        frontSlots: [realBlocker, null, null],
      },
    },
  };
  const scoreVsNoHpFront = evaluateState(noHpState, 'P1', CHAMPION_GENOME);
  const scoreVsRealBlocker = evaluateState(blockedState, 'P1', CHAMPION_GENOME);
  assert.ok(
    scoreVsNoHpFront > scoreVsRealBlocker + 15,
    `Expected unblocked lethal through HP:— Front card (${scoreVsNoHpFront.toFixed(1)}) to score much higher than blocked Front (${scoreVsRealBlocker.toFixed(1)})`
  );
});

test('Phase 2 Custom 39-Deck AI Tactics: Purity preserves Keep & plays VOID tokens, Mana Destruction mills opponent, Creature Launcher flings 0/6 Rotting Refuse, and Encore queues extra Combat', () => {
  const bot = createHybridBot({ genome: CHAMPION_GENOME });
  const mp = (): CardDefinition => ({ ...getCardOrThrow('SR001'), isMpCard: true, faceState: 'MP' });

  // 1. Purity (ZL003) + Keep (KG011) + VOID card: bot plays Keep normally (asPurityToken=false), NOT as a blank 1/1,
  // and plays VOID cards as free 1/1 Purity tokens!
  const kgZalBase = createInitialMatchState(
    { Kingdom: 2, Sorcerers: 2, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const purityInst: MatchState['players']['P1']['backSlots'][number] = {
    ...makeBoardInstance('zl-purity', getCardOrThrow('ZL003'), 'P1', 'back', 0, false),
    customFlags: { grantsPurityTokenPlay: true },
  };
  const keepCard = getCardOrThrow('KG011');
  const voidCard: CardDefinition = { ...getCardOrThrow('GH020'), faceState: 'VOID' };
  const purityStateLv2: MatchState = {
    ...kgZalBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...kgZalBase.players.P1,
        resources: { ...kgZalBase.players.P1.resources, kingdomLv: 2 },
        hand: [keepCard],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
        backSlots: [purityInst, null, null],
      },
      P2: {
        ...kgZalBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  // At LV2 (before Keep's LV4 cost is unlocked), Keep must be held in hand rather than burned as a blank 1/1 Purity token!
  const { actions: purLv2Acts } = getLegalActions(purityStateLv2, catalog);
  const lv2PlayOrPass = purLv2Acts.filter((a) => a.type === 'PLAY_FROM_HAND' || a.type === 'ADVANCE_PHASE');
  const lv2Choice = bot.chooseAction(purityStateLv2, lv2PlayOrPass, 'P1', makeTestRng(2000), catalog);
  assert.equal(lv2Choice.type, 'ADVANCE_PHASE', 'Expected bot at LV2 to hold Keep in hand for LV4 rather than burn it as a 1/1 Purity token');

  // Once Keep's LV cost is unlocked, with [Keep, VOID card], Keep is played normally (asPurityToken=false) while VOID cards play as Purity tokens!
  const purityStateLv4: MatchState = {
    ...purityStateLv2,
    players: {
      ...purityStateLv2.players,
      P1: {
        ...purityStateLv2.players.P1,
        resources: { ...kgZalBase.players.P1.resources, kingdomLv: 6 },
        hand: [keepCard, voidCard],
      },
    },
  };
  const { actions: purActs } = getLegalActions(purityStateLv4, catalog);
  const keepPlays = purActs.filter((a) => a.type === 'PLAY_FROM_HAND' && a.handIndex === 0);
  const voidPlays = purActs.filter((a) => a.type === 'PLAY_FROM_HAND' && a.handIndex === 1);
  // Under Balance Patch 2 Purity ("VOID cards and cards you lack the Loyalty for"), in-Loyalty Keep (L2 in Kingdom:2)
  // is only playable as a real card, while VOID cards (and off-Loyalty cards) are playable as free Purity tokens!
  assert.ok(keepPlays.every((a) => a.type === 'PLAY_FROM_HAND' && !a.asPurityToken));
  assert.ok(keepPlays.some((a) => a.type === 'PLAY_FROM_HAND' && !a.asPurityToken));
  assert.ok(voidPlays.some((a) => a.type === 'PLAY_FROM_HAND' && Boolean(a.asPurityToken)));
  const chosenKeepPlay = bot.chooseAction(
    purityStateLv4,
    [...keepPlays, ...voidPlays, { type: 'ADVANCE_PHASE' }],
    'P1',
    makeTestRng(2001),
    catalog
  );
  assert.equal(chosenKeepPlay.type, 'PLAY_FROM_HAND');
  if (chosenKeepPlay.type === 'PLAY_FROM_HAND' && chosenKeepPlay.handIndex === 0) {
    assert.equal(Boolean(chosenKeepPlay.asPurityToken), false, 'Expected Keep (KG011) to be played as real Building, NOT wasted as a 1/1 Purity token');
  }

  // 2. SR029 Mana Destruction G/R (Exh): Drain 4 -> Mill 5 to Oblivion MUST target opponent (P2), never self (P1)!
  const srBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const mdCard = getCardOrThrow('SR029');
  const mdRow = mdCard.region === 'Front' ? 'front' : 'back';
  const manaDest: MatchState['players']['P1']['backSlots'][number] = {
    ...makeBoardInstance('sr-md', mdCard, 'P1', mdRow, 0, false),
    attachedMp: [mp(), mp(), mp(), mp()],
  };
  const millState: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 5,
    fastSim: true,
    players: {
      P1: {
        ...srBase.players.P1,
        hand: [mp(), mp(), mp()],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('SR001')),
        frontSlots: mdRow === 'front' ? [manaDest, null, null] : [null, null, null],
        backSlots: mdRow === 'back' ? [manaDest, null, null] : [null, null, null],
      },
      P2: {
        ...srBase.players.P2,
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  let mdStep = dispatchMatchAction(
    millState,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'sr-md', abilityId: 'sr029-exh-mill5' },
    catalog
  );
  assert.equal(mdStep.lastError, null, mdStep.lastError ?? '');
  for (let i = 0; i < 6 && mdStep.stage === 'ACTIVE'; i++) {
    if (mdStep.pendingPrompt) {
      const { actor: pa, actions: pActs } = getLegalActions(mdStep, catalog);
      if (!pa || pActs.length === 0) break;
      const choice = bot.chooseAction(mdStep, pActs, pa, makeTestRng(2002 + i), catalog);
      mdStep = dispatchMatchAction(mdStep, choice, catalog);
    } else if (mdStep.replyChain.active) {
      mdStep = dispatchMatchAction(mdStep, { type: 'PASS_PRIORITY', player: mdStep.priorityPlayer }, catalog);
    } else {
      break;
    }
  }
  assert.equal(mdStep.players.P2.deck.length, 7, 'Expected Mana Destruction to mill 5 cards from opponent P2 deck');
  assert.equal(mdStep.players.P1.deck.length, 12, 'Expected Mana Destruction NOT to self-mill P1 deck');

  // 3. GH005 Creature Launcher launches 0/6 Rotting Refuse (GH028) for 8 damage instead of active 3/3 fighter!
  const ghBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 4, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const launcher = makeBoardInstance('gh-launch', getCardOrThrow('GH005'), 'P1', 'back', 0, false);
  const refuse = makeBoardInstance('gh-refuse', getCardOrThrow('GH028'), 'P1', 'front', 0, false);
  const goodFighter = makeBoardInstance('gh-good', { ...getCardOrThrow('KG027'), atk: 3, hp: 3 }, 'P1', 'front', 1, false);
  const enemyBoss = makeBoardInstance('kg-boss', { ...getCardOrThrow('KG027'), atk: 5, hp: 7 }, 'P2', 'front', 0, false);
  const launchState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH028')),
        frontSlots: [refuse, goodFighter, null],
        backSlots: [launcher, null, null],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
        frontSlots: [enemyBoss, null, null],
      },
    },
  };
  let clStep = dispatchMatchAction(
    launchState,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'gh-launch', abilityId: 'gh005-gr-exh' },
    catalog
  );
  for (let i = 0; i < 6 && clStep.stage === 'ACTIVE'; i++) {
    if (clStep.pendingPrompt) {
      const { actor: pa, actions: pActs } = getLegalActions(clStep, catalog);
      if (!pa || pActs.length === 0) break;
      const choice = bot.chooseAction(clStep, pActs, pa, makeTestRng(2010 + i), catalog);
      clStep = dispatchMatchAction(clStep, choice, catalog);
    } else if (clStep.replyChain.active) {
      clStep = dispatchMatchAction(clStep, { type: 'PASS_PRIORITY', player: clStep.priorityPlayer }, catalog);
    } else {
      break;
    }
  }
  assert.equal(clStep.players.P2.frontSlots[0], null, 'Expected Creature Launcher + 0/6 Rotting Refuse (8 DMG) to kill 5/7 enemy boss');
  assert.equal(clStep.players.P1.frontSlots[1]?.instanceId, 'gh-good', 'Expected 3/3 active fighter to survive while Rotting Refuse was launched');

  // 4. GH010 Consumption Cube R (Exh) (`FACTION_CUSTOM` `GH010_R_ABSORB`) absorbs the opponent's card, NOT own board card!
  const cubeInst: MatchState['players']['P1']['backSlots'][number] = {
    ...makeBoardInstance('gh-cube', getCardOrThrow('GH010'), 'P1', 'back', 0, false),
    absorbedCards: [{ card: getCardOrThrow('GH029'), originalOwner: 'P1', faceDownHusk: true, attachedAtSeq: 1 }],
  };
  const ownAlly = makeBoardInstance('gh-ally', getCardOrThrow('GH029'), 'P1', 'front', 0, false);
  const enemyUnit = makeBoardInstance('sr-e1', getCardOrThrow('SR030'), 'P2', 'front', 0, false); // 1/1 -> X-1 = 0 consume!
  const cubeState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'R',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        frontSlots: [ownAlly, null, null],
        backSlots: [cubeInst, null, null],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
        frontSlots: [enemyUnit, null, null],
      },
    },
  };
  let cbStep = dispatchMatchAction(
    cubeState,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'gh-cube', abilityId: 'gh010-r-exh' },
    catalog
  );
  for (let i = 0; i < 6 && cbStep.stage === 'ACTIVE'; i++) {
    if (cbStep.pendingPrompt) {
      const { actor: pa, actions: pActs } = getLegalActions(cbStep, catalog);
      if (!pa || pActs.length === 0) break;
      const choice = bot.chooseAction(cbStep, pActs, pa, makeTestRng(2020 + i), catalog);
      cbStep = dispatchMatchAction(cbStep, choice, catalog);
    } else if (cbStep.replyChain.active) {
      cbStep = dispatchMatchAction(cbStep, { type: 'PASS_PRIORITY', player: cbStep.priorityPlayer }, catalog);
    } else {
      break;
    }
  }
  assert.equal(cbStep.players.P2.frontSlots[0], null, 'Expected Consumption Cube R (Exh) to absorb enemy 1/1 unit');
  assert.equal(cbStep.players.P1.frontSlots[0]?.instanceId, 'gh-ally', 'Expected Consumption Cube NOT to eat own ally');
});

test('Dec 12 Balance Coaching #1 (Gene Hunters): tucks Slimalgae under 0/6 tank (never inverted under Husk), feeds Husk buffer so D (Auto) draws without self-cannibalizing, tutors Slimalgae via Roaming Researcher, and retreats fragile Any engine via L3 Move', () => {
  const bot = createHybridBot({ genome: CHAMPION_GENOME });
  const ghBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 4, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );

  const stepPromptsAndStack = (initial: MatchState, seedBase: number): MatchState => {
    let cur = initial;
    for (let i = 0; i < 8 && cur.stage === 'ACTIVE'; i++) {
      if (cur.pendingPrompt) {
        const { actor, actions } = getLegalActions(cur, catalog);
        if (!actor || actions.length === 0) break;
        const pick = bot.chooseAction(cur, actions, actor, makeTestRng(seedBase + i), catalog);
        cur = dispatchMatchAction(cur, pick, catalog);
      } else if (cur.replyChain.active) {
        cur = dispatchMatchAction(
          cur,
          { type: 'PASS_PRIORITY', player: cur.priorityPlayer },
          catalog
        );
      } else {
        break;
      }
    }
    return cur;
  };

  // 1. Tucks untucked GH012 Slimalgae under 0/6 GH028 Rotting Refuse (NEVER under 0/1 Husk!)
  //    AND uses 2nd G/R Absorb to feed the 0/1 Husk buffer alongside Slimalgae so D (Auto) draws & keeps Slimalgae alive!
  const refuseTank = makeBoardInstance('gh-tank', getCardOrThrow('GH028'), 'P1', 'front', 0, false);
  const huskUnit = makeBoardInstance(
    'gh-husk',
    makeHuskCardDefinition(getCardOrThrow('GH029'), 'P1'),
    'P1',
    'front',
    1,
    false
  );
  const untuckedSlim = makeBoardInstance('gh-slim', getCardOrThrow('GH012'), 'P1', 'back', 0, false);

  let ghTurn: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 16 }, () => getCardOrThrow('GH029')),
        hand: [],
        frontSlots: [refuseTank, huskUnit, null],
        backSlots: [untuckedSlim, null, null],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 16 }, () => getCardOrThrow('KG030')),
      },
    },
  };

  // Run P1's Group phase actions (tuck Slimalgae + feed Husk buffer)
  for (let step = 0; step < 3 && ghTurn.phase === 'G'; step++) {
    const { actions } = getLegalActions(ghTurn, catalog);
    const act = bot.chooseAction(ghTurn, actions, 'P1', makeTestRng(3100 + step * 10), catalog);
    if (act.type === 'ADVANCE_PHASE') break;
    ghTurn = stepPromptsAndStack(dispatchMatchAction(ghTurn, act, catalog), 3150 + step * 10);
  }

  const tankAfterGroup = ghTurn.players.P1.frontSlots[0];
  assert.equal(tankAfterGroup?.instanceId, 'gh-tank', 'Expected 0/6 Rotting Refuse to remain the host (not inverted under Husk)');
  assert.ok(
    tankAfterGroup?.absorbedCards.some((e) => !e.faceDownHusk && e.card.id === 'GH012'),
    'Expected GH012 Replicating Slimalgae to be tucked face-up underneath Rotting Refuse'
  );
  assert.ok(
    tankAfterGroup?.absorbedCards.some((e) => e.faceDownHusk),
    'Expected 0/1 Husk buffer to be fed underneath Rotting Refuse alongside Slimalgae before Draw phase'
  );

  // Advance into P1's NEXT Draw phase (Remnants turn order is S -> D -> G -> C -> R -> E!)
  // and verify Slimalgae's Gene D (Auto) consumes the Husk buffer (NOT itself!) and draws +1 extra card!
  const handBeforeNextTurnDraw: MatchState = {
    ...ghTurn,
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'S',
    turnNumber: 4,
  };
  const handBeforeDraw = handBeforeNextTurnDraw.players.P1.hand.length;
  const afterDrawPhase = stepPromptsAndStack(
    dispatchMatchAction(handBeforeNextTurnDraw, { type: 'ADVANCE_PHASE' }, catalog),
    3200
  );
  assert.equal(afterDrawPhase.phase, 'D');
  const tankAfterDraw = afterDrawPhase.players.P1.frontSlots[0];
  assert.ok(
    afterDrawPhase.players.P1.hand.length >= handBeforeDraw + 2,
    `Expected normal draw + Slimalgae Gene D (Auto) extra draw (>= ${handBeforeDraw + 2} cards), got ${afterDrawPhase.players.P1.hand.length}`
  );
  assert.ok(
    tankAfterDraw?.absorbedCards.some((e) => !e.faceDownHusk && e.card.id === 'GH012'),
    'Expected Slimalgae to survive Draw phase because Husk buffer was consumed first!'
  );

  // 2. GH015 Roaming Researcher S (Auto):
  //    - With a Husk buffer pre-loaded underneath, tutors GH012 Replicating Slimalgae #1 right before D phase!
  //    - With 0 cards absorbed underneath, avoids immediately self-eating Slimalgae at D and tutors Dinomoss/Fungus #1 first!
  const researcherBuffered: MatchState['players']['P1']['backSlots'][number] = {
    ...makeBoardInstance('gh-res', getCardOrThrow('GH015'), 'P1', 'back', 0, false),
    absorbedCards: [
      { card: getCardOrThrow('GH029'), originalOwner: 'P1', faceDownHusk: true, attachedAtSeq: 1 },
    ],
  };
  const preStartState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    phase: 'E',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: [
          getCardOrThrow('GH029'),
          getCardOrThrow('GH028'),
          getCardOrThrow('GH014'),
          getCardOrThrow('GH012'),
        ],
        backSlots: [researcherBuffered, null, null],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const afterStart = stepPromptsAndStack(
    dispatchMatchAction(preStartState, { type: 'ADVANCE_PHASE' }, catalog),
    3300
  );
  const resAfterTutor = afterStart.players.P1.backSlots[0];
  assert.ok(
    resAfterTutor?.absorbedCards.some((e) => !e.faceDownHusk && e.card.id === 'GH012'),
    `Expected buffered Roaming Researcher S (Auto) to tutor GH012 Slimalgae first, got ${resAfterTutor?.absorbedCards.map((e) => e.card.id).join(',')}`
  );

  // 3. GENE_L3_MOVE_ANY retreats an exposed Front fragile Any engine (GH013 Gene Converter) into Back behind a tank
  const exposedConv = makeBoardInstance('gh-conv', getCardOrThrow('GH013'), 'P1', 'front', 0, false);
  const frontTank2 = makeBoardInstance('gh-tank2', getCardOrThrow('GH028'), 'P1', 'front', 1, false);
  const moveState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        frontSlots: [exposedConv, frontTank2, null],
        backSlots: [null, null, null],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const { actions: moveActs } = getLegalActions(moveState, catalog);
  const movePick = bot.chooseAction(moveState, moveActs, 'P1', makeTestRng(3400), catalog);
  assert.equal(
    movePick.type === 'ACTIVATE_FACTION_RULE' ? movePick.ruleId : movePick.type,
    'GENE_L3_MOVE_ANY',
    'Expected bot to activate GENE_L3_MOVE_ANY to retreat exposed Front Gene Converter'
  );
  const afterMove = stepPromptsAndStack(dispatchMatchAction(moveState, movePick, catalog), 3410);
  assert.ok(
    afterMove.players.P1.backSlots.some((s) => s?.instanceId === 'gh-conv'),
    'Expected Gene Converter to move into Back row behind Front tank'
  );
});

test('Dec 12 Balance Coaching #2-#4 (Arena Float, Kingdom LV7-9 & Firestorm, Anti-Meta Tech): floats Crowds for 12B Dino, pushes Kingdom past LV6 for Firestorm, copies enemy Front with Mimic, and snipes Buildings with Sapper & Deconstructor', () => {
  const bot = createHybridBot({ genome: CHAMPION_GENOME });

  // 1. Arena: holds 4 unexhausted Crowd Members on own turn when holding 12B Desperation Dinosaur (0B pool),
  //    then taps Crowd Members for Boos during opponent's Reply Window!
  let arState = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 4, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const makeReadyCrowd = (idx: number) => ({
    ...makeBoardInstance(
      `ar-cm-${idx}`,
      { ...getCardOrThrow('AR030'), faceState: 'CROWD_MEMBER', originalOwner: 'P1' },
      'P1',
      'back',
      idx,
      false
    ),
    currentAtk: null,
    currentHp: null,
    maxHp: null,
    currentDur: null,
  });
  arState = {
    ...arState,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'R',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...arState.players.P1,
        deck: Array.from({ length: 16 }, () => getCardOrThrow('AR030')),
        hand: [getCardOrThrow('AR019')], // 12B Desperation Dinosaur
        backSlots: [makeReadyCrowd(0), makeReadyCrowd(1), makeReadyCrowd(2), makeReadyCrowd(3)],
      },
      P2: {
        ...arState.players.P2,
        deck: Array.from({ length: 16 }, () => getCardOrThrow('KG030')),
        hand: [getCardOrThrow('KG030')],
      },
    },
  };

  const { actions: arOwnActs } = getLegalActions(arState, catalog);
  assert.ok(
    arOwnActs.some((a) => a.type === 'EXHAUST_CROWD_MEMBER'),
    'Expected EXHAUST_CROWD_MEMBER to be legal in P1 Regroup phase'
  );
  const arOwnPick = bot.chooseAction(arState, arOwnActs, 'P1', makeTestRng(4100), catalog);
  assert.equal(
    arOwnPick.type,
    'ADVANCE_PHASE',
    `Expected Arena bot to float 4 Crowd Members unexhausted into opponent's turn instead of wasting 4B into own End wipe, got ${arOwnPick.type}`
  );

  // Now simulate opponent (P2) playing a card on P2's Group phase, opening a Reply Window for P1!
  const p2GroupState: MatchState = {
    ...arState,
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    phase: 'G',
  };
  const afterP2Play = dispatchMatchAction(
    p2GroupState,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  const p1ReplyWindow =
    afterP2Play.priorityPlayer === 'P2'
      ? dispatchMatchAction(afterP2Play, { type: 'PASS_PRIORITY', player: 'P2' }, catalog)
      : afterP2Play;
  assert.equal(p1ReplyWindow.replyChain.active, true);
  assert.equal(p1ReplyWindow.priorityPlayer, 'P1');
  const { actions: p1ReplyActs } = getLegalActions(p1ReplyWindow, catalog);
  const p1ReplyPick = bot.chooseAction(p1ReplyWindow, p1ReplyActs, 'P1', makeTestRng(4150), catalog);
  assert.equal(
    p1ReplyPick.type,
    'EXHAUST_CROWD_MEMBER',
    `Expected Arena bot to tap Crowd Members during opponent's Reply Window to bank toward 12B Dino, got ${p1ReplyPick.type}`
  );
  if (p1ReplyPick.type === 'EXHAUST_CROWD_MEMBER') {
    assert.equal(p1ReplyPick.resource, 'BOO', 'Expected Crowd tap to bank BOO toward 12B Dinosaur');
  }

  // 2. Even Kingdom: pushes S (Use) past LV6 when holding KG001 Firestorm at safe HP,
  //    and plays Firestorm normally (Mode B) rather than (Hand): Pay 2 self-burn once at LV9!
  const kgBase = createInitialMatchState(
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const kgLv6Start: MatchState = {
    ...kgBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'S',
    turnNumber: 5,
    fastSim: true,
    players: {
      P1: {
        ...kgBase.players.P1,
        life: 10,
        resources: { ...kgBase.players.P1.resources, kingdomLv: 6 },
        deck: Array.from({ length: 16 }, () => getCardOrThrow('KG030')),
        hand: [
          getCardOrThrow('KG001'), // LV9 Firestorm
          getCardOrThrow('KG004'), // LV8 Castle
          getCardOrThrow('KG030'),
          getCardOrThrow('KG030'),
        ],
      },
      P2: {
        ...kgBase.players.P2,
        deck: Array.from({ length: 16 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const { actions: kgSActs } = getLegalActions(kgLv6Start, catalog);
  const kgSPick = bot.chooseAction(kgLv6Start, kgSActs, 'P1', makeTestRng(4200), catalog);
  assert.equal(
    kgSPick.type === 'ACTIVATE_FACTION_RULE' ? kgSPick.ruleId : kgSPick.type,
    'KINGDOM_S_LEVEL_UP',
    'Expected Even Kingdom at LV6 holding Castle + Firestorm to double-level push via KINGDOM_S_LEVEL_UP'
  );

  const kgLv9Group: MatchState = {
    ...kgLv6Start,
    phase: 'G',
    players: {
      ...kgLv6Start.players,
      P1: {
        ...kgLv6Start.players.P1,
        resources: { ...kgLv6Start.players.P1.resources, kingdomLv: 9 },
        hand: [getCardOrThrow('KG001')],
      },
      P2: {
        ...kgLv6Start.players.P2,
        frontSlots: [
          makeBoardInstance('e-f1', getCardOrThrow('KG027'), 'P2', 'front', 0, false),
          makeBoardInstance('e-f2', getCardOrThrow('KG030'), 'P2', 'front', 1, false),
          null,
        ],
      },
    },
  };
  const { actions: kg9Acts } = getLegalActions(kgLv9Group, catalog);
  const kg9Pick = bot.chooseAction(kgLv9Group, kg9Acts, 'P1', makeTestRng(4250), catalog);
  assert.equal(
    kg9Pick.type,
    'PLAY_FROM_HAND',
    `Expected LV9 Kingdom to play Firestorm normally (Mode B opponent burn) instead of (Hand): Pay 2 self-recoil, got ${kg9Pick.type}`
  );

  // 3. Anti-Meta Tech: KG019 Sapper snipes enemy Back Building for 1+4=5 DMG, SR018 Deconstructor Drains 1 MP for 4 DMG Building kill, and SR010 Mimic copies enemy Front boss!
  const sapperInst = makeBoardInstance('kg-sap', getCardOrThrow('KG019'), 'P1', 'front', 0, false);
  const enemyFrontWall = makeBoardInstance('mc-wall', getCardOrThrow('KG017'), 'P2', 'front', 0, false);
  const enemyCollector = makeBoardInstance('mc-col', getCardOrThrow('MC001'), 'P2', 'back', 0, false);
  const sapperCombat: MatchState = {
    ...kgBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...kgBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
        frontSlots: [sapperInst, null, null],
      },
      P2: {
        ...kgBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
        frontSlots: [enemyFrontWall, null, null],
        backSlots: [enemyCollector, null, null],
      },
    },
  };
  const { actions: sapActs } = getLegalActions(sapperCombat, catalog);
  const sapPick = bot.chooseAction(sapperCombat, sapActs, 'P1', makeTestRng(4300), catalog);
  assert.equal(sapPick.type, 'DECLARE_ATTACK');
  if (sapPick.type === 'DECLARE_ATTACK') {
    assert.equal(
      sapPick.targetInstanceId,
      'mc-col',
      'Expected Sapper to bypass Front wall and assassinate enemy Back Collector for 1+4=5 DMG'
    );
  }

  const srBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 4, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const mpCard = { ...getCardOrThrow('SR030'), isMpCard: true };
  const deconInst: MatchState['players']['P1']['frontSlots'][number] = {
    ...makeBoardInstance('sr-dec', getCardOrThrow('SR018'), 'P1', 'front', 0, false),
    attachedMp: [mpCard, { ...mpCard }],
  };
  const fourHpBuilding =
    dataset.playableCards.find((c) => c.type.includes('Building') && c.hp === 4) ??
    getCardOrThrow('MC001');
  const enemyMauso = makeBoardInstance('enemy-bldg', fourHpBuilding, 'P2', 'back', 0, false);
  let deconState: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...srBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR030')),
        frontSlots: [deconInst, null, null],
      },
      P2: {
        ...srBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('RA030')),
        backSlots: [enemyMauso, null, null],
      },
    },
  };
  const { actions: decActs } = getLegalActions(deconState, catalog);
  const decPick = bot.chooseAction(deconState, decActs, 'P1', makeTestRng(4400), catalog);
  assert.equal(decPick.type, 'ACTIVATE_BOARD_ABILITY');
  deconState = dispatchMatchAction(deconState, decPick, catalog);
  for (let i = 0; i < 6 && deconState.stage === 'ACTIVE'; i++) {
    if (deconState.pendingPrompt) {
      const { actor: pa, actions: pActs } = getLegalActions(deconState, catalog);
      if (!pa || pActs.length === 0) break;
      deconState = dispatchMatchAction(
        deconState,
        bot.chooseAction(deconState, pActs, pa, makeTestRng(4410 + i), catalog),
        catalog
      );
    } else if (deconState.replyChain.active) {
      deconState = dispatchMatchAction(
        deconState,
        { type: 'PASS_PRIORITY', player: deconState.priorityPlayer },
        catalog
      );
    } else {
      break;
    }
  }
  assert.equal(
    deconState.players.P2.backSlots[0],
    null,
    'Expected Deconstructor G/R (Use) + Drain 1 MP (+3 DMG) to destroy 4-HP Immortal Mausoleum in one shot'
  );

  // SR010 Mimic in Back activates G/R (Use) and chooses opponent's 6/6 RA019 Front boss OVER own 1/2 Front fodder!
  const enemyFrontBoss = makeBoardInstance('ra-boss', getCardOrThrow('RA019'), 'P2', 'front', 0, false);
  const ownWeakFront = makeBoardInstance('sr-weak', getCardOrThrow('SR030'), 'P1', 'front', 0, false);
  const mimicBackInst: MatchState['players']['P1']['backSlots'][number] = {
    ...makeBoardInstance('sr-mimic', getCardOrThrow('SR010'), 'P1', 'back', 0, false),
    attachedMp: [mpCard],
  };
  const reqMimicMp = Math.max(0, (enemyFrontBoss.currentHp ?? 6) - 1);
  let mimicState: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...srBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR030')),
        discard: [{ ...mpCard }, { ...mpCard }, { ...mpCard }],
        hand: Array.from({ length: reqMimicMp + 1 }, () => ({ ...mpCard })),
        frontSlots: [ownWeakFront, null, null],
        backSlots: [mimicBackInst, null, null],
      },
      P2: {
        ...srBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('RA030')),
        frontSlots: [enemyFrontBoss, null, null],
      },
    },
  };
  const { actions: mimicActs } = getLegalActions(mimicState, catalog);
  const mimicUse = bot.chooseAction(mimicState, mimicActs, 'P1', makeTestRng(4490), catalog);
  assert.equal(
    mimicUse.type === 'ACTIVATE_BOARD_ABILITY' ? mimicUse.abilityId : mimicUse.type,
    'sr010-use-mimic',
    `Expected bot to activate sr010-use-mimic when opponent controls a 6/6 Front boss, got ${mimicUse.type}`
  );
  mimicState = dispatchMatchAction(mimicState, mimicUse, catalog);
  for (let i = 0; i < 8 && mimicState.stage === 'ACTIVE'; i++) {
    if (mimicState.pendingPrompt) {
      const { actor: pa, actions: pActs } = getLegalActions(mimicState, catalog);
      if (!pa || pActs.length === 0) break;
      mimicState = dispatchMatchAction(
        mimicState,
        bot.chooseAction(mimicState, pActs, pa, makeTestRng(4500 + i), catalog),
        catalog
      );
    } else if (mimicState.replyChain.active) {
      mimicState = dispatchMatchAction(
        mimicState,
        { type: 'PASS_PRIORITY', player: mimicState.priorityPlayer },
        catalog
      );
    } else {
      break;
    }
  }
  assert.ok(
    mimicState.players.P1.frontSlots.some((s) => s?.card.id === 'RA019'),
    `Expected SR010 Mimic to copy enemy 6/6 RA019 Front boss over own weak Front unit, got ${mimicState.players.P1.frontSlots.map((s) => s?.card.id).join(',')}`
  );
});

test('Cycle 1 GH/SR Replay Autopsy Fixes: Anti-Drone-Spam targeting, Overload S (Exh) activation, SRR01 sub-threshold anti-brick & 0-MP non-Drain discipline, Turn-1 spell preservation & Mimic clock, Gene Converter self-absorb guard, and 1-card Husk spiral stop', () => {
  const mp = (): CardDefinition => ({ ...getCardOrThrow('SR001'), isMpCard: true, faceState: 'MP' });

  // 1. Anti-Drone-Spam Combat & Damage Targeting:
  //    - 2/2 attacker facing [1/1 Drone, 1/1 Drone] in Front + [0/4 Drone Cannon] kills 1/1 Drones instead of chipping 0/4 Drone Cannon!
  //    - Deconstructor snipes 0/2 Collector over passive 0/4 Zal Home!
  const srVsMcBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 0, Machines: 4, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const scholar1 = makeBoardInstance('sr-s1', getCardOrThrow('SR016'), 'P1', 'front', 0, false);
  const scholar2 = makeBoardInstance('sr-s2', getCardOrThrow('SR016'), 'P1', 'front', 1, false);
  const droneCannonCard =
    dataset.playableCards.find(
      (c) => c.faction === 'Machines' && /destroy\s+1\s+drone/i.test(c.effects)
    ) ?? getCardOrThrow('MC004');
  const enemyCannon = makeBoardInstance('mc-can', droneCannonCard, 'P2', 'front', 0, false);
  const enemyDrone1 = makeBoardInstance(
    'mc-d1',
    makeDroneCardDefinition(getCardOrThrow('MC030'), 'P2'),
    'P2',
    'front',
    1,
    false
  );
  const enemyDrone2 = makeBoardInstance(
    'mc-d2',
    makeDroneCardDefinition(getCardOrThrow('MC030'), 'P2'),
    'P2',
    'front',
    2,
    false
  );
  const antiSwarmCombat: MatchState = {
    ...srVsMcBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...srVsMcBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR030')),
        frontSlots: [scholar1, scholar2, null],
      },
      P2: {
        ...srVsMcBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('MC030')),
        frontSlots: [enemyCannon, enemyDrone1, enemyDrone2],
      },
    },
  };
  const bot1 = createHybridBot({ genome: CHAMPION_GENOME });
  const { actions: cActs } = getLegalActions(antiSwarmCombat, catalog);
  const cPick = bot1.chooseAction(antiSwarmCombat, cActs, 'P1', makeTestRng(5100), catalog);
  assert.equal(cPick.type, 'DECLARE_ATTACK');
  if (cPick.type === 'DECLARE_ATTACK') {
    assert.notEqual(
      cPick.targetInstanceId,
      'mc-can',
      'Expected 2/2 attacker to clear 1/1 Drones first rather than attacking 0/4 Drone Cannon'
    );
  }

  // Deconstructor prioritizes 0/2 Collector over 0/4 Zal Home
  const decon: MatchState['players']['P1']['frontSlots'][number] = {
    ...makeBoardInstance('sr-dec2', getCardOrThrow('SR018'), 'P1', 'front', 0, false),
    attachedMp: [mp()],
  };
  const zalHome = makeBoardInstance('zl-home', getCardOrThrow('ZL008'), 'P2', 'back', 0, false);
  const collector = makeBoardInstance('mc-col2', getCardOrThrow('MC001'), 'P2', 'back', 1, false);
  let deconVsCol: MatchState = {
    ...srVsMcBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...srVsMcBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR030')),
        discard: [mp(), mp(), mp()],
        frontSlots: [decon, null, null],
      },
      P2: {
        ...srVsMcBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('MC030')),
        backSlots: [zalHome, collector, null],
      },
    },
  };
  const botDec = createHybridBot({ genome: CHAMPION_GENOME });
  const decAct = botDec.chooseAction(
    deconVsCol,
    getLegalActions(deconVsCol, catalog).actions,
    'P1',
    makeTestRng(5120),
    catalog
  );
  deconVsCol = dispatchMatchAction(deconVsCol, decAct, catalog);
  for (let i = 0; i < 6 && deconVsCol.stage === 'ACTIVE'; i++) {
    if (deconVsCol.pendingPrompt) {
      const { actor: pa, actions: pActs } = getLegalActions(deconVsCol, catalog);
      if (!pa || pActs.length === 0) break;
      deconVsCol = dispatchMatchAction(
        deconVsCol,
        botDec.chooseAction(deconVsCol, pActs, pa, makeTestRng(5130 + i), catalog),
        catalog
      );
    } else if (deconVsCol.replyChain.active) {
      deconVsCol = dispatchMatchAction(
        deconVsCol,
        { type: 'PASS_PRIORITY', player: deconVsCol.priorityPlayer },
        catalog
      );
    } else {
      break;
    }
  }
  assert.equal(
    deconVsCol.players.P2.backSlots[1],
    null,
    'Expected Deconstructor to assassinate 0/2 Collector over 0/4 Zal Home'
  );

  // 2. Sorcerers Bug A: SR025 Overload activates `S (Exh): Obliterate self -> Draw 2` in Start phase!
  const overloadInst = makeBoardInstance('sr-ov', getCardOrThrow('SR025'), 'P1', 'back', 0, false);
  const overloadStartState: MatchState = {
    ...srVsMcBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'S',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...srVsMcBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR016')),
        hand: [mp(), mp(), mp()],
        backSlots: [overloadInst, null, null],
      },
      P2: {
        ...srVsMcBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('MC030')),
      },
    },
  };
  const ovPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    overloadStartState,
    getLegalActions(overloadStartState, catalog).actions,
    'P1',
    makeTestRng(5200),
    catalog
  );
  assert.equal(
    ovPick.type,
    'ACTIVATE_BOARD_ABILITY',
    `Expected Overload to activate S (Exh): Obliterate self -> Draw 2 in Start phase instead of sitting unactivated, got ${ovPick.type}`
  );

  // 3. Sorcerers Bug B:
  //    - Non-Drain SR016 Efficient Scholar & untransformed SR010 Mimic attach 0 MP on play!
  //    - Fixed `Drain 3` SR006 Conjure played when only 1 spare MP remains attaches 0 MP (NOT 1 bricked MP)!
  const scholarHandState: MatchState = {
    ...srVsMcBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...srVsMcBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR016')),
        hand: [getCardOrThrow('SR016'), mp(), mp(), mp(), mp()],
      },
      P2: {
        ...srVsMcBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('MC030')),
      },
    },
  };
  const schPlays = getLegalActions(scholarHandState, catalog).actions.filter(
    (a) => a.type === 'PLAY_FROM_HAND' || a.type === 'ADVANCE_PHASE'
  );
  const schPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    scholarHandState,
    schPlays,
    'P1',
    makeTestRng(5300),
    catalog
  );
  assert.equal(schPick.type, 'PLAY_FROM_HAND');
  if (schPick.type === 'PLAY_FROM_HAND') {
    assert.equal(
      schPick.attachMpHandIndices?.length ?? 0,
      0,
      'Expected non-Drain Efficient Scholar to attach 0 MP on play'
    );
  }

  const conjureSubThresholdState: MatchState = {
    ...scholarHandState,
    players: {
      ...scholarHandState.players,
      P1: {
        ...scholarHandState.players.P1,
        discard: [mp(), mp()],
        // SR006 Conjure costs 1 MP and requires Drain 3; with only 2 Hand MP, only 1 spare MP remains (< 3)!
        hand: [getCardOrThrow('SR006'), getCardOrThrow('SR014'), mp(), mp()],
      },
    },
  };
  const conjPlays = getLegalActions(conjureSubThresholdState, catalog).actions.filter(
    (a) => (a.type === 'PLAY_FROM_HAND' && a.handIndex === 0) || a.type === 'ADVANCE_PHASE'
  );
  const conjPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    conjureSubThresholdState,
    conjPlays,
    'P1',
    makeTestRng(5350),
    catalog
  );
  if (conjPick.type === 'PLAY_FROM_HAND') {
    assert.equal(
      conjPick.attachMpHandIndices?.length ?? 0,
      0,
      'Expected Conjure (Drain 3) with < 3 spare MP to attach 0 MP instead of permanently bricking at 1 MP under SRR01'
    );
  }

  // 4. Sorcerers Bug C:
  //    - Does NOT convert last non-MP spell (SR014 Implode) into MP when already holding >= 3 MP!
  //    - Copies a 1/2 Front minion with SR010 Mimic when controlling 0 Front ATK to establish a win clock!
  const lastSpellState: MatchState = {
    ...scholarHandState,
    players: {
      ...scholarHandState.players,
      P1: {
        ...scholarHandState.players.P1,
        hand: [getCardOrThrow('SR014'), mp(), mp(), mp()],
      },
    },
  };
  const convOrPass = getLegalActions(lastSpellState, catalog).actions.filter(
    (a) => a.type === 'CONVERT_HAND_CARD_TO_MP' || a.type === 'ADVANCE_PHASE'
  );
  const lastSpellPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    lastSpellState,
    convOrPass,
    'P1',
    makeTestRng(5400),
    catalog
  );
  assert.equal(
    lastSpellPick.type,
    'ADVANCE_PHASE',
    'Expected Sorcerers at 3 MP not to pitch its last spell (Implode) into excess MP'
  );

  const mimicClockState: MatchState = {
    ...scholarHandState,
    players: {
      P1: {
        ...scholarHandState.players.P1,
        discard: [mp(), mp(), mp()],
        hand: [getCardOrThrow('SR014'), mp(), mp()],
        frontSlots: [null, null, null],
        backSlots: [makeBoardInstance('sr-mim2', getCardOrThrow('SR010'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...scholarHandState.players.P2,
        frontSlots: [makeBoardInstance('gh-fod', getCardOrThrow('GH029'), 'P2', 'front', 0, false), null, null], // 1/2 Front minion
      },
    },
  };
  const mimClockPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    mimicClockState,
    getLegalActions(mimicClockState, catalog).actions.filter(
      (a) => a.type === 'ACTIVATE_BOARD_ABILITY' || a.type === 'ADVANCE_PHASE'
    ),
    'P1',
    makeTestRng(5450),
    catalog
  );
  assert.equal(
    mimClockPick.type === 'ACTIVATE_BOARD_ABILITY' ? mimClockPick.abilityId : mimClockPick.type,
    'sr010-use-mimic',
    'Expected Mimic with 0 friendly Front ATK to copy a 1/2 Front minion to establish a win clock'
  );

  // 5 & 6. Gene Hunters Bug A & Bug B:
  //    - Never absorbs lone live GH013 Gene Converter on board just to pay A1/A2 for an off-faction minion!
  //    - Never turns last hand card (GH014 Carnivorous Fungus) into a 0/1 Husk on an empty board via GENE_GR_HAND_TO_HUSK!
  const ghBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 4, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const loneConverterState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        hand: [getCardOrThrow('SR001')], // Assistant converted to A1/A2 by Gene Converter
        backSlots: [makeBoardInstance('gh- lone-conv', getCardOrThrow('GH013'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const convSelfEatPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    loneConverterState,
    getLegalActions(loneConverterState, catalog).actions,
    'P1',
    makeTestRng(5500),
    catalog
  );
  assert.notEqual(
    convSelfEatPick.type,
    'PLAY_FROM_HAND',
    'Expected bot NOT to sacrifice its lone live Gene Converter to pay Assistant Absorb cost'
  );

  const oneCardTopdeckState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 5,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        life: 10,
        deck: Array.from({ length: 12 }, () => getCardOrThrow('GH029')),
        hand: [getCardOrThrow('GH014')], // 1-card topdeck Carnivorous Fungus (A1)
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const topdeckActs = getLegalActions(oneCardTopdeckState, catalog).actions.filter(
    (a) =>
      a.type === 'ADVANCE_PHASE' ||
      (a.type === 'ACTIVATE_FACTION_RULE' && a.ruleId === 'GENE_GR_HAND_TO_HUSK')
  );
  const topdeckPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    oneCardTopdeckState,
    topdeckActs,
    'P1',
    makeTestRng(5550),
    catalog
  );
  assert.equal(
    topdeckPick.type,
    'ADVANCE_PHASE',
    'Expected 1-card topdeck on empty board NOT to spiral into GENE_GR_HAND_TO_HUSK'
  );
});

test('Cycle 2 Wave 2 Replay Autopsy Fixes: LR0 cross-faction guards, empty Bio Gel & heavy-A1/A2 unlock, Gene Converter sequencing & Front cover, and Sorcerers Conjure + Mana Battery anti-brick + T1 Front keep', () => {
  const mp = (): CardDefinition => ({ ...getCardOrThrow('SR001'), isMpCard: true, faceState: 'MP' });
  const huskDef = (): CardDefinition => makeHuskCardDefinition(getCardOrThrow('GH029'), 'P1');

  // 1a. Incidental Arena LR0 guard: GH4 deck with AR025 Opening Combatant on board in D phase
  // MUST NOT sideline Gene Converter / Roaming Researcher into a useless Crowd Member!
  const ghBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 4, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const arenaSplashState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'D',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        hand: [getCardOrThrow('GH013'), getCardOrThrow('GH015'), getCardOrThrow('GH029')],
        frontSlots: [makeBoardInstance('ar-oc', getCardOrThrow('AR025'), 'P1', 'front', 0, false), null, null],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const arSplashPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    arenaSplashState,
    getLegalActions(arenaSplashState, catalog).actions,
    'P1',
    makeTestRng(6001),
    catalog
  );
  assert.notEqual(
    arSplashPick.type === 'ACTIVATE_FACTION_RULE' ? arSplashPick.ruleId : arSplashPick.type,
    'ARENA_D_SIDELINE',
    'Expected GH4 deck splashing Opening Combatant NOT to sideline cards into useless Arena Crowds'
  );

  // 1b. Incidental Sorcerers LR0 guard: GH4 deck with SR030 Inept Follower on board
  // MUST NOT convert Anomaly α or Gene Converter into dead facedown MP!
  const sorcSplashState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        hand: [getCardOrThrow('CN039'), getCardOrThrow('GH013')],
        frontSlots: [makeBoardInstance('sr-if', getCardOrThrow('SR030'), 'P1', 'front', 0, false), null, null],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const srSplashActs = getLegalActions(sorcSplashState, catalog).actions.filter(
    (a) =>
      a.type === 'ADVANCE_PHASE' ||
      a.type === 'CONVERT_HAND_CARD_TO_MP' ||
      a.type === 'CONVERT_BOARD_CARD_TO_MP'
  );
  const srSplashPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    sorcSplashState,
    srSplashActs,
    'P1',
    makeTestRng(6002),
    catalog
  );
  assert.equal(
    srSplashPick.type,
    'ADVANCE_PHASE',
    'Expected GH4 deck splashing Inept Follower NOT to convert hand/board cards into dead MP'
  );

  // 1c. Incidental Gene Hunters LR0 guard: Arena 4 deck with GH029 Fodder on board
  // MUST NOT flip Event Organizer / Noxious Grappler into 0/1 Husks!
  const arBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 4, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const ghSplashState: MatchState = {
    ...arBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...arBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('AR025')),
        hand: [getCardOrThrow('AR021'), getCardOrThrow('AR014')],
        frontSlots: [makeBoardInstance('gh-fod-sp', getCardOrThrow('GH029'), 'P1', 'front', 0, false), null, null],
      },
      P2: {
        ...arBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const ghSplashActs = getLegalActions(ghSplashState, catalog).actions.filter(
    (a) =>
      a.type === 'ADVANCE_PHASE' ||
      (a.type === 'ACTIVATE_FACTION_RULE' && a.ruleId === 'GENE_GR_HAND_TO_HUSK')
  );
  const ghSplashPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    ghSplashState,
    ghSplashActs,
    'P1',
    makeTestRng(6003),
    catalog
  );
  assert.equal(
    ghSplashPick.type,
    'ADVANCE_PHASE',
    'Expected Arena 4 deck splashing Fodder NOT to turn Arena cards into Husks'
  );

  // 2a. Pure GH empty-Bio-Gel unlock: absorbs empty GH030 Bio Gel to deploy Front A1 body instead of bricking!
  const bioGelUnlockState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 1,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        hand: [getCardOrThrow('GH028'), getCardOrThrow('GH014')], // Rotting Refuse (A1), Carnivorous Fungus (A1)
        backSlots: [makeBoardInstance('gh-biogel', getCardOrThrow('GH030'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const bioGelPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    bioGelUnlockState,
    getLegalActions(bioGelUnlockState, catalog).actions,
    'P1',
    makeTestRng(6010),
    catalog
  );
  assert.equal(
    bioGelPick.type,
    'PLAY_FROM_HAND',
    `Expected GH4 with empty Bio Gel & 0 Husks to absorb empty Bio Gel into a Front A1 play, got ${bioGelPick.type}`
  );

  // 2b. Pure GH heavy-A1/A2 Turn-1 unlock: empty board with 5 A1/A2 cards fires GENE_GR_HAND_TO_HUSK!
  const heavyAbsorbT1State: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 1,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        hand: [
          getCardOrThrow('GH028'),
          getCardOrThrow('GH014'),
          getCardOrThrow('GH014'),
          getCardOrThrow('GH018'),
          getCardOrThrow('GH015'),
        ],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const heavyT1Pick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    heavyAbsorbT1State,
    getLegalActions(heavyAbsorbT1State, catalog).actions,
    'P1',
    makeTestRng(6011),
    catalog
  );
  assert.equal(
    heavyT1Pick.type === 'ACTIVATE_FACTION_RULE' ? heavyT1Pick.ruleId : heavyT1Pick.type,
    'GENE_GR_HAND_TO_HUSK',
    'Expected GH4 with 5 A1/A2 hand cards on empty board to fire GENE_GR_HAND_TO_HUSK on Turn 1'
  );

  // 3a. Gene Converter first-play sequencing: plays Gene Converter to Back BEFORE Rotting Refuse / Inept Follower!
  const converterFirstState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        hand: [getCardOrThrow('GH013'), getCardOrThrow('GH028'), getCardOrThrow('SR030')],
        frontSlots: [
          makeBoardInstance('husk-1', huskDef(), 'P1', 'front', 0, false),
          makeBoardInstance('husk-2', huskDef(), 'P1', 'front', 1, false),
          null,
        ],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const convFirstPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    converterFirstState,
    getLegalActions(converterFirstState, catalog).actions,
    'P1',
    makeTestRng(6020),
    catalog
  );
  assert.ok(
    convFirstPick.type === 'PLAY_FROM_HAND' &&
      convFirstPick.handIndex === 0 &&
      convFirstPick.row === 'back',
    `Expected GH4 to deploy Gene Converter (handIndex=0) to Back first before non-GH triggers, got ${JSON.stringify(convFirstPick)}`
  );

  // 3b. Front-cover discipline: facing 4 ready enemy Front ATK with only 1 Front blocker + 1 Back Husk and 0 refills,
  // do NOT sacrifice sole Front blocker to leave Gene Converter naked in Back!
  const bigEnemy = makeBoardInstance('p2-big', getCardOrThrow('KG030'), 'P2', 'front', 0, false);
  bigEnemy.currentAtk = 4;
  bigEnemy.currentHp = 4;
  const exposedConverterState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        life: 8,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        hand: [getCardOrThrow('GH013')],
        frontSlots: [makeBoardInstance('sole-blk', getCardOrThrow('GH029'), 'P1', 'front', 0, false), null, null],
        backSlots: [makeBoardInstance('back-husk', huskDef(), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
        frontSlots: [bigEnemy, null, null],
      },
    },
  };
  const exposedConvPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    exposedConverterState,
    getLegalActions(exposedConverterState, catalog).actions.filter(
      (a) => a.type === 'PLAY_FROM_HAND' || a.type === 'ADVANCE_PHASE'
    ),
    'P1',
    makeTestRng(6021),
    catalog
  );
  assert.notEqual(
    exposedConvPick.type === 'PLAY_FROM_HAND' ? exposedConvPick.row : 'PASS',
    'back',
    'Expected bot NOT to sacrifice its last Front blocker vs 4 enemy Front ATK to leave Gene Converter naked in Back'
  );

  // 4a. Sorcerers Conjure (SR006): 0-MP unexhausted Conjure on Back + 5 Hand MP loads exact 3 MP onto Conjure
  // (beating 3 MP -> Draw 1 AND rejecting 1/2 sub-threshold & 4/5 over-attach) AND then fires sr006-exh-conjure (Drain 3 -> Draw 2)!
  const srBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const conjureBoardState: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...srBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR001')),
        hand: [mp(), mp(), mp(), mp(), mp()],
        backSlots: [makeBoardInstance('sr-conj', getCardOrThrow('SR006'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...srBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const conjureStep1 = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    conjureBoardState,
    getLegalActions(conjureBoardState, catalog).actions,
    'P1',
    makeTestRng(6030),
    catalog
  );
  assert.ok(
    conjureStep1.type === 'ATTACH_MP_BATCH' && conjureStep1.handIndices.length === 3,
    `Expected Sorcerers to batch-attach 3 MP onto 0-MP Conjure ahead of 3MP->Draw 1, got ${JSON.stringify(conjureStep1)}`
  );
  const afterAttachConjure = dispatchMatchAction(conjureBoardState, conjureStep1, catalog);
  const conjureStep2 = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    afterAttachConjure,
    getLegalActions(afterAttachConjure, catalog).actions,
    'P1',
    makeTestRng(6031),
    catalog
  );
  assert.equal(
    conjureStep2.type === 'ACTIVATE_BOARD_ABILITY' ? conjureStep2.abilityId : conjureStep2.type,
    'sr006-exh-conjure',
    `Expected loaded Conjure[mp=3] to immediately fire sr006-exh-conjure (Drain 3 -> Draw 2), got ${JSON.stringify(conjureStep2)}`
  );

  // 4b. Strict sub-threshold ban EVEN WITH Mana Battery (SR003 0/4) on board:
  // Playing Inhibitor (SR020, 1 MP cost, Drain 3) with only 2 Hand MP (1 left after cost) MUST attach 0 MP, NOT 1!
  const batteryInhibState: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...srBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR001')),
        hand: [getCardOrThrow('SR020'), mp(), mp()],
        frontSlots: [makeBoardInstance('sr-bat', getCardOrThrow('SR003'), 'P1', 'front', 0, false), null, null],
      },
      P2: {
        ...srBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const batteryInhibPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    batteryInhibState,
    getLegalActions(batteryInhibState, catalog).actions.filter(
      (a) => a.type === 'PLAY_FROM_HAND' || a.type === 'ADVANCE_PHASE'
    ),
    'P1',
    makeTestRng(6032),
    catalog
  );
  assert.equal(batteryInhibPick.type, 'PLAY_FROM_HAND');
  if (batteryInhibPick.type === 'PLAY_FROM_HAND') {
    assert.equal(
      batteryInhibPick.attachMpHandIndices?.length ?? 0,
      0,
      'Expected Inhibitor (Drain 3) with Mana Battery & only 1 remaining Hand MP to attach 0 MP (never 1 sub-threshold MP)'
    );
  }

  // 4c. Turn-1 Front defender keep: with 0 Front defenders on board and [Inhibitor, Conjure, Conjure, mp, mp],
  // CONVERT_HAND_CARD_TO_MP pitches duplicate Conjure rather than the sole Front Inhibitor!
  const t1FrontKeepState: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 1,
    fastSim: true,
    players: {
      P1: {
        ...srBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR001')),
        hand: [getCardOrThrow('SR020'), getCardOrThrow('SR006'), getCardOrThrow('SR006'), mp(), mp()],
      },
      P2: {
        ...srBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const t1ConvertOnly = getLegalActions(t1FrontKeepState, catalog).actions.filter(
    (a) => a.type === 'CONVERT_HAND_CARD_TO_MP'
  );
  const t1ConvPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    t1FrontKeepState,
    t1ConvertOnly,
    'P1',
    makeTestRng(6033),
    catalog
  );
  assert.ok(
    t1ConvPick.type === 'CONVERT_HAND_CARD_TO_MP' && t1ConvPick.handIndex !== 0,
    `Expected Turn-1 CONVERT_HAND_CARD_TO_MP with empty Front to preserve sole Front Inhibitor (idx 0) and convert duplicate Conjure instead, got ${JSON.stringify(t1ConvPick)}`
  );
});

test('Cycle 3 Overnight Round 2 Human-Play GH & SR Fixes: 2-Husk Turn-1 A2 opener, Ultimate Lifeform dual-mode & anti-self-wipe, Amorphous Mass free pop & lone-boss safety, Enshroud + Reconstitute loop, and Jelleagle exact-HP safety', () => {
  const mp = (): CardDefinition => ({ ...getCardOrThrow('SR001'), isMpCard: true, faceState: 'MP' });
  const huskDef = (): CardDefinition => makeHuskCardDefinition(getCardOrThrow('GH029'), 'P1');

  const ghBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 4, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );

  // 1. Human-style Turn-1 2-Husk A2 Opener (5-ply chain across real reducer!):
  //    Starting with empty board and [Queen Beever (A2), Replicating Slimalgae (A2), Raptortoise (A2), Raptortoise (A2), Ultimate Lifeform (A1)],
  //    bot executes Hand->Husk #1 -> Play Husk #1 -> Hand->Husk #2 -> Play Husk #2 -> Play A2 Engine (Queen Beever / Slimalgae)!
  let t1State: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 1,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        hand: [
          getCardOrThrow('GH019'), // Queen Beever (A2)
          getCardOrThrow('GH012'), // Replicating Slimalgae (A2)
          getCardOrThrow('GH018'), // Raptortoise (A2)
          getCardOrThrow('GH018'), // Raptortoise (A2 duplicate)
          getCardOrThrow('GH007'), // Ultimate Lifeform (A1)
        ],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const t1Bot = createHybridBot({ genome: CHAMPION_GENOME });
  const t1Rng = makeTestRng(7101);
  for (let step = 0; step < 32 && t1State.phase === 'G'; step++) {
    const { actor, actions } = getLegalActions(t1State, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? t1Bot.chooseAction(t1State, actions, 'P1', t1Rng, catalog)
        : { type: 'PASS_PRIORITY' as const, player: 'P2' as const };
    t1State = dispatchMatchAction(t1State, act, catalog);
  }
  const t1BoardIds = [...t1State.players.P1.frontSlots, ...t1State.players.P1.backSlots]
    .filter((b): b is NonNullable<typeof b> => b !== null)
    .map((b) => b.card.id);
  assert.ok(
    t1BoardIds.includes('GH019') || t1BoardIds.includes('GH012'),
    `Expected Turn-1 2-Husk A2 opener to land Queen Beever (GH019) or Replicating Slimalgae (GH012) on board, got [${t1BoardIds.join(', ')}]`
  );

  // 2a. Ultimate Lifeform refuses destructive Regroup full-board self-wipe!
  const refuseHost = makeBoardInstance('gh-ref', getCardOrThrow('GH028'), 'P1', 'front', 1, false);
  refuseHost.absorbedCards = [
    { card: huskDef(), originalOwner: 'P1', faceDownHusk: true, attachedAtSeq: 1 },
    { card: getCardOrThrow('GH012'), originalOwner: 'P1', faceDownHusk: false, attachedAtSeq: 2 },
  ];
  const regroupWinningBoard: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'R',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        hand: [getCardOrThrow('GH007')],
        frontSlots: [
          makeBoardInstance('gh-beev', getCardOrThrow('GH019'), 'P1', 'front', 0, true),
          refuseHost,
          makeBoardInstance('gh-rap', getCardOrThrow('GH018'), 'P1', 'front', 2, true),
        ],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const regroupPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    regroupWinningBoard,
    getLegalActions(regroupWinningBoard, catalog).actions,
    'P1',
    makeTestRng(7102),
    catalog
  );
  assert.notEqual(
    regroupPick.type,
    'PLAY_FROM_HAND',
    `Expected bot NOT to wipe Queen Beever + Slimalgae host + Raptortoise in Regroup with Ultimate Lifeform, got ${JSON.stringify(regroupPick)}`
  );

  // 2b. Line A Unexhausted Group-Phase Absorb-Cleave: ready Front Ultimate Lifeform eats Husks via GENE_GR_ABSORB_BOARD!
  const readyUlState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        hand: [],
        frontSlots: [
          makeBoardInstance('ul-ready', getCardOrThrow('GH007'), 'P1', 'front', 0, false),
          makeBoardInstance('h-1', huskDef(), 'P1', 'front', 1, false),
          makeBoardInstance('h-2', huskDef(), 'P1', 'front', 2, false),
        ],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const cleaveBot = createHybridBot({ genome: CHAMPION_GENOME });
  const cleavePick = cleaveBot.chooseAction(
    readyUlState,
    getLegalActions(readyUlState, catalog).actions,
    'P1',
    makeTestRng(7103),
    catalog
  );
  assert.equal(
    cleavePick.type === 'ACTIVATE_FACTION_RULE' ? cleavePick.ruleId : cleavePick.type,
    'GENE_GR_ABSORB_BOARD',
    `Expected unexhausted Front Ultimate Lifeform in Group phase to fire GENE_GR_ABSORB_BOARD on Husks, got ${JSON.stringify(cleavePick)}`
  );

  // 2c. Line B Super-Host Tuck: tucks exhausted Ultimate Lifeform (carrying 2 Husks) under Raptortoise (>= 3 combined fuel),
  //     and refuses tucking when combined absorbed cards < 3!
  const ulWith2Husks = makeBoardInstance('ul-exh', getCardOrThrow('GH007'), 'P1', 'front', 0, true);
  ulWith2Husks.absorbedCards = [
    { card: huskDef(), originalOwner: 'P1', faceDownHusk: true, attachedAtSeq: 1 },
    { card: huskDef(), originalOwner: 'P1', faceDownHusk: true, attachedAtSeq: 2 },
  ];
  const superHostState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'R',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        hand: [],
        frontSlots: [
          ulWith2Husks,
          makeBoardInstance('rap-host', getCardOrThrow('GH018'), 'P1', 'front', 1, false),
          null,
        ],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  let sHostCur = superHostState;
  const sHostBot = createHybridBot({ genome: CHAMPION_GENOME });
  const sHostAct1 = sHostBot.chooseAction(
    sHostCur,
    getLegalActions(sHostCur, catalog).actions,
    'P1',
    makeTestRng(7104),
    catalog
  );
  assert.equal(
    sHostAct1.type === 'ACTIVATE_FACTION_RULE' ? sHostAct1.ruleId : sHostAct1.type,
    'GENE_GR_ABSORB_BOARD',
    'Expected Raptortoise to tuck exhausted Ultimate Lifeform carrying 2 Husks (1+2=3 fuel for Gene S Auto +2/+2)'
  );
  sHostCur = dispatchMatchAction(sHostCur, sHostAct1, catalog);
  while (sHostCur.pendingPrompt) {
    const { actions } = getLegalActions(sHostCur, catalog);
    const pick = sHostBot.chooseAction(sHostCur, actions, 'P1', makeTestRng(7105), catalog);
    sHostCur = dispatchMatchAction(sHostCur, pick, catalog);
  }
  const rapAfter = sHostCur.players.P1.frontSlots.find((s) => s?.card.id === 'GH018');
  assert.ok(
    rapAfter && rapAfter.absorbedCards.length === 3,
    `Expected Raptortoise to host Ultimate Lifeform + 2 Husks (3 absorbed cards), got ${rapAfter?.absorbedCards.length}`
  );

  // Under-fueled (< 3 total absorbed) tuck MUST be refused!
  const underFueledTuckState: MatchState = {
    ...superHostState,
    players: {
      ...superHostState.players,
      P1: {
        ...superHostState.players.P1,
        frontSlots: [
          makeBoardInstance('ul-empty', getCardOrThrow('GH007'), 'P1', 'front', 0, true),
          makeBoardInstance('rap-empty', getCardOrThrow('GH018'), 'P1', 'front', 1, false),
          null,
        ],
      },
    },
  };
  const underFuelPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    underFueledTuckState,
    getLegalActions(underFueledTuckState, catalog).actions.filter(
      (a) =>
        a.type === 'ADVANCE_PHASE' ||
        (a.type === 'ACTIVATE_FACTION_RULE' && a.ruleId === 'GENE_GR_ABSORB_BOARD')
    ),
    'P1',
    makeTestRng(7106),
    catalog
  );
  assert.equal(
    underFuelPick.type,
    'ADVANCE_PHASE',
    'Expected bot NOT to tuck 0-fuel Ultimate Lifeform onto 0-fuel Raptortoise (< 3 fuel self-destructs at Start!)'
  );

  // 3a & 3b. Amorphous Mass: pops previously absorbed Queen Beever free when Absorbed,
  //          AND refuses lone-boss 9/30 Front self-Husk suicide!
  const hostWithBeever = makeBoardInstance('ref-beev', getCardOrThrow('GH028'), 'P1', 'front', 0, false);
  hostWithBeever.absorbedCards = [
    { card: getCardOrThrow('GH019'), originalOwner: 'P1', faceDownHusk: false, attachedAtSeq: 1 },
  ];
  const amorphousPopState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        hand: [],
        frontSlots: [
          hostWithBeever,
          makeBoardInstance('am-mass', getCardOrThrow('GH022'), 'P1', 'front', 1, true),
          makeBoardInstance('fod-chump', huskDef(), 'P1', 'front', 2, false),
        ],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  let amCur = amorphousPopState;
  const amBot = createHybridBot({ genome: CHAMPION_GENOME });
  const amAct1 = amBot.chooseAction(
    amCur,
    getLegalActions(amCur, catalog).actions,
    'P1',
    makeTestRng(7107),
    catalog
  );
  assert.equal(
    amAct1.type === 'ACTIVATE_FACTION_RULE' ? amAct1.ruleId : amAct1.type,
    'GENE_GR_ABSORB_BOARD',
    'Expected host carrying faceup Queen Beever to absorb Amorphous Mass for free re-play'
  );
  amCur = dispatchMatchAction(amCur, amAct1, catalog);
  for (let guard = 0; guard < 6 && (amCur.pendingPrompt || amCur.replyChain.active); guard++) {
    const { actor, actions } = getLegalActions(amCur, catalog);
    if (!actor) break;
    const pick =
      actor === 'P1'
        ? amBot.chooseAction(amCur, actions, 'P1', makeTestRng(7108 + guard), catalog)
        : { type: 'PASS_PRIORITY' as const, player: 'P2' as const };
    amCur = dispatchMatchAction(amCur, pick, catalog);
  }
  const poppedBeever = amCur.players.P1.frontSlots.some((s) => s?.card.id === 'GH019');
  assert.equal(poppedBeever, true, 'Expected Amorphous Mass prompt to play absorbed Queen Beever free onto Front');

  const boss930 = makeBoardInstance('boss-930', getCardOrThrow('GH018'), 'P1', 'front', 0, false);
  boss930.currentAtk = 9;
  boss930.currentHp = 30;
  boss930.maxHp = 30;
  const loneBossAmorphousState: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'R',
    turnNumber: 5,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        hand: [],
        frontSlots: [
          boss930,
          makeBoardInstance('am-trap', getCardOrThrow('GH022'), 'P1', 'front', 1, true),
          null,
        ],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const loneBossPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    loneBossAmorphousState,
    getLegalActions(loneBossAmorphousState, catalog).actions.filter(
      (a) =>
        a.type === 'ADVANCE_PHASE' ||
        (a.type === 'ACTIVATE_FACTION_RULE' && a.ruleId === 'GENE_GR_ABSORB_BOARD')
    ),
    'P1',
    makeTestRng(7112),
    catalog
  );
  assert.equal(
    loneBossPick.type,
    'ADVANCE_PHASE',
    'Expected lone 9/30 Front boss NOT to absorb Amorphous Mass faceup (which would self-Husk the 9/30 boss at End phase!)'
  );

  // 4a & 4b. Enshroud (Hand) fogs lethal opponent Combat attack + Reconstitute E (Exh) retrieves Enshroud when deck > 10!
  const srBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const lethalEnemy = makeBoardInstance('p2-66', getCardOrThrow('KG030'), 'P2', 'front', 0, false);
  lethalEnemy.currentAtk = 6;
  lethalEnemy.currentHp = 6;
  const preAttackState: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    phase: 'C',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...srBase.players.P1,
        life: 5,
        deck: Array.from({ length: 18 }, () => getCardOrThrow('SR001')),
        hand: [getCardOrThrow('SR027'), mp()], // Enshroud + 1 surplus MP
      },
      P2: {
        ...srBase.players.P2,
        deck: Array.from({ length: 18 }, () => getCardOrThrow('KG030')),
        frontSlots: [lethalEnemy, null, null],
      },
    },
  };
  let attackOnStack = dispatchMatchAction(
    preAttackState,
    {
      type: 'DECLARE_ATTACK',
      player: 'P2',
      attackerInstanceId: 'p2-66',
      targetPlayer: 'P1',
      targetInstanceId: null,
    },
    catalog
  );
  if (attackOnStack.priorityPlayer === 'P2') {
    attackOnStack = dispatchMatchAction(
      attackOnStack,
      { type: 'PASS_PRIORITY', player: 'P2' },
      catalog
    );
  }
  const fogBot = createHybridBot({ genome: CHAMPION_GENOME });
  const fogReply = fogBot.chooseAction(
    attackOnStack,
    getLegalActions(attackOnStack, catalog).actions,
    'P1',
    makeTestRng(7120),
    catalog
  );
  assert.equal(
    fogReply.type === 'ACTIVATE_HAND_ABILITY' ? fogReply.abilityId : fogReply.type,
    'sr027-hand-enshroud',
    `Expected P1 facing lethal 6-ATK swing to reply with Enshroud (Hand), got ${JSON.stringify(fogReply)}`
  );
  let afterFog = dispatchMatchAction(attackOnStack, fogReply, catalog);
  for (let guard = 0; guard < 10 && (afterFog.pendingPrompt || afterFog.replyChain.active); guard++) {
    const { actor, actions } = getLegalActions(afterFog, catalog);
    if (!actor) break;
    const act =
      actor === 'P1'
        ? fogBot.chooseAction(afterFog, actions, 'P1', makeTestRng(7121 + guard), catalog)
        : { type: 'PASS_PRIORITY' as const, player: 'P2' as const };
    afterFog = dispatchMatchAction(afterFog, act, catalog);
  }
  assert.equal(afterFog.players.P1.life, 5, 'Expected Enshroud (Hand) to prevent all 6 battle damage');
  assert.equal(afterFog.players.P1.preventBattleDamageUntilStart, true);

  // Reconstitute E (Exh) retrieves Enshroud from Oblivion even when deck.length === 20 (> 10)!
  const loadedReconstitute = makeBoardInstance('sr-reconst', getCardOrThrow('SR028'), 'P1', 'back', 0, false);
  loadedReconstitute.attachedMp = [mp(), mp(), mp()];
  const reconstEndState: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'E',
    turnNumber: 5,
    fastSim: true,
    players: {
      P1: {
        ...srBase.players.P1,
        life: 5,
        deck: Array.from({ length: 20 }, () => getCardOrThrow('SR001')),
        hand: [mp(), mp(), mp()],
        oblivion: [getCardOrThrow('SR030'), getCardOrThrow('SR027')], // Inept Follower, Enshroud
        backSlots: [loadedReconstitute, null, null],
      },
      P2: {
        ...srBase.players.P2,
        deck: Array.from({ length: 18 }, () => getCardOrThrow('KG030')),
        frontSlots: [lethalEnemy, null, null],
      },
    },
  };
  const recBot = createHybridBot({ genome: CHAMPION_GENOME });
  const recPick = recBot.chooseAction(
    reconstEndState,
    getLegalActions(reconstEndState, catalog).actions,
    'P1',
    makeTestRng(7130),
    catalog
  );
  assert.equal(
    recPick.type === 'ACTIVATE_BOARD_ABILITY' ? recPick.abilityId : recPick.type,
    'sr028-e-retrieve',
    `Expected Reconstitute[mp=3] in End phase (even with deck=20) to fire sr028-e-retrieve, got ${JSON.stringify(recPick)}`
  );
  let afterRec = dispatchMatchAction(reconstEndState, recPick, catalog);
  for (let guard = 0; guard < 8 && (afterRec.pendingPrompt || afterRec.replyChain.active); guard++) {
    const { actor, actions } = getLegalActions(afterRec, catalog);
    if (!actor) break;
    const act =
      actor === 'P1'
        ? recBot.chooseAction(afterRec, actions, 'P1', makeTestRng(7131 + guard), catalog)
        : { type: 'PASS_PRIORITY' as const, player: 'P2' as const };
    afterRec = dispatchMatchAction(afterRec, act, catalog);
  }
  assert.equal(
    afterRec.players.P1.hand.some((c) => c.id === 'SR027'),
    true,
    'Expected Reconstitute E (Exh) to retrieve Enshroud (SR027) from Oblivion to Hand'
  );

  // 5. Jelleagle R (Auto) Consume X exact-HP safety:
  //    - Skips (`Consume 0`) when no opponent subset sums to 1..2 (never destroys own 2-HP Fodder!)
  //    - Picks `Consume 2` and destroys opponent's 2-HP Collector when present!
  const jelleagle = makeBoardInstance('gh-jell', getCardOrThrow('GH006'), 'P1', 'back', 0, false);
  jelleagle.absorbedCards = [
    { card: huskDef(), originalOwner: 'P1', faceDownHusk: true, attachedAtSeq: 1 },
    { card: huskDef(), originalOwner: 'P1', faceDownHusk: true, attachedAtSeq: 2 },
  ];
  const jellPreRegroupNoEnemy: MatchState = {
    ...ghBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...ghBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('GH029')),
        frontSlots: [makeBoardInstance('own-fod2', getCardOrThrow('GH029'), 'P1', 'front', 0, true), null, null],
        backSlots: [jelleagle, null, null],
      },
      P2: {
        ...ghBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
        frontSlots: [lethalEnemy, null, null], // 6 HP > maxX (2)
      },
    },
  };
  let jellPrompt1 = dispatchMatchAction(jellPreRegroupNoEnemy, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(jellPrompt1.pendingPrompt?.kind, 'CHOOSE_OPTION');
  const jellSkipPick = createHybridBot({ genome: CHAMPION_GENOME }).chooseAction(
    jellPrompt1,
    getLegalActions(jellPrompt1, catalog).actions,
    'P1',
    makeTestRng(7140),
    catalog
  );
  jellPrompt1 = dispatchMatchAction(jellPrompt1, jellSkipPick, catalog);
  assert.equal(
    jellPrompt1.players.P1.backSlots[0]?.absorbedCards.length,
    2,
    'Expected Jelleagle to choose Consume 0 (Skip) when no enemy cards sum to 1..2 HP'
  );
  assert.ok(jellPrompt1.players.P1.frontSlots[0] !== null, 'Expected Jelleagle NOT to destroy own 2-HP Fodder');

  const jellPreRegroupWithCollector: MatchState = {
    ...jellPreRegroupNoEnemy,
    players: {
      ...jellPreRegroupNoEnemy.players,
      P2: {
        ...jellPreRegroupNoEnemy.players.P2,
        backSlots: [makeBoardInstance('p2-col', getCardOrThrow('MC001'), 'P2', 'back', 0, false), null, null], // 2 HP Collector
      },
    },
  };
  let jellKillCur = dispatchMatchAction(jellPreRegroupWithCollector, { type: 'ADVANCE_PHASE' }, catalog);
  const jellBot = createHybridBot({ genome: CHAMPION_GENOME });
  for (let guard = 0; guard < 6 && jellKillCur.pendingPrompt; guard++) {
    const { actions } = getLegalActions(jellKillCur, catalog);
    const pick = jellBot.chooseAction(jellKillCur, actions, 'P1', makeTestRng(7145 + guard), catalog);
    jellKillCur = dispatchMatchAction(jellKillCur, pick, catalog);
  }
  assert.equal(
    jellKillCur.players.P2.backSlots[0],
    null,
    'Expected Jelleagle R (Auto) to Consume 2 and destroy opponent 2-HP Collector'
  );
});

test('Cycle 4 Multi-Faction Polish: Desperation Dinosaur 12B cast & BOO/bomb priority, Enshroud OB1 Overload preservation, Immortal Mausoleum Front-blocker safety, and GENE_GR_HAND_TO_HUSK MP-over-Slimalgae protection', () => {
  const mp = (): CardDefinition => ({ ...getCardOrThrow('SR001'), isMpCard: true, faceState: 'MP' });
  const makeCrowd = (idx: number, exhausted: boolean) => ({
    ...makeBoardInstance(
      `c4-cm-${idx}`,
      { ...getCardOrThrow('AR030'), faceState: 'CROWD_MEMBER', originalOwner: 'P1' },
      'P1',
      'back',
      idx,
      exhausted
    ),
    currentAtk: null,
    currentHp: null,
    maxHp: null,
    currentDur: null,
  });

  // 1a. Arena Ramp at C=1, B=12 in Group AND Regroup with Desperation Dinosaur (12B) + 6 tapped Crowds + 1/1 chump:
  //     MUST play Desperation Dinosaur (`PLAY_FROM_HAND`) rather than `ADVANCE_PHASE`!
  const arBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 4, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 2, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 2 },
    'MATCH'
  );
  const dinoGroupState: MatchState = {
    ...arBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 5,
    fastSim: true,
    players: {
      P1: {
        ...arBase.players.P1,
        life: 6,
        resources: { ...arBase.players.P1.resources, arenaCheers: 1, arenaBoos: 12 },
        deck: Array.from({ length: 16 }, () => getCardOrThrow('AR030')),
        hand: [getCardOrThrow('AR019'), getCardOrThrow('AR019'), getCardOrThrow('AR019')],
        frontSlots: [makeBoardInstance('c4-chump', getCardOrThrow('AR030'), 'P1', 'front', 0, false), null, null],
        backSlots: [0, 1, 2, 3, 4, 5].map((i) => makeCrowd(i, true)),
      },
      P2: {
        ...arBase.players.P2,
        life: 10,
        deck: Array.from({ length: 16 }, () => getCardOrThrow('KG030')),
        frontSlots: [makeBoardInstance('c4-e1', getCardOrThrow('KG027'), 'P2', 'front', 0, false), null, null],
      },
    },
  };
  const arBot = createHybridBot({ genome: CHAMPION_GENOME });
  const dinoGroupPick = arBot.chooseAction(
    dinoGroupState,
    getLegalActions(dinoGroupState, catalog).actions,
    'P1',
    makeTestRng(8101),
    catalog
  );
  assert.equal(
    dinoGroupPick.type,
    'PLAY_FROM_HAND',
    `Expected Arena Ramp at B=12 in Group phase to play Desperation Dinosaur instead of ADVANCE_PHASE, got ${dinoGroupPick.type}`
  );

  const dinoRegroupState: MatchState = {
    ...dinoGroupState,
    phase: 'R',
  };
  const dinoRegroupPick = arBot.chooseAction(
    dinoRegroupState,
    getLegalActions(dinoRegroupState, catalog).actions,
    'P1',
    makeTestRng(8102),
    catalog
  );
  assert.equal(
    dinoRegroupPick.type,
    'PLAY_FROM_HAND',
    `Expected Arena Ramp at B=12 in Regroup phase to deploy 8/10 Desperation Dinosaur instead of letting 12B evaporate, got ${dinoRegroupPick.type}`
  );

  // 1b. Opponent-turn EXHAUST_CROWD_MEMBER prefers BOO (even with leftover C=2!) when holding 8C Fan Favorite + 12B Desperation Dinosaur with >= 5 Crowds,
  //     AND own-turn PLAY_FROM_HAND does NOT waste 2C on Event Organizer when C=2 + 7 ready Crowds = 9C reaches 8C Fan Favorite!
  const p2TurnBankSetup: MatchState = {
    ...arBase,
    stage: 'ACTIVE',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    phase: 'G',
    turnNumber: 6,
    fastSim: true,
    players: {
      P1: {
        ...arBase.players.P1,
        resources: { ...arBase.players.P1.resources, arenaCheers: 2, arenaBoos: 0 },
        deck: Array.from({ length: 16 }, () => getCardOrThrow('AR030')),
        hand: [getCardOrThrow('AR005'), getCardOrThrow('AR019')], // 8C Fan Favorite + 12B Desperation Dinosaur
        backSlots: [0, 1, 2, 3, 4].map((i) => makeCrowd(i, false)),
      },
      P2: {
        ...arBase.players.P2,
        deck: Array.from({ length: 16 }, () => getCardOrThrow('KG030')),
        hand: [getCardOrThrow('KG030')],
      },
    },
  };
  let p1BankWindow = dispatchMatchAction(
    p2TurnBankSetup,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  if (p1BankWindow.priorityPlayer === 'P2') {
    p1BankWindow = dispatchMatchAction(p1BankWindow, { type: 'PASS_PRIORITY', player: 'P2' }, catalog);
  }
  const p1BankPick = arBot.chooseAction(
    p1BankWindow,
    getLegalActions(p1BankWindow, catalog).actions,
    'P1',
    makeTestRng(8105),
    catalog
  );
  assert.equal(p1BankPick.type, 'EXHAUST_CROWD_MEMBER');
  if (p1BankPick.type === 'EXHAUST_CROWD_MEMBER') {
    assert.equal(
      p1BankPick.resource,
      'BOO',
      'Expected opponent-turn Crowd tap to bank BOO toward 12B Desperation Dinosaur even when holding 8C Fan Favorite with C=2 leftover'
    );
  }

  const fanFavReservationState: MatchState = {
    ...arBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 8,
    fastSim: true,
    players: {
      P1: {
        ...arBase.players.P1,
        resources: { ...arBase.players.P1.resources, arenaCheers: 2, arenaBoos: 0 },
        deck: Array.from({ length: 14 }, () => getCardOrThrow('AR030')),
        hand: [getCardOrThrow('AR021'), getCardOrThrow('AR005')], // 2C Event Organizer + 8C Fan Favorite
        backSlots: [0, 1, 2, 3, 4, 5, 6].map((i) => makeCrowd(i, false)),
      },
      P2: {
        ...arBase.players.P2,
        deck: Array.from({ length: 14 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const fanFavFirstPick = arBot.chooseAction(
    fanFavReservationState,
    getLegalActions(fanFavReservationState, catalog).actions,
    'P1',
    makeTestRng(8110),
    catalog
  );
  assert.notEqual(
    fanFavFirstPick.type === 'PLAY_FROM_HAND' ? fanFavFirstPick.handIndex : -1,
    0,
    'Expected Arena bot at C=2 + 7 Crowds NOT to spend 2C on Event Organizer before casting 8C Fan Favorite'
  );

  // 2. Sorcerers L4 holding [SR027 Enshroud (OB1), SR025 Overload (1MP)] with 0 MP and Disc=0 in Regroup:
  //    - Case 2a (0 MP, exact smoking-gun replay!): NEVER casts Enshroud (OB1 obliterating Overload); instead
  //      converts Enshroud into 1 MP and deploys Overload (1MP) onto Back!
  //    - Case 2b (1 MP available: [Enshroud, Overload, MP]): immediately plays Overload (idx 1) and keeps Enshroud in hand!
  const srBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 2, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 2, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  let enshroudOverloadZeroMpCur: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'R',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...srBase.players.P1,
        life: 9,
        deck: Array.from({ length: 20 }, () => getCardOrThrow('SR030')),
        discard: [],
        hand: [getCardOrThrow('SR027'), getCardOrThrow('SR025')], // Enshroud (OB1) + Overload (1MP)
      },
      P2: {
        ...srBase.players.P2,
        deck: Array.from({ length: 20 }, () => getCardOrThrow('KG030')),
        frontSlots: [makeBoardInstance('c4-ar-agg', getCardOrThrow('KG027'), 'P2', 'front', 0, false), null, null],
      },
    },
  };
  const srBot = createHybridBot({ genome: CHAMPION_GENOME });
  for (
    let step = 0;
    step < 12 && enshroudOverloadZeroMpCur.stage === 'ACTIVE' && enshroudOverloadZeroMpCur.phase === 'R';
    step++
  ) {
    const { actor, actions } = getLegalActions(enshroudOverloadZeroMpCur, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? srBot.chooseAction(enshroudOverloadZeroMpCur, actions, 'P1', makeTestRng(8201 + step), catalog)
        : { type: 'PASS_PRIORITY' as const, player: 'P2' as const };
    if (step === 0) {
      assert.notEqual(
        act.type,
        'PLAY_FROM_HAND',
        'Expected Sorcerers L4 at 0 MP NEVER to board-cast Enshroud (OB1 obliterating Overload) in Regroup!'
      );
    }
    if (act.type === 'ADVANCE_PHASE') break;
    enshroudOverloadZeroMpCur = dispatchMatchAction(enshroudOverloadZeroMpCur, act, catalog);
  }
  assert.equal(
    enshroudOverloadZeroMpCur.players.P1.backSlots.some((b) => b !== null && b.card.id === 'SR025'),
    true,
    'Expected Sorcerers L4 holding [Enshroud, Overload (1MP)] at 0 MP to convert Enshroud to 1 MP and deploy Overload onto Back!'
  );
  assert.equal(
    enshroudOverloadZeroMpCur.players.P1.oblivion.some((c) => c.id === 'SR025'),
    false,
    'Expected Overload NEVER to be obliterated to pay Enshroud OB1 cost!'
  );

  const enshroudOverloadOneMpState: MatchState = {
    ...enshroudOverloadZeroMpCur,
    players: {
      ...enshroudOverloadZeroMpCur.players,
      P1: {
        ...srBase.players.P1,
        life: 9,
        deck: Array.from({ length: 20 }, () => getCardOrThrow('SR030')),
        discard: [],
        hand: [getCardOrThrow('SR027'), getCardOrThrow('SR025'), mp()],
      },
    },
  };
  const srOneMpPick = srBot.chooseAction(
    enshroudOverloadOneMpState,
    getLegalActions(enshroudOverloadOneMpState, catalog).actions,
    'P1',
    makeTestRng(8210),
    catalog
  );
  assert.equal(srOneMpPick.type, 'PLAY_FROM_HAND');
  if (srOneMpPick.type === 'PLAY_FROM_HAND') {
    assert.equal(
      srOneMpPick.handIndex,
      1,
      'Expected Sorcerers L4 holding [Enshroud, Overload, MP] to play Overload (idx 1) and keep Enshroud in hand!'
    );
  }

  // 3. Reanimators L4 Immortal Mausoleum R (Use): does NOT self-bury its sole Front blocker (Gravedigger 1/3 Living) at 10 HP against enemy attackers!
  const raBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 4, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const gravedigger =
    dataset.playableCards.find(
      (c) => c.faction === 'Reanimators' && c.hasLiving && c.region === 'Front' && (c.hp ?? 0) >= 2
    ) ?? getCardOrThrow('RA030');
  const mausoleumState: MatchState = {
    ...raBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'R',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...raBase.players.P1,
        life: 10,
        livingBuryDrawsThisTurn: 2, // Living Bury-draws already used this turn (or even at 1/2, sole Front blocker vs attacker must stay!)
        deck: Array.from({ length: 18 }, () => getCardOrThrow('RA030')),
        discard: [getCardOrThrow('RA030'), getCardOrThrow('RA030')],
        hand: [],
        frontSlots: [makeBoardInstance('c4-ra-blk', gravedigger, 'P1', 'front', 0, true), null, null],
        backSlots: [makeBoardInstance('c4-ra-maus', getCardOrThrow('RA005'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...raBase.players.P2,
        deck: Array.from({ length: 18 }, () => getCardOrThrow('KG030')),
        frontSlots: [makeBoardInstance('c4-kg-atk', getCardOrThrow('KG027'), 'P2', 'front', 0, false), null, null],
      },
    },
  };
  const raBot = createHybridBot({ genome: CHAMPION_GENOME });
  const mausPick = raBot.chooseAction(
    mausoleumState,
    getLegalActions(mausoleumState, catalog).actions,
    'P1',
    makeTestRng(8301),
    catalog
  );
  assert.equal(
    mausPick.type,
    'ADVANCE_PHASE',
    `Expected Immortal Mausoleum NOT to self-bury sole Front blocker at 10 HP against enemy Front attacker, got ${mausPick.type}`
  );
  // Also verify even when 1 Living draw is still available (`livingBuryDrawsThisTurn: 0`), sole Front blocker vs enemy 4-ATK threat is preserved!
  const mausoleumWithDrawAvail: MatchState = {
    ...mausoleumState,
    players: {
      ...mausoleumState.players,
      P1: {
        ...mausoleumState.players.P1,
        livingBuryDrawsThisTurn: 0,
      },
    },
  };
  const mausPick2 = raBot.chooseAction(
    mausoleumWithDrawAvail,
    getLegalActions(mausoleumWithDrawAvail, catalog).actions,
    'P1',
    makeTestRng(8302),
    catalog
  );
  assert.equal(
    mausPick2.type,
    'ADVANCE_PHASE',
    `Expected Immortal Mausoleum NOT to leave Front empty against enemy attackers by self-burying sole Front blocker, got ${mausPick2.type}`
  );

  // 4. Gene Hunters (GH3/SR1) `GENE_GR_HAND_TO_HUSK` Engine Protection & Surplus MP Fodder Priority:
  //    Holding [5x MP, 1x GH009 Replicating Slimalgae]:
  //    (a) On open board, converts 2 surplus MP cards into Husks (NEVER Replicating Slimalgae!) and lands Replicating Slimalgae!
  //    (b) On full board (0 open slots), does NOT fire GENE_GR_HAND_TO_HUSK at all!
  const ghSrBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 1, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 3, Chronites: 0 },
    { Kingdom: 2, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 2 },
    'MATCH'
  );
  let ghSrOpenCur: MatchState = {
    ...ghSrBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 5,
    fastSim: true,
    players: {
      P1: {
        ...ghSrBase.players.P1,
        life: 8,
        deck: Array.from({ length: 18 }, () => getCardOrThrow('GH029')),
        hand: [mp(), mp(), mp(), mp(), mp(), getCardOrThrow('GH009')],
      },
      P2: {
        ...ghSrBase.players.P2,
        deck: Array.from({ length: 18 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const ghSrBot = createHybridBot({ genome: CHAMPION_GENOME });
  for (let step = 0; step < 32 && ghSrOpenCur.stage === 'ACTIVE' && ghSrOpenCur.phase === 'G'; step++) {
    const { actor, actions } = getLegalActions(ghSrOpenCur, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? ghSrBot.chooseAction(ghSrOpenCur, actions, 'P1', makeTestRng(8400 + step), catalog)
        : { type: 'PASS_PRIORITY' as const, player: 'P2' as const };
    if (act.type === 'ADVANCE_PHASE') break;
    ghSrOpenCur = dispatchMatchAction(ghSrOpenCur, act, catalog);
  }
  const slimalgaeLanded = [...ghSrOpenCur.players.P1.frontSlots, ...ghSrOpenCur.players.P1.backSlots].some(
    (b) => b !== null && b.card.id === 'GH009'
  );
  assert.equal(
    slimalgaeLanded,
    true,
    'Expected GH3/SR1 holding [5x MP, 1x Replicating Slimalgae] to pitch 2 surplus MP cards into Husks and land Replicating Slimalgae on board'
  );

  const fullBoardSlots = [0, 1, 2].map((i) =>
    makeBoardInstance(`c4-gh-f${i}`, getCardOrThrow('GH018'), 'P1', 'front', i, true)
  );
  const fullBackSlots = [0, 1, 2].map((i) =>
    makeBoardInstance(`c4-gh-b${i}`, getCardOrThrow('GH002'), 'P1', 'back', i, true)
  );
  const ghSrFullBoardState: MatchState = {
    ...ghSrBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 5,
    fastSim: true,
    players: {
      P1: {
        ...ghSrBase.players.P1,
        deck: Array.from({ length: 18 }, () => getCardOrThrow('GH029')),
        hand: [mp(), mp(), mp(), mp(), mp(), getCardOrThrow('GH009'), mp(), mp()],
        frontSlots: fullBoardSlots,
        backSlots: fullBackSlots,
      },
      P2: {
        ...ghSrBase.players.P2,
        deck: Array.from({ length: 18 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const fullBoardHuskActs = getLegalActions(ghSrFullBoardState, catalog).actions.filter(
    (a) =>
      a.type === 'ADVANCE_PHASE' ||
      (a.type === 'ACTIVATE_FACTION_RULE' && a.ruleId === 'GENE_GR_HAND_TO_HUSK')
  );
  const fullBoardPick = ghSrBot.chooseAction(
    ghSrFullBoardState,
    fullBoardHuskActs,
    'P1',
    makeTestRng(8450),
    catalog
  );
  assert.equal(
    fullBoardPick.type,
    'ADVANCE_PHASE',
    'Expected GH3/SR1 with 0 open board slots NOT to fire pointless GENE_GR_HAND_TO_HUSK at Hand(8)'
  );
});

test('Post-Patch-1 Zal & Sorcerers Tactical Coaching: Zal Arena duel, Subjugate/Stall, Discount sequencing, Outlaw/Manipulate/Monolith, Watchtower+Acquire, Merchant, Lockdown/Numb', () => {
  const dataset = createSeedDataset();
  const catalog = new Map(dataset.playableCards.map((c) => [c.id, c]));
  const getCardOrThrow = (id: string): CardDefinition => {
    const c = catalog.get(id);
    assert.ok(c, `Missing card ${id}`);
    return c!;
  };
  const mp = (): CardDefinition => ({ ...getCardOrThrow('SR030'), isMpCard: true });
  const bot = createHybridBot({ genome: CHAMPION_GENOME });

  // 1. Zal Arena (`ZL019`) C (Exh) NEVER duels two friendly cards — even when P1 controls 5+ HP cards!
  //    Instead pairs `[own Efficient Scholar (1/2), enemy Collector (0/2)]` to bounce/kill Collector cleanly!
  const zalSrBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 0, Machines: 4, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const collectorCard =
    dataset.playableCards.find(
      (c) => c.faction === 'Machines' && c.name.toLowerCase() === 'collector'
    ) ?? getCardOrThrow('MC005');
  let arenaDuelState: MatchState = {
    ...zalSrBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...zalSrBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR030')),
        frontSlots: [
          makeBoardInstance('za-own-f0', getCardOrThrow('SR016'), 'P1', 'front', 0, false),
          makeBoardInstance('za-own-f1', getCardOrThrow('SR001'), 'P1', 'front', 1, false),
          makeBoardInstance('za-own-f2', getCardOrThrow('SR018'), 'P1', 'front', 2, true),
        ],
        backSlots: [
          makeBoardInstance('za-arena', getCardOrThrow('ZL019'), 'P1', 'back', 0, false),
          makeBoardInstance('za-own-b1', getCardOrThrow('ZL020'), 'P1', 'back', 1, false),
          null,
        ],
      },
      P2: {
        ...zalSrBase.players.P2,
        deck: Array.from({ length: 15 }, () => collectorCard),
        backSlots: [
          makeBoardInstance('za-opp-col', collectorCard, 'P2', 'back', 0, false),
          null,
          null,
        ],
      },
    },
  };
  for (let step = 0; step < 10 && arenaDuelState.phase === 'C'; step++) {
    const { actor, actions } = getLegalActions(arenaDuelState, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? bot.chooseAction(arenaDuelState, actions, 'P1', makeTestRng(9100 + step), catalog)
        : { type: 'PASS_PRIORITY' as const, player: 'P2' as const };
    if (
      arenaDuelState.pendingPrompt?.kind === 'CHOOSE_TARGETS' &&
      arenaDuelState.pendingPrompt.title.toLowerCase().includes('cards to duel') &&
      act.type === 'RESOLVE_EFFECT_PROMPT'
    ) {
      const pickedIds = act.selectedTargetIds ?? [];
      assert.equal(pickedIds.length, 2, 'Expected Zal Arena duel prompt to select 2 targets');
      assert.equal(
        pickedIds.some((id) => id.includes('za-opp-col')),
        true,
        `Expected Zal Arena duel to target enemy Collector rather than two friendly cards, got ${pickedIds.join(',')}`
      );
      assert.equal(
        pickedIds[0].includes('za-own-'),
        true,
        `Expected first duel card to be own fighter, got ${pickedIds.join(',')}`
      );
    }
    if (act.type === 'ADVANCE_PHASE') break;
    arenaDuelState = dispatchMatchAction(arenaDuelState, act, catalog);
  }
  assert.equal(
    arenaDuelState.players.P2.backSlots.some((b) => b?.instanceId === 'za-opp-col'),
    false,
    'Expected Zal Arena C (Exh) duel to remove/bounce enemy Collector off P2 field'
  );

  // 2. Turn-1 Pure Zal (`usesZal: true`, T=0) going first vs empty opponent board:
  //    Holding `[ZL026 Stall, ZL029 Subjugate, ZL012 Zal Mystic]`, casts `Subjugate` (`P2.extraDiscardCostUntilStartOf === 'P1'`)
  //    and HOLDS `Stall` (never burning Stall on Turn 1 against 0 ATK)!
  const pureZalBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 0, Machines: 4, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  let t1ZalCur: MatchState = {
    ...pureZalBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 1,
    fastSim: true,
    players: {
      P1: {
        ...pureZalBase.players.P1,
        usesZal: true,
        deck: Array.from({ length: 20 }, () => getCardOrThrow('ZL012')),
        hand: [getCardOrThrow('ZL026'), getCardOrThrow('ZL029'), getCardOrThrow('ZL012'), getCardOrThrow('ZL020')],
      },
      P2: {
        ...pureZalBase.players.P2,
        deck: Array.from({ length: 20 }, () => collectorCard),
        hand: [collectorCard, collectorCard, collectorCard, collectorCard],
      },
    },
  };
  for (let step = 0; step < 12 && t1ZalCur.phase === 'G'; step++) {
    const { actor, actions } = getLegalActions(t1ZalCur, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? bot.chooseAction(t1ZalCur, actions, 'P1', makeTestRng(9200 + step), catalog)
        : { type: 'PASS_PRIORITY' as const, player: 'P2' as const };
    if (act.type === 'ADVANCE_PHASE') break;
    t1ZalCur = dispatchMatchAction(t1ZalCur, act, catalog);
  }
  assert.equal(
    t1ZalCur.players.P2.extraDiscardCostUntilStartOf,
    'P1',
    'Expected Turn-1 Pure Zal to proactively cast Subjugate against 4-card Machines opponent!'
  );
  assert.equal(
    [...t1ZalCur.players.P1.frontSlots, ...t1ZalCur.players.P1.backSlots].some(
      (b) => b !== null && b.card.id === 'ZL026'
    ),
    false,
    'Expected Turn-1 Pure Zal NEVER to waste Stall against 0 opponent ATK!'
  );

  // 3. Discount Sequencing (`0`-cost `Zal Mystic` -> `Zal Monolith (T+2)`) + Smart Stolen Off-Faction Discard Priority:
  //    Pure Zal (`T=0`) holding `[ZL012 Zal Mystic (T=0), ZL017 Zal Monolith (T+2), MC020 stolen L3 Machine, ZL028 Outlaw, ZL022 Materialize]`
  //    plays `Zal Mystic` FIRST (reducing Building avg cost by 1 so `Zal Monolith` costs only 1 discard instead of 2!),
  //    and pitches the unplayable stolen off-faction `L3` Machine card while preserving `Outlaw` & `Materialize`!
  const stolenL3Machine =
    dataset.playableCards.find(
      (c) => c.faction === 'Machines' && (c.loyaltyLevel ?? 0) >= 3
    ) ?? collectorCard;
  let discountCur: MatchState = {
    ...pureZalBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...pureZalBase.players.P1,
        usesZal: true,
        deck: Array.from({ length: 20 }, () => getCardOrThrow('ZL004')),
        hand: [
          getCardOrThrow('ZL017'), // Zal Monolith (T+2 = 2 discards without Mystic, 1 with Mystic!)
          getCardOrThrow('ZL012'), // Zal Mystic (T = 0 cost -> -1 Building avg cost + Draw 1!)
          { ...stolenL3Machine, originalOwner: 'P2' },
          getCardOrThrow('ZL028'), // Outlaw
          getCardOrThrow('ZL022'), // Materialize
        ],
      },
      P2: {
        ...pureZalBase.players.P2,
        deck: Array.from({ length: 20 }, () => collectorCard),
      },
    },
  };
  let mysticPlayedStep = -1;
  let monolithPlayedStep = -1;
  for (let step = 0; step < 18 && discountCur.phase === 'G'; step++) {
    const { actor, actions } = getLegalActions(discountCur, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? bot.chooseAction(discountCur, actions, 'P1', makeTestRng(9310 + step), catalog)
        : { type: 'PASS_PRIORITY' as const, player: 'P2' as const };
    if (act.type === 'PLAY_FROM_HAND') {
      const playedId = discountCur.players.P1.hand[act.handIndex]?.id;
      if (playedId === 'ZL012' && mysticPlayedStep === -1) mysticPlayedStep = step;
      if (playedId === 'ZL017' && monolithPlayedStep === -1) monolithPlayedStep = step;
    }
    if (act.type === 'ADVANCE_PHASE') break;
    discountCur = dispatchMatchAction(discountCur, act, catalog);
  }
  assert.equal(
    mysticPlayedStep >= 0 && monolithPlayedStep > mysticPlayedStep,
    true,
    `Expected Pure Zal to sequence 0-cost Zal Mystic (step ${mysticPlayedStep}) BEFORE Zal Monolith (step ${monolithPlayedStep})!`
  );
  assert.equal(
    [...discountCur.players.P1.frontSlots, ...discountCur.players.P1.backSlots].some(
      (b) => b !== null && b.card.id === 'ZL017'
    ),
    true,
    'Expected Zal Monolith to be deployed after Zal Mystic discount'
  );
  assert.equal(
    discountCur.players.P2.discard.some((c) => c.id === stolenL3Machine.id),
    true,
    'Expected stolen unplayable off-faction L3 Machine card to be pitched first as discard cost (returning to P2 discard)'
  );

  // Also verify Generator Spell (`ZAL_GENERATOR_SPELL`) cracks BEFORE `Outlaw (T+1)` so Outlaw costs 0 discards!
  const genTokenCard: CardDefinition = {
    ...getCardOrThrow('ZL018'),
    id: 'ZAL_GENERATOR_SPELL',
    name: 'Generator Spell',
    faction: 'Zal',
    loyaltyLevel: null,
    type: 'Spell',
    cost: '0',
    spd: 0,
    atk: null,
    hp: null,
    dur: null,
    region: 'Back',
    effects: 'G/R (Use): Destroy this card to reduce the average cost of the next card you play this turn by 1.',
    hasLiving: false,
  };
  const genTokenSeqState: MatchState = {
    ...pureZalBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...pureZalBase.players.P1,
        usesZal: true,
        deck: Array.from({ length: 18 }, () => getCardOrThrow('ZL004')),
        hand: [getCardOrThrow('ZL028'), getCardOrThrow('ZL029')],
        backSlots: [makeBoardInstance('zal-gen-tok', genTokenCard, 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...pureZalBase.players.P2,
        deck: Array.from({ length: 18 }, () => collectorCard),
      },
    },
  };
  const genFirstPick = bot.chooseAction(
    genTokenSeqState,
    getLegalActions(genTokenSeqState, catalog).actions,
    'P1',
    makeTestRng(9350),
    catalog
  );
  assert.equal(
    genFirstPick.type,
    'ACTIVATE_BOARD_ABILITY',
    `Expected Pure Zal holding [Outlaw (T+1), Subjugate (T+1)] to crack Generator Spell (-1 avg cost) BEFORE casting Outlaw/Subjugate, got ${genFirstPick.type}`
  );

  // 4. `Outlaw` names opponent's L4 faction, `Manipulate E (Exh)` forces `KINGDOM_S_LEVEL_UP` (never `MACHINES_S_GENERATE`),
  //    and `Zal Monolith` places in `Front` vs L4 attackers and `Back` vs Sorcerers spells!
  let outlawCur: MatchState = {
    ...pureZalBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...pureZalBase.players.P1,
        usesZal: true,
        deck: Array.from({ length: 18 }, () => getCardOrThrow('ZL004')),
        hand: [getCardOrThrow('ZL028'), { ...stolenL3Machine, originalOwner: 'P2' }],
      },
      P2: {
        ...pureZalBase.players.P2,
        deck: Array.from({ length: 18 }, () => collectorCard),
      },
    },
  };
  for (let step = 0; step < 10 && outlawCur.phase === 'G'; step++) {
    const { actor, actions } = getLegalActions(outlawCur, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? bot.chooseAction(outlawCur, actions, 'P1', makeTestRng(9400 + step), catalog)
        : { type: 'PASS_PRIORITY' as const, player: 'P2' as const };
    if (act.type === 'ADVANCE_PHASE') break;
    outlawCur = dispatchMatchAction(outlawCur, act, catalog);
  }
  assert.equal(
    (outlawCur.players.P2.suppressedFactionTiers ?? []).some(
      (s) => s.faction === 'Machines' && s.tier === 4
    ),
    true,
    'Expected Outlaw to name opponent L4 faction (Machines)!'
  );

  // Manipulate E (Exh) vs Kingdom [L2] / Machines [L2] opponent: forces `KINGDOM_S_LEVEL_UP`!
  const kgMcOppBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 2, Sorcerers: 0, Machines: 2, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  let manipEndCur: MatchState = {
    ...kgMcOppBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'E',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...kgMcOppBase.players.P1,
        usesZal: true,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [makeBoardInstance('zal-manip', getCardOrThrow('ZL030'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...kgMcOppBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  for (let step = 0; step < 8 && manipEndCur.phase === 'E' && manipEndCur.activePlayer === 'P1'; step++) {
    const { actor, actions } = getLegalActions(manipEndCur, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? bot.chooseAction(manipEndCur, actions, 'P1', makeTestRng(9420 + step), catalog)
        : { type: 'PASS_PRIORITY' as const, player: 'P2' as const };
    if (act.type === 'ADVANCE_PHASE') break;
    manipEndCur = dispatchMatchAction(manipEndCur, act, catalog);
  }
  assert.equal(
    manipEndCur.players.P2.forcedOpponentRuleActivation?.ruleId,
    'KINGDOM_S_LEVEL_UP',
    `Expected Manipulate E (Exh) to force KINGDOM_S_LEVEL_UP (never MACHINES_S_GENERATE), got ${manipEndCur.players.P2.forcedOpponentRuleActivation?.ruleId}`
  );

  // Zal Monolith row placement: Front vs L4 Kingdom attacker, Back vs L4 Sorcerers!
  const l4KgAttacker =
    dataset.playableCards.find(
      (c) => c.faction === 'Kingdom' && (c.loyaltyLevel ?? 0) >= 3 && (c.atk ?? 0) >= 3
    ) ?? getCardOrThrow('KG027');
  const monolithVsL4AtkState: MatchState = {
    ...createInitialMatchState(
      { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
      { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
      'MATCH'
    ),
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
  };
  monolithVsL4AtkState.players.P1 = {
    ...monolithVsL4AtkState.players.P1,
    usesZal: true,
    pendingCostReduction: { amount: 2, filter: 'ANY' },
    deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
    hand: [getCardOrThrow('ZL017')],
  };
  monolithVsL4AtkState.players.P2 = {
    ...monolithVsL4AtkState.players.P2,
    deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
    frontSlots: [makeBoardInstance('opp-l4-kg', l4KgAttacker, 'P2', 'front', 0, false), null, null],
  };
  const monoFrontPick = bot.chooseAction(
    monolithVsL4AtkState,
    getLegalActions(monolithVsL4AtkState, catalog).actions,
    'P1',
    makeTestRng(9440),
    catalog
  );
  assert.equal(monoFrontPick.type, 'PLAY_FROM_HAND');
  if (monoFrontPick.type === 'PLAY_FROM_HAND') {
    assert.equal(
      monoFrontPick.row,
      'front',
      'Expected Zal Monolith to deploy in Front (-1 ATK to L3/L4) against L4 Kingdom attacker!'
    );
  }

  // 5. `Zal Watchtower S (Exh)` reveals opponent hand when `2 - myDeclared <= 0`, and `Acquire` steals the revealed L4 bomb!
  const twoFacZalBase = createInitialMatchState(
    { Kingdom: 2, Sorcerers: 2, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const watchtowerStartState: MatchState = {
    ...twoFacZalBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'S',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...twoFacZalBase.players.P1,
        usesZal: true,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR030')),
        hand: [getCardOrThrow('ZL027'), mp(), mp()],
        backSlots: [makeBoardInstance('wt-s', getCardOrThrow('ZL020'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...twoFacZalBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
        hand: [getCardOrThrow('KG030'), l4KgAttacker],
      },
    },
  };
  const wtPick = bot.chooseAction(
    watchtowerStartState,
    getLegalActions(watchtowerStartState, catalog).actions,
    'P1',
    makeTestRng(9501),
    catalog
  );
  assert.equal(
    wtPick.type,
    'ACTIVATE_BOARD_ABILITY',
    'Expected 2-faction Zal Watchtower (where E deals 0 DMG) to fire S (Exh) to reveal opponent hand!'
  );

  // Acquire steals the revealed L4 bomb over an unrevealed card or facedown MP:
  let acquireRevealCur: MatchState = {
    ...pureZalBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...pureZalBase.players.P1,
        usesZal: true,
        pendingCostReduction: { amount: 1, filter: 'ANY' },
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        hand: [getCardOrThrow('ZL027')],
      },
      P2: {
        ...pureZalBase.players.P2,
        deck: Array.from({ length: 15 }, () => collectorCard),
        hand: [
          mp(),
          { ...collectorCard, revealedInHand: false },
          { ...stolenL3Machine, revealedInHand: true },
        ],
      },
    },
  };
  for (let step = 0; step < 10 && acquireRevealCur.phase === 'G'; step++) {
    const { actor, actions } = getLegalActions(acquireRevealCur, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? bot.chooseAction(acquireRevealCur, actions, 'P1', makeTestRng(9510 + step), catalog)
        : actions[0];
    if (act.type === 'ADVANCE_PHASE') break;
    acquireRevealCur = dispatchMatchAction(acquireRevealCur, act, catalog);
  }
  assert.equal(
    acquireRevealCur.players.P1.hand.some((c) => c.id === stolenL3Machine.id),
    true,
    'Expected Acquire to steal the publicly revealed high-loyalty playmaker over MP / hidden cards!'
  );

  // 6. `Zal Merchant` Two-Mode Activation:
  //    - Mode A: Cheats own non-`(Play)` `Zal Monolith (T+2)` at `-1` avg cost while refusing to skip `(Play)` on `Zal Eraser` / `Subjugate`!
  //    - Mode B: Disrupts a publicly revealed opponent `Subjugate` (`0` remaining cost, `0` DUR spell fizzles without `(Play)`)!
  let merchantModeACur: MatchState = {
    ...pureZalBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...pureZalBase.players.P1,
        usesZal: true,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        hand: [
          getCardOrThrow('ZL011'), // Zal Eraser (beneficial (Play) — MUST NOT skip!)
          getCardOrThrow('ZL017'), // Zal Monolith (T+2, NO (Play) — cheat for 1 discard!)
          { ...stolenL3Machine, originalOwner: 'P2' }, // 1 fodder card for remaining cost
        ],
        frontSlots: [makeBoardInstance('zal-merc', getCardOrThrow('ZL005'), 'P1', 'front', 0, false), null, null],
      },
      P2: {
        ...pureZalBase.players.P2,
        deck: Array.from({ length: 15 }, () => collectorCard),
      },
    },
  };
  for (let step = 0; step < 10 && merchantModeACur.phase === 'G'; step++) {
    const { actor, actions } = getLegalActions(merchantModeACur, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? bot.chooseAction(merchantModeACur, actions, 'P1', makeTestRng(9600 + step), catalog)
        : { type: 'PASS_PRIORITY' as const, player: 'P2' as const };
    if (act.type === 'ADVANCE_PHASE') break;
    merchantModeACur = dispatchMatchAction(merchantModeACur, act, catalog);
  }
  assert.equal(
    [...merchantModeACur.players.P1.frontSlots, ...merchantModeACur.players.P1.backSlots].some(
      (b) => b !== null && b.card.id === 'ZL017'
    ),
    true,
    'Expected Zal Merchant Mode A to cheat non-(Play) Zal Monolith onto board at -1 avg cost!'
  );

  // When holding ONLY beneficial `(Play)` cards (`Subjugate`, `Zal Eraser`) and opponent has 0 revealed cards,
  // Zal Merchant refuses to skip `(Play)` via Merchant!
  const merchantHoldPlayState: MatchState = {
    ...pureZalBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...pureZalBase.players.P1,
        usesZal: true,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        hand: [getCardOrThrow('ZL029')], // only Subjugate
        frontSlots: [makeBoardInstance('zal-merc-2', getCardOrThrow('ZL005'), 'P1', 'front', 0, false), null, null],
      },
      P2: {
        ...pureZalBase.players.P2,
        deck: Array.from({ length: 15 }, () => collectorCard),
      },
    },
  };
  const mercRefusePick = bot.chooseAction(
    merchantHoldPlayState,
    getLegalActions(merchantHoldPlayState, catalog).actions,
    'P1',
    makeTestRng(9620),
    catalog
  );
  assert.notEqual(
    mercRefusePick.type,
    'ACTIVATE_BOARD_ABILITY',
    'Expected Zal Merchant NEVER to cheat own Subjugate without its (Play) effect!'
  );

  // Mode B: Opponent has a revealed `Subjugate (T+1)` (`0` remaining cost after `-1` avg at `T=0`), P1 has empty hand -> Merchant fizzles opponent's Subjugate!
  let merchantModeBCur: MatchState = {
    ...pureZalBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...pureZalBase.players.P1,
        usesZal: true,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        hand: [],
        frontSlots: [makeBoardInstance('zal-merc-b', getCardOrThrow('ZL005'), 'P1', 'front', 0, false), null, null],
      },
      P2: {
        ...pureZalBase.players.P2,
        deck: Array.from({ length: 15 }, () => collectorCard),
        hand: [{ ...getCardOrThrow('ZL029'), originalOwner: 'P2', revealedInHand: true }],
      },
    },
  };
  for (let step = 0; step < 8 && merchantModeBCur.phase === 'G'; step++) {
    const { actor, actions } = getLegalActions(merchantModeBCur, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? bot.chooseAction(merchantModeBCur, actions, 'P1', makeTestRng(9630 + step), catalog)
        : { type: 'PASS_PRIORITY' as const, player: 'P2' as const };
    if (act.type === 'ADVANCE_PHASE') break;
    merchantModeBCur = dispatchMatchAction(merchantModeBCur, act, catalog);
  }
  assert.equal(
    merchantModeBCur.players.P2.hand.length,
    0,
    'Expected Zal Merchant Mode B to strip revealed Subjugate out of P2 hand without its (Play) trigger!'
  );
  assert.equal(
    merchantModeBCur.players.P1.extraDiscardCostUntilStartOf,
    null,
    'Expected Subjugate forced via Zal Merchant NOT to apply its (Play) discard tax to P1!'
  );

  // 7. Patch 1 Reworked `SR015 Lockdown` (`(Hand)` Cancel & Silence) & `SR013 Numb` (`(Exh): Drain 1` tap 3x <=1 HP minions):
  //    - 7a: P2 plays `Collector` onto Reply Chain -> P1 fires `Lockdown (Hand)` and cancels/silences `Collector` (never own Assistant)!
  const srVsMcBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 0, Machines: 4, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  let lockdownReplyState: MatchState = {
    ...srVsMcBase,
    stage: 'ACTIVE',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...srVsMcBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR030')),
        hand: [getCardOrThrow('SR015'), mp(), mp(), mp()],
        frontSlots: [makeBoardInstance('p1-asst', getCardOrThrow('SR001'), 'P1', 'front', 0, false), null, null],
      },
      P2: {
        ...srVsMcBase.players.P2,
        resources: { ...srVsMcBase.players.P2.resources, machineMaterial: 4, machinePower: 4 },
        deck: Array.from({ length: 15 }, () => collectorCard),
        hand: [collectorCard],
      },
    },
  };
  // P2 plays Collector and passes priority -> opens Reply Window for P1!
  lockdownReplyState = dispatchMatchAction(
    lockdownReplyState,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  if (lockdownReplyState.priorityPlayer === 'P2') {
    lockdownReplyState = dispatchMatchAction(
      lockdownReplyState,
      { type: 'PASS_PRIORITY', player: 'P2' },
      catalog
    );
  }
  assert.equal(lockdownReplyState.replyChain.active, true);
  assert.equal(lockdownReplyState.priorityPlayer, 'P1');
  const p1LockdownReplyPick = bot.chooseAction(
    lockdownReplyState,
    getLegalActions(lockdownReplyState, catalog).actions,
    'P1',
    makeTestRng(9701),
    catalog
  );
  assert.equal(
    p1LockdownReplyPick.type,
    'ACTIVATE_HAND_ABILITY',
    `Expected Sorcerers bot to respond to incoming Collector with Lockdown (Hand), got ${p1LockdownReplyPick.type}`
  );
  lockdownReplyState = dispatchMatchAction(lockdownReplyState, p1LockdownReplyPick, catalog);
  for (let step = 0; step < 10 && (lockdownReplyState.replyChain.active || lockdownReplyState.pendingPrompt !== null); step++) {
    const { actor, actions } = getLegalActions(lockdownReplyState, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? bot.chooseAction(lockdownReplyState, actions, 'P1', makeTestRng(9710 + step), catalog)
        : { type: 'PASS_PRIORITY' as const, player: 'P2' as const };
    lockdownReplyState = dispatchMatchAction(lockdownReplyState, act, catalog);
  }
  const silencedCollector = lockdownReplyState.players.P2.backSlots[0];
  assert.equal(
    Boolean(silencedCollector?.effectsDisabled),
    true,
    'Expected incoming Collector to enter silenced (`effectsDisabled: true`) after Lockdown (Hand)!'
  );
  assert.equal(
    Boolean(lockdownReplyState.players.P1.frontSlots[0]?.effectsDisabled),
    false,
    'Expected Lockdown (Hand) NEVER to self-silence own Assistant!'
  );

  //    - 7b: P1 controls `SR013 Numb` on Back with 1 attached MP during P2's Combat phase while P2 has 3 ready 1/1 Drones:
  //      P2 passes/acts or in Reply Window -> P1 fires `Numb (Exh)` and exhausts all 3 enemy 1/1 Drones (leaving own 1/1 Assistant unexhausted)!
  const droneCard: CardDefinition = {
    ...collectorCard,
    name: 'Drone',
    type: 'Minion',
    atk: 1,
    hp: 1,
    dur: null,
    effects: '',
    faceState: 'DRONE',
  };
  const numbInst = {
    ...makeBoardInstance('p1-numb', getCardOrThrow('SR013'), 'P1', 'back', 0, false),
    attachedMp: [mp()],
  };
  let numbReplyState: MatchState = {
    ...srVsMcBase,
    stage: 'ACTIVE',
    activePlayer: 'P2',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    replyChain: {
      ...srVsMcBase.replyChain,
      active: true,
      items: [
        {
          id: 'dummy-opp-stack',
          kind: 'ACTIVATE_FACTION_RULE',
          actor: 'P2',
          ruleId: 'MACHINES_G_EXHAUST_FOR_POWER',
          label: 'Machines G',
          spd: 0,
        },
      ],
    },
    players: {
      P1: {
        ...srVsMcBase.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('SR030')),
        hand: [mp(), mp(), mp()],
        frontSlots: [makeBoardInstance('p1-asst-n', getCardOrThrow('SR001'), 'P1', 'front', 0, false), null, null],
        backSlots: [numbInst, null, null],
      },
      P2: {
        ...srVsMcBase.players.P2,
        deck: Array.from({ length: 15 }, () => collectorCard),
        frontSlots: [
          makeBoardInstance('p2-dr-0', droneCard, 'P2', 'front', 0, false),
          makeBoardInstance('p2-dr-1', droneCard, 'P2', 'front', 1, false),
          makeBoardInstance('p2-dr-2', droneCard, 'P2', 'front', 2, false),
        ],
      },
    },
  };
  const numbReplyPick = bot.chooseAction(
    numbReplyState,
    getLegalActions(numbReplyState, catalog).actions,
    'P1',
    makeTestRng(9750),
    catalog
  );
  assert.equal(
    numbReplyPick.type,
    'ACTIVATE_BOARD_ABILITY',
    `Expected Sorcerers bot to fire Numb (Exh) against 3 ready 1/1 enemy Drones, got ${numbReplyPick.type}`
  );
  numbReplyState = dispatchMatchAction(numbReplyState, numbReplyPick, catalog);
  for (let step = 0; step < 12 && (numbReplyState.replyChain.active || numbReplyState.pendingPrompt !== null); step++) {
    const { actor, actions } = getLegalActions(numbReplyState, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? bot.chooseAction(numbReplyState, actions, 'P1', makeTestRng(9760 + step), catalog)
        : actions.find((a) => a.type === 'PASS_PRIORITY') ?? actions[0];
    numbReplyState = dispatchMatchAction(numbReplyState, act, catalog);
  }
  const tappedEnemyDrones = numbReplyState.players.P2.frontSlots.filter(
    (b) => b !== null && b.exhausted
  ).length;
  assert.equal(
    tappedEnemyDrones,
    3,
    `Expected Numb (Exh) to exhaust all 3 enemy 1/1 Drones, got ${tappedEnemyDrones}`
  );
  assert.equal(
    Boolean(numbReplyState.players.P1.frontSlots[0]?.exhausted),
    false,
    'Expected Numb (Exh) NEVER to tap own friendly 1/1 Assistant!'
  );
});

test('Balance Patch 2 Zal Full-Faction Overhaul Coaching: Chimera sequencing/anti-replace/Past sniper, Purity Turn-1 Hand reveal + 2/2 off-Loyalty tokens + LR0 Kingdom guard, Manipulate Gain vs Force, Monument burn, Stall/Acquire/Outlaw 1-discard, Monolith Front vs Drones, Teleporter stranding, Merchant Future face & Mirror tutor', () => {
  const dataset = createSeedDataset();
  const catalog = new Map(dataset.playableCards.map((c) => [c.id, c]));
  const getCardOrThrow = (id: string): CardDefinition => {
    const c = catalog.get(id);
    assert.ok(c, `Missing card ${id}`);
    return c!;
  };
  const bot = createHybridBot({ genome: CHAMPION_GENOME });

  const resolveBotTurnStep = (st: MatchState, seedBase: number): MatchState => {
    let cur = st;
    for (
      let step = 0;
      step < 14 && (cur.replyChain.active || cur.pendingPrompt !== null);
      step++
    ) {
      const { actor, actions } = getLegalActions(cur, catalog);
      if (!actor || actions.length === 0) break;
      const act =
        actor === 'P1'
          ? bot.chooseAction(cur, actions, 'P1', makeTestRng(seedBase + step), catalog)
          : actions.find((a) => a.type === 'PASS_PRIORITY') ?? actions[0];
      cur = dispatchMatchAction(cur, act, catalog);
    }
    return cur;
  };

  // 1a. Experiment: Chimera (`ZL002`) sequences affordable distinct-faction allies BEFORE Chimera so X=3!
  const zeroBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const chimeraCard = getCardOrThrow('ZL002');
  const ineptL0: CardDefinition = { ...getCardOrThrow('SR030'), l0Override: true };
  const peasantL0: CardDefinition = { ...getCardOrThrow('KG030'), l0Override: true };
  let chimeraSeqState: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        hand: [chimeraCard, ineptL0, peasantL0],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
      },
      P2: {
        ...zeroBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const firstSeqPick = bot.chooseAction(
    chimeraSeqState,
    getLegalActions(chimeraSeqState, catalog).actions,
    'P1',
    makeTestRng(9801),
    catalog
  );
  assert.equal(firstSeqPick.type, 'PLAY_FROM_HAND');
  if (firstSeqPick.type === 'PLAY_FROM_HAND') {
    assert.notEqual(
      chimeraSeqState.players.P1.hand[firstSeqPick.handIndex]?.id,
      'ZL002',
      'Expected bot to play a 0-cost distinct-faction ally BEFORE Experiment: Chimera!'
    );
  }
  for (let plays = 0; plays < 4 && chimeraSeqState.phase === 'G'; plays++) {
    const { actions } = getLegalActions(chimeraSeqState, catalog);
    const pick = bot.chooseAction(chimeraSeqState, actions, 'P1', makeTestRng(9810 + plays), catalog);
    if (pick.type === 'ADVANCE_PHASE') break;
    chimeraSeqState = resolveBotTurnStep(dispatchMatchAction(chimeraSeqState, pick, catalog), 9820 + plays * 20);
  }
  const boardChimera = [
    ...chimeraSeqState.players.P1.frontSlots,
    ...chimeraSeqState.players.P1.backSlots,
  ].find((b) => b !== null && b.card.id === 'ZL002');
  assert.ok(boardChimera, 'Expected Experiment: Chimera to enter the board after sequencing allies');
  assert.equal(
    boardChimera?.currentAtk,
    3,
    `Expected Experiment: Chimera to enter as 3/3/3/3 after sequencing 2 distinct allies, got ${boardChimera?.currentAtk}`
  );

  // 1b. Anti-self-replace: holding a 2nd Unique Chimera with a healthy 3/3 Chimera on board (`xNow=3 < 3+2`) -> ADVANCE_PHASE!
  const dupChimeraState: MatchState = {
    ...chimeraSeqState,
    players: {
      ...chimeraSeqState.players,
      P1: {
        ...chimeraSeqState.players.P1,
        hand: [chimeraCard],
      },
    },
  };
  const dupPick = bot.chooseAction(
    dupChimeraState,
    getLegalActions(dupChimeraState, catalog).actions.filter(
      (a) => a.type === 'PLAY_FROM_HAND' || a.type === 'ADVANCE_PHASE'
    ),
    'P1',
    makeTestRng(9845),
    catalog
  );
  assert.equal(
    dupPick.type,
    'ADVANCE_PHASE',
    'Expected bot NOT to overwrite a healthy 3/3 Experiment: Chimera with a duplicate 3/3 Chimera!'
  );

  // 1c. Chronites [L2] Past Sniper: deploys >= 2/2 Experiment: Chimera into Back (`Past`) behind Front cover!
  const cn2Base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 2 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const cnPastState: MatchState = {
    ...cn2Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...cn2Base.players.P1,
        usesZal: true,
        hand: [chimeraCard],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        frontSlots: [makeBoardInstance('cn-cov', ineptL0, 'P1', 'front', 0, false), null, null],
        backSlots: [makeBoardInstance('cn-ally', peasantL0, 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...cn2Base.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const cnChimeraPick = bot.chooseAction(
    cnPastState,
    getLegalActions(cnPastState, catalog).actions.filter(
      (a) => a.type === 'PLAY_FROM_HAND' || a.type === 'ADVANCE_PHASE'
    ),
    'P1',
    makeTestRng(9855),
    catalog
  );
  assert.equal(cnChimeraPick.type, 'PLAY_FROM_HAND');
  if (cnChimeraPick.type === 'PLAY_FROM_HAND') {
    assert.equal(
      cnChimeraPick.row,
      'back',
      `Expected Chronites [L2] with Front cover to deploy Chimera into Back (Past), got ${cnChimeraPick.row}`
    );
  }

  // 2a. Experiment: Purity (`ZL003`) Mulligan keep + Turn-1 `Start (S)` `(Hand)` reveal ahead of `ADVANCE_PHASE`!
  const purityCard = getCardOrThrow('ZL003');
  const voidL1Mc: CardDefinition = {
    ...getCardOrThrow('MC003'),
    faceState: 'VOID',
    originalFace: getCardOrThrow('MC003'),
  };
  const voidL1Kg: CardDefinition = {
    ...getCardOrThrow('KG028'),
    faceState: 'VOID',
    originalFace: getCardOrThrow('KG028'),
  };
  const purityMullState: MatchState = {
    ...zeroBase,
    stage: 'MULLIGAN',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        hand: [purityCard, voidL1Mc, voidL1Kg, getCardOrThrow('ZL023'), getCardOrThrow('ZL026')],
        deck: Array.from({ length: 20 }, () => voidL1Mc),
      },
      P2: {
        ...zeroBase.players.P2,
        deck: Array.from({ length: 20 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const mullPick = bot.chooseAction(
    purityMullState,
    getLegalActions(purityMullState, catalog).actions,
    'P1',
    makeTestRng(9860),
    catalog
  );
  assert.equal(mullPick.type, 'SUBMIT_MULLIGAN');
  if (mullPick.type === 'SUBMIT_MULLIGAN') {
    assert.equal(
      mullPick.handIndices.includes(0),
      false,
      'Expected Mulligan to ALWAYS keep Experiment: Purity (index 0) in a 0-Loyalty Void shell!'
    );
  }

  let purityStartState: MatchState = {
    ...purityMullState,
    stage: 'ACTIVE',
    phase: 'S',
    turnNumber: 1,
  };
  const t1StartPick = bot.chooseAction(
    purityStartState,
    getLegalActions(purityStartState, catalog).actions,
    'P1',
    makeTestRng(9865),
    catalog
  );
  assert.equal(
    t1StartPick.type,
    'ACTIVATE_HAND_ABILITY',
    `Expected Purity bot to fire zl003-hand-purity immediately in Turn-1 Start phase, got ${t1StartPick.type}`
  );
  purityStartState = resolveBotTurnStep(dispatchMatchAction(purityStartState, t1StartPick, catalog), 9870);
  assert.equal(
    purityStartState.players.P1.hand[1]?.l0Override,
    true,
    'Expected Turn-1 Purity (Hand) reveal to restore L1 Void cards to l0Override: true!'
  );

  // 2b. Acquire-stolen L1 off-faction card played as a free 2/2 Purity Token in 0-Loyalty Purity shell!
  const stolenL1Card: CardDefinition = { ...getCardOrThrow('KG028'), originalOwner: 'P2' };
  let stolenPurityState: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        hand: [stolenL1Card],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [
          {
            ...makeBoardInstance('pur-active', purityCard, 'P1', 'back', 0, false),
            customFlags: { grantsPurityTokenPlay: true },
          },
          null,
          null,
        ],
      },
      P2: {
        ...zeroBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const stolenLegal = getLegalActions(stolenPurityState, catalog).actions;
  assert.equal(
    stolenLegal.some((a) => a.type === 'PLAY_FROM_HAND' && Boolean(a.asPurityToken)),
    true,
    'Expected getLegalActions to expose asPurityToken=true for Acquire-stolen L1 cards lacking effective Loyalty!'
  );
  const stolenPlayPick = bot.chooseAction(
    stolenPurityState,
    stolenLegal,
    'P1',
    makeTestRng(9880),
    catalog
  );
  assert.equal(stolenPlayPick.type, 'PLAY_FROM_HAND');
  stolenPurityState = resolveBotTurnStep(dispatchMatchAction(stolenPurityState, stolenPlayPick, catalog), 9885);
  const purityTokenFront = stolenPurityState.players.P1.frontSlots.find((b) => b !== null);
  assert.equal(
    purityTokenFront?.currentAtk,
    2,
    `Expected 0-Loyalty Purity shell to deploy stolen L1 card as a 2/2 Front Purity Token, got ${purityTokenFront?.currentAtk}`
  );

  // 2c. Non-Kingdom `<= L1` Purity/Chimera shell with LR0 Kingdom unlocked NEVER pitches live LV1 cards to KINGDOM_E_DISCARD_LEVEL!
  const lr0KgCard: CardDefinition = { ...getCardOrThrow('KG028'), l0Override: true };
  const purityEndNoPitch: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'E',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        resources: { ...zeroBase.players.P1.resources, kingdomLv: 1 },
        hand: [lr0KgCard, getCardOrThrow('ZL004'), getCardOrThrow('ZL023')],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
      },
      P2: {
        ...zeroBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const endKgActs = getLegalActions(purityEndNoPitch, catalog).actions;
  assert.equal(
    endKgActs.some((a) => a.type === 'ACTIVATE_FACTION_RULE' && a.ruleId === 'KINGDOM_E_DISCARD_LEVEL'),
    true,
    'Sanity check: KINGDOM_E_DISCARD_LEVEL is legally unlocked via LR0 l0Override Kingdom card'
  );
  const endKgPick = bot.chooseAction(purityEndNoPitch, endKgActs, 'P1', makeTestRng(9895), catalog);
  assert.equal(
    endKgPick.type,
    'ADVANCE_PHASE',
    `Expected 0-Kingdom Purity deck with no higher-LV Kingdom cards NOT to burn cards on KINGDOM_E_DISCARD_LEVEL, got ${endKgPick.type}`
  );

  // 3. Manipulate (`ZL030`) Gain mode (`zl030-e-gain-exh`) borrows Chronites [L2] against Chronites:4 opponent!
  const vsCn4Base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 4 },
    'MATCH'
  );
  let manipGainState: MatchState = {
    ...vsCn4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'E',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...vsCn4Base.players.P1,
        usesZal: true,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [makeBoardInstance('zl-m-gain', getCardOrThrow('ZL030'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...vsCn4Base.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
      },
    },
  };
  const manipGainPick = bot.chooseAction(
    manipGainState,
    getLegalActions(manipGainState, catalog).actions,
    'P1',
    makeTestRng(9905),
    catalog
  );
  assert.equal(manipGainPick.type, 'ACTIVATE_BOARD_ABILITY');
  manipGainState = resolveBotTurnStep(dispatchMatchAction(manipGainState, manipGainPick, catalog), 9910);
  assert.equal(
    (manipGainState.players.P1.grantedFactionRules ?? []).some(
      (g) => g.faction === 'Chronites' && g.minTier === 2
    ),
    true,
    'Expected Manipulate Gain E (Exh) vs Chronites [L4] to borrow Chronites [L2]!'
  );
  assert.equal(
    manipGainState.players.P2.forcedOpponentRuleActivation,
    null,
    'Expected Manipulate NEVER to force CHRONITES_C_PAST_ATTACK!'
  );

  // 4. Zal Monument (`ZL016`) modal C (Exh): chooses `Discard 1 -> Deal 1 damage to a player` for lethal (and NEVER shoots own minion)!
  let monumentState: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 5,
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        hand: [getCardOrThrow('ZL004')],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        frontSlots: [makeBoardInstance('own-ally', getCardOrThrow('SR001'), 'P1', 'front', 0, true), null, null],
        backSlots: [makeBoardInstance('zl-monu', getCardOrThrow('ZL016'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...zeroBase.players.P2,
        life: 1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const monuPick = bot.chooseAction(
    monumentState,
    getLegalActions(monumentState, catalog).actions,
    'P1',
    makeTestRng(9920),
    catalog
  );
  assert.equal(monuPick.type, 'ACTIVATE_BOARD_ABILITY');
  monumentState = resolveBotTurnStep(dispatchMatchAction(monumentState, monuPick, catalog), 9925);
  assert.equal(
    monumentState.players.P2.life,
    0,
    `Expected Zal Monument C (Exh) to discard 1 and deal 1 lethal damage to P2, got P2 life=${monumentState.players.P2.life}`
  );

  // 5. Stall (`ZL026`) D (Auto) destroys itself vs 0-ATK board; Acquire (`ZL027`) D (Use) 1-discard steals; Outlaw (`ZL028`) R (Exh) suppresses Machines L3 but skips Kingdom!
  let stallAutoState: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'D',
    turnNumber: 3,
    fastSim: true,
    pendingPrompt: {
      kind: 'CHOOSE_OPTION',
      player: 'P1',
      title: 'Stall D (Auto) — Discard 2 or Destroy Stall',
      description: 'Discard 2 cards to trigger Stall (Play) effects, or destroy Stall instead.',
      options: [
        {
          label: 'Discard 2 → Trigger Stall (Play)',
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL026_D_PAY_DISCARD' }],
        },
        {
          label: 'Destroy Stall',
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL026_D_DESTROY_SELF' }],
        },
      ],
      remainingOps: [],
      context: {
        actor: 'P1',
        sourceCard: getCardOrThrow('ZL026'),
        sourceInstanceId: 'zl-stall-d',
      },
    },
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        hand: [getCardOrThrow('ZL004'), getCardOrThrow('ZL023'), getCardOrThrow('ZL027')],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [makeBoardInstance('zl-stall-d', getCardOrThrow('ZL026'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...zeroBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const stallOptPick = bot.chooseAction(
    stallAutoState,
    getLegalActions(stallAutoState, catalog).actions,
    'P1',
    makeTestRng(9935),
    catalog
  );
  assert.equal(stallOptPick.type, 'RESOLVE_EFFECT_PROMPT');
  if (stallOptPick.type === 'RESOLVE_EFFECT_PROMPT') {
    assert.equal(
      stallOptPick.selectedOptionIndex,
      1,
      'Expected Stall D (Auto) against 0-ATK enemy board to choose Destroy Stall (option 1) rather than burning 2 cards!'
    );
  }

  let acquireUseState: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'D',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        hand: [stolenL1Card],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [makeBoardInstance('zl-acq', getCardOrThrow('ZL027'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...zeroBase.players.P2,
        hand: [getCardOrThrow('KG027'), getCardOrThrow('KG027')],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const acqUsePick = bot.chooseAction(
    acquireUseState,
    getLegalActions(acquireUseState, catalog).actions,
    'P1',
    makeTestRng(9940),
    catalog
  );
  assert.equal(
    acqUsePick.type,
    'ACTIVATE_BOARD_ABILITY',
    `Expected Acquire D (Use) 1-discard to recycle unplayable stolen off-faction card, got ${acqUsePick.type}`
  );

  const vsMc4Base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 0, Machines: 4, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  let outlawRMcState: MatchState = {
    ...vsMc4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'R',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...vsMc4Base.players.P1,
        usesZal: true,
        hand: [getCardOrThrow('ZL004'), getCardOrThrow('ZL023')],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [
          {
            ...makeBoardInstance('zl-out-mc', getCardOrThrow('ZL028'), 'P1', 'back', 0, false),
            customStringFlags: { outlawFaction: 'Machines' },
          },
          null,
          null,
        ],
      },
      P2: {
        ...vsMc4Base.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('MC001')),
      },
    },
  };
  for (let step = 0; step < 6 && outlawRMcState.phase === 'R'; step++) {
    const { actions } = getLegalActions(outlawRMcState, catalog);
    const pick = bot.chooseAction(outlawRMcState, actions, 'P1', makeTestRng(9945 + step), catalog);
    if (pick.type === 'ADVANCE_PHASE') break;
    outlawRMcState = resolveBotTurnStep(dispatchMatchAction(outlawRMcState, pick, catalog), 9950 + step * 10);
  }
  assert.equal(
    (outlawRMcState.players.P2.suppressedFactionTiers ?? []).some(
      (s) => s.faction === 'Machines' && s.tier === 3
    ),
    true,
    'Expected Outlaw R (Exh) to suppress opponent Machines L3 before leaving Regroup phase!'
  );

  const outlawRKgState: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'R',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        hand: [getCardOrThrow('ZL004'), getCardOrThrow('ZL023')],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [
          {
            ...makeBoardInstance('zl-out-kg', getCardOrThrow('ZL028'), 'P1', 'back', 0, false),
            customStringFlags: { outlawFaction: 'Kingdom' },
          },
          null,
          null,
        ],
      },
      P2: {
        ...zeroBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const outlawRKgPick = bot.chooseAction(
    outlawRKgState,
    getLegalActions(outlawRKgState, catalog).actions.filter(
      (a) => a.type === 'ACTIVATE_BOARD_ABILITY' || a.type === 'ADVANCE_PHASE'
    ),
    'P1',
    makeTestRng(9955),
    catalog
  );
  assert.equal(
    outlawRKgPick.type,
    'ADVANCE_PHASE',
    'Expected Outlaw R (Exh) NEVER to burn a card suppressing Kingdom L3!'
  );

  // 6. Zal Monolith (`ZL017`) Front `-1 ATK` non-Zal deploys to Front against 1/1 Machine Drones!
  const droneFace: CardDefinition = { ...getCardOrThrow('MC001'), faceState: 'DRONE', atk: 1, hp: 1 };
  const monolithVsDrones: MatchState = {
    ...vsMc4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...vsMc4Base.players.P1,
        usesZal: true,
        hand: [getCardOrThrow('ZL017'), getCardOrThrow('ZL004'), getCardOrThrow('ZL023')],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
      },
      P2: {
        ...vsMc4Base.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('MC001')),
        frontSlots: [
          makeBoardInstance('mc-dr0', droneFace, 'P2', 'front', 0, false),
          makeBoardInstance('mc-dr1', droneFace, 'P2', 'front', 1, false),
          null,
        ],
      },
    },
  };
  const monoDronePick = bot.chooseAction(
    monolithVsDrones,
    getLegalActions(monolithVsDrones, catalog).actions.filter(
      (a) => (a.type === 'PLAY_FROM_HAND' && a.handIndex === 0) || a.type === 'ADVANCE_PHASE'
    ),
    'P1',
    makeTestRng(9960),
    catalog
  );
  assert.equal(monoDronePick.type, 'PLAY_FROM_HAND');
  if (monoDronePick.type === 'PLAY_FROM_HAND') {
    assert.equal(
      monoDronePick.row,
      'front',
      `Expected Patch 2 Zal Monolith to deploy in Front vs 1/1 Machine Drones to blank them to 0 ATK, got ${monoDronePick.row}`
    );
  }

  // 7. Zal Teleporter (`ZL021`) E (Exh) strands enemy Front-only attacker into empty enemy Back slot!
  const frontOnlyEnemy =
    dataset.playableCards.find(
      (c) =>
        c.faction === 'Kingdom' &&
        c.region === 'Front' &&
        (c.atk ?? 0) >= 3 &&
        (c.hp ?? 0) >= 2
    ) ?? getCardOrThrow('KG027');
  let teleporterState: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'E',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [makeBoardInstance('zl-tp', getCardOrThrow('ZL021'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...zeroBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
        frontSlots: [makeBoardInstance('enemy-front-atk', frontOnlyEnemy, 'P2', 'front', 0, false), null, null],
        backSlots: [null, null, null],
      },
    },
  };
  const tpPick = bot.chooseAction(
    teleporterState,
    getLegalActions(teleporterState, catalog).actions,
    'P1',
    makeTestRng(9965),
    catalog
  );
  assert.equal(
    tpPick.type,
    'ACTIVATE_BOARD_ABILITY',
    `Expected Zal Teleporter E (Exh) to strand enemy Front-only attacker into Back, got ${tpPick.type}`
  );
  teleporterState = resolveBotTurnStep(dispatchMatchAction(teleporterState, tpPick, catalog), 9970);
  assert.equal(
    teleporterState.players.P2.backSlots.some((b) => b?.instanceId === 'enemy-front-atk'),
    true,
    'Expected enemy Front-only attacker to be stranded in P2 Back row by Zal Teleporter!'
  );

  // 8a. Zal Merchant (`ZL005`) + Chronites [L2] cheats 1CN Future face (`CN040 Anomaly β` 2/2) onto Front for 0CN FREE!
  const cnFutureBossPair = getCardOrThrow('CN039');
  assert.ok(cnFutureBossPair.linkedCardId, 'Expected CN039 Anomaly α to link to CN040 Anomaly β');
  const expectedFutureId = cnFutureBossPair.linkedCardId!;
  let merchantCnState: MatchState = {
    ...cn2Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...cn2Base.players.P1,
        usesZal: true,
        resources: { ...cn2Base.players.P1.resources, chroniteCn: 0 },
        hand: [cnFutureBossPair],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [makeBoardInstance('zl-merch-cn', getCardOrThrow('ZL005'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...cn2Base.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const merchCnPick = bot.chooseAction(
    merchantCnState,
    getLegalActions(merchantCnState, catalog).actions,
    'P1',
    makeTestRng(9975),
    catalog
  );
  assert.equal(
    merchCnPick.type,
    'ACTIVATE_BOARD_ABILITY',
    `Expected Zal Merchant + Chronites [L2] to fire G/R (Use) for Future boss cheat, got ${merchCnPick.type}`
  );
  merchantCnState = resolveBotTurnStep(dispatchMatchAction(merchantCnState, merchCnPick, catalog), 9980);
  const cheatedFuture = [
    ...merchantCnState.players.P1.frontSlots,
    ...merchantCnState.players.P1.backSlots,
  ].find((b) => b?.card.id === expectedFutureId);
  assert.ok(
    cheatedFuture,
    `Expected Zal Merchant + Chronites [L2] to deploy Future face (${expectedFutureId}) onto the board!`
  );

  // 8b. Connected Combatant (`AR020`) tutors & free-plays Experiment: Mirror (`ZL001`) to copy active Zal Generator (`ZL018`)!
  const ar3Base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 3, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  let mirrorTutorState: MatchState = {
    ...ar3Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...ar3Base.players.P1,
        usesZal: true,
        resources: { ...ar3Base.players.P1.resources, arenaCheers: 4 },
        hand: [getCardOrThrow('AR020')],
        deck: [
          getCardOrThrow('AR020'),
          getCardOrThrow('ZL001'),
          ...Array.from({ length: 10 }, () => getCardOrThrow('ZL004')),
        ],
        backSlots: [makeBoardInstance('zl-bar', getCardOrThrow('ZL018'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...ar3Base.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const playConnPick = bot.chooseAction(
    mirrorTutorState,
    getLegalActions(mirrorTutorState, catalog).actions.filter(
      (a) => a.type === 'PLAY_FROM_HAND' || a.type === 'ADVANCE_PHASE'
    ),
    'P1',
    makeTestRng(9985),
    catalog
  );
  assert.equal(playConnPick.type, 'PLAY_FROM_HAND');
  mirrorTutorState = resolveBotTurnStep(dispatchMatchAction(mirrorTutorState, playConnPick, catalog), 9990);
  const tutoredMirror = [
    ...mirrorTutorState.players.P1.frontSlots,
    ...mirrorTutorState.players.P1.backSlots,
  ].find((b) => b?.card.id === 'ZL001');
  assert.ok(tutoredMirror, 'Expected Connected Combatant to tutor & free-play Experiment: Mirror (ZL001) over duplicate Connected Combatant!');
  assert.equal(
    tutoredMirror?.copiedEffectCard?.id,
    'ZL018',
    `Expected Experiment: Mirror to copy active Zal Barracks (ZL018), got ${tutoredMirror?.copiedEffectCard?.id}`
  );
});

test('Balance Patch 2 Round 2 Zal Replay Autopsy Coaching: Merchant anti-pitch + Lonely Visage/opponent Noble cheat, Zal Arena natural-first + enemy-vs-enemy + anti-0-ATK self-duel, Monument G-loot gate + anti-0-ATK Drone ping, Kingdom Keep/Noble protection, Arena Crowd absorb protection, and Tax Collector/Zal Cell DUR preservation', () => {
  const dataset = createSeedDataset();
  const catalog = new Map(dataset.playableCards.map((c) => [c.id, c]));
  const getCardOrThrow = (id: string): CardDefinition => {
    const c = catalog.get(id);
    assert.ok(c, `Missing card ${id}`);
    return c!;
  };
  const findByNameOrThrow = (name: string): CardDefinition => {
    const c = dataset.playableCards.find((x) => x.name.toLowerCase() === name.toLowerCase());
    assert.ok(c, `Missing card named "${name}"`);
    return c!;
  };
  const bot = createHybridBot({ genome: CHAMPION_GENOME });

  const resolveBotSteps = (st: MatchState, seedBase: number): MatchState => {
    let cur = st;
    for (
      let step = 0;
      step < 14 && (cur.replyChain.active || cur.pendingPrompt !== null);
      step++
    ) {
      const { actor, actions } = getLegalActions(cur, catalog);
      if (!actor || actions.length === 0) break;
      const act =
        actor === 'P1'
          ? bot.chooseAction(cur, actions, 'P1', makeTestRng(seedBase + step), catalog)
          : actions.find((a) => a.type === 'PASS_PRIORITY') ?? actions[0];
      cur = dispatchMatchAction(cur, act, catalog);
    }
    return cur;
  };

  const zeroBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );

  // 1a. Zal Merchant Anti-Pitch: paying 1 discard cost for Materialize (`T` in 1-faction shell) NEVER pitches sole Zal Merchant!
  const oneFacBase = createInitialMatchState(
    { Kingdom: 1, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  let merchantKeepState: MatchState = {
    ...oneFacBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 1,
    fastSim: true,
    players: {
      P1: {
        ...oneFacBase.players.P1,
        usesZal: true,
        hand: [
          getCardOrThrow('ZL022'), // Materialize (cost T = 1 discard)
          getCardOrThrow('ZL005'), // Sole Zal Merchant — MUST NOT pitch!
          getCardOrThrow('ZL004'), // Zal Guard dup 1
          getCardOrThrow('ZL004'), // Zal Guard dup 2
        ],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
      },
      P2: {
        ...oneFacBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const playMatAct = getLegalActions(merchantKeepState, catalog).actions.find(
    (a) => a.type === 'PLAY_FROM_HAND' && a.handIndex === 0
  );
  assert.ok(playMatAct, 'Expected Materialize PLAY_FROM_HAND to be legal');
  merchantKeepState = resolveBotSteps(
    dispatchMatchAction(merchantKeepState, playMatAct!, catalog),
    10100
  );
  assert.equal(
    merchantKeepState.players.P1.hand.some((c) => c.id === 'ZL005'),
    true,
    'Expected sole Zal Merchant (ZL005) to be preserved in hand instead of pitched to Materialize T cost!'
  );

  // 1b. Zal Merchant Mode A (`Lonely Visage` 1B -> 0 free 2/5) & Mode B (revealed opponent `Zal Noble` bricked as 0/2)!
  const lonelyVisage = findByNameOrThrow('Lonely Visage');
  let merchantVisageState: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        hand: [lonelyVisage],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [makeBoardInstance('zm-vis', getCardOrThrow('ZL005'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...zeroBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const visagePick = bot.chooseAction(
    merchantVisageState,
    getLegalActions(merchantVisageState, catalog).actions,
    'P1',
    makeTestRng(10120),
    catalog
  );
  assert.equal(
    visagePick.type,
    'ACTIVATE_BOARD_ABILITY',
    `Expected Zal Merchant to cheat 1B Lonely Visage onto Front for 0 Boos, got ${visagePick.type}`
  );
  merchantVisageState = resolveBotSteps(
    dispatchMatchAction(merchantVisageState, visagePick, catalog),
    10125
  );
  assert.equal(
    merchantVisageState.players.P1.frontSlots.some((b) => b?.card.id === lonelyVisage.id),
    true,
    'Expected Lonely Visage (2/5) to enter Front for free via Zal Merchant!'
  );

  let merchantBrickNobleState: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'R',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        hand: [],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [makeBoardInstance('zm-nob', getCardOrThrow('ZL005'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...zeroBase.players.P2,
        usesZal: true,
        hand: [{ ...getCardOrThrow('ZL010'), revealedInHand: true, originalOwner: 'P2' }],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
      },
    },
  };
  const brickNoblePick = bot.chooseAction(
    merchantBrickNobleState,
    getLegalActions(merchantBrickNobleState, catalog).actions,
    'P1',
    makeTestRng(10140),
    catalog
  );
  assert.equal(
    brickNoblePick.type,
    'ACTIVATE_BOARD_ABILITY',
    `Expected Zal Merchant in Regroup to force-play opponent's revealed Zal Noble without (Play) +3 ATK, got ${brickNoblePick.type}`
  );
  merchantBrickNobleState = resolveBotSteps(
    dispatchMatchAction(merchantBrickNobleState, brickNoblePick, catalog),
    10145
  );
  const brickedOppNoble = [
    ...merchantBrickNobleState.players.P2.frontSlots,
    ...merchantBrickNobleState.players.P2.backSlots,
  ].find((b) => b?.card.id === 'ZL010');
  assert.equal(
    brickedOppNoble?.currentAtk,
    0,
    `Expected force-played opponent Zal Noble to enter as a 0-ATK brick, got ${brickedOppNoble?.currentAtk}`
  );

  // 2a. Zal Arena (`ZL019`) REFUSES to self-duel its 0/5 body into 0/6 Rotting Refuse!
  const rottingRefuse = findByNameOrThrow('Rotting Refuse');
  const arenaVsRefuseState: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [makeBoardInstance('za-self', getCardOrThrow('ZL019'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...zeroBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        frontSlots: [makeBoardInstance('enemy-refuse', rottingRefuse, 'P2', 'front', 0, true), null, null],
      },
    },
  };
  const arenaVsRefusePick = bot.chooseAction(
    arenaVsRefuseState,
    getLegalActions(arenaVsRefuseState, catalog).actions,
    'P1',
    makeTestRng(10160),
    catalog
  );
  assert.equal(
    arenaVsRefusePick.type,
    'ADVANCE_PHASE',
    'Expected Zal Arena NEVER to waste C (Exh) ramming its 0/5 body into 0/6 Rotting Refuse!'
  );

  // 2b. Zal Arena sequences natural >=2 ATK attack FIRST, then unexhausts our 3/5 Zal Noble for a 2nd strike!
  const nobleFighter = {
    ...makeBoardInstance('own-zl-noble', getCardOrThrow('ZL010'), 'P1', 'front', 0, false),
    currentAtk: 3,
    currentHp: 5,
    maxHp: 5,
  };
  const arenaNatFirstState: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        frontSlots: [nobleFighter, null, null],
        backSlots: [makeBoardInstance('za-seq', getCardOrThrow('ZL019'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...zeroBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
        frontSlots: [makeBoardInstance('e- wall', rottingRefuse, 'P2', 'front', 0, false), null, null],
      },
    },
  };
  const firstCombatPick = bot.chooseAction(
    arenaNatFirstState,
    getLegalActions(arenaNatFirstState, catalog).actions,
    'P1',
    makeTestRng(10175),
    catalog
  );
  assert.equal(
    firstCombatPick.type,
    'DECLARE_ATTACK',
    `Expected 3/5 Zal Noble to swing naturally FIRST before tapping Zal Arena to unexhaust, got ${firstCombatPick.type}`
  );

  // 2c. Zal Arena Enemy-vs-Enemy Pit Brawl (`[enemyA, enemyB]`): forces two enemy attackers to kill-bounce each other!
  const enemy32Card =
    dataset.playableCards.find(
      (c) =>
        c.faction === 'Kingdom' &&
        (c.atk ?? 0) >= 3 &&
        (c.hp ?? 0) <= 3 &&
        !(c.effects ?? '').toLowerCase().includes('(play)')
    ) ?? getCardOrThrow('KG027');
  let arenaEnemyBrawlState: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [makeBoardInstance('za-brawl', getCardOrThrow('ZL019'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...zeroBase.players.P2,
        deck: Array.from({ length: 15 }, () => enemy32Card),
        frontSlots: [
          makeBoardInstance('en-a', enemy32Card, 'P2', 'front', 0, false),
          makeBoardInstance('en-b', enemy32Card, 'P2', 'front', 1, false),
          null,
        ],
      },
    },
  };
  const brawlPick = bot.chooseAction(
    arenaEnemyBrawlState,
    getLegalActions(arenaEnemyBrawlState, catalog).actions,
    'P1',
    makeTestRng(10190),
    catalog
  );
  assert.equal(
    brawlPick.type,
    'ACTIVATE_BOARD_ABILITY',
    `Expected Zal Arena to pit two enemy 3/2 attackers against each other, got ${brawlPick.type}`
  );
  arenaEnemyBrawlState = resolveBotSteps(
    dispatchMatchAction(arenaEnemyBrawlState, brawlPick, catalog),
    10195
  );
  assert.equal(
    arenaEnemyBrawlState.players.P1.backSlots[0]?.currentHp,
    5,
    'Expected Zal Arena to take 0 recoil damage by pitting enemyA vs enemyB!'
  );
  assert.equal(
    arenaEnemyBrawlState.players.P2.frontSlots.filter(Boolean).length,
    0,
    'Expected both enemy 3/2 attackers to kill-bounce each other in the pit!'
  );

  // 3a & 4. Zal Monument G (Exh) Loot Gate + High-LV Kingdom Keep/Noble Protection:
  const kg3Base = createInitialMatchState(
    { Kingdom: 3, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const keepLv6 = getCardOrThrow('KG011');
  const nobleLv6 = findByNameOrThrow('Noble');
  const monumentNoLootState: MatchState = {
    ...kg3Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...kg3Base.players.P1,
        usesZal: true,
        resources: { ...kg3Base.players.P1.resources, kingdomLv: 3 },
        hand: [keepLv6, nobleLv6],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
        backSlots: [makeBoardInstance('zm-gate', getCardOrThrow('ZL016'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...kg3Base.players.P2,
        life: 5,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const noLootPick = bot.chooseAction(
    monumentNoLootState,
    getLegalActions(monumentNoLootState, catalog).actions.filter(
      (a) => a.type === 'ACTIVATE_BOARD_ABILITY' || a.type === 'ADVANCE_PHASE'
    ),
    'P1',
    makeTestRng(10210),
    catalog
  );
  assert.equal(
    noLootPick.type,
    'ADVANCE_PHASE',
    'Expected Zal Monument G (Exh) NOT to tap out and loot away Keep/Noble before Combat!'
  );

  // 4b. Paying Zal Monument `T+1` (`Discard 2` in 1-faction Kingdom:3 at LV2) preserves Keep (LV6) over 2x Peasant!
  let keepProtectState: MatchState = {
    ...kg3Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...kg3Base.players.P1,
        usesZal: true,
        resources: { ...kg3Base.players.P1.resources, kingdomLv: 2 },
        hand: [getCardOrThrow('ZL016'), keepLv6, getCardOrThrow('KG030'), getCardOrThrow('KG030')],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
      },
      P2: {
        ...kg3Base.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const playMonuAct = getLegalActions(keepProtectState, catalog).actions.find(
    (a) => a.type === 'PLAY_FROM_HAND' && a.handIndex === 0 && a.row === 'back'
  );
  assert.ok(playMonuAct, 'Expected Zal Monument PLAY_FROM_HAND to be legal');
  keepProtectState = resolveBotSteps(
    dispatchMatchAction(keepProtectState, playMonuAct!, catalog),
    10220
  );
  assert.equal(
    keepProtectState.players.P1.hand.some((c) => c.id === 'KG011'),
    true,
    'Expected sole Keep (LV6) to be protected from Turn-2 Zal Monument discard tax over duplicate Peasants!'
  );

  // 3b. Anti-0-ATK Drone Ping Under Front Zal Monolith: Watchtower E (Exh) snipes 2-HP Collector instead of 0/1 Drone!
  const vsMcBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 0, Machines: 4, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const droneToken = makeDroneCardDefinition(getCardOrThrow('MC003'), 'P2');
  const collectorCard = findByNameOrThrow('Collector');
  let antiZeroDronePingState: MatchState = {
    ...vsMcBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'E',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...vsMcBase.players.P1,
        usesZal: true,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        frontSlots: [makeBoardInstance('front-mono', getCardOrThrow('ZL017'), 'P1', 'front', 0, false), null, null],
        backSlots: [makeBoardInstance('wt-ping', getCardOrThrow('ZL020'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...vsMcBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('MC003')),
        frontSlots: [
          makeBoardInstance('zero-dr-0', droneToken, 'P2', 'front', 0, false),
          makeBoardInstance('zero-dr-1', droneToken, 'P2', 'front', 1, false),
          null,
        ],
        backSlots: [makeBoardInstance('enemy-coll', collectorCard, 'P2', 'back', 0, false), null, null],
      },
    },
  };
  const wtPingPick = bot.chooseAction(
    antiZeroDronePingState,
    getLegalActions(antiZeroDronePingState, catalog).actions,
    'P1',
    makeTestRng(10240),
    catalog
  );
  assert.equal(wtPingPick.type, 'ACTIVATE_BOARD_ABILITY');
  antiZeroDronePingState = resolveBotSteps(
    dispatchMatchAction(antiZeroDronePingState, wtPingPick, catalog),
    10245
  );
  assert.equal(
    antiZeroDronePingState.players.P2.backSlots[0],
    null,
    'Expected Watchtower E (Exh) under Front Zal Monolith to destroy Collector instead of pinging 0-ATK blanked Drones!'
  );

  // 5. Arena Crowd Member Protection from Gene A# Absorb Costs (`AR3/GH1` holding Connected Combatant + Rotting Refuse):
  const ar3Gh1Base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 3, 'Gene Hunters': 1, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const crowdCard: CardDefinition = { ...getCardOrThrow('AR021'), faceState: 'CROWD_MEMBER' };
  const huskCard = makeHuskCardDefinition(getCardOrThrow('GH030'), 'P1');
  let crowdAbsorbState: MatchState = {
    ...ar3Gh1Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...ar3Gh1Base.players.P1,
        hand: [rottingRefuse, getCardOrThrow('AR020')],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('AR021')),
        frontSlots: [makeBoardInstance('own-husk-0', huskCard, 'P1', 'front', 0, false), null, null],
        backSlots: [
          makeBoardInstance('own-cm-0', crowdCard, 'P1', 'back', 0, false),
          makeBoardInstance('own-cm-1', crowdCard, 'P1', 'back', 1, false),
          null,
        ],
      },
      P2: {
        ...ar3Gh1Base.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const playRefuseAct = getLegalActions(crowdAbsorbState, catalog).actions.find(
    (a) => a.type === 'PLAY_FROM_HAND' && a.handIndex === 0
  );
  assert.ok(playRefuseAct, 'Expected Rotting Refuse (A1) PLAY_FROM_HAND to be legal');
  crowdAbsorbState = resolveBotSteps(
    dispatchMatchAction(crowdAbsorbState, playRefuseAct!, catalog),
    10260
  );
  const survivingCrowds = crowdAbsorbState.players.P1.backSlots.filter(
    (b) => b !== null && b.card.faceState === 'CROWD_MEMBER'
  ).length;
  assert.equal(
    survivingCrowds,
    2,
    `Expected Rotting Refuse (A1) to absorb Husk and preserve both unexhausted Crowd Members, got ${survivingCrowds}`
  );

  // 6a. Tax Collector (`KG029`) `(Play): +1 DUR to a spell` targets expiring DUR=1 Experiment: Purity (`ZL003`)!
  let taxDurState: MatchState = {
    ...oneFacBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...oneFacBase.players.P1,
        usesZal: true,
        hand: [
          getCardOrThrow('KG029'), // Tax Collector
          { ...getCardOrThrow('MC003'), faceState: 'VOID', originalFace: getCardOrThrow('MC003') },
        ],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG030')),
        backSlots: [
          makeBoardInstance('mat-dur3', getCardOrThrow('ZL022'), 'P1', 'back', 0, false),
          {
            ...makeBoardInstance('pur-dur1', getCardOrThrow('ZL003'), 'P1', 'back', 1, false),
            currentDur: 1,
            customFlags: { grantsPurityTokenPlay: true },
          },
          null,
        ],
      },
      P2: {
        ...oneFacBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const playTaxAct = getLegalActions(taxDurState, catalog).actions.find(
    (a) => a.type === 'PLAY_FROM_HAND' && a.handIndex === 0
  );
  assert.ok(playTaxAct, 'Expected Tax Collector PLAY_FROM_HAND to be legal');
  taxDurState = resolveBotSteps(dispatchMatchAction(taxDurState, playTaxAct!, catalog), 10280);
  const extendedPurity = taxDurState.players.P1.backSlots.find((b) => b?.instanceId === 'pur-dur1');
  assert.equal(
    extendedPurity?.currentDur,
    2,
    `Expected Tax Collector +1 DUR to extend expiring DUR=1 Experiment: Purity to DUR 2, got ${extendedPurity?.currentDur}`
  );

  // 6b. Zal Cell (`ZL015`) `E (Exh)` blinks expiring DUR=1 Experiment: Purity (`ZL003`) at End phase!
  let cellBlinkState: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'E',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        hand: [{ ...getCardOrThrow('MC003'), faceState: 'VOID', originalFace: getCardOrThrow('MC003') }],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        frontSlots: [makeBoardInstance('zl-cell', getCardOrThrow('ZL015'), 'P1', 'front', 0, false), null, null],
        backSlots: [
          {
            ...makeBoardInstance('pur-blink', getCardOrThrow('ZL003'), 'P1', 'back', 0, false),
            currentDur: 1,
            customFlags: { grantsPurityTokenPlay: true },
          },
          null,
          null,
        ],
      },
      P2: {
        ...zeroBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const cellPick = bot.chooseAction(
    cellBlinkState,
    getLegalActions(cellBlinkState, catalog).actions,
    'P1',
    makeTestRng(10300),
    catalog
  );
  assert.equal(
    cellPick.type,
    'ACTIVATE_BOARD_ABILITY',
    `Expected Zal Cell E (Exh) to blink expiring DUR=1 Experiment: Purity, got ${cellPick.type}`
  );
  cellBlinkState = resolveBotSteps(dispatchMatchAction(cellBlinkState, cellPick, catalog), 10305);
  assert.equal(
    cellBlinkState.players.P1.frontSlots[0]?.banishedUnder[0]?.card.id,
    'ZL003',
    'Expected expiring DUR=1 Experiment: Purity to be tucked safely under Zal Cell across End phase!'
  );
});

test('Balance Patch 2 Round 3: CardHooks.grantsPurityTokenPlay sync (Cell-returned / Merchant-cheated Purity & Mirror copy) + Experiment: Chimera incidental LR0 pruning speedup', () => {
  const bot = createHybridBot({ genome: CHAMPION_GENOME });
  const resolveBotSteps = (st: MatchState, seedBase: number): MatchState => {
    let cur = st;
    for (
      let step = 0;
      step < 14 && (cur.replyChain.active || cur.pendingPrompt !== null);
      step++
    ) {
      const { actor, actions } = getLegalActions(cur, catalog);
      if (!actor || actions.length === 0) break;
      const act =
        actor === 'P1'
          ? bot.chooseAction(cur, actions, 'P1', makeTestRng(seedBase + step), catalog)
          : actions.find((a) => a.type === 'PASS_PRIORITY') ?? actions[0];
      cur = dispatchMatchAction(cur, act, catalog);
    }
    return cur;
  };
  const zeroBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );

  // 1a. Returned / Merchant-cheated `ZL003 Experiment: Purity` (plain `makeBoardInstance` with empty `customFlags`)
  //     unlocks `asPurityToken: true` via `CardHooks.grantsPurityTokenPlay` and plays VOID cards as 2/2 tokens!
  const voidCard: CardDefinition = {
    ...getCardOrThrow('MC003'),
    faceState: 'VOID',
    originalFace: getCardOrThrow('MC003'),
  };
  const offLoyaltyCard = getCardOrThrow('KG004'); // L1 Kingdom card in 0-Kingdom deck
  let hookPurityState: MatchState = {
    ...zeroBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        hand: [voidCard, offLoyaltyCard],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [makeBoardInstance('returned-purity', getCardOrThrow('ZL003'), 'P1', 'back', 0, false), null, null],
      },
      P2: {
        ...zeroBase.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  assert.equal(
    Boolean(hookPurityState.players.P1.backSlots[0]?.customFlags?.grantsPurityTokenPlay),
    false,
    'Sanity check: returned/cheated ZL003 has no customFlags.grantsPurityTokenPlay'
  );
  const hookPurityLegal = getLegalActions(hookPurityState, catalog).actions;
  assert.ok(
    hookPurityLegal.some((a) => a.type === 'PLAY_FROM_HAND' && a.handIndex === 0 && a.asPurityToken),
    'Expected CardHooks.grantsPurityTokenPlay on returned/cheated ZL003 to expose asPurityToken for VOID card'
  );
  assert.ok(
    hookPurityLegal.some((a) => a.type === 'PLAY_FROM_HAND' && a.handIndex === 1 && a.asPurityToken),
    'Expected CardHooks.grantsPurityTokenPlay on returned/cheated ZL003 to expose asPurityToken for off-Loyalty L1 card'
  );
  const hookPick = bot.chooseAction(hookPurityState, hookPurityLegal, 'P1', makeTestRng(10400), catalog);
  assert.ok(
    hookPick.type === 'PLAY_FROM_HAND' && Boolean(hookPick.asPurityToken),
    `Expected bot to deploy free 2/2 Purity Token from returned ZL003 hook, got ${JSON.stringify(hookPick)}`
  );
  hookPurityState = resolveBotSteps(dispatchMatchAction(hookPurityState, hookPick, catalog), 10401);
  const spawnedToken = hookPurityState.players.P1.frontSlots.find((b) => b !== null);
  assert.equal(spawnedToken?.currentAtk, 2, 'Expected 0-Loyalty Purity Token to enter at 2 ATK');
  assert.equal(spawnedToken?.currentHp, 2, 'Expected 0-Loyalty Purity Token to enter at 2 HP');

  // 1b. `Experiment: Mirror` (`ZL001`) copying `Experiment: Purity` (`copiedEffectCard: ZL003`, empty `customFlags`)
  //     also unlocks `asPurityToken: true` via `getEffectiveHooksForInstance`!
  const mirrorPurityInst: BoardCardInstance = {
    ...makeBoardInstance('mirror-purity', getCardOrThrow('ZL001'), 'P1', 'back', 0, false),
    copiedEffectCard: getCardOrThrow('ZL003'),
  };
  const mirrorPurityState: MatchState = {
    ...hookPurityState,
    players: {
      ...hookPurityState.players,
      P1: {
        ...zeroBase.players.P1,
        usesZal: true,
        hand: [voidCard],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('ZL004')),
        backSlots: [mirrorPurityInst, null, null],
      },
    },
  };
  const mirrorPurityLegal = getLegalActions(mirrorPurityState, catalog).actions;
  assert.ok(
    mirrorPurityLegal.some((a) => a.type === 'PLAY_FROM_HAND' && a.handIndex === 0 && a.asPurityToken),
    'Expected Experiment: Mirror copying ZL003 to unlock asPurityToken via getEffectiveHooksForInstance'
  );
  const mirrorPick = bot.chooseAction(
    mirrorPurityState,
    mirrorPurityLegal,
    'P1',
    makeTestRng(10410),
    catalog
  );
  assert.ok(
    mirrorPick.type === 'PLAY_FROM_HAND' && Boolean(mirrorPick.asPurityToken),
    `Expected bot to deploy free 2/2 Purity Token via Mirror-copied Purity, got ${JSON.stringify(mirrorPick)}`
  );

  // 2. `Experiment: Chimera` (`allFactionsL0Permanent`) in a 0-GH / 0-SR / 0-AR `RA2/MC2 + Zal` deck (`W8-14`):
  //    `getLegalActions` enumerates all unlocked `GHR01` / `SRR01` / `ARR01` LR0 self-conversions,
  //    while `chooseAction` prunes all dead incidental LR0 conversions at 0 rollouts and advances cleanly!
  const raMcBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 2, Reanimators: 2, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const chimeraInst: BoardCardInstance = {
    ...makeBoardInstance(
      'chimera-lr0',
      { ...getCardOrThrow('ZL002'), l0Override: true },
      'P1',
      'front',
      0,
      true
    ),
    currentAtk: 3,
    currentHp: 3,
    currentDur: 3,
    customFlags: { allFactionsL0Permanent: true },
  };
  const droneA = makeBoardInstance(
    'mc-dr-a',
    makeDroneCardDefinition(getCardOrThrow('MC003'), 'P1'),
    'P1',
    'front',
    1,
    true
  );
  const collectorBack = makeBoardInstance('mc-col', getCardOrThrow('MC016'), 'P1', 'back', 0, true);
  const chimeraControlState: MatchState = {
    ...raMcBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'R',
    turnNumber: 8,
    fastSim: true,
    players: {
      P1: {
        ...raMcBase.players.P1,
        usesZal: true,
        allFactionsL0: true,
        reanimatorHandPlaysThisTurn: 2,
        resources: {
          ...raMcBase.players.P1.resources,
          machineMaterial: 3,
          machinePower: 0,
          arenaCheers: 2,
          arenaBoos: 2,
        },
        // 3 expensive Machines cards (unpayable at 0 Power) + 2 Reanimators cards (capped at 2/2 RA hand plays)
        hand: [
          getCardOrThrow('MC020'),
          getCardOrThrow('MC016'),
          getCardOrThrow('MC024'),
          getCardOrThrow('RA008'),
          getCardOrThrow('RA015'),
        ],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('MC003')),
        frontSlots: [chimeraInst, droneA, null],
        backSlots: [collectorBack, null, null],
      },
      P2: {
        ...raMcBase.players.P2,
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const chimeraLegal = getLegalActions(chimeraControlState, catalog).actions;
  assert.ok(
    chimeraLegal.some((a) => a.type === 'ACTIVATE_FACTION_RULE' && a.ruleId === 'GENE_GR_HAND_TO_HUSK'),
    'Sanity check: Chimera unlocks GENE_GR_HAND_TO_HUSK in legalActions'
  );
  assert.ok(
    chimeraLegal.some((a) => a.type === 'ACTIVATE_FACTION_RULE' && a.ruleId === 'GENE_GR_ABSORB_BOARD'),
    'Sanity check: Chimera unlocks GENE_GR_ABSORB_BOARD in legalActions'
  );
  assert.ok(
    chimeraLegal.some((a) => a.type === 'CONVERT_HAND_CARD_TO_MP'),
    'Sanity check: Chimera unlocks CONVERT_HAND_CARD_TO_MP in legalActions'
  );
  const chimeraPick = bot.chooseAction(
    chimeraControlState,
    chimeraLegal,
    'P1',
    makeTestRng(10420),
    catalog
  );
  assert.equal(
    chimeraPick.type,
    'ADVANCE_PHASE',
    `Expected Chimera RA2/MC2 deck to prune all dead GHR01/SRR01/ARR01 actions and pick ADVANCE_PHASE, got ${JSON.stringify(chimeraPick)}`
  );
});

test('Deck-Based Gameplans (Skills 1-5): dynamic 40-card archetype introspection, 7-card package mulligans, Beatdown vs Control posture, Desperation cliff & out-digging, whole-turn engine sequencing, and multi-turn Crowd float & self-damage lethal guard', () => {
  const findByNameOrThrow = (name: string): CardDefinition => {
    const c = dataset.playableCards.find((x) => x.name.toLowerCase() === name.toLowerCase());
    assert.ok(c, `Missing card named "${name}"`);
    return c!;
  };
  const bot = createHybridBot({ genome: CHAMPION_GENOME });

  // 0. Dynamic 40-card Gameplan Introspection across Core-16 / Rogue archetypes (zero deck-ID hardcoding)
  const inspectDeck = (id: string) => {
    const d = getPlaytestDeckOrThrow(id);
    const cards = d.cardIds.map((cid) => getCardOrThrow(cid));
    return inferDeckGameplan(cards, d.loyalty, Boolean(d.usesZal));
  };
  assert.equal(inspectDeck('playtest-drone-spam').archetype, 'SWARM_COMBO_RUSH');
  const evenKgPlan = inspectDeck('playtest-even-kingdom');
  assert.equal(evenKgPlan.archetype, 'RAMP_INEVITABILITY_SCALE');
  assert.equal(evenKgPlan.isEvenKingdomRamp, true);
  assert.equal(
    inspectDeck('playtest-hybrid-cn3-sr1-contract-chronite-prism-deconstructor').archetype,
    'BURN_ARTILLERY_TEMPO'
  );
  assert.equal(
    inspectDeck('playtest-wacky-3-void-anchor-mana-destruction-mill-lock').archetype,
    'ATTRITION_PRISON_CONTROL'
  );
  const raPlan = inspectDeck('playtest-ra-l4-summoning-stone-cadaver-foundation-blitz');
  assert.equal(raPlan.archetype, 'GRAVEYARD_RECURSION_ENGINE');
  assert.equal(raPlan.hasGraveyardCombo, true);

  // 1. Skill 1 — Package Mulligans (`choosePackageMulligan`):
  //    1a. Even Kingdom 7-card hand keeps `[Quarry (LV2), Stone Wall (LV4), Rotting Refuse, Keep #1]`
  //        while surgically shipping `Keep #2` (duplicate Unique) and redundant `LV9 Firestorm` clump!
  const evenDeck = getPlaytestDeckOrThrow('playtest-even-kingdom');
  const agroDeck = getPlaytestDeckOrThrow('playtest-agro-arena-kingdom');
  const kgMullBase = createInitialMatchState(evenDeck.loyalty, agroDeck.loyalty, 'MATCH');
  const quarry = findByNameOrThrow('Quarry'); // LV2
  const stoneWall = findByNameOrThrow('Stone Wall'); // LV4
  const rottingRefuse = findByNameOrThrow('Rotting Refuse'); // L0 wall
  const keepCard = findByNameOrThrow('Keep'); // Unique LV6
  const firestorm = findByNameOrThrow('Firestorm'); // LV9
  const kgMullState: MatchState = {
    ...kgMullBase,
    stage: 'MULLIGAN',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    fastSim: true,
    players: {
      ...kgMullBase.players,
      P1: {
        ...kgMullBase.players.P1,
        hand: [quarry, stoneWall, rottingRefuse, keepCard, keepCard, firestorm, firestorm],
        deck: evenDeck.cardIds.slice(0, 25).map((cid) => getCardOrThrow(cid)),
      },
    },
  };
  const kgMullPick = bot.chooseAction(
    kgMullState,
    getLegalActions(kgMullState, catalog).actions,
    'P1',
    makeTestRng(11101),
    catalog
  );
  assert.equal(kgMullPick.type, 'SUBMIT_MULLIGAN');
  if (kgMullPick.type === 'SUBMIT_MULLIGAN') {
    const shipped = new Set(kgMullPick.handIndices);
    assert.equal(shipped.has(0), false, 'Expected Even Kingdom package mulligan to KEEP LV2 Quarry');
    assert.equal(shipped.has(1), false, 'Expected Even Kingdom package mulligan to KEEP LV4 Stone Wall bridge');
    const keptKeeps = [3, 4].filter((idx) => !shipped.has(idx)).length;
    assert.equal(keptKeeps, 1, `Expected package mulligan to keep at most 1 copy of Unique Keep (kept ${keptKeeps})`);
    const keptFirestorms = [5, 6].filter((idx) => !shipped.has(idx)).length;
    assert.ok(
      keptFirestorms <= 1,
      `Expected package mulligan to ship redundant LV9 Firestorm copies (kept ${keptFirestorms})`
    );
  }

  //    1b. 2-Starter Gene Hunters 7-card hand keeps `Replicating Slimalgae` (A2 engine playable T1 via GHR01 Husks!)
  //        even with 0 free starters in hand, while shipping redundant A3/A4 `Ultimate Lifeform` copies!
  const ghDeck = getPlaytestDeckOrThrow('playtest-gh-l4-human-2-starter-husk-jelleagle-cube-lifeform');
  const ghMullBase = createInitialMatchState(ghDeck.loyalty, evenDeck.loyalty, 'MATCH');
  const slimalgae = findByNameOrThrow('Replicating Slimalgae');
  const raptortoise = findByNameOrThrow('Raptortoise');
  const lifeform = findByNameOrThrow('Ultimate Lifeform');
  const jelleagle = findByNameOrThrow('Jelleagle');
  const ghMullState: MatchState = {
    ...ghMullBase,
    stage: 'MULLIGAN',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    fastSim: true,
    players: {
      ...ghMullBase.players,
      P1: {
        ...ghMullBase.players.P1,
        hand: [slimalgae, rottingRefuse, raptortoise, raptortoise, lifeform, lifeform, jelleagle],
        deck: ghDeck.cardIds.slice(0, 25).map((cid) => getCardOrThrow(cid)),
      },
    },
  };
  const ghMullPick = bot.chooseAction(
    ghMullState,
    getLegalActions(ghMullState, catalog).actions,
    'P1',
    makeTestRng(11102),
    catalog
  );
  assert.equal(ghMullPick.type, 'SUBMIT_MULLIGAN');
  if (ghMullPick.type === 'SUBMIT_MULLIGAN') {
    const shipped = new Set(ghMullPick.handIndices);
    assert.equal(
      shipped.has(0),
      false,
      'Expected 2-Starter GH package mulligan to KEEP Replicating Slimalgae (A2 via GHR01 Husks)'
    );
    const keptA3Plus = [4, 5, 6].filter((idx) => !shipped.has(idx)).length;
    assert.ok(
      keptA3Plus <= 1,
      `Expected GH package mulligan to ship excess A3/A4 clunkers (kept ${keptA3Plus} of 3)`
    );
  }

  // 2. Skill 2 — Strategic Posture ("Who's the Beatdown?" & `TWO_TURN_LETHAL_SETUP`):
  //    2a. Fast Agro AR3/KG1 vs slow Even Kingdom adopts BEATDOWN and pushes face past a harmless 0/2 non-engine Back card!
  const beatdownBase = createInitialMatchState(agroDeck.loyalty, evenDeck.loyalty, 'MATCH');
  const fighter3Atk = makeBoardInstance('ag-atk', getCardOrThrow('AR025'), 'P1', 'front', 0, false);
  fighter3Atk.currentAtk = 3;
  fighter3Atk.currentHp = 3;
  const harmlessBack = makeBoardInstance('opp-van-back', findByNameOrThrow('Bio Gel'), 'P2', 'back', 0, false);
  const beatdownState: MatchState = {
    ...beatdownBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...beatdownBase.players.P1,
        deck: agroDeck.cardIds.slice(0, 25).map((cid) => getCardOrThrow(cid)),
        frontSlots: [fighter3Atk, null, null],
      },
      P2: {
        ...beatdownBase.players.P2,
        life: 8,
        deck: evenDeck.cardIds.slice(0, 25).map((cid) => getCardOrThrow(cid)),
        backSlots: [harmlessBack, null, null],
      },
    },
  };
  const agroPlan = inferDeckGameplan(
    agroDeck.cardIds.map((cid) => getCardOrThrow(cid)),
    agroDeck.loyalty,
    false
  );
  const beatdownPosture = computeStrategicPosture(beatdownState, 'P1', agroPlan);
  assert.equal(beatdownPosture.mode, 'BEATDOWN');
  const beatdownAtk = bot.chooseAction(
    beatdownState,
    getLegalActions(beatdownState, catalog).actions,
    'P1',
    makeTestRng(11103),
    catalog
  );
  assert.ok(
    beatdownAtk.type === 'DECLARE_ATTACK' && beatdownAtk.targetInstanceId === null,
    `Expected BEATDOWN posture to attack opponent face past harmless 0-ATK non-engine Back card, got ${JSON.stringify(beatdownAtk)}`
  );

  //    2b. Slow Even Kingdom vs fast Swarm adopts CONTROL_INEVITABILITY and clears enemy Back `Collector` engine!
  const controlBase = createInitialMatchState(evenDeck.loyalty, agroDeck.loyalty, 'MATCH');
  const knightAtk = makeBoardInstance('kg-knt', findByNameOrThrow('Knight'), 'P1', 'front', 0, false);
  const oppCollector = makeBoardInstance('opp-col', findByNameOrThrow('Collector'), 'P2', 'back', 0, false);
  const controlState: MatchState = {
    ...controlBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...controlBase.players.P1,
        deck: evenDeck.cardIds.slice(0, 25).map((cid) => getCardOrThrow(cid)),
        frontSlots: [knightAtk, null, null],
      },
      P2: {
        ...controlBase.players.P2,
        life: 10,
        deck: agroDeck.cardIds.slice(0, 25).map((cid) => getCardOrThrow(cid)),
        backSlots: [oppCollector, null, null],
      },
    },
  };
  const controlPosture = computeStrategicPosture(controlState, 'P1', evenKgPlan);
  assert.equal(controlPosture.mode, 'CONTROL_INEVITABILITY');
  const controlAtk = bot.chooseAction(
    controlState,
    getLegalActions(controlState, catalog).actions,
    'P1',
    makeTestRng(11104),
    catalog
  );
  assert.ok(
    controlAtk.type === 'DECLARE_ATTACK' && controlAtk.targetInstanceId === 'opp-col',
    `Expected CONTROL_INEVITABILITY posture to clear enemy Collector engine over 2 chip face damage, got ${JSON.stringify(controlAtk)}`
  );

  // 3. Skill 3 — `DESPERATION` Survival Cliff & Unordered Deck-Multiset Out-Digging:
  //    3a. Facing 4 unblocked enemy Front ATK at 3 HP (`oppProjectedNextTurnLethal = 4 >= 3`), bot refuses passive
  //        Back-row play / ADVANCE_PHASE and deploys a Front chump-blocker to break guaranteed next-turn lethal!
  const oppBoss4Atk = makeBoardInstance('opp-boss', findByNameOrThrow('Knight'), 'P2', 'front', 0, false);
  oppBoss4Atk.currentAtk = 4;
  oppBoss4Atk.currentHp = 4;
  const frontBlockerCard = findByNameOrThrow('Palisade'); // LV1 Front 0/4 wall
  const passiveBackCard = findByNameOrThrow('Quarry'); // LV1/LV2 Back building (if LV1, or Zal Back building)
  const despBlockState: MatchState = {
    ...kgMullBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...kgMullBase.players.P1,
        life: 3,
        resources: { ...kgMullBase.players.P1.resources, kingdomLv: 2 },
        hand: [passiveBackCard, frontBlockerCard],
        deck: Array.from({ length: 12 }, () => quarry),
      },
      P2: {
        ...kgMullBase.players.P2,
        life: 10,
        frontSlots: [oppBoss4Atk, null, null],
        deck: Array.from({ length: 12 }, () => quarry),
      },
    },
  };
  assert.equal(computeOpponentProjectedNextTurnLethal(despBlockState, 'P1'), 4);
  const despBlockPick = bot.chooseAction(
    despBlockState,
    getLegalActions(despBlockState, catalog).actions,
    'P1',
    makeTestRng(11105),
    catalog
  );
  assert.ok(
    despBlockPick.type === 'PLAY_FROM_HAND' && despBlockPick.handIndex === 1 && despBlockPick.row === 'front',
    `Expected DESPERATION survival cliff to deploy Front Palisade (breaking 4-ATK lethal at 3 HP), got ${JSON.stringify(despBlockPick)}`
  );

  //    3b. When hand has ZERO lethal answers at 3 HP vs 4-ATK boss, AND `p.deck` contains live outs (Palisade),
  //        `detectDesperationAndScoreOuts` detects outs in unordered deck multiset and digs via Draw FIRST!
  const sorcBase = createInitialMatchState(
    { Kingdom: 1, Sorcerers: 3, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    evenDeck.loyalty,
    'MATCH'
  );
  const overloadCard = findByNameOrThrow('Overload');
  const overloadOnBack = makeBoardInstance('sr-ovl', overloadCard, 'P1', 'back', 0, false);
  const enshroudOut = findByNameOrThrow('Enshroud');
  const despDigState: MatchState = {
    ...sorcBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'S',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...sorcBase.players.P1,
        life: 3,
        hand: [quarry], // 0 Front blockers / fogs in hand
        deck: [quarry, enshroudOut, frontBlockerCard, quarry],
        backSlots: [overloadOnBack, null, null],
      },
      P2: {
        ...sorcBase.players.P2,
        life: 10,
        frontSlots: [oppBoss4Atk, null, null],
        deck: Array.from({ length: 12 }, () => quarry),
      },
    },
  };
  const despInfo = detectDesperationAndScoreOuts(despDigState, 'P1');
  assert.equal(despInfo.isDesperate, true);
  assert.equal(despInfo.handHasDirectAnswer, false);
  assert.ok(despInfo.liveOutsInDeck >= 2, `Expected >= 2 live outs in deck multiset, got ${despInfo.liveOutsInDeck}`);
  const digPick = bot.chooseAction(
    despDigState,
    getLegalActions(despDigState, catalog).actions,
    'P1',
    makeTestRng(11106),
    catalog
  );
  assert.equal(
    digPick.type,
    'ACTIVATE_BOARD_ABILITY',
    `Expected DESPERATION out-digger to fire Overload Draw-2 instead of advancing phase, got ${JSON.stringify(digPick)}`
  );

  // 4. Skill 4 — Whole-Turn Sequencing Planner (`Keep` before textless minion!):
  const fodderMinion = findByNameOrThrow('Fodder'); // 0-cost textless minion
  const keepSeqState: MatchState = {
    ...kgMullBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...kgMullBase.players.P1,
        resources: { ...kgMullBase.players.P1.resources, kingdomLv: 6 },
        hand: [fodderMinion, keepCard],
        deck: Array.from({ length: 15 }, () => quarry),
      },
      P2: {
        ...kgMullBase.players.P2,
        deck: Array.from({ length: 15 }, () => quarry),
      },
    },
  };
  const keepSeqPick = bot.chooseAction(
    keepSeqState,
    getLegalActions(keepSeqState, catalog).actions,
    'P1',
    makeTestRng(11107),
    catalog
  );
  assert.ok(
    keepSeqPick.type === 'PLAY_FROM_HAND' && keepSeqPick.handIndex === 1,
    `Expected Skill 4 Whole-Turn Sequencer to deploy Keep (idx 1) BEFORE textless Fodder (idx 0), got ${JSON.stringify(keepSeqPick)}`
  );

  // 5. Skill 5 — Multi-Turn Resource Conservation (`ARR01` Crowd Float for `8C Fan Favorite` & Self-Damage Lethal Guard):
  //    5a. With 4 unexhausted Crowd Members (`4 + 4 = 8C` deterministic 2-turn reach!) and `[Tired Combatant (1B), Fan Favorite (8C)]`
  //        at safe 10 HP, bot floats all 4 Crowd Members across Group phase instead of dipping below 4 for a filler!
  const arDeck = getPlaytestDeckOrThrow('playtest-arena-ramp');
  const arFloatBase = createInitialMatchState(arDeck.loyalty, evenDeck.loyalty, 'MATCH');
  const makeReadyCrowd = (idx: number): BoardCardInstance => ({
    ...makeBoardInstance(
      `ar-cr-${idx}`,
      {
        ...getCardOrThrow('AR025'),
        name: 'Crowd Member',
        type: 'Crowd Member',
        faceState: 'CROWD_MEMBER',
        originalFace: getCardOrThrow('AR025'),
        atk: null,
        hp: null,
        dur: null,
        effects: '',
      },
      'P1',
      'back',
      idx,
      false
    ),
  });
  const fanFav8C = findByNameOrThrow('Fan Favorite');
  const tired2B = findByNameOrThrow('Tired Combatant');
  const arFloatState: MatchState = {
    ...arFloatBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...arFloatBase.players.P1,
        life: 10,
        hand: [tired2B, fanFav8C],
        deck: arDeck.cardIds.slice(0, 20).map((cid) => getCardOrThrow(cid)),
        backSlots: [
          makeReadyCrowd(0),
          makeReadyCrowd(1),
          makeReadyCrowd(2),
          makeReadyCrowd(3),
          null,
        ],
      },
      P2: {
        ...arFloatBase.players.P2,
        deck: evenDeck.cardIds.slice(0, 20).map((cid) => getCardOrThrow(cid)),
      },
    },
  };
  const arFloatPick = bot.chooseAction(
    arFloatState,
    getLegalActions(arFloatState, catalog).actions,
    'P1',
    makeTestRng(11108),
    catalog
  );
  assert.equal(
    arFloatPick.type,
    'ADVANCE_PHASE',
    `Expected Skill 5 Arena Crowd Float to preserve 5 unexhausted Crowd Members for next-turn 12B Desperation Dinosaur instead of tapping for 2B filler, got ${JSON.stringify(arFloatPick)}`
  );

  //    5b. Self-Damage Lethal Guard: at 3 HP facing a 3/6 enemy Front boss (survives 2-DMG Firestorm barrage!),
  //        bot refuses to fire `Firestorm (Hand)` (which deals 2 self-damage -> 1 HP into 3 incoming lethal)!
  const tankyEnemyBoss = makeBoardInstance('opp-tank', findByNameOrThrow('Knight'), 'P2', 'front', 0, false);
  tankyEnemyBoss.currentAtk = 3;
  tankyEnemyBoss.currentHp = 6;
  const enemySideUnit = makeBoardInstance('opp-side', findByNameOrThrow('Quarry'), 'P2', 'back', 0, false);
  const selfDmgGuardState: MatchState = {
    ...kgMullBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...kgMullBase.players.P1,
        life: 3,
        resources: { ...kgMullBase.players.P1.resources, kingdomLv: 7 },
        hand: [firestorm],
        deck: Array.from({ length: 15 }, () => quarry),
      },
      P2: {
        ...kgMullBase.players.P2,
        life: 10,
        frontSlots: [tankyEnemyBoss, null, null],
        backSlots: [enemySideUnit, null, null],
        deck: Array.from({ length: 15 }, () => quarry),
      },
    },
  };
  const selfDmgPick = bot.chooseAction(
    selfDmgGuardState,
    getLegalActions(selfDmgGuardState, catalog).actions,
    'P1',
    makeTestRng(11109),
    catalog
  );
  assert.equal(
    selfDmgPick.type,
    'ADVANCE_PHASE',
    `Expected Skill 5 Self-Damage Lethal Guard to refuse suicidal Firestorm (Hand) self-hit (3 HP -> 1 HP vs surviving 3/4 boss), got ${JSON.stringify(selfDmgPick)}`
  );
});

test('Deck-Based Gameplans Round 2 Replay Autopsy Fixes: 0-LV1 Even Kingdom + LR0 Rotting Refuse mulligan, Seed 510017 Cr=4/4 [6C,8C,12B] anti-evaporation gate, Master Animator min-hand-6 first-play & reactive-only Enshroud (Hand), and 0-Loyalty Zal burn clock', () => {
  const findByNameOrThrow = (name: string): CardDefinition => {
    const c = dataset.playableCards.find((x) => x.name.toLowerCase() === name.toLowerCase());
    assert.ok(c, `Missing card named "${name}"`);
    return c!;
  };
  const bot = createHybridBot({ genome: CHAMPION_GENOME });

  // 1. Fix 1 — `#1 Even Kingdom` (0 LV1 cards + 4x LR0 A1 Rotting Refuse):
  //    Keeps `[Rotting Refuse (LR0 A1 0/6), Stone Wall (LV4), Sapper (LV4), Keep (LV6), Firestorm (1st LV9), Counter (LV2), Quarry (LV2)]`
  //    without over-shipping hunting for nonexistent LV1 drops!
  const evenDeck = getPlaytestDeckOrThrow('playtest-even-kingdom');
  const agroDeck = getPlaytestDeckOrThrow('playtest-agro-arena-kingdom');
  const kgBase = createInitialMatchState(evenDeck.loyalty, agroDeck.loyalty, 'MATCH');
  const rottingRefuse = findByNameOrThrow('Rotting Refuse');
  const stoneWall = findByNameOrThrow('Stone Wall');
  const sapper = findByNameOrThrow('Sapper');
  const keepCard = findByNameOrThrow('Keep');
  const firestorm = findByNameOrThrow('Firestorm');
  const counterCard = findByNameOrThrow('Counter');
  const quarry = findByNameOrThrow('Quarry');
  const evenNoLv2Hand: MatchState = {
    ...kgBase,
    stage: 'MULLIGAN',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    fastSim: true,
    players: {
      ...kgBase.players,
      P1: {
        ...kgBase.players.P1,
        hand: [rottingRefuse, stoneWall, sapper, keepCard, firestorm, counterCard, quarry],
        deck: evenDeck.cardIds.slice(0, 25).map((cid) => getCardOrThrow(cid)),
      },
    },
  };
  const evenMullPick = bot.chooseAction(
    evenNoLv2Hand,
    getLegalActions(evenNoLv2Hand, catalog).actions,
    'P1',
    makeTestRng(11201),
    catalog
  );
  assert.equal(evenMullPick.type, 'SUBMIT_MULLIGAN');
  if (evenMullPick.type === 'SUBMIT_MULLIGAN') {
    const shipped = new Set(evenMullPick.handIndices);
    assert.equal(shipped.has(0), false, 'Expected Even Kingdom to KEEP LR0 A1 0/6 Rotting Refuse wall');
    assert.equal(shipped.has(1), false, 'Expected Even Kingdom to KEEP LV4 Stone Wall');
    assert.equal(shipped.has(3), false, 'Expected Even Kingdom to KEEP 1st copy of LV6 Keep');
    assert.ok(
      shipped.size <= 1,
      `Expected cohesive Even Kingdom 7-card hand to ship <= 1 card, shipped ${shipped.size}: ${JSON.stringify(evenMullPick.handIndices)}`
    );
  }

  // 2. Fix 2 — `Seed 510017` Turn 3 `GROUP` Exact Replay:
  //    `Arena Ramp` with 4 unexhausted Crowd Members (`Cr=4/4`, `C=0, B=0`) holding `[6C Comeback Champ, 8C Fan Favorite, 12B Desperation Dinosaur]`
  //    (even at 5 HP <= dangerHpThreshold!) MUST NOT tap Crowd Members on own Group phase into End evaporation!
  const arDeck = getPlaytestDeckOrThrow('playtest-arena-ramp');
  const arBase = createInitialMatchState(arDeck.loyalty, evenDeck.loyalty, 'MATCH');
  const makeCrowd = (idx: number): BoardCardInstance => ({
    ...makeBoardInstance(
      `s510017-cr-${idx}`,
      {
        ...getCardOrThrow('AR025'),
        name: 'Crowd Member',
        type: 'Crowd Member',
        faceState: 'CROWD_MEMBER',
        originalFace: getCardOrThrow('AR025'),
        atk: null,
        hp: null,
        dur: null,
        effects: '',
      },
      'P1',
      'back',
      idx,
      false
    ),
  });
  const comeback6C = findByNameOrThrow('Comeback Champ');
  const fanFav8C = findByNameOrThrow('Fan Favorite');
  const dino12B = findByNameOrThrow('Desperation Dinosaur');
  const seed510017State: MatchState = {
    ...arBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...arBase.players.P1,
        life: 5,
        hand: [comeback6C, fanFav8C, dino12B],
        deck: arDeck.cardIds.slice(0, 20).map((cid) => getCardOrThrow(cid)),
        backSlots: [makeCrowd(0), makeCrowd(1), makeCrowd(2), makeCrowd(3), null],
      },
      P2: {
        ...arBase.players.P2,
        deck: evenDeck.cardIds.slice(0, 20).map((cid) => getCardOrThrow(cid)),
      },
    },
  };
  const s510017Pick = bot.chooseAction(
    seed510017State,
    getLegalActions(seed510017State, catalog).actions,
    'P1',
    makeTestRng(11202),
    catalog
  );
  assert.equal(
    s510017Pick.type,
    'ADVANCE_PHASE',
    `Expected Cr=4/4 holding [6C, 8C, 12B] to NEVER tap Crowd Members into End evaporation on own Group phase, got ${JSON.stringify(s510017Pick)}`
  );

  // 3a. Fix 3a — Minimum-Hand-Size Sequencing (`Master Animator` requiring `hand.length >= 6`):
  //     At `H = 6` holding `[0-cost Summoning Stone, Master Animator, fodder x4]` with 1-HP minions in Discard,
  //     bot deploys `Master Animator` FIRST while `hand.length === 6` before playing Summoning Stone drops `H = 5`!
  const masterAnimator = findByNameOrThrow('Master Animator');
  assert.equal(parseMinimumHandSizeToPlay(masterAnimator), 6);
  const summoningStone = findByNameOrThrow('Summoning Stone');
  const raDeck = getPlaytestDeckOrThrow('playtest-ra-l4-summoning-stone-cadaver-foundation-blitz');
  const raBase = createInitialMatchState(raDeck.loyalty, evenDeck.loyalty, 'MATCH');
  const cadaver = findByNameOrThrow('Rune-Carved Cadaver');
  const tiredMason = findByNameOrThrow('Tired Mason');
  const raMinHandState: MatchState = {
    ...raBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 1,
    fastSim: true,
    players: {
      P1: {
        ...raBase.players.P1,
        hand: [summoningStone, masterAnimator, tiredMason, tiredMason, cadaver, cadaver],
        discard: [cadaver, tiredMason],
        deck: raDeck.cardIds.slice(0, 20).map((cid) => getCardOrThrow(cid)),
      },
      P2: {
        ...raBase.players.P2,
        deck: evenDeck.cardIds.slice(0, 20).map((cid) => getCardOrThrow(cid)),
      },
    },
  };
  const raMinHandPick = bot.chooseAction(
    raMinHandState,
    getLegalActions(raMinHandState, catalog).actions,
    'P1',
    makeTestRng(11203),
    catalog
  );
  assert.ok(
    raMinHandPick.type === 'PLAY_FROM_HAND' && raMinHandPick.handIndex === 1,
    `Expected RA L4 at H=6 to play Master Animator (idx 1) FIRST before dropping to H=5, got ${JSON.stringify(raMinHandPick)}`
  );

  // 3b. Fix 3b — Reactive-Only Battle-Fog (`Enshroud (Hand)` in `Seed 620029`):
  //     On own `T4.G[P1]` even facing a 5/5 enemy Front boss at 4 HP, `SR L4` NEVER activates `Enshroud (Hand)`
  //     proactively on its own turn (holding it to fire reactively in opponent's Combat reply window)!
  const srDeck = getPlaytestDeckOrThrow('playtest-sr-l4-enshroud-reconstitute-overload-construct-scale');
  const srBase = createInitialMatchState(srDeck.loyalty, evenDeck.loyalty, 'MATCH');
  const enshroud = findByNameOrThrow('Enshroud');
  const mpFodder: CardDefinition = { ...getCardOrThrow('SR001'), isMpCard: true, faceState: 'MP' };
  const opp5AtkBoss = makeBoardInstance('opp-55', findByNameOrThrow('Knight'), 'P2', 'front', 0, false);
  opp5AtkBoss.currentAtk = 5;
  opp5AtkBoss.currentHp = 5;
  const seed620029State: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...srBase.players.P1,
        life: 4,
        hand: [enshroud, mpFodder],
        deck: srDeck.cardIds.slice(0, 20).map((cid) => getCardOrThrow(cid)),
      },
      P2: {
        ...srBase.players.P2,
        frontSlots: [opp5AtkBoss, null, null],
        deck: evenDeck.cardIds.slice(0, 20).map((cid) => getCardOrThrow(cid)),
      },
    },
  };
  const s620029Pick = bot.chooseAction(
    seed620029State,
    getLegalActions(seed620029State, catalog).actions,
    'P1',
    makeTestRng(11204),
    catalog
  );
  assert.notEqual(
    s620029Pick.type,
    'ACTIVATE_HAND_ABILITY',
    `Expected SR L4 on own Group phase to hold Enshroud (Hand) for opponent Combat rather than burning 2 cards proactively, got ${JSON.stringify(s620029Pick)}`
  );

  // 4. Fix 4 — `#8 0-Loyalty Pure Zal` Midrange Burn Clock (`BURN_ARTILLERY_TEMPO` + `<= 7 HP` Monument player burn):
  const zalCoreDeck = getPlaytestDeckOrThrow('playtest-zal-core-pure-0-loyalty-barracks-monument-teleporter');
  const zalCorePlan = inferDeckGameplan(
    zalCoreDeck.cardIds.map((cid) => getCardOrThrow(cid)),
    zalCoreDeck.loyalty,
    Boolean(zalCoreDeck.usesZal)
  );
  assert.equal(
    zalCorePlan.archetype,
    'BURN_ARTILLERY_TEMPO',
    `Expected #8 Pure 0-Loyalty Zal (4x Zal Noble, 4x Strengthen, 4x Monument) to classify as BURN_ARTILLERY_TEMPO, got ${zalCorePlan.archetype}`
  );
  const zalBase = createInitialMatchState(zalCoreDeck.loyalty, evenDeck.loyalty, 'MATCH');
  const monumentCard = findByNameOrThrow('Zal Monument');
  const monumentInst = makeBoardInstance('zl-mon', monumentCard, 'P1', 'back', 0, false);
  const oppQuarry = makeBoardInstance('opp-qry', quarry, 'P2', 'back', 0, false);
  let zalBurnState: MatchState = {
    ...zalBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 5,
    fastSim: true,
    players: {
      P1: {
        ...zalBase.players.P1,
        usesZal: true,
        hand: [getCardOrThrow('ZL004'), getCardOrThrow('ZL004')],
        deck: zalCoreDeck.cardIds.slice(0, 20).map((cid) => getCardOrThrow(cid)),
        backSlots: [monumentInst, null, null, null, null],
      },
      P2: {
        ...zalBase.players.P2,
        life: 6,
        backSlots: [oppQuarry, null, null, null, null],
        deck: evenDeck.cardIds.slice(0, 20).map((cid) => getCardOrThrow(cid)),
      },
    },
  };
  const monAct = bot.chooseAction(
    zalBurnState,
    getLegalActions(zalBurnState, catalog).actions,
    'P1',
    makeTestRng(11205),
    catalog
  );
  assert.equal(monAct.type, 'ACTIVATE_BOARD_ABILITY');
  zalBurnState = dispatchMatchAction(zalBurnState, monAct, catalog);
  for (let step = 0; step < 12 && (zalBurnState.replyChain.active || zalBurnState.pendingPrompt !== null); step++) {
    const { actor, actions } = getLegalActions(zalBurnState, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? bot.chooseAction(zalBurnState, actions, 'P1', makeTestRng(11210 + step), catalog)
        : actions.find((a) => a.type === 'PASS_PRIORITY') ?? actions[0];
    zalBurnState = dispatchMatchAction(zalBurnState, act, catalog);
  }
  assert.equal(
    zalBurnState.players.P2.life,
    5,
    `Expected Pure 0-Loyalty Zal Monument C (Exh) at oppHp=6 to burn opponent player to 5 HP instead of pinging 0/4 Quarry, got P2 life=${zalBurnState.players.P2.life}`
  );
});

test('Wave-1 Arena & Sorcerers Replay Autopsy Coaching: ARR01 2:1 threshold conversion & mood-burn guard, Solo Champion lock & Confident L4 safety, Overload E (Obl), Reconstitute 3-MP fuel, exhausted-Drain anti-park, and Implode 0-ATK wall conservation', () => {
  const findByNameOrThrow = (name: string): CardDefinition => {
    const found = dataset.playableCards.find((c) => c.name.toLowerCase() === name.toLowerCase());
    assert.ok(found, `Expected card "${name}" in dataset`);
    return found;
  };
  const makeMp = (): CardDefinition => ({
    ...getCardOrThrow('SR030'),
    isMpCard: true,
    faceState: 'MP',
  });
  const makeCrowdAt = (idx: number, exhausted = false): BoardCardInstance => ({
    ...makeBoardInstance(
      `w1-cr-${idx}`,
      {
        ...getCardOrThrow('AR030'),
        name: 'Crowd Member',
        type: 'Crowd Member',
        faceState: 'CROWD_MEMBER',
        originalFace: getCardOrThrow('AR030'),
        atk: null,
        hp: null,
        dur: null,
        effects: '',
      },
      'P1',
      'back',
      idx,
      exhausted
    ),
  });
  const bot = createHybridBot({ genome: CHAMPION_GENOME });

  // 1a. Arena Mood-Interception Self-Burn Guard:
  //     With Excite Crowd active on field (`Boos -> Cheers`), bot NEVER fires `ARENA_GR_CHEERS_TO_BOO` (`2C -> 1C` self-burn!).
  const arL4Base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 4, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const exciteCrowd = findByNameOrThrow('Excite Crowd');
  const tiredCombatant = findByNameOrThrow('Tired Combatant');
  const moodBurnState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        resources: { ...arL4Base.players.P1.resources, arenaCheers: 2, arenaBoos: 0 },
        hand: [tiredCombatant],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('AR030')),
        backSlots: [makeBoardInstance('ar-exc', exciteCrowd, 'P1', 'back', 0, false), null, null, null, null],
      },
      P2: {
        ...arL4Base.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const moodPick = bot.chooseAction(
    moodBurnState,
    getLegalActions(moodBurnState, catalog).actions,
    'P1',
    makeTestRng(12001),
    catalog
  );
  assert.notEqual(
    moodPick.type === 'ACTIVATE_FACTION_RULE' ? moodPick.ruleId : moodPick.type,
    'ARENA_GR_CHEERS_TO_BOO',
    'Expected bot NOT to fire ARENA_GR_CHEERS_TO_BOO (2C -> 1C self-burn) while Excite Crowd is active'
  );

  // 1b. Arena `ARR01` `2:1` Payoff Unlock:
  //     With `3C / 3B` + `4` ready Crowd Members (`3 + 4 = 7C`, + `2B -> 1C` = `8C`!) and `Fan Favorite (8C)` + `Crowd Drawer (3C)` in hand,
  //     bot converts `2B -> +1C` and taps `4` Crowds to slam `8C Fan Favorite`!
  const fanFavorite = findByNameOrThrow('Fan Favorite');
  const crowdDrawer = findByNameOrThrow('Crowd Drawer');
  let unlock8CState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 5,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        resources: { ...arL4Base.players.P1.resources, arenaCheers: 3, arenaBoos: 3 },
        hand: [fanFavorite, crowdDrawer],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('AR030')),
        backSlots: [makeCrowdAt(0), makeCrowdAt(1), makeCrowdAt(2), makeCrowdAt(3), null],
      },
      P2: {
        ...arL4Base.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  for (let step = 0; step < 18 && unlock8CState.phase === 'G'; step++) {
    const { actor, actions } = getLegalActions(unlock8CState, catalog);
    if (!actor || actions.length === 0) break;
    const act =
      actor === 'P1'
        ? bot.chooseAction(unlock8CState, actions, 'P1', makeTestRng(12010 + step), catalog)
        : actions.find((a) => a.type === 'PASS_PRIORITY') ?? actions[0];
    if (actor === 'P1' && act.type === 'ADVANCE_PHASE') break;
    unlock8CState = dispatchMatchAction(unlock8CState, act, catalog);
  }
  assert.ok(
    unlock8CState.players.P1.frontSlots.some((b) => b?.card.name === 'Fan Favorite'),
    `Expected Arena L4 at 3C/3B + 4 Crowds to convert 2B->1C and deploy 8C Fan Favorite, front=${JSON.stringify(
      unlock8CState.players.P1.frontSlots.map((b) => b?.card.name ?? null)
    )}`
  );

  // 2. Solo Champion Lone-Stage Preservation & Confident Combatant Arena [L4] Friendly-Fire Guard:
  const soloChampion = findByNameOrThrow('Solo Champion');
  const comebackChamp = findByNameOrThrow('Comeback Champ');
  const soloLockState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        resources: { ...arL4Base.players.P1.resources, arenaCheers: 6, arenaBoos: 0 },
        hand: [comebackChamp],
        deck: Array.from({ length: 15 }, () => getCardOrThrow('AR030')),
        frontSlots: [makeBoardInstance('ar-solo', soloChampion, 'P1', 'front', 0, false), null, null],
      },
      P2: {
        ...arL4Base.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const soloLockPick = bot.chooseAction(
    soloLockState,
    getLegalActions(soloLockState, catalog).actions,
    'P1',
    makeTestRng(12030),
    catalog
  );
  assert.notEqual(
    soloLockPick.type,
    'PLAY_FROM_HAND',
    'Expected bot NOT to spend 6 Cheers playing a Minion into automatic self-Sidelining while Solo Champion is active'
  );

  const confidentCombatant = findByNameOrThrow('Confident Combatant');
  const oppPalisade = makeBoardInstance('opp-pal', findByNameOrThrow('Palisade'), 'P2', 'front', 0, false);
  const confidentL4State: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('AR030')),
        frontSlots: [
          makeBoardInstance('ar-conf', confidentCombatant, 'P1', 'front', 0, false),
          makeBoardInstance('ar-ally', crowdDrawer, 'P1', 'front', 1, false),
          null,
        ],
      },
      P2: {
        ...arL4Base.players.P2,
        deck: Array.from({ length: 15 }, () => getCardOrThrow('KG027')),
        frontSlots: [oppPalisade, null, null],
      },
    },
  };
  const confPick = bot.chooseAction(
    confidentL4State,
    getLegalActions(confidentL4State, catalog).actions,
    'P1',
    makeTestRng(12040),
    catalog
  );
  assert.notEqual(
    confPick.type,
    'ACTIVATE_BOARD_ABILITY',
    'Expected Confident Combatant under Arena [L4] with another friendly Front minion NOT to hand target selection to opponent'
  );

  // 3. Sorcerers Overload E (Obl), Reconstitute 3-MP Load, Exhausted-Drain Anti-Park, & Implode 0-ATK Wall Conservation:
  const srL4Base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const overload = findByNameOrThrow('Overload');
  const overloadEndState: MatchState = {
    ...srL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'E',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...srL4Base.players.P1,
        hand: [],
        discard: [makeMp(), makeMp(), makeMp(), makeMp()],
        oblivion: [overload],
        deck: Array.from({ length: 20 }, () => getCardOrThrow('SR030')),
      },
      P2: {
        ...srL4Base.players.P2,
        deck: Array.from({ length: 20 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const oblPick = bot.chooseAction(
    overloadEndState,
    getLegalActions(overloadEndState, catalog).actions,
    'P1',
    makeTestRng(12050),
    catalog
  );
  assert.equal(
    oblPick.type,
    'ACTIVATE_OBLIVION_ABILITY',
    `Expected Sorcerers L4 at End phase with 4 Discard MP and healthy deck to activate Overload E (Obl), got ${oblPick.type}`
  );

  // Also verify Overload S (Exh) STILL fires in Start phase even when Hand already holds >= 2 non-MP spells (never clogging Back slots)!
  const enshroudForStart = findByNameOrThrow('Enshroud');
  const overloadStartNonEmptyHand: MatchState = {
    ...srL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'S',
    turnNumber: 6,
    fastSim: true,
    players: {
      P1: {
        ...srL4Base.players.P1,
        hand: [overload, enshroudForStart],
        discard: [makeMp(), makeMp(), makeMp()],
        oblivion: [overload],
        deck: Array.from({ length: 20 }, () => getCardOrThrow('SR016')),
        backSlots: [makeBoardInstance('sr-ov-s2', overload, 'P1', 'back', 0, false), null, null, null, null],
      },
      P2: {
        ...srL4Base.players.P2,
        deck: Array.from({ length: 20 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const ovStartNonEmptyPick = bot.chooseAction(
    overloadStartNonEmptyHand,
    getLegalActions(overloadStartNonEmptyHand, catalog).actions,
    'P1',
    makeTestRng(12055),
    catalog
  );
  assert.equal(
    ovStartNonEmptyPick.type,
    'ACTIVATE_BOARD_ABILITY',
    `Expected Overload in Start phase to activate S (Exh) Draw 2 even with 2 non-MP spells in hand instead of clogging Back row, got ${ovStartNonEmptyPick.type}`
  );

  const reconstitute = findByNameOrThrow('Reconstitute');
  const implode = findByNameOrThrow('Implode');
  const reconstituteFuelState: MatchState = {
    ...srL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...srL4Base.players.P1,
        hand: [makeMp(), makeMp(), makeMp()],
        discard: [],
        oblivion: [implode, overload],
        deck: Array.from({ length: 20 }, () => getCardOrThrow('SR030')),
        backSlots: [makeBoardInstance('sr-rec', reconstitute, 'P1', 'back', 0, false), null, null, null, null],
      },
      P2: {
        ...srL4Base.players.P2,
        deck: Array.from({ length: 20 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const recFuelPick = bot.chooseAction(
    reconstituteFuelState,
    getLegalActions(reconstituteFuelState, catalog).actions,
    'P1',
    makeTestRng(12060),
    catalog
  );
  assert.equal(
    recFuelPick.type,
    'ATTACH_MP_BATCH',
    `Expected Sorcerers L4 with unexhausted 0-MP Reconstitute and [Implode, Overload] in Oblivion to load 3 MP onto Reconstitute, got ${recFuelPick.type}`
  );

  const enshroud = findByNameOrThrow('Enshroud');
  const exhaustedDrainDrawState: MatchState = {
    ...srL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...srL4Base.players.P1,
        hand: [makeMp(), makeMp(), makeMp()],
        discard: [makeMp(), makeMp()],
        deck: Array.from({ length: 20 }, () => getCardOrThrow('SR016')),
        backSlots: [makeBoardInstance('sr-ens-exh', enshroud, 'P1', 'back', 0, true), null, null, null, null],
      },
      P2: {
        ...srL4Base.players.P2,
        deck: Array.from({ length: 20 }, () => getCardOrThrow('KG027')),
      },
    },
  };
  const exhDrainPick = bot.chooseAction(
    exhaustedDrainDrawState,
    getLegalActions(exhaustedDrainDrawState, catalog).actions,
    'P1',
    makeTestRng(12070),
    catalog
  );
  assert.equal(
    exhDrainPick.type === 'ACTIVATE_FACTION_RULE' ? exhDrainPick.ruleId : exhDrainPick.type,
    'SORCERERS_GR_DISCARD_3MP_DRAW_1',
    `Expected empty-handed Sorcerers L4 NOT to pre-park MP onto already-exhausted Enshroud over 3 MP -> Draw 1, got ${JSON.stringify(exhDrainPick)}`
  );

  const implodeVsZeroAtkWallState: MatchState = {
    ...srL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...srL4Base.players.P1,
        hand: [implode, makeMp(), makeMp()],
        discard: [makeMp()],
        deck: Array.from({ length: 20 }, () => getCardOrThrow('SR030')),
      },
      P2: {
        ...srL4Base.players.P2,
        deck: Array.from({ length: 20 }, () => getCardOrThrow('KG027')),
        frontSlots: [oppPalisade, null, null],
      },
    },
  };
  const impWallPick = bot.chooseAction(
    implodeVsZeroAtkWallState,
    getLegalActions(implodeVsZeroAtkWallState, catalog).actions,
    'P1',
    makeTestRng(12080),
    catalog
  );
  assert.notEqual(
    impWallPick.type,
    'ACTIVATE_HAND_ABILITY',
    'Expected Pure Sorcerers L4 NOT to burn 1-shot Implode (Hand) on a 0-ATK Palisade wall when Back-row Drain ceiling is available'
  );
});

test('Arena 30-Card Bot Mastery: Clowns discard gate, Showoff attack-then-Use, Eager giant-slay, Dino first-play & Excite anti-lock', () => {
  const findByNameOrThrow = (name: string): CardDefinition => {
    const found = dataset.playableCards.find((c) => c.name === name);
    if (!found) throw new Error(`Missing card ${name}`);
    return found;
  };
  const bot = createHybridBot({ genome: CHAMPION_GENOME });
  const arL4Base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 4, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );

  const clowns = findByNameOrThrow('Send in the Clowns');
  const showoff = findByNameOrThrow('Showoff');
  const eager = findByNameOrThrow('Eager Combatant');
  const dino = findByNameOrThrow('Desperation Dinosaur');
  const excite = findByNameOrThrow('Excite Crowd');
  const cheapShotter = findByNameOrThrow('Cheap Shotter');
  const lostCrowd = findByNameOrThrow('Lost Crowd Member');
  const wraith = findByNameOrThrow('Starved Wraith');
  const mercenary = findByNameOrThrow('Mercenary');

  // 1. Send in the Clowns NEVER casts into an empty discard pile, and casts eagerly with >= 3 discard cards!
  const emptyDiscClownsState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        resources: { ...arL4Base.players.P1.resources, arenaBoos: 3 },
        hand: [clowns],
        discard: [],
        deck: Array.from({ length: 20 }, () => lostCrowd),
      },
      P2: {
        ...arL4Base.players.P2,
        deck: Array.from({ length: 20 }, () => wraith),
      },
    },
  };
  const emptyClownAct = bot.chooseAction(
    emptyDiscClownsState,
    getLegalActions(emptyDiscClownsState, catalog).actions,
    'P1',
    makeTestRng(13001),
    catalog
  );
  assert.notEqual(
    emptyClownAct.type,
    'PLAY_FROM_HAND',
    'Expected Send in the Clowns NOT to waste 3B on a 0-card discard pile'
  );

  const fullDiscClownsState: MatchState = {
    ...emptyDiscClownsState,
    players: {
      ...emptyDiscClownsState.players,
      P1: {
        ...emptyDiscClownsState.players.P1,
        discard: [lostCrowd, lostCrowd, lostCrowd],
      },
    },
  };
  const fullClownAct = bot.chooseAction(
    fullDiscClownsState,
    getLegalActions(fullDiscClownsState, catalog).actions,
    'P1',
    makeTestRng(13002),
    catalog
  );
  assert.equal(
    fullClownAct.type,
    'PLAY_FROM_HAND',
    'Expected Send in the Clowns to cast eagerly when 3 cards are in discard'
  );

  // 2. Showoff attacks FIRST while unexhausted in Combat, then pops C (Use) +2 Boos after exhausting!
  const readyShowoffState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        hand: [cheapShotter],
        deck: Array.from({ length: 20 }, () => lostCrowd),
        frontSlots: [makeBoardInstance('ar-show', showoff, 'P1', 'front', 0, false), null, null],
      },
      P2: {
        ...arL4Base.players.P2,
        deck: Array.from({ length: 20 }, () => wraith),
      },
    },
  };
  const showAct1 = bot.chooseAction(
    readyShowoffState,
    getLegalActions(readyShowoffState, catalog).actions,
    'P1',
    makeTestRng(13003),
    catalog
  );
  assert.equal(
    showAct1.type,
    'DECLARE_ATTACK',
    `Expected unexhausted Showoff to attack BEFORE setting ATK to 0 via C (Use), got ${showAct1.type}`
  );

  // 3. Eager Combatant (2/1 with +1 temporary EOT ATK) takes its 1-for-1 giant-slayer kill on 3/4 Mercenary!
  const eagerInst = {
    ...makeBoardInstance('ar-eager', eager, 'P1', 'front', 0, false),
    tempAtkDeltaUntilEot: 1,
  };
  const eagerVsWraithState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        hand: [cheapShotter],
        deck: Array.from({ length: 20 }, () => lostCrowd),
        frontSlots: [eagerInst, null, null],
      },
      P2: {
        ...arL4Base.players.P2,
        deck: Array.from({ length: 20 }, () => wraith),
        frontSlots: [makeBoardInstance('kg-merc', mercenary, 'P2', 'front', 0, true), null, null],
      },
    },
  };
  const eagerAct = bot.chooseAction(
    eagerVsWraithState,
    getLegalActions(eagerVsWraithState, catalog).actions,
    'P1',
    makeTestRng(13004),
    catalog
  );
  assert.equal(
    eagerAct.type,
    'DECLARE_ATTACK',
    `Expected 2/1 Eager Combatant to giant-slay 3/4 Mercenary instead of forfeiting EOT +1 ATK, got ${eagerAct.type}`
  );

  // 4. Desperation Dinosaur (12B) plays FIRST before Showoff (2B) when 14B is available!
  const dinoBeforeFillerState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 6,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        resources: { ...arL4Base.players.P1.resources, arenaBoos: 14 },
        hand: [showoff, dino],
        discard: Array.from({ length: 8 }, () => lostCrowd),
        deck: Array.from({ length: 18 }, () => dino),
      },
      P2: {
        ...arL4Base.players.P2,
        deck: Array.from({ length: 20 }, () => wraith),
        frontSlots: [makeBoardInstance('sr-wr2', wraith, 'P2', 'front', 0, true), null, null],
      },
    },
  };
  const dinoFirstAct = bot.chooseAction(
    dinoBeforeFillerState,
    getLegalActions(dinoBeforeFillerState, catalog).actions,
    'P1',
    makeTestRng(13005),
    catalog
  );
  assert.equal(dinoFirstAct.type, 'PLAY_FROM_HAND');
  if (dinoFirstAct.type === 'PLAY_FROM_HAND') {
    assert.equal(
      dinoFirstAct.handIndex,
      1,
      'Expected Desperation Dinosaur (handIndex 1) to be sequenced BEFORE Showoff (handIndex 0) so Dino (Play) does not wipe Showoff'
    );
  }

  // 5. Excite Crowd (0) does NOT self-lock a Boo-heavy hand (Cheap Shotter 3B + Send in the Clowns 3B)!
  const exciteBooLockState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        hand: [excite, cheapShotter, clowns],
        discard: [lostCrowd, lostCrowd, lostCrowd],
        deck: Array.from({ length: 20 }, () => cheapShotter),
      },
      P2: {
        ...arL4Base.players.P2,
        deck: Array.from({ length: 20 }, () => wraith),
      },
    },
  };
  const excitePick = bot.chooseAction(
    exciteBooLockState,
    getLegalActions(exciteBooLockState, catalog).actions,
    'P1',
    makeTestRng(13006),
    catalog
  );
  assert.notEqual(
    excitePick.type,
    'PLAY_FROM_HAND',
    'Expected Excite Crowd NOT to be played when remaining hand is Boo-only (Cheap Shotter + Send in the Clowns)'
  );
});

test('Arena Iteration-3 Mastery: Double-Dino wall-clear, anti-self-wipe, 12-tap Draw Headline, Halftime pool taps, 3/3 slot trades & T1 Rile->Opening', () => {
  const findByNameOrThrow = (name: string): CardDefinition => {
    const found = dataset.playableCards.find((c) => c.name === name);
    if (!found) throw new Error(`Missing card ${name}`);
    return found;
  };
  const makeCrowdInst = (id: string, underCard: CardDefinition, slotIdx: number, exhausted = false) =>
    makeBoardInstance(
      id,
      { ...underCard, isMpCard: false, faceState: 'CROWD_MEMBER', originalOwner: 'P1' },
      'P1',
      'back',
      slotIdx,
      exhausted,
      { currentAtk: null, currentHp: null, maxHp: null, currentDur: null }
    );

  const bot = createHybridBot({ genome: CHAMPION_GENOME });
  const arL4Base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 4, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );

  const dino = findByNameOrThrow('Desperation Dinosaur');
  const fanFavorite = findByNameOrThrow('Fan Favorite');
  const comebackChamp = findByNameOrThrow('Comeback Champ');
  const halftimeShow = findByNameOrThrow('Halftime Show');
  const clowns = findByNameOrThrow('Send in the Clowns');
  const showoff = findByNameOrThrow('Showoff');
  const tiredCombatant = findByNameOrThrow('Tired Combatant');
  const lostCrowd = findByNameOrThrow('Lost Crowd Member');
  const eventOrganizer = findByNameOrThrow('Event Organizer');
  const openingCombatant = findByNameOrThrow('Opening Combatant');
  const rileCrowd = findByNameOrThrow('Rile Crowd');
  const cheapShotter = findByNameOrThrow('Cheap Shotter');
  const knight = findByNameOrThrow('Knight');
  const wizard = findByNameOrThrow('Wizard');
  const crossbowman = findByNameOrThrow('Crossbowman');

  // Helper to resolve P1's phase while P2 passively passes priority / picks option 0 on opponent prompts
  const stepActorUntilPhaseChanges = (initial: MatchState, seedBase: number, maxSteps = 50): { state: MatchState; firstAction: MatchAction | null } => {
    let cur = initial;
    const startPhase = initial.phase;
    let firstAction: MatchAction | null = null;
    for (let step = 0; step < maxSteps && cur.stage === 'ACTIVE' && cur.phase === startPhase; step++) {
      const { actor, actions } = getLegalActions(cur, catalog);
      if (!actor || actions.length === 0) break;
      let chosen: MatchAction;
      if (actor === 'P1') {
        chosen = bot.chooseAction(cur, actions, 'P1', makeTestRng(seedBase + step), catalog);
        if (!firstAction) firstAction = chosen;
      } else {
        chosen = actions.find((a) => a.type === 'PASS_PRIORITY') ?? actions[0];
      }
      cur = dispatchMatchAction(cur, chosen, catalog);
    }
    return { state: cur, firstAction };
  };

  // --- Fix #1: Multi-Attacker Wall-Clearing & Wounded Desperation Dinosaur Combat Refill ---
  const woundedDino1 = {
    ...makeBoardInstance('dino-w1', dino, 'P1', 'front', 0, false),
    currentHp: 3,
  };
  const woundedDino2 = {
    ...makeBoardInstance('dino-w2', dino, 'P1', 'front', 1, false),
    currentHp: 4,
  };
  const readyShowoff = makeBoardInstance('show-c1', showoff, 'P1', 'front', 2, false);
  const wallClearCombatState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 8,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        life: 8,
        hand: [],
        discard: Array.from({ length: 16 }, () => lostCrowd),
        deck: Array.from({ length: 15 }, () => lostCrowd),
        frontSlots: [woundedDino1, woundedDino2, readyShowoff],
      },
      P2: {
        ...arL4Base.players.P2,
        life: 10,
        deck: Array.from({ length: 15 }, () => knight),
        frontSlots: [
          makeBoardInstance('opp-knight', knight, 'P2', 'front', 0, true),
          makeBoardInstance('opp-wiz', wizard, 'P2', 'front', 1, true),
          null,
        ],
      },
    },
  };
  const { state: afterWallClear, firstAction: firstWallAttack } = stepActorUntilPhaseChanges(
    wallClearCombatState,
    14001
  );
  assert.ok(
    firstWallAttack?.type === 'DECLARE_ATTACK' &&
      !(firstWallAttack.attackerInstanceId.startsWith('dino-') && firstWallAttack.targetInstanceId === 'opp-wiz'),
    `Expected P1 not to waste an 8-ATK Dinosaur on 1/2 Wizard while 2/3 Showoff is ready, got ${JSON.stringify(firstWallAttack)}`
  );
  const remOppBlockers = afterWallClear.players.P2.frontSlots.filter((s) => s !== null).length;
  assert.equal(remOppBlockers, 0, 'Expected P1 to clear both 4/4 Knight and 1/2 Wizard blockers');
  assert.equal(
    afterWallClear.players.P2.life,
    2,
    `Expected P1 to push 8 face damage (10 -> 2 HP) after clearing blockers, got ${afterWallClear.players.P2.life}`
  );
  const refilledCrowds = afterWallClear.players.P1.backSlots.filter(
    (s) => s !== null && s.card.faceState === 'CROWD_MEMBER'
  ).length;
  assert.ok(
    refilledCrowds >= 15,
    `Expected double Dinosaur Combat swings to refill >= 15 Crowd Members from Discard, got ${refilledCrowds}`
  );

  // --- Fix #2: Never Self-Wipe Crowds From Hand Over an Active Boss ---
  const fifteenCrowds = Array.from({ length: 15 }, (_, idx) =>
    makeCrowdInst(`cw-hold-${idx}`, lostCrowd, idx, false)
  );
  const selfWipeTrapGroupState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 9,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        life: 9,
        resources: { ...arL4Base.players.P1.resources, arenaBoos: 12 },
        hand: [dino],
        discard: Array.from({ length: 8 }, () => lostCrowd),
        deck: Array.from({ length: 12 }, () => lostCrowd),
        frontSlots: [
          { ...makeBoardInstance('active-dino', dino, 'P1', 'front', 0, false), currentHp: 8 },
          makeBoardInstance('active-show', showoff, 'P1', 'front', 1, false),
          null,
        ],
        backSlots: fifteenCrowds,
      },
      P2: {
        ...arL4Base.players.P2,
        life: 10,
        deck: Array.from({ length: 15 }, () => knight),
        frontSlots: [
          makeBoardInstance('opp-w1', wizard, 'P2', 'front', 0, true),
          makeBoardInstance('opp-c1', crossbowman, 'P2', 'front', 1, true),
          null,
        ],
      },
    },
  };
  const trapPick = bot.chooseAction(
    selfWipeTrapGroupState,
    getLegalActions(selfWipeTrapGroupState, catalog).actions,
    'P1',
    makeTestRng(14050),
    catalog
  );
  assert.notEqual(
    trapPick.type,
    'PLAY_FROM_HAND',
    'Expected P1 NEVER to self-wipe 15 Crowd Members + Showoff from hand when already controlling an 8/8 Dinosaur'
  );

  // --- Fix #3(a): PLAY_CROWD_MEMBERS_FROM_DISCARD prioritizes high-cost Front Minion bombs over fog/recursion spells ---
  const mixedDiscard = [
    halftimeShow,
    clowns,
    lostCrowd,
    lostCrowd,
    dino,
    fanFavorite,
    comebackChamp,
    lostCrowd,
    lostCrowd,
    lostCrowd,
  ];
  const crowdPromptBase: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 7,
    fastSim: true,
    players: {
      ...arL4Base.players,
      P1: {
        ...arL4Base.players.P1,
        discard: mixedDiscard,
        deck: Array.from({ length: 12 }, () => lostCrowd),
        frontSlots: [makeBoardInstance('dino-src', dino, 'P1', 'front', 0, true), null, null],
      },
    },
  };
  const crowdPromptState: MatchState = {
    ...crowdPromptBase,
    pendingPrompt: {
      kind: 'CHOOSE_TARGETS',
      player: 'P1',
      title: 'Desperation Dinosaur — Play up to 8 Crowd Members from Discard',
      description: 'Choose up to 8 cards from your Discard to put onto your Back as Crowd Members.',
      minTargets: 0,
      maxTargets: 8,
      candidates: mixedDiscard.map((c, index) => ({
        id: `disc-${index}`,
        label: c.name,
        ref: { kind: 'DISCARD_INDEX' as const, owner: 'P1' as const, index },
      })),
      activeOp: { op: 'PLAY_CROWD_MEMBERS_FROM_DISCARD', count: 8 },
      remainingOps: [],
      context: { actor: 'P1', sourceCard: dino, sourceInstanceId: 'dino-src' },
    },
  };
  const crowdPromptPick = bot.chooseAction(
    crowdPromptState,
    getLegalActions(crowdPromptState, catalog).actions,
    'P1',
    makeTestRng(14080),
    catalog
  );
  assert.equal(crowdPromptPick.type, 'RESOLVE_EFFECT_PROMPT');
  if (crowdPromptPick.type === 'RESOLVE_EFFECT_PROMPT') {
    const pickedIds = new Set(crowdPromptPick.selectedTargetIds ?? []);
    assert.equal(pickedIds.size, 8, 'Expected P1 to refill the full 8 Crowd Members');
    assert.ok(pickedIds.has('disc-4'), 'Expected Desperation Dinosaur to be prioritized into Crowd');
    assert.ok(pickedIds.has('disc-5'), 'Expected Fan Favorite to be prioritized into Crowd');
    assert.ok(pickedIds.has('disc-6'), 'Expected Comeback Champ to be prioritized into Crowd');
    assert.ok(
      !pickedIds.has('disc-0') && !pickedIds.has('disc-1'),
      `Expected Halftime Show & Send in the Clowns to remain in Discard when discard > 8, got [${Array.from(pickedIds).join(', ')}]`
    );
  }

  // --- Fix #3(b): 12-tap Draw-phase ARENA_D_HEADLINE flips facedown Dino #2 alongside destroy-immune Dino #1 ---
  const drawHeadlineCrowds = [
    ...Array.from({ length: 11 }, (_, idx) => makeCrowdInst(`cw-d-${idx}`, lostCrowd, idx, false)),
    makeCrowdInst('cw-dino-2', dino, 11, false),
  ];
  const drawDoubleDinoState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'D',
    turnNumber: 8,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        life: 9,
        hand: [lostCrowd, lostCrowd],
        discard: Array.from({ length: 8 }, () => lostCrowd),
        deck: Array.from({ length: 12 }, () => lostCrowd),
        frontSlots: [makeBoardInstance('dino-1', dino, 'P1', 'front', 0, false), null, null],
        backSlots: drawHeadlineCrowds,
      },
      P2: {
        ...arL4Base.players.P2,
        life: 10,
        deck: Array.from({ length: 15 }, () => knight),
        frontSlots: [makeBoardInstance('opp-k-d', knight, 'P2', 'front', 0, true), null, null],
      },
    },
  };
  const { state: afterDrawHeadline } = stepActorUntilPhaseChanges(drawDoubleDinoState, 14100);
  const activeDinosOnFront = afterDrawHeadline.players.P1.frontSlots.filter(
    (s) => s !== null && s.card.name === 'Desperation Dinosaur' && !s.exhausted
  ).length;
  assert.equal(
    activeDinosOnFront,
    2,
    `Expected P1 to tap 12 Crowds in Draw phase and Headline Dino #2 alongside destroy-immune Dino #1 (both surviving!), got ${activeDinosOnFront} Dinosaurs`
  );

  // --- Fix #4(a): Opponent-turn Halftime Show (6C or 6B) taps BOO to match B=2 pool instead of splitting into CHEER ---
  let oppCombatReplyState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    phase: 'C',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        life: 6,
        resources: { ...arL4Base.players.P1.resources, arenaCheers: 0, arenaBoos: 2 },
        hand: [halftimeShow, comebackChamp, eventOrganizer],
        deck: Array.from({ length: 15 }, () => lostCrowd),
        backSlots: [
          makeCrowdInst('opp-cw-0', lostCrowd, 0, false),
          makeCrowdInst('opp-cw-1', lostCrowd, 1, false),
          makeCrowdInst('opp-cw-2', lostCrowd, 2, false),
          makeCrowdInst('opp-cw-3', lostCrowd, 3, false),
          null,
        ],
      },
      P2: {
        ...arL4Base.players.P2,
        life: 10,
        deck: Array.from({ length: 15 }, () => knight),
        frontSlots: [
          makeBoardInstance('p2-atk-1', knight, 'P2', 'front', 0, false),
          makeBoardInstance('p2-atk-2', crossbowman, 'P2', 'front', 1, false),
          null,
        ],
      },
    },
  };
  oppCombatReplyState = dispatchMatchAction(
    oppCombatReplyState,
    {
      type: 'DECLARE_ATTACK',
      player: 'P2',
      attackerInstanceId: 'p2-atk-1',
      targetPlayer: 'P1',
      targetInstanceId: null,
    },
    catalog
  );
  let halftimeCast = false;
  for (let step = 0; step < 20 && (oppCombatReplyState.replyChain.active || oppCombatReplyState.pendingPrompt); step++) {
    const { actor, actions } = getLegalActions(oppCombatReplyState, catalog);
    if (!actor || actions.length === 0) break;
    const chosen =
      actor === 'P1'
        ? bot.chooseAction(oppCombatReplyState, actions, 'P1', makeTestRng(14200 + step), catalog)
        : actions.find((a) => a.type === 'PASS_PRIORITY') ?? actions[0];
    if (actor === 'P1' && chosen.type === 'PLAY_FROM_HAND') {
      halftimeCast = true;
    }
    oppCombatReplyState = dispatchMatchAction(oppCombatReplyState, chosen, catalog);
  }
  assert.ok(
    halftimeCast,
    'Expected P1 at B=2 + 4 ready Crowds to tap 4 BOOs (-> 6B) and cast Halftime Show during opponent Combat despite holding Cheer cards'
  );

  // --- Fix #4(b): Own-turn Just-In-Time Crowd tapping preserves unspent Crowds for opponent-turn Halftime Show ---
  const jitGroupState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 6,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        hand: [showoff, halftimeShow],
        deck: Array.from({ length: 15 }, () => lostCrowd),
        backSlots: Array.from({ length: 12 }, (_, idx) =>
          makeCrowdInst(`jit-cw-${idx}`, lostCrowd, idx, false)
        ),
      },
      P2: {
        ...arL4Base.players.P2,
        deck: Array.from({ length: 15 }, () => knight),
        frontSlots: [makeBoardInstance('p2-k-jit', knight, 'P2', 'front', 0, true), null, null],
      },
    },
  };
  const { state: afterJitGroup } = stepActorUntilPhaseChanges(jitGroupState, 14300);
  const showoffDeployed = afterJitGroup.players.P1.frontSlots.some((s) => s?.card.name === 'Showoff');
  const remReadyCrowdsAfterJit = afterJitGroup.players.P1.backSlots.filter(
    (s) => s !== null && s.card.faceState === 'CROWD_MEMBER' && !s.exhausted
  ).length;
  assert.ok(showoffDeployed, 'Expected P1 to deploy Showoff (2B) in Group');
  assert.equal(
    remReadyCrowdsAfterJit,
    10,
    `Expected P1 to tap ONLY 2 Crowds for Showoff and preserve 10 unexhausted Crowds for opponent-turn Halftime Show, got ${remReadyCrowdsAfterJit}`
  );

  // --- Fix #5: 3/3 Full-Front Combat Slot-Clearing & Cheer-Farming Trades Unlock 6C Comeback Champ in Regroup ---
  const fullFrontTradeState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        hand: [comebackChamp],
        deck: Array.from({ length: 15 }, () => lostCrowd),
        frontSlots: [
          { ...makeBoardInstance('p1-tc-ready', tiredCombatant, 'P1', 'front', 0, false), currentHp: 1 },
          { ...makeBoardInstance('p1-tc-exh', tiredCombatant, 'P1', 'front', 1, true), currentHp: 3, maxHp: 3 },
          makeBoardInstance('p1-lcm-ready', lostCrowd, 'P1', 'front', 2, false),
        ],
        backSlots: Array.from({ length: 4 }, (_, idx) =>
          makeCrowdInst(`tr-cw-${idx}`, lostCrowd, idx, false)
        ),
      },
      P2: {
        ...arL4Base.players.P2,
        deck: Array.from({ length: 15 }, () => knight),
        frontSlots: [
          makeBoardInstance('p2-wiz-tr', wizard, 'P2', 'front', 0, true),
          makeBoardInstance('p2-cb-tr', crossbowman, 'P2', 'front', 1, true),
          null,
        ],
      },
    },
  };
  const { state: afterTradeCombat } = stepActorUntilPhaseChanges(fullFrontTradeState, 14400);
  const { state: afterTradeRegroup } = stepActorUntilPhaseChanges(afterTradeCombat, 14450);
  const landedComeback = afterTradeRegroup.players.P1.frontSlots.some(
    (s) => s?.card.name === 'Comeback Champ'
  );
  assert.ok(
    landedComeback,
    'Expected P1 at 3/3 Front + 4 Crowds to trade expendable <=2/2 units in Combat for +2 Cheers & open slots, then slam 6C Comeback Champ in Regroup'
  );

  // --- Fix #6: Pure-Boo Turn-1 Rile Crowd (0) sequences BEFORE Opening Combatant (0) to convert first-blood Cheer -> Boo ---
  const t1PureBooState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    firstPlayer: 'P2',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 1,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        hand: [openingCombatant, rileCrowd, cheapShotter],
        deck: Array.from({ length: 15 }, () => cheapShotter),
        backSlots: [makeCrowdInst('t1-cw-0', lostCrowd, 0, false), null, null, null, null],
      },
      P2: {
        ...arL4Base.players.P2,
        deck: Array.from({ length: 15 }, () => wizard),
        frontSlots: [makeBoardInstance('p2-t1-wiz', wizard, 'P2', 'front', 0, true), null, null],
      },
    },
  };
  const { state: afterT1BooGroup, firstAction: firstT1BooAct } = stepActorUntilPhaseChanges(
    t1PureBooState,
    14500
  );
  assert.ok(
    firstT1BooAct?.type === 'PLAY_FROM_HAND' && firstT1BooAct.handIndex === 1,
    `Expected Turn-1 pure-Boo hand to deploy Rile Crowd (handIndex 1) BEFORE Opening Combatant (handIndex 0), got ${JSON.stringify(firstT1BooAct)}`
  );
  const cheapShotterLandedT1 = afterT1BooGroup.players.P1.frontSlots.some(
    (s) => s?.card.name === 'Cheap Shotter'
  );
  assert.ok(
    cheapShotterLandedT1,
    'Expected Rile Crowd (+1B) -> Opening Combatant (+1C converted to +1B) + 1 Crowd tap (+1B) to land 3B Cheap Shotter on Turn 1'
  );

  // --- Bonus Guard: Arena [L4] Double-Dinosaur avoids attacking an active enemy attack-redirector (Noble) first when Mercenary is present ---
  const noble = findByNameOrThrow('Noble');
  const mercenary = findByNameOrThrow('Mercenary');
  const doubleDinoVsNobleState: MatchState = {
    ...arL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'C',
    turnNumber: 9,
    fastSim: true,
    players: {
      P1: {
        ...arL4Base.players.P1,
        hand: [],
        discard: Array.from({ length: 12 }, () => lostCrowd),
        deck: Array.from({ length: 12 }, () => lostCrowd),
        frontSlots: [
          makeBoardInstance('dd-1', dino, 'P1', 'front', 0, false),
          makeBoardInstance('dd-2', dino, 'P1', 'front', 1, false),
          null,
        ],
      },
      P2: {
        ...arL4Base.players.P2,
        resources: { ...arL4Base.players.P2.resources, kingdomLv: 6 },
        deck: Array.from({ length: 12 }, () => knight),
        frontSlots: [
          makeBoardInstance('opp-noble', noble, 'P2', 'front', 0, true),
          makeBoardInstance('opp-merc', mercenary, 'P2', 'front', 1, true),
          null,
        ],
      },
    },
  };
  const vsNoblePick = bot.chooseAction(
    doubleDinoVsNobleState,
    getLegalActions(doubleDinoVsNobleState, catalog).actions,
    'P1',
    makeTestRng(14600),
    catalog
  );
  assert.equal(vsNoblePick.type, 'DECLARE_ATTACK');
  if (vsNoblePick.type === 'DECLARE_ATTACK') {
    assert.equal(
      vsNoblePick.targetInstanceId,
      'opp-merc',
      'Expected 8/10 Dinosaur under Arena [L4] to clear non-redirecting Mercenary instead of swinging into Noble (which redirects Dino #1 into Dino #2!)'
    );
  }
});

test('Live-Playtest Card Play Window Sync: (a) cost-denial Reply fizzles, (b) Pay lock-in & CANCEL_PAY/CANCEL_PROMPT anti-loop, (c) smart L4 CN & Multi-Store Power costs, (d) L2+ Herald Past-vs-Future choice, and (e) chained Chronite flip horizons', () => {
  const bot = createHybridBot({ genome: CHAMPION_GENOME });

  const drainWithBots = (initial: MatchState, seedBase: number, maxSteps = 16): MatchState => {
    let cur = initial;
    for (let step = 0; step < maxSteps && cur.stage === 'ACTIVE'; step++) {
      if (!cur.pendingPrompt && !cur.replyChain.active) break;
      const { actor, actions } = getLegalActions(cur, catalog);
      if (!actor || actions.length === 0) break;
      const chosen = bot.chooseAction(cur, actions, actor, makeTestRng(seedBase + step), catalog);
      cur = dispatchMatchAction(cur, chosen, catalog);
      assert.equal(cur.lastError, null, `Unexpected lastError at step ${step}: ${cur.lastError}`);
    }
    return cur;
  };

  const mp = (): CardDefinition => ({ ...getCardOrThrow('SR001'), isMpCard: true, faceState: 'MP' });

  // --- (a1) Cost-denial Reply: P2 destroys P1's lone Gene Hunters Absorb Husk during Replies -> fizzles A1 play back to P1's hand! ---
  const ghA1Play = dataset.playableCards.find(
    (c) =>
      c.faction === 'Gene Hunters' &&
      c.cost.trim() === 'A1' &&
      (c.loyaltyLevel ?? 0) <= 4 &&
      (c.region === 'Front' || c.region === 'Any')
  );
  assert.ok(ghA1Play, 'Expected an A1 Gene Hunters threat');

  const ghVsSrBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 4, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const loneHusk = makeBoardInstance(
    'sole-husk',
    makeHuskCardDefinition(getCardOrThrow('KG030'), 'P1'),
    'P1',
    'front',
    0,
    false
  );
  const p2DispelOnBoard = {
    ...makeBoardInstance('p2-dispel', getCardOrThrow('SR009'), 'P2', 'back', 0, false),
    attachedMp: [mp(), mp(), mp(), mp()],
  };
  let sFizzleHusk: MatchState = {
    ...ghVsSrBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...ghVsSrBase.players.P1,
        frontSlots: [loneHusk, null, null],
        hand: [{ ...ghA1Play, originalOwner: 'P1' }],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG030')),
      },
      P2: {
        ...ghVsSrBase.players.P2,
        backSlots: [p2DispelOnBoard, null, null],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('SR001')),
      },
    },
  };
  // P1 reveals A1 threat onto Reply Chain (lone Husk still alive on board!), then passes priority to P2
  sFizzleHusk = dispatchMatchAction(
    sFizzleHusk,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 },
    catalog
  );
  assert.equal(sFizzleHusk.replyChain.active, true);
  if (sFizzleHusk.priorityPlayer === 'P1') {
    sFizzleHusk = dispatchMatchAction(sFizzleHusk, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  }
  assert.equal(sFizzleHusk.priorityPlayer, 'P2');

  const p2ReplyActions = getLegalActions(sFizzleHusk, catalog).actions;
  const p2ReplyChoice = bot.chooseAction(sFizzleHusk, p2ReplyActions, 'P2', makeTestRng(15001), catalog);
  assert.equal(
    p2ReplyChoice.type,
    'ACTIVATE_BOARD_ABILITY',
    `Expected P2 to Reply with Repliable Dispel G/R (Exh) to destroy P1's lone Absorb Husk, got ${JSON.stringify(p2ReplyChoice)}`
  );
  sFizzleHusk = dispatchMatchAction(sFizzleHusk, p2ReplyChoice, catalog);
  sFizzleHusk = drainWithBots(sFizzleHusk, 15010);

  assert.equal(findBoardInstance(sFizzleHusk, 'sole-husk'), null, 'Lone Absorb Husk destroyed in Replies');
  assert.equal(sFizzleHusk.players.P1.frontSlots[1], null, 'Fizzled A1 threat never entered Front');
  assert.equal(sFizzleHusk.players.P1.hand.length, 1, 'Fizzled A1 threat returned cleanly to P1 hand');
  assert.equal(sFizzleHusk.players.P1.hand[0]?.id, ghA1Play.id);

  // --- (a2) Cost-denial target selection on multi-target board: P2 destroys P1's staged KG007 Wealth over a 2/2 Front minion to fizzle LV4 Noble! ---
  const kgVsSrBase = createInitialMatchState(
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 0, Sorcerers: 4, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const stagedWealth = makeBoardInstance('p1-wealth', getCardOrThrow('KG007'), 'P1', 'back', 0, false);
  const frontDistractor = makeBoardInstance('p1-front', getCardOrThrow('KG025'), 'P1', 'front', 0, true);
  const nobleCard = getCardOrThrow('KG016');
  const nobleLv = parseInt(nobleCard.cost.replace(/[^0-9]/g, ''), 10);
  const nobleRow = nobleCard.region === 'Back' ? 'back' : 'front';
  let sFizzleWealth: MatchState = {
    ...kgVsSrBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...kgVsSrBase.players.P1,
        resources: { ...kgVsSrBase.players.P1.resources, kingdomLv: nobleLv - 1 },
        frontSlots: [frontDistractor, null, null],
        backSlots: [stagedWealth, null, null],
        hand: [nobleCard],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG030')),
      },
      P2: {
        ...kgVsSrBase.players.P2,
        backSlots: [
          {
            ...makeBoardInstance('p2-dispel2', getCardOrThrow('SR009'), 'P2', 'back', 0, false),
            attachedMp: [mp(), mp(), mp(), mp()],
          },
          null,
          null,
        ],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('SR001')),
      },
    },
  };
  sFizzleWealth = dispatchMatchAction(
    sFizzleWealth,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'p1-wealth', abilityId: 'kg007-g-pay' },
    catalog
  );
  sFizzleWealth = dispatchMatchAction(
    sFizzleWealth,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: nobleRow, slotIndex: 1 },
    catalog
  );
  assert.equal(sFizzleWealth.lastError, null, sFizzleWealth.lastError ?? '');
  assert.equal(sFizzleWealth.replyChain.active, true);
  if (sFizzleWealth.priorityPlayer === 'P1') {
    sFizzleWealth = dispatchMatchAction(sFizzleWealth, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  }
  const p2WealthReply = bot.chooseAction(
    sFizzleWealth,
    getLegalActions(sFizzleWealth, catalog).actions,
    'P2',
    makeTestRng(15030),
    catalog
  );
  assert.equal(p2WealthReply.type, 'ACTIVATE_BOARD_ABILITY');
  sFizzleWealth = dispatchMatchAction(sFizzleWealth, p2WealthReply, catalog);
  sFizzleWealth = drainWithBots(sFizzleWealth, 15040);
  assert.equal(
    findBoardInstance(sFizzleWealth, 'p1-wealth'),
    null,
    'Expected P2 Reply to destroy P1 staged Wealth to strip Pay 1'
  );
  const nobleSlots = nobleRow === 'back' ? sFizzleWealth.players.P1.backSlots : sFizzleWealth.players.P1.frontSlots;
  assert.equal(nobleSlots[1], null, 'Noble fizzled after staged Wealth died in Replies');
  assert.equal(sFizzleWealth.players.P1.hand[0]?.id, 'KG016', 'Fizzled Noble returned cleanly to P1 hand');

  // --- (a3) SR015 Lockdown (Hand) silences an incoming high-impact engine Building (KG011 Keep) on stack -> opponent STILL pays cost for a silenced body! ---
  let sLockdownStack: MatchState = {
    ...kgVsSrBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...kgVsSrBase.players.P1,
        resources: { ...kgVsSrBase.players.P1.resources, kingdomLv: 6 },
        frontSlots: [
          makeBoardInstance('k-f1', getCardOrThrow('KG025'), 'P1', 'front', 0, false),
          makeBoardInstance('k-f2', getCardOrThrow('KG025'), 'P1', 'front', 1, false),
          null,
        ],
        hand: [getCardOrThrow('KG011')],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG030')),
      },
      P2: {
        ...kgVsSrBase.players.P2,
        life: 6,
        hand: [getCardOrThrow('SR015'), mp(), mp()],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('SR001')),
      },
    },
  };
  sLockdownStack = dispatchMatchAction(
    sLockdownStack,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  assert.equal(sLockdownStack.lastError, null, sLockdownStack.lastError ?? '');
  if (sLockdownStack.priorityPlayer === 'P1') {
    sLockdownStack = dispatchMatchAction(sLockdownStack, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  }
  const p2LockPick = bot.chooseAction(
    sLockdownStack,
    getLegalActions(sLockdownStack, catalog).actions,
    'P2',
    makeTestRng(15060),
    catalog
  );
  assert.equal(p2LockPick.type, 'ACTIVATE_HAND_ABILITY', 'Expected P2 to fire SR015 Lockdown (Hand) on incoming KG011 Keep');
  sLockdownStack = dispatchMatchAction(sLockdownStack, p2LockPick, catalog);
  sLockdownStack = drainWithBots(sLockdownStack, 15065);
  const silencedEntered = sLockdownStack.players.P1.backSlots.find((s) => s?.card.id === 'KG011');
  assert.ok(silencedEntered, 'Silenced Keep entered Back');
  assert.equal(silencedEntered.effectsDisabled, true, 'Entered Keep has effectsDisabled=true');

  // --- (b) `(Pay)` Lock-In (`KG029 Tax Collector` & `KG007 Wealth`), zero `CANCEL_PAY` oscillation, & `CANCEL_COST_PROMPT` omission ---
  const kgBase = createInitialMatchState(
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const taxCol = makeBoardInstance('tc-1', getCardOrThrow('KG029'), 'P1', 'front', 0, false);
  let sPaySeq: MatchState = {
    ...kgBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...kgBase.players.P1,
        resources: { ...kgBase.players.P1.resources, kingdomLv: 2 },
        frontSlots: [taxCol, null, null],
        // KG025 Man-At-Arms (LV3 Minion) — unlocked at LV2 via Tax Collector Pay 1!
        hand: [getCardOrThrow('KG025')],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG030')),
      },
      P2: {
        ...kgBase.players.P2,
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const firstPayPick = bot.chooseAction(
    sPaySeq,
    getLegalActions(sPaySeq, catalog).actions,
    'P1',
    makeTestRng(15100),
    catalog
  );
  assert.equal(
    firstPayPick.type,
    'ACTIVATE_BOARD_ABILITY',
    `Expected P1 at LV2 to stage Tax Collector Pay 1 for LV3 Man-At-Arms, got ${JSON.stringify(firstPayPick)}`
  );
  sPaySeq = dispatchMatchAction(sPaySeq, firstPayPick, catalog);
  assert.equal(sPaySeq.players.P1.activePayDiscount?.lockedIn, true);

  const lockedActions = getLegalActions(sPaySeq, catalog).actions;
  assert.ok(
    lockedActions.every((a) => a.type === 'PLAY_FROM_HAND'),
    `Expected locked-in Pay with legal matching play to omit CANCEL_PAY, ADVANCE_PHASE, and blocked actions, got ${JSON.stringify(lockedActions)}`
  );
  const secondPayPick = bot.chooseAction(sPaySeq, lockedActions, 'P1', makeTestRng(15101), catalog);
  assert.equal(secondPayPick.type, 'PLAY_FROM_HAND');
  sPaySeq = dispatchMatchAction(sPaySeq, secondPayPick, catalog);
  sPaySeq = drainWithBots(sPaySeq, 15110);
  assert.ok(
    sPaySeq.players.P1.frontSlots.some((s) => s?.card.id === 'KG025'),
    'LV3 Man-At-Arms entered Front cleanly using staged Pay 1'
  );

  // With KG007 Wealth on board and NO benefiting play in hand, bot does NOT sacrifice/stage Wealth;
  // and if locked-in Pay has 0 matching plays, getLegalActions emits ONLY CANCEL_PAY!
  const wealthOnlyState: MatchState = {
    ...kgBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 2,
    fastSim: true,
    players: {
      P1: {
        ...kgBase.players.P1,
        resources: { ...kgBase.players.P1.resources, kingdomLv: 2 },
        backSlots: [makeBoardInstance('w-idle', getCardOrThrow('KG007'), 'P1', 'back', 0, false), null, null],
        hand: [],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG030')),
      },
      P2: {
        ...kgBase.players.P2,
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const idleWealthPick = bot.chooseAction(
    wealthOnlyState,
    getLegalActions(wealthOnlyState, catalog).actions,
    'P1',
    makeTestRng(15120),
    catalog
  );
  assert.equal(idleWealthPick.type, 'ADVANCE_PHASE', 'Bot must not stage Wealth on an empty hand');

  const strandedLockedState = dispatchMatchAction(
    wealthOnlyState,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'w-idle', abilityId: 'kg007-g-pay' },
    catalog
  );
  const strandedLegal = getLegalActions(strandedLockedState, catalog).actions;
  assert.deepEqual(strandedLegal, [{ type: 'CANCEL_PAY', player: 'P1' }]);

  // --- (c) Smart `[L4]` CN & Multi-Store Power cost selection ---
  const cn1PlayCard = dataset.playableCards.find(
    (c) =>
      c.faction === 'Chronites' &&
      c.region === 'Past' &&
      c.cost.trim() === '1CN' &&
      (c.loyaltyLevel ?? 0) <= 4 &&
      !c.effects.toLowerCase().includes("can't be played while in a hand")
  );
  const cantPlayChronite = getCardOrThrow('CN006');
  const playableChroniteBomb = dataset.playableCards.find(
    (c) =>
      c.faction === 'Chronites' &&
      (c.loyaltyLevel ?? 0) >= 3 &&
      !c.effects.toLowerCase().includes("can't be played while in a hand") &&
      c.id !== cn1PlayCard?.id
  );
  assert.ok(cn1PlayCard && cantPlayChronite && playableChroniteBomb);

  const cnL4Base = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 4 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  // (c1) With unplayable-from-hand Chronite in hand + 1 Set-Aside CN card: pitches unplayable hand card to Discard & saves Set-Aside!
  let sCnPitchDead: MatchState = {
    ...cnL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...cnL4Base.players.P1,
        chroniteSetAsideCards: [getCardOrThrow('CN001')],
        hand: [cn1PlayCard, playableChroniteBomb, cantPlayChronite],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('CN001')),
      },
      P2: {
        ...cnL4Base.players.P2,
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  sCnPitchDead = dispatchMatchAction(
    sCnPitchDead,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  assert.equal(sCnPitchDead.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  const cnPromptActions1 = getLegalActions(sCnPitchDead, catalog).actions;
  assert.ok(
    cnPromptActions1.every((a) => a.type !== 'CANCEL_COST_PROMPT'),
    'Pre-commit PLAY_FROM_HAND_CN prompt must omit CANCEL_COST_PROMPT when valid CN choices exist'
  );
  const cnChoice1 = bot.chooseAction(sCnPitchDead, cnPromptActions1, 'P1', makeTestRng(15200), catalog);
  sCnPitchDead = dispatchMatchAction(sCnPitchDead, cnChoice1, catalog);
  sCnPitchDead = drainWithBots(sCnPitchDead, 15205);
  assert.equal(
    sCnPitchDead.players.P1.chroniteSetAsideCards.length,
    1,
    'Expected bot to preserve Set-Aside CN card while pitching unplayable-from-hand Chronite into Discard'
  );
  assert.ok(
    sCnPitchDead.players.P1.discard.some((c) => c.id === cantPlayChronite.id),
    'Unplayable-from-hand Chronite pitched to Discard as CN cost'
  );

  // (c2) With ONLY live playable hand bombs + 1 Set-Aside CN card: spends cn-setaside:0 & preserves playable hand bomb!
  let sCnUseSetAside: MatchState = {
    ...cnL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...cnL4Base.players.P1,
        chroniteSetAsideCards: [getCardOrThrow('CN001')],
        hand: [cn1PlayCard, playableChroniteBomb],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('CN001')),
      },
      P2: {
        ...cnL4Base.players.P2,
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  sCnUseSetAside = dispatchMatchAction(
    sCnUseSetAside,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  const cnChoice2 = bot.chooseAction(
    sCnUseSetAside,
    getLegalActions(sCnUseSetAside, catalog).actions,
    'P1',
    makeTestRng(15210),
    catalog
  );
  sCnUseSetAside = dispatchMatchAction(sCnUseSetAside, cnChoice2, catalog);
  sCnUseSetAside = drainWithBots(sCnUseSetAside, 15215);
  assert.equal(
    sCnUseSetAside.players.P1.chroniteSetAsideCards.length,
    0,
    'Expected bot to spend Set-Aside CN card rather than discard live playable L3+ Chronite bomb'
  );
  assert.ok(
    sCnUseSetAside.players.P1.hand.some((c) => c.id === playableChroniteBomb.id),
    'Playable Chronite bomb preserved in hand'
  );

  // (c3) Multi-Store Machine Power: drains expiring 1-DUR Store before healthy 3-DUR Store!
  const mc2PCard = dataset.playableCards.find(
    (c) =>
      c.faction === 'Machines' &&
      /\b2P\b/i.test(c.cost.trim()) &&
      (c.loyaltyLevel ?? 0) <= 4 &&
      !c.effects.toLowerCase().includes('can only be played')
  );
  assert.ok(mc2PCard);
  const mcBase = createInitialMatchState(
    { Kingdom: 0, Sorcerers: 0, Machines: 4, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
    'MATCH'
  );
  const healthyStore = {
    ...makeBoardInstance('store-healthy', getCardOrThrow('MC004'), 'P1', 'back', 0, false),
    currentDur: 3,
    customCounters: { storedPower: 2 },
  };
  const expiringStore = {
    ...makeBoardInstance('store-expiring', getCardOrThrow('MC004'), 'P1', 'back', 1, false),
    currentDur: 1,
    customCounters: { storedPower: 2 },
  };
  let sStorePwr: MatchState = {
    ...mcBase,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...mcBase.players.P1,
        resources: { ...mcBase.players.P1.resources, machineMaterial: 10, machinePower: 0 },
        backSlots: [healthyStore, expiringStore, null],
        hand: [mc2PCard],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('MC004')),
      },
      P2: {
        ...mcBase.players.P2,
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  sStorePwr = dispatchMatchAction(
    sStorePwr,
    {
      type: 'PLAY_FROM_HAND',
      player: 'P1',
      handIndex: 0,
      row: mc2PCard.region === 'Back' ? 'back' : 'front',
      slotIndex: mc2PCard.region === 'Back' ? 2 : 0,
    },
    catalog
  );
  assert.equal(sStorePwr.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  const pwrPick = bot.chooseAction(
    sStorePwr,
    getLegalActions(sStorePwr, catalog).actions,
    'P1',
    makeTestRng(15230),
    catalog
  );
  sStorePwr = dispatchMatchAction(sStorePwr, pwrPick, catalog);
  sStorePwr = drainWithBots(sStorePwr, 15235);
  assert.equal(
    findBoardInstance(sStorePwr, 'store-expiring')?.instance.customCounters?.storedPower ?? 0,
    0,
    'Expected bot to spend Stored Power from expiring 1-DUR Store first'
  );
  assert.equal(
    findBoardInstance(sStorePwr, 'store-healthy')?.instance.customCounters?.storedPower ?? 0,
    2,
    'Healthy 3-DUR Store kept all 2 Stored Power'
  );

  // --- (d) `[L2]+` Herald Past-vs-Future choice (`CN_COMMIT_HERALD_FACE_CHOICE`) ---
  const cn25 = getCardOrThrow('CN025');
  const cn25Row = cn25.region === 'Future' || cn25.region === 'Front' ? 'front' : 'back';
  let sHeraldChoice: MatchState = {
    ...cnL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...cnL4Base.players.P1,
        life: 6,
        resources: { ...cnL4Base.players.P1.resources, chroniteCn: 6 },
        // CN043 Helpful Chronite (0/2 Past, no Play) <-> CN044 Medic Chronite (1/3 Future, Play: Gain 2 HP!)
        deck: [getCardOrThrow('CN043')],
        hand: [cn25],
      },
      P2: {
        ...cnL4Base.players.P2,
        frontSlots: [makeBoardInstance('p2-threat', getCardOrThrow('KG025'), 'P2', 'front', 0, false), null, null],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  sHeraldChoice = dispatchMatchAction(
    sHeraldChoice,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: cn25Row, slotIndex: 0 },
    catalog
  );
  // Drain until CN_COMMIT_HERALD_FACE_CHOICE prompt opens
  for (let step = 0; step < 6; step++) {
    if (
      sHeraldChoice.pendingPrompt?.kind === 'CHOOSE_OPTION' &&
      sHeraldChoice.pendingPrompt.title.toLowerCase().includes('herald past or future face')
    ) {
      break;
    }
    const { actor, actions } = getLegalActions(sHeraldChoice, catalog);
    if (!actor || actions.length === 0) break;
    const pick = bot.chooseAction(sHeraldChoice, actions, actor, makeTestRng(15300 + step), catalog);
    sHeraldChoice = dispatchMatchAction(sHeraldChoice, pick, catalog);
  }
  assert.equal(sHeraldChoice.pendingPrompt?.kind, 'CHOOSE_OPTION');
  const heraldFacePick = bot.chooseAction(
    sHeraldChoice,
    getLegalActions(sHeraldChoice, catalog).actions,
    'P1',
    makeTestRng(15310),
    catalog
  );
  assert.deepEqual(
    heraldFacePick,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    'Expected CN025 temporary flash-Herald (removeFromGameAfterPlay) at 6 life to pick Past face CN043 (+1 player HP) rather than CN044 whose 1/3 body leaves immediately'
  );

  // (d2) Permanent field Herald (CN057 Respawner G Auto) with 2 Front allies on board picks Future face CN044 (+1 HP to 2 allies + 1/3 Front body & E Auto heal)!
  let sPermHerald: MatchState = {
    ...cnL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'D',
    turnNumber: 3,
    fastSim: true,
    players: {
      P1: {
        ...cnL4Base.players.P1,
        life: 10,
        resources: { ...cnL4Base.players.P1.resources, chroniteCn: 2 },
        frontSlots: [
          makeBoardInstance('ally-1', getCardOrThrow('KG025'), 'P1', 'front', 0, false),
          makeBoardInstance('ally-2', getCardOrThrow('KG025'), 'P1', 'front', 1, false),
          null,
        ],
        backSlots: [makeBoardInstance('resp-57', getCardOrThrow('CN057'), 'P1', 'back', 0, false), null, null],
        hand: [getCardOrThrow('KG030')],
        discard: [getCardOrThrow('CN043')],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('CN001')),
      },
      P2: {
        ...cnL4Base.players.P2,
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  // Advance D -> G to trigger CN057 G (Auto) and step to CN_COMMIT_HERALD_FACE_CHOICE
  sPermHerald = dispatchMatchAction(sPermHerald, { type: 'ADVANCE_PHASE' }, catalog);
  for (let step = 0; step < 8; step++) {
    if (
      sPermHerald.pendingPrompt?.kind === 'CHOOSE_OPTION' &&
      sPermHerald.pendingPrompt.title.toLowerCase().includes('herald past or future face')
    ) {
      break;
    }
    const { actor, actions } = getLegalActions(sPermHerald, catalog);
    if (!actor || actions.length === 0) break;
    const pick = bot.chooseAction(sPermHerald, actions, actor, makeTestRng(15320 + step), catalog);
    sPermHerald = dispatchMatchAction(sPermHerald, pick, catalog);
  }
  assert.equal(sPermHerald.pendingPrompt?.kind, 'CHOOSE_OPTION');
  const permFacePick = bot.chooseAction(
    sPermHerald,
    getLegalActions(sPermHerald, catalog).actions,
    'P1',
    makeTestRng(15340),
    catalog
  );
  assert.deepEqual(
    permFacePick,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    'Expected permanent field Herald (CN057) with 2 Front allies to pick Future face CN044 (+1 HP to 2 allies + permanent 1/3 Front body & E Auto heal)'
  );

  // --- (e) Chained Chronite `0-DUR` Age/Revert Reply Windows (Start -> Draw transition at Chronites [L2]+) resolve cleanly in `simulateAction` without mid-stack truncation ---
  const sMultiFlipDrawEnd: MatchState = {
    ...cnL4Base,
    stage: 'ACTIVE',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'S',
    turnNumber: 4,
    fastSim: true,
    players: {
      P1: {
        ...cnL4Base.players.P1,
        hand: [],
        frontSlots: [
          { ...makeBoardInstance('f-flip-1', getCardOrThrow('CN040'), 'P1', 'front', 0, false), currentDur: 0 },
          { ...makeBoardInstance('f-flip-2', getCardOrThrow('CN040'), 'P1', 'front', 1, false), currentDur: 0 },
          { ...makeBoardInstance('f-flip-3', getCardOrThrow('CN040'), 'P1', 'front', 2, false), currentDur: 0 },
        ],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('CN001')),
      },
      P2: {
        ...cnL4Base.players.P2,
        hand: [],
        deck: Array.from({ length: 12 }, () => getCardOrThrow('KG030')),
      },
    },
  };
  const multiFlipSim = simulateAction(
    sMultiFlipDrawEnd,
    { type: 'ADVANCE_PHASE' },
    'P1',
    catalog,
    { genome: CHAMPION_GENOME }
  );
  assert.equal(multiFlipSim.ok, true, 'simulateAction completed multi-flip Draw->Group transition cleanly');
  assert.equal(multiFlipSim.state.lastError, null);
  assert.equal(
    multiFlipSim.state.replyChain.active,
    false,
    'Expected simulateAction maxStackSteps >= 12 floor to drain all 3 sequential 0-DUR Revert Reply Windows without truncating mid-stack'
  );
  assert.equal(
    multiFlipSim.state.players.P1.backSlots.filter((s) => s?.card.id === 'CN039').length,
    3,
    'All 3 0-DUR Future Chronites reverted cleanly into Past row'
  );
});
