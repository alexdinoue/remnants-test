import assert from 'node:assert/strict';
import test from 'node:test';
import { createPlaytestDecks } from '../data/playtestDecks';
import { createSeedDataset } from '../data/tabs';
import { validateDeck } from '../engine/decks';
import { serializeDeckToJson } from '../storage/deckStorage';
import {
  buildShareableDeckUrl,
  formatDeckAsReadableText,
  parseIncomingSharedDeckFromLocation,
  parseSharedDeckInput,
} from './deckShare';

const dataset = createSeedDataset();
const catalog = new Map(dataset.cards.map((c) => [c.id, c]));
const playtestDecks = createPlaytestDecks(dataset.playableCards);

test('deckShare: round-trips shareable URL with 2/2 Leading tie-break, Zal flag, and deck name', () => {
  const sourceDeck = playtestDecks[0];
  assert.ok(sourceDeck, 'Expected at least one canonical playtest deck');

  const customTieDeck = {
    ...sourceDeck,
    name: 'Tie-Break Test Brew',
    loyalty: {
      Kingdom: 0,
      Sorcerers: 2,
      Machines: 2,
      Reanimators: 0,
      Arena: 0,
      'Gene Hunters': 0,
      Chronites: 0,
    },
    leadingOrder: ['Machines', 'Sorcerers'] as typeof sourceDeck.leadingOrder,
    usesZal: true,
    cardIds: Array(20).fill('MC001').concat(Array(20).fill('SR001')),
  };

  const url = buildShareableDeckUrl(
    customTieDeck,
    catalog,
    'https://example.com/remnants/'
  );
  assert.ok(url.includes('d=MC001:20,SR001:20') || url.includes('d=MC001:4'));

  const parsed = parseSharedDeckInput(url, catalog);
  assert.equal(parsed.error, null);
  assert.ok(parsed.deck);
  assert.equal(parsed.deck.name, 'Tie-Break Test Brew');
  assert.equal(parsed.deck.loyalty.Machines, 2);
  assert.equal(parsed.deck.loyalty.Sorcerers, 2);
  assert.deepEqual(parsed.deck.leadingOrder, ['Machines', 'Sorcerers']);
  assert.equal(parsed.deck.usesZal, true);
});

test('deckShare: imports external alexinoue.com/remnants/deck-builder/?d=... links including Chronites Future IDs', () => {
  for (const canon of playtestDecks) {
    const parsed = parseSharedDeckInput(canon.sourceUrl, catalog);
    assert.equal(parsed.error, null, `Failed on ${canon.name}: ${parsed.error}`);
    assert.ok(parsed.deck);
    const allowVoidCards = Boolean(
      parsed.deck.usesZal && parsed.deck.cardIds.includes('ZL003')
    );
    const validation = validateDeck(parsed.deck, catalog, { allowVoidCards });
    assert.equal(
      validation.valid,
      true,
      `Expected imported URL for ${canon.name} to validate cleanly: ${validation.errors.join('; ')}`
    );
  }
});

test('deckShare: imports bare ID:QTY codes, readable 4x text lists, and Deck JSON', () => {
  const sample = playtestDecks[0];

  // 1. Readable text list round-trip
  const readable = formatDeckAsReadableText(sample, catalog);
  const fromReadable = parseSharedDeckInput(readable, catalog);
  assert.equal(fromReadable.error, null);
  assert.ok(fromReadable.deck);
  assert.equal(fromReadable.deck.cardIds.length, 40);

  // 2. JSON round-trip
  const json = serializeDeckToJson(sample);
  const fromJson = parseSharedDeckInput(json, catalog);
  assert.equal(fromJson.error, null);
  assert.ok(fromJson.deck);
  assert.equal(fromJson.deck.cardIds.length, 40);

  // 3. Incoming location query detection (ignores ?room=ABCDEF)
  const roomIgnored = parseIncomingSharedDeckFromLocation(
    '?room=ABCDEF&d=KG001:4',
    catalog
  );
  assert.equal(roomIgnored, null);

  const locationDeck = parseIncomingSharedDeckFromLocation(
    '?d=KG001:4,KG002:4&n=Quick+Share',
    catalog
  );
  assert.ok(locationDeck);
  assert.equal(locationDeck.name, 'Quick Share');
  assert.equal(locationDeck.cardIds.length, 8);

  // 4. Bare alexinoue.com/remnants/deck-builder/?d=... ZL003 Void/Purity link without &l=NONE
  //    (5 factions' L1 cards would exceed 4 Loyalty points unless 0-Loyalty Purity fallback triggers)
  const barePurityUrl =
    'https://alexinoue.com/remnants/deck-builder/?d=ZL003:4,KG021:4,SR002:4,AR020:4,MC021:4,RA020:4,GH021:4,ZL016:4,ZL023:4,ZL027:4';
  const barePurityParsed = parseSharedDeckInput(barePurityUrl, catalog);
  assert.equal(barePurityParsed.error, null);
  assert.ok(barePurityParsed.deck);
  assert.equal(barePurityParsed.deck.usesZal, true);
  assert.equal(barePurityParsed.deck.leadingOrder.length, 0);
  const barePurityValidation = validateDeck(barePurityParsed.deck, catalog, {
    allowVoidCards: true,
  });
  assert.equal(
    barePurityValidation.valid,
    true,
    `Bare ZL003 Void URL failed validation: ${barePurityValidation.errors.join('; ')}`
  );
});
