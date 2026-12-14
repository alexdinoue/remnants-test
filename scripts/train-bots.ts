import fs from 'node:fs';
import path from 'node:path';
import { createPlaytestDecks, getDeckScriptCoverage } from '../src/data/playtestDecks';
import { createSeedDataset } from '../src/data/tabs';
import { nextRandomFloat } from '../src/engine/decks';
import type { CardDefinition, DeckList } from '../src/engine/types';
import { classifyDeckProfile, type DeckArchetype } from '../src/sim/ai/archetype';
import {
  BASELINE_GENOME,
  GUIDELINE_GENOME,
  WEIGHT_BOUNDS,
  mutateGenome,
  resolveEffectiveGenome,
  type BotGenome,
  type BotGenomeWeights,
} from '../src/sim/ai/genome';
import { createHybridBot } from '../src/sim/ai/hybridBot';
import {
  computeBradleyTerryElo,
  computeDeadEndPenalty,
  createEmptyDeadEndMetrics,
  mergeDeadEndMetrics,
  runMatchWithTelemetry,
  type BradleyTerryMatchResult,
  type DeadEndMetrics,
} from '../src/sim/ai/telemetry';
import { heuristicBot, type SimBot } from '../src/sim/bots';

const CORE_DECK_IDS = [
  'playtest-even-kingdom',
  'playtest-sr-l4-15-spell-overload-siphon-wraith-construct',
  'playtest-arena-ramp',
  'playtest-full-machines',
  'playtest-ra-l4-summoning-stone-cadaver-foundation-blitz',
  'playtest-gh-l4-human-2-starter-husk-jelleagle-cube-lifeform',
  'playtest-full-chronites',
  'playtest-zal-core-pure-0-loyalty-barracks-monument-teleporter',
] as const;

interface DeckMatchSummary {
  deckId: string;
  deckName: string;
  winsA: number;
  winsB: number;
  unresolved: number;
  winRateA: number;
  avgTurns: number;
  metricsA: DeadEndMetrics;
  metricsB: DeadEndMetrics;
  penaltyA: number;
  penaltyB: number;
}

interface HeadToHeadResult {
  playerA: string;
  playerB: string;
  gamesPerDeck: number;
  totalGames: number;
  winsA: number;
  winsB: number;
  unresolved: number;
  winRateA: number;
  avgTurns: number;
  elapsedMs: number;
  gamesPerSec: number;
  terminations: Record<string, number>;
  hardFailures: number;
  failureSamples: string[];
  metricsA: DeadEndMetrics;
  metricsB: DeadEndMetrics;
  penaltyA: number;
  penaltyB: number;
  perDeck: DeckMatchSummary[];
}

interface WeightDeltaEntry {
  key: string;
  before: number;
  after: number;
  delta: number;
}

interface ScreeningCandidateSummary {
  id: string;
  mutationRate: number;
  mutationScale: number;
  winsVsChamp: number;
  lossesVsChamp: number;
  unresolved: number;
  winRateVsChamp: number;
  deadEndPenalty: number;
  champDeadEndPenalty: number;
  deadEndPenaltyDeltaPer10: number;
  fitness: number;
  hardFailures: number;
  metrics: DeadEndMetrics;
  topWeightDeltas: WeightDeltaEntry[];
}

interface ValidationAttemptSummary {
  candidateId: string;
  gamesPerDeck: number;
  vsChamp: {
    wins: number;
    losses: number;
    unresolved: number;
    winRate: number;
    candidatePenalty: number;
    champPenalty: number;
    candidateMetrics: DeadEndMetrics;
    champMetrics: DeadEndMetrics;
    perDeck: Array<{ deckId: string; wins: number; losses: number; unresolved: number; winRate: number }>;
  };
  vsHeuristic?: {
    wins: number;
    losses: number;
    unresolved: number;
    winRate: number;
    candidatePenalty: number;
    candidateMetrics: DeadEndMetrics;
    perDeck: Array<{ deckId: string; wins: number; losses: number; unresolved: number; winRate: number }>;
  };
  vsLeague?: Array<{
    opponentId: string;
    wins: number;
    losses: number;
    unresolved: number;
    winRate: number;
    candidatePenalty: number;
  }>;
  eloBeforeChamp: number;
  eloCandidate?: number;
  hardFailures: number;
  promoted: boolean;
  reason: string;
}

interface GenerationRecord {
  generation: number;
  timestamp: string;
  parentId: string;
  promoted: boolean;
  promotedId: string | null;
  reason: string;
  screeningGamesPerDeck: number;
  validationGamesPerDeck: number;
  screening: ScreeningCandidateSummary[];
  validationAttempts: ValidationAttemptSummary[];
  topMutatedWeights: WeightDeltaEntry[];
  eloRankings: Record<string, number>;
  elapsedMs: number;
}

interface ParticipantBenchmarkSummary {
  id: string;
  elo: number;
  totalGames: number;
  wins: number;
  losses: number;
  unresolved: number;
  winRate: number;
  deadEndMetrics: DeadEndMetrics;
  deadEndPenalty: number;
  deadEndPenaltyPer100: number;
}

interface BenchmarkSnapshot {
  label: string;
  timestamp: string;
  gamesPerDeck: number;
  eloRankings: Record<string, number>;
  participants: Record<string, ParticipantBenchmarkSummary>;
  pairings: Array<{
    playerA: string;
    playerB: string;
    winsA: number;
    winsB: number;
    unresolved: number;
    winRateA: number;
    penaltyA: number;
    penaltyB: number;
    perDeck: Array<{ deckId: string; winsA: number; winsB: number; unresolved: number; winRateA: number }>;
  }>;
}

interface LineageFile {
  version: number;
  seed: number;
  decks: string[];
  championId: string;
  nextGenerationNumber: number;
  sparringLeagueIds: string[];
  allParticipantIds: string[];
  eloMatches: BradleyTerryMatchResult[];
  eloRankings: Record<string, number>;
  baselineBenchmark: BenchmarkSnapshot;
  coachRebenchmarks?: BenchmarkSnapshot[];
  generations: GenerationRecord[];
}

function parseArgs(argv: string[]): Record<string, string | boolean> {
  const args: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (!tok.startsWith('--')) continue;
    const key = tok.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith('--')) {
      args[key] = true;
    } else {
      args[key] = next;
      i += 1;
    }
  }
  return args;
}

