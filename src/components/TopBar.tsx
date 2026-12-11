export type WorkspaceView = 'play' | 'deckbuilder' | 'codex' | 'studio' | 'harness';

interface TopBarProps {
  activeView: WorkspaceView;
  onSelectView: (view: WorkspaceView) => void;
  canAccessDevTools?: boolean;
  previewPublicUi?: boolean;
  onTogglePreviewPublicUi?: () => void;
}

const PUBLIC_NAV_ITEMS: Array<{ id: WorkspaceView; label: string }> = [
  { id: 'play', label: 'Play' },
  { id: 'deckbuilder', label: 'Deck Builder' },
  { id: 'codex', label: 'Codex & Rules' },
];

const DEV_NAV_ITEMS: Array<{ id: WorkspaceView; label: string }> = [
  { id: 'studio', label: 'Card Studio' },
  { id: 'harness', label: 'Lab / Harness' },
];

export function TopBar({
  activeView,
  onSelectView,
  canAccessDevTools = false,
  previewPublicUi = false,
  onTogglePreviewPublicUi,
}: TopBarProps) {
  const showDevNav = canAccessDevTools && !previewPublicUi;

  const renderNavButton = (item: { id: WorkspaceView; label: string }, isDev = false) => {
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
            : isDev
              ? 'text-[#FDE68A]/80 hover:text-[#FDE68A]'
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
  };

  return (
    <header className="sticky top-0 z-30 border-b border-[#334155] bg-[#0F172A]/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-6 px-6 py-3.5">
        <button
          type="button"
          onClick={() => onSelectView('play')}
          className="font-display text-lg font-bold tracking-tight text-[#F8FAFC] whitespace-nowrap shrink-0 hover:text-[#D97706] transition-colors cursor-pointer"
        >
          Remnants
        </button>

        <nav aria-label="Workspace views" className="flex items-center gap-6 overflow-x-auto">
          {PUBLIC_NAV_ITEMS.map((item) => renderNavButton(item, false))}

          {showDevNav && (
            <>
              <span
                aria-hidden="true"
                className="h-4 w-px bg-[#334155] shrink-0"
              />
              <span className="rounded border border-[#D97706]/50 bg-[#D97706]/10 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#FDE68A] shrink-0">
                LOCAL / ADMIN
              </span>
              {DEV_NAV_ITEMS.map((item) => renderNavButton(item, true))}
            </>
          )}
        </nav>

        <div className="hidden sm:flex items-center gap-2 shrink-0">
          {canAccessDevTools && onTogglePreviewPublicUi ? (
            <button
              type="button"
              onClick={onTogglePreviewPublicUi}
              title={
                previewPublicUi
                  ? 'Click to re-show Local / Admin tools (Card Studio & Lab / Harness)'
                  : 'Click to preview what public players see (hides Card Studio & Lab / Harness)'
              }
              className={`rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors cursor-pointer ${
                previewPublicUi
                  ? 'border-[#16A34A]/60 bg-[#14532D]/40 text-[#86EFAC] hover:bg-[#14532D]/70'
                  : 'border-[#D97706]/50 bg-[#1E293B] text-[#FDE68A] hover:border-[#D97706]'
              }`}
            >
              {previewPublicUi ? 'Public View · Show Admin' : 'Admin Mode · Hide Dev'}
            </button>
          ) : (
            <span className="rounded-full border border-[#334155] bg-[#1E293B] px-2.5 py-1 font-mono text-[11px] text-[#94A3B8]">
              Official Canon
            </span>
          )}
        </div>
      </div>
    </header>
  );
}
