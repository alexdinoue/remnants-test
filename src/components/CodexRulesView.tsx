import { useEffect, useMemo, useState } from 'react';
import {
  BookOpen,
  Compass,
  Grid,
  HelpCircle,
  Layers,
  List,
  Search,
  Shield,
  Sparkles,
  Swords,
} from 'lucide-react';
import { extractWelcomeOverview, type RemnantsDataset } from '../data/tabs';
import {
  RELEASE_FORMATS,
  filterCardsByFormat,
  getAllowedFactionsForFormat,
  getDeckEligibleCards,
} from '../engine/decks';
import { ALL_FACTIONS, FACTION_COLORS } from '../engine/factions';
import type {
  CardDefinition,
  FactionId,
  NonZalFactionId,
  ReleaseFormatId,
} from '../engine/types';
import { getCardLoyaltyCrestUrl } from './cardVisualConfig';
import { CatalogCardTile } from './CatalogCardTile';
import { FormattedEffectText } from './FormattedEffectText';
import { WAVE_1_FACTION_DOSSIERS, WAVE_1_WORLD_LORE } from './releaseConfig';

export type CodexSection = 'factions' | 'lore' | 'rulebook' | 'glossary' | 'cards';

interface CodexRulesViewProps {
  dataset: RemnantsDataset;
  activeFormat?: ReleaseFormatId;
  initialSection?: CodexSection;
  initialFaction?: FactionId;
  onStartFactionDeck?: (faction: NonZalFactionId) => void;
}

type RulebookTopic = 'overview' | 'flow' | 'replies' | 'modes';
type CardPoolView = 'playable' | 'rules' | 'backs';

interface ParsedFactionRuleLine {
  tierBadge: string;
  minTier: number;
  text: string;
}

function parseFactionRuleLines(rawEffects: string): ParsedFactionRuleLine[] {
  return rawEffects
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = /^\[L(\d+)\]\s*(.+)$/i.exec(line);
      if (match) {
        const tier = parseInt(match[1], 10);
        return {
          tierBadge: `L${tier}`,
          minTier: tier,
          text: match[2].trim(),
        };
      }
      return {
        tierBadge: 'Base (L0)',
        minTier: 0,
        text: line,
      };
    });
}

function parseFactionKeywordLines(
  rawEffects: string
): Array<{ term: string; definition: string }> {
  return rawEffects
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const tabOrMultiSpace = /^([^\t]+?)(?:\t+|\s{2,})(.+)$/.exec(line);
      if (tabOrMultiSpace) {
        return {
          term: tabOrMultiSpace[1].trim(),
          definition: tabOrMultiSpace[2].trim(),
        };
      }
      const colonIdx = line.indexOf(':');
      if (colonIdx > 0 && colonIdx < 32) {
        return {
          term: line.slice(0, colonIdx).trim(),
          definition: line.slice(colonIdx + 1).trim(),
        };
      }
      return { term: 'Rule', definition: line };
    });
}

