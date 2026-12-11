export type WorkspaceView = 'play' | 'deckbuilder' | 'codex' | 'harness';

interface TopBarProps {
  activeView: WorkspaceView;
  onSelectView: (view: WorkspaceView) => void;
}

const NAV_ITEMS: Array<{ id: WorkspaceView; label: string }> = [
  { id: 'play', label: 'Play' },
  { id: 'deckbuilder', label: 'Deck Builder' },
  { id: 'codex', label: 'Codex & Rules' },
  { id: 'harness', label: 'Lab / Harness' },
];

export function TopBar({ activeView, onSelectView }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-[#334155] bg-[#0F172A]/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-6 py-3.5">
        <button
          type="button"
          onClick={() => onSelectView('play')}
          className="font-display text-lg font-bold tracking-tight text-[#F8FAFC] whitespace-nowrap shrink-0 hover:text-[#D97706] transition-colors cursor-pointer"
        >
          Remnants
        </button>

        <nav aria-label="Workspace views" className="flex items-center gap-6 overflow-x-auto">
          {NAV_ITEMS.map((item) => {
            const isActive = activeView === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectView(item.id)}
                aria-current={isActive ? 'page' : undefined}
                className={`relative py-2 text-sm font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  isActive
                    ? 'text-[#F8FAFC]'
                    : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                {item.label}
                {isActive && (
                  <span
                    aria-hidden="true"
                    className="absolute inset-x-0 -bottom-[15px] h-0.5 bg-[#D97706]"
                  />
                )}
              </button>
            );
          })}
        </nav>

        <div className="hidden sm:flex items-center shrink-0">
          <span className="rounded-full border border-[#334155] bg-[#1E293B] px-2.5 py-1 font-mono text-[11px] text-[#94A3B8]">
            Official Canon
          </span>
        </div>
      </div>
    </header>
  );
}
