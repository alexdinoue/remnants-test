import { useCallback, useEffect, useMemo, useState } from 'react';
import { ExternalLink, Heart } from 'lucide-react';
import { createPlaytestDecks } from './data/playtestDecks';
import { createSeedDataset } from './data/tabs';
import { PUBLIC_BETA_FORMAT, isDeckLegalInFormat } from './engine/decks';
import type {
  CardDefinition,
  DeckList,
  FactionId,
  NonZalFactionId,
  PlayerId,
  ReleaseFormatId,
} from './engine/types';
import {
  DEFAULT_FULL_P1_DECK_ID,
  DEFAULT_FULL_P2_DECK_ID,
  DEFAULT_WAVE_1_P1_DECK_ID,
  DEFAULT_WAVE_1_P2_DECK_ID,
  loadPlaytestPreferences,
  loadSavedRoomInviteToken,
  resolveEffectiveReleaseFormat,
  savePlaytestPreferences,
  saveRoomInviteToken,
  type PlaytestPreferences,
} from './net/playtestPreferences';
import { useOnlineRoomController } from './net/useOnlineRoomController';
import {
  createNewCustomDeck,
  loadCustomDecks,
  saveCustomDecks,
} from './storage/deckStorage';
import { CardStudioView } from './components/CardStudioView';
import { CodexRulesView, type CodexSection } from './components/CodexRulesView';
import { DeckBuilderView } from './components/DeckBuilderView';
import {
  loadPreviewPublicUiFlag,
  resolveBrowserDevAccess,
  savePreviewPublicUiFlag,
} from './components/devAccess';
import { parseIncomingSharedDeckFromLocation } from './components/deckShare';
import { PlayLobby } from './components/PlayLobby';
import { PlaytestUnlockModal } from './components/PlaytestUnlockModal';
import {
  DISCORD_INVITE_URL,
  EXTERNAL_WEB_DECKBUILDER_URL,
  RELEASE_TAGLINE,
  SUPPORTER_URL,
  YOUTUBE_CHANNEL_URL,
} from './components/releaseConfig';
import { RulesHarnessView } from './components/RulesHarnessView';
import { TopBar, type WorkspaceView } from './components/TopBar';

interface ParsedRoomRoute {
  roomCode: string | null;
  spectate: boolean;
  inviteToken: string | null;
}

function parseRoomQueryParams(): ParsedRoomRoute {
  if (typeof window === 'undefined') {
    return { roomCode: null, spectate: false, inviteToken: null };
  }
  const params = new URLSearchParams(window.location.search);
  const rawRoom = params.get('room');
  const cleaned = rawRoom
    ? rawRoom.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 12)
    : '';
  const roomCode = cleaned.length >= 4 ? cleaned : null;
  const rawSpectate = params.get('spectate');
  const spectate = rawSpectate === '1' || rawSpectate === 'true';
  const rawInvite = params.get('invite')?.trim() ?? '';
  const inviteToken = roomCode && rawInvite.length > 0 ? rawInvite.slice(0, 128) : null;

  if (roomCode && inviteToken) {
    saveRoomInviteToken(roomCode, inviteToken);
  }

  return { roomCode, spectate, inviteToken };
}

