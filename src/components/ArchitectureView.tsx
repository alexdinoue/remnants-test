import { ALL_FACTIONS, FACTION_DESCRIPTORS } from '../engine/factions';
import { CANONICAL_TAB_NAMES, type RemnantsDataset, type RemnantsTabName } from '../data/tabs';

interface ArchitectureViewProps {
  dataset: RemnantsDataset;
  onOpenTabInImporter: (tab: RemnantsTabName) => void;
  onOpenHarness: () => void;
}

const DISCUSSION_TOPICS = [
  {
    number: '01',
    title: 'Remaining Rules Tabs to Prioritize',
    question:
      'We now have your full Card List plus all 8 Faction Rules and Keywords cards. Uploading "General Turn Order", "Battle Order", "Reply and SPD", and "Deck Rules" next will let us lock down exact timing edge cases (e.g. OPT tracking, damage step triggers, and hand size limits).',
  },
  {
    number: '02',
    title: 'Card Effect Scripting Strategy',
    question:
      'Across 240+ playable cards, ~70% share structured grammar like "(Play):", "G/R (Exh):", "S (Auto):", "Drain X", "Bury X", "Age", and "Consume X". Should we build a hybrid effect engine (automated hooks for common verbs + interactive Tabletop-style prompt choices for complex cards) or script one faction completely first (e.g. Kingdom vs. Arena)?',
  },
  {
    number: '03',
    title: 'GitHub Repo & Asset Pipeline',
    question:
      'Your Card List CSV references local Windows paths for faction SVGs and card PNGs. For a clean GitHub repo, we can normalize those to repo-relative asset paths (e.g., assets/cards/SR001.png) and store the Export Repo JSON output as data/remnants-dataset.json.',
  },
  {
    number: '04',
    title: 'Desktop Packaging Timing (Tauri vs. Electron)',
    question:
      'The rules engine and CSV/JSON data pipeline have zero browser or React imports. Once local hotseat matches feel solid in the browser, wrapping this exact Vite build in Tauri (lightweight ~10MB installer) or Electron gives you a native Windows/macOS/Linux desktop build with zero engine rewrites.',
  },
];

