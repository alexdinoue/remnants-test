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
  FactionId,
  NonZalFactionId,
  ReleaseFormatId,
  ReleaseFormatSpec,
} from './types';

export const DEFAULT_DECK_SIZE = 40;
export const MAX_COPIES_PER_CARD = 4;

export const PUBLIC_BETA_FORMAT: ReleaseFormatId = 'wave1';

export const WAVE_1_FACTIONS: readonly FactionId[] = [
  'Kingdom',
  'Sorcerers',
  'Arena',
] as const;

export const RELEASE_FORMATS: Record<ReleaseFormatId, ReleaseFormatSpec> = {
  wave1: {
    id: 'wave1',
    label: 'Wave 1: The Hub Reopens (Kingdom · Sorcerers · Arena)',
    shortLabel: 'Wave 1 Beta (KG · SR · AR)',
    subtitle: 'Recommended · 90-card launch format',
    storyChapterId: 'prologue-hub-reopens',
    allowedFactions: WAVE_1_FACTIONS,
  },
  wave2: {
    id: 'wave2',
    label: 'Wave 2: The Self-Running Forge (+ Machines)',
    shortLabel: 'Wave 2 (+ Machines)',
    subtitle: '120-card format',
    storyChapterId: 'act-2-self-running-forge',
    allowedFactions: ['Kingdom', 'Sorcerers', 'Arena', 'Machines'],
  },
  wave3: {
    id: 'wave3',
    label: 'Wave 3: The Undying Cult (+ Reanimators)',
    shortLabel: 'Wave 3 (+ Reanimators)',
    subtitle: '150-card format',
    storyChapterId: 'act-3-undying-cult',
    allowedFactions: ['Kingdom', 'Sorcerers', 'Arena', 'Machines', 'Reanimators'],
  },
  wave4: {
    id: 'wave4',
    label: 'Wave 4: The Escaped Menagerie (+ Gene Hunters)',
    shortLabel: 'Wave 4 (+ Gene Hunters)',
    subtitle: '180-card format',
    storyChapterId: 'act-4-escaped-menagerie',
    allowedFactions: [
      'Kingdom',
      'Sorcerers',
      'Arena',
      'Machines',
      'Reanimators',
      'Gene Hunters',
    ],
  },
  wave5: {
    id: 'wave5',
    label: 'Wave 5: Wings in Folded Time (+ Chronites)',
    shortLabel: 'Wave 5 (+ Chronites)',
    subtitle: '210-card physical format',
    storyChapterId: 'act-5-wings-in-folded-time',
    allowedFactions: [
      'Kingdom',
      'Sorcerers',
      'Arena',
      'Machines',
      'Reanimators',
      'Gene Hunters',
      'Chronites',
    ],
  },
  full: {
    id: 'full',
    label: 'Balance Lab: Full Set 1 (All 8 Factions)',
    shortLabel: 'Full Playtest (All 8 Factions)',
    subtitle: 'Extended Beta Vault · All 270 cards unlocked for testing',
    storyChapterId: 'finale-old-masters-wake',
    allowedFactions: [
      'Kingdom',
      'Sorcerers',
      'Arena',
      'Machines',
      'Reanimators',
      'Gene Hunters',
      'Chronites',
      'Zal',
    ],
  },
};

const FORMAT_FACTION_SETS: Record<ReleaseFormatId, ReadonlySet<FactionId>> = {
  wave1: new Set<FactionId>(RELEASE_FORMATS.wave1.allowedFactions),
  wave2: new Set<FactionId>(RELEASE_FORMATS.wave2.allowedFactions),
  wave3: new Set<FactionId>(RELEASE_FORMATS.wave3.allowedFactions),
  wave4: new Set<FactionId>(RELEASE_FORMATS.wave4.allowedFactions),
  wave5: new Set<FactionId>(RELEASE_FORMATS.wave5.allowedFactions),
  full: new Set<FactionId>(RELEASE_FORMATS.full.allowedFactions),
};

