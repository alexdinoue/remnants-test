import test from 'node:test';
import assert from 'node:assert/strict';
import { detectDelimiter, normalizeCardList, parseDelimitedText } from './csvParser';
import {
  createPlaytestDecks,
  getDeckScriptCoverage,
  normalizePhysicalDeckCardIds,
} from './playtestDecks';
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

test('Seed dataset bakes all 17 canonical Remnants tabs and 270 playable cards with 0 errors', () => {
  const dataset = createSeedDataset();
  assert.equal(CANONICAL_TAB_NAMES.length, 17);
  assert.equal(dataset.schemaVersion, 2);

  for (const tabName of CANONICAL_TAB_NAMES) {
    const entry = dataset.tabs[tabName];
    assert.equal(entry.status, 'loaded', `Expected tab "${tabName}" to be loaded in seed`);
    assert.ok(entry.rows.length > 0, `Expected tab "${tabName}" to have rows`);
  }

  // Verify real user card dataset counts and integrity
  assert.equal(dataset.playableCards.length, 270, 'Expected 270 playable cards');
  assert.equal(dataset.rulesCards.length, 16, 'Expected 8 Faction Rules + 8 Faction Keywords cards');
  assert.equal(dataset.backCards.length, 7, 'Expected 7 Card Back tokens');

  // Zero errors on the user's real CSV
  const errors = dataset.cardDiagnostics.filter((d) => d.severity === 'error');
  assert.equal(errors.length, 0, `Unexpected CSV errors: ${JSON.stringify(errors)}`);

  // Verify Welcome overview extraction parses all 8 faction briefs (7 factions + Zal)
  const overview = extractWelcomeOverview(dataset);
  assert.equal(overview.pillars.length, 3);
  assert.equal(overview.factionBriefs.length, 8);
});

test('Multi-tab import and Repo JSON serialization round-trip cleanly', () => {
  const initial = createSeedDataset();
  const battleOrderTsv = 'Step\tRule\n1\tExhaust attacker immediately\n2\tOpen Speed Floor Reply Chain';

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

test('Playtest decks bake all 15 canonical 40-card CSV decks (including Full Chronites, Pure 0-Loyalty Full Zal & Full Gene Hunters) at 100% script coverage', () => {
  const dataset = createSeedDataset();
  const catalog = new Map(dataset.playableCards.map((c) => [c.id, c]));
  const playtests = createPlaytestDecks(dataset.playableCards);

  assert.equal(playtests.length, 15);

  // Verify Chronites Future-face deck-builder URL normalization (CN024 -> CN023, CN030 -> CN029)
  assert.deepEqual(normalizePhysicalDeckCardIds(['CN024', 'CN030', 'CN001'], catalog), [
    'CN023',
    'CN029',
    'CN001',
  ]);

  const fullChronites = playtests.find((d) => d.id === 'playtest-full-chronites');
  assert.ok(fullChronites, 'Expected playtest-full-chronites');
  assert.equal(fullChronites.cardIds.length, 40);
  assert.equal(fullChronites.loyalty.Chronites, 4);
  assert.equal(fullChronites.usesZal, false);
  assert.ok(fullChronites.cardIds.includes('CN023') && !fullChronites.cardIds.includes('CN024'));
  assert.ok(fullChronites.cardIds.includes('CN029') && !fullChronites.cardIds.includes('CN030'));

  const fullZal = playtests.find((d) => d.id === 'playtest-full-zal');
  assert.ok(fullZal, 'Expected playtest-full-zal');
  assert.equal(fullZal.cardIds.length, 40);
  assert.equal(fullZal.usesZal, true);
  assert.equal(
    Object.values(fullZal.loyalty).reduce((sum, v) => sum + v, 0),
    0,
    'Full Zal should have 0 non-Zal Loyalty points'
  );
  assert.ok(fullZal.cardIds.every((id) => id.startsWith('ZL')));

  const fullGeneHunters = playtests.find((d) => d.id === 'playtest-full-gene-hunters');
  assert.ok(fullGeneHunters, 'Expected playtest-full-gene-hunters');
  assert.equal(fullGeneHunters.cardIds.length, 40);
  assert.equal(fullGeneHunters.loyalty['Gene Hunters'], 4);
  assert.equal(fullGeneHunters.usesZal, false);
  assert.ok(fullGeneHunters.cardIds.every((id) => id.startsWith('GH')));

  for (const deck of playtests) {
    assert.equal(deck.cardIds.length, 40, `Expected 40 cards in ${deck.name}`);
    const cov = getDeckScriptCoverage(deck, catalog);
    assert.equal(
      cov.fullyScripted,
      true,
      `Expected 100% script coverage for ${deck.name}, missing: ${cov.missingIds.join(', ')}`
    );
  }
});
