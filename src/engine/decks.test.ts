import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedDataset } from '../data/tabs';
import { createEmptyLoyalty, getLeadingLoyalty } from './factions';
import {
  DEFAULT_DECK_SIZE,
  createStarterDecks,
  shuffleCards,
  validateDeck,
} from './decks';
import type { CardDefinition, DeckList } from './types';

const seedDataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(seedDataset.cards.map((c) => [c.id, c]));

test('All starter decks are valid 40-card Remnants decks with 0 errors', () => {
  const starters = createStarterDecks(seedDataset.playableCards);
  assert.ok(starters.length >= 5, `Expected at least 5 starter decks, got ${starters.length}`);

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

  // 3. Undeclared faction / LR violation -> flagged as Void Card
  const withVoid: DeckList = {
    ...kingdomStarter,
    cardIds: [...kingdomStarter.cardIds.slice(0, 39), 'AR025'],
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
