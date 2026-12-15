import { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Copy,
  Download,
  Eye,
  Grid,
  Link2,
  List,
  Play,
  Plus,
  Save,
  Search,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { PlaytestDeckEntry } from '../data/playtestDecks';
import type { RemnantsDataset } from '../data/tabs';
import {
  DEFAULT_DECK_SIZE,
  MAX_COPIES_PER_CARD,
  RELEASE_FORMATS,
  filterCardsByFormat,
  getAllowedFactionsForFormat,
  getDeckEligibleCards,
  validateDeck,
} from '../engine/decks';
import { getPlayerFactionEffects } from '../engine/factionEffects';
import {
  ALL_FACTIONS,
  FACTION_COLORS,
  MAX_LOYALTY_POINTS,
  NON_ZAL_FACTIONS,
  createEmptyLoyalty,
  getBoardTopology,
  getEndPhaseHandLimit,
  getLeadingLoyalty,
  normalizeLeadingOrder,
  validateLoyalty,
} from '../engine/factions';
import { createInitialMatchState } from '../engine/reducer';
import type {
  CardDefinition,
  DeckList,
  FactionId,
  NonZalFactionId,
  PlayerId,
  ReleaseFormatId,
} from '../engine/types';
import {
  duplicateDeckAsCustom,
  normalizeDeckList,
  serializeDeckToJson,
} from '../storage/deckStorage';
import { getCardLoyaltyCrestUrl } from './cardVisualConfig';
import { CatalogCardTile } from './CatalogCardTile';
import { DeckSelectorPicker } from './DeckSelectorPicker';
import { formatPlayerDeckDescription } from './deckCatalogFilter';
import {
  buildShareableDeckUrl,
  formatDeckAsReadableText,
  parseSharedDeckInput,
} from './deckShare';
import { EXTERNAL_WEB_DECKBUILDER_URL } from './releaseConfig';

interface DeckBuilderViewProps {
  dataset: RemnantsDataset;
  playtestDecks: DeckList[];
  customDecks: DeckList[];
  activeFormat?: ReleaseFormatId;
  initialDeckId?: string | null;
  initialSharedDeck?: DeckList | null;
  assignTargetHint?: PlayerId | null;
  onSaveCustomDeck: (deck: DeckList) => void;
  onDeleteCustomDeck: (deckId: string) => void;
  onAssignDeckToMatch: (player: PlayerId, deck: DeckList) => void;
  onOpenCodexFaction?: (faction: FactionId) => void;
}

type SortKey = 'id' | 'cost' | 'loyalty' | 'name';
type ComparisonOp = 'exact' | 'at-least' | 'at-most';
type AnalysisMode = 'curve' | 'types' | 'factions' | 'loyalty';
type LocationFilter = 'ALL' | 'FRONT_FUTURE' | 'BACK_PAST' | 'ANY';
type TypeFilter = 'ALL' | 'Minion' | 'Building' | 'Spell' | 'HySpell' | 'HyBuilding';

function createBlankZeroLoyaltyDeck(existingCount: number): DeckList {
  const loyalty = createEmptyLoyalty();
  return {
    id: `custom-deck-${Date.now()}-${Math.floor(Math.random() * 10000)}`,
    name: `Custom Deck ${existingCount + 1}`,
    description: '',
    loyalty,
    leadingOrder: [],
    usesZal: false,
    cardIds: [],
  };
}

function getCardNumericCost(card: CardDefinition): number {
  const lv = /^LV(\d+)$/i.exec(card.cost.trim())?.[1];
  if (lv) return parseInt(lv, 10);
  const signedTax = /^T([+-]\d+)$/i.exec(card.cost.trim());
  if (signedTax) return Math.max(0, 2 + parseInt(signedTax[1], 10));
  if (/^T$/i.test(card.cost.trim())) return 2;
  const firstNum = /(\d+)/.exec(card.cost);
  return firstNum ? parseInt(firstNum[1], 10) : 0;
}

function matchesNumericStat(
  val: number | null,
  rawQuery: string,
  op: ComparisonOp
): boolean {
  const trimmed = rawQuery.trim();
  if (!trimmed) return true;
  const target = Number(trimmed);
  if (!Number.isFinite(target)) return true;
  const effective = val ?? 0;
  if (op === 'exact') return effective === target;
  if (op === 'at-least') return effective >= target;
  return effective <= target;
}

export function DeckBuilderView({
  dataset,
  playtestDecks,
  customDecks,
  activeFormat = 'full',
  initialDeckId,
  initialSharedDeck = null,
  assignTargetHint,
  onSaveCustomDeck,
  onDeleteCustomDeck,
  onAssignDeckToMatch,
  onOpenCodexFaction,
}: DeckBuilderViewProps) {
  const cardCatalog = useMemo(
    () => new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c])),
    [dataset.cards]
  );

  const allowedFactionSet = useMemo(
    () => getAllowedFactionsForFormat(activeFormat),
    [activeFormat]
  );
  const visibleFactions = useMemo(
    () => ALL_FACTIONS.filter((f) => allowedFactionSet.has(f)),
    [allowedFactionSet]
  );
  const visibleNonZalFactions = useMemo(
    () => NON_ZAL_FACTIONS.filter((f) => allowedFactionSet.has(f)),
    [allowedFactionSet]
  );

  const eligibleCards = useMemo(
    () => filterCardsByFormat(getDeckEligibleCards(dataset.playableCards), activeFormat),
    [dataset.playableCards, activeFormat]
  );

  const resolveInitialDraft = (): { deck: DeckList; dirty: boolean } => {
    if (initialSharedDeck) {
      return { deck: normalizeDeckList(initialSharedDeck), dirty: true };
    }
    if (initialDeckId) {
      const custom = customDecks.find((d) => d.id === initialDeckId);
      if (custom) return { deck: normalizeDeckList(custom), dirty: false };
      const official = playtestDecks.find((d) => d.id === initialDeckId);
      if (official) return { deck: { ...official, leadingOrder: [...official.leadingOrder] }, dirty: false };
    }
    if (customDecks.length > 0) {
      return { deck: normalizeDeckList(customDecks[0]), dirty: false };
    }
    if (playtestDecks.length > 0) {
      return {
        deck: { ...playtestDecks[0], leadingOrder: [...playtestDecks[0].leadingOrder] },
        dirty: false,
      };
    }
    return { deck: createBlankZeroLoyaltyDeck(0), dirty: true };
  };

  const initialState = useMemo(resolveInitialDraft, []);
  const [draft, setDraft] = useState<DeckList>(initialState.deck);
  const [dirty, setDirty] = useState<boolean>(initialState.dirty);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [copiedFlag, setCopiedFlag] = useState<'url' | 'text' | 'json' | null>(null);
  const [confirmingClear, setConfirmingClear] = useState(false);

  // Modals & Collapsible Drawers
  const [visualReviewOpen, setVisualReviewOpen] = useState(false);
  const [showSharePanel, setShowSharePanel] = useState(false);
  const [shareInput, setShareInput] = useState('');
  const [shareError, setShareError] = useState<string | null>(null);
  const [showManualLoyalty, setShowManualLoyalty] = useState(false);
  const [showUnlockedRules, setShowUnlockedRules] = useState(false);
  const [showNotesEditor, setShowNotesEditor] = useState(false);

  // Browser View & Filters
  const [simpleListView, setSimpleListView] = useState(false);
  const [onlyAddableCards, setOnlyAddableCards] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [factionFilter, setFactionFilter] = useState<'ALL' | FactionId>('ALL');
  const [lrMatchMode, setLrMatchMode] = useState<'or-below' | 'exact'>('or-below');
  const [lrFilter, setLrFilter] = useState<'ALL' | 0 | 1 | 2 | 3 | 4>('ALL');
  const [sortBy, setSortBy] = useState<SortKey>('id');

  // Collapsible Advanced Filters
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [locationFilter, setLocationFilter] = useState<LocationFilter>('ALL');
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('ALL');
  const [textlessOnly, setTextlessOnly] = useState(false);
  const [costOp, setCostOp] = useState<ComparisonOp>('exact');
  const [costVal, setCostVal] = useState('');
  const [atkOp, setAtkOp] = useState<ComparisonOp>('at-least');
  const [atkVal, setAtkVal] = useState('');
  const [hpOp, setHpOp] = useState<ComparisonOp>('at-least');
  const [hpVal, setHpVal] = useState('');
  const [spdOp, setSpdOp] = useState<ComparisonOp>('at-least');
  const [spdVal, setSpdVal] = useState('');
  const [durOp, setDurOp] = useState<ComparisonOp>('at-least');
  const [durVal, setDurVal] = useState('');

  // Deck Analysis chart view
  const [analysisMode, setAnalysisMode] = useState<AnalysisMode>('curve');

  useEffect(() => {
    if (!copiedFlag) return;
    const timer = window.setTimeout(() => setCopiedFlag(null), 2200);
    return () => window.clearTimeout(timer);
  }, [copiedFlag]);

  const officialSource = useMemo(
    () => (playtestDecks.find((d) => d.id === draft.id) as PlaytestDeckEntry | undefined) ?? null,
    [playtestDecks, draft.id]
  );
  const isOfficialPreview = officialSource !== null;
  const isSavedCustom = customDecks.some((d) => d.id === draft.id);

  useEffect(() => {
    if (factionFilter !== 'ALL' && !allowedFactionSet.has(factionFilter)) {
      setFactionFilter('ALL');
    }
  }, [allowedFactionSet, factionFilter]);

  const validation = useMemo(
    () =>
      validateDeck(draft, cardCatalog, {
        format: activeFormat,
        allowVoidCards: activeFormat === 'full' && Boolean(draft.usesZal),
      }),
    [draft, cardCatalog, activeFormat]
  );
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

  // Live unlocked Faction Rules preview computed directly from canonical engine
  const factionRulesPreview = useMemo(() => {
    const dummy = createInitialMatchState(draft.loyalty, undefined, 'MATCH');
    dummy.players.P1.leadingLoyaltyOrder = orderedFactions;
    dummy.players.P1.usesZal = draft.usesZal;
    const allEffects = getPlayerFactionEffects(dummy, 'P1');
    const unlocked = allEffects.filter((e) => e.status !== 'LOCKED');
    const topology = getBoardTopology(draft.loyalty, {
      state: dummy,
      player: dummy.players.P1,
    });
    const handLimit = getEndPhaseHandLimit(dummy.players.P1, dummy);
    const hasL4 = Object.values(draft.loyalty).some((v) => v >= 4);
    const openingHandSize = draft.usesZal && hasL4 ? 6 : 7;
    return { unlocked, topology, handLimit, openingHandSize };
  }, [draft.loyalty, orderedFactions, draft.usesZal]);

  const cloneOfficialAsCustom = (source: DeckList): DeckList => {
    const cloned = duplicateDeckAsCustom(source);
    return {
      ...cloned,
      description: formatPlayerDeckDescription(source, cardCatalog),
    };
  };

  // Mutates draft (auto-cloning Official Playtest Decks on first edit so canon decks stay pristine)
  const mutateEditableDraft = (updater: (base: DeckList) => DeckList, forkNotice?: string) => {
    setConfirmingClear(false);
    setDraft((prev) => {
      const wasOfficial = playtestDecks.some((d) => d.id === prev.id);
      const editableBase = wasOfficial ? cloneOfficialAsCustom(prev) : prev;
      if (wasOfficial) {
        setStatusMessage(
          forkNotice ?? `Cloned "${prev.name}" into an editable custom deck.`
        );
      } else {
        setStatusMessage(null);
      }
      return updater(editableBase);
    });
    setDirty(true);
  };

  // Hybrid Auto-Bump + 4-Point Loyalty Cap check
  const getCardAddEligibility = (
    card: CardDefinition
  ): { canAdd: boolean; reason: string | null } => {
    if (card.faction === 'Zal') {
      return { canAdd: true, reason: null };
    }
    const req = card.loyaltyLevel ?? 0;
    const declared = draft.loyalty[card.faction] ?? 0;
    if (req <= declared) {
      return { canAdd: true, reason: null };
    }
    const deltaNeeded = req - declared;
    const unspent = MAX_LOYALTY_POINTS - loyaltyInfo.totalPoints;
    if (deltaNeeded <= unspent) {
      return { canAdd: true, reason: null };
    }
    if (draft.usesZal && draft.cardIds.includes('ZL003')) {
      return { canAdd: true, reason: null };
    }
    return {
      canAdd: false,
      reason: `Needs ${card.faction} L${req} (${loyaltyInfo.totalPoints}/4 Loyalty used)`,
    };
  };

  const handleSetCardCount = (card: CardDefinition, nextCount: number) => {
    const clamped = Math.max(0, Math.min(MAX_COPIES_PER_CARD, nextCount));
    const currentCount = validation.copyCounts[card.id] ?? 0;
    if (clamped === currentCount) return;

    if (clamped > currentCount) {
      const elig = getCardAddEligibility(card);
      if (!elig.canAdd) return;
    }

    mutateEditableDraft((prev) => {
      // Rebuild cardIds preserving order while updating `card.id` count to `clamped`
      const nextCardIds: string[] = [];
      let kept = 0;
      for (const id of prev.cardIds) {
        if (id === card.id) {
          if (kept < clamped) {
            nextCardIds.push(id);
            kept += 1;
          }
        } else {
          nextCardIds.push(id);
        }
      }
      while (kept < clamped) {
        nextCardIds.push(card.id);
        kept += 1;
      }

      const nextLoyalty = { ...prev.loyalty };
      let nextUsesZal = prev.usesZal;

      if (clamped > currentCount) {
        // Auto-bump Loyalty or Zal when adding copies
        if (card.faction === 'Zal') {
          nextUsesZal = true;
        } else {
          const req = card.loyaltyLevel ?? 0;
          if (req > nextLoyalty[card.faction]) {
            nextLoyalty[card.faction] = req;
          }
        }
      } else {
        // When removing copies, gently free auto-bumped Loyalty if remaining cards of that faction require less
        if (card.faction === 'Zal') {
          const anyZalLeft = nextCardIds.some(
            (id) => cardCatalog.get(id)?.faction === 'Zal'
          );
          if (!anyZalLeft) {
            nextUsesZal = false;
          }
        } else {
          const removedReq = card.loyaltyLevel ?? 0;
          const remainingOfFaction = nextCardIds
            .map((id) => cardCatalog.get(id))
            .filter((c): c is CardDefinition => Boolean(c && c.faction === card.faction));
          if (remainingOfFaction.length === 0) {
            nextLoyalty[card.faction] = 0;
          } else if (removedReq === nextLoyalty[card.faction]) {
            const maxRem = remainingOfFaction.reduce(
              (m, c) => Math.max(m, c.loyaltyLevel ?? 0),
              0
            );
            if (maxRem < nextLoyalty[card.faction]) {
              nextLoyalty[card.faction] = maxRem;
            }
          }
        }
      }

      return {
        ...prev,
        cardIds: nextCardIds,
        loyalty: nextLoyalty,
        leadingOrder: normalizeLeadingOrder(nextLoyalty, prev.leadingOrder),
        usesZal: nextUsesZal,
      };
    });
  };

  const adjustLoyaltyManual = (faction: NonZalFactionId, delta: number) => {
    mutateEditableDraft((prev) => {
      const current = prev.loyalty[faction] ?? 0;
      const totalWithout = NON_ZAL_FACTIONS.reduce(
        (sum, f) => sum + (f === faction ? 0 : prev.loyalty[f] ?? 0),
        0
      );
      const nextVal = Math.max(
        0,
        Math.min(MAX_LOYALTY_POINTS - totalWithout, current + delta)
      );
      if (nextVal === current) return prev;
      const nextLoyalty = { ...prev.loyalty, [faction]: nextVal };
      return {
        ...prev,
        loyalty: nextLoyalty,
        leadingOrder: normalizeLeadingOrder(nextLoyalty, prev.leadingOrder),
      };
    });
  };

  const handleSelectDeckFromPicker = (deckId: string) => {
    setConfirmingClear(false);
    const existingCustom = customDecks.find((d) => d.id === deckId);
    if (existingCustom) {
      setDraft(normalizeDeckList(existingCustom));
      setDirty(false);
      setStatusMessage(null);
      return;
    }
    const official = playtestDecks.find((d) => d.id === deckId);
    if (official) {
      setDraft({ ...official, leadingOrder: [...official.leadingOrder] });
      setDirty(false);
      setStatusMessage(null);
    }
  };

  const handleCloneOfficial = () => {
    const cloned = cloneOfficialAsCustom(draft);
    setDraft(cloned);
    setDirty(true);
    setStatusMessage(`Cloned "${draft.name}" as a custom draft. Edit freely and click Save Deck!`);
  };

  const handleCreateNewBlank = () => {
    const fresh = createBlankZeroLoyaltyDeck(customDecks.length);
    setDraft(fresh);
    setDirty(true);
    setConfirmingClear(false);
    setStatusMessage(
      'Started a new blank deck (0/4 Loyalty). Add any cards and Loyalty will update automatically!'
    );
  };

  const handleSave = (): DeckList => {
    const toSave = isOfficialPreview
      ? normalizeDeckList(cloneOfficialAsCustom(draft))
      : normalizeDeckList(draft);
    onSaveCustomDeck(toSave);
    setDraft(toSave);
    setDirty(false);
    setStatusMessage(`Saved "${toSave.name}" to My Decks.`);
    return toSave;
  };

  const handleAssignToSeat = (seat: PlayerId) => {
    if (isOfficialPreview) {
      onAssignDeckToMatch(seat, draft);
      return;
    }
    const saved = handleSave();
    onAssignDeckToMatch(seat, saved);
  };

  const handleDeleteCustom = () => {
    if (!isSavedCustom) return;
    const deletedName = draft.name;
    onDeleteCustomDeck(draft.id);
    const remaining = customDecks.filter((d) => d.id !== draft.id);
    if (remaining.length > 0) {
      setDraft(normalizeDeckList(remaining[0]));
      setDirty(false);
    } else if (playtestDecks.length > 0) {
      setDraft({ ...playtestDecks[0], leadingOrder: [...playtestDecks[0].leadingOrder] });
      setDirty(false);
    } else {
      setDraft(createBlankZeroLoyaltyDeck(0));
      setDirty(true);
    }
    setStatusMessage(`Deleted "${deletedName}".`);
  };

  const handleCopyShareableUrl = async () => {
    const url = buildShareableDeckUrl(draft, cardCatalog);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedFlag('url');
    } catch {
      setShareInput(url);
      setShowSharePanel(true);
    }
  };

  const handleCopyReadableText = async () => {
    const text = formatDeckAsReadableText(draft, cardCatalog);
    try {
      await navigator.clipboard.writeText(text);
      setCopiedFlag('text');
    } catch {
      setShareInput(text);
      setShowSharePanel(true);
    }
  };

  const handleCopyJson = async () => {
    const json = serializeDeckToJson(draft);
    try {
      await navigator.clipboard.writeText(json);
      setCopiedFlag('json');
    } catch {
      setShareInput(json);
      setShowSharePanel(true);
    }
  };

  const handleImportSharedDeck = () => {
    setShareError(null);
    const res = parseSharedDeckInput(shareInput, cardCatalog);
    if (res.error || !res.deck) {
      setShareError(res.error ?? 'Could not parse deck input.');
      return;
    }
    setDraft(res.deck);
    setDirty(true);
    setShareError(null);
    setShowSharePanel(false);
    setShareInput('');
    setStatusMessage(
      `Imported "${res.deck.name}" (${res.deck.cardIds.length}/40 cards). Click Save Deck to store it in My Decks.`
    );
  };

  const hasActiveAdvancedFilters =
    locationFilter !== 'ALL' ||
    typeFilter !== 'ALL' ||
    textlessOnly ||
    Boolean(costVal.trim() || atkVal.trim() || hpVal.trim() || spdVal.trim() || durVal.trim());

  const resetAdvancedFilters = () => {
    setLocationFilter('ALL');
    setTypeFilter('ALL');
    setTextlessOnly(false);
    setCostVal('');
    setAtkVal('');
    setHpVal('');
    setSpdVal('');
    setDurVal('');
  };

  // Filtered & sorted catalog (evaluates both Past and linked Future faces for Chronites!)
  const filteredCatalog = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();

    const matchesFace = (face: CardDefinition): boolean => {
      if (textlessOnly && Boolean(face.effects.trim())) return false;

      if (locationFilter !== 'ALL') {
        const reg = face.region.toLowerCase();
        if (locationFilter === 'FRONT_FUTURE' && reg !== 'front' && reg !== 'future') {
          return false;
        }
        if (locationFilter === 'BACK_PAST' && reg !== 'back' && reg !== 'past') {
          return false;
        }
        if (locationFilter === 'ANY' && reg !== 'any') {
          return false;
        }
      }

      if (typeFilter !== 'ALL') {
        const t = face.type.toLowerCase();
        if (typeFilter === 'HySpell' && !t.includes('hyspell')) return false;
        if (typeFilter === 'HyBuilding' && !t.includes('hybuilding')) return false;
        if (typeFilter === 'Minion' && !t.includes('minion')) return false;
        if (typeFilter === 'Building' && (!t.includes('building') || t.includes('hybuilding'))) {
          return false;
        }
        if (typeFilter === 'Spell' && (!t.includes('spell') || t.includes('hyspell'))) {
          return false;
        }
      }

      if (!matchesNumericStat(getCardNumericCost(face), costVal, costOp)) return false;
      if (!matchesNumericStat(face.atk, atkVal, atkOp)) return false;
      if (!matchesNumericStat(face.hp, hpVal, hpOp)) return false;
      if (!matchesNumericStat(face.spd ?? 0, spdVal, spdOp)) return false;
      if (!matchesNumericStat(face.dur, durVal, durOp)) return false;

      if (q) {
        const hay = `${face.name} ${face.id} ${face.cost} ${face.region} ${face.type} ${face.effects}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    };

    return eligibleCards
      .flatMap((card) => {
        if (factionFilter !== 'ALL' && card.faction !== factionFilter) return [];

        if (lrFilter !== 'ALL') {
          if (card.faction === 'Zal') return [];
          const req = card.loyaltyLevel ?? 0;
          const ok = lrMatchMode === 'exact' ? req === lrFilter : req <= lrFilter;
          if (!ok) return [];
        }

        if (onlyAddableCards) {
          const inDeck = (validation.copyCounts[card.id] ?? 0) > 0;
          if (!inDeck && !getCardAddEligibility(card).canAdd) return [];
        }

        const linkedFuture =
          card.faction === 'Chronites' && card.linkedCardId
            ? cardCatalog.get(card.linkedCardId) ?? null
            : null;

        const pastMatches = matchesFace(card);
        const futureMatches = linkedFuture ? matchesFace(linkedFuture) : false;
        if (!pastMatches && !futureMatches) return [];

        return [
          {
            card,
            linkedFace: linkedFuture,
            defaultFlipped: !pastMatches && futureMatches,
          },
        ];
      })
      .sort((a, b) => {
        if (sortBy === 'cost') {
          const diff = getCardNumericCost(a.card) - getCardNumericCost(b.card);
          if (diff !== 0) return diff;
        } else if (sortBy === 'loyalty') {
          const diff = (a.card.loyaltyLevel ?? 0) - (b.card.loyaltyLevel ?? 0);
          if (diff !== 0) return diff;
        } else if (sortBy === 'name') {
          const diff = a.card.name.localeCompare(b.card.name);
          if (diff !== 0) return diff;
        }
        return a.card.id.localeCompare(b.card.id);
      });
  }, [
    eligibleCards,
    cardCatalog,
    factionFilter,
    lrFilter,
    lrMatchMode,
    onlyAddableCards,
    validation.copyCounts,
    draft.loyalty,
    loyaltyInfo.totalPoints,
    textlessOnly,
    locationFilter,
    typeFilter,
    costVal,
    costOp,
    atkVal,
    atkOp,
    hpVal,
    hpOp,
    spdVal,
    spdOp,
    durVal,
    durOp,
    searchQuery,
    sortBy,
  ]);

  const groupedDeckEntries = useMemo(
    () =>
      Object.entries(validation.copyCounts)
        .map(([id, count]) => ({
          id,
          count,
          card: cardCatalog.get(id),
          linkedFace:
            cardCatalog.get(id)?.linkedCardId
              ? cardCatalog.get(cardCatalog.get(id)!.linkedCardId!) ?? null
              : null,
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
    [validation.copyCounts, cardCatalog]
  );

  // 4-Mode Deck Analysis Chart Data (Cost Curve, Card Types, Factions, Loyalty Levels)
  const analysisBars = useMemo(() => {
    const resolvedCards = draft.cardIds
      .map((id) => cardCatalog.get(id))
      .filter((c): c is CardDefinition => Boolean(c));

    const totalCost = resolvedCards.reduce((sum, c) => sum + getCardNumericCost(c), 0);
    const avgCost =
      resolvedCards.length > 0 ? (totalCost / resolvedCards.length).toFixed(2) : '0.00';

    let bars: Array<{ label: string; count: number; color?: string }> = [];

    if (analysisMode === 'curve') {
      const buckets = [0, 0, 0, 0, 0, 0, 0, 0];
      for (const c of resolvedCards) {
        const idx = Math.min(7, Math.max(0, getCardNumericCost(c)));
        buckets[idx] += 1;
      }
      bars = ['0', '1', '2', '3', '4', '5', '6', '7+'].map((label, i) => ({
        label,
        count: buckets[i],
      }));
    } else if (analysisMode === 'types') {
      let minion = 0;
      let spell = 0;
      let building = 0;
      let hybrid = 0;
      for (const c of resolvedCards) {
        const t = c.type.toLowerCase();
        if (t.includes('hy') || t.includes('all')) hybrid += 1;
        else if (t.includes('minion')) minion += 1;
        else if (t.includes('building')) building += 1;
        else spell += 1;
      }
      bars = [
        { label: 'Minion', count: minion },
        { label: 'Spell', count: spell },
        { label: 'Bldng', count: building },
        { label: 'Hybrid', count: hybrid },
      ];
    } else if (analysisMode === 'factions') {
      const shortNames: Array<{ faction: FactionId; label: string }> = [
        { faction: 'Kingdom', label: 'King' },
        { faction: 'Sorcerers', label: 'Sorc' },
        { faction: 'Machines', label: 'Mach' },
        { faction: 'Reanimators', label: 'Rean' },
        { faction: 'Arena', label: 'Aren' },
        { faction: 'Gene Hunters', label: 'Gene' },
        { faction: 'Chronites', label: 'Chro' },
        { faction: 'Zal', label: 'Zal' },
      ];
      bars = shortNames.map(({ faction, label }) => ({
        label,
        count: resolvedCards.filter((c) => c.faction === faction).length,
        color: FACTION_COLORS[faction],
      }));
    } else {
      const counts = [0, 0, 0, 0, 0];
      let zal = 0;
      for (const c of resolvedCards) {
        if (c.faction === 'Zal') {
          zal += 1;
        } else {
          const lr = Math.min(4, Math.max(0, c.loyaltyLevel ?? 0));
          counts[lr] += 1;
        }
      }
      bars = [
        { label: 'L0', count: counts[0] },
        { label: 'L1', count: counts[1] },
        { label: 'L2', count: counts[2] },
        { label: 'L3', count: counts[3] },
        { label: 'L4', count: counts[4] },
        { label: 'Zal', count: zal },
      ];
    }

    const maxCount = Math.max(1, ...bars.map((b) => b.count));
    return { bars, maxCount, avgCost };
  }, [draft.cardIds, cardCatalog, analysisMode]);

  const primarySeat: PlayerId = assignTargetHint ?? 'P1';
  const secondarySeat: PlayerId = primarySeat === 'P1' ? 'P2' : 'P1';

  return (
    <div className="mx-auto max-w-[1440px] px-4 sm:px-6 py-5 space-y-4">
      {/* ===================================================================
       * TOP DECK LIBRARY & ACTION TOOLBAR
       * ================================================================= */}
      <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5 min-w-0">
          <div className="space-y-0.5 mr-1">
            <h1 className="font-display text-lg font-bold text-[#F8FAFC] whitespace-nowrap">
              Deck Builder
            </h1>
            <p className="text-[11px] text-[#94A3B8]">
              {isOfficialPreview
                ? 'Viewing Official Playtest Deck — click Clone & Customize or edit any card to make it yours.'
                : 'Add cards freely (Loyalty auto-updates up to 4/4) or fine-tune Loyalty & notes on the right.'}
            </p>
          </div>

          <DeckSelectorPicker
            id="deck-builder-library-select"
            ariaLabel="Select deck from My Decks or Official Playtest Decks"
            dialogTitle="Open Saved or Official Playtest Deck"
            selectedDeckId={draft.id}
            playtestDecks={playtestDecks}
            customDecks={customDecks}
            activeFormat={activeFormat}
            cardCatalog={cardCatalog}
            onSelectDeckId={handleSelectDeckFromPicker}
            unsavedDraftLabel={
              !isSavedCustom && !isOfficialPreview ? `Unsaved Draft: ${draft.name}` : null
            }
            compact
          />

          <button
            type="button"
            onClick={handleCreateNewBlank}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs font-medium text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
            <span>New Blank Deck</span>
          </button>

          {isOfficialPreview ? (
            <button
              type="button"
              onClick={handleCloneOfficial}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#D97706]/70 bg-[#D97706]/15 px-3 py-2 text-xs font-semibold text-[#FDE68A] hover:bg-[#D97706]/25 cursor-pointer whitespace-nowrap"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Clone &amp; Customize</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={handleCloneOfficial}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs font-medium text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
            >
              <Copy className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Duplicate</span>
            </button>
          )}

          {isSavedCustom && (
            <button
              type="button"
              onClick={handleDeleteCustom}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-2 text-xs font-medium text-[#FCA5A5] hover:border-[#DC2626] cursor-pointer whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Delete</span>
            </button>
          )}
        </div>

        {/* Right Toolbar Actions: Import/Export, Save, Play */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setShareError(null);
              setShowSharePanel((prev) => !prev);
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs font-medium text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
          >
            <Upload className="h-3.5 w-3.5 text-[#38BDF8]" aria-hidden="true" />
            <span>Import / Export</span>
          </button>

          {!isOfficialPreview && (
            <button
              type="button"
              onClick={handleSave}
              className={`inline-flex items-center gap-1.5 rounded-md border px-3.5 py-2 text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                dirty || !isSavedCustom
                  ? 'border-[#D97706] bg-[#D97706]/20 text-[#FDE68A] hover:bg-[#D97706]/30'
                  : 'border-[#475569] bg-[#0F172A] text-[#CBD5E1] hover:border-[#64748B]'
              }`}
            >
              <Save className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
              <span>{dirty || !isSavedCustom ? 'Save Deck' : 'Saved'}</span>
            </button>
          )}

          <button
            type="button"
            disabled={!validation.valid}
            onClick={() => handleAssignToSeat(primarySeat)}
            title={
              !validation.valid
                ? 'Complete a legal 40-card deck to play'
                : `Use this deck for ${primarySeat === 'P1' ? 'Your Seat (P1)' : 'Seat P2'}`
            }
            className="inline-flex items-center gap-1.5 rounded-md bg-[#D97706] px-4 py-2 text-xs font-bold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer whitespace-nowrap"
          >
            <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
            <span>
              {primarySeat === 'P2' ? 'Set as Opponent Deck' : 'Play This Deck'}
            </span>
          </button>

          <button
            type="button"
            disabled={!validation.valid}
            onClick={() => handleAssignToSeat(secondarySeat)}
            className="rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-2 text-xs font-medium text-[#94A3B8] hover:border-[#64748B] hover:text-[#F8FAFC] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
          >
            {secondarySeat === 'P2' ? 'Set for Bot / P2' : 'Set for P1'}
          </button>
        </div>
      </section>

      {statusMessage && (
        <div
          role="status"
          className="rounded-lg border border-[#16A34A]/50 bg-[#16A34A]/10 px-4 py-2 text-xs text-[#86EFAC] flex items-center justify-between gap-2"
        >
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

      {/* Universal Import / Export Drawer (Shareable URL, Readable List, JSON) */}
      {showSharePanel && (
        <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-4 space-y-3">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-0.5">
              <h2 className="text-sm font-bold text-[#F8FAFC]">
                Import or Export Deck (URL · Code · Text List · JSON)
              </h2>
              <p className="text-xs text-[#94A3B8]">
                Compatible with shareable <code>?d=KG001:4,...</code> deck links (including{' '}
                <a
                  href={EXTERNAL_WEB_DECKBUILDER_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-[#38BDF8] underline hover:text-[#7DD3FC]"
                >
                  alexinoue.com/remnants/deck-builder/
                </a>
                ), readable <code>4x Card Name</code> lists, and
                full Deck JSON.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setShareInput(buildShareableDeckUrl(draft, cardCatalog))}
                className="rounded border border-[#334155] bg-[#0F172A] px-2.5 py-1 text-xs text-[#CBD5E1] hover:border-[#D97706] hover:text-[#F8FAFC] cursor-pointer"
              >
                Show Share URL
              </button>
              <button
                type="button"
                onClick={() => setShareInput(formatDeckAsReadableText(draft, cardCatalog))}
                className="rounded border border-[#334155] bg-[#0F172A] px-2.5 py-1 text-xs text-[#CBD5E1] hover:border-[#D97706] hover:text-[#F8FAFC] cursor-pointer"
              >
                Show Text List
              </button>
              <button
                type="button"
                onClick={() => setShareInput(serializeDeckToJson(draft))}
                className="rounded border border-[#334155] bg-[#0F172A] px-2.5 py-1 text-xs text-[#CBD5E1] hover:border-[#D97706] hover:text-[#F8FAFC] cursor-pointer"
              >
                Show Canon JSON
              </button>
              <button
                type="button"
                onClick={() => setShowSharePanel(false)}
                aria-label="Close import/export panel"
                className="rounded p-1 text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          <textarea
            rows={5}
            value={shareInput}
            onChange={(e) => setShareInput(e.target.value)}
            placeholder="Paste a shareable ?d=... URL, ID:qty code, 4x Card Name list, or Deck JSON here..."
            className="w-full rounded-md border border-[#334155] bg-[#0F172A] p-3 font-mono text-xs text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#D97706] focus:outline-none"
          />

          {shareError && <p className="text-xs text-[#FCA5A5]">{shareError}</p>}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void handleCopyReadableText()}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:border-[#64748B] cursor-pointer"
              >
                {copiedFlag === 'text' ? (
                  <Check className="h-3.5 w-3.5 text-[#4ADE80]" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copiedFlag === 'text' ? 'Text List Copied!' : 'Copy Text List'}</span>
              </button>

              <button
                type="button"
                onClick={() => void handleCopyJson()}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:border-[#64748B] cursor-pointer"
              >
                {copiedFlag === 'json' ? (
                  <Check className="h-3.5 w-3.5 text-[#4ADE80]" aria-hidden="true" />
                ) : (
                  <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                )}
                <span>{copiedFlag === 'json' ? 'JSON Copied!' : 'Copy JSON'}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const blob = new Blob([serializeDeckToJson(draft)], {
                    type: 'application/json',
                  });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement('a');
                  a.href = url;
                  a.download = `${draft.name.toLowerCase().replace(/[^a-z0-9]+/g, '-') || 'deck'}.json`;
                  a.click();
                  URL.revokeObjectURL(url);
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:border-[#64748B] cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Download JSON</span>
              </button>
            </div>

            <button
              type="button"
              disabled={!shareInput.trim()}
              onClick={handleImportSharedDeck}
              className="rounded-md bg-[#D97706] px-4 py-1.5 text-xs font-bold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 cursor-pointer"
            >
              Load Pasted Deck
            </button>
          </div>
        </section>
      )}

      {/* ===================================================================
       * MAIN 3-COLUMN DECKBUILDER WORKSPACE
       * Left (3): Filters & 4-View Analysis
       * Center (5): Visual Card Grid / Simple List Browser
       * Right (4): Your Deck (X/40), Loyalty + Rules Preview, List & Sharing
       * ================================================================= */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-start">
        {/* -----------------------------------------------------------------
         * 1. LEFT COLUMN: FILTERS & MULTI-VIEW DECK ANALYSIS
         * --------------------------------------------------------------- */}
        <aside className="lg:col-span-3 lg:sticky lg:top-[68px] space-y-4">
          {/* Filters Card */}
          <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-[#F8FAFC]">Filters</h2>
              <button
                type="button"
                onClick={() => setSimpleListView((prev) => !prev)}
                className="inline-flex items-center gap-1 rounded border border-[#334155] bg-[#0F172A] px-2 py-1 text-[11px] font-medium text-[#CBD5E1] hover:border-[#D97706] hover:text-[#F8FAFC] cursor-pointer"
              >
                {simpleListView ? (
                  <>
                    <Grid className="h-3 w-3 text-[#D97706]" aria-hidden="true" />
                    <span>Card Grid</span>
                  </>
                ) : (
                  <>
                    <List className="h-3 w-3 text-[#D97706]" aria-hidden="true" />
                    <span>Simple List</span>
                  </>
                )}
              </button>
            </div>

            {/* Search Text */}
            <div className="relative">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#64748B]"
                aria-hidden="true"
              />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search text, name, ID..."
                aria-label="Search cards"
                className="w-full rounded-md border border-[#334155] bg-[#0F172A] py-2 pl-8 pr-7 text-xs text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#D97706] focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                >
                  <X className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
              )}
            </div>

            {/* L0-Icon Faction Filter Pills + Faction Select */}
            <div
              role="group"
              aria-label="Quick filter cards by faction"
              className="flex flex-wrap items-center gap-1"
            >
              <button
                type="button"
                aria-pressed={factionFilter === 'ALL'}
                onClick={() => setFactionFilter('ALL')}
                className={`rounded border px-2 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                  factionFilter === 'ALL'
                    ? 'border-[#D97706] bg-[#263347] text-[#F8FAFC]'
                    : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569]'
                }`}
              >
                All
              </button>
              {visibleFactions.map((f) => {
                const active = factionFilter === f;
                const l0Icon = getCardLoyaltyCrestUrl(f, 0);
                return (
                  <button
                    key={`pill-${f}`}
                    type="button"
                    title={f}
                    aria-label={`Filter ${f}`}
                    aria-pressed={active}
                    onClick={() => setFactionFilter(f)}
                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                      active
                        ? 'border-[#D97706] bg-[#263347] text-[#F8FAFC]'
                        : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569]'
                    }`}
                  >
                    {l0Icon ? (
                      <img src={l0Icon} alt="" className="h-3.5 w-3.5 object-contain" />
                    ) : f === 'Zal' ? (
                      <span
                        aria-hidden="true"
                        className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-xs bg-[#F8FAFC] font-mono text-[9px] font-extrabold leading-none text-[#0F172A]"
                      >
                        Z
                      </span>
                    ) : null}
                    <span className="text-[10px]">
                      {f === 'Gene Hunters' ? 'GH' : f === 'Zal' ? 'Zal' : f.slice(0, 2).toUpperCase()}
                    </span>
                  </button>
                );
              })}
            </div>

            <select
              aria-label="Filter by faction"
              value={factionFilter}
              onChange={(e) => setFactionFilter(e.target.value as 'ALL' | FactionId)}
              className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
            >
              <option value="ALL">
                All Factions ({RELEASE_FORMATS[activeFormat]?.shortLabel ?? 'Active Pool'})
              </option>
              {visibleFactions.map((f) => (
                <option key={f} value={f}>
                  {f}
                </option>
              ))}
            </select>

            {/* Exact / Or Below + Loyalty Level */}
            <div className="grid grid-cols-5 gap-1.5">
              <select
                aria-label="Loyalty comparison mode"
                value={lrMatchMode}
                onChange={(e) => setLrMatchMode(e.target.value as 'or-below' | 'exact')}
                className="col-span-2 rounded-md border border-[#334155] bg-[#0F172A] px-2 py-2 text-xs text-[#CBD5E1] focus:border-[#D97706] focus:outline-none"
              >
                <option value="or-below">Or Below</option>
                <option value="exact">Exact</option>
              </select>
              <select
                aria-label="Filter by loyalty restriction"
                value={lrFilter}
                onChange={(e) => {
                  const v = e.target.value;
                  setLrFilter(v === 'ALL' ? 'ALL' : (Number(v) as 0 | 1 | 2 | 3 | 4));
                }}
                className="col-span-3 rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-2 text-xs text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
              >
                <option value="ALL">All Loyalty</option>
                <option value="0">L 0</option>
                <option value="1">L 1</option>
                <option value="2">L 2</option>
                <option value="3">L 3</option>
                <option value="4">L 4</option>
              </select>
            </div>

            {/* Sort + Addable Only */}
            <div className="space-y-2">
              <select
                aria-label="Sort cards"
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
                className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs text-[#CBD5E1] focus:border-[#D97706] focus:outline-none"
              >
                <option value="id">Sort: Card ID</option>
                <option value="cost">Sort: Cost</option>
                <option value="loyalty">Sort: Loyalty Tier</option>
                <option value="name">Sort: Name</option>
              </select>

              <label className="flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyAddableCards}
                  onChange={(e) => setOnlyAddableCards(e.target.checked)}
                  className="rounded border-[#475569] bg-[#0F172A] accent-[#D97706]"
                />
                <span>Hide cards exceeding 4-pt cap</span>
              </label>
            </div>

            {/* Collapsible Advanced Filters */}
            <div className="border-t border-[#334155]/80 pt-2.5 space-y-2.5">
              <button
                type="button"
                aria-expanded={showAdvancedFilters}
                onClick={() => setShowAdvancedFilters((prev) => !prev)}
                className="w-full flex items-center justify-between text-xs font-semibold text-[#CBD5E1] hover:text-[#F8FAFC] cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <SlidersHorizontal className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
                  <span>Advanced Filters</span>
                  {hasActiveAdvancedFilters && (
                    <span className="h-2 w-2 rounded-full bg-[#D97706]" aria-hidden="true" />
                  )}
                </span>
                {showAdvancedFilters ? (
                  <ChevronDown className="h-3.5 w-3.5 text-[#94A3B8]" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 text-[#94A3B8]" aria-hidden="true" />
                )}
              </button>

              {showAdvancedFilters && (
                <div className="space-y-2.5 pt-1 text-xs">
                  <div className="grid grid-cols-2 gap-1.5">
                    <select
                      aria-label="Filter by location"
                      value={locationFilter}
                      onChange={(e) => setLocationFilter(e.target.value as LocationFilter)}
                      className="rounded border border-[#334155] bg-[#0F172A] px-2 py-1.5 text-xs text-[#F8FAFC]"
                    >
                      <option value="ALL">All Locations</option>
                      <option value="FRONT_FUTURE">Front / Future</option>
                      <option value="BACK_PAST">Back / Past</option>
                      <option value="ANY">Any Row</option>
                    </select>

                    <select
                      aria-label="Filter by detailed card type"
                      value={typeFilter}
                      onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}
                      className="rounded border border-[#334155] bg-[#0F172A] px-2 py-1.5 text-xs text-[#F8FAFC]"
                    >
                      <option value="ALL">All Types</option>
                      <option value="Minion">Minion</option>
                      <option value="Building">Building</option>
                      <option value="Spell">Spell</option>
                      <option value="HySpell">HySpell</option>
                      <option value="HyBuilding">HyBuilding</option>
                    </select>
                  </div>

                  <label className="flex items-center gap-2 text-xs text-[#CBD5E1] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={textlessOnly}
                      onChange={(e) => setTextlessOnly(e.target.checked)}
                      className="rounded border-[#475569] bg-[#0F172A] accent-[#D97706]"
                    />
                    <span>Textless Only</span>
                  </label>

                  {(
                    [
                      { label: 'Cost', op: costOp, setOp: setCostOp, val: costVal, setVal: setCostVal },
                      { label: 'ATK', op: atkOp, setOp: setAtkOp, val: atkVal, setVal: setAtkVal },
                      { label: 'HP', op: hpOp, setOp: setHpOp, val: hpVal, setVal: setHpVal },
                      { label: 'SPD', op: spdOp, setOp: setSpdOp, val: spdVal, setVal: setSpdVal },
                      { label: 'DUR', op: durOp, setOp: setDurOp, val: durVal, setVal: setDurVal },
                    ] as const
                  ).map((stat) => (
                    <div key={stat.label} className="grid grid-cols-12 gap-1 items-center">
                      <span
                        className={`col-span-3 font-mono text-[11px] ${
                          stat.label === 'SPD'
                            ? 'text-[#FBBF24] font-semibold'
                            : stat.label === 'DUR'
                              ? 'text-[#38BDF8] font-semibold'
                              : 'text-[#94A3B8]'
                        }`}
                      >
                        {stat.label}
                      </span>
                      <select
                        aria-label={`${stat.label} operator`}
                        value={stat.op}
                        onChange={(e) => stat.setOp(e.target.value as ComparisonOp)}
                        className="col-span-5 rounded border border-[#334155] bg-[#0F172A] px-1.5 py-1 text-[11px] text-[#CBD5E1]"
                      >
                        <option value="exact">Exact</option>
                        <option value="at-least">At Least</option>
                        <option value="at-most">At Most</option>
                      </select>
                      <input
                        type="number"
                        aria-label={`${stat.label} value`}
                        value={stat.val}
                        onChange={(e) => stat.setVal(e.target.value)}
                        placeholder="Val"
                        className="col-span-4 rounded border border-[#334155] bg-[#0F172A] px-2 py-1 font-mono text-[11px] text-[#F8FAFC] placeholder:text-[#64748B]"
                      />
                    </div>
                  ))}

                  {hasActiveAdvancedFilters && (
                    <button
                      type="button"
                      onClick={resetAdvancedFilters}
                      className="w-full rounded border border-[#334155] bg-[#0F172A] py-1 text-[11px] text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                    >
                      Reset Advanced Filters
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>

          {/* 4-View Deck Analysis Card */}
          <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-xs font-bold uppercase tracking-wider text-[#CBD5E1] flex items-center gap-1.5">
                <BarChart3 className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
                <span>Deck Analysis</span>
              </h2>
              <span className="font-mono text-[11px] text-[#94A3B8]">
                Avg {analysisBars.avgCost}
              </span>
            </div>

            <select
              aria-label="Deck analysis chart mode"
              value={analysisMode}
              onChange={(e) => setAnalysisMode(e.target.value as AnalysisMode)}
              className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1.5 text-xs text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
            >
              <option value="curve">Average Cost Curve</option>
              <option value="types">Card Types</option>
              <option value="factions">Factions</option>
              <option value="loyalty">Loyalty Levels</option>
            </select>

            <div
              className="grid gap-1.5 items-end pt-2"
              style={{
                gridTemplateColumns: `repeat(${analysisBars.bars.length}, minmax(0, 1fr))`,
              }}
            >
              {analysisBars.bars.map((bar) => {
                const heightPct = Math.round((bar.count / analysisBars.maxCount) * 100);
                return (
                  <div key={bar.label} className="space-y-1 text-center">
                    <p className="font-mono text-[10px] tabular-nums font-semibold text-[#E2E8F0]">
                      {bar.count}
                    </p>
                    <div className="h-16 flex items-end justify-center rounded-xs bg-[#0F172A]/60 px-0.5">
                      <div
                        className="w-full rounded-t transition-all"
                        style={{
                          height: `${bar.count > 0 ? Math.max(14, heightPct) : 4}%`,
                          backgroundColor:
                            bar.count > 0 ? bar.color ?? '#D97706' : '#334155',
                        }}
                      />
                    </div>
                    <p className="font-mono text-[9px] text-[#94A3B8] truncate">{bar.label}</p>
                  </div>
                );
              })}
            </div>
          </section>
        </aside>

        {/* -----------------------------------------------------------------
         * 2. CENTER COLUMN: VISUAL CARD GRID / SIMPLE LIST BROWSER
         * --------------------------------------------------------------- */}
        <section className="lg:col-span-5 space-y-2.5">
          <div className="flex items-center justify-between text-xs text-[#94A3B8] px-1">
            <span>
              Showing{' '}
              <strong className="font-mono tabular-nums text-[#F8FAFC]">
                {filteredCatalog.length}
              </strong>{' '}
              cards
            </span>
            <span className="font-mono text-[11px]">Click card art to zoom · Max 4×</span>
          </div>

          {filteredCatalog.length === 0 ? (
            <div className="rounded-xl border border-[#334155] bg-[#1E293B] p-10 text-center space-y-2">
              <p className="text-sm font-semibold text-[#F8FAFC]">
                No cards match your current filters.
              </p>
              <p className="text-xs text-[#94A3B8]">
                Clear your search query or reset filters on the left to see more cards.
              </p>
              {(searchQuery || hasActiveAdvancedFilters || factionFilter !== 'ALL' || lrFilter !== 'ALL') && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setFactionFilter('ALL');
                    setLrFilter('ALL');
                    setOnlyAddableCards(false);
                    resetAdvancedFilters();
                  }}
                  className="mt-2 rounded-md border border-[#D97706]/60 bg-[#D97706]/15 px-3 py-1.5 text-xs font-semibold text-[#FDE68A] hover:bg-[#D97706]/25 cursor-pointer"
                >
                  Clear All Filters
                </button>
              )}
            </div>
          ) : (
            <div
              className={
                simpleListView
                  ? 'max-h-[calc(100vh-155px)] overflow-y-auto space-y-2 pr-1'
                  : 'max-h-[calc(100vh-155px)] overflow-y-auto grid grid-cols-2 xl:grid-cols-3 gap-2.5 pr-1'
              }
            >
              {filteredCatalog.map(({ card, linkedFace, defaultFlipped }) => {
                const count = validation.copyCounts[card.id] ?? 0;
                const elig = getCardAddEligibility(card);
                return (
                  <CatalogCardTile
                    key={card.id}
                    card={card}
                    linkedFace={linkedFace}
                    defaultFlipped={defaultFlipped}
                    simpleListView={simpleListView}
                    deckControls={{
                      count,
                      maxCopies: MAX_COPIES_PER_CARD,
                      canAdd: elig.canAdd,
                      disabledReason: elig.reason,
                      onSetCount: (next) => handleSetCardCount(card, next),
                    }}
                  />
                );
              })}
            </div>
          )}
        </section>

        {/* -----------------------------------------------------------------
         * 3. RIGHT COLUMN: YOUR DECK (X/40), LOYALTY & FACTION RULES, LIST
         * --------------------------------------------------------------- */}
        <aside className="lg:col-span-4 lg:sticky lg:top-[68px] rounded-xl border border-[#334155] bg-[#1E293B] p-4 space-y-3.5">
          {/* Deck Header & Name */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-bold text-[#F8FAFC]">
                  Your Deck ({validation.cardCount}/{validation.targetSize})
                </h2>
                {isOfficialPreview && (
                  <span className="rounded-full border border-[#38BDF8]/50 bg-[#0C4A6E]/50 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#BAE6FD]">
                    Official
                  </span>
                )}
              </div>

              <span className="inline-flex items-center gap-1 font-mono text-xs tabular-nums font-semibold">
                {validation.valid ? (
                  <span className="inline-flex items-center gap-1 text-[#4ADE80]">
                    <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Legal</span>
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-[#FCA5A5]">
                    <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>
                      {validation.errors.length} Issue{validation.errors.length > 1 ? 's' : ''}
                    </span>
                  </span>
                )}
              </span>
            </div>

            <input
              type="text"
              aria-label="Deck name"
              value={draft.name}
              onChange={(e) =>
                mutateEditableDraft((prev) => ({ ...prev, name: e.target.value }))
              }
              className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-sm font-semibold text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
            />

            {/* Official Archetype Guide OR Editable Custom Deck Notes */}
            {isOfficialPreview && officialSource ? (
              <div className="rounded-md border border-[#38BDF8]/40 bg-[#0F172A] p-2.5 space-y-1 text-xs">
                <p className="font-mono text-[10px] font-semibold uppercase tracking-wider text-[#7DD3FC]">
                  How to Play &amp; Key Cards
                </p>
                <p className="text-[#CBD5E1] leading-relaxed">
                  {formatPlayerDeckDescription(officialSource, cardCatalog)}
                </p>
              </div>
            ) : (
              <div>
                <button
                  type="button"
                  onClick={() => setShowNotesEditor((prev) => !prev)}
                  className="text-[11px] font-medium text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                >
                  {showNotesEditor
                    ? 'Hide Strategy Notes'
                    : draft.description?.trim()
                      ? `Notes: ${draft.description.slice(0, 48)}${draft.description.length > 48 ? '…' : ''}`
                      : '+ Add Strategy / Deck Notes'}
                </button>
                {showNotesEditor && (
                  <textarea
                    rows={2}
                    value={draft.description ?? ''}
                    onChange={(e) =>
                      mutateEditableDraft((prev) => ({
                        ...prev,
                        description: e.target.value,
                      }))
                    }
                    placeholder="Optional notes, mulligan tips, or key synergies..."
                    className="mt-1.5 w-full rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1.5 text-xs text-[#E2E8F0] placeholder:text-[#64748B] focus:border-[#D97706] focus:outline-none"
                  />
                )}
              </div>
            )}
          </div>

          {/* Loyalty Summary + Live Unlocked Faction Rules + Manual Override */}
          <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-3 space-y-2.5 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#F8FAFC]">
                Loyalty Points: {loyaltyInfo.totalPoints} / {MAX_LOYALTY_POINTS}
              </span>
              <button
                type="button"
                onClick={() => setShowManualLoyalty((prev) => !prev)}
                className="text-[11px] font-medium text-[#D97706] hover:text-[#F59E0B] hover:underline cursor-pointer"
              >
                {showManualLoyalty ? 'Done' : 'Fine-Tune Loyalty'}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {orderedFactions.length > 0 ? (
                orderedFactions.map((f, idx) => (
                  <span
                    key={f}
                    style={{ borderColor: `${FACTION_COLORS[f]}88` }}
                    className="inline-flex items-center gap-1 rounded border bg-[#1E293B] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#F8FAFC]"
                  >
                    <span
                      aria-hidden="true"
                      className="h-2 w-2 rounded-full"
                      style={{ backgroundColor: FACTION_COLORS[f] }}
                    />
                    <span>
                      {f} L{draft.loyalty[f]}
                      {idx === 0 && orderedFactions.length > 1 ? ' ★' : ''}
                    </span>
                  </span>
                ))
              ) : (
                <span className="text-[#94A3B8]">
                  {draft.usesZal ? 'Mono-Zal (0 Loyalty declared)' : 'None declared yet'}
                </span>
              )}

              {draft.usesZal && (
                <span className="rounded border border-[#64748B]/70 bg-[#1E293B] px-2 py-0.5 font-mono text-[11px] text-[#E2E8F0]">
                  Zal (Tax T={loyaltyInfo.zalTax})
                </span>
              )}
            </div>

            {hasLeadingTie && (
              <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                <span>
                  Leading Faction: <strong className="text-[#F8FAFC]">{leadingFaction}</strong>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    mutateEditableDraft((prev) => ({
                      ...prev,
                      leadingOrder: [
                        orderedFactions[1],
                        orderedFactions[0],
                        ...orderedFactions.slice(2),
                      ],
                    }))
                  }
                  className="text-[#D97706] hover:underline cursor-pointer"
                >
                  Swap Lead
                </button>
              </div>
            )}

            {/* Collapsible Manual 4-Point Override */}
            {showManualLoyalty && (
              <div className="space-y-2 border-t border-[#334155] pt-2.5">
                <div className="grid grid-cols-2 gap-1.5">
                  {visibleNonZalFactions.map((faction) => {
                    const lvl = draft.loyalty[faction] ?? 0;
                    const canInc =
                      loyaltyInfo.totalPoints < MAX_LOYALTY_POINTS &&
                      lvl < MAX_LOYALTY_POINTS;
                    return (
                      <div
                        key={faction}
                        className="flex items-center justify-between gap-1 rounded border border-[#334155] bg-[#1E293B]/70 px-2 py-1"
                      >
                        <span
                          className="truncate text-[11px] font-medium"
                          style={{ color: lvl > 0 ? FACTION_COLORS[faction] : '#94A3B8' }}
                        >
                          {faction}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={lvl <= 0}
                            onClick={() => adjustLoyaltyManual(faction, -1)}
                            aria-label={`Decrease ${faction} loyalty`}
                            className="h-5 w-5 rounded border border-[#334155] bg-[#0F172A] font-mono text-[#CBD5E1] disabled:opacity-30 cursor-pointer"
                          >
                            −
                          </button>
                          <span className="w-5 text-center font-mono text-[11px] font-semibold text-[#F8FAFC]">
                            L{lvl}
                          </span>
                          <button
                            type="button"
                            disabled={!canInc}
                            onClick={() => adjustLoyaltyManual(faction, 1)}
                            aria-label={`Increase ${faction} loyalty`}
                            className="h-5 w-5 rounded border border-[#334155] bg-[#0F172A] font-mono text-[#CBD5E1] disabled:opacity-30 cursor-pointer"
                          >
                            +
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {allowedFactionSet.has('Zal') && (
                  <label className="flex items-center justify-between gap-2 pt-1 text-[11px] text-[#CBD5E1] cursor-pointer">
                    <span className="inline-flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={draft.usesZal}
                        onChange={(e) =>
                          mutateEditableDraft((prev) => ({
                            ...prev,
                            usesZal: e.target.checked,
                          }))
                        }
                        className="rounded border-[#475569] bg-[#0F172A] accent-[#D97706]"
                      />
                      <span>Declare Zal (Tax T={loyaltyInfo.zalTax})</span>
                    </span>
                  </label>
                )}
              </div>
            )}

            {/* Collapsible Unlocked Faction Rules Summary + Codex Deep-Links */}
            <div className="border-t border-[#334155]/80 pt-2">
              <button
                type="button"
                aria-expanded={showUnlockedRules}
                onClick={() => setShowUnlockedRules((prev) => !prev)}
                className="w-full flex items-center justify-between text-[11px] font-medium text-[#CBD5E1] hover:text-[#F8FAFC] cursor-pointer"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles className="h-3 w-3 text-[#D97706]" aria-hidden="true" />
                  <span>
                    Unlocked Faction Rules ({factionRulesPreview.unlocked.length}) · Draw{' '}
                    {factionRulesPreview.openingHandSize} · Limit{' '}
                    {factionRulesPreview.handLimit}
                  </span>
                </span>
                {showUnlockedRules ? (
                  <ChevronDown className="h-3.5 w-3.5 text-[#94A3B8]" aria-hidden="true" />
                ) : (
                  <ChevronRight className="h-3.5 w-3.5 text-[#94A3B8]" aria-hidden="true" />
                )}
              </button>

              {showUnlockedRules && (
                <div className="mt-2 space-y-2">
                  <p className="font-mono text-[10px] text-[#94A3B8]">
                    Rows: {factionRulesPreview.topology.frontLabel} /{' '}
                    {factionRulesPreview.topology.backLabel}
                    {factionRulesPreview.topology.arenaFrontCap
                      ? ` · Arena Front Cap ${factionRulesPreview.topology.arenaFrontCap}`
                      : ''}
                  </p>

                  {factionRulesPreview.unlocked.length === 0 ? (
                    <p className="text-[11px] text-[#64748B]">
                      Add cards or declare Loyalty to see unlocked L0–L4 Faction Rules.
                    </p>
                  ) : (
                    <ul className="max-h-40 overflow-y-auto space-y-1 pr-0.5">
                      {factionRulesPreview.unlocked.map((rule) => (
                        <li
                          key={rule.id}
                          title={rule.description}
                          className="rounded border border-[#334155]/80 bg-[#1E293B]/70 px-2 py-1 text-[11px]"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="font-semibold text-[#F8FAFC] truncate">
                              {rule.title}
                            </span>
                            <span
                              className="font-mono text-[10px] shrink-0"
                              style={{ color: FACTION_COLORS[rule.faction] }}
                            >
                              {rule.timing}
                            </span>
                          </div>
                          <p className="text-[10px] text-[#94A3B8] leading-snug">
                            {rule.description}
                          </p>
                        </li>
                      ))}
                    </ul>
                  )}

                  {onOpenCodexFaction && (orderedFactions.length > 0 || draft.usesZal) && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                      {orderedFactions.map((f) => (
                        <button
                          key={f}
                          type="button"
                          onClick={() => onOpenCodexFaction(f)}
                          className="inline-flex items-center gap-1 rounded border border-[#334155] bg-[#1E293B] px-2 py-0.5 text-[10px] font-medium text-[#BAE6FD] hover:border-[#38BDF8] cursor-pointer"
                        >
                          <BookOpen className="h-2.5 w-2.5" aria-hidden="true" />
                          <span>{f} in Codex</span>
                        </button>
                      ))}
                      {draft.usesZal && (
                        <button
                          type="button"
                          onClick={() => onOpenCodexFaction('Zal')}
                          className="inline-flex items-center gap-1 rounded border border-[#334155] bg-[#1E293B] px-2 py-0.5 text-[10px] font-medium text-[#BAE6FD] hover:border-[#38BDF8] cursor-pointer"
                        >
                          <BookOpen className="h-2.5 w-2.5" aria-hidden="true" />
                          <span>Zal in Codex</span>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Validation Errors / Warnings */}
          {validation.errors.length > 0 && (
            <ul className="space-y-1 rounded-md border border-[#DC2626]/60 bg-[#DC2626]/10 p-2.5 text-[11px] text-[#FCA5A5]">
              {validation.errors.map((err) => (
                <li key={err}>{err}</li>
              ))}
            </ul>
          )}

          {validation.warnings.length > 0 && (
            <ul className="space-y-1 rounded-md border border-[#D97706]/50 bg-[#D97706]/10 p-2.5 text-[11px] text-[#FDE68A]">
              {validation.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          )}

          {/* Active Decklist (with Click-to-Jump in Catalog!) */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-[#94A3B8]">
              <span className="font-medium text-[#CBD5E1]">
                Cards ({groupedDeckEntries.length} unique)
              </span>
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="text-[11px] text-[#D97706] hover:underline cursor-pointer"
                >
                  Clear filter &ldquo;{searchQuery}&rdquo;
                </button>
              )}
            </div>

            {groupedDeckEntries.length === 0 ? (
              <p className="rounded-lg border border-dashed border-[#334155] bg-[#0F172A]/70 p-5 text-center text-xs text-[#64748B]">
                Your deck is empty. Click <strong>+1</strong> or <strong>Max</strong> on cards in
                the center grid to build!
              </p>
            ) : (
              <div className="max-h-[320px] overflow-y-auto divide-y divide-[#334155]/60 rounded-lg border border-[#334155] bg-[#0F172A]">
                {groupedDeckEntries.map(({ id, count, card }) => {
                  const isVoid = validation.voidCardIds.includes(id);
                  const cardName = card?.name ?? id;
                  const isJumped =
                    searchQuery.trim().toLowerCase() === cardName.toLowerCase();
                  return (
                    <div
                      key={id}
                      className={`px-2.5 py-1.5 flex items-center justify-between gap-2 text-xs ${
                        isVoid
                          ? 'bg-[#DC2626]/15'
                          : isJumped
                            ? 'bg-[#D97706]/15'
                            : 'hover:bg-[#1E293B]/60'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono tabular-nums font-bold text-[#D97706] shrink-0">
                            {count}×
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setSearchQuery(isJumped ? '' : cardName)
                            }
                            title="Click to jump to this card in the browser"
                            className="truncate text-left font-medium text-[#F8FAFC] hover:text-[#FDE68A] hover:underline cursor-pointer"
                          >
                            {cardName}
                          </button>
                        </div>
                        <div className="font-mono text-[10px] text-[#94A3B8] flex items-center gap-1.5">
                          <span>{id}</span>
                          <span>·</span>
                          <span
                            style={{
                              color: card ? FACTION_COLORS[card.faction] : '#94A3B8',
                            }}
                          >
                            {card?.faction === 'Zal'
                              ? 'Zal'
                              : `${card?.faction ?? ''} L${card?.loyaltyLevel ?? 0}`}
                          </span>
                          <span>·</span>
                          <span>{card?.cost || '0'}</span>
                          {isVoid && (
                            <span className="text-[#FCA5A5] font-semibold">· Loyalty Mismatch</span>
                          )}
                        </div>
                      </div>

                      {card && (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleSetCardCount(card, count - 1)}
                            aria-label={`Remove 1 ${cardName}`}
                            className="flex h-6 w-6 items-center justify-center rounded border border-[#334155] bg-[#1E293B] text-[#CBD5E1] hover:border-[#64748B] cursor-pointer"
                          >
                            −
                          </button>
                          <button
                            type="button"
                            disabled={count >= MAX_COPIES_PER_CARD}
                            onClick={() => handleSetCardCount(card, count + 1)}
                            aria-label={`Add 1 ${cardName}`}
                            className="flex h-6 w-6 items-center justify-center rounded border border-[#334155] bg-[#1E293B] text-[#CBD5E1] hover:border-[#64748B] disabled:opacity-30 cursor-pointer"
                          >
                            +
                          </button>
                          <button
                            type="button"
                            onClick={() => handleSetCardCount(card, 0)}
                            aria-label={`Remove all ${cardName}`}
                            className="flex h-6 w-6 items-center justify-center rounded text-[#64748B] hover:text-[#FCA5A5] cursor-pointer"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden="true" />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Bottom Deck Actions: Review Visual Deck · Copy Shareable URL · Clear Deck */}
          <div className="space-y-2 border-t border-[#334155]/80 pt-3">
            <button
              type="button"
              disabled={groupedDeckEntries.length === 0}
              onClick={() => setVisualReviewOpen(true)}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg border border-[#16A34A]/60 bg-[#14532D]/45 px-3.5 py-2 text-xs font-bold text-[#86EFAC] hover:bg-[#16A34A]/30 disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
            >
              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Review Visual Deck</span>
            </button>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                disabled={groupedDeckEntries.length === 0}
                onClick={() => void handleCopyShareableUrl()}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#475569] bg-[#0F172A] px-3 py-2 text-xs font-semibold text-[#E2E8F0] hover:border-[#D97706] hover:text-[#FDE68A] disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                {copiedFlag === 'url' ? (
                  <>
                    <Check className="h-3.5 w-3.5 text-[#4ADE80]" aria-hidden="true" />
                    <span>URL Copied!</span>
                  </>
                ) : (
                  <>
                    <Link2 className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
                    <span>Copy Share URL</span>
                  </>
                )}
              </button>

              {confirmingClear ? (
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => {
                      mutateEditableDraft((prev) => ({
                        ...prev,
                        cardIds: [],
                        loyalty: createEmptyLoyalty(),
                        leadingOrder: [],
                        usesZal: false,
                      }));
                      setConfirmingClear(false);
                    }}
                    className="rounded-lg bg-[#DC2626] px-2 py-2 text-xs font-bold text-white hover:bg-[#EF4444] cursor-pointer"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingClear(false)}
                    className="rounded-lg border border-[#334155] bg-[#0F172A] px-2 py-2 text-xs text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={draft.cardIds.length === 0}
                  onClick={() => setConfirmingClear(true)}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-[#DC2626]/50 bg-[#450A0A]/40 px-3 py-2 text-xs font-semibold text-[#FCA5A5] hover:bg-[#DC2626]/25 disabled:opacity-35 disabled:cursor-not-allowed transition-colors cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Clear Deck</span>
                </button>
              )}
            </div>
          </div>
        </aside>
      </div>

      {/* ===================================================================
       * REVIEW VISUAL DECK MODAL (Full Card Art Grid with Copy Badges)
       * ================================================================= */}
      {visualReviewOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={`Visual Deck Review: ${draft.name}`}
          onClick={() => setVisualReviewOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4 backdrop-blur-xs overflow-y-auto"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="my-auto w-full max-w-6xl max-h-[92vh] flex flex-col rounded-2xl border border-[#475569] bg-[#0F172A] shadow-2xl overflow-hidden"
          >
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#334155] bg-[#1E293B] px-5 py-3.5">
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-bold text-[#F8FAFC]">{draft.name}</h2>
                  <span className="rounded border border-[#475569] bg-[#0F172A] px-2 py-0.5 font-mono text-xs font-semibold text-[#E2E8F0]">
                    {validation.cardCount}/{validation.targetSize} Cards
                  </span>
                </div>
                <p className="font-mono text-xs text-[#94A3B8]">
                  {orderedFactions.length > 0
                    ? orderedFactions.map((f) => `${f} L${draft.loyalty[f]}`).join(' · ')
                    : '0 Loyalty'}
                  {draft.usesZal ? ` · Zal (Tax T=${loyaltyInfo.zalTax})` : ''}
                  {` · Avg Cost ${analysisBars.avgCost}`}
                </p>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyShareableUrl()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#D97706]/60 bg-[#D97706]/15 px-3 py-1.5 text-xs font-semibold text-[#FDE68A] hover:bg-[#D97706]/25 cursor-pointer"
                >
                  {copiedFlag === 'url' ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-[#4ADE80]" aria-hidden="true" />
                      <span>URL Copied!</span>
                    </>
                  ) : (
                    <>
                      <Link2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Copy Shareable URL</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setVisualReviewOpen(false)}
                  className="inline-flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs font-semibold text-[#CBD5E1] hover:text-[#F8FAFC] cursor-pointer"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                  <span>Close</span>
                </button>
              </div>
            </div>

            <div className="overflow-y-auto p-5">
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
                {groupedDeckEntries.map(({ id, count, card, linkedFace }) =>
                  card ? (
                    <CatalogCardTile
                      key={id}
                      card={card}
                      linkedFace={linkedFace}
                      badgeCount={count}
                    />
                  ) : null
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
