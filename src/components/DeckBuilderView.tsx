import { useMemo, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  Plus,
  Minus,
  Save,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { RemnantsDataset } from '../data/tabs';
import { CardArtThumb } from './CardArtThumb';
import { getCardScript } from '../engine/effects';
import {
  DEFAULT_DECK_SIZE,
  MAX_COPIES_PER_CARD,
  autoFillDeckCards,
  buildAllFactionCardsDeck,
  getDeckEligibleCards,
  validateDeck,
} from '../engine/decks';
import {
  FACTION_COLORS,
  MAX_LOYALTY_POINTS,
  NON_ZAL_FACTIONS,
  createEmptyLoyalty,
  getLeadingLoyalty,
  normalizeLeadingOrder,
  validateLoyalty,
} from '../engine/factions';
import type { CardDefinition, DeckList, FactionId, NonZalFactionId, PlayerId } from '../engine/types';
import {
  createNewCustomDeck,
  deserializeDeckFromJson,
  duplicateDeckAsCustom,
  normalizeDeckList,
  serializeDeckToJson,
} from '../storage/deckStorage';

interface DeckBuilderViewProps {
  dataset: RemnantsDataset;
  playtestDecks: DeckList[];
  customDecks: DeckList[];
  initialDeckId?: string | null;
  assignTargetHint?: PlayerId | null;
  onSaveCustomDeck: (deck: DeckList) => void;
  onDeleteCustomDeck: (deckId: string) => void;
  onAssignDeckToMatch: (player: PlayerId, deck: DeckList) => void;
}

type SortKey = 'id' | 'cost' | 'loyalty' | 'name';

function getCardNumericCost(card: CardDefinition): number {
  const lv = /^LV(\d+)$/i.exec(card.cost)?.[1];
  if (lv) return parseInt(lv, 10);
  const digits = card.cost.replace(/\D+/g, '');
  return digits ? parseInt(digits, 10) : 0;
}

function getCardTypeBucket(card: CardDefinition): 'Minion' | 'Building' | 'Spell' {
  const t = card.type.toLowerCase();
  if (t.includes('minion')) return 'Minion';
  if (t.includes('building')) return 'Building';
  return 'Spell';
}

export function DeckBuilderView({
  dataset,
  playtestDecks,
  customDecks,
  initialDeckId,
  assignTargetHint,
  onSaveCustomDeck,
  onDeleteCustomDeck,
  onAssignDeckToMatch,
}: DeckBuilderViewProps) {
  const cardCatalog = useMemo(
    () => new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c])),
    [dataset.cards]
  );

  const eligibleCards = useMemo(
    () => getDeckEligibleCards(dataset.playableCards),
    [dataset.playableCards]
  );

  const resolveInitialDraft = (): DeckList => {
    if (initialDeckId) {
      const custom = customDecks.find((d) => d.id === initialDeckId);
      if (custom) return normalizeDeckList(custom);
      const preset = playtestDecks.find((d) => d.id === initialDeckId);
      if (preset) return duplicateDeckAsCustom(preset);
    }
    if (customDecks.length > 0) {
      return normalizeDeckList(customDecks[0]);
    }
    if (playtestDecks.length > 0) {
      return duplicateDeckAsCustom(playtestDecks[0]);
    }
    return createNewCustomDeck('Kingdom', 0);
  };

  const [draft, setDraft] = useState<DeckList>(resolveInitialDraft);
  const [dirty, setDirty] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  // Catalog filter state
  const [searchQuery, setSearchQuery] = useState('');
  const [factionFilter, setFactionFilter] = useState<'ALL' | FactionId>('ALL');
  const [typeFilter, setTypeFilter] = useState<'ALL' | 'Minion' | 'Building' | 'Spell'>('ALL');
  const [lrFilter, setLrFilter] = useState<'ALL' | 0 | 1 | 2 | 3 | 4>('ALL');
  const [legalOnly, setLegalOnly] = useState<boolean>(true);
  const [sortBy, setSortBy] = useState<SortKey>('id');

  // JSON import/export panel
  const [showJsonPanel, setShowJsonPanel] = useState(false);
  const [jsonInput, setJsonInput] = useState('');
  const [jsonError, setJsonError] = useState<string | null>(null);

  const isSavedCustom = customDecks.some((d) => d.id === draft.id);
  const validation = useMemo(() => validateDeck(draft, cardCatalog), [draft, cardCatalog]);
  const loyaltyInfo = useMemo(() => validateLoyalty(draft.loyalty), [draft.loyalty]);
  const orderedFactions = useMemo(
    () => normalizeLeadingOrder(draft.loyalty, draft.leadingOrder),
    [draft.loyalty, draft.leadingOrder]
  );
  const leadingFaction = useMemo(
    () => getLeadingLoyalty(draft.loyalty, draft.leadingOrder),
    [draft.loyalty, draft.leadingOrder]
  );
  const hasLeadingTie =
    orderedFactions.length >= 2 &&
    draft.loyalty[orderedFactions[0]] === draft.loyalty[orderedFactions[1]];

  const updateDraft = (updater: (prev: DeckList) => DeckList) => {
    setDraft((prev) => updater(prev));
    setDirty(true);
    setStatusMessage(null);
  };

  const isCardLegalForDraft = (card: CardDefinition): { legal: boolean; reason: string | null } => {
    if (card.faction === 'Zal') {
      return draft.usesZal
        ? { legal: true, reason: null }
        : { legal: false, reason: 'Enable Zal' };
    }
    const declared = draft.loyalty[card.faction] ?? 0;
    const req = card.loyaltyLevel ?? 0;
    if (req <= 0) {
      return { legal: true, reason: null };
    }
    if (declared <= 0) {
      return { legal: false, reason: `Declare ${card.faction}` };
    }
    if (req > declared) {
      return { legal: false, reason: `Requires ${card.faction} L${req}` };
    }
    return { legal: true, reason: null };
  };

  const addCardCopy = (cardId: string) => {
    const current = validation.copyCounts[cardId] ?? 0;
    if (current >= MAX_COPIES_PER_CARD) return;
    updateDraft((prev) => ({
      ...prev,
      cardIds: [...prev.cardIds, cardId],
    }));
  };

  const removeCardCopy = (cardId: string) => {
    updateDraft((prev) => {
      const idx = prev.cardIds.lastIndexOf(cardId);
      if (idx === -1) return prev;
      return {
        ...prev,
        cardIds: [...prev.cardIds.slice(0, idx), ...prev.cardIds.slice(idx + 1)],
      };
    });
  };

  const removeAllCopies = (cardId: string) => {
    updateDraft((prev) => ({
      ...prev,
      cardIds: prev.cardIds.filter((id) => id !== cardId),
    }));
  };

  const adjustLoyalty = (faction: NonZalFactionId, delta: number) => {
    updateDraft((prev) => {
      const current = prev.loyalty[faction] ?? 0;
      const totalWithout = NON_ZAL_FACTIONS.reduce(
        (sum, f) => sum + (f === faction ? 0 : prev.loyalty[f] ?? 0),
        0
      );
      const nextVal = Math.max(0, Math.min(MAX_LOYALTY_POINTS - totalWithout, current + delta));
      if (nextVal === current) return prev;
      const nextLoyalty = { ...prev.loyalty, [faction]: nextVal };
      return {
        ...prev,
        loyalty: nextLoyalty,
        leadingOrder: normalizeLeadingOrder(nextLoyalty, prev.leadingOrder),
      };
    });
  };

  const handleLoadAllFactionCards = (faction: NonZalFactionId) => {
    const built = buildAllFactionCardsDeck(faction, dataset.playableCards, {
      id: draft.id,
    });
    updateDraft((prev) => {
      const currentName = prev.name.trim();
      const shouldAutoRename =
        !currentName ||
        currentName.endsWith('(Copy)') ||
        /^Custom\s+.+\s+Deck\s+\d+$/i.test(currentName) ||
        /All\s+\d+\s+Cards/i.test(currentName) ||
        /^Untitled Deck$/i.test(currentName);
      return {
        ...prev,
        name: shouldAutoRename ? built.name : prev.name,
        loyalty: built.loyalty,
        leadingOrder: built.leadingOrder,
        usesZal: false,
        cardIds: built.cardIds,
        description: built.description,
      };
    });
    setFactionFilter(faction);
    setStatusMessage(`Loaded all ${new Set(built.cardIds).size} ${faction} cards (40/40 legal).`);
  };

  const handleAutoFill = () => {
    const filled = autoFillDeckCards(draft, dataset.playableCards, DEFAULT_DECK_SIZE);
    updateDraft((prev) => ({ ...prev, cardIds: filled }));
    setStatusMessage(`Auto-filled deck to ${filled.length}/${DEFAULT_DECK_SIZE} legal cards.`);
  };

  const handleSave = (): DeckList => {
    const normalized = normalizeDeckList(draft);
    onSaveCustomDeck(normalized);
    setDraft(normalized);
    setDirty(false);
    setStatusMessage(`Saved "${normalized.name}" to your custom decks.`);
    return normalized;
  };

  const handleAssignToMatch = (player: PlayerId) => {
    const saved = handleSave();
    onAssignDeckToMatch(player, saved);
  };

  const handleSelectSavedOrPreset = (value: string) => {
    const existingCustom = customDecks.find((d) => d.id === value);
    if (existingCustom) {
      setDraft(normalizeDeckList(existingCustom));
      setDirty(false);
      setStatusMessage(null);
      return;
    }
    const preset = playtestDecks.find((d) => d.id === value);
    if (preset) {
      const copy = duplicateDeckAsCustom(preset);
      setDraft(copy);
      setDirty(true);
      setStatusMessage(`Cloned playtest deck "${preset.name}" into an editable custom draft.`);
    }
  };

  const handleCreateNew = () => {
    const fresh = createNewCustomDeck(leadingFaction ?? 'Kingdom', customDecks.length);
    setDraft(fresh);
    setDirty(true);
    setStatusMessage('Created a new blank deck draft.');
  };

  const handleDuplicate = () => {
    const copy = duplicateDeckAsCustom(draft);
    setDraft(copy);
    setDirty(true);
    setStatusMessage(`Duplicated as "${copy.name}".`);
  };

  const handleDelete = () => {
    if (!isSavedCustom) return;
    const deletedName = draft.name;
    onDeleteCustomDeck(draft.id);
    const remaining = customDecks.filter((d) => d.id !== draft.id);
    if (remaining.length > 0) {
      setDraft(normalizeDeckList(remaining[0]));
      setDirty(false);
    } else if (playtestDecks.length > 0) {
      setDraft(duplicateDeckAsCustom(playtestDecks[0]));
      setDirty(true);
    } else {
      setDraft(createNewCustomDeck('Kingdom', 0));
      setDirty(true);
    }
    setStatusMessage(`Deleted "${deletedName}".`);
  };

  const handleExportDeckJson = () => {
    const text = serializeDeckToJson(draft);
    setJsonInput(text);
    setJsonError(null);
    setShowJsonPanel(true);
  };

  const handleImportDeckJson = () => {
    const res = deserializeDeckFromJson(jsonInput);
    if (res.error || !res.deck) {
      setJsonError(res.error ?? 'Invalid deck JSON.');
      return;
    }
    setDraft(res.deck);
    setDirty(true);
    setJsonError(null);
    setShowJsonPanel(false);
    setStatusMessage(`Imported "${res.deck.name}" (${res.deck.cardIds.length} cards).`);
  };

  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return eligibleCards
      .filter((card) => {
        if (factionFilter !== 'ALL' && card.faction !== factionFilter) return false;
        if (typeFilter !== 'ALL' && getCardTypeBucket(card) !== typeFilter) return false;
        if (lrFilter !== 'ALL' && (card.loyaltyLevel ?? 0) !== lrFilter) return false;
        if (legalOnly) {
          if (card.faction === 'Zal') {
            if (!draft.usesZal) return false;
          } else {
            const declared = draft.loyalty[card.faction] ?? 0;
            const req = card.loyaltyLevel ?? 0;
            if (req > 0 && (declared <= 0 || req > declared)) return false;
          }
        }
        if (q) {
          const hay = `${card.name} ${card.id} ${card.cost} ${card.type} ${card.region} ${card.effects}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        if (sortBy === 'cost') {
          const diff = getCardNumericCost(a) - getCardNumericCost(b);
          if (diff !== 0) return diff;
        } else if (sortBy === 'loyalty') {
          const diff = (a.loyaltyLevel ?? 0) - (b.loyaltyLevel ?? 0);
          if (diff !== 0) return diff;
        } else if (sortBy === 'name') {
          const diff = a.name.localeCompare(b.name);
          if (diff !== 0) return diff;
        }
        return a.id.localeCompare(b.id);
      });
  }, [eligibleCards, factionFilter, typeFilter, lrFilter, legalOnly, searchQuery, sortBy, draft.loyalty, draft.usesZal]);

  const groupedDeckEntries = useMemo(() => {
    return Object.entries(validation.copyCounts)
      .map(([id, count]) => ({ id, count, card: cardCatalog.get(id) }))
      .sort((a, b) => a.id.localeCompare(b.id));
  }, [validation.copyCounts, cardCatalog]);

  const composition = useMemo(() => {
    let minions = 0;
    let buildings = 0;
    let spells = 0;
    const costBuckets: Record<string, number> = { '0–1': 0, '2': 0, '3': 0, '4': 0, '5+': 0 };

    for (const id of draft.cardIds) {
      const c = cardCatalog.get(id);
      if (!c) continue;
      const bucket = getCardTypeBucket(c);
      if (bucket === 'Minion') minions += 1;
      else if (bucket === 'Building') buildings += 1;
      else spells += 1;

      const costVal = getCardNumericCost(c);
      if (costVal <= 1) costBuckets['0–1'] += 1;
      else if (costVal === 2) costBuckets['2'] += 1;
      else if (costVal === 3) costBuckets['3'] += 1;
      else if (costVal === 4) costBuckets['4'] += 1;
      else costBuckets['5+'] += 1;
    }

    const maxBucket = Math.max(1, ...Object.values(costBuckets));
    return { minions, buildings, spells, costBuckets, maxBucket };
  }, [draft.cardIds, cardCatalog]);

  const allFactionFilters: Array<'ALL' | FactionId> = [
    'ALL',
    'Kingdom',
    'Sorcerers',
    'Machines',
    'Reanimators',
    'Arena',
    'Gene Hunters',
    'Chronites',
    'Zal',
  ];

  return (
    <div className="mx-auto max-w-[1440px] px-6 py-6 space-y-5">
      {/* Top Deck Builder Action Bar */}
      <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3 min-w-0">
          <div className="space-y-0.5">
            <h1 className="font-display text-lg font-bold text-[#F8FAFC] whitespace-nowrap">
              Deck Builder
            </h1>
            <p className="text-xs text-[#94A3B8]">
              Build legal 40-card decks with 4-point Loyalty and send directly to Match Mode.
            </p>
          </div>

          <div className="h-8 w-px bg-[#334155] hidden sm:block" aria-hidden="true" />

          <label className="sr-only" htmlFor="deck-builder-select">
            Load saved deck or playtest deck
          </label>
          <select
            id="deck-builder-select"
            value={isSavedCustom ? draft.id : ''}
            onChange={(e) => {
              if (e.target.value) handleSelectSavedOrPreset(e.target.value);
            }}
            className="rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs text-[#F8FAFC] focus:border-[#D97706] focus:outline-none max-w-[260px]"
          >
            {!isSavedCustom && <option value="">Unsaved Draft: {draft.name}</option>}
            {customDecks.length > 0 && (
              <optgroup label="Saved Custom Decks">
                {customDecks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.cardIds.length}/40)
                  </option>
                ))}
              </optgroup>
            )}
            <optgroup label="Clone Playtest Deck">
              {playtestDecks.map((d) => (
                <option key={d.id} value={d.id}>
                  Clone: {d.name}
                </option>
              ))}
            </optgroup>
          </select>

          <button
            type="button"
            onClick={handleCreateNew}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs font-medium text-[#CBD5E1] hover:border-[#475569] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            <span>New</span>
          </button>

          <button
            type="button"
            onClick={handleDuplicate}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs font-medium text-[#CBD5E1] hover:border-[#475569] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
          >
            <Copy className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Duplicate</span>
          </button>

          {isSavedCustom && (
            <button
              type="button"
              onClick={handleDelete}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs font-medium text-[#FCA5A5] hover:border-[#DC2626] cursor-pointer whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Delete</span>
            </button>
          )}

          <button
            type="button"
            onClick={handleExportDeckJson}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs font-medium text-[#CBD5E1] hover:border-[#475569] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Import / Export</span>
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleSave}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#475569] bg-[#0F172A] px-3.5 py-2 text-xs font-semibold text-[#F8FAFC] hover:border-[#D97706] cursor-pointer whitespace-nowrap"
          >
            <Save className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
            <span>{dirty ? 'Save Changes' : 'Saved'}</span>
          </button>

          <button
            type="button"
            disabled={!validation.valid}
            onClick={() => handleAssignToMatch('P1')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40 ${
              assignTargetHint === 'P1'
                ? 'bg-[#D97706] text-[#0F172A] hover:bg-[#F59E0B]'
                : 'border border-[#D97706]/70 bg-[#D97706]/15 text-[#FDE68A] hover:bg-[#D97706]/25'
            }`}
          >
            <span>Use for P1</span>
          </button>

          <button
            type="button"
            disabled={!validation.valid}
            onClick={() => handleAssignToMatch('P2')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap disabled:opacity-40 ${
              assignTargetHint === 'P2' || !assignTargetHint
                ? 'bg-[#D97706] text-[#0F172A] hover:bg-[#F59E0B]'
                : 'border border-[#D97706]/70 bg-[#D97706]/15 text-[#FDE68A] hover:bg-[#D97706]/25'
            }`}
          >
            <span>Use for P2</span>
          </button>
        </div>
      </section>

      {statusMessage && (
        <div className="rounded-md border border-[#16A34A]/50 bg-[#16A34A]/10 px-4 py-2 text-xs text-[#86EFAC] flex items-center justify-between gap-2">
          <span>{statusMessage}</span>
          <button
            type="button"
            onClick={() => setStatusMessage(null)}
            className="text-[#CBD5E1] hover:text-[#F8FAFC] cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {showJsonPanel && (
        <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Deck JSON Import / Export</h2>
              <p className="text-xs text-[#94A3B8]">
                Copy this JSON to back up or share a decklist, or paste a saved deck JSON to load it.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setShowJsonPanel(false)}
              aria-label="Close JSON panel"
              className="rounded p-1 text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
          <textarea
            value={jsonInput}
            onChange={(e) => setJsonInput(e.target.value)}
            rows={6}
            className="w-full rounded-md border border-[#334155] bg-[#0F172A] p-3 font-mono text-xs text-[#CBD5E1] focus:border-[#D97706] focus:outline-none"
          />
          {jsonError && <p className="text-xs text-[#FCA5A5]">{jsonError}</p>}
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                const blob = new Blob([serializeDeckToJson(draft)], { type: 'application/json' });
                const url = URL.createObjectURL(blob);
                const a = document.createElement('a');
                a.href = url;
                a.download = `${draft.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'deck'}.json`;
                a.click();
                URL.revokeObjectURL(url);
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:border-[#475569] cursor-pointer"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Download JSON</span>
            </button>
            <button
              type="button"
              onClick={handleImportDeckJson}
              className="rounded-md bg-[#D97706] px-4 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer"
            >
              Load Pasted JSON
            </button>
          </div>
        </section>
      )}

      {/* Main 2-Column Workbench */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
        {/* Left 7 Columns: Card Catalog Browser */}
        <section className="lg:col-span-7 rounded-lg border border-[#334155] bg-[#1E293B] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px]">
              <Search
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search cards by name, ID (SR003), cost, or effect text..."
                aria-label="Search card catalog"
                className="w-full rounded-md border border-[#334155] bg-[#0F172A] py-2 pl-9 pr-3 text-xs text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#D97706] focus:outline-none"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => setLegalOnly((v) => !v)}
                className={`rounded-md border px-3 py-2 font-medium cursor-pointer whitespace-nowrap transition-colors ${
                  legalOnly
                    ? 'border-[#D97706] bg-[#D97706]/15 text-[#FDE68A]'
                    : 'border-[#334155] bg-[#0F172A] text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                {legalOnly ? 'Legal for Loyalty' : 'Showing All Cards'}
              </button>

              <label className="sr-only" htmlFor="catalog-type-filter">
                Filter by card type
              </label>
              <select
                id="catalog-type-filter"
                value={typeFilter}
                onChange={(e) =>
                  setTypeFilter(e.target.value as 'ALL' | 'Minion' | 'Building' | 'Spell')
                }
                className="rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-2 text-xs text-[#CBD5E1] focus:border-[#D97706] focus:outline-none"
              >
                <option value="ALL">All Types</option>
                <option value="Minion">Minions</option>
                <option value="Building">Buildings</option>
                <option value="Spell">Spells</option>
              </select>

              <label className="sr-only" htmlFor="catalog-lr-filter">
                Filter by loyalty restriction
              </label>
              <select
                id="catalog-lr-filter"
                value={lrFilter}
                onChange={(e) => {
                  const v = e.target.value;
                  setLrFilter(v === 'ALL' ? 'ALL' : (Number(v) as 0 | 1 | 2 | 3 | 4));
                }}
                className="rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-2 text-xs text-[#CBD5E1] focus:border-[#D97706] focus:outline-none"
              >
                <option value="ALL">All LR</option>
                <option value="0">LR 0</option>
                <option value="1">LR 1</option>
                <option value="2">LR 2</option>
                <option value="3">LR 3</option>
                <option value="4">LR 4</option>
              </select>

              <label className="sr-only" htmlFor="catalog-sort">
                Sort cards
              </label>
              <select
                id="catalog-sort"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
                className="rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-2 text-xs text-[#CBD5E1] focus:border-[#D97706] focus:outline-none"
              >
                <option value="id">Sort: Card ID</option>
                <option value="cost">Sort: Cost</option>
                <option value="loyalty">Sort: Loyalty</option>
                <option value="name">Sort: Name</option>
              </select>
            </div>
          </div>

          {/* Faction Filter Bar */}
          <div className="flex flex-wrap items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] p-1">
            {allFactionFilters.map((f) => {
              const active = factionFilter === f;
              return (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFactionFilter(f)}
                  className={`rounded px-2.5 py-1 text-xs font-medium cursor-pointer whitespace-nowrap transition-colors ${
                    active
                      ? 'bg-[#D97706] text-[#0F172A]'
                      : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                  }`}
                >
                  {f === 'ALL' ? 'All Factions' : f}
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between text-xs text-[#94A3B8]">
            <span>
              Showing <strong className="font-mono tabular-nums text-[#F8FAFC]">{filteredCatalog.length}</strong>{' '}
              deck-eligible cards
            </span>
            <span className="font-mono tabular-nums">Max {MAX_COPIES_PER_CARD} copies per card</span>
          </div>

          {/* Card List */}
          {filteredCatalog.length === 0 ? (
            <div className="rounded-md border border-[#334155] bg-[#0F172A] p-8 text-center space-y-2">
              <p className="text-sm font-medium text-[#CBD5E1]">No cards match your current filters.</p>
              <p className="text-xs text-[#94A3B8]">
                Adjust your Loyalty allocation, clear the search query, or toggle "Showing All Cards".
              </p>
            </div>
          ) : (
            <div className="max-h-[680px] overflow-y-auto divide-y divide-[#334155]/70 rounded-md border border-[#334155] bg-[#0F172A]">
              {filteredCatalog.map((card) => {
                const count = validation.copyCounts[card.id] ?? 0;
                const legality = isCardLegalForDraft(card);
                const scripted = getCardScript(card.id) !== null;
                const factionColor = FACTION_COLORS[card.faction] ?? '#64748B';
                const linkedFuture =
                  card.faction === 'Chronites' && card.linkedCardId
                    ? cardCatalog.get(card.linkedCardId) ?? null
                    : null;

                return (
                  <div
                    key={card.id}
                    className={`p-3 flex items-start justify-between gap-3 transition-colors ${
                      count > 0 ? 'bg-[#1E293B]/60' : 'hover:bg-[#1E293B]/30'
                    } ${!legality.legal ? 'opacity-65' : ''}`}
                  >
                    <CardArtThumb card={card} className="w-11 h-16" expandable />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                        <span className="text-sm font-semibold text-[#F8FAFC]">{card.name}</span>
                        <span className="font-mono text-xs text-[#94A3B8]">{card.id}</span>
                        <span aria-hidden="true" className="text-[#475569]">·</span>
                        <span className="text-xs font-medium" style={{ color: factionColor }}>
                          {card.faction}
                        </span>
                        <span aria-hidden="true" className="text-[#475569]">·</span>
                        <span className="font-mono text-xs text-[#CBD5E1]">
                          {card.faction === 'Zal' ? 'Zal' : `L${card.loyaltyLevel ?? 0}`}
                        </span>
                        <span aria-hidden="true" className="text-[#475569]">·</span>
                        <span className="font-mono text-xs font-semibold text-[#D97706]">
                          {card.cost || '0'}
                        </span>
                        <span aria-hidden="true" className="text-[#475569]">·</span>
                        <span className="text-xs text-[#94A3B8]">
                          {card.region} {card.type}
                        </span>
                        <span aria-hidden="true" className="text-[#475569]">·</span>
                        <span className="font-mono text-xs tabular-nums text-[#CBD5E1]">
                          {card.atk !== null || card.hp !== null
                            ? `${card.atk ?? '—'}/${card.hp ?? '—'}`
                            : 'No Stats'}
                          {' · '}S{card.spd ?? 0}
                          {card.dur !== null ? ` · D${card.dur}` : ''}
                        </span>
                        {scripted && (
                          <>
                            <span aria-hidden="true" className="text-[#475569]">·</span>
                            <span className="font-mono text-[11px] text-[#34D399]">Automated</span>
                          </>
                        )}
                      </div>

                      {card.effects ? (
                        <p className="text-xs leading-relaxed text-[#CBD5E1] whitespace-pre-line">
                          {card.effects}
                        </p>
                      ) : (
                        <p className="text-xs italic text-[#64748B]">Textless card</p>
                      )}

                      {linkedFuture && (
                        <p className="text-[11px] text-[#94A3B8]">
                          Future reverse: <strong className="text-[#CBD5E1]">{linkedFuture.name}</strong> ({linkedFuture.id} · {linkedFuture.cost})
                        </p>
                      )}

                      {!legality.legal && legality.reason && (
                        <p className="text-[11px] font-medium text-[#FCA5A5]">{legality.reason}</p>
                      )}
                    </div>

                    {/* Quantity Stepper */}
                    <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                      <button
                        type="button"
                        disabled={count === 0}
                        onClick={() => removeCardCopy(card.id)}
                        aria-label={`Remove one copy of ${card.name}`}
                        className="flex h-8 w-8 items-center justify-center rounded-md border border-[#334155] bg-[#1E293B] text-[#CBD5E1] hover:border-[#475569] hover:text-[#F8FAFC] disabled:opacity-30 cursor-pointer"
                      >
                        <Minus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <span className="w-9 text-center font-mono text-xs tabular-nums font-semibold text-[#F8FAFC]">
                        {count}/{MAX_COPIES_PER_CARD}
                      </span>
                      <button
                        type="button"
                        disabled={count >= MAX_COPIES_PER_CARD || !legality.legal}
                        onClick={() => addCardCopy(card.id)}
                        aria-label={`Add one copy of ${card.name}`}
                        className="flex h-8 w-8 items-center justify-center rounded-md border border-[#D97706]/70 bg-[#D97706]/15 text-[#FDE68A] hover:bg-[#D97706]/25 disabled:opacity-30 cursor-pointer"
                      >
                        <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* Right 5 Columns: Deck Details, 4-Point Loyalty, Curve & Decklist */}
        <aside className="lg:col-span-5 lg:sticky lg:top-20 rounded-lg border border-[#334155] bg-[#1E293B] p-4 space-y-4">
          {/* Deck Name & Validation Header */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="deck-name-input" className="text-xs font-medium text-[#CBD5E1]">
                Deck Name
              </label>
              <span className="inline-flex items-center gap-1.5 font-mono text-xs tabular-nums font-semibold">
                {validation.valid ? (
                  <span className="inline-flex items-center gap-1 text-[#16A34A]">
                    <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                    {validation.cardCount}/{validation.targetSize} Legal
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[#FCA5A5]">
                    <AlertCircle className="h-4 w-4" aria-hidden="true" />
                    {validation.cardCount}/{validation.targetSize} · {validation.errors.length} Error
                    {validation.errors.length > 1 ? 's' : ''}
                  </span>
                )}
              </span>
            </div>
            <input
              id="deck-name-input"
              type="text"
              value={draft.name}
              onChange={(e) => updateDraft((prev) => ({ ...prev, name: e.target.value }))}
              className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-sm font-semibold text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
            />
          </div>

          {/* 4-Point Loyalty Allocator */}
          <div className="rounded-md border border-[#334155] bg-[#0F172A] p-3 space-y-2.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-[#F8FAFC]">4-Point Loyalty Declaration</span>
              <span className="font-mono tabular-nums text-[#CBD5E1]">
                {loyaltyInfo.totalPoints} / {MAX_LOYALTY_POINTS} pts
              </span>
            </div>

            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
              {NON_ZAL_FACTIONS.map((faction) => {
                const lvl = draft.loyalty[faction] ?? 0;
                const canInc = loyaltyInfo.totalPoints < MAX_LOYALTY_POINTS && lvl < MAX_LOYALTY_POINTS;
                return (
                  <div
                    key={faction}
                    className="flex items-center justify-between gap-2 rounded border border-[#334155]/70 bg-[#1E293B]/60 px-2.5 py-1.5 text-xs"
                  >
                    <span
                      className="truncate font-medium"
                      style={{ color: lvl > 0 ? FACTION_COLORS[faction] : '#94A3B8' }}
                    >
                      {faction}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={lvl <= 0}
                        onClick={() => adjustLoyalty(faction, -1)}
                        aria-label={`Decrease ${faction} loyalty`}
                        className="flex h-6 w-6 items-center justify-center rounded border border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569] disabled:opacity-30 cursor-pointer"
                      >
                        −
                      </button>
                      <span className="w-6 text-center font-mono tabular-nums font-semibold text-[#F8FAFC]">
                        L{lvl}
                      </span>
                      <button
                        type="button"
                        disabled={!canInc}
                        onClick={() => adjustLoyalty(faction, 1)}
                        aria-label={`Increase ${faction} loyalty`}
                        className="flex h-6 w-6 items-center justify-center rounded border border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569] disabled:opacity-30 cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#334155] pt-2 text-xs">
              <div className="flex items-center gap-2 text-[#94A3B8]">
                <span>
                  Lead: <strong className="text-[#F8FAFC]">{leadingFaction ?? 'None'}</strong>
                </span>
                {hasLeadingTie && (
                  <button
                    type="button"
                    onClick={() => {
                      const swapped = [
                        orderedFactions[1],
                        orderedFactions[0],
                        ...orderedFactions.slice(2),
                      ];
                      updateDraft((prev) => ({ ...prev, leadingOrder: swapped }));
                    }}
                    className="text-[#D97706] hover:text-[#F59E0B] hover:underline cursor-pointer"
                  >
                    Swap Lead
                  </button>
                )}
              </div>

              <label className="inline-flex items-center gap-2 text-[#CBD5E1] cursor-pointer">
                <input
                  type="checkbox"
                  checked={draft.usesZal}
                  onChange={(e) => updateDraft((prev) => ({ ...prev, usesZal: e.target.checked }))}
                  className="rounded border-[#475569] bg-[#0F172A] accent-[#D97706]"
                />
                <span>
                  Declare Zal · Tax <span className="font-mono tabular-nums text-[#F8FAFC]">T={loyaltyInfo.zalTax}</span>
                </span>
              </label>
            </div>
          </div>

          {/* Quick Verification & Fill Helpers */}
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              type="button"
              onClick={() => handleLoadAllFactionCards('Kingdom')}
              className="inline-flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1.5 font-medium text-[#CBD5E1] hover:border-[#D97706] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
              <span>All 30 Kingdom</span>
            </button>
            <button
              type="button"
              onClick={() => handleLoadAllFactionCards('Sorcerers')}
              className="inline-flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1.5 font-medium text-[#CBD5E1] hover:border-[#D97706] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
              <span>All 30 Sorcerers</span>
            </button>
            <button
              type="button"
              disabled={draft.cardIds.length >= DEFAULT_DECK_SIZE}
              onClick={handleAutoFill}
              className="rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1.5 font-medium text-[#CBD5E1] hover:border-[#475569] hover:text-[#F8FAFC] disabled:opacity-40 cursor-pointer whitespace-nowrap"
            >
              Auto-Fill to 40
            </button>
            <button
              type="button"
              disabled={draft.cardIds.length === 0}
              onClick={() => updateDraft((prev) => ({ ...prev, cardIds: [] }))}
              className="rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1.5 font-medium text-[#94A3B8] hover:text-[#FCA5A5] disabled:opacity-40 cursor-pointer whitespace-nowrap"
            >
              Clear Cards
            </button>
          </div>

          {/* Validation Errors / Warnings */}
          {validation.errors.length > 0 && (
            <ul className="space-y-1 rounded-md border border-[#DC2626]/60 bg-[#DC2626]/10 p-3 text-xs text-[#FCA5A5]">
              {validation.errors.map((err) => (
                <li key={err}>{err}</li>
              ))}
            </ul>
          )}

          {validation.warnings.length > 0 && (
            <ul className="space-y-1 rounded-md border border-[#D97706]/50 bg-[#D97706]/10 p-3 text-xs text-[#FDE68A]">
              {validation.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}

          {/* Composition & Cost Curve */}
          <div className="rounded-md border border-[#334155] bg-[#0F172A] p-3 space-y-2.5">
            <div className="flex flex-wrap items-center gap-2 text-xs text-[#94A3B8] font-mono tabular-nums">
              <span>Minions {composition.minions}</span>
              <span aria-hidden="true">·</span>
              <span>Buildings {composition.buildings}</span>
              <span aria-hidden="true">·</span>
              <span>Spells {composition.spells}</span>
              <span aria-hidden="true">·</span>
              <span className="text-[#F8FAFC]">Unique {groupedDeckEntries.length}</span>
            </div>

            <div className="grid grid-cols-5 gap-2 items-end pt-1">
              {(['0–1', '2', '3', '4', '5+'] as const).map((bucket) => {
                const qty = composition.costBuckets[bucket] ?? 0;
                const heightPct = Math.round((qty / composition.maxBucket) * 100);
                return (
                  <div key={bucket} className="space-y-1 text-center">
                    <div className="h-10 flex items-end justify-center">
                      <div
                        className="w-full max-w-[32px] rounded-t bg-[#D97706]/75 transition-all"
                        style={{ height: `${Math.max(qty > 0 ? 15 : 4, heightPct)}%` }}
                      />
                    </div>
                    <p className="font-mono text-[10px] tabular-nums text-[#CBD5E1]">{qty}</p>
                    <p className="font-mono text-[10px] text-[#64748B]">{bucket}</p>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Active Decklist Table */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-[#94A3B8]">
              <span className="font-medium text-[#CBD5E1]">Decklist ({draft.cardIds.length}/40)</span>
              <span className="font-mono tabular-nums">{groupedDeckEntries.length} unique</span>
            </div>

            {groupedDeckEntries.length === 0 ? (
              <p className="rounded-md border border-[#334155] bg-[#0F172A] p-4 text-center text-xs text-[#64748B]">
                No cards added yet. Click + on cards from the catalog or use a quick preset above.
              </p>
            ) : (
              <div className="max-h-[300px] overflow-y-auto divide-y divide-[#334155]/60 rounded-md border border-[#334155] bg-[#0F172A]">
                {groupedDeckEntries.map(({ id, count, card }) => {
                  const isVoid = validation.voidCardIds.includes(id);
                  return (
                    <div
                      key={id}
                      className={`px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs ${
                        isVoid ? 'bg-[#DC2626]/10' : 'hover:bg-[#1E293B]/50'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 truncate">
                          <span className="font-mono tabular-nums font-semibold text-[#D97706]">
                            {count}×
                          </span>
                          <span className="truncate font-medium text-[#F8FAFC]">
                            {card?.name ?? id}
                          </span>
                          <span className="font-mono text-[10px] text-[#64748B] shrink-0">
                            {id}
                          </span>
                        </div>
                        <div className="font-mono text-[10px] text-[#94A3B8] flex items-center gap-1.5">
                          <span>{card?.cost || '0'}</span>
                          <span aria-hidden="true">·</span>
                          <span>{card?.faction === 'Zal' ? 'Zal' : `L${card?.loyaltyLevel ?? 0}`}</span>
                          <span aria-hidden="true">·</span>
                          <span>
                            {card?.atk !== null || card?.hp !== null
                              ? `${card?.atk ?? '—'}/${card?.hp ?? '—'}`
                              : card?.type ?? 'Card'}
                          </span>
                          {isVoid && <span className="text-[#FCA5A5] font-semibold">· Void</span>}
                        </div>
                      </div>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => removeCardCopy(id)}
                          aria-label={`Remove one ${card?.name ?? id} from deck`}
                          className="flex h-6 w-6 items-center justify-center rounded border border-[#334155] bg-[#1E293B] text-[#CBD5E1] hover:border-[#475569] cursor-pointer"
                        >
                          −
                        </button>
                        <button
                          type="button"
                          disabled={count >= MAX_COPIES_PER_CARD || isVoid}
                          onClick={() => addCardCopy(id)}
                          aria-label={`Add one ${card?.name ?? id} to deck`}
                          className="flex h-6 w-6 items-center justify-center rounded border border-[#334155] bg-[#1E293B] text-[#CBD5E1] hover:border-[#475569] disabled:opacity-30 cursor-pointer"
                        >
                          +
                        </button>
                        <button
                          type="button"
                          onClick={() => removeAllCopies(id)}
                          aria-label={`Remove all copies of ${card?.name ?? id}`}
                          className="flex h-6 w-6 items-center justify-center rounded text-[#64748B] hover:text-[#FCA5A5] cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </aside>
      </div>
    </div>
  );
}