export function CodexRulesView({
  dataset,
  activeFormat = 'full',
  initialSection = 'factions',
  initialFaction = 'Kingdom',
  onStartFactionDeck,
}: CodexRulesViewProps) {
  const [section, setSection] = useState<CodexSection>(initialSection);
  const [selectedFaction, setSelectedFaction] = useState<FactionId>(initialFaction);
  const [rulebookTopic, setRulebookTopic] = useState<RulebookTopic>('overview');

  const allowedFactionSet = useMemo(
    () => getAllowedFactionsForFormat(activeFormat),
    [activeFormat]
  );
  const visibleFactions = useMemo(
    () => ALL_FACTIONS.filter((f) => allowedFactionSet.has(f)),
    [allowedFactionSet]
  );

  // Glossary filter
  const [glossaryQuery, setGlossaryQuery] = useState('');

  // Card Codex filters
  const [cardPool, setCardPool] = useState<CardPoolView>('playable');
  const [cardSearch, setCardSearch] = useState('');
  const [cardFaction, setCardFaction] = useState<'ALL' | FactionId>('ALL');
  const [cardLoyaltyMode, setCardLoyaltyMode] = useState<'exact' | 'or-below'>('or-below');
  const [cardLoyalty, setCardLoyalty] = useState<'ALL' | 0 | 1 | 2 | 3 | 4>('ALL');
  const [cardType, setCardType] = useState<'ALL' | 'Minion' | 'Building' | 'Spell'>('ALL');
  const [simpleListView, setSimpleListView] = useState(false);

  useEffect(() => {
    setSection(initialSection);
  }, [initialSection]);

  useEffect(() => {
    setSelectedFaction(initialFaction);
  }, [initialFaction]);

  useEffect(() => {
    if (!allowedFactionSet.has(selectedFaction)) {
      setSelectedFaction(visibleFactions[0] ?? 'Kingdom');
    }
    if (cardFaction !== 'ALL' && !allowedFactionSet.has(cardFaction)) {
      setCardFaction('ALL');
    }
  }, [allowedFactionSet, selectedFaction, cardFaction, visibleFactions]);

  const cardCatalog = useMemo(
    () => new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c])),
    [dataset.cards]
  );

  const welcome = useMemo(() => extractWelcomeOverview(dataset), [dataset]);

  // Parse Faction Briefs & Faction Systems from canonical internal tabs
  const factionBriefMap = useMemo(() => {
    const map = new Map<
      string,
      { identity: string; strategy: string; notes: string }
    >();
    for (const row of dataset.tabs['Faction Briefs']?.rows ?? []) {
      const name = (row[1] ?? '').trim();
      if (!name) continue;
      map.set(name.toLowerCase(), {
        identity: (row[2] ?? '').trim(),
        strategy: (row[3] ?? '').trim(),
        notes: (row[4] ?? '').trim(),
      });
    }
    return map;
  }, [dataset]);

  const factionSystemMap = useMemo(() => {
    const map = new Map<
      string,
      {
        difficulty: string;
        tags: string[];
        economy: string;
        geometry: string;
      }
    >();
    for (const row of dataset.tabs['Faction Systems']?.rows ?? []) {
      const name = (row[1] ?? '').trim();
      if (!name) continue;
      map.set(name.toLowerCase(), {
        difficulty: (row[2] ?? '').trim(),
        tags: (row[3] ?? '')
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        economy: (row[4] ?? '').trim(),
        geometry: (row[5] ?? '').trim(),
      });
    }
    return map;
  }, [dataset]);

  // Glossary entries: General Keywords + All Faction Keywords + Clarifications
  const glossaryData = useMemo(() => {
    const generalKeywords = (dataset.tabs['General Keywords']?.rows ?? [])
      .map((r) => ({
        num: (r[0] ?? '').trim(),
        term: (r[1] ?? '').trim(),
        description: (r[2] ?? '').trim(),
      }))
      .filter((k) => k.term && k.description);

    const factionKeywords: Array<{
      faction: FactionId;
      term: string;
      definition: string;
    }> = [];
    for (const rc of dataset.rulesCards) {
      if (!allowedFactionSet.has(rc.faction)) continue;
      if (rc.id.endsWith('R02')) {
        for (const item of parseFactionKeywordLines(rc.effects)) {
          factionKeywords.push({
            faction: rc.faction,
            term: item.term,
            definition: item.definition,
          });
        }
      }
    }

    const clarifications = (dataset.tabs['Clarifications']?.rows ?? [])
      .map((r) => ({
        num: (r[0] ?? '').trim(),
        text: (r[1] ?? '').trim(),
      }))
      .filter((c) => c.text);

    return { generalKeywords, factionKeywords, clarifications };
  }, [dataset, allowedFactionSet]);

  // Physical playable cards (30 double-faced Chronites cards flip in-place via CatalogCardTile!)
  const physicalPlayableCards = useMemo(
    () => filterCardsByFormat(getDeckEligibleCards(dataset.playableCards), activeFormat),
    [dataset.playableCards, activeFormat]
  );
  const visibleRulesCards = useMemo(
    () => filterCardsByFormat(dataset.rulesCards, activeFormat),
    [dataset.rulesCards, activeFormat]
  );
  const visibleBackCards = useMemo(
    () => filterCardsByFormat(dataset.backCards, activeFormat),
    [dataset.backCards, activeFormat]
  );

  const filteredCodexCards = useMemo(() => {
    const sourceList =
      cardPool === 'playable'
        ? physicalPlayableCards
        : cardPool === 'rules'
          ? visibleRulesCards
          : visibleBackCards;

    const q = cardSearch.trim().toLowerCase();

    return sourceList.flatMap((card) => {
      const linked =
        cardPool === 'playable' && card.faction === 'Chronites' && card.linkedCardId
          ? cardCatalog.get(card.linkedCardId) ?? null
          : null;

      if (cardFaction !== 'ALL' && card.faction !== cardFaction) return [];

      if (cardPool === 'playable' && cardLoyalty !== 'ALL') {
        if (card.faction === 'Zal') return [];
        const lr = card.loyaltyLevel ?? 0;
        const ok = cardLoyaltyMode === 'exact' ? lr === cardLoyalty : lr <= cardLoyalty;
        if (!ok) return [];
      }

      const matchesFace = (face: CardDefinition): boolean => {
        if (cardPool === 'playable' && cardType !== 'ALL') {
          const t = face.type.toLowerCase();
          if (cardType === 'Minion' && !t.includes('minion')) return false;
          if (cardType === 'Building' && !t.includes('building')) return false;
          if (cardType === 'Spell' && !t.includes('spell')) return false;
        }
        if (q) {
          const hay = `${face.name} ${face.id} ${face.cost} ${face.region} ${face.type} ${face.effects}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      };

      const pastOk = matchesFace(card);
      const futureOk = linked ? matchesFace(linked) : false;
      if (!pastOk && !futureOk) return [];

      return [
        {
          card,
          linkedFace: linked,
          defaultFlipped: !pastOk && futureOk,
        },
      ];
    });
  }, [
    cardPool,
    physicalPlayableCards,
    visibleRulesCards,
    visibleBackCards,
    cardCatalog,
    cardFaction,
    cardLoyalty,
    cardLoyaltyMode,
    cardType,
    cardSearch,
  ]);

  // =========================================================================
  // SECTION 1: FACTION DATABANKS
  // =========================================================================
  const renderFactionDatabanks = () => {
    const accent = FACTION_COLORS[selectedFaction] ?? '#94A3B8';
    const brief = factionBriefMap.get(selectedFaction.toLowerCase());
    const sys = factionSystemMap.get(selectedFaction.toLowerCase());
    const rulesCard = dataset.rulesCards.find(
      (c) => c.faction === selectedFaction && c.id.endsWith('R01')
    );
    const keywordsCard = dataset.rulesCards.find(
      (c) => c.faction === selectedFaction && c.id.endsWith('R02')
    );
    const backCard = dataset.backCards.find((c) => c.faction === selectedFaction);

    const parsedRules = rulesCard ? parseFactionRuleLines(rulesCard.effects) : [];
    const parsedKeywords = keywordsCard ? parseFactionKeywordLines(keywordsCard.effects) : [];
    const factionCardCount = physicalPlayableCards.filter(
      (c) => c.faction === selectedFaction
    ).length;

    return (
      <div className="space-y-5">
        {/* Faction Selector Pills */}
        <div
          role="tablist"
          aria-label="Select Faction Databank"
          className="flex flex-wrap items-center gap-1.5 rounded-xl border border-[#334155] bg-[#1E293B] p-2"
        >
          {visibleFactions.map((faction) => {
            const active = selectedFaction === faction;
            const fColor = FACTION_COLORS[faction] ?? '#64748B';
            const iconUrl = getCardLoyaltyCrestUrl(faction, 0);
            return (
              <button
                key={faction}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSelectedFaction(faction)}
                style={active ? { borderColor: fColor } : undefined}
                className={`inline-flex items-center gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#0F172A] text-[#F8FAFC] shadow-xs'
                    : 'border-transparent text-[#94A3B8] hover:bg-[#0F172A]/50 hover:text-[#F8FAFC]'
                }`}
              >
                {iconUrl ? (
                  <img src={iconUrl} alt="" className="h-4 w-4 object-contain" />
                ) : faction === 'Zal' ? (
                  <span
                    aria-hidden="true"
                    className="inline-flex h-4 w-4 items-center justify-center rounded-xs bg-[#F8FAFC] font-mono text-[10px] font-extrabold leading-none text-[#0F172A]"
                  >
                    Z
                  </span>
                ) : (
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: fColor }}
                  />
                )}
                <span>{faction}</span>
              </button>
            );
          })}
        </div>

        {/* Faction Overview Banner */}
        <section
          style={{ borderTopWidth: '3px', borderTopColor: accent }}
          className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-4"
        >
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="space-y-1.5 max-w-3xl">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-bold text-[#F8FAFC]">{selectedFaction}</h2>
                {WAVE_1_FACTION_DOSSIERS[selectedFaction]?.epithet && (
                  <span className="text-sm font-medium italic text-[#FDE68A]">
                    — {WAVE_1_FACTION_DOSSIERS[selectedFaction]?.epithet}
                  </span>
                )}
                {sys?.difficulty && (
                  <span className="rounded-full border border-[#475569] bg-[#0F172A] px-2.5 py-0.5 font-mono text-[11px] font-semibold text-[#CBD5E1]">
                    Complexity: {sys.difficulty}
                  </span>
                )}
                {sys?.tags.map((tag) => (
                  <span
                    key={tag}
                    className="rounded-full border border-[#334155] bg-[#0F172A]/70 px-2.5 py-0.5 text-[11px] text-[#94A3B8]"
                  >
                    {tag}
                  </span>
                ))}
              </div>
              {brief?.identity && (
                <p className="text-sm text-[#E2E8F0] leading-relaxed">{brief.identity}</p>
              )}
              {WAVE_1_FACTION_DOSSIERS[selectedFaction] && (
                <div className="rounded-lg border border-[#334155]/90 bg-[#0F172A]/75 p-3.5 space-y-2 mt-2">
                  <blockquote className="border-l-2 border-[#D97706] pl-3 text-xs italic text-[#FDE68A]">
                    &ldquo;{WAVE_1_FACTION_DOSSIERS[selectedFaction]?.quote}&rdquo;
                  </blockquote>
                  {WAVE_1_FACTION_DOSSIERS[selectedFaction]?.paragraphs.map((para, pIdx) => (
                    <p key={pIdx} className="text-xs leading-relaxed text-[#CBD5E1]">
                      {para}
                    </p>
                  ))}
                </div>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => {
                  setCardPool('playable');
                  setCardFaction(selectedFaction);
                  setSection('cards');
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#475569] bg-[#0F172A] px-3.5 py-2 text-xs font-semibold text-[#E2E8F0] hover:border-[#D97706] hover:text-[#F8FAFC] cursor-pointer"
              >
                <Grid className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
                <span>
                  Browse {factionCardCount} {selectedFaction} Cards
                </span>
              </button>

              {selectedFaction !== 'Zal' && onStartFactionDeck && (
                <button
                  type="button"
                  onClick={() => onStartFactionDeck(selectedFaction as NonZalFactionId)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#D97706] px-3.5 py-2 text-xs font-bold text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer"
                >
                  <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Build {selectedFaction} Deck</span>
                </button>
              )}
            </div>
          </div>

          {(brief?.strategy || sys?.economy || sys?.geometry) && (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3 border-t border-[#334155]/80 pt-4 text-xs">
              {brief?.strategy && (
                <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-3.5 space-y-1">
                  <p className="font-semibold text-[#FDE68A]">Gameplan &amp; Win Condition</p>
                  <p className="text-[#CBD5E1] leading-relaxed">{brief.strategy}</p>
                </div>
              )}
              {sys?.economy && (
                <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-3.5 space-y-1">
                  <p className="font-semibold text-[#7DD3FC]">Resource Economy</p>
                  <p className="text-[#CBD5E1] leading-relaxed">{sys.economy}</p>
                </div>
              )}
              {sys?.geometry && (
                <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-3.5 space-y-1">
                  <p className="font-semibold text-[#C4B5FD]">Board Geometry &amp; Slots</p>
                  <p className="text-[#CBD5E1] leading-relaxed">{sys.geometry}</p>
                </div>
              )}
            </div>
          )}
        </section>

        {/* 2-Column Faction Rules (L0-L4) + Faction Keywords & Reference Cards */}
        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
          {/* Left 7 Cols: Tiered Faction Rules & Keywords */}
          <div className="lg:col-span-7 space-y-4">
            <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-bold text-[#F8FAFC] flex items-center gap-2">
                  <Shield className="h-4 w-4 text-[#D97706]" aria-hidden="true" />
                  <span>
                    {selectedFaction} Faction Rules ({rulesCard?.id ?? 'Canon'})
                  </span>
                </h3>
                <span className="font-mono text-[11px] text-[#94A3B8]">
                  Base (L0) unlocks dynamically; L1–L4 require declared Loyalty
                </span>
              </div>

              <ul className="space-y-2">
                {parsedRules.map((item, idx) => (
                  <li
                    key={idx}
                    className="flex items-start gap-2.5 rounded-lg border border-[#334155] bg-[#0F172A] p-3 text-xs"
                  >
                    <span
                      className={`shrink-0 rounded px-2 py-0.5 font-mono text-[11px] font-bold ${
                        item.minTier === 0
                          ? 'border border-[#475569] bg-[#1E293B] text-[#CBD5E1]'
                          : item.minTier <= 2
                            ? 'border border-[#38BDF8]/60 bg-[#0C4A6E]/50 text-[#BAE6FD]'
                            : 'border border-[#D97706]/70 bg-[#D97706]/20 text-[#FDE68A]'
                      }`}
                    >
                      {item.tierBadge}
                    </span>
                    <FormattedEffectText
                      text={item.text}
                      layout="Rules"
                      faction={selectedFaction}
                      className="text-[#E2E8F0] leading-relaxed"
                    />
                  </li>
                ))}
              </ul>
            </section>

            {parsedKeywords.length > 0 && (
              <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
                <h3 className="text-sm font-bold text-[#F8FAFC] flex items-center gap-2">
                  <BookOpen className="h-4 w-4 text-[#38BDF8]" aria-hidden="true" />
                  <span>
                    {selectedFaction} Keywords &amp; Mechanics ({keywordsCard?.id})
                  </span>
                </h3>
                <dl className="divide-y divide-[#334155]/70 rounded-lg border border-[#334155] bg-[#0F172A]">
                  {parsedKeywords.map((kw, idx) => (
                    <div key={idx} className="p-3 space-y-1 text-xs">
                      <dt className="font-mono font-bold text-[#FDE68A]">{kw.term}</dt>
                      <dd className="text-[#CBD5E1] leading-relaxed">
                        <FormattedEffectText
                          text={kw.definition}
                          layout="Rules"
                          faction={selectedFaction}
                        />
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            )}
          </div>

          {/* Right 5 Cols: Official Rules Cards & Card Back / Token Visuals */}
          <div className="lg:col-span-5 space-y-4">
            <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-4 space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#94A3B8]">
                Official Reference Cards &amp; Token Back
              </h3>
              <div className="grid grid-cols-2 gap-3">
                {rulesCard && <CatalogCardTile card={rulesCard} />}
                {keywordsCard && <CatalogCardTile card={keywordsCard} />}
                {backCard && <CatalogCardTile card={backCard} />}
              </div>
            </section>
          </div>
        </div>
      </div>
    );
  };

  // =========================================================================
  // SECTION 2: CORE RULEBOOK
  // =========================================================================
  const renderCoreRulebook = () => {
    const coreConcepts = dataset.tabs['Core Concepts']?.rows ?? [];
    const deckRules = dataset.tabs['Deck Rules']?.rows ?? [];
    const loyaltyRows = dataset.tabs['Loyalty']?.rows ?? [];
    const gameOrder = dataset.tabs['General Game Order']?.rows ?? [];
    const turnOrder = dataset.tabs['General Turn Order']?.rows ?? [];
    const battleOrder = dataset.tabs['Battle Order']?.rows ?? [];
    const replyRules = dataset.tabs['Reply and SPD']?.rows ?? [];
    const gaRules = dataset.tabs['Game Always General Rules']?.rows ?? [];
    const invasionRows = dataset.tabs['Invasion Mode']?.rows ?? [];
    const overTheTableRows = dataset.tabs['Over the Table']?.rows ?? [];

    return (
      <div className="space-y-5">
        <div
          role="tablist"
          aria-label="Rulebook chapters"
          className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-[#334155] bg-[#1E293B] p-1"
        >
          {(
            [
              { id: 'overview', label: '1. Core Concepts & Loyalty' },
              { id: 'flow', label: '2. Turn & Battle Order' },
              { id: 'replies', label: '3. Reply System & GA Rules' },
              { id: 'modes', label: '4. Invasion & Tabletop' },
            ] as Array<{ id: RulebookTopic; label: string }>
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={rulebookTopic === t.id}
              onClick={() => setRulebookTopic(t.id)}
              className={`rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                rulebookTopic === t.id
                  ? 'bg-[#D97706] text-[#0F172A]'
                  : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {rulebookTopic === 'overview' && (
          <div className="space-y-5">
            <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-4">
              <div className="space-y-1.5">
                <h2 className="text-lg font-bold text-[#F8FAFC]">Welcome to Remnants</h2>
                <p className="text-sm font-medium text-[#FDE68A]">{welcome.subtitle}</p>
                {welcome.introParagraphs.map((p, i) => (
                  <p key={i} className="text-xs leading-relaxed text-[#CBD5E1]">
                    {p}
                  </p>
                ))}
              </div>

              {welcome.pillars.length > 0 && (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-3 pt-2">
                  {welcome.pillars.map((pillar, i) => (
                    <div
                      key={i}
                      className="rounded-lg border border-[#334155] bg-[#0F172A] p-3.5 space-y-1.5"
                    >
                      <h3 className="text-xs font-bold text-[#F8FAFC]">{pillar.title}</h3>
                      {pillar.points.map((pt, j) => (
                        <p key={j} className="text-xs leading-relaxed text-[#94A3B8]">
                          {pt}
                        </p>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </section>

            <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
              <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
                <h3 className="text-sm font-bold text-[#F8FAFC]">Core Concepts</h3>
                <ul className="space-y-1.5 text-xs text-[#CBD5E1]">
                  {coreConcepts.map((r, i) => (
                    <li
                      key={i}
                      className="flex items-start gap-2 rounded border border-[#334155]/70 bg-[#0F172A] px-3 py-2"
                    >
                      <span className="font-mono text-[#D97706] shrink-0">#{r[0]}</span>
                      <span>{r[1]}</span>
                    </li>
                  ))}
                </ul>
              </section>

              <div className="space-y-5">
                <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
                  <h3 className="text-sm font-bold text-[#F8FAFC]">
                    Deck Rules &amp; Mixed Factions
                  </h3>
                  <ul className="space-y-2 text-xs text-[#CBD5E1]">
                    {deckRules.map((r, i) => (
                      <li
                        key={i}
                        className="flex items-start gap-2 rounded border border-[#334155]/70 bg-[#0F172A] px-3 py-2 leading-relaxed"
                      >
                        <span className="font-mono font-bold text-[#D97706] shrink-0">
                          {r[0]}.
                        </span>
                        <span>{r[1]}</span>
                      </li>
                    ))}
                  </ul>
                </section>

                <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
                  <h3 className="text-sm font-bold text-[#F8FAFC]">The 4-Point Loyalty System</h3>
                  <div className="overflow-x-auto rounded-lg border border-[#334155] bg-[#0F172A]">
                    <table className="w-full text-left text-xs">
                      <thead className="border-b border-[#334155] bg-[#1E293B] text-[#94A3B8]">
                        <tr>
                          <th className="px-3 py-2">Category</th>
                          <th className="px-3 py-2">L0</th>
                          <th className="px-3 py-2">L1</th>
                          <th className="px-3 py-2">L2</th>
                          <th className="px-3 py-2">L3</th>
                          <th className="px-3 py-2">L4</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#334155]/60 text-[#CBD5E1]">
                        {loyaltyRows.map((r, i) => (
                          <tr key={i}>
                            <td className="px-3 py-2 font-semibold text-[#F8FAFC]">{r[1]}</td>
                            <td className="px-3 py-2">{r[2]}</td>
                            <td className="px-3 py-2">{r[3]}</td>
                            <td className="px-3 py-2">{r[4]}</td>
                            <td className="px-3 py-2">{r[5]}</td>
                            <td className="px-3 py-2">{r[6]}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </section>
              </div>
            </div>
          </div>
        )}

        {rulebookTopic === 'flow' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
            <section className="lg:col-span-6 rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
              <h3 className="text-sm font-bold text-[#F8FAFC]">
                General Turn Order (S → D → G → C → R → E)
              </h3>
              <ol className="space-y-1.5 text-xs">
                {turnOrder.map((r, i) => (
                  <li
                    key={i}
                    className="flex items-start gap-2.5 rounded border border-[#334155]/80 bg-[#0F172A] px-3 py-2"
                  >
                    <span className="font-mono text-[11px] text-[#64748B] w-5 shrink-0">
                      {r[0]}
                    </span>
                    <span className="rounded bg-[#D97706]/20 border border-[#D97706]/50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#FDE68A] shrink-0">
                      {r[1]}
                    </span>
                    <span className="text-[#CBD5E1] leading-relaxed">{r[2]}</span>
                  </li>
                ))}
              </ol>
            </section>

            <div className="lg:col-span-6 space-y-5">
              <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
                <h3 className="text-sm font-bold text-[#F8FAFC] flex items-center gap-2">
                  <Swords className="h-4 w-4 text-[#F87171]" aria-hidden="true" />
                  <span>Battle Order</span>
                </h3>
                <ol className="space-y-2 text-xs">
                  {battleOrder.map((r, i) => (
                    <li
                      key={i}
                      className="flex items-start gap-2.5 rounded border border-[#334155]/80 bg-[#0F172A] px-3 py-2.5"
                    >
                      <span className="rounded bg-[#EF4444]/20 border border-[#EF4444]/50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#FECACA] shrink-0">
                        Step {r[0]}
                      </span>
                      <span className="text-[#CBD5E1] leading-relaxed">{r[1]}</span>
                    </li>
                  ))}
                </ol>
              </section>

              <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
                <h3 className="text-sm font-bold text-[#F8FAFC]">
                  General Game Order (PG · GS · GE)
                </h3>
                <ol className="space-y-1.5 text-xs">
                  {gameOrder.map((r, i) => (
                    <li
                      key={i}
                      className="flex items-start gap-2.5 rounded border border-[#334155]/80 bg-[#0F172A] px-3 py-2"
                    >
                      <span className="font-mono text-[11px] text-[#64748B] w-5 shrink-0">
                        {r[0]}
                      </span>
                      <span className="rounded border border-[#475569] bg-[#1E293B] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#CBD5E1] shrink-0">
                        {r[1]}
                      </span>
                      <span className="text-[#CBD5E1] leading-relaxed">{r[2]}</span>
                    </li>
                  ))}
                </ol>
              </section>
            </div>
          </div>
        )}

        {rulebookTopic === 'replies' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 items-start">
            <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
              <h3 className="text-sm font-bold text-[#F8FAFC]">
                The Speed Floor Reply System (SPD &amp; LIFO Stack)
              </h3>
              <ul className="space-y-2 text-xs">
                {replyRules.map((r, i) => (
                  <li
                    key={i}
                    className="flex items-start gap-2.5 rounded-lg border border-[#A78BFA]/40 bg-[#0F172A] p-3"
                  >
                    <span className="rounded bg-[#7C3AED]/25 border border-[#A78BFA]/50 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#DDD6FE] shrink-0">
                      #{r[0]}
                    </span>
                    <span className="text-[#E2E8F0] leading-relaxed">{r[1]}</span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
              <h3 className="text-sm font-bold text-[#F8FAFC]">
                General Game Always Rules (GA)
              </h3>
              <ul className="space-y-1.5 text-xs">
                {gaRules.map((r, i) => (
                  <li
                    key={i}
                    className="flex items-start gap-2.5 rounded border border-[#334155]/80 bg-[#0F172A] px-3 py-2"
                  >
                    <span className="font-mono text-[11px] font-bold text-[#D97706] shrink-0">
                      GA #{r[0]}
                    </span>
                    <span className="text-[#CBD5E1] leading-relaxed">{r[1]}</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}

        {rulebookTopic === 'modes' && (
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-2 items-start">
            <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
              <h3 className="text-sm font-bold text-[#F8FAFC]">Invasion Mode (Campaign Format)</h3>
              <ol className="space-y-2 text-xs">
                {invasionRows.map((r, i) => (
                  <li
                    key={i}
                    className="flex items-start gap-2.5 rounded border border-[#334155]/80 bg-[#0F172A] p-3"
                  >
                    <span className="font-mono font-bold text-[#D97706] shrink-0">{r[0]}.</span>
                    <span className="text-[#CBD5E1] leading-relaxed">{r[1]}</span>
                  </li>
                ))}
              </ol>
            </section>

            <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
              <h3 className="text-sm font-bold text-[#F8FAFC]">
                Over the Table (Physical Tabletop Guidelines)
              </h3>
              <ul className="space-y-2 text-xs">
                {overTheTableRows.map((r, i) => (
                  <li
                    key={i}
                    className="flex items-start gap-2.5 rounded border border-[#334155]/80 bg-[#0F172A] p-3"
                  >
                    <span className="font-mono font-bold text-[#38BDF8] shrink-0">#{r[0]}</span>
                    <span className="text-[#CBD5E1] leading-relaxed">{r[1]}</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}
      </div>
    );
  };

  // =========================================================================
  // SECTION 3: KEYWORDS & RULINGS GLOSSARY
  // =========================================================================
  const renderGlossary = () => {
    const q = glossaryQuery.trim().toLowerCase();
    const filteredGeneral = q
      ? glossaryData.generalKeywords.filter(
          (k) =>
            k.term.toLowerCase().includes(q) || k.description.toLowerCase().includes(q)
        )
      : glossaryData.generalKeywords;

    const filteredFactionKw = q
      ? glossaryData.factionKeywords.filter(
          (k) =>
            k.term.toLowerCase().includes(q) ||
            k.definition.toLowerCase().includes(q) ||
            k.faction.toLowerCase().includes(q)
        )
      : glossaryData.factionKeywords;

    const filteredClarifications = q
      ? glossaryData.clarifications.filter((c) => c.text.toLowerCase().includes(q))
      : glossaryData.clarifications;

    return (
      <div className="space-y-5">
        <div className="rounded-xl border border-[#334155] bg-[#1E293B] p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="relative flex-1 min-w-[260px]">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={glossaryQuery}
              onChange={(e) => setGlossaryQuery(e.target.value)}
              placeholder="Search keywords, timing tags ((Auto), (Play), (Re), Shelter, Orphan, Bury, Absorb)..."
              aria-label="Search glossary and clarifications"
              className="w-full rounded-md border border-[#334155] bg-[#0F172A] py-2 pl-9 pr-3 text-xs text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#D97706] focus:outline-none"
            />
          </div>
          <span className="font-mono text-xs text-[#94A3B8]">
            {filteredGeneral.length} general · {filteredFactionKw.length} faction ·{' '}
            {filteredClarifications.length} clarifications
          </span>
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
          <section className="lg:col-span-7 rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
            <h3 className="text-sm font-bold text-[#F8FAFC]">
              General Keywords ({filteredGeneral.length})
            </h3>
            <dl className="divide-y divide-[#334155]/70 rounded-lg border border-[#334155] bg-[#0F172A] max-h-[680px] overflow-y-auto">
              {filteredGeneral.map((k) => (
                <div key={`${k.num}-${k.term}`} className="p-3 space-y-1 text-xs">
                  <dt className="flex items-center justify-between gap-2">
                    <span className="font-mono font-bold text-[#FDE68A]">{k.term}</span>
                    <span className="font-mono text-[10px] text-[#64748B]">#{k.num}</span>
                  </dt>
                  <dd className="text-[#CBD5E1] leading-relaxed">
                    <FormattedEffectText text={k.description} layout="Rules" />
                  </dd>
                </div>
              ))}
              {filteredGeneral.length === 0 && (
                <p className="p-6 text-center text-xs text-[#64748B]">
                  No general keywords match &ldquo;{glossaryQuery}&rdquo;.
                </p>
              )}
            </dl>
          </section>

          <div className="lg:col-span-5 space-y-5">
            <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
              <h3 className="text-sm font-bold text-[#F8FAFC]">
                Faction-Specific Keywords ({filteredFactionKw.length})
              </h3>
              <dl className="divide-y divide-[#334155]/70 rounded-lg border border-[#334155] bg-[#0F172A] max-h-[340px] overflow-y-auto">
                {filteredFactionKw.map((k, idx) => (
                  <div key={idx} className="p-3 space-y-1 text-xs">
                    <dt className="flex items-center justify-between gap-2">
                      <span className="font-mono font-bold text-[#F8FAFC]">{k.term}</span>
                      <span
                        className="font-mono text-[10px] font-semibold"
                        style={{ color: FACTION_COLORS[k.faction] ?? '#94A3B8' }}
                      >
                        {k.faction}
                      </span>
                    </dt>
                    <dd className="text-[#CBD5E1] leading-relaxed">
                      <FormattedEffectText
                        text={k.definition}
                        layout="Rules"
                        faction={k.faction}
                      />
                    </dd>
                  </div>
                ))}
              </dl>
            </section>

            <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
              <h3 className="text-sm font-bold text-[#F8FAFC]">
                Official Rules Clarifications ({filteredClarifications.length})
              </h3>
              <ul className="divide-y divide-[#334155]/70 rounded-lg border border-[#334155] bg-[#0F172A] max-h-[300px] overflow-y-auto">
                {filteredClarifications.map((c) => (
                  <li key={c.num} className="p-3 flex items-start gap-2.5 text-xs">
                    <span className="font-mono text-[11px] font-bold text-[#38BDF8] shrink-0">
                      #{c.num}
                    </span>
                    <FormattedEffectText
                      text={c.text}
                      layout="Rules"
                      className="text-[#CBD5E1] leading-relaxed"
                    />
                  </li>
                ))}
              </ul>
            </section>
          </div>
        </div>
      </div>
    );
  };

  // =========================================================================
  // SECTION 4: VISUAL & TEXT CARD CODEX
  // =========================================================================
  const renderCardCodex = () => (
    <div className="space-y-4">
      <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Card Pool Pills */}
          <div className="inline-flex items-center gap-1 rounded-lg border border-[#334155] bg-[#0F172A] p-1 text-xs">
            {(
              [
                {
                  id: 'playable',
                  label: `Playable Cards (${physicalPlayableCards.length})`,
                },
                { id: 'rules', label: `Faction Rules Cards (${visibleRulesCards.length})` },
                { id: 'backs', label: `Tokens & Backs (${visibleBackCards.length})` },
              ] as Array<{ id: CardPoolView; label: string }>
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setCardPool(opt.id)}
                className={`rounded-md px-3 py-1.5 font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  cardPool === opt.id
                    ? 'bg-[#D97706] text-[#0F172A]'
                    : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Grid vs Simple List Toggle */}
          <button
            type="button"
            onClick={() => setSimpleListView((prev) => !prev)}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer"
          >
            {simpleListView ? (
              <>
                <Grid className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
                <span>Visual Card Grid</span>
              </>
            ) : (
              <>
                <List className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
                <span>Simple List View</span>
              </>
            )}
          </button>
        </div>

        {/* L0-Icon Faction Quick Filter Bar */}
        <div
          role="group"
          aria-label="Quick filter codex by faction"
          className="flex flex-wrap items-center gap-1.5"
        >
          <button
            type="button"
            aria-pressed={cardFaction === 'ALL'}
            onClick={() => setCardFaction('ALL')}
            className={`rounded-md border px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
              cardFaction === 'ALL'
                ? 'border-[#D97706] bg-[#263347] text-[#F8FAFC]'
                : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569]'
            }`}
          >
            All Factions
          </button>
          {visibleFactions.map((f) => {
            const active = cardFaction === f;
            const l0Icon = getCardLoyaltyCrestUrl(f, 0);
            return (
              <button
                key={f}
                type="button"
                aria-pressed={active}
                onClick={() => setCardFaction(f)}
                className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold transition-colors cursor-pointer ${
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
                <span>{f}</span>
              </button>
            );
          })}
        </div>

        {/* Search & Filters */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[220px]">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#64748B]"
              aria-hidden="true"
            />
            <input
              type="search"
              value={cardSearch}
              onChange={(e) => setCardSearch(e.target.value)}
              placeholder="Search cards by name, ID, cost, type, or effect text..."
              aria-label="Search card codex"
              className="w-full rounded-md border border-[#334155] bg-[#0F172A] py-2 pl-9 pr-3 text-xs text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#D97706] focus:outline-none"
            />
          </div>

          <select
            aria-label="Filter codex by faction"
            value={cardFaction}
            onChange={(e) => setCardFaction(e.target.value as 'ALL' | FactionId)}
            className="rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
          >
            <option value="ALL">All Factions</option>
            {visibleFactions.map((f) => (
              <option key={f} value={f}>
                {f}
              </option>
            ))}
          </select>

          {cardPool === 'playable' && (
            <>
              <div className="inline-flex items-center gap-1">
                <select
                  aria-label="Loyalty match mode"
                  value={cardLoyaltyMode}
                  onChange={(e) => setCardLoyaltyMode(e.target.value as 'exact' | 'or-below')}
                  className="rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-2 text-xs text-[#CBD5E1] focus:border-[#D97706] focus:outline-none"
                >
                  <option value="or-below">Or Below</option>
                  <option value="exact">Exact</option>
                </select>
                <select
                  aria-label="Filter codex by loyalty level"
                  value={cardLoyalty}
                  onChange={(e) => {
                    const v = e.target.value;
                    setCardLoyalty(v === 'ALL' ? 'ALL' : (Number(v) as 0 | 1 | 2 | 3 | 4));
                  }}
                  className="rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-2 text-xs text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
                >
                  <option value="ALL">All Loyalty</option>
                  <option value="0">L0</option>
                  <option value="1">L1</option>
                  <option value="2">L2</option>
                  <option value="3">L3</option>
                  <option value="4">L4</option>
                </select>
              </div>

              <select
                aria-label="Filter codex by card type"
                value={cardType}
                onChange={(e) =>
                  setCardType(e.target.value as 'ALL' | 'Minion' | 'Building' | 'Spell')
                }
                className="rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
              >
                <option value="ALL">All Types</option>
                <option value="Minion">Minions</option>
                <option value="Building">Buildings</option>
                <option value="Spell">Spells</option>
              </select>
            </>
          )}
        </div>
      </section>

      <div className="flex items-center justify-between text-xs text-[#94A3B8] px-1">
        <span>
          Showing{' '}
          <strong className="font-mono tabular-nums text-[#F8FAFC]">
            {filteredCodexCards.length}
          </strong>{' '}
          cards
          {cardPool === 'playable' && (
            <span> · Chronites Past/Future pairs include in-place Flip</span>
          )}
        </span>
      </div>

      {filteredCodexCards.length === 0 ? (
        <div className="rounded-xl border border-[#334155] bg-[#1E293B] p-10 text-center space-y-2">
          <p className="text-sm font-semibold text-[#F8FAFC]">No cards match your filters</p>
          <p className="text-xs text-[#94A3B8]">
            Try clearing your search or widening the Faction / Loyalty filter.
          </p>
        </div>
      ) : simpleListView ? (
        <div className="space-y-2">
          {filteredCodexCards.map(({ card, linkedFace, defaultFlipped }) => (
            <CatalogCardTile
              key={card.id}
              card={card}
              linkedFace={linkedFace}
              defaultFlipped={defaultFlipped}
              simpleListView
            />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {filteredCodexCards.map(({ card, linkedFace, defaultFlipped }) => (
            <CatalogCardTile
              key={card.id}
              card={card}
              linkedFace={linkedFace}
              defaultFlipped={defaultFlipped}
            />
          ))}
        </div>
      )}
    </div>
  );

  const renderWorldLore = () => (
    <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
      <section className="lg:col-span-7 rounded-xl border border-[#334155] bg-[#1E293B] p-6 space-y-4">
        <div className="space-y-1">
          <span className="font-mono text-[11px] font-semibold uppercase tracking-wider text-[#D97706]">
            {RELEASE_FORMATS[activeFormat]?.label ?? 'Chronicle of the Realms'}
          </span>
          <h2 className="text-xl font-bold text-[#F8FAFC]">{WAVE_1_WORLD_LORE.worldIntroTitle}</h2>
        </div>
        <div className="space-y-3 text-sm leading-relaxed text-[#CBD5E1]">
          {WAVE_1_WORLD_LORE.worldIntroParagraphs.map((p, idx) => (
            <p key={idx} className={p === 'They were wrong.' ? 'font-semibold text-[#FDE68A]' : ''}>
              {p}
            </p>
          ))}
        </div>
      </section>

      <div className="lg:col-span-5 space-y-5">
        <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-3">
          <h3 className="text-sm font-bold text-[#F8FAFC]">{WAVE_1_WORLD_LORE.lawsTitle}</h3>
          <p className="text-xs leading-relaxed text-[#CBD5E1]">{WAVE_1_WORLD_LORE.lawsIntro}</p>
          <ul className="space-y-2 text-xs">
            {WAVE_1_WORLD_LORE.lawsBullets.map((item) => (
              <li
                key={item.label}
                className="rounded-lg border border-[#334155] bg-[#0F172A] p-3 space-y-1"
              >
                <p className="font-semibold text-[#FDE68A]">{item.label}</p>
                <p className="text-[#CBD5E1] leading-relaxed">{item.text}</p>
              </li>
            ))}
          </ul>
        </section>

        <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-2.5">
          <h3 className="text-sm font-bold text-[#F8FAFC]">{WAVE_1_WORLD_LORE.invasionTitle}</h3>
          {WAVE_1_WORLD_LORE.invasionParagraphs.map((p, idx) => (
            <p key={idx} className="text-xs leading-relaxed text-[#CBD5E1]">
              {p}
            </p>
          ))}
        </section>
      </div>
    </div>
  );

  return (
    <div className="mx-auto max-w-[1440px] px-4 sm:px-6 py-6 space-y-6">
      {/* Header & Top-Level Section Switcher */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-bold tracking-tight text-[#F8FAFC]">
            Codex &amp; Rules
          </h1>
          <p className="text-sm text-[#94A3B8]">
            Official Remnants rulebook, L0–L4 Faction Databanks, world lore, keyword glossary, and
            card gallery ({RELEASE_FORMATS[activeFormat]?.shortLabel ?? 'Official Canon'}).
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Codex sections"
          className="inline-flex flex-wrap items-center gap-1 rounded-lg border border-[#334155] bg-[#1E293B] p-1"
        >
          {(
            [
              { id: 'factions', label: 'Faction Databanks', Icon: Shield },
              { id: 'lore', label: 'World & Lore', Icon: Compass },
              { id: 'rulebook', label: 'Core Rulebook', Icon: BookOpen },
              { id: 'glossary', label: 'Keywords & Rulings', Icon: HelpCircle },
              { id: 'cards', label: 'Card Codex', Icon: Layers },
            ] as Array<{ id: CodexSection; label: string; Icon: typeof Compass }>
          ).map(({ id, label, Icon }) => {
            const active = section === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setSection(id)}
                className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-[#D97706] text-[#0F172A]'
                    : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {section === 'factions' && renderFactionDatabanks()}
      {section === 'lore' && renderWorldLore()}
      {section === 'rulebook' && renderCoreRulebook()}
      {section === 'glossary' && renderGlossary()}
      {section === 'cards' && renderCardCodex()}
    </div>
  );
}
