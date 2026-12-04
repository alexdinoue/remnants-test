import test from 'node:test';
import assert from 'node:assert/strict';
import { detectDelimiter, normalizeCardList, parseDelimitedText } from './csvParser';
import {
  CANONICAL_TAB_NAMES,
  createSeedDataset,
  deserializeDatasetFromRepoJson,
  extractWelcomeOverview,
  importTabIntoDataset,
  serializeDatasetToRepoJson,
} from './tabs';

test('RFC-4180 parser handles quoted multiline cells, escaped quotes, and TSV auto-detection', () => {
  const tsv = 'id\tname\tfaction\tregion\ttype\tloyalty_level\tcost\tatk\thp\tspd\tdur\tcard_effects\nT01\tTest Knight\tKingdom\tFront\tMinion\t1\tLV2\t2\t3\t1\t\t"Line 1\n""Quoted"" Line 2"';
  assert.equal(detectDelimiter(tsv), '\t');

  const parsed = parseDelimitedText(tsv);
  assert.equal(parsed.delimiter, '\t');
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0][11], 'Line 1\n"Quoted" Line 2');

  const norm = normalizeCardList(parsed.headers, parsed.rows, 'imported');
  assert.equal(norm.playableCards.length, 1);
  assert.equal(norm.playableCards[0].name, 'Test Knight');
  assert.equal(norm.playableCards[0].atk, 2);
  assert.equal(norm.playableCards[0].hp, 3);
  assert.equal(norm.playableCards[0].spd, 1);
});

test('Seed dataset loads Welcome tab, complete user Card List, and derives Faction Rules & Keywords cleanly', () => {
  const dataset = createSeedDataset();
  assert.equal(CANONICAL_TAB_NAMES.length, 19);
  assert.equal(dataset.tabs['Welcome to Remnants'].status, 'loaded');
  assert.equal(dataset.tabs['Card List'].status, 'loaded');
  assert.equal(dataset.tabs['Faction Rules'].status, 'loaded');
  assert.equal(dataset.tabs['Faction Keywords'].status, 'loaded');

  // Verify real user card dataset counts and integrity
  assert.ok(dataset.playableCards.length >= 240, `Expected >=240 playable cards, got ${dataset.playableCards.length}`);
  assert.equal(dataset.rulesCards.length, 16, 'Expected 8 Faction Rules + 8 Faction Keywords cards');
  assert.equal(dataset.backCards.length, 7, 'Expected 7 Card Back tokens');

  // Zero errors on the user's real CSV!
  const errors = dataset.cardDiagnostics.filter((d) => d.severity === 'error');
  assert.equal(errors.length, 0, `Unexpected CSV errors: ${JSON.stringify(errors)}`);

  // Verify Welcome overview extraction parses all 8 faction briefs (7 factions + Zal)
  const overview = extractWelcomeOverview(dataset);
  assert.equal(overview.pillars.length, 3);
  assert.equal(overview.factionBriefs.length, 8);
});

test('Multi-tab import and Repo JSON serialization round-trip cleanly', () => {
  const initial = createSeedDataset();
  const battleOrderTsv = 'Step\tPhase\tRule\n1\tDeclare\tChoose an unexhausted Front card with ATK > 0\n2\tReply\tOpen Speed Floor Reply Chain';

  const { dataset: updated, parsedRowCount, error } = importTabIntoDataset(
    initial,
    'Battle Order',
    battleOrderTsv
  );
  assert.equal(error, null);
  assert.equal(parsedRowCount, 2);
  assert.equal(updated.tabs['Battle Order'].status, 'loaded');
  assert.equal(updated.tabs['Battle Order'].source, 'imported');

  const json = serializeDatasetToRepoJson(updated);
  const { dataset: restored, error: loadErr } = deserializeDatasetFromRepoJson(json);
  assert.equal(loadErr, null);
  assert.ok(restored);
  assert.equal(restored.tabs['Battle Order'].status, 'loaded');
  assert.equal(restored.tabs['Battle Order'].rows.length, 2);
  assert.equal(restored.playableCards.length, updated.playableCards.length);
});