function createSeededRng(initialSeed: number): () => number {
  let seed = initialSeed | 0;
  return () => {
    const step = nextRandomFloat(seed);
    seed = step.nextSeed;
    return step.value;
  };
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

function formatGenFilename(genNum: number): string {
  return `gen-${String(genNum).padStart(3, '0')}.json`;
}

function formatMetricsCompact(m: DeadEndMetrics): string {
  return (
    `sorcLoop=${m.sorcererCycleLoops} ` +
    `machHoard=${m.machineMaterialHoardTurns} ` +
    `kgOrphan=${m.kingdomOrphanStartLevelUps} ` +
    `reanWipe=${m.reanimatorReshuffleWipes} ` +
    `chronWipe=${m.chroniteFullRowAgeWipes} ` +
    `altarLoss=${m.altarSelfLosses} ` +
    `selfClr=${m.selfBoardClearBlunders} ` +
    `(pen=${computeDeadEndPenalty(m).toFixed(1)})`
  );
}

function summarizeWeightDeltas(parent: BotGenome, child: BotGenome, topN = 8): WeightDeltaEntry[] {
  const deltas: WeightDeltaEntry[] = [];
  const keys = Object.keys(WEIGHT_BOUNDS) as Array<keyof BotGenomeWeights>;
  for (const key of keys) {
    const before = parent.weights[key];
    const after = child.weights[key];
    const diff = round3(after - before);
    if (Math.abs(diff) > 1e-6) {
      deltas.push({ key, before: round3(before), after: round3(after), delta: diff });
    }
  }
  if (child.search.beamWidth !== parent.search.beamWidth) {
    deltas.push({
      key: 'search.beamWidth',
      before: parent.search.beamWidth,
      after: child.search.beamWidth,
      delta: child.search.beamWidth - parent.search.beamWidth,
    });
  }
  if (child.search.promptBeamWidth !== parent.search.promptBeamWidth) {
    deltas.push({
      key: 'search.promptBeamWidth',
      before: parent.search.promptBeamWidth,
      after: child.search.promptBeamWidth,
      delta: child.search.promptBeamWidth - parent.search.promptBeamWidth,
    });
  }

  // Include archetypeWeights & deckWeights specialist deltas
  if (child.archetypeWeights) {
    for (const arch of Object.keys(child.archetypeWeights) as DeckArchetype[]) {
      const childOv = child.archetypeWeights[arch];
      if (!childOv) continue;
      const parentEff = resolveEffectiveGenome(parent, arch).weights;
      for (const key of Object.keys(childOv) as Array<keyof BotGenomeWeights>) {
        const after = childOv[key];
        if (typeof after !== 'number') continue;
        const before = parentEff[key];
        const diff = round3(after - before);
        if (Math.abs(diff) > 1e-6) {
          deltas.push({
            key: `arch[${arch}].${key}`,
            before: round3(before),
            after: round3(after),
            delta: diff,
          });
        }
      }
    }
  }
  if (child.deckWeights) {
    for (const deckKey of Object.keys(child.deckWeights)) {
      const childOv = child.deckWeights[deckKey];
      if (!childOv) continue;
      const parentEff = resolveEffectiveGenome(parent, undefined, deckKey).weights;
      for (const key of Object.keys(childOv) as Array<keyof BotGenomeWeights>) {
        const after = childOv[key];
        if (typeof after !== 'number') continue;
        const before = parentEff[key];
        const diff = round3(after - before);
        if (Math.abs(diff) > 1e-6) {
          deltas.push({
            key: `deck[${deckKey}].${key}`,
            before: round3(before),
            after: round3(after),
            delta: diff,
          });
        }
      }
    }
  }

  deltas.sort((a, b) => {
    const relA = Math.abs(a.delta) / Math.max(0.5, Math.abs(a.before));
    const relB = Math.abs(b.delta) / Math.max(0.5, Math.abs(b.before));
    return relB - relA || Math.abs(b.delta) - Math.abs(a.delta);
  });
  return deltas.slice(0, topN);
}

/**
 * Runs a zero-bias duplicate-deal head-to-head gauntlet across `decks`:
 * Each pair of games `(g, g+1)` uses the EXACT same deal seed, seat assignment, and cross-deck
 * matchup `(deck vs rivalDeck)` while swapping `botA` and `botB` between `P1` and `P2`!
 * - Guarantees exact 50.0% symmetry when `botA === botB` (zero deck-strength or first-player bias).
 * - Exercises real cross-faction / cross-archetype postures (`FAST_VS_SLOW`, `SLOW_VS_FAST`,
 *   mill vs drawable opponents, Pure Zal vs declared-faction opponents) instead of artificial mirrors!
 */
function runHeadToHead(
  botA: SimBot,
  botB: SimBot,
  decks: DeckList[],
  gamesPerDeck: number,
  baseSeed: number,
  catalog: Map<string, CardDefinition>,
  maxTurns = 40,
  rivalPool?: DeckList[]
): HeadToHeadResult {
  const startMs = performance.now();
  const effectiveGamesPerDeck = Math.max(2, gamesPerDeck + (gamesPerDeck % 2));
  const pool = rivalPool && rivalPool.length > 0 ? rivalPool : decks;

  let winsA = 0;
  let winsB = 0;
  let unresolved = 0;
  let totalTurns = 0;
  let totalGames = 0;
  let metricsA = createEmptyDeadEndMetrics();
  let metricsB = createEmptyDeadEndMetrics();
  const terminations: Record<string, number> = {
    GAME_OVER: 0,
    TURN_CAP: 0,
    ACTION_CAP: 0,
    STUCK: 0,
    ENGINE_ERROR: 0,
    INVARIANT_VIOLATION: 0,
  };
  const failureSamples: string[] = [];
  const perDeck: DeckMatchSummary[] = [];

  for (let dIdx = 0; dIdx < decks.length; dIdx++) {
    const deck = decks[dIdx];
    const poolBaseIdx = Math.max(0, pool.findIndex((d) => d.id === deck.id));
    let dWinsA = 0;
    let dWinsB = 0;
    let dUnres = 0;
    let dTurns = 0;
    let dMetricsA = createEmptyDeadEndMetrics();
    let dMetricsB = createEmptyDeadEndMetrics();

    for (let g = 0; g < effectiveGamesPerDeck; g++) {
      const dealIdx = Math.floor(g / 2);
      const isSwappedLeg = g % 2 === 1;
      const matchSeed = (baseSeed + dIdx * 1009 + dealIdx * 7919) | 0;
      const firstPlayer = dealIdx % 2 === 0 ? 'P1' : 'P2';

      let rivalDeck = deck;
      if (pool.length > 1) {
        let rIdx = (poolBaseIdx + 5 + dealIdx * 3) % pool.length;
        if (pool[rIdx].id === deck.id) {
          rIdx = (rIdx + 1) % pool.length;
        }
        rivalDeck = pool[rIdx];
      }

      const p1Bot = isSwappedLeg ? botB : botA;
      const p2Bot = isSwappedLeg ? botA : botB;

      const tracked = runMatchWithTelemetry({
        p1Deck: deck,
        p2Deck: rivalDeck,
        p1Bot,
        p2Bot,
        cardCatalog: catalog,
        firstPlayer,
        seed: matchSeed,
        maxTurns,
        checkInvariants: true,
        fastSim: true,
      });

      const rep = tracked.report;
      totalGames += 1;
      totalTurns += rep.turns;
      dTurns += rep.turns;
      terminations[rep.termination] = (terminations[rep.termination] ?? 0) + 1;

      if (
        rep.termination === 'STUCK' ||
        rep.termination === 'ENGINE_ERROR' ||
        rep.termination === 'INVARIANT_VIOLATION'
      ) {
        if (failureSamples.length < 5) {
          failureSamples.push(
            `${deck.id} vs ${rivalDeck.id} seed=${matchSeed} (${rep.termination}): ${rep.errorDetail ?? 'unknown'}`
          );
        }
      }

      const aIsP1 = !isSwappedLeg;
      const winnerIsA =
        (rep.winner === 'P1' && aIsP1) || (rep.winner === 'P2' && !aIsP1);
      const winnerIsB =
        (rep.winner === 'P1' && !aIsP1) || (rep.winner === 'P2' && aIsP1);

      if (winnerIsA) {
        winsA += 1;
        dWinsA += 1;
      } else if (winnerIsB) {
        winsB += 1;
        dWinsB += 1;
      } else {
        unresolved += 1;
        dUnres += 1;
      }

      const mForA = aIsP1 ? tracked.metrics.P1 : tracked.metrics.P2;
      const mForB = aIsP1 ? tracked.metrics.P2 : tracked.metrics.P1;
      dMetricsA = mergeDeadEndMetrics(dMetricsA, mForA);
      dMetricsB = mergeDeadEndMetrics(dMetricsB, mForB);
      metricsA = mergeDeadEndMetrics(metricsA, mForA);
      metricsB = mergeDeadEndMetrics(metricsB, mForB);
    }

    const dDecided = dWinsA + dWinsB;
    perDeck.push({
      deckId: deck.id,
      deckName: deck.name,
      winsA: dWinsA,
      winsB: dWinsB,
      unresolved: dUnres,
      winRateA: dDecided > 0 ? round3(dWinsA / dDecided) : 0.5,
      avgTurns: round2(dTurns / Math.max(1, effectiveGamesPerDeck)),
      metricsA: dMetricsA,
      metricsB: dMetricsB,
      penaltyA: round2(computeDeadEndPenalty(dMetricsA)),
      penaltyB: round2(computeDeadEndPenalty(dMetricsB)),
    });
  }

  const elapsedMs = Math.max(1, Math.round(performance.now() - startMs));
  const decided = winsA + winsB;
  const hardFailures =
    (terminations.STUCK ?? 0) +
    (terminations.ENGINE_ERROR ?? 0) +
    (terminations.INVARIANT_VIOLATION ?? 0);

  return {
    playerA: botA.name,
    playerB: botB.name,
    gamesPerDeck,
    totalGames,
    winsA,
    winsB,
    unresolved,
    winRateA: decided > 0 ? round3(winsA / decided) : 0.5,
    avgTurns: round2(totalTurns / Math.max(1, totalGames)),
    elapsedMs,
    gamesPerSec: round2((totalGames / elapsedMs) * 1000),
    terminations,
    hardFailures,
    failureSamples,
    metricsA,
    metricsB,
    penaltyA: round2(computeDeadEndPenalty(metricsA)),
    penaltyB: round2(computeDeadEndPenalty(metricsB)),
    perDeck,
  };
}

function updateSparringLeague(currentPool: string[], newChampionId: string): string[] {
  const pinned = ['heuristic', BASELINE_GENOME.id];
  const dynamic = currentPool.filter((id) => !pinned.includes(id) && id !== newChampionId);
  dynamic.push(newChampionId);
  const cappedDynamic = dynamic.slice(-4);
  return [...pinned, ...cappedDynamic];
}

function writeJson(filePath: string, data: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

function loadGenomeIfExists(filePath: string): BotGenome | null {
  if (!fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as BotGenome;
}

function loadAllGenomesInDir(outDir: string): Map<string, BotGenome> {
  const map = new Map<string, BotGenome>();
  map.set(BASELINE_GENOME.id, BASELINE_GENOME);
  map.set(GUIDELINE_GENOME.id, GUIDELINE_GENOME);
  if (!fs.existsSync(outDir)) return map;
  for (const entry of fs.readdirSync(outDir)) {
    if (!entry.endsWith('.json') || entry === 'lineage.json') continue;
    const g = loadGenomeIfExists(path.join(outDir, entry));
    if (g && g.id && g.weights) {
      map.set(g.id, g);
    }
  }
  return map;
}

function createBotForId(id: string, genomeMap: Map<string, BotGenome>): SimBot {
  if (id === 'heuristic') return heuristicBot;
  const g = genomeMap.get(id);
  if (!g) {
    throw new Error(`Missing genome for league participant "${id}"`);
  }
  return createHybridBot({ name: g.id, genome: g });
}

function runLeagueBenchmark(
  label: string,
  participantIds: string[],
  genomeMap: Map<string, BotGenome>,
  decks: DeckList[],
  gamesPerDeck: number,
  baseSeed: number,
  catalog: Map<string, CardDefinition>,
  maxTurns: number
): { snapshot: BenchmarkSnapshot; eloMatches: BradleyTerryMatchResult[] } {
  const pairings: BenchmarkSnapshot['pairings'] = [];
  const eloMatches: BradleyTerryMatchResult[] = [];
  const stats = new Map<
    string,
    { games: number; wins: number; losses: number; unresolved: number; metrics: DeadEndMetrics }
  >();
  for (const id of participantIds) {
    stats.set(id, {
      games: 0,
      wins: 0,
      losses: 0,
      unresolved: 0,
      metrics: createEmptyDeadEndMetrics(),
    });
  }

  let pairIdx = 0;
  for (let i = 0; i < participantIds.length; i++) {
    for (let j = i + 1; j < participantIds.length; j++) {
      const idA = participantIds[i];
      const idB = participantIds[j];
      const botA = createBotForId(idA, genomeMap);
      const botB = createBotForId(idB, genomeMap);
      const pairSeed = (baseSeed + pairIdx * 104729) | 0;
      pairIdx += 1;

      const res = runHeadToHead(botA, botB, decks, gamesPerDeck, pairSeed, catalog, maxTurns);
      console.log(
        `  [League] ${idA} vs ${idB}: ${res.winsA}-${res.winsB} (${(res.winRateA * 100).toFixed(1)}% WR, ` +
          `${res.unresolved} unres, ${res.gamesPerSec.toFixed(1)} g/s)`
      );
      if (res.hardFailures > 0) {
        console.log(`    WARNING hard failures=${res.hardFailures}: ${res.failureSamples.join(' | ')}`);
      }

      eloMatches.push({
        playerA: idA,
        playerB: idB,
        winsA: res.winsA,
        winsB: res.winsB,
        draws: res.unresolved,
      });

      const sA = stats.get(idA)!;
      sA.games += res.totalGames;
      sA.wins += res.winsA;
      sA.losses += res.winsB;
      sA.unresolved += res.unresolved;
      sA.metrics = mergeDeadEndMetrics(sA.metrics, res.metricsA);

      const sB = stats.get(idB)!;
      sB.games += res.totalGames;
      sB.wins += res.winsB;
      sB.losses += res.winsA;
      sB.unresolved += res.unresolved;
      sB.metrics = mergeDeadEndMetrics(sB.metrics, res.metricsB);

      pairings.push({
        playerA: idA,
        playerB: idB,
        winsA: res.winsA,
        winsB: res.winsB,
        unresolved: res.unresolved,
        winRateA: res.winRateA,
        penaltyA: res.penaltyA,
        penaltyB: res.penaltyB,
        perDeck: res.perDeck.map((d) => ({
          deckId: d.deckId,
          winsA: d.winsA,
          winsB: d.winsB,
          unresolved: d.unresolved,
          winRateA: d.winRateA,
        })),
      });
    }
  }

  const eloRankings = computeBradleyTerryElo(eloMatches);
  const participants: Record<string, ParticipantBenchmarkSummary> = {};
  for (const id of participantIds) {
    const s = stats.get(id)!;
    const decided = s.wins + s.losses;
    const pen = computeDeadEndPenalty(s.metrics);
    participants[id] = {
      id,
      elo: eloRankings[id] ?? 1500,
      totalGames: s.games,
      wins: s.wins,
      losses: s.losses,
      unresolved: s.unresolved,
      winRate: decided > 0 ? round3(s.wins / decided) : 0.5,
      deadEndMetrics: s.metrics,
      deadEndPenalty: round2(pen),
      deadEndPenaltyPer100: round2((pen / Math.max(1, s.games)) * 100),
    };
  }

  const snapshot: BenchmarkSnapshot = {
    label,
    timestamp: new Date().toISOString(),
    gamesPerDeck,
    eloRankings,
    participants,
    pairings,
  };

  return { snapshot, eloMatches };
}

function main(): void {
  const runStartMs = performance.now();
  const args = parseArgs(process.argv.slice(2));

  const gens = typeof args.gens === 'string' ? Math.max(1, parseInt(args.gens, 10) || 5) : 5;
  const pop = typeof args.pop === 'string' ? Math.max(1, parseInt(args.pop, 10) || 4) : 4;
  const games = typeof args.games === 'string' ? Math.max(2, parseInt(args.games, 10) || 6) : 6;
  const valGames =
    typeof args['val-games'] === 'string'
      ? Math.max(4, parseInt(args['val-games'], 10) || Math.max(10, games * 2))
      : Math.max(10, games * 2);
  const seed = typeof args.seed === 'string' ? parseInt(args.seed, 10) || 20261211 : 20261211;
  const maxTurns = typeof args['max-turns'] === 'string' ? parseInt(args['max-turns'], 10) || 40 : 40;
  const outDir = path.resolve(process.cwd(), typeof args.out === 'string' ? args.out : 'data/ai');
  const resume = Boolean(args.resume);
  const rebenchmark = Boolean(args.rebenchmark);
  const targetArchetypeArg =
    typeof args.archetype === 'string' ? (args.archetype.trim().toUpperCase() as DeckArchetype) : undefined;
  const targetSpecialistDeckArg =
    typeof args.specialist === 'string' ? args.specialist.trim() : undefined;

  const dataset = createSeedDataset();
  const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));
  const playtestDecks = createPlaytestDecks(dataset.playableCards);
  const extraDecksArg = typeof args['extra-decks'] === 'string' ? args['extra-decks'].trim() : undefined;
  const extraDecks: DeckList[] = extraDecksArg
    ? (JSON.parse(fs.readFileSync(path.resolve(process.cwd(), extraDecksArg), 'utf8')) as DeckList[])
    : [];
  const allDecks: DeckList[] = [...playtestDecks, ...extraDecks];
  const scriptedPlaytestDecks = allDecks.filter(
    (d) => getDeckScriptCoverage(d, catalog).fullyScripted
  );

  const decksArg = typeof args.decks === 'string' ? args.decks.trim() : 'core';
  let decks: DeckList[];
  if (targetSpecialistDeckArg) {
    decks = allDecks.filter((d) => d.id === targetSpecialistDeckArg);
  } else if (targetArchetypeArg) {
    decks = scriptedPlaytestDecks.filter((d) => {
      const cards = d.cardIds
        .map((id) => catalog.get(id))
        .filter((c): c is CardDefinition => Boolean(c));
      return classifyDeckProfile(cards, d.loyalty).archetype === targetArchetypeArg;
    });
  } else if (decksArg.toLowerCase() === 'core') {
    decks = CORE_DECK_IDS.map((id) => allDecks.find((d) => d.id === id)).filter((d): d is DeckList =>
      Boolean(d)
    );
  } else if (decksArg.toLowerCase() === 'all') {
    decks = scriptedPlaytestDecks;
  } else {
    decks = decksArg
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .map((id) => allDecks.find((d) => d.id === id))
      .filter((d): d is DeckList => Boolean(d));
  }

  if (decks.length === 0) {
    console.error(`No valid decks resolved for --decks="${decksArg}".`);
    process.exit(1);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const lineagePath = path.join(outDir, 'lineage.json');
  const championPath = path.join(outDir, 'champion.json');

  console.log('==================================================================================');
  console.log('REMNANTS GENERATIONAL BOT LAB');
  console.log(
    `Config: gens=${gens} · pop=${pop} · screenGames=${games}/deck · valGames=${valGames}/deck · ` +
      `decks=${decks.length} (${decksArg}) · seed=${seed} · resume=${resume}`
  );
  console.log(`Output: ${outDir}`);
  console.log('==================================================================================');

  let lineage: LineageFile;
  const genomeMap = loadAllGenomesInDir(outDir);
  let championGenome: BotGenome;

  if (resume && fs.existsSync(lineagePath)) {
    lineage = JSON.parse(fs.readFileSync(lineagePath, 'utf8')) as LineageFile;
    lineage.decks = decks.map((d) => d.id);
    const loadedChamp =
      loadGenomeIfExists(championPath) ?? genomeMap.get(lineage.championId) ?? GUIDELINE_GENOME;
    championGenome = loadedChamp;
    genomeMap.set(championGenome.id, championGenome);

    console.log(
      `Resumed lineage from ${lineagePath}: champion=${championGenome.id} (gen ${championGenome.generation}), ` +
        `nextGen=${lineage.nextGenerationNumber}, sparringLeague=[${lineage.sparringLeagueIds.join(', ')}]`
    );

    if (rebenchmark) {
      const benchParticipants = Array.from(
        new Set(['heuristic', BASELINE_GENOME.id, GUIDELINE_GENOME.id, championGenome.id])
      );
      console.log(
        `\n--- Coach Re-Benchmark (${valGames} games/deck across ${decks.length} decks) ---`
      );
      const rebenchSeed = (seed + 77_000_000 + (lineage.coachRebenchmarks?.length ?? 0) * 999_983) | 0;
      const { snapshot, eloMatches } = runLeagueBenchmark(
        `coach-rebenchmark-${(lineage.coachRebenchmarks?.length ?? 0) + 1}`,
        benchParticipants,
        genomeMap,
        decks,
        valGames,
        rebenchSeed,
        catalog,
        maxTurns
      );
      lineage.coachRebenchmarks = lineage.coachRebenchmarks ?? [];
      lineage.coachRebenchmarks.push(snapshot);
      // Reset active Elo match pool to coached evaluator matches so Bradley-Terry Elo reflects current evaluator!
      lineage.eloMatches = eloMatches;
      lineage.eloRankings = snapshot.eloRankings;
      lineage.sparringLeagueIds = [...benchParticipants];
      // Pick the strongest non-baseline genome under the coached evaluator as Pass 2's starting champion
      const evolvableIds = benchParticipants.filter(
        (id) => id !== 'heuristic' && id !== BASELINE_GENOME.id
      );
      evolvableIds.sort((a, b) => (snapshot.eloRankings[b] ?? 0) - (snapshot.eloRankings[a] ?? 0));
      if (evolvableIds.length > 0 && evolvableIds[0] !== championGenome.id) {
        const bestCoached = genomeMap.get(evolvableIds[0]);
        if (bestCoached) {
          console.log(
            `  [Coach Re-Benchmark] Selecting highest-Elo coached parent: ${bestCoached.id} (Elo=${snapshot.eloRankings[bestCoached.id].toFixed(1)}) over ${championGenome.id} (Elo=${snapshot.eloRankings[championGenome.id].toFixed(1)})`
          );
          championGenome = bestCoached;
          lineage.championId = bestCoached.id;
          writeJson(championPath, bestCoached);
        }
      }
      console.log('Coach Re-Benchmark Summary:');
      for (const id of Object.keys(snapshot.eloRankings).sort(
        (a, b) => snapshot.eloRankings[b] - snapshot.eloRankings[a]
      )) {
        const p = snapshot.participants[id];
        console.log(
          `  ${id.padEnd(20)} Elo=${p.elo.toFixed(1).padStart(6)}  WR=${(p.winRate * 100).toFixed(1).padStart(5)}%  ` +
            `DeadEnds: ${formatMetricsCompact(p.deadEndMetrics)}`
        );
      }
      writeJson(lineagePath, lineage);
    }
  } else {
    // Seed initial gen-000 & gen-001 files
    writeJson(path.join(outDir, formatGenFilename(0)), BASELINE_GENOME);
    writeJson(path.join(outDir, formatGenFilename(1)), GUIDELINE_GENOME);
    genomeMap.set(BASELINE_GENOME.id, BASELINE_GENOME);
    genomeMap.set(GUIDELINE_GENOME.id, GUIDELINE_GENOME);

    const initParticipants = ['heuristic', BASELINE_GENOME.id, GUIDELINE_GENOME.id];
    console.log(
      `\n--- Initial Hall-of-Fame League Benchmark (${valGames} games/deck across ${decks.length} decks) ---`
    );
    const { snapshot, eloMatches } = runLeagueBenchmark(
      'initial-league-benchmark',
      initParticipants,
      genomeMap,
      decks,
      valGames,
      (seed + 10_000_003) | 0,
      catalog,
      maxTurns
    );

    console.log('\nInitial League Standings:');
    for (const id of Object.keys(snapshot.eloRankings).sort(
      (a, b) => snapshot.eloRankings[b] - snapshot.eloRankings[a]
    )) {
      const p = snapshot.participants[id];
      console.log(
        `  ${id.padEnd(20)} Elo=${p.elo.toFixed(1).padStart(6)}  WR=${(p.winRate * 100).toFixed(1).padStart(5)}%  ` +
          `DeadEnds: ${formatMetricsCompact(p.deadEndMetrics)}`
      );
    }

    // Start evolution from gen-001-guideline so designer weights & cardPriors are active and evolvable
    championGenome = GUIDELINE_GENOME;
    writeJson(championPath, championGenome);

    lineage = {
      version: 1,
      seed,
      decks: decks.map((d) => d.id),
      championId: championGenome.id,
      nextGenerationNumber: 2,
      sparringLeagueIds: ['heuristic', BASELINE_GENOME.id, GUIDELINE_GENOME.id],
      allParticipantIds: [...initParticipants],
      eloMatches,
      eloRankings: snapshot.eloRankings,
      baselineBenchmark: snapshot,
      generations: [],
    };
    writeJson(lineagePath, lineage);
  }

  // Mutation schedule across population: focused -> moderate -> exploratory -> wider
  const mutationProfiles: Array<{ rate: number; scale: number }> = [
    { rate: 0.16, scale: 0.14 },
    { rate: 0.25, scale: 0.20 },
    { rate: 0.36, scale: 0.28 },
    { rate: 0.45, scale: 0.34 },
  ];

  for (let step = 0; step < gens; step++) {
    const genStartMs = performance.now();
    const genNum = lineage.nextGenerationNumber;
    const genLabel = `gen-${String(genNum).padStart(3, '0')}`;
    const parentGenome = championGenome;
    const champBot = createHybridBot({ name: parentGenome.id, genome: parentGenome });

    console.log('\n----------------------------------------------------------------------------------');
    console.log(
      `GENERATION ${genNum} (${genLabel}) · Parent=${parentGenome.id} (Elo=${(lineage.eloRankings[parentGenome.id] ?? 1500).toFixed(1)})`
    );
    console.log('----------------------------------------------------------------------------------');

    // 1. Generate deterministic population of mutants
    const mutRng = createSeededRng((seed + genNum * 2654435761) | 0);
    const mutants: Array<{ genome: BotGenome; rate: number; scale: number }> = [];
    for (let m = 0; m < pop; m++) {
      const prof = mutationProfiles[m % mutationProfiles.length];
      const mutantId = `${genLabel}-m${m + 1}`;
      const genome = mutateGenome(parentGenome, mutRng, {
        generation: genNum,
        id: mutantId,
        mutationRate: prof.rate,
        mutationScale: prof.scale,
        ...(targetArchetypeArg ? { targetArchetype: targetArchetypeArg } : {}),
        ...(targetSpecialistDeckArg ? { targetDeckId: targetSpecialistDeckArg } : {}),
      });
      mutants.push({ genome, rate: prof.rate, scale: prof.scale });
    }

    // 2. Screening Phase (shared generation seed so all mutants face identical deals!)
    const screenSeed = (seed + genNum * 100_003 + 17) | 0;
    const screeningSummaries: Array<{
      summary: ScreeningCandidateSummary;
      genome: BotGenome;
    }> = [];

    for (let m = 0; m < mutants.length; m++) {
      const { genome, rate, scale } = mutants[m];
      const mBot = createHybridBot({ name: genome.id, genome });
      const res = runHeadToHead(
        mBot,
        champBot,
        decks,
        games,
        screenSeed,
        catalog,
        maxTurns,
        scriptedPlaytestDecks
      );

      const penDeltaPer10 = round2(((res.penaltyA - res.penaltyB) / Math.max(1, res.totalGames)) * 10);
      const fitness =
        res.hardFailures > 0
          ? -1000
          : round2(res.winRateA * 100 - penDeltaPer10 * 1.5);

      const topWeightDeltas = summarizeWeightDeltas(parentGenome, genome, 6);
      const summary: ScreeningCandidateSummary = {
        id: genome.id,
        mutationRate: rate,
        mutationScale: scale,
        winsVsChamp: res.winsA,
        lossesVsChamp: res.winsB,
        unresolved: res.unresolved,
        winRateVsChamp: res.winRateA,
        deadEndPenalty: res.penaltyA,
        champDeadEndPenalty: res.penaltyB,
        deadEndPenaltyDeltaPer10: penDeltaPer10,
        fitness,
        hardFailures: res.hardFailures,
        metrics: res.metricsA,
        topWeightDeltas,
      };
      screeningSummaries.push({ summary, genome });

      console.log(
        `  [Screen ${m + 1}/${pop}] ${genome.id} (r=${rate},s=${scale}): ` +
          `${res.winsA}-${res.winsB} (${(res.winRateA * 100).toFixed(1)}% WR) · ` +
          `pen=${res.penaltyA.toFixed(1)} vs ${res.penaltyB.toFixed(1)} · ` +
          `fit=${fitness.toFixed(1)} · ${res.gamesPerSec.toFixed(1)} g/s`
      );
    }

    screeningSummaries.sort(
      (a, b) =>
        b.summary.fitness - a.summary.fitness ||
        b.summary.winRateVsChamp - a.summary.winRateVsChamp
    );

    // 3. Strict Validation Gate on a DISJOINT seed!
    const valBaseSeed = (seed + 50_000_000 + genNum * 131_071) | 0;
    const validationAttempts: ValidationAttemptSummary[] = [];
    let promoted = false;
    let promotedId: string | null = null;
    let promotedReason = 'No mutant cleared the strict validation gate.';
    let promotedDeltas: WeightDeltaEntry[] = screeningSummaries[0]?.summary.topWeightDeltas ?? [];

    const maxAttempts = Math.min(2, screeningSummaries.length);
    for (let aIdx = 0; aIdx < maxAttempts; aIdx++) {
      const candEntry = screeningSummaries[aIdx];
      if (candEntry.summary.hardFailures > 0) {
        validationAttempts.push({
          candidateId: candEntry.genome.id,
          gamesPerDeck: valGames,
          vsChamp: {
            wins: 0,
            losses: 0,
            unresolved: 0,
            winRate: 0,
            candidatePenalty: candEntry.summary.deadEndPenalty,
            champPenalty: candEntry.summary.champDeadEndPenalty,
            candidateMetrics: candEntry.summary.metrics,
            champMetrics: createEmptyDeadEndMetrics(),
            perDeck: [],
          },
          eloBeforeChamp: lineage.eloRankings[parentGenome.id] ?? 1500,
          hardFailures: candEntry.summary.hardFailures,
          promoted: false,
          reason: 'Disqualified in screening due to hard engine/invariant failures.',
        });
        continue;
      }

      // Only try #2 if #1 missed by a hair (or failed cleanly while #2 screened >= 50%)
      if (aIdx === 1) {
        const firstAttempt = validationAttempts[0];
        const firstClose = firstAttempt && firstAttempt.vsChamp.winRate >= 0.46;
        const secondPromising = candEntry.summary.winRateVsChamp >= 0.5;
        if (!firstClose && !secondPromising) {
          break;
        }
      }

      const candGenome = candEntry.genome;
      const candBot = createHybridBot({ name: candGenome.id, genome: candGenome });
      const attemptSeed = (valBaseSeed + aIdx * 1_000_003) | 0;

      // Step A: Validation vs Current Champion
      const vsChamp = runHeadToHead(
        candBot,
        champBot,
        decks,
        valGames,
        attemptSeed,
        catalog,
        maxTurns,
        scriptedPlaytestDecks
      );
      console.log(
        `  [Val #${aIdx + 1} vs ${parentGenome.id}] ${candGenome.id}: ` +
          `${vsChamp.winsA}-${vsChamp.winsB} (${(vsChamp.winRateA * 100).toFixed(1)}% WR, ` +
          `${vsChamp.unresolved} unres) · pen=${vsChamp.penaltyA.toFixed(1)} vs ${vsChamp.penaltyB.toFixed(1)} · ` +
          `${vsChamp.gamesPerSec.toFixed(1)} g/s`
      );

      const champEloBefore = lineage.eloRankings[parentGenome.id] ?? 1500;
      const attemptSummary: ValidationAttemptSummary = {
        candidateId: candGenome.id,
        gamesPerDeck: valGames,
        vsChamp: {
          wins: vsChamp.winsA,
          losses: vsChamp.winsB,
          unresolved: vsChamp.unresolved,
          winRate: vsChamp.winRateA,
          candidatePenalty: vsChamp.penaltyA,
          champPenalty: vsChamp.penaltyB,
          candidateMetrics: vsChamp.metricsA,
          champMetrics: vsChamp.metricsB,
          perDeck: vsChamp.perDeck.map((d) => ({
            deckId: d.deckId,
            wins: d.winsA,
            losses: d.winsB,
            unresolved: d.unresolved,
            winRate: d.winRateA,
          })),
        },
        eloBeforeChamp: champEloBefore,
        hardFailures: vsChamp.hardFailures,
        promoted: false,
        reason: '',
      };

      if (vsChamp.hardFailures > 0) {
        attemptSummary.reason = `Rejected: ${vsChamp.hardFailures} hard failures vs champion (${vsChamp.failureSamples.join('; ')}).`;
        validationAttempts.push(attemptSummary);
        continue;
      }

      const beatsChamp = vsChamp.winRateA >= 0.525;
      const cleanTieCut =
        vsChamp.winRateA >= 0.5 &&
        vsChamp.penaltyB > 0 &&
        vsChamp.penaltyA <= vsChamp.penaltyB * 0.8;
      const deadEndRegressed = vsChamp.penaltyA > vsChamp.penaltyB * 1.25 + 3.0;

      if (!beatsChamp && !cleanTieCut) {
        attemptSummary.reason =
          `Rejected: val WR vs champ ${(vsChamp.winRateA * 100).toFixed(1)}% < 52.5% ` +
          `and did not cut dead-end penalty by >=20% (${vsChamp.penaltyA.toFixed(1)} vs ${vsChamp.penaltyB.toFixed(1)}).`;
        validationAttempts.push(attemptSummary);
        continue;
      }
      if (deadEndRegressed) {
        attemptSummary.reason =
          `Rejected: dead-end telemetry regressed materially (${vsChamp.penaltyA.toFixed(1)} vs ${vsChamp.penaltyB.toFixed(1)}).`;
        validationAttempts.push(attemptSummary);
        continue;
      }

      // Step B: Validation vs heuristic + Hall-of-Fame sparring pool
      const vsHeur = runHeadToHead(
        candBot,
        heuristicBot,
        decks,
        valGames,
        (attemptSeed + 250_007) | 0,
        catalog,
        maxTurns,
        scriptedPlaytestDecks
      );
      console.log(
        `  [Val #${aIdx + 1} vs heuristic] ${candGenome.id}: ` +
          `${vsHeur.winsA}-${vsHeur.winsB} (${(vsHeur.winRateA * 100).toFixed(1)}% WR, ` +
          `${vsHeur.unresolved} unres) · pen=${vsHeur.penaltyA.toFixed(1)} · ${vsHeur.gamesPerSec.toFixed(1)} g/s`
      );

      attemptSummary.hardFailures += vsHeur.hardFailures;
      attemptSummary.vsHeuristic = {
        wins: vsHeur.winsA,
        losses: vsHeur.winsB,
        unresolved: vsHeur.unresolved,
        winRate: vsHeur.winRateA,
        candidatePenalty: vsHeur.penaltyA,
        candidateMetrics: vsHeur.metricsA,
        perDeck: vsHeur.perDeck.map((d) => ({
          deckId: d.deckId,
          wins: d.winsA,
          losses: d.winsB,
          unresolved: d.unresolved,
          winRate: d.winRateA,
        })),
      };

      if (vsHeur.hardFailures > 0) {
        attemptSummary.reason = `Rejected: ${vsHeur.hardFailures} hard failures vs heuristic.`;
        validationAttempts.push(attemptSummary);
        continue;
      }

      const isSpecialistMode = Boolean(targetArchetypeArg || targetSpecialistDeckArg);
      const hofOpponents = lineage.sparringLeagueIds.filter(
        (id) => id !== 'heuristic' && id !== parentGenome.id
      );
      const hofGames = Math.max(2, Math.ceil(valGames / 2));
      const hofResults: NonNullable<ValidationAttemptSummary['vsLeague']> = [];
      const candEloMatches: BradleyTerryMatchResult[] = [
        {
          playerA: genLabel,
          playerB: parentGenome.id,
          winsA: vsChamp.winsA,
          winsB: vsChamp.winsB,
          draws: vsChamp.unresolved,
        },
        {
          playerA: genLabel,
          playerB: 'heuristic',
          winsA: vsHeur.winsA,
          winsB: vsHeur.winsB,
          draws: vsHeur.unresolved,
        },
      ];

      let hofHardFail = 0;
      for (let h = 0; h < hofOpponents.length; h++) {
        const oppId = hofOpponents[h];
        const oppBot = createBotForId(oppId, genomeMap);
        const vsOpp = runHeadToHead(
          candBot,
          oppBot,
          decks,
          hofGames,
          (attemptSeed + 500_009 + h * 97_003) | 0,
          catalog,
          maxTurns,
          scriptedPlaytestDecks
        );
        console.log(
          `  [Val #${aIdx + 1} vs ${oppId}] ${candGenome.id}: ` +
            `${vsOpp.winsA}-${vsOpp.winsB} (${(vsOpp.winRateA * 100).toFixed(1)}% WR) · ${vsOpp.gamesPerSec.toFixed(1)} g/s`
        );
        hofHardFail += vsOpp.hardFailures;
        hofResults.push({
          opponentId: oppId,
          wins: vsOpp.winsA,
          losses: vsOpp.winsB,
          unresolved: vsOpp.unresolved,
          winRate: vsOpp.winRateA,
          candidatePenalty: vsOpp.penaltyA,
        });
        candEloMatches.push({
          playerA: genLabel,
          playerB: oppId,
          winsA: vsOpp.winsA,
          winsB: vsOpp.winsB,
          draws: vsOpp.unresolved,
        });
      }

      attemptSummary.vsLeague = hofResults;
      attemptSummary.hardFailures += hofHardFail;

      if (hofHardFail > 0) {
        attemptSummary.reason = `Rejected: ${hofHardFail} hard failures vs Hall-of-Fame opponents.`;
        validationAttempts.push(attemptSummary);
        continue;
      }

      const hofWins = hofResults.reduce((acc, r) => acc + r.wins, 0);
      const hofLosses = hofResults.reduce((acc, r) => acc + r.losses, 0);
      const hofAggWr = hofWins + hofLosses > 0 ? hofWins / (hofWins + hofLosses) : 0.5;

      // In specialist sub-mode, weights outside the target archetype/deck are frozen (0 delta on all other decks),
      // so don't pollute the 15-deck global Bradley-Terry Elo pool with partial-deck matches; instead require
      // direct disjoint validation win over parent + >=50% aggregate against HoF sparring league on the target slice!
      const tentativeMatches = isSpecialistMode
        ? [...lineage.eloMatches]
        : [...lineage.eloMatches, ...candEloMatches];
      const tentativeElo = isSpecialistMode
        ? { ...lineage.eloRankings, [genLabel]: (lineage.eloRankings[parentGenome.id] ?? 1500) + (vsChamp.winRateA - 0.5) * 80 }
        : computeBradleyTerryElo(tentativeMatches);
      const candElo = tentativeElo[genLabel] ?? 1500;
      const updatedChampElo = tentativeElo[parentGenome.id] ?? champEloBefore;
      attemptSummary.eloCandidate = candElo;

      const passesElo = isSpecialistMode
        ? (beatsChamp || cleanTieCut) && hofAggWr >= 0.49
        : (beatsChamp && candElo >= updatedChampElo) ||
          (cleanTieCut && candElo >= updatedChampElo - 5.0);

      if (!passesElo) {
        attemptSummary.reason =
          `Rejected: validation Bradley-Terry Elo ${candElo.toFixed(1)} did not beat champion Elo ${updatedChampElo.toFixed(1)}.`;
        validationAttempts.push(attemptSummary);
        continue;
      }

      // PROMOTE!
      const promotedGenome: BotGenome = {
        ...candGenome,
        id: genLabel,
        generation: genNum,
        parentId: parentGenome.id,
        notes:
          `Promoted gen ${genNum} from ${parentGenome.id}: ` +
          `val ${(vsChamp.winRateA * 100).toFixed(1)}% vs champ, ${(vsHeur.winRateA * 100).toFixed(1)}% vs heuristic, ` +
          `Elo=${candElo.toFixed(1)}, deadEndPen=${vsChamp.penaltyA.toFixed(1)} vs ${vsChamp.penaltyB.toFixed(1)}.`,
      };

      writeJson(path.join(outDir, formatGenFilename(genNum)), promotedGenome);
      writeJson(championPath, promotedGenome);
      genomeMap.set(promotedGenome.id, promotedGenome);
      championGenome = promotedGenome;

      lineage.championId = promotedGenome.id;
      lineage.sparringLeagueIds = updateSparringLeague(lineage.sparringLeagueIds, promotedGenome.id);
      if (!lineage.allParticipantIds.includes(promotedGenome.id)) {
        lineage.allParticipantIds.push(promotedGenome.id);
      }
      lineage.eloMatches = tentativeMatches;
      lineage.eloRankings = tentativeElo;

      promoted = true;
      promotedId = promotedGenome.id;
      promotedDeltas = summarizeWeightDeltas(parentGenome, promotedGenome, 8);
      promotedReason = beatsChamp
        ? `Promoted: beat ${parentGenome.id} ${(vsChamp.winRateA * 100).toFixed(1)}% WR on disjoint validation, Elo ${candElo.toFixed(1)} vs ${updatedChampElo.toFixed(1)}, vs heuristic ${(vsHeur.winRateA * 100).toFixed(1)}%.`
        : `Promoted: tied/beat ${parentGenome.id} (${(vsChamp.winRateA * 100).toFixed(1)}% WR) while cutting dead-end penalty ${vsChamp.penaltyB.toFixed(1)} -> ${vsChamp.penaltyA.toFixed(1)}.`;

      attemptSummary.promoted = true;
      attemptSummary.reason = promotedReason;
      validationAttempts.push(attemptSummary);
      break;
    }

    if (!promoted && validationAttempts.length > 0) {
      promotedReason = validationAttempts[validationAttempts.length - 1].reason;
    }

    const genElapsedMs = Math.max(1, Math.round(performance.now() - genStartMs));
    lineage.nextGenerationNumber = genNum + 1;
    lineage.generations.push({
      generation: genNum,
      timestamp: new Date().toISOString(),
      parentId: parentGenome.id,
      promoted,
      promotedId,
      reason: promotedReason,
      screeningGamesPerDeck: games,
      validationGamesPerDeck: valGames,
      screening: screeningSummaries.map((s) => s.summary),
      validationAttempts,
      topMutatedWeights: promotedDeltas,
      eloRankings: { ...lineage.eloRankings },
      elapsedMs: genElapsedMs,
    });

    writeJson(lineagePath, lineage);

    console.log(
      `=> Gen ${genNum} ${promoted ? `PROMOTED ${promotedId}` : 'REJECTED'} (${(genElapsedMs / 1000).toFixed(1)}s): ${promotedReason}`
    );
    if (promoted && promotedDeltas.length > 0) {
      console.log(
        `   Top deltas: ` +
          promotedDeltas
            .slice(0, 5)
            .map((d) => `${d.key}:${d.before}->${d.after}`)
            .join(', ')
      );
    }
  }

  const totalSec = ((performance.now() - runStartMs) / 1000).toFixed(1);
  console.log('\n==================================================================================');
  console.log(`GENERATIONAL BOT LAB COMPLETE in ${totalSec}s · Champion=${lineage.championId}`);
  console.log('Final Bradley-Terry Elo Standings:');
  for (const id of Object.keys(lineage.eloRankings).sort(
    (a, b) => lineage.eloRankings[b] - lineage.eloRankings[a]
  )) {
    const tag = id === lineage.championId ? ' [CHAMPION]' : '';
    console.log(`  ${id.padEnd(20)} Elo=${lineage.eloRankings[id].toFixed(1).padStart(6)}${tag}`);
  }
  console.log(`Saved lineage -> ${lineagePath}`);
  console.log(`Saved champion -> ${championPath}`);
  console.log('==================================================================================');
}

main();
