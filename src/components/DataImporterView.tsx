import { useMemo, useRef, useState } from 'react';
import { RotateCcw, Search, Upload } from 'lucide-react';
import { detectDelimiter, type Delimiter } from '../data/csvParser';
import {
  CANONICAL_TAB_NAMES,
  type RemnantsDataset,
  type RemnantsTabName,
} from '../data/tabs';
import { ALL_FACTIONS } from '../engine/factions';
import type { CardDefinition, FactionId } from '../engine/types';

interface DataImporterViewProps {
  dataset: RemnantsDataset;
  selectedTab: RemnantsTabName;
  onSelectTab: (tab: RemnantsTabName) => void;
  onImportTab: (tab: RemnantsTabName, rawText: string, delimiter?: Delimiter) => string | null;
  onImportRepoJson: (jsonText: string) => string | null;
  onResetDataset: () => void;
}

const DELIMITER_LABELS: Record<Delimiter, string> = {
  ',': 'Comma (CSV)',
  '\t': 'Tab (TSV / Sheets)',
  ';': 'Semicolon',
};

export function DataImporterView({
  dataset,
  selectedTab,
  onSelectTab,
  onImportTab,
  onImportRepoJson,
  onResetDataset,
}: DataImporterViewProps) {
  const [pasteInput, setPasteInput] = useState('');
  const [importFeedback, setImportFeedback] = useState<{
    kind: 'success' | 'error';
    text: string;
  } | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [factionFilter, setFactionFilter] = useState<FactionId | 'All'>('All');
  const [layoutFilter, setLayoutFilter] = useState<'playable' | 'rules' | 'back' | 'all'>('playable');
  const [inspectedCard, setInspectedCard] = useState<CardDefinition | null>(null);

  const tabFileInputRef = useRef<HTMLInputElement | null>(null);
  const jsonFileInputRef = useRef<HTMLInputElement | null>(null);

  const activeEntry = dataset.tabs[selectedTab];
  const detectedDelimiter = useMemo(
    () => (pasteInput.trim() ? detectDelimiter(pasteInput) : null),
    [pasteInput]
  );

  const handlePasteSubmit = () => {
    const err = onImportTab(selectedTab, pasteInput);
    if (err) {
      setImportFeedback({ kind: 'error', text: err });
    } else {
      setImportFeedback({
        kind: 'success',
        text: `Imported data into "${selectedTab}" and saved to local storage.`,
      });
      setPasteInput('');
    }
  };

  const handleTabFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const err = onImportTab(selectedTab, text);
    if (err) {
      setImportFeedback({ kind: 'error', text: err });
    } else {
      setImportFeedback({
        kind: 'success',
        text: `Loaded "${file.name}" into "${selectedTab}".`,
      });
    }
    e.target.value = '';
  };

  const handleRepoJsonUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const err = onImportRepoJson(text);
    if (err) {
      setImportFeedback({ kind: 'error', text: err });
    } else {
      setImportFeedback({
        kind: 'success',
        text: `Restored full Remnants dataset bundle from "${file.name}".`,
      });
    }
    e.target.value = '';
  };

  const filteredCards = useMemo(() => {
    if (selectedTab !== 'Card List') return [];
    let list =
      layoutFilter === 'playable'
        ? dataset.playableCards
        : layoutFilter === 'rules'
          ? dataset.rulesCards
          : layoutFilter === 'back'
            ? dataset.backCards
            : dataset.cards;

    if (factionFilter !== 'All') {
      list = list.filter((c) => c.faction === factionFilter);
    }

    const q = searchQuery.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.id.toLowerCase().includes(q) ||
          c.type.toLowerCase().includes(q) ||
          c.cost.toLowerCase().includes(q) ||
          c.effects.toLowerCase().includes(q)
      );
    }
    return list;
  }, [dataset, selectedTab, layoutFilter, factionFilter, searchQuery]);

  const filteredRawRows = useMemo(() => {
    if (selectedTab === 'Card List') return [];
    const q = searchQuery.trim().toLowerCase();
    if (!q) return activeEntry.rows;
    return activeEntry.rows.filter((row) =>
      row.some((cell) => cell.toLowerCase().includes(q))
    );
  }, [activeEntry.rows, selectedTab, searchQuery]);

  const loadedTabCount = CANONICAL_TAB_NAMES.filter(
    (name) => dataset.tabs[name].status === 'loaded'
  ).length;

  return (
    <div className="mx-auto max-w-[1440px] px-6 py-8">
      <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        {/* Left Sidebar: 19-Tab Selector & Bundle Actions */}
        <aside className="lg:col-span-3 space-y-6">
          <div className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 space-y-3">
            <div className="flex items-baseline justify-between">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Spreadsheet Tabs</h2>
              <span className="font-mono text-xs tabular-nums text-[#94A3B8]">
                {loadedTabCount} / {CANONICAL_TAB_NAMES.length}
              </span>
            </div>

            <nav aria-label="Remnants spreadsheet tabs" className="space-y-0.5">
              {CANONICAL_TAB_NAMES.map((tabName) => {
                const entry = dataset.tabs[tabName];
                const isSelected = tabName === selectedTab;
                const isLoaded = entry.status === 'loaded';
                return (
                  <button
                    key={tabName}
                    type="button"
                    onClick={() => {
                      onSelectTab(tabName);
                      setImportFeedback(null);
                      setSearchQuery('');
                    }}
                    className={`flex w-full items-center justify-between gap-2 rounded-md px-3 py-2 text-left text-xs transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#263347] text-[#F8FAFC] font-medium'
                        : 'text-[#CBD5E1] hover:bg-[#263347]/50 hover:text-[#F8FAFC]'
                    }`}
                  >
                    <span className="truncate">{tabName}</span>
                    <span
                      className={`font-mono tabular-nums shrink-0 ${
                        isLoaded ? 'text-[#16A34A]' : 'text-[#64748B]'
                      }`}
                    >
                      {isLoaded ? entry.rows.length : 'Empty'}
                    </span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 space-y-3">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">Repo Snapshot Controls</h2>
            <p className="text-xs leading-relaxed text-[#94A3B8]">
              Load a previously exported Remnants JSON bundle or reset back to the attached seed files.
            </p>
            <input
              ref={jsonFileInputRef}
              type="file"
              accept=".json,application/json"
              onChange={handleRepoJsonUpload}
              className="sr-only"
              aria-label="Upload Remnants Repo JSON file"
            />
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => jsonFileInputRef.current?.click()}
                className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs font-medium text-[#F8FAFC] hover:border-[#475569] transition-colors cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Load Repo JSON</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  onResetDataset();
                  setImportFeedback({
                    kind: 'success',
                    text: 'Reset dataset to attached Welcome and Card List seed data.',
                  });
                }}
                className="inline-flex w-full items-center justify-center gap-2 rounded-md border border-[#334155] px-3 py-2 text-xs font-medium text-[#94A3B8] hover:text-[#F8FAFC] hover:border-[#475569] transition-colors cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Reset to Seed Files</span>
              </button>
            </div>
          </div>
        </aside>

        {/* Right Workspace: Importer & Normalized Preview */}
        <div className="lg:col-span-9 space-y-6">
          <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-[#334155] pb-4">
            <div>
              <h1 className="text-2xl font-bold text-[#F8FAFC]">{selectedTab}</h1>
              <p className="mt-1 text-xs text-[#94A3B8]">
                <span className={activeEntry.status === 'loaded' ? 'text-[#16A34A] font-medium' : 'text-[#94A3B8]'}>
                  {activeEntry.status === 'loaded' ? 'Loaded' : 'Awaiting import'}
                </span>
                <span aria-hidden="true"> · </span>
                <span className="font-mono tabular-nums">{activeEntry.rows.length} rows</span>
                <span aria-hidden="true"> · </span>
                <span className="font-mono tabular-nums">{activeEntry.headers.length} columns</span>
                {activeEntry.delimiter && (
                  <>
                    <span aria-hidden="true"> · </span>
                    <span>{DELIMITER_LABELS[activeEntry.delimiter]}</span>
                  </>
                )}
              </p>
            </div>

            <div className="flex items-center gap-2">
              <input
                ref={tabFileInputRef}
                type="file"
                accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values"
                onChange={handleTabFileUpload}
                className="sr-only"
                aria-label={`Upload CSV or TSV file for ${selectedTab}`}
              />
              <button
                type="button"
                onClick={() => tabFileInputRef.current?.click()}
                className="inline-flex items-center gap-2 rounded-md border border-[#334155] bg-[#1E293B] px-4 py-2 text-xs font-medium text-[#F8FAFC] hover:border-[#475569] hover:bg-[#263347] transition-colors whitespace-nowrap cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Upload CSV / TSV File</span>
              </button>
            </div>
          </div>

          {importFeedback && (
            <div
              role="status"
              className={`rounded-md border px-4 py-3 text-sm ${
                importFeedback.kind === 'error'
                  ? 'border-[#DC2626]/60 bg-[#DC2626]/10 text-[#FCA5A5]'
                  : 'border-[#16A34A]/60 bg-[#16A34A]/10 text-[#86EFAC]'
              }`}
            >
              {importFeedback.text}
            </div>
          )}

          {/* Paste CSV/TSV Box */}
          <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="tab-paste-input" className="text-sm font-medium text-[#F8FAFC]">
                Paste CSV or Google Sheets rows for {selectedTab}
              </label>
              <span className="font-mono text-xs text-[#94A3B8]">
                {detectedDelimiter
                  ? `Detected: ${DELIMITER_LABELS[detectedDelimiter]}`
                  : 'Auto-detects comma, tab, or semicolon'}
              </span>
            </div>
            <textarea
              id="tab-paste-input"
              rows={4}
              value={pasteInput}
              onChange={(e) => setPasteInput(e.target.value)}
              placeholder={`Copy cells directly from your "${selectedTab}" Google Sheet tab (including header row) and paste here...`}
              className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2.5 font-mono text-xs text-[#F8FAFC] placeholder:text-[#64748B]"
            />
            <div className="flex items-center justify-between gap-4">
              <p className="text-xs text-[#94A3B8]">
                Supports RFC-4180 quoted multi-line cells and escaped quotes.
              </p>
              <button
                type="button"
                onClick={handlePasteSubmit}
                className="rounded-md bg-[#D97706] px-4 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F59E0B] transition-colors whitespace-nowrap cursor-pointer"
              >
                Import Tab Data
              </button>
            </div>
          </section>

          {/* Normalized Card List Explorer */}
          {selectedTab === 'Card List' ? (
            <section className="space-y-4">
              {/* Filter Bar */}
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex flex-wrap items-center gap-1 rounded-md border border-[#334155] bg-[#1E293B] p-1">
                  {(
                    [
                      { id: 'playable', label: `Playable (${dataset.playableCards.length})` },
                      { id: 'rules', label: `Rules (${dataset.rulesCards.length})` },
                      { id: 'back', label: `Backs (${dataset.backCards.length})` },
                      { id: 'all', label: `All (${dataset.cards.length})` },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setLayoutFilter(opt.id)}
                      className={`rounded px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                        layoutFilter === opt.id
                          ? 'bg-[#0F172A] text-[#F8FAFC]'
                          : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-3">
                  <label htmlFor="importer-faction-filter" className="sr-only">
                    Filter by faction
                  </label>
                  <select
                    id="importer-faction-filter"
                    value={factionFilter}
                    onChange={(e) => setFactionFilter(e.target.value as FactionId | 'All')}
                    className="rounded-md border border-[#334155] bg-[#1E293B] px-3 py-2 text-xs text-[#F8FAFC]"
                  >
                    <option value="All">All Factions</option>
                    {ALL_FACTIONS.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>

                  <div className="relative">
                    <Search
                      className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[#94A3B8]"
                      aria-hidden="true"
                    />
                    <label htmlFor="importer-search" className="sr-only">
                      Search cards
                    </label>
                    <input
                      id="importer-search"
                      type="search"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder="Search name, ID, cost, effect..."
                      className="w-64 rounded-md border border-[#334155] bg-[#1E293B] py-2 pl-8 pr-3 text-xs text-[#F8FAFC] placeholder:text-[#64748B]"
                    />
                  </div>
                </div>
              </div>

              {/* Schema Diagnostics (if any) */}
              {dataset.cardDiagnostics.length > 0 && (
                <div className="rounded-md border border-[#D97706]/50 bg-[#D97706]/10 p-4 space-y-1.5">
                  <h3 className="text-xs font-semibold text-[#FCD34D]">
                    Schema Diagnostics ({dataset.cardDiagnostics.length})
                  </h3>
                  <ul className="space-y-1 text-xs text-[#FDE68A]">
                    {dataset.cardDiagnostics.slice(0, 6).map((d, idx) => (
                      <li key={idx} className="font-mono">
                        [{d.severity.toUpperCase()}] {d.cardId}: {d.message}
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Card Inspector Drawer when a row is selected */}
              {inspectedCard && (
                <div className="rounded-lg border border-[#D97706]/60 bg-[#1E293B] p-5 space-y-3">
                  <div className="flex items-start justify-between gap-4">
                    <div>
                      <p className="font-mono text-xs text-[#94A3B8]">
                        {inspectedCard.id}
                        {inspectedCard.linkedCardId ? ` ↔ ${inspectedCard.linkedCardId}` : ''} ·{' '}
                        {inspectedCard.faction} · {inspectedCard.region} · {inspectedCard.type}
                      </p>
                      <h3 className="mt-1 text-lg font-semibold text-[#F8FAFC]">
                        {inspectedCard.name}
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => setInspectedCard(null)}
                      className="text-xs text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                    >
                      Close
                    </button>
                  </div>
                  <p className="font-mono text-xs tabular-nums text-[#CBD5E1]">
                    LR {inspectedCard.loyaltyLevel ?? '—'} · Cost {inspectedCard.cost || '—'} · ATK{' '}
                    {inspectedCard.atk ?? '—'} · HP {inspectedCard.hp ?? '—'} · SPD{' '}
                    {inspectedCard.spd ?? '0 (default)'} · DUR {inspectedCard.dur ?? '—'}
                  </p>
                  <pre className="whitespace-pre-wrap rounded-md border border-[#334155] bg-[#0F172A] p-3 font-sans text-sm leading-relaxed text-[#E2E8F0]">
                    {inspectedCard.effects || '(No card effect text — Textless card)'}
                  </pre>
                </div>
              )}

              {/* Normalized Card Grid */}
              <div className="overflow-x-auto rounded-lg border border-[#334155] bg-[#1E293B]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#334155] text-[#94A3B8]">
                      <th className="px-3 py-2.5 font-medium">ID</th>
                      <th className="px-3 py-2.5 font-medium">Name</th>
                      <th className="px-3 py-2.5 font-medium">Faction</th>
                      <th className="px-3 py-2.5 font-medium">Region / Type</th>
                      <th className="px-3 py-2.5 text-right font-medium">LR</th>
                      <th className="px-3 py-2.5 font-medium">Cost</th>
                      <th className="px-3 py-2.5 text-right font-medium">ATK</th>
                      <th className="px-3 py-2.5 text-right font-medium">HP</th>
                      <th className="px-3 py-2.5 text-right font-medium">SPD</th>
                      <th className="px-3 py-2.5 text-right font-medium">DUR</th>
                      <th className="px-3 py-2.5 text-right font-medium">Details</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#334155]">
                    {filteredCards.slice(0, 120).map((card) => (
                      <tr
                        key={`${card.id}-${card.num}`}
                        className="hover:bg-[#263347]/60 transition-colors"
                      >
                        <td className="px-3 py-2 font-mono tabular-nums text-[#94A3B8] whitespace-nowrap">
                          {card.id}
                          {card.linkedCardId ? `↔${card.linkedCardId}` : ''}
                        </td>
                        <td className="px-3 py-2 font-medium text-[#F8FAFC] whitespace-nowrap">
                          {card.name}
                        </td>
                        <td className="px-3 py-2 text-[#CBD5E1] whitespace-nowrap">
                          {card.faction}
                        </td>
                        <td className="px-3 py-2 text-[#94A3B8] whitespace-nowrap">
                          {card.region} · {card.type}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-[#CBD5E1]">
                          {card.loyaltyLevel ?? '—'}
                        </td>
                        <td className="px-3 py-2 font-mono tabular-nums text-[#D97706] whitespace-nowrap">
                          {card.cost || '—'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-[#CBD5E1]">
                          {card.atk ?? '—'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-[#CBD5E1]">
                          {card.hp ?? '—'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-[#CBD5E1]">
                          {card.spd ?? '—'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-[#CBD5E1]">
                          {card.dur ?? '—'}
                        </td>
                        <td className="px-3 py-2 text-right whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => setInspectedCard(card)}
                            aria-label={`Inspect ${card.name}`}
                            className="text-[#D97706] hover:text-[#F59E0B] hover:underline cursor-pointer"
                          >
                            Inspect
                          </button>
                        </td>
                      </tr>
                    ))}
                    {filteredCards.length === 0 && (
                      <tr>
                        <td colSpan={11} className="px-4 py-8 text-center text-[#94A3B8]">
                          No cards match your current filters.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
              {filteredCards.length > 120 && (
                <p className="text-xs text-[#94A3B8]">
                  Showing first 120 of {filteredCards.length} matching cards. Use the search or faction filter to narrow down.
                </p>
              )}
            </section>
          ) : activeEntry.status === 'loaded' ? (
            /* Generic Tab Preview */
            <section className="space-y-4">
              <div className="flex items-center justify-between gap-4">
                <p className="text-xs text-[#94A3B8]">
                  Showing {filteredRawRows.length} of {activeEntry.rows.length} parsed rows.
                </p>
                <div className="relative">
                  <Search
                    className="pointer-events-none absolute left-3 top-2.5 h-3.5 w-3.5 text-[#94A3B8]"
                    aria-hidden="true"
                  />
                  <label htmlFor="raw-tab-search" className="sr-only">
                    Filter rows in {selectedTab}
                  </label>
                  <input
                    id="raw-tab-search"
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Filter rows..."
                    className="w-60 rounded-md border border-[#334155] bg-[#1E293B] py-2 pl-8 pr-3 text-xs text-[#F8FAFC] placeholder:text-[#64748B]"
                  />
                </div>
              </div>

              <div className="overflow-x-auto rounded-lg border border-[#334155] bg-[#1E293B]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#334155] text-[#94A3B8]">
                      {activeEntry.headers.map((header, idx) => (
                        <th key={idx} className="px-3 py-2.5 font-medium whitespace-nowrap">
                          {header || `Column ${idx + 1}`}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#334155]">
                    {filteredRawRows.slice(0, 100).map((row, rowIdx) => (
                      <tr key={rowIdx} className="hover:bg-[#263347]/60 align-top">
                        {activeEntry.headers.map((_, colIdx) => (
                          <td
                            key={colIdx}
                            className="max-w-md whitespace-pre-wrap px-3 py-2.5 text-[#CBD5E1]"
                          >
                            {row[colIdx] ?? ''}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : (
            /* Empty State for Un-imported Tab */
            <section className="rounded-lg border border-dashed border-[#334155] bg-[#1E293B]/50 px-6 py-12 text-center space-y-3">
              <h3 className="text-base font-semibold text-[#F8FAFC]">
                No data imported for {selectedTab} yet
              </h3>
              <p className="mx-auto max-w-lg text-sm text-[#94A3B8]">
                Export this tab as CSV from Google Sheets (or copy all cells directly) and paste it into the box above. Once imported, it will be saved locally and included in your GitHub-ready Repo JSON export.
              </p>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
