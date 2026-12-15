import {
  FACTION_COLORS,
  NON_ZAL_FACTIONS,
  getLeadingLoyalty,
  normalizeLeadingOrder,
  validateLoyalty,
} from '../engine/factions';
import type { CardDefinition, DeckList, FactionId, NonZalFactionId } from '../engine/types';

export type DeckGroupFilter =
  | 'ALL'
  | 'CUSTOM'
  | 'ORIGINAL_15'
  | 'PURE_L4'
  | 'HYBRID'
  | 'ZAL_VOID'
  | 'WACKY_ROGUE';

export type DeckFactionFilter =
  | 'ALL'
  | 'Kingdom'
  | 'Sorcerers'
  | 'Machines'
  | 'Reanimators'
  | 'Arena'
  | 'Gene Hunters'
  | 'Chronites'
  | 'Zal';

export const FACTION_SHORT_LABELS: Record<FactionId, string> = {
  Kingdom: 'KG',
  Sorcerers: 'SR',
  Machines: 'MC',
  Reanimators: 'RA',
  Arena: 'AR',
  'Gene Hunters': 'GH',
  Chronites: 'CN',
  Zal: 'Zal',
};

/** Canonical slug IDs of the Core-16 Meta Benchmark playtest decks */
export const CORE_PLAYTEST_DECK_IDS = new Set<string>([
  'playtest-even-kingdom',
  'playtest-sr-l4-15-spell-overload-siphon-wraith-construct',
  'playtest-arena-ramp',
  'playtest-full-machines',
  'playtest-ra-l4-summoning-stone-cadaver-foundation-blitz',
  'playtest-gh-l4-human-2-starter-husk-jelleagle-cube-lifeform',
  'playtest-full-chronites',
  'playtest-zal-core-pure-0-loyalty-barracks-monument-teleporter',
  'playtest-agro-arena-kingdom',
  'playtest-hybrid-sr2-kg2-fireball-mage-crossbowman-conjure',
  'playtest-hybrid-ar2-cn2-beverage-distributor-tired-acolyte-fighter',
  'playtest-hybrid-cn3-sr1-contract-chronite-prism-deconstructor',
  'playtest-hybrid-ra2-mc2-embalmed-king-living-zapper-collector',
  'playtest-hybrid-gh2-mc2-zal-effect-immune-chimera-host-raptortoise',
  'playtest-drone-spam',
  'playtest-zal-void-0-loyalty-purity-hand-l1-soup-4-4-chimera',
]);

/** Backwards-compatible alias for CORE_PLAYTEST_DECK_IDS */
export const ORIGINAL_15_DECK_IDS = CORE_PLAYTEST_DECK_IDS;

export interface DeckLoyaltyBadge {
  faction: NonZalFactionId;
  shortLabel: string;
  tier: number;
  color: string;
}

export interface EnrichedDeckMeta {
  deck: DeckList;
  isCustom: boolean;
  isOriginal15: boolean;
  isPureL4: boolean;
  isHybrid: boolean;
  hasZal: boolean;
  hasVoidPurity: boolean;
  isWackyRogue: boolean;
  zalTax: number;
  leadingFaction: NonZalFactionId | null;
  accentColor: string;
  loyaltyBadges: DeckLoyaltyBadge[];
  compactLoyaltyText: string;
  primaryBadgeLabel: string;
  strategyPreview: string;
}

type DeckWithOptionalMeta = DeckList & {
  category?: string;
  notes?: string;
  howToPlay?: string;
};

/**
 * Formats a clean, player-facing strategy / key-cards summary for any official or custom deck,
 * stripping internal balance telemetry (WR %, AvgT, CastWR, tier tags, Zal header boilerplate)
 * and generating a "Key cards: ..." fallback when description is empty.
 */
