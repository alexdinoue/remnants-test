import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import {
  Copy,
  Download,
  Hand,
  ImagePlus,
  LayoutGrid,
  Palette,
  Plus,
  RotateCcw,
  Sliders,
  Trash2,
  Upload,
} from 'lucide-react';
import { CARD_ART_MAP } from '../data/cardArt';
import type { RemnantsDataset } from '../data/tabs';
import { FACTION_COLORS } from '../engine/factions';
import type { CardDefinition, CardLayout, CardRegion, FactionId } from '../engine/types';
import { downloadCardPng } from './cardPngExporter';
import {
  STYLE_STANDARDS_FACTION_HEX,
  createBlankPrototypeCard,
  loadSavedPrototypes,
  parseCardVisualConfigJson,
  resolveCardArtTransform,
  savePrototypes,
  useCardVisualConfig,
} from './cardVisualConfig';
import { RemnantsCard } from './RemnantsCard';

const ALL_FACTIONS: FactionId[] = [
  'Kingdom',
  'Sorcerers',
  'Arena',
  'Machines',
  'Reanimators',
  'Gene Hunters',
  'Chronites',
  'Zal',
];

const ALL_LAYOUTS: CardLayout[] = [
  'Text',
  'Textless',
  'Rules',
  'Back',
  'Back Stats',
  'Back Text',
];

const ALL_REGIONS: CardRegion[] = ['Front', 'Back', 'Any', 'Past', 'Future', 'None'];

const STRESS_TEST_CARD_IDS = ['SR001', 'CN042', 'AR030', 'ZL001', 'SRR01', 'ARB01'];

type SourceMode = 'canon' | 'scratch';
type StageViewMode = 'single' | 'stress';
type ControlPanelTab = 'art' | 'skin' | 'export';

interface CardStudioViewProps {
  dataset: RemnantsDataset;
}

function parseNullableIntInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const n = Number(trimmed);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