export function isReleaseFormatId(value: unknown): value is ReleaseFormatId {
  return (
    value === 'wave1' ||
    value === 'wave2' ||
    value === 'wave3' ||
    value === 'wave4' ||
    value === 'wave5' ||
    value === 'full'
  );
}

export function getAllowedFactionsForFormat(format: ReleaseFormatId): ReadonlySet<FactionId> {
  return FORMAT_FACTION_SETS[format];
}

export function filterCardsByFormat<T extends Pick<CardDefinition, 'faction'>>(
  cards: readonly T[],
  format: ReleaseFormatId
): T[] {
  if (format === 'full') return [...cards];
  const allowed = FORMAT_FACTION_SETS[format];
  return cards.filter((card) => allowed.has(card.faction));
}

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
  options?: {
    targetSize?: number;
    allowVoidCards?: boolean;
    format?: ReleaseFormatId;
    allowedFactions?: ReadonlySet<FactionId>;
  }
): DeckValidationResult {
  const targetSize = options?.targetSize ?? DEFAULT_DECK_SIZE;
  const allowVoidCards = options?.allowVoidCards ?? false;
  const format = options?.format;
  const allowedFactions: ReadonlySet<FactionId> | null =
    options?.allowedFactions ??
    (format && format !== 'full' ? FORMAT_FACTION_SETS[format] : null);
  const formatLabel = format ? RELEASE_FORMATS[format].shortLabel : 'this format';
  const errors: string[] = [];
  const warnings: string[] = [];
  const voidCardIds: string[] = [];
  const disallowedFormatCards: string[] = [];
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

  if (allowedFactions) {
    if (deck.usesZal && !allowedFactions.has('Zal')) {
      errors.push(`${formatLabel} does not include Zal.`);
    }
    for (const faction of NON_ZAL_FACTIONS) {
      if ((deck.loyalty[faction] ?? 0) > 0 && !allowedFactions.has(faction)) {
        errors.push(`${formatLabel} does not include ${faction} Loyalty.`);
      }
    }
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

    if (allowedFactions && !allowedFactions.has(card.faction)) {
      disallowedFormatCards.push(`${card.name} (${card.faction})`);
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
      // Loyalty tab #2: LR0 cards can be added to any deck even with 0 declared Loyalty in that faction
      if (required > declared) {
        voidCardIds.push(card.id);
      } else if (declared > 0) {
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

  if (disallowedFormatCards.length > 0) {
    const uniqueDisallowed = Array.from(new Set(disallowedFormatCards));
    errors.push(
      `${disallowedFormatCards.length} card(s) from unreleased factions (${uniqueDisallowed
        .slice(0, 4)
        .join(', ')}) are not legal in ${formatLabel}.`
    );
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

/**
 * Builds a legal 40-card L4 deck containing at least 1 copy of every deck-eligible card
 * in the chosen faction (all 30 for Kingdom/Sorcerers/etc.), topped up to 40 with low-cost curve cards.
 */
export function buildAllFactionCardsDeck(
  faction: NonZalFactionId,
  playableCards: CardDefinition[],
  options?: { id?: string; name?: string; description?: string; targetSize?: number }
): DeckList {
  const targetSize = options?.targetSize ?? DEFAULT_DECK_SIZE;
  const eligible = getDeckEligibleCards(playableCards).filter(
    (c) => c.faction === faction && (c.loyaltyLevel ?? 0) <= 4
  );
  const loyalty = { ...createEmptyLoyalty(), [faction]: 4 };
  const ids: string[] = [];
  const counts = new Map<string, number>();

  const sortedById = [...eligible].sort((a, b) => a.id.localeCompare(b.id));
  for (const card of sortedById) {
    if (ids.length >= targetSize) break;
    ids.push(card.id);
    counts.set(card.id, 1);
  }

  // Top up to 40 with lowest-cost early cards so opening hands play smoothly
  const sortedByCost = [...eligible].sort((a, b) => {
    const lvA = /^LV(\d+)$/i.exec(a.cost)?.[1];
    const lvB = /^LV(\d+)$/i.exec(b.cost)?.[1];
    if (lvA && lvB) return parseInt(lvA, 10) - parseInt(lvB, 10);
    const numA = parseInt(a.cost.replace(/\D+/g, ''), 10) || 0;
    const numB = parseInt(b.cost.replace(/\D+/g, ''), 10) || 0;
    if (numA !== numB) return numA - numB;
    return (a.loyaltyLevel ?? 0) - (b.loyaltyLevel ?? 0);
  });

  for (const card of sortedByCost) {
    if (ids.length >= targetSize) break;
    const current = counts.get(card.id) ?? 0;
    if (current < MAX_COPIES_PER_CARD) {
      ids.push(card.id);
      counts.set(card.id, current + 1);
    }
  }

  return {
    id: options?.id ?? `all-30-${faction.toLowerCase().replace(/\s+/g, '-')}`,
    name: options?.name ?? `${faction} — All ${sortedById.length} Cards (L4)`,
    description:
      options?.description ??
      `Every single ${faction} card (1× of all ${sortedById.length}) plus ${Math.max(0, targetSize - sortedById.length)} early-curve extras for full Match Mode verification.`,
    loyalty,
    leadingOrder: normalizeLeadingOrder(loyalty),
    usesZal: false,
    cardIds: ids.slice(0, targetSize),
  };
}

export function isDeckLegalInFormat(
  deck: DeckList,
  cardCatalog: Map<string, CardDefinition>,
  format: ReleaseFormatId
): boolean {
  return validateDeck(deck, cardCatalog, {
    format,
    allowVoidCards: format === 'full' && Boolean(deck.usesZal),
  }).valid;
}

/**
 * Returns cards legally playable under a deck's declared Loyalty, Zal, and optional release format.
 */
export function getLegalCardsForDeck(
  deck: Pick<DeckList, 'loyalty' | 'usesZal'>,
  playableCards: CardDefinition[],
  options?: { format?: ReleaseFormatId; allowedFactions?: ReadonlySet<FactionId> }
): CardDefinition[] {
  const allowedFactions: ReadonlySet<FactionId> | null =
    options?.allowedFactions ??
    (options?.format && options.format !== 'full'
      ? FORMAT_FACTION_SETS[options.format]
      : null);

  return getDeckEligibleCards(playableCards).filter((card) => {
    if (allowedFactions && !allowedFactions.has(card.faction)) return false;
    if (card.faction === 'Zal') return deck.usesZal;
    const req = card.loyaltyLevel ?? 0;
    if (req === 0) return true;
    const declared = deck.loyalty[card.faction] ?? 0;
    return declared > 0 && req <= declared;
  });
}

/**
 * Tops up a deck to targetSize (default 40) using only legal cards for its declared Loyalty/Zal,
 * ensuring every declared non-Zal faction gets at least 1 card first.
 */
export function autoFillDeckCards(
  deck: DeckList,
  playableCards: CardDefinition[],
  targetSize: number = DEFAULT_DECK_SIZE,
  options?: { format?: ReleaseFormatId; allowedFactions?: ReadonlySet<FactionId> }
): string[] {
  const legalPool = getLegalCardsForDeck(deck, playableCards, options).filter((card) =>
    card.faction === 'Zal' ? deck.usesZal : (deck.loyalty[card.faction] ?? 0) > 0
  );
  const nextIds = [...deck.cardIds];
  if (nextIds.length >= targetSize || legalPool.length === 0) {
    return nextIds.slice(0, targetSize);
  }

  const counts = new Map<string, number>();
  for (const id of nextIds) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  const addOne = (card: CardDefinition): boolean => {
    if (nextIds.length >= targetSize) return false;
    const c = counts.get(card.id) ?? 0;
    if (c >= MAX_COPIES_PER_CARD) return false;
    nextIds.push(card.id);
    counts.set(card.id, c + 1);
    return true;
  };

  // First guarantee at least 1 card for every declared non-Zal faction
  for (const faction of NON_ZAL_FACTIONS) {
    if ((deck.loyalty[faction] ?? 0) <= 0) continue;
    const hasOne = nextIds.some((id) => legalPool.find((c) => c.id === id)?.faction === faction);
    if (!hasOne) {
      const candidate = legalPool.find((c) => c.faction === faction);
      if (candidate) addOne(candidate);
    }
  }

  const sorted = [...legalPool].sort((a, b) => {
    const numA = parseInt(a.cost.replace(/\D+/g, ''), 10) || 0;
    const numB = parseInt(b.cost.replace(/\D+/g, ''), 10) || 0;
    if (numA !== numB) return numA - numB;
    return (a.loyaltyLevel ?? 0) - (b.loyaltyLevel ?? 0);
  });

  // Add up to 2 copies of each card, then up to 4
  for (const cap of [2, 3, MAX_COPIES_PER_CARD]) {
    for (const card of sorted) {
      if (nextIds.length >= targetSize) break;
      while ((counts.get(card.id) ?? 0) < cap && nextIds.length < targetSize) {
        if (!addOne(card)) break;
      }
    }
  }

  return nextIds.slice(0, targetSize);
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

  // 2. Pure Sorcerers L4 (Vertical Slice: Real MP flipping, Mana Battery, Attach/Drain spells, Oblivion recursion)
  const sorcerersPool = byFaction('Sorcerers', 4);
  if (sorcerersPool.length >= 10) {
    const loyalty = { ...createEmptyLoyalty(), Sorcerers: 4 };
    decks.push({
      id: 'starter-sorcerers-l4',
      name: 'Pure Sorcerers (L4)',
      description: 'Real facedown MP economy, Mana Battery HP reserve, spell attachment & Drain engines, and (Hand) Repliable disruption.',
      loyalty,
      leadingOrder: normalizeLeadingOrder(loyalty),
      usesZal: false,
      cardIds: buildCurveDeckIds(sorcerersPool, DEFAULT_DECK_SIZE, [
        'SR001',
        'SR002',
        'SR003',
        'SR004',
        'SR009',
        'SR013',
        'SR016',
        'SR018',
      ]),
    });
  }

  // 3. Kingdom — All 30 Cards (L4) for full Match Mode verification
  if (kingdomPool.length >= 10) {
    decks.push(
      buildAllFactionCardsDeck('Kingdom', playableCards, {
        id: 'starter-kingdom-all30',
        name: `Kingdom — All ${kingdomPool.length} Cards (L4)`,
      })
    );
  }

  // 4. Sorcerers — All 30 Cards (L4) for full Match Mode verification
  if (sorcerersPool.length >= 10) {
    decks.push(
      buildAllFactionCardsDeck('Sorcerers', playableCards, {
        id: 'starter-sorcerers-all30',
        name: `Sorcerers — All ${sorcerersPool.length} Cards (L4)`,
      })
    );
  }

  // 5. Pure Chronites L4 (double-faced Past/Future engine)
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

  // 6. Pure Arena L4 (fast unexhausted fighters, Crowd Members, Headline/Sideline & Cheers/Boos)
  const arenaPool = byFaction('Arena', 4);
  if (arenaPool.length >= 10) {
    const loyalty = { ...createEmptyLoyalty(), Arena: 4 };
    decks.push({
      id: 'starter-arena-l4',
      name: 'Pure Arena (L4)',
      description:
        '3-fighter Front cap, unexhausted L2 entry, L3 extra draw, Crowd Members, Headline/Sideline, and Cheers/Boos bloodsport.',
      loyalty,
      leadingOrder: normalizeLeadingOrder(loyalty),
      usesZal: false,
      cardIds: buildCurveDeckIds(arenaPool, DEFAULT_DECK_SIZE, [
        'AR030',
        'AR007',
        'AR010',
        'AR023',
        'AR003',
        'AR002',
        'AR009',
        'AR011',
        'AR012',
        'AR015',
      ]),
    });
    decks.push(
      buildAllFactionCardsDeck('Arena', playableCards, {
        id: 'starter-arena-all30',
        name: `Arena — All ${arenaPool.length} Cards (L4)`,
      })
    );
  }

  // 7. Pure Machines L4 (Material + Power economy & Drones)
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

  // 8. Hybrid Kingdom L2 / Sorcerers L2 + Zal (showcases Leading Loyalty, Tax T=2, and Repliable Spells!)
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