export function formatPlayerDeckDescription(
  deck: DeckList,
  cardCatalog?: ReadonlyMap<string, CardDefinition>
): string {
  const ext = deck as DeckList & { howToPlay?: string };
  const rawDesc = (ext.howToPlay || deck.description || '').trim();
  let cleaned = rawDesc
    .replace(/^Playtested Remnants decklist\.?$/i, '')
    .replace(
      /^(?:No Zal(?:\s*\([^)]*\))?|Zal\s*\+\s*Void Cards(?:\s*\([^)]*\))?|Zal cards)\s*(?:—|–|-|·|:)?\s*/i,
      ''
    )
    .replace(
      /\s*\([^)]*(?:\bWR\b|AvgT\s*=|CastWR|playWR|\bvs\b[^)]*\d+[–-]\d+|\d+(?:\.\d+)?%)[^)]*\)/gi,
      ''
    )
    .replace(
      /^(?:(?:S\+?|A\+?|B|C)-Tier\s*(?:—|–|-|·|:)?\s*|v\d+(?:\.\d+)?\s*(?:—|–|-|·|:)?\s*)+/i,
      ''
    )
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,;:])/g, '$1')
    .replace(/^(?:—|–|-|·|:)\s*/, '')
    .trim();

  if (cleaned.length > 0) {
    return cleaned;
  }

  if (cardCatalog && deck.cardIds.length > 0) {
    const counts = new Map<
      string,
      { card: CardDefinition; count: number; firstIndex: number }
    >();
    deck.cardIds.forEach((cardId, idx) => {
      const card = cardCatalog.get(cardId);
      if (!card) return;
      const existing = counts.get(cardId);
      if (existing) {
        existing.count += 1;
      } else {
        counts.set(cardId, { card, count: 1, firstIndex: idx });
      }
    });
    const allKnown = Array.from(counts.values());
    const nonTextless = allKnown.filter(
      (entry) => entry.card.layout !== 'Textless' && Boolean(entry.card.effects?.trim())
    );
    const pool = nonTextless.length > 0 ? nonTextless : allKnown;
    pool.sort(
      (a, b) =>
        b.count - a.count ||
        (b.card.loyaltyLevel ?? 0) - (a.card.loyaltyLevel ?? 0) ||
        a.firstIndex - b.firstIndex
    );
    const seenNames = new Set<string>();
    const topNames: string[] = [];
    for (const entry of pool) {
      if (!seenNames.has(entry.card.name)) {
        seenNames.add(entry.card.name);
        topNames.push(entry.card.name);
        if (topNames.length >= 4) break;
      }
    }
    if (topNames.length > 0) {
      return `Key cards: ${topNames.join(', ')}`;
    }
  }

  return '';
}

export function enrichDeckForSelector(
  deck: DeckList,
  isCustom: boolean,
  cardCatalog?: ReadonlyMap<string, CardDefinition>
): EnrichedDeckMeta {
  const ext = deck as DeckWithOptionalMeta;
  const rawCategory = (ext.category ?? '').trim().toUpperCase();
  const nameLower = deck.name.toLowerCase();
  const descLower = (deck.description ?? '').toLowerCase();

  const loyaltyInfo = validateLoyalty(deck.loyalty);
  const ordered = normalizeLeadingOrder(deck.loyalty, deck.leadingOrder);
  const leadingFaction = getLeadingLoyalty(deck.loyalty, deck.leadingOrder);

  const hasZalCards = deck.cardIds.some((id) => id.toUpperCase().startsWith('ZL'));
  const hasZal = Boolean(deck.usesZal || hasZalCards || loyaltyInfo.declaredFactions.length === 0);
  const hasVoidPurity = deck.cardIds.some((id) => id.toUpperCase() === 'ZL003');

  const isOriginal15 =
    !isCustom &&
    (rawCategory.length > 0
      ? rawCategory === 'CORE PLAYTEST' ||
        rawCategory === 'CORE_16' ||
        rawCategory === 'CORE 16' ||
        rawCategory === 'CORE META' ||
        rawCategory === 'ORIGINAL_15' ||
        rawCategory === 'CANON_15' ||
        rawCategory === 'CORE'
      : CORE_PLAYTEST_DECK_IDS.has(deck.id));

  const isSingleL4 =
    loyaltyInfo.declaredFactions.length === 1 &&
    deck.loyalty[loyaltyInfo.declaredFactions[0]] === 4;

  const isPureL4 =
    rawCategory === 'PURE L4' ||
    rawCategory === 'PURE_L4' ||
    (isSingleL4 && !hasZal && !nameLower.startsWith('wacky'));

  const isHybrid =
    rawCategory === 'HYBRID L2+' ||
    rawCategory === 'HYBRID_L2_PLUS' ||
    rawCategory === 'HYBRID' ||
    loyaltyInfo.declaredFactions.length >= 2;

  const isWackyRogue =
    rawCategory === 'WACKY / ROGUE' ||
    rawCategory === 'WACKY_ROGUE' ||
    nameLower.includes('wacky') ||
    nameLower.includes('rogue') ||
    nameLower.includes('rainbow') ||
    descLower.includes('wacky') ||
    loyaltyInfo.declaredFactions.length >= 3 ||
    hasVoidPurity;

  const loyaltyBadges: DeckLoyaltyBadge[] = ordered.map((f) => ({
    faction: f,
    shortLabel: FACTION_SHORT_LABELS[f],
    tier: deck.loyalty[f],
    color: FACTION_COLORS[f] ?? '#94A3B8',
  }));

  const compactParts =
    loyaltyBadges.length > 0
      ? loyaltyBadges.map((b) => `${b.shortLabel} L${b.tier}`)
      : ['0-Loyalty Zal'];
  if (hasZal && loyaltyBadges.length > 0) {
    compactParts.push('+ Zal');
  }
  const compactLoyaltyText = compactParts.join(' · ').replace(' · + Zal', ' + Zal');

  let primaryBadgeLabel = 'Playtest';
  if (isCustom) {
    primaryBadgeLabel = 'Custom';
  } else if (isOriginal15) {
    primaryBadgeLabel = 'Core Meta';
  } else if (
    hasVoidPurity ||
    rawCategory === 'VOID / PURITY' ||
    rawCategory === 'ZAL_VOID_PURITY'
  ) {
    primaryBadgeLabel = 'Void / Purity';
  } else if (
    rawCategory === 'WACKY / ROGUE' ||
    rawCategory === 'WACKY_ROGUE' ||
    nameLower.startsWith('wacky')
  ) {
    primaryBadgeLabel = 'Wacky / Rogue';
  } else if (rawCategory === 'ZAL & +ZAL' || rawCategory === 'ZAL_AB_PAIR' || nameLower.startsWith('a/b pair')) {
    primaryBadgeLabel = 'Zal & +Zal';
  } else if (rawCategory === 'ZAL_CORE' || loyaltyBadges.length === 0) {
    primaryBadgeLabel = 'Zal Core';
  } else if (isHybrid) {
    primaryBadgeLabel = 'Hybrid';
  } else if (isSingleL4) {
    primaryBadgeLabel = hasZal ? 'L4 + Zal' : 'Pure L4';
  }

  // Build clean 1-line strategy preview
  const cleanedPreview = formatPlayerDeckDescription(deck, cardCatalog);

  const accentColor = leadingFaction
    ? (FACTION_COLORS[leadingFaction] ?? '#94A3B8')
    : '#CBD5E1';

  return {
    deck,
    isCustom,
    isOriginal15,
    isPureL4,
    isHybrid,
    hasZal,
    hasVoidPurity,
    isWackyRogue,
    zalTax: loyaltyInfo.zalTax,
    leadingFaction,
    accentColor,
    loyaltyBadges,
    compactLoyaltyText,
    primaryBadgeLabel,
    strategyPreview: cleanedPreview,
  };
}

