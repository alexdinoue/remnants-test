import test from 'node:test';
import assert from 'node:assert/strict';
import { detectDelimiter, normalizeCardList, parseDelimitedText } from './csvParser';
import {
  PLAYTEST_DECK_CATEGORIES,
  createPlaytestDecks,
  getDeckScriptCoverage,
  normalizePhysicalDeckCardIds,
  parseDeckUrlDeclaration,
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

  // Verify non-nesting card wording errata on CN025 Dimension Weaver & CN024 Planar Wraith
  const cn025 = dataset.playableCards.find((c) => c.id === 'CN025');
  const cn024 = dataset.playableCards.find((c) => c.id === 'CN024');
  assert.ok(cn025?.effects.includes('; it then leaves the game after resolving any (Play) effects'));
  assert.ok(
    cn024?.effects.includes(
      '; it then leaves the game after its (Play) effect and ensuing battle end, and its controller takes 1 damage'
    )
  );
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

test('Playtest decks bake all 89 canonical & theorycrafted 40-card CSV decks (Core-16, 21/21 pairs, Wave-1, Arena 30-card Mastery, and ZL003 Void/Purity lists) at 100% script coverage', () => {
  const dataset = createSeedDataset();
  const catalog = new Map(dataset.playableCards.map((c) => [c.id, c]));
  const playtests = createPlaytestDecks(dataset.playableCards);

  assert.equal(playtests.length, 89);

  // Verify Chronites Future-face deck-builder URL normalization (CN024 -> CN023, CN030 -> CN029)
  assert.deepEqual(normalizePhysicalDeckCardIds(['CN024', 'CN030', 'CN001'], catalog), [
    'CN023',
    'CN029',
    'CN001',
  ]);

  // Verify explicit URL Loyalty & Leading tie-break parser (&l=NONE, &l=MC:2,KG:2, &l=KG:3&z=1)
  const zeroDecl = parseDeckUrlDeclaration('https://alexinoue.com/remnants/deck-builder/?d=ZL003:4&l=NONE&z=1');
  assert.ok(zeroDecl.explicitLoyalty);
  assert.equal(
    Object.values(zeroDecl.explicitLoyalty.loyalty).reduce((s, v) => s + v, 0),
    0
  );
  assert.equal(zeroDecl.explicitUsesZal, true);

  const tieDecl = parseDeckUrlDeclaration('https://alexinoue.com/remnants/deck-builder/?d=KG011:4&l=MC:2,KG:2');
  assert.ok(tieDecl.explicitLoyalty);
  assert.deepEqual(tieDecl.explicitLoyalty.leadingOrder, ['Machines', 'Kingdom']);

  // Verify all 6 categories are populated with exact counts (16 + 26 + 25 + 12 + 4 + 6 = 89)
  for (const cat of PLAYTEST_DECK_CATEGORIES) {
    assert.ok(
      playtests.some((d) => d.category === cat),
      `Expected at least one playtest deck in category "${cat}"`
    );
  }
  assert.equal(playtests.filter((d) => d.category === 'Core Playtest').length, 16);
  assert.equal(playtests.filter((d) => d.category === 'Pure L4').length, 26);
  assert.equal(playtests.filter((d) => d.category === 'Hybrid L2+').length, 25);
  assert.equal(playtests.filter((d) => d.category === 'Zal & +Zal').length, 12);
  assert.equal(playtests.filter((d) => d.category === 'Void / Purity').length, 4);
  assert.equal(playtests.filter((d) => d.category === 'Wacky / Rogue').length, 6);

  const fullChronites = playtests.find((d) => d.id === 'playtest-full-chronites');
  assert.ok(fullChronites, 'Expected playtest-full-chronites');
  assert.equal(fullChronites.cardIds.length, 40);
  assert.equal(fullChronites.loyalty.Chronites, 4);
  assert.equal(fullChronites.usesZal, false);
  assert.ok(fullChronites.cardIds.includes('CN023') && !fullChronites.cardIds.includes('CN024'));
  assert.ok(fullChronites.cardIds.includes('CN029') && !fullChronites.cardIds.includes('CN030'));

  const pureZal = playtests.find(
    (d) => d.id === 'playtest-zal-core-pure-0-loyalty-barracks-monument-teleporter'
  );
  assert.ok(pureZal, 'Expected Pure 0-Loyalty Zal Core deck');
  assert.equal(pureZal.cardIds.length, 40);
  assert.equal(pureZal.usesZal, true);
  assert.equal(
    Object.values(pureZal.loyalty).reduce((sum, v) => sum + v, 0),
    0,
    'Pure 0-Loyalty Zal should have 0 non-Zal Loyalty points'
  );
  assert.ok(pureZal.cardIds.every((id) => id.startsWith('ZL')));

  const pureGeneHunters = playtests.find(
    (d) => d.id === 'playtest-gh-l4-pure-cacupine-queen-beever-researcher-apex'
  );
  assert.ok(pureGeneHunters, 'Expected Pure Gene Hunters L4 deck');
  assert.equal(pureGeneHunters.cardIds.length, 40);
  assert.equal(pureGeneHunters.loyalty['Gene Hunters'], 4);
  assert.equal(pureGeneHunters.usesZal, false);
  assert.ok(pureGeneHunters.cardIds.every((id) => id.startsWith('GH')));

  // Verify <4-Loyalty Zal & ZL003 Void/Purity decks preserve exact sub-4 / 0 Loyalty
  const voidZero = playtests.find(
    (d) => d.cardIds.includes('ZL003') && Object.values(d.loyalty).every((v) => v === 0)
  );
  assert.ok(voidZero, 'Expected 0-Loyalty Purity deck');
  assert.equal(
    Object.values(voidZero.loyalty).reduce((s, v) => s + v, 0),
    0
  );
  assert.equal(voidZero.usesZal, true);

  const voidKg3 = playtests.find((d) => d.category === 'Void / Purity' && d.loyalty.Kingdom === 3);
  assert.ok(voidKg3, 'Expected KG3 Noble + Purity + Keep Void Storm deck');
  assert.equal(
    Object.values(voidKg3.loyalty).reduce((s, v) => s + v, 0),
    3
  );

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
