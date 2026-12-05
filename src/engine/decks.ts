import {
  NON_ZAL_FACTIONS,
  createEmptyLoyalty,
  normalizeLeadingOrder,
  validateLoyalty,
} from './factions';
import type {
  CardDefinition,
  DeckList,
  DeckValidationResult,
  NonZalFactionId,
} from './types';

export const DEFAULT_DECK_SIZE = 40;
export const MAX_COPIES_PER_CARD = 4;

/** Deterministic Mulberry32 PRNG step for reproducible shuffles and unit tests */
export function nextRandomFloat(seed: number): { value: number; nextSeed: number } {
  const nextSeed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(nextSeed ^ (nextSeed >>> 15), 1 | nextSeed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  const value = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  return { value, nextSeed };
}

export function shuffleCards<T>(items: T[], seed: number): { shuffled: T[]; nextSeed: number } {
  const arr = [...items];
  let currentSeed = seed || 1337;
  for (let i = arr.length - 1; i > 0; i--) {
    const step = nextRandomFloat(currentSeed);
    currentSeed = step.nextSeed;
    const j = Math.floor(step.value * (i + 1));
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return { shuffled: arr, nextSeed: currentSeed };
}

/**
 * Physical cards eligible for deck construction.
 * Chronites cards are double-faced (Past / Future): each physical card is represented by its Past face in a decklist.
 */
export function getDeckEligibleCards(playableCards: CardDefinition[]): CardDefinition[] {
  return playableCards.filter((card) => {
    if (card.layout === 'Rules' || card.layout === 'Back') return false;
    if (card.faction === 'Chronites' && card.region === 'Future') return false;
    return true;
  });
}

export function validateDeck(
  deck: DeckList,
  cardCatalog: Map<string, CardDefinition>,
  options?: { targetSize?: number; allowVoidCards?: boolean }
): DeckValidationResult {
  const targetSize = options?.targetSize ?? DEFAULT_DECK_SIZE;
  const allowVoidCards = options?.allowVoidCards ?? false;
  const errors: string[] = [];
  const warnings: string[] = [];
  const voidCardIds: string[] = [];
  const copyCounts: Record<string, number> = {};
  const nameCounts: Record<string, number> = {};
  const validCountByFaction: Record<NonZalFactionId, number> = {
    Kingdom: 0,
    Sorcerers: 0,
    Machines: 0,
    Reanimators: 0,
    Arena: 0,
    'Gene Hunters': 0,
    Chronites: 0,
  };
  let zalCount = 0;

  const loyaltyCheck = validateLoyalty(deck.loyalty);
  if (!loyaltyCheck.valid) {
    errors.push(...loyaltyCheck.errors);
  }
  if (loyaltyCheck.declaredFactions.length === 0 && !deck.usesZal) {
    errors.push('Declare at least one Faction Loyalty or enable Zal.');
  }

  if (deck.cardIds.length !== targetSize) {
    errors.push(
      `Deck has ${deck.cardIds.length} cards; standard Remnants decks require exactly ${targetSize} cards.`
    );
  }

  for (const id of deck.cardIds) {
    copyCounts[id] = (copyCounts[id] ?? 0) + 1;
    const card = cardCatalog.get(id);
    if (!card) {
      errors.push(`Unknown card ID "${id}" in deck.`);
      continue;
    }
    if (card.layout === 'Rules' || card.layout === 'Back') {
      errors.push(`Card "${card.name || card.id}" (${card.layout}) cannot be included in a deck.`);
      continue;
    }
    if (card.faction === 'Chronites' && card.region === 'Future') {
      errors.push(
        `Chronites card "${card.name}" (${card.id}) is a Future reverse face; include its Past face (${card.linkedCardId ?? 'linked'}) instead.`
      );
      continue;
    }

    const nameKey = card.name.trim().toLowerCase();
    nameCounts[nameKey] = (nameCounts[nameKey] ?? 0) + 1;

    if (card.faction === 'Zal') {
      zalCount += 1;
      if (!deck.usesZal) {
        voidCardIds.push(card.id);
      }
    } else {
      const declared = deck.loyalty[card.faction] ?? 0;
      const required = card.loyaltyLevel ?? 0;
      if (declared <= 0 || required > declared) {
        voidCardIds.push(card.id);
      } else {
        validCountByFaction[card.faction] += 1;
      }
    }
  }

  for (const [id, count] of Object.entries(copyCounts)) {
    if (count > MAX_COPIES_PER_CARD) {
      const name = cardCatalog.get(id)?.name ?? id;
      errors.push(`"${name}" (${id}) exceeds the ${MAX_COPIES_PER_CARD}-copy limit (${count} copies).`);
    }
  }

  for (const [nameKey, count] of Object.entries(nameCounts)) {
    if (count > MAX_COPIES_PER_CARD) {
      const alreadyReported = Object.entries(copyCounts).some(
        ([id, c]) => c > MAX_COPIES_PER_CARD && cardCatalog.get(id)?.name.trim().toLowerCase() === nameKey
      );
      if (!alreadyReported) {
        errors.push(`Card name "${nameKey}" exceeds the ${MAX_COPIES_PER_CARD}-copy limit (${count} copies).`);
      }
    }
  }

  // Deck Rules #3: Must include >= 1 legal card for every declared non-Zal faction
  for (const faction of NON_ZAL_FACTIONS) {
    if ((deck.loyalty[faction] ?? 0) > 0 && validCountByFaction[faction] === 0) {
      errors.push(
        `Declared ${faction} L${deck.loyalty[faction]} but deck contains 0 legal ${faction} cards.`
      );
    }
  }

  if (deck.usesZal && zalCount === 0) {
    warnings.push('Zal is declared, but the deck currently contains 0 Zal cards.');
  }

  if (voidCardIds.length > 0) {
    const uniqueVoids = Array.from(new Set(voidCardIds));
    const msg = `${voidCardIds.length} card(s) (${uniqueVoids.slice(0, 4).join(', ')}) violate declared Loyalty/Zal and will become Void Cards at GS.`;
    if (allowVoidCards) {
      warnings.push(msg);
    } else {
      errors.push(msg);
    }
  }

  return {
    valid: errors.length === 0,
    cardCount: deck.cardIds.length,
    targetSize,
    errors,
    warnings,
    voidCardIds,
    copyCounts,
  };
}

function buildCurveDeckIds(
  pool: CardDefinition[],
  targetSize: number,
  preferredIds: string[] = []
): string[] {
  const ids: string[] = [];
  const counts = new Map<string, number>();

  const addCopies = (card: CardDefinition, copies: number) => {
    for (let i = 0; i < copies && ids.length < targetSize; i++) {
      const current = counts.get(card.id) ?? 0;
      if (current >= MAX_COPIES_PER_CARD) break;
      ids.push(card.id);
      counts.set(card.id, current + 1);
    }
  };

  // First include preferred signature cards (3 copies each)
  for (const prefId of preferredIds) {
    const found = pool.find((c) => c.id === prefId);
    if (found) addCopies(found, 3);
  }

  // Sort remaining pool by lowest cost / early playability first so starter hands feel smooth
  const sorted = [...pool].sort((a, b) => {
    const lvA = /^LV(\d+)$/i.exec(a.cost)?.[1];
    const lvB = /^LV(\d+)$/i.exec(b.cost)?.[1];
    if (lvA && lvB) return parseInt(lvA, 10) - parseInt(lvB, 10);
    const numA = parseInt(a.cost.replace(/\D+/g, ''), 10) || 0;
    const numB = parseInt(b.cost.replace(/\D+/g, ''), 10) || 0;
    if (numA !== numB) return numA - numB;
    return (a.loyaltyLevel ?? 0) - (b.loyaltyLevel ?? 0);
  });

  // Fill 3 copies of early/mid cards, then top off up to 4 copies if needed
  for (const card of sorted) {
    if (ids.length >= targetSize) break;
    addCopies(card, 3);
  }
  for (const card of sorted) {
    if (ids.length >= targetSize) break;
    addCopies(card, 1);
  }

  return ids.slice(0, targetSize);
}

export function createStarterDecks(playableCards: CardDefinition[]): DeckList[] {
  const eligible = getDeckEligibleCards(playableCards);

  const byFaction = (faction: NonZalFactionId, maxLr: number) =>
    eligible.filter((c) => c.faction === faction && (c.loyaltyLevel ?? 0) <= maxLr);

  const zalPool = eligible.filter((c) => c.faction === 'Zal');

  const decks: DeckList[] = [];

  // 1. Pure Kingdom L4 (Vertical Slice: Pay, Shelter, Keep, Barrier, Counter, Fireball, Repair)
  const kingdomPool = byFaction('Kingdom', 4);
  if (kingdomPool.length >= 10) {
    const loyalty = { ...createEmptyLoyalty(), Kingdom: 4 };
    decks.push({
      id: 'starter-kingdom-l4',
      name: 'Pure Kingdom (L4)',
      description: 'Complete Kingdom roster showcasing LV ramp, Pay discounts, Shelter walls, Keep vanilla buffs, and Repliable spells.',
      loyalty,
      leadingOrder: normalizeLeadingOrder(loyalty),
      usesZal: false,
      cardIds: buildCurveDeckIds(kingdomPool, DEFAULT_DECK_SIZE, [
        'KG028',
        'KG015',
        'KG029',
        'KG007',
        'KG006',
        'KG011',
        'KG004',
        'KG019',
      ]),
    });
  }

  // 2. Pure Sorcerers L4 (Vertical Slice: Real MP flipping, Attach/Drain spells, Oblivion recursion)
  const sorcerersPool = byFaction('Sorcerers', 4);
  if (sorcerersPool.length >= 10) {
    const loyalty = { ...createEmptyLoyalty(), Sorcerers: 4 };
    decks.push({
      id: 'starter-sorcerers-l4',
      name: 'Pure Sorcerers (L4)',
      description: 'Real facedown MP economy, spell attachment & Drain engines, (Hand) Repliable disruption, and L3 discard-to-MP.',
      loyalty,
      leadingOrder: normalizeLeadingOrder(loyalty),
      usesZal: false,
      cardIds: buildCurveDeckIds(sorcerersPool, DEFAULT_DECK_SIZE, [
        'SR001',
        'SR002',
        'SR004',
        'SR009',
        'SR013',
        'SR016',
        'SR018',
        'SR022',
      ]),
    });
  }

  // 3. Pure Chronites L4 (double-faced Past/Future engine)
  const chronitePool = byFaction('Chronites', 4);
  if (chronitePool.length >= 10) {
    const loyalty = { ...createEmptyLoyalty(), Chronites: 4 };
    decks.push({
      id: 'starter-chronites-l4',
      name: 'Pure Chronites (L4)',
      description: 'Double-faced Past/Future roster with minimum 1 SPD, Draw-phase DUR flips, and Age/Revert.',
      loyalty,
      leadingOrder: normalizeLeadingOrder(loyalty),
      usesZal: false,
      cardIds: buildCurveDeckIds(chronitePool, DEFAULT_DECK_SIZE, ['CN001', 'CN003']),
    });
  }

  // 3. Pure Arena L4 (fast unexhausted fighters & Cheers/Boos)
  const arenaPool = byFaction('Arena', 4);
  if (arenaPool.length >= 10) {
    const loyalty = { ...createEmptyLoyalty(), Arena: 4 };
    decks.push({
      id: 'starter-arena-l4',
      name: 'Pure Arena (L4)',
      description: '3-fighter Front cap, unexhausted L2 entry, L3 extra draw, and Cheers/Boos bloodsport.',
      loyalty,
      leadingOrder: normalizeLeadingOrder(loyalty),
      usesZal: false,
      cardIds: buildCurveDeckIds(arenaPool, DEFAULT_DECK_SIZE),
    });
  }

  // 4. Pure Machines L4 (Material + Power economy & Drones)
  const machinesPool = byFaction('Machines', 4);
  if (machinesPool.length >= 10) {
    const loyalty = { ...createEmptyLoyalty(), Machines: 4 };
    decks.push({
      id: 'starter-machines-l4',
      name: 'Pure Machines (L4)',
      description: 'Starts with 2 Material, generates +1M/+4P in Start phase, L3 5-card hand limit & extra draw.',
      loyalty,
      leadingOrder: normalizeLeadingOrder(loyalty),
      usesZal: false,
      cardIds: buildCurveDeckIds(machinesPool, DEFAULT_DECK_SIZE),
    });
  }

  // 5. Hybrid Kingdom L2 / Sorcerers L2 + Zal (showcases Leading Loyalty, Tax T=2, and Repliable Spells!)
  const kgL2 = byFaction('Kingdom', 2);
  const srL2 = byFaction('Sorcerers', 2);
  if (kgL2.length >= 5 && srL2.length >= 5) {
    const loyalty = { ...createEmptyLoyalty(), Kingdom: 2, Sorcerers: 2 };
    const kgIds = buildCurveDeckIds(kgL2, 18, ['KG004']);
    const srIds = buildCurveDeckIds(srL2, 14, ['SR004', 'SR009', 'SR013']);
    const zlIds = buildCurveDeckIds(zalPool, DEFAULT_DECK_SIZE - kgIds.length - srIds.length);
    decks.push({
      id: 'starter-hybrid-kg-sr-zal',
      name: 'Kingdom L2 / Sorcerers L2 + Zal',
      description: 'Tied 2/2 Leading Loyalty (Kingdom leads), Tax T=2 Zal support, and SPD 1–3 Repliable spells.',
      loyalty,
      leadingOrder: ['Kingdom', 'Sorcerers'],
      usesZal: zlIds.length > 0,
      cardIds: [...kgIds, ...srIds, ...zlIds].slice(0, DEFAULT_DECK_SIZE),
    });
  }

  return decks;
}