export function matchesDeckGroupFilter(meta: EnrichedDeckMeta, group: DeckGroupFilter): boolean {
  switch (group) {
    case 'ALL':
      return true;
    case 'CUSTOM':
      return meta.isCustom;
    case 'ORIGINAL_15':
      return meta.isOriginal15;
    case 'PURE_L4':
      return meta.isPureL4;
    case 'HYBRID':
      return meta.isHybrid;
    case 'ZAL_VOID':
      return meta.hasZal || meta.hasVoidPurity;
    case 'WACKY_ROGUE':
      return meta.isWackyRogue;
  }
}

export function matchesDeckFactionFilter(
  meta: EnrichedDeckMeta,
  factionFilter: DeckFactionFilter
): boolean {
  if (factionFilter === 'ALL') return true;
  if (factionFilter === 'Zal') return meta.hasZal;
  return (meta.deck.loyalty[factionFilter] ?? 0) > 0;
}

export function matchesDeckSearchQuery(meta: EnrichedDeckMeta, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;

  const declaredNames = NON_ZAL_FACTIONS.filter((f) => meta.deck.loyalty[f] > 0)
    .map((f) => `${f} ${FACTION_SHORT_LABELS[f]} L${meta.deck.loyalty[f]}`)
    .join(' ');

  const haystack = [
    meta.deck.name,
    meta.deck.id,
    meta.deck.description ?? '',
    meta.strategyPreview,
    meta.primaryBadgeLabel,
    meta.compactLoyaltyText,
    declaredNames,
    meta.hasZal ? 'zal tax' : '',
    meta.hasVoidPurity ? 'void purity zl003' : '',
  ]
    .join(' ')
    .toLowerCase();

  const terms = q.split(/\s+/).filter(Boolean);
  return terms.every((term) => haystack.includes(term));
}

export function filterEnrichedDecks(
  items: EnrichedDeckMeta[],
  options: {
    group: DeckGroupFilter;
    faction: DeckFactionFilter;
    query: string;
  }
): EnrichedDeckMeta[] {
  return items.filter(
    (item) =>
      matchesDeckGroupFilter(item, options.group) &&
      matchesDeckFactionFilter(item, options.faction) &&
      matchesDeckSearchQuery(item, options.query)
  );
}
