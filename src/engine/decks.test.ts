import test from 'node:test';
import assert from 'node:assert/strict';
import { createPlaytestDecks } from '../data/playtestDecks';
import { createSeedDataset } from '../data/tabs';
import { createEmptyLoyalty, getLeadingLoyalty } from './factions';
import {
  DEFAULT_DECK_SIZE,
  autoFillDeckCards,
  buildAllFactionCardsDeck,
  createStarterDecks,
  getLegalCardsForDeck,
  shuffleCards,
  validateDeck,
} from './decks';
import { deserializeDeckFromJson, serializeDeckToJson } from '../storage/deckStorage';
import type { CardDefinition, DeckList } from './types';

const seedDataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(seedDataset.cards.map((c) => [c.id, c]));

test('All starter decks are valid 40-card Remnants decks with 0 errors', () => {
  const starters = createStarterDecks(seedDataset.playableCards);
  assert.ok(starters.length >= 7, `Expected at least 7 starter decks (including All-30 presets), got ${starters.length}`);

  for (const deck of starters) {
    const result = validateDeck(deck, catalog);
    assert.equal(
      result.valid,
      true,
      `Starter deck "${deck.name}" failed validation: ${result.errors.join('; ')}`
    );
    assert.equal(result.cardCount, DEFAULT_DECK_SIZE);
    assert.equal(result.voidCardIds.length, 0);
  }

  // Pure Sorcerers starter includes SR003 Mana Battery
  const pureSorcerers = starters.find((d) => d.id === 'starter-sorcerers-l4');
  assert.ok(pureSorcerers, 'Pure Sorcerers starter deck exists');
  assert.ok(
    pureSorcerers.cardIds.includes('SR003'),
    'Pure Sorcerers starter deck includes SR003 Mana Battery'
  );
});

test('Deck validator catches copy limits, deck size, LR Void Cards, Chronites Future faces, and missing declared factions', () => {
  const starters = createStarterDecks(seedDataset.playableCards);
  const kingdomStarter = starters.find((d) => d.id === 'starter-kingdom-l4')!;

  // 1. Over 4 copies of same card
  const tooManyCopies: DeckList = {
    ...kingdomStarter,
    cardIds: [...kingdomStarter.cardIds.slice(0, 35), 'KG030', 'KG030', 'KG030', 'KG030', 'KG030'],
  };
  const copyRes = validateDeck(tooManyCopies, catalog);
  assert.equal(copyRes.valid, false);
  assert.ok(copyRes.errors.some((e) => e.includes('4-copy limit')));

  // 2. Wrong deck size
  const shortDeck: DeckList = {
    ...kingdomStarter,
    cardIds: kingdomStarter.cardIds.slice(0, 30),
  };
  const sizeRes = validateDeck(shortDeck, catalog);
  assert.equal(sizeRes.valid, false);
  assert.ok(sizeRes.errors.some((e) => e.includes('require exactly 40 cards')));

  // 3. Undeclared faction LR1+ violation -> flagged as Void Card; LR0 splash -> legal!
  const withLr0Splash: DeckList = {
    ...kingdomStarter,
    cardIds: [...kingdomStarter.cardIds.slice(0, 39), 'GH028'],
  };
  const lr0Check = validateDeck(withLr0Splash, catalog);
  assert.equal(lr0Check.valid, true, 'LR0 cards like GH028 can legally splash into any deck');
  assert.equal(lr0Check.voidCardIds.length, 0);

  const withVoid: DeckList = {
    ...kingdomStarter,
    cardIds: [...kingdomStarter.cardIds.slice(0, 39), 'AR002'],
  };
  const voidStrict = validateDeck(withVoid, catalog);
  assert.equal(voidStrict.valid, false);
  assert.equal(voidStrict.voidCardIds.length, 1);

  const voidAllowed = validateDeck(withVoid, catalog, { allowVoidCards: true });
  assert.equal(voidAllowed.valid, true);
  assert.equal(voidAllowed.warnings.length, 1);

  // 4. Declared faction with 0 legal cards in deck (Deck Rules #3)
  const missingDeclared: DeckList = {
    ...kingdomStarter,
    loyalty: { ...createEmptyLoyalty(), Kingdom: 3, Machines: 1 },
    leadingOrder: ['Kingdom', 'Machines'],
  };
  const missingRes = validateDeck(missingDeclared, catalog);
  assert.equal(missingRes.valid, false);
  assert.ok(missingRes.errors.some((e) => e.includes('0 legal Machines cards')));

  // 5. Chronites Future reverse face rejected from decklist (must include Past face)
  const withFutureFace: DeckList = {
    ...kingdomStarter,
    loyalty: { ...createEmptyLoyalty(), Kingdom: 2, Chronites: 2 },
    cardIds: [...kingdomStarter.cardIds.slice(0, 39), 'CN002'],
  };
  const futureRes = validateDeck(withFutureFace, catalog);
  assert.equal(futureRes.valid, false);
  assert.ok(futureRes.errors.some((e) => e.includes('Future reverse face')));
});

