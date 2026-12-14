import {
  inferDeckLoyalty,
  normalizePhysicalDeckCardIds,
  parseDeckBuilderUrl,
} from '../data/playtestDecks';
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
import { deserializeDeckFromJson, normalizeDeckList } from '../storage/deckStorage';

const FACTION_TO_SHORT: Record<NonZalFactionId, string> = {
  Kingdom: 'KG',
  Sorcerers: 'SR',
  Machines: 'MC',
  Reanimators: 'RA',
  Arena: 'AR',
  'Gene Hunters': 'GH',
  Chronites: 'CN',
};

const SHORT_TO_FACTION: Record<string, NonZalFactionId> = {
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
 * Collapses a deck's `cardIds` into sorted canonical `ID:QTY` pairs (e.g. `KG001:4,KG005:3`),
 * normalizing any Chronites Future face IDs onto their canonical physical Past face IDs.
 */
export function encodeDeckCardsParam(
  cardIds: string[],
  cardCatalog?: Map<string, CardDefinition>
): string {
  const normalizedIds = cardCatalog
    ? normalizePhysicalDeckCardIds(cardIds, cardCatalog)
    : cardIds;
  const counts = new Map<string, number>();
  for (const rawId of normalizedIds) {
    const id = rawId.trim().toUpperCase();
    if (!id) continue;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return Array.from(counts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([id, qty]) => `${id}:${qty}`)
    .join(',');
}

/**
 * Encodes declared non-zero Loyalties in `leadingOrder` (e.g. `KG:2,SR:2` so tie-break order is preserved).
 */
export function encodeLoyaltyParam(
  loyalty: LoyaltyAllocation,
  leadingOrder?: NonZalFactionId[]
): string {
  const ordered = normalizeLeadingOrder(loyalty, leadingOrder);
  return ordered
    .filter((f) => (loyalty[f] ?? 0) > 0)
    .map((f) => `${FACTION_TO_SHORT[f]}:${loyalty[f]}`)
    .join(',');
}

export function decodeLoyaltyParam(
  rawParam: string
): { loyalty: LoyaltyAllocation; leadingOrder: NonZalFactionId[] } | null {
  const trimmed = rawParam.trim();
  if (!trimmed) return null;

  if (trimmed.toUpperCase() === 'NONE' || trimmed === '0') {
    return {
      loyalty: createEmptyLoyalty(),
      leadingOrder: [],
    };
  }

  const loyalty = createEmptyLoyalty();
  const preferredOrder: NonZalFactionId[] = [];
  let total = 0;
  let parsedAny = false;

  for (const token of trimmed.split(',')) {
    const match = /^([A-Za-z ]+):(\d+)$/.exec(token.trim());
    if (!match) continue;
    const faction = SHORT_TO_FACTION[match[1].trim().toUpperCase()];
    if (!faction) continue;
    parsedAny = true;
    const pts = Math.max(0, Math.min(MAX_LOYALTY_POINTS, parseInt(match[2], 10)));
    if (pts <= 0) continue;
    if (total + pts > MAX_LOYALTY_POINTS) continue;
    if (loyalty[faction] === 0) {
      preferredOrder.push(faction);
    }
    total += pts - loyalty[faction];
    loyalty[faction] = pts;
  }

  if (!parsedAny) return null;

  return {
    loyalty,
    leadingOrder: normalizeLeadingOrder(loyalty, preferredOrder),
  };
}

/**
 * Builds a shareable URL (`?d=ID:QTY,...&l=KG:2,SR:2&z=1&n=Deck+Name`) that is backwards-compatible
 * with `alexinoue.com/remnants/deck-builder/?d=...` while preserving declared Loyalty, Leading tie-break,
 * Zal declaration, and deck title in the canonical Remnants client.
 */
export function buildShareableDeckUrl(
  deck: DeckList,
  cardCatalog?: Map<string, CardDefinition>,
  baseHref?: string
): string {
  const dParam = encodeDeckCardsParam(deck.cardIds, cardCatalog);
  const lParam = encodeLoyaltyParam(deck.loyalty, deck.leadingOrder);

  const params = new URLSearchParams();
  if (dParam) {
    params.set('d', dParam);
  }
  if (lParam) {
    params.set('l', lParam);
  } else if (
    deck.usesZal &&
    deck.cardIds.some((id) => !id.trim().toUpperCase().startsWith('ZL'))
  ) {
    params.set('l', 'NONE');
  }
  if (deck.usesZal) {
    params.set('z', '1');
  }
  const cleanName = deck.name.trim();
  if (cleanName && cleanName !== 'Untitled Deck') {
    params.set('n', cleanName);
  }

  // Keep commas & colons readable in the query string while encoding spaces/special chars cleanly
  const query = params
    .toString()
    .replace(/%3A/gi, ':')
    .replace(/%2C/gi, ',');

  const resolvedBase =
    baseHref ?? (typeof window !== 'undefined' ? window.location.href : 'https://remnants.local/');

  try {
    const url = new URL(resolvedBase);
    url.search = query ? `?${query}` : '';
    return url.toString();
  } catch {
    return query ? `?${query}` : '';
  }
}

/**
 * Formats a human-readable text decklist suitable for Discord, notes, or forum sharing.
 */
export function formatDeckAsReadableText(
  deck: DeckList,
  cardCatalog: Map<string, CardDefinition>
): string {
  const normalizedIds = normalizePhysicalDeckCardIds(deck.cardIds, cardCatalog);
  const counts = new Map<string, number>();
  for (const id of normalizedIds) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  const orderedFactions = normalizeLeadingOrder(deck.loyalty, deck.leadingOrder);
  const loyaltySummary =
    orderedFactions.length > 0
      ? orderedFactions.map((f) => `${f} L${deck.loyalty[f]}`).join(' · ')
      : '0 Declared Loyalty';
  const zalTag = deck.usesZal ? (orderedFactions.length > 0 ? ' + Zal' : ' (Mono-Zal)') : '';

  const lines: string[] = [
    `${deck.name.trim() || 'Remnants Deck'} (${normalizedIds.length}/40 — ${loyaltySummary}${zalTag})`,
  ];
  if (deck.description?.trim()) {
    lines.push(`Notes: ${deck.description.trim()}`);
  }
  lines.push('');

  const sortedEntries = Array.from(counts.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  for (const [id, qty] of sortedEntries) {
    const card = cardCatalog.get(id);
    lines.push(`${qty}x ${card ? card.name : id} (${id})`);
  }

  return lines.join('\n');
}

function tryExtractUrlParams(text: string): URLSearchParams | null {
  const trimmed = text.trim();
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      return u.searchParams;
    } catch {
      return null;
    }
  }
  if (trimmed.startsWith('?') || /(?:^|[?&])d=[A-Z]{2}\d{3}:\d+/i.test(trimmed)) {
    const q = trimmed.startsWith('?') ? trimmed.slice(1) : trimmed;
    return new URLSearchParams(q);
  }
  return null;
}

function tryParseReadableTextLines(
  text: string,
  cardCatalog: Map<string, CardDefinition>
): { cardIds: string[]; title?: string } | null {
  const byName = new Map<string, string>();
  for (const card of cardCatalog.values()) {
    byName.set(card.name.toLowerCase(), card.id);
  }

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;

  const cardIds: string[] = [];
  let title: string | undefined;

  for (const line of lines) {
    // Match `4x Card Name (ID123)` or `4 Card Name (ID123)` or `4x ID123`
    const qtyWithId = /^(\d+)\s*[x×]?\s+.*?\b([A-Z]{2}\d{3})\b/i.exec(line);
    if (qtyWithId) {
      const qty = Math.min(40, Math.max(1, parseInt(qtyWithId[1], 10)));
      const id = qtyWithId[2].toUpperCase();
      if (cardCatalog.has(id)) {
        for (let i = 0; i < qty; i++) cardIds.push(id);
        continue;
      }
    }

    // Match `4x Card Name` without explicit card ID
    const qtyByName = /^(\d+)\s*[x×]\s+(.+)$/i.exec(line);
    if (qtyByName) {
      const qty = Math.min(40, Math.max(1, parseInt(qtyByName[1], 10)));
      const cleanedName = qtyByName[2].replace(/\s*\([^)]*\)\s*$/, '').trim().toLowerCase();
      const matchedId = byName.get(cleanedName);
      if (matchedId) {
        for (let i = 0; i < qty; i++) cardIds.push(matchedId);
        continue;
      }
    }

    if (!title && !/^notes:/i.test(line) && cardIds.length === 0) {
      title = line.replace(/\s*\(\d+\/\d+.*$/, '').trim();
    }
  }

  return cardIds.length > 0 ? { cardIds, title } : null;
}

/**
 * Universal deck importer supporting:
 * 1. Shareable URLs (`https://alexinoue.com/remnants/deck-builder/?d=...` and in-app `?d=...&l=...&z=...&n=...`)
 * 2. Bare `ID:QTY,ID:QTY` compact deck codes
 * 3. Exported Deck JSON (`{ id, name, loyalty, cardIds, ... }`)
 * 4. Readable text decklists (`4x Card Name (ID)` / `4x Card Name`)
 */
export function parseSharedDeckInput(
  rawInput: string,
  cardCatalog: Map<string, CardDefinition>
): { deck: DeckList | null; error: string | null } {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { deck: null, error: 'Paste a shareable deck URL, compact deck code, text list, or JSON.' };
  }

  // 1. JSON payload
  if (trimmed.startsWith('{')) {
    const jsonRes = deserializeDeckFromJson(trimmed);
    if (jsonRes.deck) {
      const normalizedIds = normalizePhysicalDeckCardIds(jsonRes.deck.cardIds, cardCatalog);
      return {
        deck: normalizeDeckList({
          ...jsonRes.deck,
          cardIds: normalizedIds,
        }),
        error: null,
      };
    }
    return jsonRes;
  }

  // 2. URL or `?d=...` query params or bare `ID:QTY,...`
  const params = tryExtractUrlParams(trimmed);
  const rawCardIdsFromUrl = parseDeckBuilderUrl(trimmed);
  if (rawCardIdsFromUrl.length > 0) {
    const unknownIds = Array.from(
      new Set(rawCardIdsFromUrl.filter((id) => !cardCatalog.has(id)))
    );
    if (unknownIds.length > 0) {
      return {
        deck: null,
        error: `Unknown card ID(s) in deck link: ${unknownIds.slice(0, 5).join(', ')}.`,
      };
    }

    const cardIds = normalizePhysicalDeckCardIds(rawCardIdsFromUrl, cardCatalog);
    const inferred = inferDeckLoyalty(cardIds, cardCatalog);

    const explicitLoyalty = params?.get('l') ? decodeLoyaltyParam(params.get('l')!) : null;
    let loyalty = explicitLoyalty ? explicitLoyalty.loyalty : inferred.loyalty;
    let leadingOrder = explicitLoyalty ? explicitLoyalty.leadingOrder : inferred.leadingOrder;

    if (!explicitLoyalty) {
      const inferredTotal = NON_ZAL_FACTIONS.reduce((sum, f) => sum + loyalty[f], 0);
      if (inferredTotal > MAX_LOYALTY_POINTS && cardIds.includes('ZL003')) {
        loyalty = createEmptyLoyalty();
        leadingOrder = [];
      }
    }

    const usesZal =
      inferred.usesZal ||
      params?.get('z') === '1' ||
      params?.get('z') === 'true' ||
      (explicitLoyalty !== null && explicitLoyalty.leadingOrder.length === 0) ||
      (leadingOrder.length === 0 && cardIds.includes('ZL003'));
    const nameParam = params?.get('n')?.trim();
    const leadLabel = leadingOrder[0] ?? (usesZal ? 'Mono-Zal' : 'Remnants');
    const name = nameParam || `Imported ${leadLabel} Deck`;

    return {
      deck: normalizeDeckList({
        id: `custom-deck-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
        name,
        loyalty,
        leadingOrder,
        usesZal,
        cardIds,
      }),
      error: null,
    };
  }

  // 3. Human-readable `4x Card Name (ID)` text list
  const textParsed = tryParseReadableTextLines(trimmed, cardCatalog);
  if (textParsed) {
    const cardIds = normalizePhysicalDeckCardIds(textParsed.cardIds, cardCatalog);
    const inferred = inferDeckLoyalty(cardIds, cardCatalog);
    let loyalty = inferred.loyalty;
    let leadingOrder = inferred.leadingOrder;
    const inferredTotal = NON_ZAL_FACTIONS.reduce((sum, f) => sum + loyalty[f], 0);
    if (inferredTotal > MAX_LOYALTY_POINTS && cardIds.includes('ZL003')) {
      loyalty = createEmptyLoyalty();
      leadingOrder = [];
    }
    const usesZal = inferred.usesZal || (leadingOrder.length === 0 && cardIds.includes('ZL003'));
    const leadLabel = leadingOrder[0] ?? (usesZal ? 'Mono-Zal' : 'Remnants');
    return {
      deck: normalizeDeckList({
        id: `custom-deck-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
        name: textParsed.title || `Imported ${leadLabel} Deck`,
        loyalty,
        leadingOrder,
        usesZal,
        cardIds,
      }),
      error: null,
    };
  }

  return {
    deck: null,
    error:
      'Could not recognize deck format. Paste a shareable ?d=... URL, ID:qty code, 4x Card Name list, or Deck JSON.',
  };
}

/**
 * Checks `window.location.search` (or a provided search string) for an incoming `?d=...` shared deck link.
 * Ignores URLs that are active Online 1v1 room links (`?room=...`).
 */
export function parseIncomingSharedDeckFromLocation(
  search: string,
  cardCatalog: Map<string, CardDefinition>
): DeckList | null {
  if (!search) return null;
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  if (params.get('room')) return null;
  if (!params.get('d')) return null;
  const res = parseSharedDeckInput(search, cardCatalog);
  return res.deck;
}
