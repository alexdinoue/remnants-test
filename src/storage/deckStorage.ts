import { NON_ZAL_FACTIONS, createEmptyLoyalty, normalizeLeadingOrder } from '../engine/factions';
import type { DeckList, NonZalFactionId } from '../engine/types';

const CUSTOM_DECKS_STORAGE_KEY = 'remnants_custom_decks_v1';

function isValidDeckShape(raw: unknown): raw is DeckList {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== 'string' || typeof obj.name !== 'string') return false;
  if (!Array.isArray(obj.cardIds) || !obj.cardIds.every((x) => typeof x === 'string')) return false;
  if (!obj.loyalty || typeof obj.loyalty !== 'object') return false;
  return true;
}

export function normalizeDeckList(raw: DeckList): DeckList {
  const baseLoyalty = createEmptyLoyalty();
  for (const faction of NON_ZAL_FACTIONS) {
    const v = Number(raw.loyalty?.[faction] ?? 0);
    baseLoyalty[faction] = Number.isFinite(v) ? Math.max(0, Math.min(4, Math.floor(v))) : 0;
  }
  const preferredOrder = Array.isArray(raw.leadingOrder)
    ? raw.leadingOrder.filter((f): f is NonZalFactionId => NON_ZAL_FACTIONS.includes(f))
    : [];
  return {
    id: raw.id || `custom-${Date.now()}`,
    name: raw.name.trim() || 'Untitled Deck',
    description: typeof raw.description === 'string' ? raw.description : undefined,
    loyalty: baseLoyalty,
    leadingOrder: normalizeLeadingOrder(baseLoyalty, preferredOrder),
    usesZal: Boolean(raw.usesZal),
    cardIds: raw.cardIds.filter((id) => typeof id === 'string' && id.trim().length > 0),
  };
}

export function loadCustomDecks(): DeckList[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(CUSTOM_DECKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isValidDeckShape).map(normalizeDeckList);
  } catch {
    return [];
  }
}

export function saveCustomDecks(decks: DeckList[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(CUSTOM_DECKS_STORAGE_KEY, JSON.stringify(decks));
  } catch {
    // Ignore quota errors in restricted sandboxes
  }
}

export function createNewCustomDeck(
  faction: NonZalFactionId = 'Kingdom',
  existingCount: number = 0
): DeckList {
  const loyalty = { ...createEmptyLoyalty(), [faction]: 4 };
  return {
    id: `custom-deck-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    name: `Custom ${faction} Deck ${existingCount + 1}`,
    description: 'Custom deck built in the Remnants Deck Builder.',
    loyalty,
    leadingOrder: normalizeLeadingOrder(loyalty),
    usesZal: false,
    cardIds: [],
  };
}

export function duplicateDeckAsCustom(source: DeckList): DeckList {
  return {
    ...source,
    id: `custom-deck-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    name: `${source.name} (Copy)`,
    loyalty: { ...source.loyalty },
    leadingOrder: [...source.leadingOrder],
    cardIds: [...source.cardIds],
  };
}

export function serializeDeckToJson(deck: DeckList): string {
  return JSON.stringify(normalizeDeckList(deck), null, 2);
}

export function deserializeDeckFromJson(
  jsonText: string
): { deck: DeckList | null; error: string | null } {
  try {
    const parsed = JSON.parse(jsonText);
    if (!isValidDeckShape(parsed)) {
      return {
        deck: null,
        error: 'Invalid deck JSON: expected id, name, loyalty, and cardIds array.',
      };
    }
    const normalized = normalizeDeckList(parsed);
    return {
      deck: {
        ...normalized,
        id: `custom-deck-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
      },
      error: null,
    };
  } catch {
    return { deck: null, error: 'Could not parse JSON text. Check formatting and try again.' };
  }
}
