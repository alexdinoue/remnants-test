import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Delimiter } from './data/csvParser';
import { createPlaytestDecks } from './data/playtestDecks';
import {
  deserializeDatasetFromRepoJson,
  importTabIntoDataset,
  type RemnantsDataset,
  type RemnantsTabName,
} from './data/tabs';
import { createStarterDecks } from './engine/decks';
import type { DeckList, PlayerId } from './engine/types';
import {
  clearPersistedDataset,
  downloadRepoJsonFile,
  loadPersistedDataset,
  savePersistedDataset,
} from './storage/datasetStorage';
import { loadCustomDecks, saveCustomDecks } from './storage/deckStorage';
import { TopBar, type WorkspaceView } from './components/TopBar';
import { DataImporterView } from './components/DataImporterView';
import { DeckBuilderView } from './components/DeckBuilderView';
import { PlayLobby } from './components/PlayLobby';
import { RulesHarnessView } from './components/RulesHarnessView';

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
  const [roomRoute, setRoomRoute] = useState<{ roomCode: string | null; spectate: boolean }>(() =>
    parseRoomQueryParams()
  );
  const [activeView, setActiveView] = useState<WorkspaceView>('play');
  const [returnMatchView, setReturnMatchView] = useState<'play' | 'harness'>('play');
  const [selectedTab, setSelectedTab] = useState<RemnantsTabName>('Card List');
  const [dataset, setDataset] = useState<RemnantsDataset>(() => loadPersistedDataset());
  const [customDecks, setCustomDecks] = useState<DeckList[]>(() => loadCustomDecks());
  const [selectedP1DeckId, setSelectedP1DeckId] = useState<string>('starter-kingdom-l4');
  const [selectedP2DeckId, setSelectedP2DeckId] = useState<string>('starter-sorcerers-l4');
  const [deckBuilderInitialDeckId, setDeckBuilderInitialDeckId] = useState<string | null>(null);
  const [deckBuilderAssignHint, setDeckBuilderAssignHint] = useState<PlayerId | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const starterDecks = useMemo(
    () => [
      ...createPlaytestDecks(dataset.playableCards),
      ...createStarterDecks(dataset.playableCards),
    ],
    [dataset.playableCards]
  );

  useEffect(() => {
    savePersistedDataset(dataset);
  }, [dataset]);

  useEffect(() => {
    saveCustomDecks(customDecks);
  }, [customDecks]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(null), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  const handleImportTab = (
    tabName: RemnantsTabName,
    rawText: string,
    delimiter?: Delimiter
  ): string | null => {
    const result = importTabIntoDataset(dataset, tabName, rawText, delimiter);
    if (result.error) return result.error;
    setDataset(result.dataset);
    return null;
  };

  const handleImportRepoJson = (jsonText: string): string | null => {
    const result = deserializeDatasetFromRepoJson(jsonText);
    if (result.error || !result.dataset) return result.error ?? 'Failed to parse JSON bundle.';
    setDataset(result.dataset);
    return null;
  };

  const handleResetDataset = () => {
    setDataset(clearPersistedDataset());
  };

  const handleExportJson = () => {
    downloadRepoJsonFile(dataset);
    setNotice('Exported remnants-dataset.json ready to commit to your GitHub repository.');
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
      setSelectedP1DeckId(starterDecks[0]?.id ?? 'starter-kingdom-l4');
    }
    if (selectedP2DeckId === deckId) {
      setSelectedP2DeckId(starterDecks[1]?.id ?? starterDecks[0]?.id ?? 'starter-sorcerers-l4');
    }
  };

  const handleEditDeckInBuilder = (
    playerId: PlayerId | null,
    deckId?: string,
    fromView: 'play' | 'harness' = 'harness'
  ) => {
    setReturnMatchView(fromView);
    setDeckBuilderInitialDeckId(deckId ?? null);
    setDeckBuilderAssignHint(playerId);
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
    if (player === 'P1') {
      setSelectedP1DeckId(deck.id);
    } else {
      setSelectedP2DeckId(deck.id);
    }
    setActiveView(returnMatchView);
    setNotice(
      `Assigned "${deck.name}" to ${player === 'P1' ? 'Player 1' : 'Player 2'} for ${
        returnMatchView === 'play' ? 'Play' : 'Lab / Harness'
      }.`
    );
  };

  return (
    <div className="min-h-screen bg-[#0F172A] text-[#F8FAFC] flex flex-col">
      <TopBar
        activeView={activeView}
        onSelectView={(view) => {
          if (view === 'deckbuilder') {
            setDeckBuilderAssignHint(null);
          }
          setActiveView(view);
        }}
        onExportJson={handleExportJson}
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
        {activeView === 'play' && (
          <PlayLobby
            dataset={dataset}
            starterDecks={starterDecks}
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

        {activeView === 'importer' && (
          <DataImporterView
            dataset={dataset}
            selectedTab={selectedTab}
            onSelectTab={setSelectedTab}
            onImportTab={handleImportTab}
            onImportRepoJson={handleImportRepoJson}
            onResetDataset={handleResetDataset}
          />
        )}

        {activeView === 'deckbuilder' && (
          <DeckBuilderView
            key={`${deckBuilderInitialDeckId ?? 'default'}-${deckBuilderAssignHint ?? 'none'}`}
            dataset={dataset}
            starterDecks={starterDecks}
            customDecks={customDecks}
            initialDeckId={deckBuilderInitialDeckId}
            assignTargetHint={deckBuilderAssignHint}
            onSaveCustomDeck={handleSaveCustomDeck}
            onDeleteCustomDeck={handleDeleteCustomDeck}
            onAssignDeckToMatch={handleAssignDeckToMatch}
          />
        )}

        {activeView === 'harness' && (
          <RulesHarnessView
            dataset={dataset}
            starterDecks={starterDecks}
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
