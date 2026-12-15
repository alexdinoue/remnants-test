import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, Shuffle, Sparkles, X } from 'lucide-react';
import {
  RELEASE_FORMATS,
  getAllowedFactionsForFormat,
  isDeckLegalInFormat,
} from '../engine/decks';
import { FACTION_COLORS } from '../engine/factions';
import type { CardDefinition, DeckList, FactionId, ReleaseFormatId } from '../engine/types';
import { getCardLoyaltyCrestUrl } from './cardVisualConfig';
import {
  FACTION_SHORT_LABELS,
  enrichDeckForSelector,
  filterEnrichedDecks,
  matchesDeckGroupFilter,
  type DeckFactionFilter,
  type DeckGroupFilter,
  type EnrichedDeckMeta,
} from './deckCatalogFilter';

const FACTION_PILLS: Array<{ id: DeckFactionFilter; label: string; faction?: FactionId }> = [
  { id: 'ALL', label: 'All' },
  { id: 'Kingdom', label: 'KG', faction: 'Kingdom' },
  { id: 'Sorcerers', label: 'SR', faction: 'Sorcerers' },
  { id: 'Machines', label: 'MC', faction: 'Machines' },
  { id: 'Reanimators', label: 'RA', faction: 'Reanimators' },
  { id: 'Arena', label: 'AR', faction: 'Arena' },
  { id: 'Gene Hunters', label: 'GH', faction: 'Gene Hunters' },
  { id: 'Chronites', label: 'CN', faction: 'Chronites' },
  { id: 'Zal', label: 'Zal', faction: 'Zal' },
];

export interface DeckSelectorPickerProps {
  id?: string;
  ariaLabel?: string;
  dialogTitle?: string;
  selectedDeckId: string;
  playtestDecks: DeckList[];
  customDecks: DeckList[];
  onSelectDeckId: (deckId: string) => void;
  activeFormat?: ReleaseFormatId;
  cardCatalog?: Map<string, CardDefinition>;
  disabled?: boolean;
  /** Optional display label when editing an unsaved scratch draft in DeckBuilderView */
  unsavedDraftLabel?: string | null;
  /** Compact inline toolbar trigger styling (e.g. DeckBuilderView top bar) */
  compact?: boolean;
}

function groupBadgeColorClass(meta: EnrichedDeckMeta): string {
  if (meta.isCustom) {
    return 'border-[#D97706]/60 bg-[#D97706]/15 text-[#FDE68A]';
  }
  if (meta.hasVoidPurity) {
    return 'border-[#A855F7]/60 bg-[#581C87]/40 text-[#E9D5FF]';
  }
  if (meta.isWackyRogue) {
    return 'border-[#EC4899]/60 bg-[#831843]/40 text-[#FBCFE8]';
  }
  if (meta.isOriginal15) {
    return 'border-[#38BDF8]/50 bg-[#0C4A6E]/45 text-[#BAE6FD]';
  }
  if (meta.isHybrid) {
    return 'border-[#14B8A6]/50 bg-[#134E4A]/45 text-[#99F6E4]';
  }
  if (meta.hasZal) {
    return 'border-[#94A3B8]/50 bg-[#334155]/50 text-[#E2E8F0]';
  }
  return 'border-[#475569] bg-[#1E293B] text-[#CBD5E1]';
}