export function ArchitectureView({
  dataset,
  onOpenTabInImporter,
  onOpenHarness,
}: ArchitectureViewProps) {
  const highPriorityTabs: RemnantsTabName[] = [
    'General Turn Order',
    'Battle Order',
    'Reply and SPD',
    'Deck Rules',
    'General Keywords',
    'Faction Systems',
  ];

  return (
    <div className="mx-auto max-w-[1440px] px-6 py-10 space-y-12">
      {/* Header */}
      <section className="flex flex-wrap items-end justify-between gap-4 border-b border-[#334155] pb-5">
        <div className="space-y-2">
          <p className="text-sm text-[#94A3B8]">
            System Blueprint · Web-First Core · Desktop-Ready Boundary
          </p>
          <h1 className="text-3xl font-bold text-[#F8FAFC]">
            Engine Architecture &amp; Next-Step Dialogue
          </h1>
        </div>
        <button
          type="button"
          onClick={onOpenHarness}
          className="rounded-md bg-[#D97706] px-4 py-2 text-sm font-medium text-[#0F172A] hover:bg-[#F59E0B] transition-colors whitespace-nowrap cursor-pointer"
        >
          Test in Rules Harness
        </button>
      </section>

      {/* Architectural Layer Diagram */}
      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-[#F8FAFC]">
          Decoupled Three-Layer Boundary
        </h2>
        <div className="grid grid-cols-1 gap-6 md:grid-cols-3">
          <div className="rounded-lg border border-[#334155] bg-[#1E293B] p-6 space-y-2">
            <p className="font-mono text-xs text-[#D97706]">Layer 01 · Pure Data Pipeline</p>
            <h3 className="text-base font-semibold text-[#F8FAFC]">
              Spreadsheet Ingestion &amp; Normalization
            </h3>
            <p className="text-sm leading-relaxed text-[#CBD5E1]">
              RFC-4180 CSV/TSV parser and Card List normalizer with zero DOM dependencies. Converts Google Sheets exports into typed CardDefinition records, validates Chronites linked_card_id pairs, and exports a deterministic JSON snapshot for GitHub version control.
            </p>
          </div>
          <div className="rounded-lg border border-[#334155] bg-[#1E293B] p-6 space-y-2">
            <p className="font-mono text-xs text-[#D97706]">Layer 02 · Headless Rules Engine</p>
            <h3 className="text-base font-semibold text-[#F8FAFC]">
              Immutable State Reducer &amp; Faction Hooks
            </h3>
            <p className="text-sm leading-relaxed text-[#CBD5E1]">
              Pure dispatch(state, action) reducer verified by fast Node unit tests. Enforces the 4-point Loyalty cap, Zal Tax T, 5×2 spatial protection, Speed Floor Reply Chain (LIFO), DUR ticking, and composable faction hooks (Kingdom LV, Arena caps/Crowd, Chronites Age/Revert).
            </p>
          </div>
          <div className="rounded-lg border border-[#334155] bg-[#1E293B] p-6 space-y-2">
            <p className="font-mono text-xs text-[#D97706]">Layer 03 · Interchangeable Shell</p>
            <h3 className="text-base font-semibold text-[#F8FAFC]">
              Web Prototype Today → Desktop Later
            </h3>
            <p className="text-sm leading-relaxed text-[#CBD5E1]">
              React renders state snapshots and dispatches typed MatchActions. Keeping all rules out of UI components means this exact bundle can be wrapped in Tauri or Electron for desktop—or hooked into a multiplayer WebSocket server—without rewriting rules logic.
            </p>
          </div>
        </div>
      </section>

      {/* Faction Hook Registry Table */}
      <section className="space-y-4">
        <div className="border-b border-[#334155] pb-3">
          <h2 className="text-xl font-semibold text-[#F8FAFC]">
            Composable Faction Hook Matrix
          </h2>
          <p className="mt-1 text-sm text-[#94A3B8]">
            Because Remnants allows split-Loyalty decks, every faction registers independent rule hooks rather than monolithic subclasses.
          </p>
        </div>

        <div className="overflow-x-auto rounded-lg border border-[#334155] bg-[#1E293B]">
          <table className="w-full border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[#334155] text-xs text-[#94A3B8]">
                <th className="px-4 py-3 font-medium">Faction</th>
                <th className="px-4 py-3 font-medium">Resource System</th>
                <th className="px-4 py-3 font-medium">Active Foundation Hooks</th>
                <th className="px-4 py-3 font-medium">Next Rules to Implement</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#334155]">
              {ALL_FACTIONS.map((faction) => {
                const desc = FACTION_DESCRIPTORS[faction];
                return (
                  <tr key={faction} className="align-top hover:bg-[#263347]/50">
                    <td className="px-4 py-3 font-medium text-[#F8FAFC] whitespace-nowrap">
                      {faction}
                    </td>
                    <td className="px-4 py-3 font-mono text-xs text-[#D97706] whitespace-nowrap">
                      {desc.resourceName}
                    </td>
                    <td className="px-4 py-3 text-xs text-[#CBD5E1]">
                      <ul className="list-disc pl-4 space-y-1">
                        {desc.implementedHooks.map((h) => (
                          <li key={h}>{h}</li>
                        ))}
                      </ul>
                    </td>
                    <td className="px-4 py-3 text-xs text-[#94A3B8]">
                      <ul className="list-disc pl-4 space-y-1">
                        {desc.pendingRulesTabs.map((p) => (
                          <li key={p}>{p}</li>
                        ))}
                      </ul>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* High-Priority Missing Tabs + Open Design Dialogue */}
      <section className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        <div className="lg:col-span-5 space-y-4">
          <h2 className="text-xl font-semibold text-[#F8FAFC]">
            Recommended Next Tabs to Import
          </h2>
          <p className="text-sm text-[#94A3B8]">
            Out of {CANONICAL_TAB_NAMES.length} total tabs, these six define the universal turn, battle, and keyword rules needed before full card automation.
          </p>
          <div className="divide-y divide-[#334155] rounded-lg border border-[#334155] bg-[#1E293B]">
            {highPriorityTabs.map((tab) => {
              const loaded = dataset.tabs[tab].status === 'loaded';
              return (
                <div key={tab} className="flex items-center justify-between gap-4 px-4 py-3">
                  <div>
                    <p className="text-sm font-medium text-[#F8FAFC]">{tab}</p>
                    <p className={`text-xs ${loaded ? 'text-[#16A34A]' : 'text-[#94A3B8]'}`}>
                      {loaded ? `Loaded (${dataset.tabs[tab].rows.length} rows)` : 'Awaiting import'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onOpenTabInImporter(tab)}
                    className="text-xs font-medium text-[#D97706] hover:text-[#F59E0B] hover:underline whitespace-nowrap cursor-pointer"
                  >
                    {loaded ? 'Inspect' : 'Import'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-7 space-y-4">
          <h2 className="text-xl font-semibold text-[#F8FAFC]">
            Open Decisions for Our Next Discussion
          </h2>
          <div className="space-y-3">
            {DISCUSSION_TOPICS.map((topic) => (
              <div
                key={topic.number}
                className="rounded-lg border border-[#334155] bg-[#1E293B] p-5 space-y-1.5"
              >
                <h3 className="text-sm font-semibold text-[#F8FAFC]">
                  {topic.number}. {topic.title}
                </h3>
                <p className="text-sm leading-relaxed text-[#CBD5E1]">{topic.question}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
