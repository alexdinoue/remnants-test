import { useCallback, useEffect, useMemo, useState } from 'react';
import { createPlaytestDecks } from './data/playtestDecks';
import { createSeedDataset } from './data/tabs';
import type { CardDefinition, DeckList, FactionId, NonZalFactionId, PlayerId } from './engine/types';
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
import { RulesHarnessView } from './components/RulesHarnessView';
import { TopBar, type WorkspaceView } from './components/TopBar';

function parseRoomQueryParams(): { roomCode: string | null; spectate: boolean } {
  if (typeof window === 'undefined') {
    return { roomCode: null, spectate: false };
  }
  const params = new URLSearchParams(window.location.search);
  const rawRoom = params.get('room');
  const cleaned = rawRoom
    ? rawRoom.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 12)
    : '';
  const roomCode = cleaned.length >= 4 ? cleaned : null;
  const rawSpectate = params.get('spectate');
  const spectate = rawSpectate === '1' || rawSpectate === 'true';
  return { roomCode, spectate };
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

  const [incomingSharedDeck] = useState<DeckList | null>(() => {
    if (typeof window === 'undefined') return null;
    return parseIncomingSharedDeckFromLocation(window.location.search, cardCatalog);
  });

  const [roomRoute, setRoomRoute] = useState<{ roomCode: string | null; spectate: boolean }>(() =>
    parseRoomQueryParams()
  );
  const [activeView, setActiveView] = useState<WorkspaceView>(() =>
    incomingSharedDeck ? 'deckbuilder' : 'play'
  );
  const [returnMatchView, setReturnMatchView] = useState<'play' | 'harness'>('play');
  const [customDecks, setCustomDecks] = useState<DeckList[]>(() => loadCustomDecks());
  const [selectedP1DeckId, setSelectedP1DeckId] = useState<string>(
    () => playtestDecks[0]?.id ?? ''
  );
  const [selectedP2DeckId, setSelectedP2DeckId] = useState<string>(
    () => playtestDecks[1]?.id ?? playtestDecks[0]?.id ?? ''
  );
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

  const handleSaveCustomDeck = (deck: DeckList) => {
    setCustomDecks((prev) => {
      const exists = prev.some((d) => d.id === deck.id);
      if (exists) {
        return prev.map((d) => (d.id === deck.id ? deck : d));
      }
      return [deck, ...prev];
    });
  };

  const handleDeleteCustomDeck = (deckId: string) => {
    setCustomDecks((prev) => prev.filter((d) => d.id !== deckId));
    if (selectedP1DeckId === deckId) {
      setSelectedP1DeckId(playtestDecks[0]?.id ?? '');
    }
    if (selectedP2DeckId === deckId) {
      setSelectedP2DeckId(playtestDecks[1]?.id ?? playtestDecks[0]?.id ?? '');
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

  const handleRoomUrlSync = useCallback((roomCode: string | null, spectate = false) => {
    const normalized = roomCode
      ? roomCode.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 12)
      : null;
    const nextSpectate = Boolean(normalized && spectate);

    setRoomRoute((prev) =>
      prev.roomCode === normalized && prev.spectate === nextSpectate
        ? prev
        : { roomCode: normalized, spectate: nextSpectate }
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
    } else {
      url.searchParams.delete('room');
      url.searchParams.delete('spectate');
    }
    const nextUrl = `${url.pathname}${url.search}${url.hash}`;
    const currentUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`;
    if (nextUrl !== currentUrl) {
      window.history.replaceState(null, '', nextUrl);
    }
  }, []);

  const handleAssignDeckToMatch = (player: PlayerId, deck: DeckList) => {
    const targetView = !devToolsVisible && returnMatchView === 'harness' ? 'play' : returnMatchView;
    if (player === 'P1') {
      setSelectedP1DeckId(deck.id);
    } else {
      setSelectedP2DeckId(deck.id);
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

  return (
    <div className="min-h-screen bg-[#0F172A] text-[#F8FAFC] flex flex-col">
      <TopBar
        activeView={effectiveView}
        canAccessDevTools={devAccess.canAccessDevTools}
        previewPublicUi={previewPublicUi}
        onTogglePreviewPublicUi={handleTogglePreviewPublicUi}
        onSelectView={(view) => {
          if (view === 'deckbuilder') {
            setDeckBuilderAssignHint(null);
            setDeckBuilderSharedDraft(null);
          }
          setActiveView(view);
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
            dataset={dataset}
            playtestDecks={playtestDecks}
            customDecks={customDecks}
            selectedP1DeckId={selectedP1DeckId}
            selectedP2DeckId={selectedP2DeckId}
            onSelectP1DeckId={setSelectedP1DeckId}
            onSelectP2DeckId={setSelectedP2DeckId}
            onOpenDeckBuilder={(pid, did) => handleEditDeckInBuilder(pid, did, 'play')}
            initialRoomCode={roomRoute.roomCode}
            initialSpectate={roomRoute.spectate}
            onRoomUrlSync={handleRoomUrlSync}
          />
        )}

        {effectiveView === 'codex' && (
          <CodexRulesView
            dataset={dataset}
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
    </div>
  );
}
