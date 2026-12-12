import { parseDelimitedText } from './csvParser';
import rawPlaytestDecks from './raw/playtestDecks.json';
import { CARD_EFFECT_REGISTRY } from '../engine/cards';
import {
  MAX_LOYALTY_POINTS,
  NON_ZAL_FACTIONS,
  createEmptyLoyalty,
  normalizeLeadingOrder,
} from '../engine/factions';
import type {
  CardDefinition,
  DeckList,
  LoyaltyAllocation,
  NonZalFactionId,
} from '../engine/types';

export type PlaytestDeckCategory =
  | 'Core Playtest'
  | 'Pure L4'
  | 'Hybrid L2+'
  | 'Zal & +Zal'
  | 'Void / Purity'
  | 'Wacky / Rogue';

export const PLAYTEST_DECK_CATEGORIES: readonly PlaytestDeckCategory[] = [
  'Core Playtest',
  'Pure L4',
  'Hybrid L2+',
  'Zal & +Zal',
  'Void / Purity',
  'Wacky / Rogue',
];

export interface PlaytestDeckEntry extends DeckList {
  sourceUrl: string;
  notes: string;
  howToPlay: string;
  category: PlaytestDeckCategory;
}

export interface SerializedPlaytestDeckRow {
  index: number;
  url: string;
  name: string;
  notes: string;
  howToPlay: string;
  category?: PlaytestDeckCategory;
}

const URL_SHORT_TO_FACTION: Record<string, NonZalFactionId> = {
  KG: 'Kingdom',
  KINGDOM: 'Kingdom',
  SR: 'Sorcerers',
  SORCERERS: 'Sorcerers',
  MC: 'Machines',
  MACHINES: 'Machines',
  RA: 'Reanimators',
  REANIMATORS: 'Reanimators',
  AR: 'Arena',
  ARENA: 'Arena',
  GH: 'Gene Hunters',
  'GENE HUNTERS': 'Gene Hunters',
  GENEHUNTERS: 'Gene Hunters',
  CN: 'Chronites',
  CHRONITES: 'Chronites',
};

/**
 * Parses optional `&l=...` (explicit declared Loyalty & Leading tie-break order, or `NONE`/`0` for 0-Loyalty)
 * and `&z=1` (Zal declaration) query parameters from a Remnants shareable deck URL.
 */
export function parseDeckUrlDeclaration(url: string): {
  explicitLoyalty: { loyalty: LoyaltyAllocation; leadingOrder: NonZalFactionId[] } | null;
  explicitUsesZal: boolean | null;
} {
  const qIdx = url.indexOf('?');
  if (qIdx === -1) {
    return { explicitLoyalty: null, explicitUsesZal: null };
  }
  const params = new URLSearchParams(url.slice(qIdx + 1));
  const rawZ = params.get('z')?.trim().toLowerCase();
  const explicitUsesZal =
    rawZ === '1' || rawZ === 'true' ? true : rawZ === '0' || rawZ === 'false' ? false : null;

  const rawL = params.get('l');
  if (rawL === null) {
    return { explicitLoyalty: null, explicitUsesZal };
  }
  const trimmedL = rawL.trim();
  if (!trimmedL || trimmedL === '0' || trimmedL.toUpperCase() === 'NONE') {
    return {
      explicitLoyalty: { loyalty: createEmptyLoyalty(), leadingOrder: [] },
      explicitUsesZal,
    };
  }

  const loyalty = createEmptyLoyalty();
  const preferredOrder: NonZalFactionId[] = [];
  let total = 0;
  let parsedAny = false;

  for (const token of trimmedL.split(',')) {
    const match = /^([A-Za-z ]+):(\d+)$/.exec(token.trim());
    if (!match) continue;
    const faction = URL_SHORT_TO_FACTION[match[1].trim().toUpperCase()];
    if (!faction) continue;
    const pts = Math.max(0, Math.min(MAX_LOYALTY_POINTS, parseInt(match[2], 10)));
    parsedAny = true;
    if (pts <= 0) continue;
    if (total + pts - loyalty[faction] > MAX_LOYALTY_POINTS) continue;
    if (loyalty[faction] === 0) {
      preferredOrder.push(faction);
    }
    total += pts - loyalty[faction];
    loyalty[faction] = pts;
  }

  if (!parsedAny) {
    return { explicitLoyalty: null, explicitUsesZal };
  }

  return {
    explicitLoyalty: {
      loyalty,
      leadingOrder: normalizeLeadingOrder(loyalty, preferredOrder),
    },
    explicitUsesZal,
  };
}

