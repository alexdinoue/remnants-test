import { ExternalLink, Heart, KeyRound, Sparkles, Wifi, WifiOff } from 'lucide-react';
import { PUBLIC_BETA_FORMAT, RELEASE_FORMATS } from '../engine/decks';
import type { ReleaseFormatId } from '../engine/types';
import type { ConnectionStatus } from '../net/matchController';
import type { RoomSeat } from '../net/protocol';
import { DISCORD_INVITE_URL, SUPPORTER_URL, YOUTUBE_CHANNEL_URL } from './releaseConfig';

export type WorkspaceView = 'play' | 'deckbuilder' | 'codex' | 'studio' | 'harness';

export interface TopBarOnlineRoomBanner {
  roomCode: string;
  connectionStatus: ConnectionStatus;
  seat: RoomSeat | null;
  inGame: boolean;
  onReturnToRoom: () => void;
}

interface TopBarProps {
  activeView: WorkspaceView;
  onSelectView: (view: WorkspaceView) => void;
  activeFormat?: ReleaseFormatId;
  playtestUnlocked?: boolean;
  onOpenFormatModal?: () => void;
  canAccessDevTools?: boolean;
  previewPublicUi?: boolean;
  onTogglePreviewPublicUi?: () => void;
  onlineRoomBanner?: TopBarOnlineRoomBanner | null;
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
  activeFormat = PUBLIC_BETA_FORMAT,
  playtestUnlocked = false,
  onOpenFormatModal,
  canAccessDevTools = false,
  previewPublicUi = false,
  onTogglePreviewPublicUi,
  onlineRoomBanner = null,
}: TopBarProps) {
  const showDevNav = canAccessDevTools && !previewPublicUi;
  const formatSpec = RELEASE_FORMATS[activeFormat] ?? RELEASE_FORMATS[PUBLIC_BETA_FORMAT];
  const isFullFormat = activeFormat === 'full';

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

        <div className="flex items-center gap-2 shrink-0">
          {onlineRoomBanner && activeView !== 'play' && (
            <button
              type="button"
              onClick={onlineRoomBanner.onReturnToRoom}
              title="Your online room connection stays live while you browse — click to return"
              className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-[11px] font-semibold transition-colors cursor-pointer ${
                onlineRoomBanner.connectionStatus === 'connected'
                  ? 'border-[#16A34A]/75 bg-[#052E16]/85 text-[#86EFAC] hover:bg-[#14532D]'
                  : 'border-[#D97706]/75 bg-[#451A03]/85 text-[#FDE68A] hover:bg-[#78350F]'
              }`}
            >
              {onlineRoomBanner.connectionStatus === 'connected' ? (
                <Wifi className="h-3 w-3 text-[#4ADE80] shrink-0" aria-hidden="true" />
              ) : (
                <WifiOff className="h-3 w-3 text-[#FBBF24] shrink-0" aria-hidden="true" />
              )}
              <span>
                Online Room {onlineRoomBanner.roomCode} ·{' '}
                {onlineRoomBanner.connectionStatus === 'connected'
                  ? onlineRoomBanner.inGame
                    ? 'Match Live'
                    : 'Connected'
                  : 'Reconnecting'}
                {' — Return'}
              </span>
            </button>
          )}
          {DISCORD_INVITE_URL && (
            <a
              href={DISCORD_INVITE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden lg:inline-flex items-center gap-1 rounded-full border border-[#334155] bg-[#1E293B] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC]"
            >
              <span>Discord</span>
              <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
            </a>
          )}
          {YOUTUBE_CHANNEL_URL && (
            <a
              href={YOUTUBE_CHANNEL_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="hidden lg:inline-flex items-center gap-1 rounded-full border border-[#334155] bg-[#1E293B] px-2.5 py-1 text-[11px] font-medium text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC]"
            >
              <span>Devlogs</span>
              <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
            </a>
          )}
          {SUPPORTER_URL && (
            <a
              href={SUPPORTER_URL}
              target="_blank"
              rel="noopener noreferrer"
              title="Support Server Hosting (100% of gameplay & cards remain free)"
              className="hidden xl:inline-flex items-center gap-1 rounded-full border border-[#F59E0B]/45 bg-[#D97706]/10 px-2.5 py-1 text-[11px] font-medium text-[#FDE68A] hover:border-[#F59E0B]"
            >
              <Heart className="h-2.5 w-2.5 text-[#F59E0B]" aria-hidden="true" />
              <span>Support Hosting</span>
            </a>
          )}

          {onOpenFormatModal ? (
            <button
              type="button"
              onClick={onOpenFormatModal}
              title={`${formatSpec.label} — ${formatSpec.subtitle}`}
              className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 font-mono text-[11px] font-medium transition-colors cursor-pointer ${
                isFullFormat
                  ? 'border-[#A78BFA]/60 bg-[#2E1065]/45 text-[#E9D5FF] hover:border-[#C4B5FD]'
                  : 'border-[#38BDF8]/55 bg-[#0C4A6E]/40 text-[#BAE6FD] hover:border-[#7DD3FC]'
              }`}
            >
              {isFullFormat ? (
                <Sparkles className="h-3 w-3 text-[#C4B5FD] shrink-0" aria-hidden="true" />
              ) : (
                <KeyRound
                  className={`h-3 w-3 shrink-0 ${
                    playtestUnlocked || showDevNav ? 'text-[#4ADE80]' : 'text-[#7DD3FC]'
                  }`}
                  aria-hidden="true"
                />
              )}
              <span>{formatSpec.shortLabel}</span>
            </button>
          ) : (
            <span className="rounded-full border border-[#334155] bg-[#1E293B] px-2.5 py-1 font-mono text-[11px] text-[#94A3B8]">
              {formatSpec.shortLabel}
            </span>
          )}

          {canAccessDevTools && onTogglePreviewPublicUi && (
            <button
              type="button"
              onClick={onTogglePreviewPublicUi}
              title={
                previewPublicUi
                  ? 'Click to re-show Local / Admin tools (Card Studio & Lab / Harness)'
                  : 'Click to preview what public players see (hides Card Studio & Lab / Harness)'
              }
              className={`hidden sm:inline-flex rounded-full border px-2.5 py-1 font-mono text-[11px] transition-colors cursor-pointer ${
                previewPublicUi
                  ? 'border-[#16A34A]/60 bg-[#14532D]/40 text-[#86EFAC] hover:bg-[#14532D]/70'
                  : 'border-[#D97706]/50 bg-[#1E293B] text-[#FDE68A] hover:border-[#D97706]'
              }`}
            >
              {previewPublicUi ? 'Public View · Show Admin' : 'Admin Mode · Hide Dev'}
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