export function CardStudioView({ dataset }: CardStudioViewProps) {
  const {
    config,
    theme,
    artOverrides,
    updateTheme,
    resetThemeToClassic,
    updateCardArtOverride,
    resetCardArtOverride,
    replaceFullConfig,
  } = useCardVisualConfig();

  const [sourceMode, setSourceMode] = useState<SourceMode>('canon');
  const [stageMode, setStageMode] = useState<StageViewMode>('single');
  const [rightTab, setRightTab] = useState<ControlPanelTab>('art');
  const [dragPanEnabled, setDragPanEnabled] = useState<boolean>(true);

  // Canon browser filters
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [factionFilter, setFactionFilter] = useState<FactionId | 'ALL'>('ALL');
  const [layoutFilter, setLayoutFilter] = useState<string>('ALL');
  const [modifiedOnly, setModifiedOnly] = useState<boolean>(false);
  const [selectedCanonId, setSelectedCanonId] = useState<string>(
    () => dataset.playableCards[0]?.id ?? dataset.cards[0]?.id ?? 'SR001'
  );

  // Scratch prototypes state
  const [prototypes, setPrototypes] = useState<CardDefinition[]>(() => loadSavedPrototypes());
  const [selectedProtoId, setSelectedProtoId] = useState<string>(
    () => loadSavedPrototypes()[0]?.id ?? 'PROTO_01'
  );

  // Export / status feedback
  const [exportScale, setExportScale] = useState<number>(1.5);
  const [isExportingPng, setIsExportingPng] = useState<boolean>(false);
  const [configJsonDraft, setConfigJsonDraft] = useState<string>('');
  const [studioNotice, setStudioNotice] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    savePrototypes(prototypes);
  }, [prototypes]);

  useEffect(() => {
    if (!studioNotice) return;
    const t = window.setTimeout(() => setStudioNotice(null), 3800);
    return () => window.clearTimeout(t);
  }, [studioNotice]);

  const cardById = useMemo(
    () => new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c])),
    [dataset.cards]
  );

  const modifiedCanonCount = useMemo(
    () => dataset.cards.filter((c) => Boolean(artOverrides[c.id])).length,
    [dataset.cards, artOverrides]
  );

  const filteredCanonCards = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return dataset.cards.filter((c) => {
      if (factionFilter !== 'ALL' && c.faction !== factionFilter) return false;
      if (layoutFilter !== 'ALL') {
        if (layoutFilter === 'BackGroup') {
          if (!c.layout.startsWith('Back')) return false;
        } else if (c.layout !== layoutFilter) {
          return false;
        }
      }
      if (modifiedOnly && !artOverrides[c.id]) return false;
      if (q) {
        const hay = `${c.id} ${c.name} ${c.faction} ${c.type} ${c.effects}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [dataset.cards, factionFilter, layoutFilter, modifiedOnly, artOverrides, searchQuery]);

  const activePrototype = useMemo(
    () => prototypes.find((p) => p.id === selectedProtoId) ?? prototypes[0],
    [prototypes, selectedProtoId]
  );

  const activeCard: CardDefinition = useMemo(() => {
    if (sourceMode === 'scratch' && activePrototype) {
      return activePrototype;
    }
    return cardById.get(selectedCanonId) ?? dataset.cards[0];
  }, [sourceMode, activePrototype, cardById, selectedCanonId, dataset.cards]);

  const { artUrl: activeArtUrl, transform: activeTransform, isCustomOverride } = useMemo(
    () => resolveCardArtTransform(activeCard, artOverrides),
    [activeCard, artOverrides]
  );

  const stressTestCards = useMemo(() => {
    const list: CardDefinition[] = [];
    for (const id of STRESS_TEST_CARD_IDS) {
      const found = cardById.get(id);
      if (found) list.push(found);
    }
    return list.length > 0 ? list : dataset.cards.slice(0, 6);
  }, [cardById, dataset.cards]);

  const allStockArtOptions = useMemo(() => Object.entries(CARD_ART_MAP), []);

  const updateActivePrototype = (patch: Partial<CardDefinition>) => {
    if (!activePrototype) return;
    setPrototypes((prev) =>
      prev.map((item) => (item.id === activePrototype.id ? { ...item, ...patch } : item))
    );
    if (patch.id && patch.id !== activePrototype.id) {
      setSelectedProtoId(patch.id);
    }
  };

  const handleCreateNewPrototype = () => {
    const nextIdx = prototypes.length + 1;
    let candidateId = `PROTO_${String(nextIdx).padStart(2, '0')}`;
    let bump = nextIdx;
    while (prototypes.some((p) => p.id === candidateId)) {
      bump += 1;
      candidateId = `PROTO_${String(bump).padStart(2, '0')}`;
    }
    const fresh = { ...createBlankPrototypeCard(bump), id: candidateId };
    setPrototypes((prev) => [fresh, ...prev]);
    setSelectedProtoId(fresh.id);
    setSourceMode('scratch');
    setStageMode('single');
    setStudioNotice(`Created new scratch card "${fresh.name}".`);
  };

  const handleCloneCanonToScratch = (cardToClone: CardDefinition) => {
    let bump = prototypes.length + 1;
    let nextId = `${cardToClone.id}_DRAFT_${bump}`;
    while (prototypes.some((p) => p.id === nextId)) {
      bump += 1;
      nextId = `${cardToClone.id}_DRAFT_${bump}`;
    }
    const cloned: CardDefinition = {
      ...cardToClone,
      id: nextId,
      name: `${cardToClone.name} (Draft)`,
      source: 'imported',
    };
    const existingArt = resolveCardArtTransform(cardToClone, artOverrides);
    setPrototypes((prev) => [cloned, ...prev]);
    if (existingArt.artUrl) {
      updateCardArtOverride(nextId, {
        ...existingArt.transform,
        artSrcOverride: existingArt.artUrl,
      });
    }
    setSelectedProtoId(nextId);
    setSourceMode('scratch');
    setStageMode('single');
    setStudioNotice(`Cloned "${cardToClone.name}" into Scratch Prototypes.`);
  };

  const handleDeletePrototype = (protoId: string) => {
    if (prototypes.length <= 1) {
      const fresh = createBlankPrototypeCard(1);
      setPrototypes([fresh]);
      setSelectedProtoId(fresh.id);
      return;
    }
    const remaining = prototypes.filter((p) => p.id !== protoId);
    setPrototypes(remaining);
    if (selectedProtoId === protoId) {
      setSelectedProtoId(remaining[0].id);
    }
  };

  const handleUploadCustomImage = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        updateCardArtOverride(activeCard.id, {
          artSrcOverride: reader.result,
          trimBakedMargin: false,
          maskLegacyBakedStats: false,
          zoom: 1,
          panX: 0,
          panY: 0,
        });
        setStudioNotice(`Loaded custom artwork "${file.name}" onto ${activeCard.name}.`);
      }
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  const handleArtDragDelta = (dx: number, dy: number) => {
    updateCardArtOverride(activeCard.id, {
      panX: Math.round((activeTransform.panX + dx) * 10) / 10,
      panY: Math.round((activeTransform.panY + dy) * 10) / 10,
    });
  };

  const handleDownloadCurrentPng = async () => {
    setIsExportingPng(true);
    try {
      await downloadCardPng(activeCard, theme, artOverrides, exportScale);
      setStudioNotice(
        `Exported ${activeCard.id} PNG at ${Math.round(500 * exportScale)}×${Math.round(
          700 * exportScale
        )}px.`
      );
    } catch (err) {
      setStudioNotice(
        err instanceof Error ? `PNG export failed: ${err.message}` : 'PNG export failed.'
      );
    } finally {
      setIsExportingPng(false);
    }
  };

  const handleCopyConfigJson = async () => {
    const serialized = JSON.stringify(config, null, 2);
    setConfigJsonDraft(serialized);
    try {
      await navigator.clipboard.writeText(serialized);
      setStudioNotice('Copied Classic skin & art framing JSON to clipboard.');
    } catch {
      setStudioNotice('Generated JSON below — copy it manually.');
    }
  };

  const handleApplyConfigJson = () => {
    const parsed = parseCardVisualConfigJson(configJsonDraft);
    if (!parsed) {
      setStudioNotice('Invalid CardVisualConfig JSON. Check syntax and try again.');
      return;
    }
    replaceFullConfig(parsed);
    setStudioNotice(
      `Imported visual config (${Object.keys(parsed.artOverrides).length} card art overrides).`
    );
  };

  return (
    <div className="mx-auto max-w-[1440px] px-6 py-5 space-y-4">
      {/* Studio Header Banner */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#334155] bg-[#1E293B] px-4 py-3">
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <h1 className="text-base font-bold text-[#F8FAFC]">Card Studio</h1>
            <span className="rounded border border-[#D97706]/60 bg-[#D97706]/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#FDE68A]">
              LOCAL / ADMIN WORKBENCH
            </span>
            <span className="rounded border border-[#334155] bg-[#0F172A] px-2 py-0.5 font-mono text-[10px] text-[#94A3B8]">
              Skin: Classic
            </span>
          </div>
          <p className="text-xs text-[#94A3B8]">
            Adjust per-card artwork framing, tune the live Classic card layout across Codex, Deck
            Builder, and Matches, or prototype &amp; export finished PNG cards from scratch.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleDownloadCurrentPng}
            disabled={isExportingPng}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#D97706] px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-50 cursor-pointer"
          >
            <Download className="h-3.5 w-3.5" aria-hidden="true" />
            <span>{isExportingPng ? 'Rendering PNG…' : `Export PNG (${exportScale}×)`}</span>
          </button>
        </div>
      </div>

      {studioNotice && (
        <div className="rounded-lg border border-[#38BDF8]/50 bg-[#0C4A6E]/35 px-3.5 py-2 text-xs text-[#BAE6FD]">
          {studioNotice}
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
        {/* ================================================================= */}
        {/* LEFT COLUMN: CANON CARD PICKER OR SCRATCH PROTOTYPE BUILDER       */}
        {/* ================================================================= */}
        <section className="lg:col-span-4 rounded-xl border border-[#334155] bg-[#1E293B] p-4 space-y-3">
          <div className="grid grid-cols-2 gap-1 rounded-lg border border-[#334155] bg-[#0F172A] p-1">
            <button
              type="button"
              onClick={() => setSourceMode('canon')}
              className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                sourceMode === 'canon'
                  ? 'bg-[#D97706] text-[#0F172A]'
                  : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              Canon Cards ({dataset.cards.length})
            </button>
            <button
              type="button"
              onClick={() => setSourceMode('scratch')}
              className={`rounded-md px-2.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                sourceMode === 'scratch'
                  ? 'bg-[#D97706] text-[#0F172A]'
                  : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              Build From Scratch ({prototypes.length})
            </button>
          </div>

          {sourceMode === 'canon' ? (
            <div className="space-y-2.5">
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search name, ID (SR001), type, or text…"
                aria-label="Search canonical cards"
                className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#D97706] focus:outline-none"
              />

              <div className="grid grid-cols-2 gap-2">
                <select
                  aria-label="Filter by faction"
                  value={factionFilter}
                  onChange={(e) => setFactionFilter(e.target.value as FactionId | 'ALL')}
                  className="rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                >
                  <option value="ALL">All Factions</option>
                  {ALL_FACTIONS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>

                <select
                  aria-label="Filter by card layout"
                  value={layoutFilter}
                  onChange={(e) => setLayoutFilter(e.target.value)}
                  className="rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                >
                  <option value="ALL">All Layouts (6)</option>
                  <option value="Text">Text (255)</option>
                  <option value="Textless">Textless (15)</option>
                  <option value="Rules">Rules &amp; Keywords (16)</option>
                  <option value="BackGroup">Tokens &amp; Backs (7)</option>
                </select>
              </div>

              <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                <span>Showing {filteredCanonCards.length} cards</span>
                <label className="inline-flex items-center gap-1.5 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={modifiedOnly}
                    onChange={(e) => setModifiedOnly(e.target.checked)}
                    className="accent-[#D97706]"
                  />
                  <span>Modified Art ({modifiedCanonCount})</span>
                </label>
              </div>

              <div className="max-h-[520px] overflow-y-auto space-y-1 pr-1">
                {filteredCanonCards.map((c) => {
                  const selected = c.id === selectedCanonId;
                  const hasMod = Boolean(artOverrides[c.id]);
                  const fColor = FACTION_COLORS[c.faction] ?? '#94A3B8';
                  return (
                    <button
                      key={c.id}
                      type="button"
                      onClick={() => {
                        setSelectedCanonId(c.id);
                        setStageMode('single');
                      }}
                      className={`w-full rounded-md border px-2.5 py-1.5 text-left flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                        selected
                          ? 'border-[#D97706] bg-[#0F172A] text-[#F8FAFC]'
                          : 'border-[#334155]/70 bg-[#0F172A]/55 text-[#CBD5E1] hover:border-[#475569]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-xs font-semibold">{c.name || c.id}</span>
                          {hasMod && (
                            <span className="rounded bg-[#D97706]/20 px-1 py-0.2 font-mono text-[9px] font-semibold text-[#FDE68A]">
                              Edited
                            </span>
                          )}
                        </div>
                        <p className="font-mono text-[10px] text-[#94A3B8]">
                          <span>{c.id}</span> ·{' '}
                          <span style={{ color: fColor }}>{c.faction}</span> · {c.layout}
                        </p>
                      </div>
                      <span className="font-mono text-[10px] text-[#64748B] shrink-0">
                        {c.cost || '—'}
                      </span>
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={() => handleCloneCanonToScratch(activeCard)}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-[#475569] bg-[#0F172A] px-3 py-1.5 text-xs font-semibold text-[#E2E8F0] hover:border-[#D97706] hover:text-[#FDE68A] cursor-pointer"
              >
                <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Clone &ldquo;{activeCard.name}&rdquo; to Scratch Builder</span>
              </button>
            </div>
          ) : (
            /* SCRATCH PROTOTYPE EDITOR */
            <div className="space-y-3">
              <div className="flex items-center gap-1.5">
                <select
                  aria-label="Select scratch prototype card"
                  value={activePrototype?.id ?? ''}
                  onChange={(e) => setSelectedProtoId(e.target.value)}
                  className="min-w-0 flex-1 rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                >
                  {prototypes.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.id})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleCreateNewPrototype}
                  title="Create new blank card"
                  className="inline-flex items-center gap-1 rounded-md bg-[#D97706] px-2.5 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer shrink-0"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>New</span>
                </button>
                {activePrototype && (
                  <button
                    type="button"
                    onClick={() => handleDeletePrototype(activePrototype.id)}
                    title="Delete current scratch prototype"
                    aria-label="Delete current scratch prototype"
                    className="rounded-md border border-[#DC2626]/50 bg-[#450A0A]/50 p-1.5 text-[#FCA5A5] hover:bg-[#DC2626]/30 cursor-pointer shrink-0"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              {activePrototype && (
                <div className="space-y-2.5 text-xs">
                  <div className="grid grid-cols-3 gap-2">
                    <label className="col-span-2 space-y-1">
                      <span className="text-[11px] text-[#94A3B8]">Card Name</span>
                      <input
                        type="text"
                        value={activePrototype.name}
                        onChange={(e) => updateActivePrototype({ name: e.target.value })}
                        className="w-full rounded border border-[#334155] bg-[#0F172A] px-2.5 py-1 text-xs text-[#F8FAFC]"
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[11px] text-[#94A3B8]">Card ID</span>
                      <input
                        type="text"
                        value={activePrototype.id}
                        onChange={(e) =>
                          updateActivePrototype({
                            id: e.target.value.replace(/\s+/g, '_').toUpperCase() || 'PROTO',
                          })
                        }
                        className="w-full rounded border border-[#334155] bg-[#0F172A] px-2 py-1 font-mono text-xs text-[#F8FAFC]"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <label className="space-y-1">
                      <span className="text-[11px] text-[#94A3B8]">Faction</span>
                      <select
                        value={activePrototype.faction}
                        onChange={(e) =>
                          updateActivePrototype({ faction: e.target.value as FactionId })
                        }
                        className="w-full rounded border border-[#334155] bg-[#0F172A] px-2 py-1 text-xs text-[#F8FAFC]"
                      >
                        {ALL_FACTIONS.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-[11px] text-[#94A3B8]">Layout</span>
                      <select
                        value={activePrototype.layout}
                        onChange={(e) =>
                          updateActivePrototype({ layout: e.target.value as CardLayout })
                        }
                        className="w-full rounded border border-[#334155] bg-[#0F172A] px-2 py-1 text-xs text-[#F8FAFC]"
                      >
                        {ALL_LAYOUTS.map((l) => (
                          <option key={l} value={l}>
                            {l}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-[11px] text-[#94A3B8]">Loyalty (LR)</span>
                      <select
                        value={activePrototype.loyaltyLevel ?? 0}
                        disabled={activePrototype.faction === 'Zal'}
                        onChange={(e) =>
                          updateActivePrototype({ loyaltyLevel: Number(e.target.value) })
                        }
                        className="w-full rounded border border-[#334155] bg-[#0F172A] px-2 py-1 text-xs text-[#F8FAFC] disabled:opacity-40"
                      >
                        {[0, 1, 2, 3, 4].map((lv) => (
                          <option key={lv} value={lv}>
                            L{lv}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="grid grid-cols-3 gap-2">
                    <label className="space-y-1">
                      <span className="text-[11px] text-[#94A3B8]">Location</span>
                      <select
                        value={activePrototype.region}
                        onChange={(e) =>
                          updateActivePrototype({ region: e.target.value as CardRegion })
                        }
                        className="w-full rounded border border-[#334155] bg-[#0F172A] px-2 py-1 text-xs text-[#F8FAFC]"
                      >
                        {ALL_REGIONS.map((r) => (
                          <option key={r} value={r}>
                            {r}
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="space-y-1">
                      <span className="text-[11px] text-[#94A3B8]">Type</span>
                      <input
                        type="text"
                        value={activePrototype.type}
                        onChange={(e) => updateActivePrototype({ type: e.target.value })}
                        placeholder="Minion / Unique Spell"
                        className="w-full rounded border border-[#334155] bg-[#0F172A] px-2 py-1 text-xs text-[#F8FAFC]"
                      />
                    </label>

                    <label className="space-y-1">
                      <span className="text-[11px] text-[#94A3B8]">Cost</span>
                      <input
                        type="text"
                        value={activePrototype.cost}
                        onChange={(e) => updateActivePrototype({ cost: e.target.value })}
                        placeholder="2MP / LV3 / T+1"
                        className="w-full rounded border border-[#334155] bg-[#0F172A] px-2 py-1 font-mono text-xs text-[#F8FAFC]"
                      />
                    </label>
                  </div>

                  <div className="grid grid-cols-4 gap-2">
                    {(
                      [
                        ['ATK', 'atk'],
                        ['HP', 'hp'],
                        ['SPD', 'spd'],
                        ['DUR', 'dur'],
                      ] as const
                    ).map(([label, field]) => (
                      <label key={field} className="space-y-1">
                        <span className="text-[11px] text-[#94A3B8]">{label}</span>
                        <input
                          type="number"
                          value={activePrototype[field] ?? ''}
                          placeholder="—"
                          onChange={(e) =>
                            updateActivePrototype({
                              [field]: parseNullableIntInput(e.target.value),
                            })
                          }
                          className="w-full rounded border border-[#334155] bg-[#0F172A] px-2 py-1 font-mono text-xs text-[#F8FAFC]"
                        />
                      </label>
                    ))}
                  </div>

                  <label className="block space-y-1">
                    <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                      <span>Card Effects / Rules Text</span>
                      <span className="font-mono text-[10px]">
                        {activePrototype.effects.length} chars
                      </span>
                    </div>
                    <textarea
                      rows={6}
                      value={activePrototype.effects}
                      onChange={(e) => updateActivePrototype({ effects: e.target.value })}
                      placeholder="(Play): Draw 1 card.&#10;G/R (Exh): Deal 2 damage to a target. Repliable"
                      className="w-full rounded border border-[#334155] bg-[#0F172A] p-2.5 text-xs leading-relaxed text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
                    />
                  </label>
                  <p className="text-[10px] text-[#94A3B8] leading-snug">
                    Tip: Prefixes like <code className="text-[#FDE68A]">(Play):</code>,{' '}
                    <code className="text-[#FDE68A]">G/R (Exh):</code>, and{' '}
                    <code className="text-[#FDE68A]">Repliable</code> bold automatically. On{' '}
                    <code className="text-[#FDE68A]">Rules</code> cards,{' '}
                    <code className="text-[#FDE68A]">[L1]</code>–
                    <code className="text-[#FDE68A]">[L4]</code> render inline faction loyalty
                    crests!
                  </p>
                </div>
              )}
            </div>
          )}
        </section>

        {/* ================================================================= */}
        {/* CENTER COLUMN: INTERACTIVE LIVE STAGE & MULTI-SURFACE PREVIEWS    */}
        {/* ================================================================= */}
        <section className="lg:col-span-4 rounded-xl border border-[#334155] bg-[#1E293B] p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-lg border border-[#334155] bg-[#0F172A] p-1">
              <button
                type="button"
                onClick={() => setStageMode('single')}
                className={`rounded px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                  stageMode === 'single'
                    ? 'bg-[#D97706] text-[#0F172A]'
                    : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                Live Card Stage
              </button>
              <button
                type="button"
                onClick={() => setStageMode('stress')}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-semibold cursor-pointer ${
                  stageMode === 'stress'
                    ? 'bg-[#D97706] text-[#0F172A]'
                    : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                <LayoutGrid className="h-3 w-3" aria-hidden="true" />
                <span>6-Layout Sheet</span>
              </button>
            </div>

            {stageMode === 'single' && (
              <button
                type="button"
                onClick={() => setDragPanEnabled((v) => !v)}
                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-[11px] font-medium cursor-pointer ${
                  dragPanEnabled
                    ? 'border-[#38BDF8]/70 bg-[#0C4A6E]/50 text-[#BAE6FD]'
                    : 'border-[#334155] bg-[#0F172A] text-[#94A3B8]'
                }`}
              >
                <Hand className="h-3 w-3" aria-hidden="true" />
                <span>{dragPanEnabled ? 'Drag Art: On' : 'Drag Art: Off'}</span>
              </button>
            )}
          </div>

          {stageMode === 'single' ? (
            <div className="space-y-4">
              <div className="mx-auto w-full max-w-[350px] rounded-xl border border-[#334155] bg-[#0F172A] p-3 shadow-inner">
                <RemnantsCard
                  card={activeCard}
                  interactiveArtPan={dragPanEnabled}
                  onArtPanDelta={handleArtDragDelta}
                  className="drop-shadow-2xl"
                />
              </div>

              {/* In-Match Tactical Crop Preview (Board Slot & Hand Card) */}
              <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-3 space-y-2">
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-semibold text-[#E2E8F0]">
                    In-Match Board &amp; Hand Focal Crop Preview
                  </span>
                  <span className="font-mono text-[10px] text-[#94A3B8]">
                    Focal Y: {activeTransform.boardFocalY}%
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  {/* Simulated BoardCardTile */}
                  <div className="relative overflow-hidden min-h-[84px] rounded-md border border-[#475569] bg-[#0F172A] p-2 flex flex-col justify-between">
                    {activeArtUrl && (
                      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
                        <img
                          src={activeArtUrl}
                          alt=""
                          style={{
                            objectPosition: `50% ${activeTransform.boardFocalY}%`,
                            transform: `scale(${Math.max(1.06, activeTransform.zoom)})`,
                          }}
                          className="h-full w-full object-cover opacity-35"
                        />
                        <div className="absolute inset-0 bg-gradient-to-b from-[#0F172A]/80 via-[#0F172A]/65 to-[#0F172A]/90" />
                      </div>
                    )}
                    <div className="relative z-10">
                      <p className="truncate text-xs font-semibold text-[#F8FAFC]">
                        {activeCard.name || activeCard.id}
                      </p>
                      <p className="truncate font-mono text-[10px] text-[#94A3B8]">
                        Board Tile · {activeCard.type}
                      </p>
                    </div>
                    <div className="relative z-10 flex items-center justify-between font-mono text-[11px] text-[#CBD5E1]">
                      <span>
                        {activeCard.atk !== null || activeCard.hp !== null
                          ? `${activeCard.atk ?? '—'}/${activeCard.hp ?? '—'}`
                          : activeCard.type}
                      </span>
                      <span className="text-[#D97706]">
                        S{activeCard.spd ?? 0}
                        {activeCard.dur !== null ? `·D${activeCard.dur}` : ''}
                      </span>
                    </div>
                  </div>

                  {/* Simulated HandZone Card */}
                  <div
                    style={{
                      borderTopWidth: '2px',
                      borderTopColor: FACTION_COLORS[activeCard.faction] ?? '#64748B',
                    }}
                    className="relative overflow-hidden min-h-[84px] rounded-md border border-[#16A34A]/70 bg-[#0F172A] p-2 flex flex-col justify-between"
                  >
                    {activeArtUrl && (
                      <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
                        <img
                          src={activeArtUrl}
                          alt=""
                          style={{
                            objectPosition: `50% ${activeTransform.boardFocalY}%`,
                            transform: `scale(${Math.max(1.06, activeTransform.zoom)})`,
                          }}
                          className="h-full w-full object-cover opacity-28"
                        />
                        <div className="absolute inset-0 bg-gradient-to-b from-[#0F172A]/82 via-[#0F172A]/72 to-[#0F172A]/92" />
                      </div>
                    )}
                    <div className="relative z-10">
                      <div className="flex items-start justify-between gap-1">
                        <p className="truncate text-xs font-semibold text-[#F8FAFC]">
                          {activeCard.name || activeCard.id}
                        </p>
                        <span className="font-mono text-[10px] text-[#D97706] shrink-0">
                          {activeCard.cost || '0'}
                        </span>
                      </div>
                      <p className="truncate font-mono text-[10px] text-[#94A3B8]">
                        Hand Tile · {activeCard.region}
                      </p>
                    </div>
                    <div className="relative z-10 flex items-center justify-between font-mono text-[10px] text-[#CBD5E1]">
                      <span>
                        {activeCard.atk !== null || activeCard.hp !== null
                          ? `${activeCard.atk ?? '—'}/${activeCard.hp ?? '—'}`
                          : activeCard.type}
                      </span>
                      <span className="text-[#94A3B8]">S{activeCard.spd ?? 0}</span>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            /* 6-LAYOUT STRESS-TEST GRID */
            <div className="grid grid-cols-2 gap-3">
              {stressTestCards.map((sc) => (
                <button
                  key={sc.id}
                  type="button"
                  onClick={() => {
                    setSourceMode('canon');
                    setSelectedCanonId(sc.id);
                    setStageMode('single');
                  }}
                  title={`Click to edit ${sc.name} (${sc.layout})`}
                  className="rounded-lg border border-[#334155] bg-[#0F172A] p-2 space-y-1 hover:border-[#D97706] transition-colors cursor-pointer text-left"
                >
                  <RemnantsCard card={sc} />
                  <p className="truncate font-mono text-[10px] text-[#94A3B8] text-center">
                    {sc.layout}: {sc.name}
                  </p>
                </button>
              ))}
            </div>
          )}
        </section>

        {/* ================================================================= */}
        {/* RIGHT COLUMN: ART FRAMING, CLASSIC SKIN TUNER & PNG/JSON EXPORT   */}
        {/* ================================================================= */}
        <section className="lg:col-span-4 rounded-xl border border-[#334155] bg-[#1E293B] p-4 space-y-4">
          <div className="grid grid-cols-3 gap-1 rounded-lg border border-[#334155] bg-[#0F172A] p-1">
            <button
              type="button"
              onClick={() => setRightTab('art')}
              className={`inline-flex items-center justify-center gap-1 rounded px-2 py-1.5 text-xs font-semibold cursor-pointer ${
                rightTab === 'art'
                  ? 'bg-[#D97706] text-[#0F172A]'
                  : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              <ImagePlus className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Card Image</span>
            </button>
            <button
              type="button"
              onClick={() => setRightTab('skin')}
              className={`inline-flex items-center justify-center gap-1 rounded px-2 py-1.5 text-xs font-semibold cursor-pointer ${
                rightTab === 'skin'
                  ? 'bg-[#D97706] text-[#0F172A]'
                  : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              <Palette className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Classic Skin</span>
            </button>
            <button
              type="button"
              onClick={() => setRightTab('export')}
              className={`inline-flex items-center justify-center gap-1 rounded px-2 py-1.5 text-xs font-semibold cursor-pointer ${
                rightTab === 'export'
                  ? 'bg-[#D97706] text-[#0F172A]'
                  : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              <Sliders className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Export</span>
            </button>
          </div>

          {rightTab === 'art' && (
            <div className="space-y-3.5 text-xs">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-bold text-[#F8FAFC]">
                    Image Framing · {activeCard.name || activeCard.id}
                  </h2>
                  <p className="font-mono text-[10px] text-[#94A3B8]">
                    ID: {activeCard.id} · Updates live across app
                  </p>
                </div>
                {isCustomOverride && (
                  <button
                    type="button"
                    onClick={() => {
                      resetCardArtOverride(activeCard.id);
                      setStudioNotice(`Reset ${activeCard.id} artwork framing to default.`);
                    }}
                    className="inline-flex items-center gap-1 rounded border border-[#475569] bg-[#0F172A] px-2 py-1 text-[11px] text-[#CBD5E1] hover:text-[#F8FAFC] cursor-pointer"
                  >
                    <RotateCcw className="h-3 w-3" aria-hidden="true" />
                    <span>Reset Card</span>
                  </button>
                )}
              </div>

              {/* Upload or Swap Background Artwork */}
              <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-3 space-y-2.5">
                <p className="font-semibold text-[#E2E8F0]">Background Illustration Source</p>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/png,image/jpeg,image/svg+xml,image/webp"
                  onChange={handleUploadCustomImage}
                  className="hidden"
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#D97706]/70 bg-[#D97706]/15 px-3 py-1.5 text-xs font-semibold text-[#FDE68A] hover:bg-[#D97706]/25 cursor-pointer"
                  >
                    <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Upload PNG / SVG</span>
                  </button>

                  {activeTransform.artSrcOverride && (
                    <button
                      type="button"
                      onClick={() =>
                        updateCardArtOverride(activeCard.id, { artSrcOverride: null })
                      }
                      className="rounded-md border border-[#334155] bg-[#1E293B] px-2.5 py-1.5 text-xs text-[#CBD5E1] hover:text-[#F8FAFC] cursor-pointer"
                    >
                      Use Default Art
                    </button>
                  )}
                </div>

                <label className="block space-y-1">
                  <span className="text-[11px] text-[#94A3B8]">
                    Or pick any stock background from /public/cards:
                  </span>
                  <select
                    value={
                      activeTransform.artSrcOverride?.startsWith('/cards/')
                        ? activeTransform.artSrcOverride
                        : ''
                    }
                    onChange={(e) =>
                      updateCardArtOverride(activeCard.id, {
                        artSrcOverride: e.target.value || null,
                      })
                    }
                    className="w-full rounded border border-[#334155] bg-[#1E293B] px-2 py-1 text-xs text-[#F8FAFC]"
                  >
                    <option value="">Default ({activeCard.id})</option>
                    {allStockArtOptions.map(([artId, url]) => (
                      <option key={artId} value={url}>
                        {artId} ({url})
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Zoom / Pan / Focal Point Sliders */}
              <div className="space-y-3 rounded-lg border border-[#334155] bg-[#0F172A] p-3">
                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#CBD5E1]">Art Zoom</span>
                    <span className="font-mono text-[#FDE68A]">
                      {activeTransform.zoom.toFixed(2)}×
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.5}
                    max={2.4}
                    step={0.02}
                    value={activeTransform.zoom}
                    onChange={(e) =>
                      updateCardArtOverride(activeCard.id, { zoom: Number(e.target.value) })
                    }
                    className="w-full accent-[#D97706]"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#CBD5E1]">Horizontal Pan (X)</span>
                    <span className="font-mono text-[#FDE68A]">{activeTransform.panX}px</span>
                  </div>
                  <input
                    type="range"
                    min={-220}
                    max={220}
                    step={1}
                    value={activeTransform.panX}
                    onChange={(e) =>
                      updateCardArtOverride(activeCard.id, { panX: Number(e.target.value) })
                    }
                    className="w-full accent-[#D97706]"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#CBD5E1]">Vertical Pan (Y)</span>
                    <span className="font-mono text-[#FDE68A]">{activeTransform.panY}px</span>
                  </div>
                  <input
                    type="range"
                    min={-260}
                    max={260}
                    step={1}
                    value={activeTransform.panY}
                    onChange={(e) =>
                      updateCardArtOverride(activeCard.id, { panY: Number(e.target.value) })
                    }
                    className="w-full accent-[#D97706]"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#CBD5E1]">Board / Hand Tile Focal Y</span>
                    <span className="font-mono text-[#FDE68A]">
                      {activeTransform.boardFocalY}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={activeTransform.boardFocalY}
                    onChange={(e) =>
                      updateCardArtOverride(activeCard.id, {
                        boardFocalY: Number(e.target.value),
                      })
                    }
                    className="w-full accent-[#D97706]"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#CBD5E1]">Per-Card Text Size Offset</span>
                    <span className="font-mono text-[#FDE68A]">
                      {activeTransform.textSizeDelta > 0
                        ? `+${activeTransform.textSizeDelta}`
                        : activeTransform.textSizeDelta}
                      px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-3.5}
                    max={3.5}
                    step={0.25}
                    value={activeTransform.textSizeDelta}
                    onChange={(e) =>
                      updateCardArtOverride(activeCard.id, {
                        textSizeDelta: Number(e.target.value),
                      })
                    }
                    className="w-full accent-[#D97706]"
                  />
                </label>

                <label className="flex items-center justify-between gap-2 pt-1 cursor-pointer">
                  <span className="text-[#CBD5E1]">Trim Legacy PNG White Outer Margin</span>
                  <input
                    type="checkbox"
                    checked={activeTransform.trimBakedMargin}
                    onChange={(e) =>
                      updateCardArtOverride(activeCard.id, {
                        trimBakedMargin: e.target.checked,
                      })
                    }
                    className="accent-[#D97706]"
                  />
                </label>
              </div>
            </div>
          )}

          {rightTab === 'skin' && (
            <div className="space-y-3.5 text-xs">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="font-bold text-[#F8FAFC]">Global Classic Skin Controls</h2>
                  <p className="text-[11px] text-[#94A3B8]">
                    Updates every card across Codex, Deck Builder &amp; Match hover
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    resetThemeToClassic();
                    setStudioNotice('Reset global skin to canonical Classic print defaults.');
                  }}
                  className="inline-flex items-center gap-1 rounded border border-[#475569] bg-[#0F172A] px-2 py-1 text-[11px] text-[#CBD5E1] hover:text-[#F8FAFC] cursor-pointer"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                  <span>Reset Defaults</span>
                </button>
              </div>

              <div className="space-y-2.5 rounded-lg border border-[#334155] bg-[#0F172A] p-3">
                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#CBD5E1]">Outer White Trim Margin</span>
                    <span className="font-mono text-[#FDE68A]">{theme.outerTrimWidth}px</span>
                  </div>
                  <input
                    type="range"
                    min={8}
                    max={30}
                    step={1}
                    value={theme.outerTrimWidth}
                    onChange={(e) => updateTheme({ outerTrimWidth: Number(e.target.value) })}
                    className="w-full accent-[#D97706]"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#CBD5E1]">Title Font Scale</span>
                    <span className="font-mono text-[#FDE68A]">
                      {Math.round(theme.titleFontScale * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.8}
                    max={1.25}
                    step={0.02}
                    value={theme.titleFontScale}
                    onChange={(e) => updateTheme({ titleFontScale: Number(e.target.value) })}
                    className="w-full accent-[#D97706]"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#CBD5E1]">Stat Rail Scale</span>
                    <span className="font-mono text-[#FDE68A]">
                      {Math.round(theme.statFontScale * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.8}
                    max={1.25}
                    step={0.02}
                    value={theme.statFontScale}
                    onChange={(e) => updateTheme({ statFontScale: Number(e.target.value) })}
                    className="w-full accent-[#D97706]"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#CBD5E1]">Rules &amp; Effects Text Scale</span>
                    <span className="font-mono text-[#FDE68A]">
                      {Math.round(theme.effectsFontScale * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.8}
                    max={1.25}
                    step={0.02}
                    value={theme.effectsFontScale}
                    onChange={(e) => updateTheme({ effectsFontScale: Number(e.target.value) })}
                    className="w-full accent-[#D97706]"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#CBD5E1]">Text Box Corner Radius</span>
                    <span className="font-mono text-[#FDE68A]">{theme.boxCornerRadius}px</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={18}
                    step={1}
                    value={theme.boxCornerRadius}
                    onChange={(e) => updateTheme({ boxCornerRadius: Number(e.target.value) })}
                    className="w-full accent-[#D97706]"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#CBD5E1]">Text Box Black Outline Width</span>
                    <span className="font-mono text-[#FDE68A]">{theme.boxBorderWidth}px</span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={6}
                    step={0.5}
                    value={theme.boxBorderWidth}
                    onChange={(e) => updateTheme({ boxBorderWidth: Number(e.target.value) })}
                    className="w-full accent-[#D97706]"
                  />
                </label>

                <label className="block space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#CBD5E1]">Text Box Opacity</span>
                    <span className="font-mono text-[#FDE68A]">
                      {Math.round(theme.boxOpacity * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.76}
                    max={1}
                    step={0.02}
                    value={theme.boxOpacity}
                    onChange={(e) => updateTheme({ boxOpacity: Number(e.target.value) })}
                    className="w-full accent-[#D97706]"
                  />
                </label>

                <div className="space-y-2 border-t border-[#334155] pt-2.5">
                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[#CBD5E1]">Show Empty Stat Labels (Classic Print)</span>
                    <input
                      type="checkbox"
                      checked={theme.showEmptyStatLabels}
                      onChange={(e) => updateTheme({ showEmptyStatLabels: e.target.checked })}
                      className="accent-[#D97706]"
                    />
                  </label>

                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[#CBD5E1]">Contrast Pills Behind Stats</span>
                    <input
                      type="checkbox"
                      checked={theme.statBackingPills}
                      onChange={(e) => updateTheme({ statBackingPills: e.target.checked })}
                      className="accent-[#D97706]"
                    />
                  </label>

                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[#CBD5E1]">Inline Loyalty Icons on Rules Cards</span>
                    <input
                      type="checkbox"
                      checked={theme.inlineLoyaltyIconsOnRules}
                      onChange={(e) =>
                        updateTheme({ inlineLoyaltyIconsOnRules: e.target.checked })
                      }
                      className="accent-[#D97706]"
                    />
                  </label>

                  <label className="flex items-center justify-between gap-2 cursor-pointer">
                    <span className="text-[#CBD5E1]">Floating Card Hover Preview in Matches</span>
                    <input
                      type="checkbox"
                      checked={theme.showMatchHoverCard}
                      onChange={(e) => updateTheme({ showMatchHoverCard: e.target.checked })}
                      className="accent-[#D97706]"
                    />
                  </label>
                </div>
              </div>

              {/* Faction Background Palette (Style Standards) */}
              <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-3 space-y-2">
                <p className="font-semibold text-[#E2E8F0]">Faction Card Background Palette</p>
                <div className="grid grid-cols-2 gap-2">
                  {ALL_FACTIONS.map((f) => {
                    const hex = theme.factionColors[f] ?? STYLE_STANDARDS_FACTION_HEX[f];
                    return (
                      <label
                        key={f}
                        className="flex items-center justify-between gap-1.5 rounded border border-[#334155] bg-[#1E293B] px-2 py-1"
                      >
                        <span className="truncate text-[11px] text-[#CBD5E1]">{f}</span>
                        <input
                          type="color"
                          value={hex}
                          onChange={(e) =>
                            updateTheme({
                              factionColors: {
                                ...theme.factionColors,
                                [f]: e.target.value,
                              },
                            })
                          }
                          className="h-5 w-7 cursor-pointer rounded border-0 bg-transparent p-0"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {rightTab === 'export' && (
            <div className="space-y-3.5 text-xs">
              <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-3 space-y-2.5">
                <h2 className="font-bold text-[#F8FAFC]">Export Finished Card PNG</h2>
                <p className="text-[11px] text-[#94A3B8]">
                  Renders <strong className="text-[#E2E8F0]">{activeCard.name}</strong> (
                  {activeCard.id}) via a crisp 2D canvas compositor with zero external dependencies.
                </p>

                <label className="block space-y-1">
                  <span className="text-[11px] text-[#94A3B8]">Output Resolution</span>
                  <select
                    value={exportScale}
                    onChange={(e) => setExportScale(Number(e.target.value))}
                    className="w-full rounded border border-[#334155] bg-[#1E293B] px-2.5 py-1.5 text-xs text-[#F8FAFC]"
                  >
                    <option value={1}>1× Web Standard (500 × 700 px)</option>
                    <option value={1.5}>1.5× High-Def Digital (750 × 1050 px)</option>
                    <option value={2}>2× Print 300-DPI Master (1000 × 1400 px)</option>
                  </select>
                </label>

                <button
                  type="button"
                  onClick={handleDownloadCurrentPng}
                  disabled={isExportingPng}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-md bg-[#D97706] px-3 py-2 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-50 cursor-pointer"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>
                    {isExportingPng ? 'Rendering PNG…' : `Download ${activeCard.id}.png`}
                  </span>
                </button>
              </div>

              <div className="rounded-lg border border-[#334155] bg-[#0F172A] p-3 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="font-bold text-[#F8FAFC]">Skin &amp; Art Framing JSON</h3>
                  <button
                    type="button"
                    onClick={handleCopyConfigJson}
                    className="inline-flex items-center gap-1 rounded border border-[#475569] bg-[#1E293B] px-2 py-1 text-[11px] text-[#E2E8F0] hover:border-[#D97706] cursor-pointer"
                  >
                    <Copy className="h-3 w-3" aria-hidden="true" />
                    <span>Copy Current JSON</span>
                  </button>
                </div>
                <textarea
                  rows={7}
                  value={configJsonDraft}
                  onChange={(e) => setConfigJsonDraft(e.target.value)}
                  placeholder='Click "Copy Current JSON" to inspect your theme + per-card art overrides, or paste JSON here to import…'
                  className="w-full rounded border border-[#334155] bg-[#1E293B] p-2 font-mono text-[11px] text-[#E2E8F0]"
                />
                <button
                  type="button"
                  disabled={!configJsonDraft.trim()}
                  onClick={handleApplyConfigJson}
                  className="w-full rounded-md border border-[#16A34A]/60 bg-[#14532D]/50 px-3 py-1.5 text-xs font-semibold text-[#86EFAC] hover:bg-[#16A34A]/30 disabled:opacity-40 cursor-pointer"
                >
                  Import &amp; Apply Visual Config JSON
                </button>
              </div>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
