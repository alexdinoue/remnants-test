import { getScriptedCardCount } from '../engine/effects';
import { ALL_FACTIONS, FACTION_DESCRIPTORS } from '../engine/factions';
import { CANONICAL_TAB_NAMES, type RemnantsDataset, type RemnantsTabName } from '../data/tabs';

interface ArchitectureViewProps {
  dataset: RemnantsDataset;
  onOpenTabInImporter: (tab: RemnantsTabName) => void;
  onOpenHarness: () => void;
}

const SCRIPTED_COUNT = getScriptedCardCount();

const ROADMAP_MILESTONES = [
  {
    number: '01',
    status: 'Completed',
    title: 'Strict Match & Phase State Machine + 17-Tab Seed',
    details:
      'All 17 canonical spreadsheet tabs and 270 playable cards (plus 16 canonical Faction Rules & Keywords cards in Card List) are baked into the repo seed. Pure engine enforces 40-card decks (max 4 copies, Leading Loyalty, Zal declaration), 10 starting HP, GS opening hands & Mulligan, Turn 1 battle restriction, exact S/D/G/C/R/E timing, Step 30 hand-limit discard prompts, immediate attacker exhaustion, 0 ATK attacks, initiator-first Reply priority, and OPT faction rules.',
  },
  {
    number: '02',
    status: 'Completed',
    title: 'Event & Prompt Effect Engine (Declarative Verbs)',
    details: `Declarative EffectOp pipeline, continuation-passing resolutionQueue, and interactive CHOOSE_TARGETS / CHOOSE_OPTION prompts now automate ${SCRIPTED_COUNT} core Remnants cards across Kingdom, Chronites, Arena, and Sorcerers—covering (Play), Phase (Auto), Board (Use)/(Exh), (Hand) abilities, deck search, modal choices, temporary stat modifiers, and mid-stack Counter/Dispel cancellation.`,
  },
  {
    number: '03',
    status: 'Completed',
    title: 'Vertical Slice Playable Matchup (Kingdom vs. Sorcerers)',
    details:
      'All 30 Kingdom cards (Pay discounts, Shelter, Tower immunity, Barrier redirect, Repair replay, Keep textless synergy, Firestorm barrage) and 24 Sorcerers cards (facedown MP conversion, Attach MP, Inactive Spells, Drain X, Mana Battery reserve, Starved Wraith Ruling #10, L1-L4 loyalty rules) are automated alongside strict Battle Order (- ATK / - HP) and all-6-phase (Auto) hooks.',
  },
  {
    number: '04',
    status: 'Next Up',
    title: 'Remaining Factions, Polish & Desktop Packaging (Tauri / Electron)',
    details:
      'Iterate on Kingdom and Sorcerers edge cases, expand automation to Chronites, Arena, Machines, Reanimators, Wilds, and Zal, and package the decoupled Vite bundle as a native desktop app via Tauri or connect multiplayer sync with zero engine rewrites.',
  },
];