export default function App() {
  // Single runtime source of truth: canonical baked internal data tables
  const dataset = useMemo(() => createSeedDataset(), []);
  const cardCatalog = useMemo(
    () => new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c])),
    [dataset.cards]
  );
  const playtestDecks = useMemo(
    () => createPlaytestDecks(dataset.playableCards),
    [dataset.playableCards]
  );

  // Clean up any legacy browser-cached dataset override so clients never drift from canon
  useEffect(() => {
    if (typeof window === 'undefined') return;
    try {
      window.localStorage.removeItem('remnants_workbench_dataset_v2');
    } catch {
      // Ignore restricted storage contexts
    }
  }, []);

  const [devAccess] = useState(() => resolveBrowserDevAccess());
  const [previewPublicUi, setPreviewPublicUi] = useState<boolean>(() => loadPreviewPublicUiFlag());
  const devToolsVisible = devAccess.canAccessDevTools && !previewPublicUi;

  const [prefs, setPrefs] = useState<PlaytestPreferences>(() => loadPlaytestPreferences());
  const [formatModalOpen, setFormatModalOpen] = useState(false);

  const effectiveFormat: ReleaseFormatId = resolveEffectiveReleaseFormat(prefs, devToolsVisible);
  const hasVaultAccess = prefs.playtestUnlocked || devToolsVisible;

  const [customDecks, setCustomDecks] = useState<DeckList[]>(() => loadCustomDecks());

  const resolveDefaultDeckForFormat = useCallback(
    (seat: PlayerId, format: ReleaseFormatId, customPool: DeckList[]): string => {
      const preferredId =
        format === PUBLIC_BETA_FORMAT
          ? seat === 'P1'
            ? DEFAULT_WAVE_1_P1_DECK_ID
            : DEFAULT_WAVE_1_P2_DECK_ID
          : seat === 'P1'
            ? DEFAULT_FULL_P1_DECK_ID
            : DEFAULT_FULL_P2_DECK_ID;
      const allPool = [...customPool, ...playtestDecks];
      const preferredDeck = allPool.find((d) => d.id === preferredId);
      if (
        preferredDeck &&
        (format === 'full' || isDeckLegalInFormat(preferredDeck, cardCatalog, format))
      ) {
        return preferredDeck.id;
      }
      const legalFallback = playtestDecks.find((d) =>
        format === 'full' ? true : isDeckLegalInFormat(d, cardCatalog, format)
      );
      return legalFallback?.id ?? playtestDecks[0]?.id ?? '';
    },
    [playtestDecks, cardCatalog]
  );

  const [selectedP1DeckId, setSelectedP1DeckIdState] = useState<string>(() => {
    const allPool = [...customDecks, ...playtestDecks];
    const saved = allPool.find((d) => d.id === prefs.selectedP1DeckId);
    if (
      saved &&
      (effectiveFormat === 'full' || isDeckLegalInFormat(saved, cardCatalog, effectiveFormat))
    ) {
      return saved.id;
    }
    return resolveDefaultDeckForFormat('P1', effectiveFormat, customDecks);
  });

  const [selectedP2DeckId, setSelectedP2DeckIdState] = useState<string>(() => {
    const allPool = [...customDecks, ...playtestDecks];
    const saved = allPool.find((d) => d.id === prefs.selectedP2DeckId);
    if (
      saved &&
      (effectiveFormat === 'full' || isDeckLegalInFormat(saved, cardCatalog, effectiveFormat))
    ) {
      return saved.id;
    }
    return resolveDefaultDeckForFormat('P2', effectiveFormat, customDecks);
  });

  const handleUpdatePrefs = useCallback((patch: Partial<PlaytestPreferences>) => {
    setPrefs(savePlaytestPreferences(patch));
  }, []);

  const handleRefreshPrefs = useCallback(() => {
    setPrefs(loadPlaytestPreferences());
  }, []);

  const setSelectedP1DeckId = useCallback((deckId: string) => {
    setSelectedP1DeckIdState(deckId);
    setPrefs(savePlaytestPreferences({ selectedP1DeckId: deckId }));
  }, []);

  const setSelectedP2DeckId = useCallback((deckId: string) => {
    setSelectedP2DeckIdState(deckId);
    setPrefs(savePlaytestPreferences({ selectedP2DeckId: deckId }));
  }, []);

  // Ensure active P1/P2 deck selections remain legal if the visitor switches between Full Set & Wave 1
  useEffect(() => {
    if (effectiveFormat === 'full') return;
    const allPool = [...customDecks, ...playtestDecks];
    const p1 = allPool.find((d) => d.id === selectedP1DeckId);
    if (!p1 || !isDeckLegalInFormat(p1, cardCatalog, effectiveFormat)) {
      const nextP1 = resolveDefaultDeckForFormat('P1', effectiveFormat, customDecks);
      if (nextP1 && nextP1 !== selectedP1DeckId) {
        setSelectedP1DeckIdState(nextP1);
      }
    }
    const p2 = allPool.find((d) => d.id === selectedP2DeckId);
    if (!p2 || !isDeckLegalInFormat(p2, cardCatalog, effectiveFormat)) {
      const nextP2 = resolveDefaultDeckForFormat('P2', effectiveFormat, customDecks);
      if (nextP2 && nextP2 !== selectedP2DeckId) {
        setSelectedP2DeckIdState(nextP2);
      }
    }
  }, [
    effectiveFormat,
    customDecks,
    playtestDecks,
    selectedP1DeckId,
    selectedP2DeckId,
    cardCatalog,
    resolveDefaultDeckForFormat,
  ]);

  const [incomingSharedDeck] = useState<DeckList | null>(() => {
    if (typeof window === 'undefined') return null;
    return parseIncomingSharedDeckFromLocation(window.location.search, cardCatalog);
  });

  const [roomRoute, setRoomRoute] = useState<ParsedRoomRoute>(() => parseRoomQueryParams());
  // Keep online room WebSocket controller mounted at App root so visiting Deck Builder or Codex never disconnects!
  const online = useOnlineRoomController();
  const [activeView, setActiveView] = useState<WorkspaceView>(() =>
    incomingSharedDeck ? 'deckbuilder' : 'play'
  );
  const [returnMatchView, setReturnMatchView] = useState<'play' | 'harness'>('play');
  const [deckBuilderInitialDeckId, setDeckBuilderInitialDeckId] = useState<string | null>(null);
  const [deckBuilderSharedDraft, setDeckBuilderSharedDraft] = useState<DeckList | null>(
    incomingSharedDeck
  );
  const [deckBuilderAssignHint, setDeckBuilderAssignHint] = useState<PlayerId | null>(null);
  const [codexTarget, setCodexTarget] = useState<{
    section: CodexSection;
    faction: FactionId;
  }>({ section: 'factions', faction: 'Kingdom' });
  const [notice, setNotice] = useState<string | null>(() =>
    incomingSharedDeck
      ? `Loaded shared deck "${incomingSharedDeck.name}" from URL. Click "Save Deck" to keep it in My Decks.`
      : null
  );

  // Guard dev-only views when public UI mode is active
  const effectiveView: WorkspaceView =
    !devToolsVisible && (activeView === 'studio' || activeView === 'harness')
      ? 'play'
      : activeView;

  useEffect(() => {
    saveCustomDecks(customDecks);
  }, [customDecks]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const handleTogglePreviewPublicUi = () => {
    setPreviewPublicUi((prev) => {
      const next = !prev;
      savePreviewPublicUiFlag(next);
      if (next && (activeView === 'studio' || activeView === 'harness')) {
        setActiveView('play');
      }
      return next;
    });
  };

  const handleSaveCustomDeck = useCallback((deck: DeckList) => {
    setCustomDecks((prev) => {
      const exists = prev.some((d) => d.id === deck.id);
      if (exists) {
        return prev.map((d) => (d.id === deck.id ? deck : d));
      }
      return [deck, ...prev];
    });
  }, []);

  const handleDeleteCustomDeck = (deckId: string) => {
    const nextCustom = customDecks.filter((d) => d.id !== deckId);
    setCustomDecks(nextCustom);
    if (selectedP1DeckId === deckId) {
      setSelectedP1DeckId(resolveDefaultDeckForFormat('P1', effectiveFormat, nextCustom));
    }
    if (selectedP2DeckId === deckId) {
      setSelectedP2DeckId(resolveDefaultDeckForFormat('P2', effectiveFormat, nextCustom));
    }
  };

  const handleEditDeckInBuilder = (
    playerId: PlayerId | null,
    deckId?: string,
    fromView: 'play' | 'harness' = 'play'
  ) => {
    setReturnMatchView(fromView);
    setDeckBuilderSharedDraft(null);
    setDeckBuilderInitialDeckId(deckId ?? null);
    setDeckBuilderAssignHint(playerId);
    setActiveView('deckbuilder');
  };

  const handleOpenCodexFaction = (faction: FactionId) => {
    setCodexTarget({ section: 'factions', faction });
    setActiveView('codex');
  };

  const handleStartFactionDeckFromCodex = (faction: NonZalFactionId) => {
    const fresh = createNewCustomDeck(faction, customDecks.length);
    setDeckBuilderSharedDraft(fresh);
    setDeckBuilderInitialDeckId(null);
    setDeckBuilderAssignHint(null);
    setActiveView('deckbuilder');
  };

  const handleRoomUrlSync = useCallback(
    (roomCode: string | null, spectate = false, inviteToken: string | null = null) => {
      const normalized = roomCode
        ? roomCode.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 12)
        : null;
      const nextSpectate = Boolean(normalized && spectate);
      const nextInvite = normalized && inviteToken ? inviteToken.trim().slice(0, 128) : null;

      if (normalized && nextInvite) {
        saveRoomInviteToken(normalized, nextInvite);
      }

      setRoomRoute((prev) =>
        prev.roomCode === normalized &&
        prev.spectate === nextSpectate &&
        prev.inviteToken === nextInvite
          ? prev
          : { roomCode: normalized, spectate: nextSpectate, inviteToken: nextInvite }
      );

      if (typeof window === 'undefined') return;
      const url = new URL(window.location.href);
      if (normalized) {
        url.searchParams.delete('d');
        url.searchParams.delete('l');
        url.searchParams.delete('z');
        url.searchParams.delete('n');
        url.searchParams.set('room', normalized);
        if (nextSpectate) {
          url.searchParams.set('spectate', '1');
        } else {
          url.searchParams.delete('spectate');
        }
        if (nextInvite) {
          url.searchParams.set('invite', nextInvite);
        } else {
          url.searchParams.delete('invite');
        }
      } else {
        url.searchParams.delete('room');
        url.searchParams.delete('spectate');
        url.searchParams.delete('invite');
      }
      const nextUrl = `${url.pathname}${url.search}${url.hash}`;
      const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (nextUrl !== currentUrl) {
        window.history.replaceState(null, '', nextUrl);
      }
    },
    []
  );

  const handleAssignDeckToMatch = (player: PlayerId, deck: DeckList) => {
    const targetView =
      !devToolsVisible && returnMatchView === 'harness' ? 'play' : returnMatchView;
    if (player === 'P1') {
      setSelectedP1DeckId(deck.id);
    } else {
      setSelectedP2DeckId(deck.id);
    }

    // If connected to an active Online Room Lobby as a seated player, auto-submit the chosen deck if legal!
    if (
      targetView === 'play' &&
      online.room &&
      online.room.phase === 'LOBBY' &&
      (online.seat === 'P1' || online.seat === 'P2') &&
      online.connectionStatus === 'connected'
    ) {
      const seatMeta = online.room.players[online.seat];
      const legalInRoom =
        online.room.format === 'full' ||
        isDeckLegalInFormat(deck, cardCatalog, online.room.format);
      if (legalInRoom && !seatMeta?.ready) {
        setSelectedP1DeckId(deck.id);
        online.submitDeck(deck);
        setActiveView('play');
        setNotice(
          `Selected and submitted "${deck.name}" to Online Room ${online.room.roomCode}.`
        );
        return;
      }
    }

    setActiveView(targetView);
    setNotice(
      `Selected "${deck.name}" for ${
        targetView === 'play'
          ? player === 'P1'
            ? 'Your Deck'
            : 'Opponent / P2 Deck'
          : player === 'P1'
            ? 'Player 1'
            : 'Player 2'
      }.`
    );
  };

  // Keep parent prefs & URL synced even while browsing Deck Builder / Codex
  useEffect(() => {
    if (online.room) {
      handleRefreshPrefs();
    }
  }, [online.room?.roomCode, online.room?.format, handleRefreshPrefs]);

  useEffect(() => {
    if (online.roomCode && online.seat) {
      const activeInvite =
        online.inviteToken ||
        (online.room?.inviteOnly ? loadSavedRoomInviteToken(online.roomCode) : null);
      handleRoomUrlSync(online.roomCode, online.seat === 'SPECTATOR', activeInvite);
    }
  }, [
    online.roomCode,
    online.seat,
    online.inviteToken,
    online.room?.inviteOnly,
    handleRoomUrlSync,
  ]);

  const onlineRoomBanner =
    online.roomCode &&
    (online.room !== null ||
      online.connectionStatus === 'connected' ||
      online.connectionStatus === 'connecting' ||
      online.connectionStatus === 'reconnecting')
      ? {
          roomCode: online.roomCode,
          connectionStatus: online.connectionStatus,
          seat: online.seat,
          inGame: Boolean(
            online.room &&
              (online.room.phase === 'IN_GAME' || online.room.phase === 'FINISHED')
          ),
          onReturnToRoom: () => setActiveView('play'),
        }
      : null;

  return (
    <div className="min-h-screen bg-[#0F172A] text-[#F8FAFC] flex flex-col">
      <TopBar
        activeView={effectiveView}
        activeFormat={effectiveFormat}
        playtestUnlocked={prefs.playtestUnlocked}
        onOpenFormatModal={() => setFormatModalOpen(true)}
        canAccessDevTools={devAccess.canAccessDevTools}
        previewPublicUi={previewPublicUi}
        onTogglePreviewPublicUi={handleTogglePreviewPublicUi}
        onlineRoomBanner={onlineRoomBanner}
        onSelectView={(view) => {
          if (view === 'deckbuilder') {
            setDeckBuilderAssignHint(null);
            setDeckBuilderSharedDraft(null);
          }
          setActiveView(view);
        }}
      />

      <PlaytestUnlockModal
        open={formatModalOpen}
        onClose={() => setFormatModalOpen(false)}
        activeFormat={effectiveFormat}
        playtestUnlocked={prefs.playtestUnlocked}
        devToolsVisible={devToolsVisible}
        onSelectFormat={(fmt) => {
          handleUpdatePrefs({ activeFormatPref: fmt });
        }}
        onUnlockedSuccess={() => {
          handleRefreshPrefs();
          setNotice(
            'Extended Beta Vault unlocked — all 8 factions and invite-only 1v1 rooms are ready.'
          );
        }}
        onRelockVault={() => {
          handleUpdatePrefs({
            playtestUnlocked: false,
            activeFormatPref: PUBLIC_BETA_FORMAT,
          });
          setFormatModalOpen(false);
          setNotice('Switched to public Wave 1 Beta view (Kingdom · Sorcerers · Arena).');
        }}
      />

      {notice && (
        <div className="border-b border-[#16A34A]/50 bg-[#16A34A]/10">
          <div className="mx-auto flex max-w-[1440px] items-center justify-between px-6 py-2.5 text-xs text-[#86EFAC]">
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-[#CBD5E1] hover:text-[#F8FAFC] cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      <main className="flex-1">
        {effectiveView === 'play' && (
          <PlayLobby
            online={online}
            dataset={dataset}
            playtestDecks={playtestDecks}
            customDecks={customDecks}
            activeFormat={effectiveFormat}
            hasVaultAccess={hasVaultAccess}
            prefs={prefs}
            onUpdatePrefs={handleUpdatePrefs}
            onRefreshPrefs={handleRefreshPrefs}
            onOpenFormatModal={() => setFormatModalOpen(true)}
            onSaveCustomDeck={handleSaveCustomDeck}
            selectedP1DeckId={selectedP1DeckId}
            selectedP2DeckId={selectedP2DeckId}
            onSelectP1DeckId={setSelectedP1DeckId}
            onSelectP2DeckId={setSelectedP2DeckId}
            onOpenDeckBuilder={(pid, did) => handleEditDeckInBuilder(pid, did, 'play')}
            initialRoomCode={roomRoute.roomCode}
            initialSpectate={roomRoute.spectate}
            initialInviteToken={roomRoute.inviteToken}
            onRoomUrlSync={handleRoomUrlSync}
          />
        )}

        {effectiveView === 'codex' && (
          <CodexRulesView
            dataset={dataset}
            activeFormat={effectiveFormat}
            initialSection={codexTarget.section}
            initialFaction={codexTarget.faction}
            onStartFactionDeck={handleStartFactionDeckFromCodex}
          />
        )}

        {effectiveView === 'deckbuilder' && (
          <DeckBuilderView
            key={`${deckBuilderSharedDraft?.id ?? deckBuilderInitialDeckId ?? 'default'}-${deckBuilderAssignHint ?? 'none'}`}
            dataset={dataset}
            playtestDecks={playtestDecks}
            customDecks={customDecks}
            activeFormat={effectiveFormat}
            initialDeckId={deckBuilderInitialDeckId}
            initialSharedDeck={deckBuilderSharedDraft}
            assignTargetHint={deckBuilderAssignHint}
            onSaveCustomDeck={handleSaveCustomDeck}
            onDeleteCustomDeck={handleDeleteCustomDeck}
            onAssignDeckToMatch={handleAssignDeckToMatch}
            onOpenCodexFaction={handleOpenCodexFaction}
          />
        )}

        {devToolsVisible && effectiveView === 'studio' && <CardStudioView dataset={dataset} />}

        {devToolsVisible && effectiveView === 'harness' && (
          <RulesHarnessView
            dataset={dataset}
            playtestDecks={playtestDecks}
            customDecks={customDecks}
            selectedP1DeckId={selectedP1DeckId}
            selectedP2DeckId={selectedP2DeckId}
            onSelectP1DeckId={setSelectedP1DeckId}
            onSelectP2DeckId={setSelectedP2DeckId}
            onOpenDeckBuilder={(pid, did) => handleEditDeckInBuilder(pid, did, 'harness')}
          />
        )}
      </main>

      <footer className="border-t border-[#1E293B] bg-[#0B1120] px-6 py-3 text-[11px] text-[#64748B]">
        <div className="mx-auto flex max-w-[1440px] flex-wrap items-center justify-between gap-3">
          <p className="text-[#94A3B8]">{RELEASE_TAGLINE}</p>
          <div className="flex flex-wrap items-center gap-4">
            <a
              href={EXTERNAL_WEB_DECKBUILDER_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[#94A3B8] hover:text-[#F8FAFC]"
            >
              <span>Web Deckbuilder</span>
              <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
            </a>
            {DISCORD_INVITE_URL && (
              <a
                href={DISCORD_INVITE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[#94A3B8] hover:text-[#F8FAFC]"
              >
                <span>Join Playtest Discord</span>
                <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
              </a>
            )}
            {YOUTUBE_CHANNEL_URL && (
              <a
                href={YOUTUBE_CHANNEL_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[#94A3B8] hover:text-[#F8FAFC]"
              >
                <span>Devlogs &amp; Design Lab</span>
                <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
              </a>
            )}
            {SUPPORTER_URL && (
              <a
                href={SUPPORTER_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[#FDE68A] hover:text-[#FEF3C7]"
              >
                <Heart className="h-2.5 w-2.5 text-[#F59E0B]" aria-hidden="true" />
                <span>Support Server Hosting</span>
              </a>
            )}
          </div>
        </div>
      </footer>
    </div>
  );
}