export function DeckSelectorPicker({
  id,
  ariaLabel = 'Choose deck',
  dialogTitle = 'Select Deck',
  selectedDeckId,
  playtestDecks,
  customDecks,
  onSelectDeckId,
  activeFormat = 'full',
  cardCatalog,
  disabled = false,
  unsavedDraftLabel = null,
  compact = false,
}: DeckSelectorPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [groupFilter, setGroupFilter] = useState<DeckGroupFilter>('ALL');
  const [factionFilter, setFactionFilter] = useState<DeckFactionFilter>('ALL');

  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const allowedFactionSet = useMemo(
    () => getAllowedFactionsForFormat(activeFormat),
    [activeFormat]
  );

  const visibleFactionPills = useMemo(
    () => FACTION_PILLS.filter((fp) => !fp.faction || allowedFactionSet.has(fp.faction)),
    [allowedFactionSet]
  );

  useEffect(() => {
    if (
      factionFilter !== 'ALL' &&
      !allowedFactionSet.has(factionFilter as FactionId)
    ) {
      setFactionFilter('ALL');
    }
  }, [allowedFactionSet, factionFilter]);

  const enrichedDecks = useMemo(() => {
    const filterByFormat = (list: DeckList[]) =>
      activeFormat !== 'full' && cardCatalog
        ? list.filter((d) => isDeckLegalInFormat(d, cardCatalog, activeFormat))
        : list;
    const customItems = filterByFormat(customDecks).map((d) => enrichDeckForSelector(d, true));
    const officialItems = filterByFormat(playtestDecks).map((d) =>
      enrichDeckForSelector(d, false)
    );
    return [...customItems, ...officialItems];
  }, [customDecks, playtestDecks, activeFormat, cardCatalog]);

  const selectedMeta = useMemo(() => {
    const inFiltered = enrichedDecks.find((item) => item.deck.id === selectedDeckId);
    if (inFiltered) return inFiltered;
    const rawCustom = customDecks.find((d) => d.id === selectedDeckId);
    if (rawCustom) return enrichDeckForSelector(rawCustom, true);
    const rawOfficial = playtestDecks.find((d) => d.id === selectedDeckId);
    if (rawOfficial) return enrichDeckForSelector(rawOfficial, false);
    return null;
  }, [enrichedDecks, customDecks, playtestDecks, selectedDeckId]);

  const groupCounts = useMemo(() => {
    const countFor = (g: DeckGroupFilter) =>
      enrichedDecks.filter((m) => matchesDeckGroupFilter(m, g)).length;
    return {
      ALL: enrichedDecks.length,
      CUSTOM: countFor('CUSTOM'),
      ORIGINAL_15: countFor('ORIGINAL_15'),
      PURE_L4: countFor('PURE_L4'),
      HYBRID: countFor('HYBRID'),
      ZAL_VOID: countFor('ZAL_VOID'),
      WACKY_ROGUE: countFor('WACKY_ROGUE'),
    };
  }, [enrichedDecks]);

  const filteredDecks = useMemo(
    () =>
      filterEnrichedDecks(enrichedDecks, {
        group: groupFilter,
        faction: factionFilter,
        query,
      }),
    [enrichedDecks, groupFilter, factionFilter, query]
  );

  useEffect(() => {
    if (!open) return;
    const focusTimer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 20);

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const handleChoose = (deckId: string) => {
    onSelectDeckId(deckId);
    setOpen(false);
  };

  const handlePickRandomFiltered = () => {
    if (filteredDecks.length === 0) return;
    const pool = filteredDecks.filter((m) => m.deck.id !== selectedDeckId);
    const candidates = pool.length > 0 ? pool : filteredDecks;
    const pick = candidates[Math.floor(Math.random() * candidates.length)];
    if (pick) {
      handleChoose(pick.deck.id);
    }
  };

  const handleResetFilters = () => {
    setQuery('');
    setGroupFilter('ALL');
    setFactionFilter('ALL');
  };

  const groupPills: Array<{ id: DeckGroupFilter; label: string; count: number; hidden?: boolean }> =
    [
      { id: 'ALL', label: 'All Decks', count: groupCounts.ALL },
      {
        id: 'CUSTOM',
        label: 'My Custom',
        count: groupCounts.CUSTOM,
        hidden: groupCounts.CUSTOM === 0,
      },
      { id: 'ORIGINAL_15', label: 'Core Meta', count: groupCounts.ORIGINAL_15 },
      { id: 'PURE_L4', label: 'Pure L4', count: groupCounts.PURE_L4 },
      { id: 'HYBRID', label: 'Hybrids', count: groupCounts.HYBRID },
      {
        id: 'ZAL_VOID',
        label: 'Zal / Void',
        count: groupCounts.ZAL_VOID,
        hidden: groupCounts.ZAL_VOID === 0,
      },
      {
        id: 'WACKY_ROGUE',
        label: 'Wacky / Rogue',
        count: groupCounts.WACKY_ROGUE,
        hidden: groupCounts.WACKY_ROGUE === 0,
      },
    ];

  const triggerAccent = selectedMeta?.accentColor ?? '#D97706';
  const triggerTitle = unsavedDraftLabel
    ? unsavedDraftLabel
    : (selectedMeta?.deck.name ?? 'Select Deck…');

  const modal =
    open && typeof document !== 'undefined'
      ? createPortal(
          <div
            role="dialog"
            aria-modal="true"
            aria-label={dialogTitle}
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-3 sm:p-5 backdrop-blur-xs"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-2xl rounded-xl border border-[#475569] bg-[#0F172A] shadow-2xl flex flex-col max-h-[86vh] overflow-hidden"
            >
              {/* Modal Header */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#334155] bg-[#1E293B] px-4 py-3">
                <div className="flex items-center gap-2 min-w-0">
                  <h2 className="text-sm sm:text-base font-bold text-[#F8FAFC] truncate">
                    {dialogTitle}
                  </h2>
                  <span className="rounded-full border border-[#334155] bg-[#0F172A] px-2 py-0.5 font-mono text-[11px] text-[#94A3B8] shrink-0">
                    {filteredDecks.length}/{enrichedDecks.length}
                  </span>
                  {activeFormat !== 'full' && (
                    <span className="hidden sm:inline-flex rounded-full border border-[#38BDF8]/50 bg-[#0C4A6E]/40 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#BAE6FD] shrink-0">
                      {RELEASE_FORMATS[activeFormat]?.shortLabel}
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={filteredDecks.length === 0}
                    onClick={handlePickRandomFiltered}
                    title="Pick a random deck from the current filtered results"
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#D97706]/60 bg-[#D97706]/15 px-2.5 py-1.5 text-xs font-semibold text-[#FDE68A] hover:bg-[#D97706]/25 disabled:opacity-40 cursor-pointer"
                  >
                    <Shuffle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Random ({filteredDecks.length})</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Close deck selector"
                    className="rounded-md border border-[#334155] bg-[#0F172A] p-1.5 text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer"
                  >
                    <X className="h-4 w-4" aria-hidden="true" />
                  </button>
                </div>
              </div>

              {/* Search + Filter Controls */}
              <div className="border-b border-[#334155] bg-[#0F172A] px-4 py-3 space-y-2.5">
                {/* Search Input */}
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#64748B]"
                    aria-hidden="true"
                  />
                  <input
                    ref={searchInputRef}
                    type="search"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && filteredDecks.length > 0) {
                        e.preventDefault();
                        handleChoose(filteredDecks[0].deck.id);
                      }
                    }}
                    placeholder="Search decks by name, faction (KG L2), Purity/Void, or strategy notes…"
                    aria-label="Search decks"
                    className="w-full rounded-lg border border-[#334155] bg-[#1E293B] pl-9 pr-8 py-2 text-xs sm:text-sm text-[#F8FAFC] placeholder-[#64748B] focus:border-[#D97706] focus:outline-none"
                  />
                  {query && (
                    <button
                      type="button"
                      onClick={() => setQuery('')}
                      aria-label="Clear search"
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  )}
                </div>

                {/* Archetype / Category Filter Pills */}
                <div
                  role="group"
                  aria-label="Filter decks by archetype category"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {groupPills
                    .filter((p) => !p.hidden)
                    .map((pill) => {
                      const active = groupFilter === pill.id;
                      return (
                        <button
                          key={pill.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setGroupFilter(pill.id)}
                          className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                            active
                              ? 'border-[#D97706] bg-[#D97706] text-[#0F172A]'
                              : 'border-[#334155] bg-[#1E293B] text-[#CBD5E1] hover:border-[#475569] hover:text-[#F8FAFC]'
                          }`}
                        >
                          <span>{pill.label}</span>
                          <span
                            className={`font-mono text-[10px] ${
                              active ? 'text-[#0F172A]/80' : 'text-[#94A3B8]'
                            }`}
                          >
                            {pill.count}
                          </span>
                        </button>
                      );
                    })}
                </div>

                {/* Faction Filter Pills */}
                <div
                  role="group"
                  aria-label="Filter decks by faction"
                  className="flex flex-wrap items-center gap-1.5"
                >
                  {visibleFactionPills.map((fp) => {
                    const active = factionFilter === fp.id;
                    const color = fp.faction ? FACTION_COLORS[fp.faction] : '#94A3B8';
                    const iconUrl =
                      fp.faction && fp.faction !== 'Zal'
                        ? getCardLoyaltyCrestUrl(fp.faction, 0)
                        : null;
                    return (
                      <button
                        key={fp.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setFactionFilter(fp.id)}
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                          active
                            ? 'border-[#F59E0B] bg-[#263347] text-[#F8FAFC] ring-1 ring-[#F59E0B]/60'
                            : 'border-[#334155] bg-[#1E293B]/75 text-[#CBD5E1] hover:border-[#475569]'
                        }`}
                      >
                        {iconUrl ? (
                          <img src={iconUrl} alt="" className="h-3.5 w-3.5 object-contain" />
                        ) : fp.faction === 'Zal' ? (
                          <span
                            aria-hidden="true"
                            className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-xs bg-[#F8FAFC] font-mono text-[9px] font-extrabold leading-none text-[#0F172A]"
                          >
                            Z
                          </span>
                        ) : fp.faction ? (
                          <span
                            aria-hidden="true"
                            style={{ backgroundColor: color }}
                            className="h-2 w-2 rounded-full"
                          />
                        ) : null}
                        <span>{fp.label}</span>
                      </button>
                    );
                  })}

                  {(query || groupFilter !== 'ALL' || factionFilter !== 'ALL') && (
                    <button
                      type="button"
                      onClick={handleResetFilters}
                      className="ml-auto text-[11px] font-medium text-[#D97706] hover:text-[#F59E0B] hover:underline cursor-pointer"
                    >
                      Reset filters
                    </button>
                  )}
                </div>
              </div>

              {/* Scrollable Deck Results */}
              <div className="flex-1 overflow-y-auto p-3 space-y-2">
                {filteredDecks.length === 0 ? (
                  <div className="rounded-lg border border-[#334155] bg-[#1E293B]/60 p-8 text-center space-y-2">
                    <p className="text-sm font-semibold text-[#E2E8F0]">
                      No decks match your current filters.
                    </p>
                    <button
                      type="button"
                      onClick={handleResetFilters}
                      className="rounded-md border border-[#D97706]/60 bg-[#D97706]/15 px-3 py-1.5 text-xs font-semibold text-[#FDE68A] hover:bg-[#D97706]/25 cursor-pointer"
                    >
                      Show All {enrichedDecks.length} Decks
                    </button>
                  </div>
                ) : (
                  filteredDecks.map((meta) => {
                    const isSelected = !unsavedDraftLabel && meta.deck.id === selectedDeckId;
                    return (
                      <button
                        key={meta.deck.id}
                        type="button"
                        onClick={() => handleChoose(meta.deck.id)}
                        style={{ borderLeftWidth: '3px', borderLeftColor: meta.accentColor }}
                        className={`w-full rounded-lg border p-3 text-left transition-all cursor-pointer space-y-1.5 ${
                          isSelected
                            ? 'border-[#D97706] bg-[#1E293B] ring-1 ring-[#F59E0B]/50'
                            : 'border-[#334155] bg-[#1E293B]/75 hover:border-[#64748B] hover:bg-[#1E293B]'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                            <span className="text-xs sm:text-sm font-bold text-[#F8FAFC]">
                              {meta.deck.name}
                            </span>
                            <span
                              className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold ${groupBadgeColorClass(
                                meta
                              )}`}
                            >
                              {meta.primaryBadgeLabel}
                            </span>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="font-mono text-[10px] text-[#94A3B8] tabular-nums">
                              {meta.deck.cardIds.length}c
                            </span>
                            {isSelected && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-[#16A34A]/20 border border-[#16A34A]/60 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#86EFAC]">
                                <Check className="h-3 w-3" aria-hidden="true" />
                                <span>Active</span>
                              </span>
                            )}
                          </div>
                        </div>

                        {/* Loyalty & Special Mechanic Pills */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          {meta.loyaltyBadges.length > 0 ? (
                            meta.loyaltyBadges.map((lb) => (
                              <span
                                key={lb.faction}
                                className="inline-flex items-center gap-1 rounded border border-[#334155] bg-[#0F172A] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#E2E8F0]"
                              >
                                <span
                                  aria-hidden="true"
                                  style={{ backgroundColor: lb.color }}
                                  className="h-2 w-2 rounded-full"
                                />
                                <span>
                                  {lb.faction} L{lb.tier}
                                </span>
                              </span>
                            ))
                          ) : (
                            <span className="inline-flex items-center gap-1 rounded border border-[#475569] bg-[#0F172A] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#E2E8F0]">
                              0-Loyalty Pure Zal
                            </span>
                          )}

                          {meta.hasZal && (
                            <span className="rounded border border-[#64748B]/60 bg-[#0F172A] px-1.5 py-0.5 font-mono text-[10px] text-[#CBD5E1]">
                              + Zal (T={meta.zalTax})
                            </span>
                          )}

                          {meta.hasVoidPurity && (
                            <span className="inline-flex items-center gap-0.5 rounded border border-[#A855F7]/60 bg-[#3B0764]/60 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#E9D5FF]">
                              <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                              <span>Void / Purity</span>
                            </span>
                          )}
                        </div>

                        {meta.strategyPreview && (
                          <p className="text-[11px] leading-snug text-[#94A3B8] line-clamp-2">
                            {meta.strategyPreview}
                          </p>
                        )}
                      </button>
                    );
                  })
                )}
              </div>
            </div>
          </div>,
          document.body
        )
      : null;

  return (
    <>
      <button
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (!disabled) setOpen(true);
        }}
        className={`group flex items-center justify-between gap-2 rounded-md border border-[#334155] bg-[#0F172A] text-left text-[#F8FAFC] hover:border-[#D97706] focus:border-[#D97706] focus:outline-none transition-colors cursor-pointer ${
          compact ? 'px-3 py-2 text-xs min-w-[230px] max-w-[320px]' : 'w-full px-3 py-2 text-sm'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <span
            aria-hidden="true"
            style={{ backgroundColor: triggerAccent }}
            className="h-2.5 w-2.5 rounded-full shrink-0"
          />
          <span className="truncate font-medium">{triggerTitle}</span>
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {!unsavedDraftLabel && selectedMeta && (
            <span className="hidden sm:inline-block rounded border border-[#334155] bg-[#1E293B] px-1.5 py-0.5 font-mono text-[10px] text-[#CBD5E1]">
              {selectedMeta.loyaltyBadges.length > 0
                ? selectedMeta.loyaltyBadges
                    .map((b) => `${FACTION_SHORT_LABELS[b.faction]}${b.tier}`)
                    .join('/') + (selectedMeta.hasZal ? '+Z' : '')
                : 'Zal 0L'}
            </span>
          )}
          <span className="rounded bg-[#1E293B] px-1.5 py-0.5 font-mono text-[10px] text-[#94A3B8]">
            {enrichedDecks.length}
          </span>
          <ChevronDown
            className="h-4 w-4 text-[#94A3B8] group-hover:text-[#FDE68A] transition-colors"
            aria-hidden="true"
          />
        </div>
      </button>

      {modal}
    </>
  );
}
