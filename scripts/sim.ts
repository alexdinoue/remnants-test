import fs from 'node:fs';
import path from 'node:path';
import { createPlaytestDecks, getDeckScriptCoverage } from '../src/data/playtestDecks';
import { createSeedDataset } from '../src/data/tabs';
import { createStarterDecks } from '../src/engine/decks';
import type { CardDefinition, DeckList } from '../src/engine/types';
import { createHybridBot, getBotByName, type SimBot } from '../src/sim/bots';
import type { BotGenome } from '../src/sim/ai/genome';
import { formatSimulationSummary, runBatchSimulation } from '../src/sim/runner';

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

const args = parseArgs(process.argv.slice(2));
const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));
const playtestDecks = createPlaytestDecks(dataset.playableCards);
const starterDecks = createStarterDecks(dataset.playableCards);
const allDecks: DeckList[] = [...playtestDecks, ...starterDecks];

if (args['list-decks']) {
  console.log('Playtest decks (from data/playtest-decks.csv):');
  for (const d of playtestDecks) {
    const cov = getDeckScriptCoverage(d, catalog);
    const tag = cov.fullyScripted
      ? '100% scripted'
      : `${cov.scripted}/${cov.totalNonTextless} scripted`;
    console.log(`  - ${d.id.padEnd(32)} ${d.name} (${tag})`);
  }
  console.log('\nStarter / preset decks:');
  for (const d of starterDecks) {
    const cov = getDeckScriptCoverage(d, catalog);
    const tag = cov.fullyScripted
      ? '100% scripted'
      : `${cov.scripted}/${cov.totalNonTextless} scripted`;
    console.log(`  - ${d.id.padEnd(32)} ${d.name} (${tag})`);
  }
  process.exit(0);
}

function loadGenomeBot(genomePath: string): SimBot {
  const abs = path.resolve(process.cwd(), genomePath);
  const raw = fs.readFileSync(abs, 'utf8');
  const genome = JSON.parse(raw) as BotGenome;
  if (!genome || typeof genome !== 'object' || !genome.weights) {
    throw new Error(`Invalid BotGenome JSON at ${abs}`);
  }
  return createHybridBot({ name: genome.id || path.basename(abs, '.json'), genome });
}

function resolveCliBot(
  botNameArg: string | boolean | undefined,
  genomePathArg: string | boolean | undefined,
  fallbackName: string
): SimBot {
  if (typeof genomePathArg === 'string') {
    return loadGenomeBot(genomePathArg);
  }
  const name = typeof botNameArg === 'string' ? botNameArg : fallbackName;
  if (name.toLowerCase() === 'champion') {
    const champPath = path.resolve(process.cwd(), 'data/ai/champion.json');
    if (fs.existsSync(champPath)) {
      return loadGenomeBot(champPath);
    }
  }
  return getBotByName(name);
}

const games = typeof args.games === 'string' ? Math.max(1, parseInt(args.games, 10) || 100) : 100;
const seed = typeof args.seed === 'string' ? parseInt(args.seed, 10) || 20261209 : 20261209;
const maxTurns = typeof args['max-turns'] === 'string' ? parseInt(args['max-turns'], 10) || 40 : 40;
const defaultBot = typeof args.bot === 'string' ? args.bot : 'heuristic';
const sharedGenome = typeof args.genome === 'string' ? args.genome : undefined;
const p1Bot = resolveCliBot(
  args['p1-bot'],
  typeof args['p1-genome'] === 'string' ? args['p1-genome'] : sharedGenome,
  args.ab ? 'hybrid' : defaultBot
);
const p2Bot = resolveCliBot(
  args['p2-bot'],
  typeof args['p2-genome'] === 'string'
    ? args['p2-genome']
    : !args.ab && !args['p2-bot']
      ? sharedGenome
      : undefined,
  args.ab ? 'heuristic' : defaultBot
);

