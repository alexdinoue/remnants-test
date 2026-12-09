import fs from 'node:fs';
import path from 'node:path';
import { createPlaytestDecks, getDeckScriptCoverage } from '../src/data/playtestDecks';
import { createSeedDataset } from '../src/data/tabs';
import { createStarterDecks } from '../src/engine/decks';
import type { CardDefinition, DeckList } from '../src/engine/types';
import { getBotByName } from '../src/sim/bots';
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

const games = typeof args.games === 'string' ? Math.max(1, parseInt(args.games, 10) || 100) : 100;
const seed = typeof args.seed === 'string' ? parseInt(args.seed, 10) || 20261209 : 20261209;
const maxTurns = typeof args['max-turns'] === 'string' ? parseInt(args['max-turns'], 10) || 40 : 40;
const defaultBot = typeof args.bot === 'string' ? args.bot : 'heuristic';
const p1Bot = getBotByName(typeof args['p1-bot'] === 'string' ? args['p1-bot'] : defaultBot);
const p2Bot = getBotByName(typeof args['p2-bot'] === 'string' ? args['p2-bot'] : defaultBot);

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

  const totalMs = Math.round(performance.now() - startMs);
  console.log('========================================================================');
  console.log(`REMNANTS ROUND-ROBIN MATRIX (${games} games/pair · ${p1Bot.name} bot · ${totalMs}ms)`);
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
  const totalGames = Object.values(totalTerminations).reduce((a, b) => a + b, 0);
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
