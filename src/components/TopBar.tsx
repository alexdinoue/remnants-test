import { Download } from 'lucide-react';

export type WorkspaceView = 'overview' | 'importer' | 'deckbuilder' | 'harness' | 'architecture';

interface TopBarProps {
  activeView: WorkspaceView;
  onSelectView: (view: WorkspaceView) => void;
  onExportJson: () => void;
}

const NAV_ITEMS: Array<{ id: WorkspaceView; label: string }> = [
  { id: 'overview', label: 'Overview' },
  { id: 'importer', label: 'Data Importer' },
  { id: 'deckbuilder', label: 'Deck Builder' },
  { id: 'harness', label: 'Rules Harness' },
  { id: 'architecture', label: 'Architecture' },
];

export function TopBar({ activeView, onSelectView, onExportJson }: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 border-b border-[#334155] bg-[#0F172A]/95 backdrop-blur-sm">
      <div className="mx-auto flex max-w-[1440px] items-center justify-between gap-8 px-6 py-3.5">
        <button
          type="button"
          onClick={() => onSelectView('overview')}
          className="font-display text-lg font-bold tracking-tight text-[#F8FAFC] whitespace-nowrap shrink-0 hover:text-[#D97706] transition-colors"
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
                className={`relative py-2 text-sm font-medium whitespace-nowrap shrink-0 transition-colors ${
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

        <div className="flex items-center shrink-0">
          <button
            type="button"
            onClick={onExportJson}
            className="inline-flex items-center gap-2 rounded-md bg-[#D97706] px-4 py-2 text-sm font-medium text-[#0F172A] hover:bg-[#F59E0B] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="h-4 w-4" aria-hidden="true" />
            <span>Export Repo JSON</span>
          </button>
        </div>
      </div>
    </header>
  );
}