// Head-to-head A/B bot benchmark mode (--ab <games>, mirror matches across key decks or --decks)
if (args.ab) {
  const abGames =
    typeof args.ab === 'string' ? Math.max(1, parseInt(args.ab, 10) || games) : games;
  const defaultAbDeckIds = [
    'playtest-arena-ramp',
    'playtest-full-machines',
    'playtest-full-reanimators',
    'playtest-gene-converter-heaven',
    'playtest-minion-sorcs',
    'playtest-kingdom-chronites',
  ];

  let abDecks: DeckList[];
  if (typeof args.decks === 'string') {
    if (args.decks.trim().toLowerCase() === 'all') {
      abDecks = playtestDecks.filter((d) => getDeckScriptCoverage(d, catalog).fullyScripted);
    } else {
      const ids = args.decks
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      abDecks = ids
        .map((id) => allDecks.find((d) => d.id === id))
        .filter((d): d is DeckList => Boolean(d));
    }
  } else {
    abDecks = defaultAbDeckIds
      .map((id) => allDecks.find((d) => d.id === id))
      .filter((d): d is DeckList => Boolean(d));
  }

  if (abDecks.length === 0) {
    console.error('No valid decks found for --ab mode.');
    process.exit(1);
  }

  const startMs = performance.now();
  let totalP1Wins = 0;
  let totalP2Wins = 0;
  let totalUnresolved = 0;
  let totalGames = 0;
  const totalTerminations: Record<string, number> = {
    GAME_OVER: 0,
    TURN_CAP: 0,
    ACTION_CAP: 0,
    STUCK: 0,
    ENGINE_ERROR: 0,
    INVARIANT_VIOLATION: 0,
  };
  const perDeck: Array<{
    deckId: string;
    deckName: string;
    p1Wins: number;
    p2Wins: number;
    unresolved: number;
    p1WinRate: number;
    avgTurns: number;
    avgActions: number;
    gamesPerSec: number;
    terminations: Record<string, number>;
  }> = [];

  console.log('==================================================================================');
  console.log(
    `REMNANTS HEAD-TO-HEAD A/B BENCHMARK (${abGames} games/deck · P1=${p1Bot.name} vs P2=${p2Bot.name})`
  );
  console.log('==================================================================================');
  console.log(
    'Deck'.padEnd(28) +
      `${p1Bot.name}`.padStart(8) +
      `${p2Bot.name}`.padStart(10) +
      'Unres'.padStart(7) +
      'P1 WR'.padStart(9) +
      'AvgT'.padStart(7) +
      'Acts'.padStart(7) +
      'G/s'.padStart(7)
  );
  console.log('-'.repeat(83));

  for (let i = 0; i < abDecks.length; i++) {
    const deck = abDecks[i];
    const rep = runBatchSimulation({
      p1Deck: deck,
      p2Deck: deck,
      p1Bot,
      p2Bot,
      cardCatalog: catalog,
      games: abGames,
      baseSeed: (seed + i * 1009) | 0,
      alternateFirstPlayer: !args['no-alternate'],
      maxTurns,
    });

    totalP1Wins += rep.p1Wins;
    totalP2Wins += rep.p2Wins;
    totalUnresolved += rep.unresolved;
    totalGames += rep.gamesRequested;
    for (const [k, v] of Object.entries(rep.terminationCounts)) {
      totalTerminations[k] = (totalTerminations[k] ?? 0) + v;
    }

    perDeck.push({
      deckId: deck.id,
      deckName: deck.name,
      p1Wins: rep.p1Wins,
      p2Wins: rep.p2Wins,
      unresolved: rep.unresolved,
      p1WinRate: rep.p1WinRate,
      avgTurns: rep.turns.avg,
      avgActions: rep.avgActionsPerGame,
      gamesPerSec: rep.gamesPerSec,
      terminations: rep.terminationCounts,
    });

    const wr =
      rep.p1Wins + rep.p2Wins > 0 ? `${(rep.p1WinRate * 100).toFixed(1)}%` : '  -  ';
    console.log(
      deck.name.slice(0, 27).padEnd(28) +
        String(rep.p1Wins).padStart(8) +
        String(rep.p2Wins).padStart(10) +
        String(rep.unresolved).padStart(7) +
        wr.padStart(9) +
        rep.turns.avg.toFixed(1).padStart(7) +
        rep.avgActionsPerGame.toFixed(0).padStart(7) +
        rep.gamesPerSec.toFixed(1).padStart(7)
    );
  }

  const totalMs = Math.max(1, Math.round(performance.now() - startMs));
  const overallGps = ((totalGames / totalMs) * 1000).toFixed(1);
  const totalDecided = totalP1Wins + totalP2Wins;
  const overallWr =
    totalDecided > 0 ? `${((totalP1Wins / totalDecided) * 100).toFixed(1)}%` : '-';

  console.log('==================================================================================');
  console.log(
    `OVERALL (${totalGames} games in ${totalMs}ms · ${overallGps} games/s): ` +
      `${p1Bot.name} ${totalP1Wins} - ${totalP2Wins} ${p2Bot.name} (${overallWr} WR, ${totalUnresolved} unresolved)`
  );
  console.log(
    `Terminations: ` +
      Object.entries(totalTerminations)
        .map(([k, v]) => `${k}=${v}`)
        .join(' · ')
  );

  if (typeof args.out === 'string') {
    const outPath = path.resolve(process.cwd(), args.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(
      outPath,
      JSON.stringify(
        {
          gamesPerDeck: abGames,
          p1Bot: p1Bot.name,
          p2Bot: p2Bot.name,
          totalMs,
          overallGps: Number(overallGps),
          totalP1Wins,
          totalP2Wins,
          totalUnresolved,
          totalTerminations,
          perDeck,
        },
        null,
        2
      ),
      'utf8'
    );
    console.log(`Saved A/B telemetry to ${outPath}`);
  }
  process.exit(0);
}

// Round-robin matrix mode across all 100%-scripted playtest decks (or custom comma-separated --decks)
if (args.matrix) {
  let matrixDecks: DeckList[];
  if (typeof args.decks === 'string') {
    const ids = args.decks.split(',').map((s) => s.trim()).filter(Boolean);
    matrixDecks = ids
      .map((id) => allDecks.find((d) => d.id === id))
      .filter((d): d is DeckList => Boolean(d));
  } else {
    matrixDecks = playtestDecks.filter((d) => getDeckScriptCoverage(d, catalog).fullyScripted);
  }

  if (matrixDecks.length < 2) {
    console.error('Need at least 2 decks for --matrix mode.');
    process.exit(1);
  }

  const startMs = performance.now();
  const winGrid: Record<string, Record<string, string>> = {};
  const overall: Record<string, { wins: number; games: number }> = {};
  for (const d of matrixDecks) {
    winGrid[d.id] = {};
    overall[d.id] = { wins: 0, games: 0 };
  }

  const matchupReports: Array<{
    p1: string;
    p2: string;
    p1WinRate: number;
    decided: number;
    avgTurns: number;
  }> = [];
  const totalTerminations: Record<string, number> = {
    GAME_OVER: 0,
    TURN_CAP: 0,
    ACTION_CAP: 0,
    STUCK: 0,
    ENGINE_ERROR: 0,
    INVARIANT_VIOLATION: 0,
  };
  const errorSamples: string[] = [];

  for (let i = 0; i < matrixDecks.length; i++) {
    winGrid[matrixDecks[i].id][matrixDecks[i].id] = '  --  ';
    for (let j = i + 1; j < matrixDecks.length; j++) {
      const d1 = matrixDecks[i];
      const d2 = matrixDecks[j];
      const rep = runBatchSimulation({
        p1Deck: d1,
        p2Deck: d2,
        p1Bot,
        p2Bot,
        cardCatalog: catalog,
        games,
        baseSeed: (seed + i * 997 + j * 31) | 0,
        alternateFirstPlayer: !args['no-alternate'],
        maxTurns,
      });
      const decided = rep.p1Wins + rep.p2Wins;
      winGrid[d1.id][d2.id] = `${(rep.p1WinRate * 100).toFixed(0).padStart(4)}% `;
      winGrid[d2.id][d1.id] = `${(rep.p2WinRate * 100).toFixed(0).padStart(4)}% `;
      overall[d1.id].wins += rep.p1Wins;
      overall[d1.id].games += decided;
      overall[d2.id].wins += rep.p2Wins;
      overall[d2.id].games += decided;
      for (const [k, v] of Object.entries(rep.terminationCounts)) {
        totalTerminations[k] = (totalTerminations[k] ?? 0) + v;
      }
      if (rep.sampleFailures.length > 0 && errorSamples.length < 10) {
        for (const f of rep.sampleFailures) {
          if (errorSamples.length < 10) {
            errorSamples.push(
              `${d1.name} vs ${d2.name} (seed ${f.seed}, ${f.termination}): ${f.errorDetail ?? 'no detail'}`
            );
          }
        }
      }
      matchupReports.push({
        p1: d1.name,
        p2: d2.name,
        p1WinRate: rep.p1WinRate,
        decided,
        avgTurns: rep.turns.avg,
      });
    }
  }

  const totalMs = Math.max(1, Math.round(performance.now() - startMs));
  const totalGames = Object.values(totalTerminations).reduce((a, b) => a + b, 0);
  const matrixGps = ((totalGames / totalMs) * 1000).toFixed(1);
  const botLabel = p1Bot.name === p2Bot.name ? `${p1Bot.name} bot` : `${p1Bot.name} vs ${p2Bot.name}`;
  console.log('========================================================================');
  console.log(`REMNANTS ROUND-ROBIN MATRIX (${games} games/pair · ${botLabel} · ${totalMs}ms · ${matrixGps} games/s)`);
  console.log('========================================================================');
  const colWidth = 10;
  const header = 'Deck'.padEnd(26) + matrixDecks.map((d) => d.name.slice(0, 8).padStart(colWidth)).join('') + '   Overall';
  console.log(header);
  console.log('-'.repeat(header.length));
  for (const d of matrixDecks) {
    const ov = overall[d.id];
    const ovPct = ov.games > 0 ? `${((ov.wins / ov.games) * 100).toFixed(1)}%` : '  -  ';
    const row =
      d.name.slice(0, 25).padEnd(26) +
      matrixDecks.map((opp) => winGrid[d.id][opp.id].padStart(colWidth)).join('') +
      ovPct.padStart(10);
    console.log(row);
  }
  console.log('========================================================================');
  console.log(
    `Terminations (${totalGames} games): ` +
      Object.entries(totalTerminations)
        .map(([k, v]) => `${k}=${v}`)
        .join(' · ')
  );
  if (errorSamples.length > 0) {
    console.log('Sample errors/violations:');
    for (const s of errorSamples) console.log(`  - ${s}`);
  }

  if (typeof args.out === 'string') {
    const outPath = path.resolve(process.cwd(), args.out);
    fs.mkdirSync(path.dirname(outPath), { recursive: true });
    fs.writeFileSync(outPath, JSON.stringify({ gamesPerPair: games, totalMs, overall, matchupReports }, null, 2), 'utf8');
    console.log(`Saved matrix telemetry to ${outPath}`);
  }
  process.exit(0);
}

const p1DeckId = typeof args.p1 === 'string' ? args.p1 : 'playtest-even-kingdom';
const p2DeckId = typeof args.p2 === 'string' ? args.p2 : 'playtest-arena-ramp';
const p1Deck = allDecks.find((d) => d.id === p1DeckId);
const p2Deck = allDecks.find((d) => d.id === p2DeckId);

if (!p1Deck || !p2Deck) {
  console.error(
    `Deck not found. Use --list-decks to view available IDs (got p1="${p1DeckId}", p2="${p2DeckId}").`
  );
  process.exit(1);
}

const topCards = typeof args.top === 'string' ? parseInt(args.top, 10) || 10 : 10;

const report = runBatchSimulation({
  p1Deck,
  p2Deck,
  p1Bot,
  p2Bot,
  cardCatalog: catalog,
  games,
  baseSeed: seed,
  alternateFirstPlayer: !args['no-alternate'],
  maxTurns,
});

console.log(formatSimulationSummary(report, topCards));

if (typeof args.out === 'string') {
  const outPath = path.resolve(process.cwd(), args.out);
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
  console.log(`Saved full JSON telemetry to ${outPath}`);
}
