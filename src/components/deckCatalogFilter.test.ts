import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createPlaytestDecks } from '../data/playtestDecks';
import { createSeedDataset } from '../data/tabs';
import { createEmptyLoyalty } from '../engine/factions';
import type { CardDefinition, DeckList } from '../engine/types';
import {
  enrichDeckForSelector,
  filterEnrichedDecks,
  formatPlayerDeckDescription,
  type DeckFactionFilter,
  type DeckGroupFilter,
} from './deckCatalogFilter';

function makeMockDeck(overrides: Partial<DeckList> & { category?: string }): DeckList {
  return {
    id: 'playtest-sample',
    name: 'Sample Deck',
    loyalty: createEmptyLoyalty(),
    leadingOrder: [],
    usesZal: false,
    cardIds: Array(40).fill('KG030'),
    ...overrides,
  };
}

describe('deckCatalogFilter scalable 50+ deck classifier & search', () => {
  const customDeck = enrichDeckForSelector(
    makeMockDeck({
      id: 'custom-1',
      name: 'My Brew',
      loyalty: { ...createEmptyLoyalty(), Kingdom: 4 },
      leadingOrder: ['Kingdom'],
    }),
    true
  );

  const orig15Deck = enrichDeckForSelector(
    makeMockDeck({
      id: 'playtest-even-kingdom',
      name: 'Even Kingdom',
      description: 'No Zal — Try to skip drawing and combat to level up twice',
      loyalty: { ...createEmptyLoyalty(), Kingdom: 4 },
      leadingOrder: ['Kingdom'],
    }),
    false
  );

  const hybridDeck = enrichDeckForSelector(
    makeMockDeck({
      id: 'playtest-hybrid-kg2-cn2',
      name: 'Hybrid KG2/CN2: Tax Collector & Flatten Snipers',
      loyalty: { ...createEmptyLoyalty(), Kingdom: 2, Chronites: 2 },
      leadingOrder: ['Kingdom', 'Chronites'],
    }),
    false
  );

  const voidPurityDeck = enrichDeckForSelector(
    makeMockDeck({
      id: 'playtest-zal-void-1',
      name: 'Zal Void #1: 0-Loyalty Purity + Archer Ping',
      usesZal: true,
      cardIds: ['ZL003', ...Array(39).fill('KG028')],
    }),
    false
  );

  const rainbowWackyDeck = enrichDeckForSelector(
    makeMockDeck({
      id: 'playtest-wacky-1',
      name: 'Wacky #1: All-L1 Rainbow + Sympathizer',
      usesZal: true,
      loyalty: {
        ...createEmptyLoyalty(),
        Machines: 1,
        Kingdom: 1,
        Chronites: 1,
        Arena: 1,
      },
      leadingOrder: ['Machines', 'Kingdom', 'Chronites', 'Arena'],
      cardIds: ['ZL009', ...Array(39).fill('KG030')],
    }),
    false
  );

  const catalog = [customDeck, orig15Deck, hybridDeck, voidPurityDeck, rainbowWackyDeck];

  it('classifies Core Meta (Core-16), Pure L4, Hybrids, Zal/Void Purity, Wacky/Rogue, and Custom decks accurately', () => {
    assert.equal(customDeck.isCustom, true);
    assert.equal(customDeck.primaryBadgeLabel, 'Custom');

    assert.equal(orig15Deck.isOriginal15, true);
    assert.equal(orig15Deck.primaryBadgeLabel, 'Core Meta');
    assert.equal(orig15Deck.isPureL4, true);
    assert.equal(orig15Deck.strategyPreview, 'Try to skip drawing and combat to level up twice');

    assert.equal(hybridDeck.isHybrid, true);
    assert.equal(hybridDeck.compactLoyaltyText, 'KG L2 · CN L2');

    assert.equal(voidPurityDeck.hasZal, true);
    assert.equal(voidPurityDeck.hasVoidPurity, true);
    assert.equal(voidPurityDeck.compactLoyaltyText, '0-Loyalty Zal');
    assert.equal(voidPurityDeck.primaryBadgeLabel, 'Void / Purity');

    assert.equal(rainbowWackyDeck.isWackyRogue, true);
    assert.equal(rainbowWackyDeck.isHybrid, true);
    assert.equal(rainbowWackyDeck.hasZal, true);
  });

  it('filters by group pills, faction pills, and multi-term search queries', () => {
    assert.equal(
      filterEnrichedDecks(catalog, { group: 'CUSTOM', faction: 'ALL', query: '' }).length,
      1
    );
    assert.equal(
      filterEnrichedDecks(catalog, { group: 'ORIGINAL_15', faction: 'ALL', query: '' }).length,
      1
    );
    assert.equal(
      filterEnrichedDecks(catalog, { group: 'HYBRID', faction: 'Chronites', query: '' }).length,
      2
    );
    assert.equal(
      filterEnrichedDecks(catalog, { group: 'ZAL_VOID', faction: 'Zal', query: 'purity' })[0]?.deck
        .id,
      'playtest-zal-void-1'
    );
    assert.equal(
      filterEnrichedDecks(catalog, { group: 'WACKY_ROGUE', faction: 'ALL', query: 'rainbow' })[0]
        ?.deck.id,
      'playtest-wacky-1'
    );
  });

  it('enriches and indexes all 89 bundled playtest decks with clean player-facing strategy guides and zero telemetry leaks', () => {
    const dataset = createSeedDataset();
    const bundled = createPlaytestDecks(dataset.playableCards);
    assert.equal(bundled.length, 89, `Expected 89 bundled decks, got ${bundled.length}`);

    const enriched = bundled.map((d) => enrichDeckForSelector(d, false));
    const forbiddenRe = /%|\bWR\b|CastWR|playWR|AvgT|S-Tier|A-Tier|Andrea/i;
    for (const meta of enriched) {
      assert.ok(
        meta.strategyPreview.length > 0,
        `Expected non-empty strategyPreview on ${meta.deck.id}`
      );
      assert.equal(
        forbiddenRe.test(meta.deck.description ?? ''),
        false,
        `Unexpected telemetry leak in deck.description for ${meta.deck.id}: "${meta.deck.description}"`
      );
      assert.equal(
        forbiddenRe.test(meta.strategyPreview),
        false,
        `Unexpected telemetry leak in strategyPreview for ${meta.deck.id}: "${meta.strategyPreview}"`
      );
    }

    assert.equal(
      filterEnrichedDecks(enriched, { group: 'ORIGINAL_15', faction: 'ALL', query: '' }).length,
      16
    );

    const nonEmptyGroups: DeckGroupFilter[] = [
      'ALL',
      'ORIGINAL_15',
      'PURE_L4',
      'HYBRID',
      'ZAL_VOID',
      'WACKY_ROGUE',
    ];
    for (const group of nonEmptyGroups) {
      const count = filterEnrichedDecks(enriched, { group, faction: 'ALL', query: '' }).length;
      assert.ok(count > 0, `Expected group ${group} to match bundled decks`);
    }

    const factions: DeckFactionFilter[] = [
      'Kingdom',
      'Sorcerers',
      'Machines',
      'Reanimators',
      'Arena',
      'Gene Hunters',
      'Chronites',
      'Zal',
    ];
    for (const faction of factions) {
      const count = filterEnrichedDecks(enriched, { group: 'ALL', faction, query: '' }).length;
      assert.ok(count > 0, `Expected faction ${faction} to match bundled decks`);
    }
  });

  it('sanitizes legacy win-rate telemetry from saved custom decks and generates Key cards fallback when blank', () => {
    const dataset = createSeedDataset();
    const cardCatalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));

    const legacySavedCustom = makeMockDeck({
      id: 'custom-legacy',
      name: 'Old Saved Clone',
      description:
        'No Zal (Wave 1 Legal) — S-Tier v2 Rush the Front early and finish with burn (71.7% Core-15 WR, 7-1 vs Even Kingdom).',
    });
    assert.equal(
      formatPlayerDeckDescription(legacySavedCustom, cardCatalog),
      'Rush the Front early and finish with burn.'
    );

    const nonTextlessSample = dataset.playableCards.filter(
      (c) => c.layout !== 'Textless' && Boolean(c.effects?.trim())
    );
    const textlessSample = dataset.playableCards.find((c) => c.layout === 'Textless')!;
    const c1 = nonTextlessSample[0]!;
    const c2 = nonTextlessSample[1]!;
    const c3 = nonTextlessSample[2]!;
    const blankCustom = makeMockDeck({
      id: 'custom-blank',
      name: 'Imported URL Brew',
      description: '',
      cardIds: [
        ...Array(4).fill(textlessSample.id),
        ...Array(4).fill(c1.id),
        ...Array(3).fill(c2.id),
        ...Array(2).fill(c3.id),
      ],
    });
    const keyCardsSummary = formatPlayerDeckDescription(blankCustom, cardCatalog);
    assert.equal(keyCardsSummary, `Key cards: ${c1.name}, ${c2.name}, ${c3.name}`);
  });
});