test('Leading Loyalty tie-breaker respects explicit leadingOrder & seeded shuffle is deterministic', () => {
  const tied = { ...createEmptyLoyalty(), Kingdom: 2, Sorcerers: 2 };
  assert.equal(getLeadingLoyalty(tied, ['Sorcerers', 'Kingdom']), 'Sorcerers');
  assert.equal(getLeadingLoyalty(tied, ['Kingdom', 'Sorcerers']), 'Kingdom');

  const items = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  const a = shuffleCards(items, 42);
  const b = shuffleCards(items, 42);
  assert.deepEqual(a.shuffled, b.shuffled);
  assert.equal(a.nextSeed, b.nextSeed);
});

test('buildAllFactionCardsDeck builds valid 40-card decks containing all 30 unique Kingdom and Sorcerers cards', () => {
  const kingdomAll30 = buildAllFactionCardsDeck('Kingdom', seedDataset.playableCards);
  const sorcerersAll30 = buildAllFactionCardsDeck('Sorcerers', seedDataset.playableCards);

  const kgValidation = validateDeck(kingdomAll30, catalog);
  assert.equal(kgValidation.valid, true, kgValidation.errors.join('; '));
  assert.equal(kingdomAll30.cardIds.length, 40);
  assert.equal(new Set(kingdomAll30.cardIds).size, 30, 'Contains all 30 unique Kingdom cards');

  const srValidation = validateDeck(sorcerersAll30, catalog);
  assert.equal(srValidation.valid, true, srValidation.errors.join('; '));
  assert.equal(sorcerersAll30.cardIds.length, 40);
  assert.equal(new Set(sorcerersAll30.cardIds).size, 30, 'Contains all 30 unique Sorcerers cards');
  assert.ok(sorcerersAll30.cardIds.includes('SR003'), 'Includes SR003 Mana Battery');
});

test('getLegalCardsForDeck, autoFillDeckCards, and deck JSON serialization work for custom dual-faction decks', () => {
  const dualDeck: DeckList = {
    id: 'test-dual',
    name: 'Kingdom / Sorcerers Test',
    loyalty: { ...createEmptyLoyalty(), Kingdom: 2, Sorcerers: 2 },
    leadingOrder: ['Sorcerers', 'Kingdom'],
    usesZal: false,
    cardIds: ['SR003', 'SR003'],
  };

  const legal = getLegalCardsForDeck(dualDeck, seedDataset.playableCards);
  assert.ok(legal.length > 0);
  assert.ok(
    legal.every(
      (c) =>
        c.faction !== 'Zal' &&
        (((c.faction === 'Kingdom' || c.faction === 'Sorcerers') && (c.loyaltyLevel ?? 0) <= 2) ||
          (c.loyaltyLevel ?? 0) === 0)
    ),
    'All legal cards match declared Kingdom L2 / Sorcerers L2 or off-faction LR0'
  );
  assert.ok(
    legal.some((c) => c.faction !== 'Kingdom' && c.faction !== 'Sorcerers' && (c.loyaltyLevel ?? 0) === 0),
    'Includes off-faction LR0 cards per Loyalty #2'
  );
  assert.ok(!legal.some((c) => c.id === 'SR003'), 'SR003 is LR3 so excluded from Sorcerers L2');

  const filled: DeckList = {
    ...dualDeck,
    cardIds: autoFillDeckCards({ ...dualDeck, cardIds: ['SR030', 'KG030'] }, seedDataset.playableCards),
  };
  const check = validateDeck(filled, catalog);
  assert.equal(check.valid, true, check.errors.join('; '));
  assert.equal(filled.cardIds.length, 40);

  const json = serializeDeckToJson(filled);
  const parsed = deserializeDeckFromJson(json);
  assert.equal(parsed.error, null);
  assert.ok(parsed.deck);
  assert.equal(parsed.deck.name, filled.name);
  assert.deepEqual(parsed.deck.cardIds, filled.cardIds);
  assert.deepEqual(parsed.deck.leadingOrder, ['Sorcerers', 'Kingdom']);

  const badJson = deserializeDeckFromJson('{not valid json');
  assert.equal(badJson.deck, null);
  assert.ok(badJson.error);
});

test('All bundled playtest decks from data/playtest-decks.csv are valid 40-card Remnants decks', () => {
  const playtests = createPlaytestDecks(seedDataset.playableCards);
  assert.ok(playtests.length >= 12);

  for (const deck of playtests) {
    const allowVoidCards = Boolean(deck.usesZal && deck.cardIds.includes('ZL003'));
    const res = validateDeck(deck, catalog, { allowVoidCards });
    assert.equal(
      res.valid,
      true,
      `Playtest deck "${deck.name}" failed validation: ${res.errors.join('; ')}`
    );
    assert.equal(res.cardCount, DEFAULT_DECK_SIZE);
    if (!allowVoidCards) {
      assert.equal(res.voidCardIds.length, 0);
    }
  }
});

