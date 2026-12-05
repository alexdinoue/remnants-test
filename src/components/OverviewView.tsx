import { ArrowRight } from 'lucide-react';
import {
  CANONICAL_TAB_NAMES,
  extractWelcomeOverview,
  type RemnantsDataset,
  type RemnantsTabName,
} from '../data/tabs';
import { ALL_FACTIONS, FACTION_DESCRIPTORS } from '../engine/factions';

interface OverviewViewProps {
  dataset: RemnantsDataset;
  onOpenTabInImporter: (tabName: RemnantsTabName) => void;
  onOpenHarness: () => void;
}

export function OverviewView({
  dataset,
  onOpenTabInImporter,
  onOpenHarness,
}: OverviewViewProps) {
  const overview = extractWelcomeOverview(dataset);
  const loadedCount = CANONICAL_TAB_NAMES.filter(
    (t) => dataset.tabs[t].status === 'loaded'
  ).length;

  const factionCardCounts = Object.fromEntries(
    ALL_FACTIONS.map((faction) => [
      faction,
      dataset.playableCards.filter((c) => c.faction === faction).length,
    ])
  );

  return (
    <div className="mx-auto max-w-[1440px] px-6 py-10 space-y-12">
      {/* Hero / Project Brief */}
      <section className="grid grid-cols-1 gap-8 lg:grid-cols-12 lg:items-start">
        <div className="lg:col-span-8 space-y-4">
          <p className="text-sm text-[#94A3B8]">
            Prototype Foundation · Pure TypeScript Engine · Web-First Workbench
          </p>
          <h1 className="text-3xl font-bold tracking-tight text-[#F8FAFC] sm:text-4xl">
            Remnants Rules Engine &amp; Data Table Foundation
          </h1>
          <p className="max-w-3xl text-base leading-relaxed text-[#CBD5E1]">
            {overview.subtitle}
          </p>
          {overview.introParagraphs.length > 0 && (
            <p className="max-w-3xl text-sm leading-relaxed text-[#94A3B8]">
              {overview.introParagraphs[0]}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-4 pt-2">
            <button
              type="button"
              onClick={onOpenHarness}
              className="inline-flex items-center gap-2 rounded-md bg-[#D97706] px-5 py-2.5 text-sm font-medium text-[#0F172A] hover:bg-[#F59E0B] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>Open Rules Harness</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => onOpenTabInImporter('General Turn Order')}
              className="inline-flex items-center gap-2 rounded-md border border-[#334155] bg-[#1E293B] px-5 py-2.5 text-sm font-medium text-[#F8FAFC] hover:border-[#475569] hover:bg-[#263347] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span>
                {loadedCount === CANONICAL_TAB_NAMES.length
                  ? `Inspect Data Table (${loadedCount}/${CANONICAL_TAB_NAMES.length})`
                  : 'Import Remaining Tabs'}
              </span>
            </button>
          </div>
        </div>

        {/* Summary Metrics Strip (Single-Elevation, Unboxed Dividers) */}
        <div className="lg:col-span-4 rounded-lg border border-[#334155] bg-[#1E293B] p-6">
          <h2 className="text-sm font-semibold text-[#F8FAFC]">Dataset Readiness</h2>
          <dl className="mt-4 divide-y divide-[#334155] text-sm">
            <div className="flex items-center justify-between py-2.5">
              <dt className="text-[#94A3B8]">Spreadsheet Tabs Loaded</dt>
              <dd className="font-mono tabular-nums font-medium text-[#F8FAFC]">
                {loadedCount} / {CANONICAL_TAB_NAMES.length}
              </dd>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <dt className="text-[#94A3B8]">Playable Cards Parsed</dt>
              <dd className="font-mono tabular-nums font-medium text-[#F8FAFC]">
                {dataset.playableCards.length}
              </dd>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <dt className="text-[#94A3B8]">Faction Rules &amp; Keywords</dt>
              <dd className="font-mono tabular-nums font-medium text-[#F8FAFC]">
                {dataset.rulesCards.length}
              </dd>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <dt className="text-[#94A3B8]">Card Back Tokens</dt>
              <dd className="font-mono tabular-nums font-medium text-[#F8FAFC]">
                {dataset.backCards.length}
              </dd>
            </div>
            <div className="flex items-center justify-between py-2.5">
              <dt className="text-[#94A3B8]">Schema Validation Errors</dt>
              <dd className="font-mono tabular-nums font-medium text-[#16A34A]">
                {dataset.cardDiagnostics.filter((d) => d.severity === 'error').length}
              </dd>
            </div>
          </dl>
        </div>
      </section>

      {/* Three Core Mechanical Pillars */}
      <section className="space-y-4">
        <div className="border-b border-[#334155] pb-3">
          <h2 className="text-xl font-semibold text-[#F8FAFC]">Core Engine Pillars</h2>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Parsed from Welcome to Remnants and wired directly into the pure TypeScript reducer.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
          {overview.pillars.map((pillar) => (
            <div
              key={pillar.title}
              className="rounded-lg border border-[#334155] bg-[#1E293B] p-6 space-y-3"
            >
              <h3 className="text-base font-semibold text-[#F8FAFC]">{pillar.title}</h3>
              <div className="space-y-2 text-sm leading-relaxed text-[#CBD5E1]">
                {pillar.points.map((pt, idx) => (
                  <p key={idx}>{pt}</p>
                ))}
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Seven Factions + Zal Atlas */}
      <section className="space-y-4">
        <div className="border-b border-[#334155] pb-3">
          <h2 className="text-xl font-semibold text-[#F8FAFC]">
            Seven Factions &amp; Zal Engine Atlas
          </h2>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Card counts reflect the live normalized Card List dataset currently loaded in memory.
          </p>
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-4">
          {ALL_FACTIONS.map((faction) => {
            const desc = FACTION_DESCRIPTORS[faction];
            const brief = overview.factionBriefs.find(
              (b) => b.name.toLowerCase() === faction.toLowerCase()
            );
            const count = factionCardCounts[faction] ?? 0;

            return (
              <div
                key={faction}
                className="flex flex-col justify-between rounded-lg border border-[#334155] bg-[#1E293B] p-5 space-y-3"
              >
                <div className="space-y-2">
                  <div className="flex items-baseline justify-between gap-2">
                    <h3 className="text-base font-semibold text-[#F8FAFC]">{faction}</h3>
                    <span className="font-mono text-xs tabular-nums text-[#94A3B8]">
                      {count} cards
                    </span>
                  </div>
                  <p className="text-xs text-[#D97706]">{desc.resourceName}</p>
                  <p className="text-sm leading-relaxed text-[#CBD5E1]">
                    {brief?.description ?? desc.summary}
                  </p>
                </div>
                <div className="border-t border-[#334155] pt-3 text-xs text-[#94A3B8]">
                  Hooks active: {desc.implementedHooks.length}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Canonical Spreadsheet Readiness Table */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-4 border-b border-[#334155] pb-3">
          <div>
            <h2 className="text-xl font-semibold text-[#F8FAFC]">
              {CANONICAL_TAB_NAMES.length}-Tab Data Table Checklist
            </h2>
            <p className="mt-1 text-sm text-[#94A3B8]">
              Select any tab to inspect loaded rows or paste/upload its CSV or TSV export (Faction Rules &amp; Keywords live canonically inside Card List).
            </p>
          </div>
          <p className="font-mono text-xs tabular-nums text-[#94A3B8]">
            {loadedCount} Loaded · {CANONICAL_TAB_NAMES.length - loadedCount} Awaiting import
          </p>
        </div>

        <div className="overflow-x-auto rounded-lg border border-[#334155] bg-[#1E293B]">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#334155] text-xs text-[#94A3B8]">
                <th className="px-4 py-3 font-medium">#</th>
                <th className="px-4 py-3 font-medium">Tab Name</th>
                <th className="px-4 py-3 font-medium">Status</th>
                <th className="px-4 py-3 font-medium">Source</th>
                <th className="px-4 py-3 text-right font-medium">Rows</th>
                <th className="px-4 py-3 text-right font-medium">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#334155]">
              {CANONICAL_TAB_NAMES.map((tabName, index) => {
                const entry = dataset.tabs[tabName];
                const isLoaded = entry.status === 'loaded';
                return (
                  <tr
                    key={tabName}
                    className="hover:bg-[#263347]/60 transition-colors"
                  >
                    <td className="px-4 py-2.5 font-mono text-xs tabular-nums text-[#94A3B8]">
                      {String(index + 1).padStart(2, '0')}
                    </td>
                    <td className="px-4 py-2.5 font-medium text-[#F8FAFC]">{tabName}</td>
                    <td className="px-4 py-2.5 text-xs">
                      <span className={isLoaded ? 'text-[#16A34A] font-medium' : 'text-[#94A3B8]'}>
                        {isLoaded ? 'Loaded' : 'Awaiting import'}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 text-xs text-[#94A3B8]">
                      {entry.source === 'seed'
                        ? 'Baked in repo'
                        : entry.source === 'derived'
                          ? 'Derived from Card List'
                          : entry.source === 'imported'
                            ? 'User imported'
                            : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-[#CBD5E1]">
                      {entry.rows.length}
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => onOpenTabInImporter(tabName)}
                        aria-label={`Open ${tabName} in Data Importer`}
                        className="text-xs font-medium text-[#D97706] hover:text-[#F59E0B] hover:underline cursor-pointer whitespace-nowrap"
                      >
                        {isLoaded ? 'Inspect / Replace' : 'Import CSV/TSV'}
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