function slugifyDeckId(name: string): string {
  return (
    'playtest-' +
    name
      .toLowerCase()
      .replace(/['’]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
  );
}

/**
 * Parses a Remnants deck builder URL (e.g. `...?d=KG001:4,KG005:3,...`) into expanded card IDs.
 */
export function parseDeckBuilderUrl(url: string): string[] {
  const trimmed = url.trim();
  if (!trimmed) return [];

  let payload = '';
  const queryIdx = trimmed.indexOf('?d=');
  if (queryIdx !== -1) {
    payload = trimmed.slice(queryIdx + 3).split('&')[0];
  } else {
    const ampIdx = trimmed.indexOf('&d=');
    if (ampIdx !== -1) {
      payload = trimmed.slice(ampIdx + 3).split('&')[0];
    } else if (/^[A-Z]{2}\d{3}:\d+/i.test(trimmed)) {
      payload = trimmed;
    }
  }

  if (!payload) return [];

  const decoded = decodeURIComponent(payload);
  const cardIds: string[] = [];
  for (const part of decoded.split(',')) {
    const match = /^([A-Z]{2}\d{3}):(\d+)$/i.exec(part.trim());
    if (!match) continue;
    const cardId = match[1].toUpperCase();
    const count = parseInt(match[2], 10);
    for (let i = 0; i < count; i++) {
      cardIds.push(cardId);
    }
  }
  return cardIds;
}

/**
 * Infers a legal 4-point Loyalty allocation from a list of card IDs:
 * - Each non-Zal faction gets at least the highest `loyaltyLevel` (LR) among its cards in the deck.
 * - Any remaining Loyalty points (up to 4) are assigned to the faction with the highest card count.
 * - LR0 cards (`loyaltyLevel === 0`) do NOT force Loyalty points into their faction.
 */
export function inferDeckLoyalty(
  cardIds: string[],
  cardCatalog: Map<string, CardDefinition>
): { loyalty: LoyaltyAllocation; leadingOrder: NonZalFactionId[]; usesZal: boolean } {
  const loyalty = createEmptyLoyalty();
  const counts: Record<NonZalFactionId, number> = createEmptyLoyalty();
  let usesZal = false;

  for (const id of cardIds) {
    const card = cardCatalog.get(id);
    if (!card) continue;
    if (card.faction === 'Zal') {
      usesZal = true;
      continue;
    }
    counts[card.faction] += 1;
    const req = card.loyaltyLevel ?? 0;
    if (req > loyalty[card.faction]) {
      loyalty[card.faction] = req;
    }
  }

  let total = NON_ZAL_FACTIONS.reduce((sum, f) => sum + loyalty[f], 0);
  if (total < MAX_LOYALTY_POINTS) {
    // Allocate leftover Loyalty points to the primary declared faction (or highest-count faction)
    const ranked = [...NON_ZAL_FACTIONS]
      .filter((f) => counts[f] > 0)
      .sort((a, b) => loyalty[b] - loyalty[a] || counts[b] - counts[a]);
    const primary = ranked[0];
    if (primary) {
      const add = Math.min(MAX_LOYALTY_POINTS - total, MAX_LOYALTY_POINTS - loyalty[primary]);
      loyalty[primary] += add;
      total += add;
    }
  }

  const preferredOrder = [...NON_ZAL_FACTIONS]
    .filter((f) => loyalty[f] > 0)
    .sort((a, b) => loyalty[b] - loyalty[a] || counts[b] - counts[a]);

  return {
    loyalty,
    leadingOrder: normalizeLeadingOrder(loyalty, preferredOrder),
    usesZal,
  };
}

function normalizePlaytestCategory(rawCategory?: string): PlaytestDeckCategory {
  const trimmed = (rawCategory ?? '').trim();
  if ((PLAYTEST_DECK_CATEGORIES as readonly string[]).includes(trimmed)) {
    return trimmed as PlaytestDeckCategory;
  }
  return 'Core Playtest';
}

export function parsePlaytestDecksCsvRows(csvText: string): SerializedPlaytestDeckRow[] {
  const parsed = parseDelimitedText(csvText, ',');
  const rows: SerializedPlaytestDeckRow[] = [];
  for (const r of parsed.rows) {
    const url = (r[1] ?? '').trim();
    const name = (r[2] ?? '').trim();
    if (!url || !name) continue;
    rows.push({
      index: parseInt((r[0] ?? '0').trim(), 10) || rows.length + 1,
      url,
      name,
      notes: (r[3] ?? '').trim(),
      howToPlay: (r[4] ?? '').trim(),
      category: normalizePlaytestCategory(r[5]),
    });
  }
  return rows;
}

/**
 * Normalizes physical decklist card IDs imported from external deck-builder URLs:
 * Chronites double-faced cards may be clicked on either their Past or Future face in the external
 * web deck-builder, whereas canonical Remnants physical decklists represent each double-faced card
 * by its starting Past face (`linkedCardId`).
 */
export function normalizePhysicalDeckCardIds(
  cardIds: string[],
  cardCatalog: Map<string, CardDefinition>
): string[] {
  return cardIds.map((id) => {
    const card = cardCatalog.get(id);
    if (card && card.faction === 'Chronites' && card.region === 'Future' && card.linkedCardId) {
      return card.linkedCardId;
    }
    return id;
  });
}

export function buildPlaytestDecksFromRows(
  rows: SerializedPlaytestDeckRow[],
  playableCards: CardDefinition[]
): PlaytestDeckEntry[] {
  const catalog = new Map<string, CardDefinition>(playableCards.map((c) => [c.id, c]));
  const decks: PlaytestDeckEntry[] = [];

  for (const row of rows) {
    const rawCardIds = parseDeckBuilderUrl(row.url);
    if (rawCardIds.length === 0) continue;
    const cardIds = normalizePhysicalDeckCardIds(rawCardIds, catalog);
    const inferred = inferDeckLoyalty(cardIds, catalog);
    const urlDecl = parseDeckUrlDeclaration(row.url);

    let loyalty = inferred.loyalty;
    let leadingOrder = inferred.leadingOrder;

    if (urlDecl.explicitLoyalty) {
      loyalty = urlDecl.explicitLoyalty.loyalty;
      leadingOrder = urlDecl.explicitLoyalty.leadingOrder;
    } else {
      const inferredTotal = NON_ZAL_FACTIONS.reduce((sum, f) => sum + loyalty[f], 0);
      if (inferredTotal > MAX_LOYALTY_POINTS && cardIds.includes('ZL003')) {
        loyalty = createEmptyLoyalty();
        leadingOrder = [];
      }
    }

    const usesZal =
      urlDecl.explicitUsesZal ??
      (inferred.usesZal ||
        (row.notes.toLowerCase().includes('zal') && !row.notes.toLowerCase().includes('no zal')));

    const descParts: string[] = [];
    if (row.notes) descParts.push(row.notes);
    if (row.howToPlay) descParts.push(row.howToPlay);

    decks.push({
      id: slugifyDeckId(row.name),
      name: row.name,
      description: descParts.join(' — ') || 'Playtested Remnants decklist',
      loyalty,
      leadingOrder,
      usesZal,
      cardIds,
      sourceUrl: row.url,
      notes: row.notes,
      howToPlay: row.howToPlay,
      category: normalizePlaytestCategory(row.category),
    });
  }

  return decks;
}

/**
 * Loads all bundled playtest decklists (synced from `data/playtest-decks.csv`).
 */
export function createPlaytestDecks(playableCards: CardDefinition[]): PlaytestDeckEntry[] {
  return buildPlaytestDecksFromRows(
    rawPlaytestDecks as SerializedPlaytestDeckRow[],
    playableCards
  );
}

/**
 * Returns how many unique non-textless cards in a deck are currently scripted in CARD_EFFECT_REGISTRY.
 */
export function getDeckScriptCoverage(
  deck: DeckList,
  cardCatalog: Map<string, CardDefinition>
): { scripted: number; totalNonTextless: number; missingIds: string[]; fullyScripted: boolean } {
  const uniqueIds = Array.from(new Set(deck.cardIds));
  const missingIds: string[] = [];
  let totalNonTextless = 0;
  let scripted = 0;

  for (const id of uniqueIds) {
    const card = cardCatalog.get(id);
    if (!card || card.layout === 'Textless') continue;
    totalNonTextless += 1;
    if (CARD_EFFECT_REGISTRY[id]) {
      scripted += 1;
    } else {
      missingIds.push(id);
    }
  }

  return {
    scripted,
    totalNonTextless,
    missingIds,
    fullyScripted: missingIds.length === 0,
  };
}