export function ArchitectureView({
  dataset,
  onOpenTabInImporter,
  onOpenHarness,
}: ArchitectureViewProps) {
  const loadedCount = CANONICAL_TAB_NAMES.filter((t) => dataset.tabs[t].status === 'loaded').length;
  const coreRuleTabs: RemnantsTabName[] = [
    'Game Always General Rules',
    'General Game Order',
    'General Turn Order',
    'Battle Order',
    'Reply and SPD',
    'Deck Rules',
  ];

  return (
    <div className="mx-auto max-w-[1440px] px-6 py-10 space-y-12">
      {/* Header */}
      <section className="flex flex-wrap items-end justify-between gap-4 border-b border-[#334155] pb-5">
        <div className="space-y-2">
          <p className="text-sm text-[#94A3B8]">
            System Blueprint · {loadedCount}/{CANONICAL_TAB_NAMES.length} Tabs Baked In · Desktop-Ready Engine Boundary
          </p>
          <h1 className="text-3xl font-bold text-[#F8FAFC]">
            Engine Architecture &amp; Build Roadmap
          </h1>
        </div>
        <button
          type="button"
          onClick={onOpenHarness}
          className="rounded-md bg-[#D97706] px-4 py-2 text-sm font-medium text-[#0F172A] hover:bg-[#F59E0B] transition-colors whitespace-nowrap cursor-pointer"
        >
          Play Match in Harness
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
              17-Tab Seed &amp; Card Normalizer
            </h3>
            <p className="text-sm leading-relaxed text-[#CBD5E1]">
              All 17 active Remnants spreadsheet tabs are bundled in version-controlled JSON with zero DOM dependencies (outdated Faction Rules/Keywords tabs archived in favor of Card List rules cards). Supports live CSV/TSV overrides, Chronites linked_card_id validation, and deterministic Repo JSON export.
            </p>
          </div>
          <div className="rounded-lg border border-[#334155] bg-[#1E293B] p-6 space-y-2">
            <p className="font-mono text-xs text-[#D97706]">Layer 02 · Headless Rules Engine</p>
            <h3 className="text-base font-semibold text-[#F8FAFC]">
              Strict Match State Machine &amp; Deck Validator
            </h3>
            <p className="text-sm leading-relaxed text-[#CBD5E1]">
              Pure reducer &amp; deck validator verified by automated Node tests. Drives Pre-Game, Mulligan, deterministic shuffles, exact S/D/G/C/R/E phases, Battle Order, Speed Floor LIFO Replies, Step 30 hand limits, and OPT faction rules.
            </p>
          </div>
          <div className="rounded-lg border border-[#334155] bg-[#1E293B] p-6 space-y-2">
            <p className="font-mono text-xs text-[#D97706]">Layer 03 · Interchangeable Shell</p>
            <h3 className="text-base font-semibold text-[#F8FAFC]">
              Hotseat Web Workbench → Desktop Wrapper
            </h3>
            <p className="text-sm leading-relaxed text-[#CBD5E1]">
              React renders state snapshots and dispatches typed MatchActions across Match Mode and Sandbox Mode. Keeping all rules out of UI components enables Tauri/Electron packaging or multiplayer sync with zero engine rewrites.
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
                <th className="px-4 py-3 font-medium">Active Engine Hooks</th>
                <th className="px-4 py-3 font-medium">Next Milestone Hooks</th>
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

      {/* Core Rules Tabs + Phased Roadmap */}
      <section className="grid grid-cols-1 gap-8 lg:grid-cols-12">
        <div className="lg:col-span-5 space-y-4">
          <h2 className="text-xl font-semibold text-[#F8FAFC]">
            Core Ruleset Tabs Driving the Engine
          </h2>
          <p className="text-sm text-[#94A3B8]">
            All {loadedCount} of {CANONICAL_TAB_NAMES.length} tabs are loaded. Inspect or replace any tab live in the Data Importer.
          </p>
          <div className="divide-y divide-[#334155] rounded-lg border border-[#334155] bg-[#1E293B]">
            {coreRuleTabs.map((tab) => {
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
                    Inspect
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <div className="lg:col-span-7 space-y-4">
          <h2 className="text-xl font-semibold text-[#F8FAFC]">
            Four-Step Build Roadmap
          </h2>
          <div className="space-y-3">
            {ROADMAP_MILESTONES.map((step) => (
              <div
                key={step.number}
                className="rounded-lg border border-[#334155] bg-[#1E293B] p-5 space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#F8FAFC]">
                    {step.number}. {step.title}
                  </h3>
                  <span
                    className={`font-mono text-xs font-medium ${
                      step.status === 'Completed'
                        ? 'text-[#16A34A]'
                        : step.status === 'Next Up'
                          ? 'text-[#D97706]'
                          : 'text-[#94A3B8]'
                    }`}
                  >
                    {step.status}
                  </span>
                </div>
                <p className="text-sm leading-relaxed text-[#CBD5E1]">{step.details}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  );
}
