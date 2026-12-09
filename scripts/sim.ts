import fs from 'node:fs';
import path from 'node:path';
import { createSeedDataset } from '../src/data/tabs';
import { createStarterDecks } from '../src/engine/decks';
import type { CardDefinition } from '../src/engine/types';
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
const starterDecks = createStarterDecks(dataset.playableCards);

if (args['list-decks']) {
  console.log('Available starter decks:');
  for (const d of starterDecks) {
    console.log(`  - ${d.id}: ${d.name} (${d.cardIds.length} cards)`);
  }
  process.exit(0);
}

const p1DeckId = typeof args.p1 === 'string' ? args.p1 : 'starter-kingdom-l4';
const p2DeckId = typeof args.p2 === 'string' ? args.p2 : 'starter-sorcerers-l4';
const p1Deck = starterDecks.find((d) => d.id === p1DeckId);
const p2Deck = starterDecks.find((d) => d.id === p2DeckId);

if (!p1Deck || !p2Deck) {
  console.error(
    `Deck not found. Use --list-decks to view available IDs (got p1="${p1DeckId}", p2="${p2DeckId}").`
  );
  process.exit(1);
}

const games = typeof args.games === 'string' ? Math.max(1, parseInt(args.games, 10) || 100) : 100;
const seed = typeof args.seed === 'string' ? parseInt(args.seed, 10) || 20261209 : 20261209;
const maxTurns = typeof args['max-turns'] === 'string' ? parseInt(args['max-turns'], 10) || 40 : 40;
const defaultBot = typeof args.bot === 'string' ? args.bot : 'heuristic';
const p1Bot = getBotByName(typeof args['p1-bot'] === 'string' ? args['p1-bot'] : defaultBot);
const p2Bot = getBotByName(typeof args['p2-bot'] === 'string' ? args['p2-bot'] : defaultBot);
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
