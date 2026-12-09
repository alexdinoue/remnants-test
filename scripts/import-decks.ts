import fs from 'node:fs';
import path from 'node:path';
import {
  buildPlaytestDecksFromRows,
  getDeckScriptCoverage,
  parsePlaytestDecksCsvRows,
} from '../src/data/playtestDecks';
import { createSeedDataset } from '../src/data/tabs';
import { validateDeck } from '../src/engine/decks';
import type { CardDefinition } from '../src/engine/types';

const csvPath = path.resolve(process.cwd(), process.argv[2] ?? 'data/playtest-decks.csv');
const outPath = path.resolve(process.cwd(), 'src/data/raw/playtestDecks.json');

const csvText = fs.readFileSync(csvPath, 'utf8');
const rows = parsePlaytestDecksCsvRows(csvText);

fs.writeFileSync(outPath, JSON.stringify(rows, null, 2) + '\n', 'utf8');

const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));
const decks = buildPlaytestDecksFromRows(rows, dataset.playableCards);

console.log(`Imported ${decks.length} playtest decks from ${path.relative(process.cwd(), csvPath)} -> ${path.relative(process.cwd(), outPath)}\n`);

for (const deck of decks) {
  const val = validateDeck(deck, catalog);
  const cov = getDeckScriptCoverage(deck, catalog);
  const loyaltyStr = Object.entries(deck.loyalty)
    .filter(([, v]) => v > 0)
    .map(([f, v]) => `${f} L${v}`)
    .join(' / ');
  const status = val.valid ? 'VALID' : `INVALID (${val.errors.join('; ')})`;
  const covStr = cov.fullyScripted
    ? '100% scripted'
    : `${cov.scripted}/${cov.totalNonTextless} scripted (missing: ${cov.missingIds.join(', ')})`;
  console.log(`  [${deck.id}] ${deck.name}`);
  console.log(`     ${loyaltyStr}${deck.usesZal ? ' + Zal' : ''} · ${deck.cardIds.length} cards · ${status} · ${covStr}`);
}
