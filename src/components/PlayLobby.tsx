import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Bot,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Cpu,
  Eye,
  Globe,
  LogOut,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Shuffle,
  Swords,
  Tv,
  UserCheck,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { RemnantsDataset } from '../data/tabs';
import { validateDeck } from '../engine/decks';
import {
  FACTION_COLORS,
  getLeadingLoyalty,
  validateLoyalty,
} from '../engine/factions';
import type { CardDefinition, DeckList, PlayerId } from '../engine/types';
import {
  BOT_BRAIN_OPTIONS,
  DEFAULT_BOT_BRAIN,
  resolveBotLabBrain,
  type BotLabBrain,
} from '../net/matchController';
import type { FirstPlayerPreference } from '../net/protocol';
import { useLocalBotController } from '../net/useLocalBotController';
import {
  loadSavedPlayerName,
  loadStoredRoomSession,
  normalizeRoomCodeInput,
  savePlayerName,
  useOnlineRoomController,
} from '../net/useOnlineRoomController';
import { deserializeDeckFromJson } from '../storage/deckStorage';
import { PlayerMatchView } from './PlayerMatchView';

type LobbyMode = 'solo' | 'online';
type FirstPlayerChoice = 'random' | 'P1' | 'P2';

interface ActiveSoloSession {
  sessionId: number;
  playerDeck: DeckList;
  botDeck: DeckList;
  viewerSeat: PlayerId;
  firstPlayer: PlayerId;
  botBrain: BotLabBrain;
  botVsBot: boolean;
  p1BotBrain: BotLabBrain;
  p2BotBrain: BotLabBrain;
  seed: number;
}

interface PlayLobbyProps {
  dataset: RemnantsDataset;
  starterDecks: DeckList[];
  customDecks: DeckList[];
  selectedP1DeckId: string;
  selectedP2DeckId: string;
  onSelectP1DeckId: (deckId: string) => void;
  onSelectP2DeckId: (deckId: string) => void;
  onOpenDeckBuilder: (playerId: PlayerId | null, deckId?: string) => void;
  initialRoomCode?: string | null;
  initialSpectate?: boolean;
  onRoomUrlSync?: (roomCode: string | null, spectate?: boolean) => void;
}

const FALLBACK_DECK: DeckList = {
  id: 'empty-fallback',
  name: 'Empty Deck',
  loyalty: {
    Kingdom: 4,
    Sorcerers: 0,
    Machines: 0,
    Reanimators: 0,
    Arena: 0,
    'Gene Hunters': 0,
    Chronites: 0,
  },
  leadingOrder: ['Kingdom'],
  usesZal: false,
  cardIds: [],
};

const DEFAULT_AI_VS_AI_P2_BRAIN: BotLabBrain =
  BOT_BRAIN_OPTIONS.find((opt) => opt.id === 'guideline')?.id ?? DEFAULT_BOT_BRAIN;

function buildShareUrl(roomCode: string, spectate: boolean): string {
  if (typeof window === 'undefined') {
    return `?room=${roomCode}${spectate ? '&spectate=1' : ''}`;
  }
  const url = new URL(window.location.href);
  url.search = '';
  url.searchParams.set('room', roomCode);
  if (spectate) {
    url.searchParams.set('spectate', '1');
  }
  return url.toString();
}

function ActiveSoloMatch({
  session,
  cardCatalog,
  onExitMatch,
}: {
  session: ActiveSoloSession;
  cardCatalog: Map<string, CardDefinition>;
  onExitMatch: () => void;
}) {
  const [fullControl, setFullControl] = useState(false);

  const controller = useLocalBotController({
    playerDeck: session.playerDeck,
    botDeck: session.botDeck,
    viewerSeat: session.viewerSeat,
    firstPlayer: session.firstPlayer,
    botBrain: session.botBrain,
    botVsBot: session.botVsBot,
    p1BotBrain: session.p1BotBrain,
    p2BotBrain: session.p2BotBrain,
    cardCatalog,
    initialSeed: session.seed,
    fullControl,
    onExitMatch,
  });

  return (
    <PlayerMatchView
      controller={controller}
      cardCatalog={cardCatalog}
      fullControl={fullControl}
      onToggleFullControl={
        session.botVsBot ? undefined : () => setFullControl((prev) => !prev)
      }
      spectator={session.botVsBot}
    />
  );
}

export function PlayLobby({
  dataset,
  starterDecks,
  customDecks,
  selectedP1DeckId,
  selectedP2DeckId,
  onSelectP1DeckId,
  onSelectP2DeckId,
  onOpenDeckBuilder,
  initialRoomCode = null,
  initialSpectate = false,
  onRoomUrlSync,
}: PlayLobbyProps) {
  const [lobbyMode, setLobbyMode] = useState<LobbyMode>(() =>
    initialRoomCode ? 'online' : 'solo'
  );
  const [botVsBot, setBotVsBot] = useState<boolean>(false);
  const [botBrain, setBotBrain] = useState<BotLabBrain>(DEFAULT_BOT_BRAIN);
  const [p1BotBrain, setP1BotBrain] = useState<BotLabBrain>(DEFAULT_BOT_BRAIN);
  const [p2BotBrain, setP2BotBrain] = useState<BotLabBrain>(DEFAULT_AI_VS_AI_P2_BRAIN);
  const [firstPlayerChoice, setFirstPlayerChoice] = useState<FirstPlayerChoice>('random');
  const [activeSession, setActiveSession] = useState<ActiveSoloSession | null>(null);

  // Online 1v1 state
  const online = useOnlineRoomController();
  const [playerName, setPlayerName] = useState<string>(() => loadSavedPlayerName());
  const [joinCodeInput, setJoinCodeInput] = useState<string>(() =>
    initialRoomCode ? normalizeRoomCodeInput(initialRoomCode) : ''
  );
  const [copiedLink, setCopiedLink] = useState<'invite' | 'spectate' | null>(null);
  const [jsonPasteOpen, setJsonPasteOpen] = useState(false);
  const [jsonPasteText, setJsonPasteText] = useState('');
  const [jsonPasteError, setJsonPasteError] = useState<string | null>(null);

  const onlineRoomCodeRef = useRef<string | null>(null);
  onlineRoomCodeRef.current = online.roomCode;
  const { joinRoom: joinOnlineRoom } = online;

  // Auto-join on mount when arriving via ?room=CODE&spectate=1 OR returning with a stored reconnectToken
  useEffect(() => {
    if (!initialRoomCode) return;
    const normalized = normalizeRoomCodeInput(initialRoomCode);
    if (!normalized) return;
    if (onlineRoomCodeRef.current === normalized) return;

    if (initialSpectate) {
      void joinOnlineRoom(normalized, loadSavedPlayerName(), 'SPECTATOR');
      return;
    }

    const stored = loadStoredRoomSession(normalized);
    if (stored?.reconnectToken) {
      void joinOnlineRoom(normalized, stored.displayName || loadSavedPlayerName());
    }
  }, [initialRoomCode, initialSpectate, joinOnlineRoom]);

  // Keep browser URL synced whenever connected to a room
  useEffect(() => {
    if (online.roomCode && online.seat) {
      onRoomUrlSync?.(online.roomCode, online.seat === 'SPECTATOR');
    }
  }, [online.roomCode, online.seat, onRoomUrlSync]);

  // Clear copy feedback after 2s
  useEffect(() => {
    if (!copiedLink) return;
    const timer = window.setTimeout(() => setCopiedLink(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copiedLink]);

  const handleLeaveOnlineRoom = useCallback(() => {
    online.leaveRoom();
    onRoomUrlSync?.(null, false);
  }, [online, onRoomUrlSync]);

  const cardCatalog = useMemo(
    () => new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c])),
    [dataset.cards]
  );

  const allDecks = useMemo(
    () => [...customDecks, ...starterDecks],
    [customDecks, starterDecks]
  );

  const playtestDecks = useMemo(
    () => starterDecks.filter((d) => d.id.startsWith('playtest-')),
    [starterDecks]
  );
  const classicStarterDecks = useMemo(
    () => starterDecks.filter((d) => !d.id.startsWith('playtest-')),
    [starterDecks]
  );

  const resolveDeck = useCallback(
    (deckId: string, fallbackIndex: number): DeckList => {
      const found = allDecks.find((d) => d.id === deckId);
      if (found) return { ...found, leadingOrder: [...found.leadingOrder] };
      const fb = starterDecks[fallbackIndex] ?? starterDecks[0] ?? FALLBACK_DECK;
      return { ...fb, leadingOrder: [...fb.leadingOrder] };
    },
    [allDecks, starterDecks]
  );

  const playerDeck = useMemo(
    () => resolveDeck(selectedP1DeckId, 0),
    [resolveDeck, selectedP1DeckId]
  );
  const botDeck = useMemo(
    () => resolveDeck(selectedP2DeckId, 1),
    [resolveDeck, selectedP2DeckId]
  );

  const playerValidation = useMemo(
    () => validateDeck(playerDeck, cardCatalog),
    [playerDeck, cardCatalog]
  );
  const botValidation = useMemo(
    () => validateDeck(botDeck, cardCatalog),
    [botDeck, cardCatalog]
  );

  const canStart = playerValidation.valid && botValidation.valid;

  const handleRandomizeDeck = (target: 'P1' | 'P2') => {
    if (allDecks.length === 0) return;
    const currentId = target === 'P1' ? playerDeck.id : botDeck.id;
    const pool = allDecks.filter((d) => d.id !== currentId);
    const list = pool.length > 0 ? pool : allDecks;
    const pick = list[Math.floor(Math.random() * list.length)];
    if (!pick) return;
    if (target === 'P1') {
      onSelectP1DeckId(pick.id);
    } else {
      onSelectP2DeckId(pick.id);
    }
  };

  const handleStartSoloMatch = () => {
    if (!canStart) return;
    const resolvedFirst: PlayerId =
      firstPlayerChoice === 'random'
        ? Math.random() < 0.5
          ? 'P1'
          : 'P2'
        : firstPlayerChoice;
    const seed = Math.floor(Math.random() * 89_000_000) + 10_000_000;
    setActiveSession({
      sessionId: Date.now(),
      playerDeck,
      botDeck,
      viewerSeat: 'P1',
      firstPlayer: resolvedFirst,
      botBrain,
      botVsBot,
      p1BotBrain,
      p2BotBrain,
      seed,
    });
  };

  const handleCopyLink = async (kind: 'invite' | 'spectate') => {
    if (!online.roomCode) return;
    const url = buildShareUrl(online.roomCode, kind === 'spectate');
    try {
      await navigator.clipboard.writeText(url);
      setCopiedLink(kind);
    } catch {
      window.prompt('Copy link:', url);
    }
  };

  const handleSelectOnlineDeck = (deckId: string) => {
    onSelectP1DeckId(deckId);
    const chosen = resolveDeck(deckId, 0);
    if (online.connectionStatus === 'connected' && (online.seat === 'P1' || online.seat === 'P2')) {
      online.submitDeck(chosen);
    }
  };

  const handleSubmitJsonDeck = () => {
    setJsonPasteError(null);
    const parsed = deserializeDeckFromJson(jsonPasteText);
    if (parsed.error || !parsed.deck) {
      setJsonPasteError(parsed.error ?? 'Invalid deck JSON.');
      return;
    }
    const validation = validateDeck(parsed.deck, cardCatalog);
    if (!validation.valid) {
      setJsonPasteError(validation.errors.slice(0, 3).join(' '));
      return;
    }
    online.submitDeck(parsed.deck);
    setJsonPasteOpen(false);
    setJsonPasteText('');
  };

  // =========================================================================
  // ACTIVE MATCH VIEWS (Online 1v1 Player, Online Spectator, or Solo vs. Bot)
  // =========================================================================
  if (
    online.room &&
    (online.room.phase === 'IN_GAME' || online.room.phase === 'FINISHED') &&
    online.matchController
  ) {
    return (
      <PlayerMatchView
        controller={{
          ...online.matchController,
          onExitMatch: handleLeaveOnlineRoom,
        }}
        cardCatalog={cardCatalog}
        onlineError={online.error}
        onDismissOnlineError={online.clearError}
        onReconnect={online.reconnect}
      />
    );
  }

  if (
    online.room &&
    (online.room.phase === 'IN_GAME' || online.room.phase === 'FINISHED') &&
    online.spectatorController
  ) {
    return (
      <PlayerMatchView
        controller={{
          ...online.spectatorController,
          onExitMatch: handleLeaveOnlineRoom,
        }}
        cardCatalog={cardCatalog}
        spectator
        onlineError={online.error}
        onDismissOnlineError={online.clearError}
        onReconnect={online.reconnect}
      />
    );
  }

  if (activeSession) {
    return (
      <ActiveSoloMatch
        key={activeSession.sessionId}
        session={activeSession}
        cardCatalog={cardCatalog}
        onExitMatch={() => setActiveSession(null)}
      />
    );
  }

  // =========================================================================
  // SOLO DECK PICKER HELPER
  // =========================================================================
  const renderDeckPickerCard = (
    role: 'player' | 'bot',
    deck: DeckList,
    validation: ReturnType<typeof validateDeck>,
    onSelectId: (id: string) => void
  ) => {
    const loyaltyInfo = validateLoyalty(deck.loyalty);
    const leadingFaction = getLeadingLoyalty(deck.loyalty, deck.leadingOrder);
    const accentColor = leadingFaction ? FACTION_COLORS[leadingFaction] : '#94A3B8';
    const isCustom = customDecks.some((d) => d.id === deck.id);
    const declaredText =
      loyaltyInfo.declaredFactions.length > 0
        ? deck.leadingOrder.map((f) => `${f} L${deck.loyalty[f]}`).join(' · ')
        : 'Mono-Zal (0 declared)';

    return (
      <div
        style={{ borderTopWidth: '3px', borderTopColor: accentColor }}
        className="rounded-lg border border-[#334155] bg-[#1E293B] p-5 space-y-4"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 space-y-0.5">
            <p className="text-xs font-medium text-[#94A3B8]">
              <span>
                {role === 'player'
                  ? botVsBot
                    ? 'P1 Bot Deck (Bottom Seat)'
                    : 'Your Deck (Bottom Seat)'
                  : botVsBot
                    ? 'P2 Bot Deck (Top Seat)'
                    : 'Opponent Bot Deck (Top Seat)'}
              </span>
              <span aria-hidden="true"> · </span>
              <span style={{ color: accentColor }}>{leadingFaction ?? 'Mono-Zal'}</span>
              {isCustom && (
                <>
                  <span aria-hidden="true"> · </span>
                  <span className="text-[#D97706]">Custom</span>
                </>
              )}
            </p>
            <h3 className="text-base font-semibold text-[#F8FAFC] truncate">{deck.name}</h3>
            {deck.description && (
              <p className="text-xs text-[#94A3B8] line-clamp-2">{deck.description}</p>
            )}
          </div>

          <div className="shrink-0 text-xs font-mono tabular-nums pt-0.5">
            {validation.valid ? (
              <span className="inline-flex items-center gap-1 text-[#4ADE80] font-medium">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                {validation.cardCount}/{validation.targetSize}
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[#FCA5A5] font-medium">
                <AlertCircle className="h-4 w-4" aria-hidden="true" />
                Invalid
              </span>
            )}
          </div>
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={`play-deck-${role}`}
              className="text-xs font-medium text-[#CBD5E1]"
            >
              Choose Deck
            </label>
            <div className="flex items-center gap-3">
              {(role === 'bot' || botVsBot) && (
                <button
                  type="button"
                  onClick={() => handleRandomizeDeck(role === 'player' ? 'P1' : 'P2')}
                  className="inline-flex items-center gap-1 text-xs font-medium text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
                >
                  <Shuffle className="h-3 w-3" aria-hidden="true" />
                  <span>Randomize</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => onOpenDeckBuilder(role === 'player' ? 'P1' : 'P2', deck.id)}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#D97706] hover:text-[#F59E0B] hover:underline cursor-pointer whitespace-nowrap"
              >
                <Pencil className="h-3 w-3" aria-hidden="true" />
                <span>Edit</span>
              </button>
            </div>
          </div>

          <select
            id={`play-deck-${role}`}
            value={deck.id}
            onChange={(e) => onSelectId(e.target.value)}
            className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
          >
            {customDecks.length > 0 && (
              <optgroup label="Saved Custom Decks">
                {customDecks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name} ({d.cardIds.length} cards)
                  </option>
                ))}
              </optgroup>
            )}
            {playtestDecks.length > 0 && (
              <optgroup label="Competitive Playtest Decks">
                {playtestDecks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </optgroup>
            )}
            {classicStarterDecks.length > 0 && (
              <optgroup label="Starter Decks">
                {classicStarterDecks.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#334155]/70 pt-3 text-xs text-[#94A3B8]">
          <span>{declaredText}</span>
          <span className="font-mono tabular-nums text-[#CBD5E1]">
            Tax T={loyaltyInfo.zalTax}
          </span>
        </div>

        {!validation.valid && (
          <ul className="rounded-md border border-[#DC2626]/50 bg-[#DC2626]/10 px-3 py-2 text-xs text-[#FCA5A5] list-disc list-inside space-y-0.5">
            {validation.errors.slice(0, 3).map((err, i) => (
              <li key={i}>{err}</li>
            ))}
          </ul>
        )}
      </div>
    );
  };

  // =========================================================================
  // ONLINE 1v1 TAB CONTENT
  // =========================================================================
  const renderOnlineTab = () => {
    // 1. IN-ROOM LOBBY VIEW
    if (online.room) {
      const { room, seat } = online;
      const isPlayerSeat = seat === 'P1' || seat === 'P2';
      const mySeatMeta = isPlayerSeat ? room.players[seat] : null;
      const onlineDeckLoyalty = validateLoyalty(playerDeck.loyalty);
      const onlineDeckLeading = getLeadingLoyalty(playerDeck.loyalty, playerDeck.leadingOrder);
      const onlineDeckAccent = onlineDeckLeading ? FACTION_COLORS[onlineDeckLeading] : '#94A3B8';
      const isSelectedDeckSubmitted =
        Boolean(mySeatMeta?.deckSubmitted) && mySeatMeta?.deckName === playerDeck.name;

      return (
        <div className="space-y-5">
          {/* Room Header & Shareable Invite Controls */}
          <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs font-medium uppercase tracking-wider text-[#94A3B8]">
                    Room Code
                  </span>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      online.connectionStatus === 'connected'
                        ? 'border-[#16A34A]/50 bg-[#16A34A]/15 text-[#86EFAC]'
                        : online.connectionStatus === 'reconnecting' ||
                            online.connectionStatus === 'connecting'
                          ? 'border-[#D97706]/60 bg-[#D97706]/15 text-[#FDE68A]'
                          : 'border-[#DC2626]/60 bg-[#DC2626]/15 text-[#FCA5A5]'
                    }`}
                  >
                    {online.connectionStatus === 'connected' ? (
                      <Wifi className="h-3 w-3" aria-hidden="true" />
                    ) : (
                      <WifiOff className="h-3 w-3" aria-hidden="true" />
                    )}
                    <span>
                      {online.connectionStatus === 'connected'
                        ? 'Connected'
                        : online.connectionStatus === 'reconnecting'
                          ? 'Reconnecting…'
                          : online.connectionStatus === 'connecting'
                            ? 'Connecting…'
                            : 'Disconnected'}
                    </span>
                  </span>
                  {room.spectatorCount > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-full border border-[#38BDF8]/50 bg-[#0C4A6E]/40 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#BAE6FD]">
                      <Eye className="h-3 w-3" aria-hidden="true" />
                      <span>
                        {room.spectatorCount}{' '}
                        {room.spectatorCount === 1 ? 'Spectator' : 'Spectators'}
                      </span>
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3">
                  <span className="font-mono text-3xl font-extrabold tracking-[0.22em] text-[#F8FAFC]">
                    {room.roomCode}
                  </span>
                  {seat && (
                    <span className="rounded-md border border-[#D97706]/50 bg-[#D97706]/15 px-2 py-0.5 font-mono text-xs font-semibold text-[#FDE68A]">
                      {seat === 'SPECTATOR' ? 'Spectator' : `Seat ${seat}`}
                    </span>
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopyLink('invite')}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#D97706]/60 bg-[#D97706]/15 px-3 py-2 text-xs font-semibold text-[#FDE68A] hover:bg-[#D97706]/25 cursor-pointer transition-colors"
                >
                  {copiedLink === 'invite' ? (
                    <Check className="h-3.5 w-3.5 text-[#4ADE80]" aria-hidden="true" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {copiedLink === 'invite' ? 'Invite Link Copied!' : 'Copy Invite Link'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => void handleCopyLink('spectate')}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs font-medium text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer transition-colors"
                >
                  {copiedLink === 'spectate' ? (
                    <Check className="h-3.5 w-3.5 text-[#4ADE80]" aria-hidden="true" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  )}
                  <span>
                    {copiedLink === 'spectate' ? 'Spectator Link Copied!' : 'Copy Spectator Link'}
                  </span>
                </button>

                {online.connectionStatus === 'disconnected' && (
                  <button
                    type="button"
                    onClick={online.reconnect}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#D97706] px-3 py-2 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer"
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Reconnect</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={handleLeaveOnlineRoom}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs font-medium text-[#94A3B8] hover:border-[#DC2626]/60 hover:text-[#FCA5A5] cursor-pointer transition-colors"
                >
                  <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Leave Room</span>
                </button>
              </div>
            </div>

            {online.error && (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#DC2626]/60 bg-[#DC2626]/15 px-3 py-2 text-xs text-[#FCA5A5]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>{online.error}</span>
                </span>
                <button
                  type="button"
                  onClick={online.clearError}
                  className="rounded border border-[#DC2626]/50 px-2 py-0.5 text-[11px] text-[#FECACA] hover:bg-[#DC2626]/25 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}
          </section>

          {/* Two Seat Status Cards */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {(['P1', 'P2'] as PlayerId[]).map((pid) => {
              const meta = room.players[pid];
              const isMe = seat === pid;
              return (
                <div
                  key={pid}
                  className={`rounded-lg border p-4 space-y-3 transition-colors ${
                    meta?.ready
                      ? 'border-[#16A34A]/70 bg-[#1E293B]'
                      : isMe
                        ? 'border-[#D97706]/70 bg-[#1E293B]'
                        : 'border-[#334155] bg-[#1E293B]/80'
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs font-semibold uppercase tracking-wider text-[#94A3B8]">
                          Seat {pid}
                        </span>
                        {isMe && (
                          <span className="rounded bg-[#D97706]/20 border border-[#D97706]/50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#FDE68A]">
                            You
                          </span>
                        )}
                      </div>
                      <h3 className="text-base font-bold text-[#F8FAFC] truncate">
                        {meta ? meta.displayName : 'Waiting for opponent…'}
                      </h3>
                    </div>

                    {meta ? (
                      <span
                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[10px] font-semibold shrink-0 ${
                          meta.connected
                            ? 'border-[#16A34A]/50 bg-[#16A34A]/15 text-[#86EFAC]'
                            : 'border-[#DC2626]/60 bg-[#DC2626]/15 text-[#FCA5A5]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full ${
                            meta.connected ? 'bg-[#4ADE80]' : 'bg-[#EF4444]'
                          }`}
                        />
                        <span>{meta.connected ? 'Connected' : 'Offline'}</span>
                      </span>
                    ) : (
                      <span className="rounded-full border border-[#334155] bg-[#0F172A] px-2.5 py-0.5 font-mono text-[10px] text-[#64748B]">
                        Open Seat
                      </span>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#334155]/70 pt-3 text-xs">
                    <div className="min-w-0">
                      {meta?.deckSubmitted ? (
                        <div className="space-y-0.5">
                          <p className="font-semibold text-[#E2E8F0] truncate">
                            {meta.deckName ?? 'Submitted Deck'}
                          </p>
                          {meta.deckSummary && (
                            <p className="font-mono text-[11px] text-[#94A3B8] truncate">
                              {meta.deckSummary}
                            </p>
                          )}
                        </div>
                      ) : (
                        <span className="text-[#64748B]">
                          {meta ? 'No deck submitted yet' : 'Share invite link to fill seat'}
                        </span>
                      )}
                    </div>

                    {meta && (
                      <span
                        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 font-mono text-[11px] font-semibold shrink-0 ${
                          meta.ready
                            ? 'border-[#16A34A]/60 bg-[#16A34A]/20 text-[#86EFAC]'
                            : 'border-[#334155] bg-[#0F172A] text-[#94A3B8]'
                        }`}
                      >
                        {meta.ready && <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />}
                        <span>{meta.ready ? 'Ready' : 'Not Ready'}</span>
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* Spectator Waiting Banner OR Player Deck Picker & Ready Controls */}
          {seat === 'SPECTATOR' ? (
            <section className="rounded-xl border border-[#38BDF8]/50 bg-[#0C4A6E]/25 p-6 text-center space-y-2">
              <div className="mx-auto flex h-10 w-10 items-center justify-center rounded-full border border-[#38BDF8]/50 bg-[#0C4A6E]/50 text-[#BAE6FD]">
                <Eye className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="text-base font-bold text-[#F8FAFC]">
                Watching Room {room.roomCode}
              </h2>
              <p className="text-sm text-[#CBD5E1] max-w-md mx-auto">
                Waiting for players to submit decks and ready up… The live read-only battlefield
                will open automatically as soon as the match begins.
              </p>
            </section>
          ) : isPlayerSeat ? (
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {/* Online Deck Picker + JSON Paste */}
              <section
                style={{ borderTopWidth: '3px', borderTopColor: onlineDeckAccent }}
                className="rounded-lg border border-[#334155] bg-[#1E293B] p-5 space-y-4"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <p className="text-xs font-medium text-[#94A3B8]">
                      <span>Your Match Deck (Seat {seat})</span>
                      <span aria-hidden="true"> · </span>
                      <span style={{ color: onlineDeckAccent }}>
                        {onlineDeckLeading ?? 'Mono-Zal'}
                      </span>
                    </p>
                    <h3 className="text-base font-semibold text-[#F8FAFC] truncate">
                      {playerDeck.name}
                    </h3>
                  </div>

                  <div className="shrink-0 text-xs font-mono tabular-nums pt-0.5">
                    {playerValidation.valid ? (
                      <span className="inline-flex items-center gap-1 text-[#4ADE80] font-medium">
                        <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                        {playerValidation.cardCount}/{playerValidation.targetSize}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[#FCA5A5] font-medium">
                        <AlertCircle className="h-4 w-4" aria-hidden="true" />
                        Invalid
                      </span>
                    )}
                  </div>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="online-deck-select"
                      className="text-xs font-medium text-[#CBD5E1]"
                    >
                      Select Saved or Starter Deck
                    </label>
                    <button
                      type="button"
                      onClick={() => onOpenDeckBuilder('P1', playerDeck.id)}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#D97706] hover:text-[#F59E0B] hover:underline cursor-pointer"
                    >
                      <Pencil className="h-3 w-3" aria-hidden="true" />
                      <span>Deck Builder</span>
                    </button>
                  </div>

                  <select
                    id="online-deck-select"
                    value={playerDeck.id}
                    onChange={(e) => handleSelectOnlineDeck(e.target.value)}
                    className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
                  >
                    {customDecks.length > 0 && (
                      <optgroup label="Saved Custom Decks">
                        {customDecks.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name} ({d.cardIds.length} cards)
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {playtestDecks.length > 0 && (
                      <optgroup label="Competitive Playtest Decks">
                        {playtestDecks.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                    {classicStarterDecks.length > 0 && (
                      <optgroup label="Starter Decks">
                        {classicStarterDecks.map((d) => (
                          <option key={d.id} value={d.id}>
                            {d.name}
                          </option>
                        ))}
                      </optgroup>
                    )}
                  </select>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-xs text-[#94A3B8]">
                      {onlineDeckLoyalty.declaredFactions.length > 0
                        ? playerDeck.leadingOrder
                            .map((f) => `${f} L${playerDeck.loyalty[f]}`)
                            .join(' · ')
                        : 'Mono-Zal (0 declared)'}
                    </span>

                    <button
                      type="button"
                      disabled={online.connectionStatus !== 'connected'}
                      onClick={() => online.submitDeck(playerDeck)}
                      className={`inline-flex items-center gap-1.5 rounded-md px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 ${
                        isSelectedDeckSubmitted
                          ? 'border border-[#16A34A]/60 bg-[#16A34A]/20 text-[#86EFAC]'
                          : 'bg-[#D97706] text-[#0F172A] hover:bg-[#F59E0B]'
                      }`}
                    >
                      {isSelectedDeckSubmitted ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Deck Submitted</span>
                        </>
                      ) : (
                        <span>Submit Deck</span>
                      )}
                    </button>
                  </div>
                </div>

                {!playerValidation.valid && (
                  <ul className="rounded-md border border-[#DC2626]/50 bg-[#DC2626]/10 px-3 py-2 text-xs text-[#FCA5A5] list-disc list-inside space-y-0.5">
                    {playerValidation.errors.slice(0, 3).map((err, i) => (
                      <li key={i}>{err}</li>
                    ))}
                  </ul>
                )}

                {/* Collapsible Paste Deck JSON */}
                <div className="border-t border-[#334155]/70 pt-3 space-y-2">
                  <button
                    type="button"
                    aria-expanded={jsonPasteOpen}
                    onClick={() => {
                      setJsonPasteOpen((prev) => !prev);
                      setJsonPasteError(null);
                    }}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                  >
                    <Code2 className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
                    <span>
                      {jsonPasteOpen ? 'Hide Paste Deck JSON' : 'Paste Deck JSON from Deck Builder'}
                    </span>
                  </button>

                  {jsonPasteOpen && (
                    <div className="space-y-2">
                      <textarea
                        rows={4}
                        value={jsonPasteText}
                        onChange={(e) => setJsonPasteText(e.target.value)}
                        placeholder='Paste exported Deck JSON here ({"id": "...", "name": "...", "loyalty": {...}, "cardIds": [...]})'
                        className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 font-mono text-xs text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#D97706] focus:outline-none"
                      />
                      {jsonPasteError && (
                        <p className="text-xs text-[#FCA5A5]">{jsonPasteError}</p>
                      )}
                      <div className="flex justify-end">
                        <button
                          type="button"
                          disabled={
                            !jsonPasteText.trim() || online.connectionStatus !== 'connected'
                          }
                          onClick={handleSubmitJsonDeck}
                          className="rounded-md bg-[#D97706] px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 cursor-pointer"
                        >
                          Submit JSON Deck
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </section>

              {/* First Player Preference + Ready Up Control */}
              <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-5 flex flex-col justify-between space-y-5">
                <div className="space-y-3">
                  <div className="flex items-center gap-2">
                    <Swords className="h-4 w-4 text-[#D97706]" aria-hidden="true" />
                    <h2 className="text-sm font-semibold text-[#F8FAFC]">First Player</h2>
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    {(
                      [
                        { id: 'RANDOM', label: 'Random', sub: 'Server coin flip' },
                        {
                          id: 'P1',
                          label: room.players.P1?.displayName ?? 'Seat P1',
                          sub: 'P1 goes first',
                        },
                        {
                          id: 'P2',
                          label: room.players.P2?.displayName ?? 'Seat P2',
                          sub: 'P2 goes first',
                        },
                      ] as Array<{ id: FirstPlayerPreference; label: string; sub: string }>
                    ).map((opt) => {
                      const selected = room.firstPlayerPref === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          aria-pressed={selected}
                          disabled={online.connectionStatus !== 'connected'}
                          onClick={() => online.setFirstPlayerPref(opt.id)}
                          className={`rounded-md border p-2.5 text-left transition-colors cursor-pointer space-y-0.5 disabled:opacity-40 ${
                            selected
                              ? 'border-[#D97706] bg-[#D97706]/15 text-[#F8FAFC]'
                              : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569]'
                          }`}
                        >
                          <p className="text-xs font-semibold truncate">{opt.label}</p>
                          <p className="text-[11px] text-[#94A3B8]">{opt.sub}</p>
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="space-y-2.5 border-t border-[#334155]/70 pt-4">
                  <button
                    type="button"
                    disabled={
                      !mySeatMeta?.deckSubmitted || online.connectionStatus !== 'connected'
                    }
                    onClick={() => online.setReady(!(mySeatMeta?.ready ?? false))}
                    className={`w-full inline-flex items-center justify-center gap-2 rounded-lg px-5 py-3 text-sm font-bold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                      mySeatMeta?.ready
                        ? 'border border-[#475569] bg-[#0F172A] text-[#E2E8F0] hover:border-[#94A3B8]'
                        : 'bg-[#16A34A] text-white hover:bg-[#22C55E] shadow-[0_6px_20px_rgba(22,163,74,0.3)]'
                    }`}
                  >
                    <UserCheck className="h-4 w-4" aria-hidden="true" />
                    <span>{mySeatMeta?.ready ? 'Cancel Ready' : 'Ready Up'}</span>
                  </button>

                  <p className="text-center text-xs text-[#94A3B8]">
                    {!mySeatMeta?.deckSubmitted
                      ? 'Submit a legal 40-card deck above to enable Ready Up.'
                      : mySeatMeta.ready
                        ? 'You are Ready — waiting for your opponent to ready up!'
                        : 'Match starts automatically when both players are Ready!'}
                  </p>
                </div>
              </section>
            </div>
          ) : null}
        </div>
      );
    }

    // 2. ENTRY VIEW (Not in a room yet: Display Name + Create Room + Join Room)
    const normalizedJoinCode = normalizeRoomCodeInput(joinCodeInput);

    return (
      <div className="space-y-5">
        {/* Display Name Bar */}
        <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-0.5">
            <label
              htmlFor="online-player-name"
              className="text-sm font-semibold text-[#F8FAFC] block"
            >
              Your Display Name
            </label>
            <p className="text-xs text-[#94A3B8]">
              Shown to your opponent and spectators in the lobby and match log.
            </p>
          </div>
          <input
            id="online-player-name"
            type="text"
            maxLength={24}
            value={playerName}
            onChange={(e) => {
              setPlayerName(e.target.value);
              savePlayerName(e.target.value);
            }}
            placeholder="e.g. Archmage"
            className="w-full sm:w-64 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-sm text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#D97706] focus:outline-none"
          />
        </section>

        {/* Error Alert (with 1-click Watch as Spectator fallback if ROOM_FULL) */}
        {online.error && (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#DC2626]/60 bg-[#DC2626]/15 px-4 py-3 text-xs text-[#FCA5A5]"
          >
            <span className="inline-flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{online.error}</span>
            </span>
            <div className="flex items-center gap-2">
              {online.lastErrorCode === 'ROOM_FULL' && normalizedJoinCode.length >= 4 && (
                <button
                  type="button"
                  onClick={() =>
                    void online.joinRoom(normalizedJoinCode, playerName, 'SPECTATOR')
                  }
                  className="inline-flex items-center gap-1 rounded-md border border-[#38BDF8]/60 bg-[#0C4A6E]/50 px-2.5 py-1 text-xs font-semibold text-[#BAE6FD] hover:bg-[#0C4A6E]/80 cursor-pointer"
                >
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Watch as Spectator</span>
                </button>
              )}
              <button
                type="button"
                onClick={online.clearError}
                className="rounded border border-[#DC2626]/50 px-2 py-1 text-[11px] text-[#FECACA] hover:bg-[#DC2626]/25 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* Create Room + Join Room Cards */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {/* Create Room */}
          <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-6 flex flex-col justify-between space-y-5">
            <div className="space-y-2">
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#D97706]/50 bg-[#D97706]/15 text-[#FDE68A]">
                <Plus className="h-5 w-5" aria-hidden="true" />
              </div>
              <h2 className="text-lg font-bold text-[#F8FAFC]">Create Private Room</h2>
              <p className="text-sm text-[#94A3B8] leading-relaxed">
                Spin up an authoritative 1v1 match room with a 6-character code, per-seat hidden
                hands, server-validated decks, and instant invite &amp; spectator links.
              </p>
            </div>

            <button
              type="button"
              disabled={online.isBusy}
              onClick={() => void online.createAndJoin(playerName)}
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#D97706] px-5 py-3 text-sm font-bold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-45 transition-colors cursor-pointer shadow-[0_6px_20px_rgba(217,119,6,0.28)]"
            >
              <Globe className="h-4 w-4" aria-hidden="true" />
              <span>{online.isBusy ? 'Connecting…' : 'Create Room'}</span>
            </button>
          </section>

          {/* Join Room */}
          <section className="rounded-xl border border-[#334155] bg-[#1E293B] p-6 flex flex-col justify-between space-y-5">
            <div className="space-y-3">
              <div className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#38BDF8]/50 bg-[#0C4A6E]/40 text-[#BAE6FD]">
                <Users className="h-5 w-5" aria-hidden="true" />
              </div>
              <div className="space-y-1">
                <h2 className="text-lg font-bold text-[#F8FAFC]">Join Existing Room</h2>
                <p className="text-sm text-[#94A3B8]">
                  Enter a friend&apos;s room code to sit down as Player 2 or watch live as a
                  spectator.
                </p>
              </div>

              <div className="space-y-1.5 pt-1">
                <label
                  htmlFor="online-room-code"
                  className="text-xs font-medium text-[#CBD5E1] block"
                >
                  Room Code
                </label>
                <input
                  id="online-room-code"
                  type="text"
                  maxLength={12}
                  value={joinCodeInput}
                  onChange={(e) => setJoinCodeInput(normalizeRoomCodeInput(e.target.value))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && normalizedJoinCode.length >= 4 && !online.isBusy) {
                      void online.joinRoom(normalizedJoinCode, playerName);
                    }
                  }}
                  placeholder="ABCDEF"
                  autoComplete="off"
                  spellCheck={false}
                  className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-3.5 py-2.5 font-mono text-lg font-bold tracking-[0.2em] uppercase text-[#F8FAFC] placeholder:text-[#475569] focus:border-[#D97706] focus:outline-none"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <button
                type="button"
                disabled={online.isBusy || normalizedJoinCode.length < 4}
                onClick={() => void online.joinRoom(normalizedJoinCode, playerName)}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#D97706] px-4 py-2.5 text-sm font-bold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <Swords className="h-4 w-4" aria-hidden="true" />
                <span>Join as Player</span>
              </button>

              <button
                type="button"
                disabled={online.isBusy || normalizedJoinCode.length < 4}
                onClick={() =>
                  void online.joinRoom(normalizedJoinCode, playerName, 'SPECTATOR')
                }
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-[#475569] bg-[#0F172A] px-4 py-2.5 text-sm font-semibold text-[#E2E8F0] hover:border-[#38BDF8] hover:text-[#BAE6FD] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <Eye className="h-4 w-4" aria-hidden="true" />
                <span>Watch as Spectator</span>
              </button>
            </div>
          </section>
        </div>
      </div>
    );
  };

  return (
    <div className="mx-auto max-w-[1160px] px-4 py-6 space-y-6">
      {/* Header + Mode Switcher */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-bold tracking-tight text-[#F8FAFC]">
            Play Remnants
          </h1>
          <p className="text-sm text-[#94A3B8]">
            {lobbyMode === 'online'
              ? 'Server-authoritative online 1v1 rooms with hidden hands, live Reply Chains, and spectator links.'
              : 'Single-player point-of-view battlefield with hidden opponent hands, authentic Reply Chains, and tactical bot AI.'}
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Play mode"
          className="inline-flex items-center gap-1 rounded-lg border border-[#334155] bg-[#1E293B] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={lobbyMode === 'solo'}
            onClick={() => setLobbyMode('solo')}
            className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              lobbyMode === 'solo'
                ? 'bg-[#D97706] text-[#0F172A]'
                : 'text-[#94A3B8] hover:text-[#F8FAFC]'
            }`}
          >
            <Bot className="h-4 w-4" aria-hidden="true" />
            <span>Solo vs. Bot</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={lobbyMode === 'online'}
            onClick={() => setLobbyMode('online')}
            className={`inline-flex items-center gap-2 rounded-md px-4 py-2 text-sm font-semibold transition-colors cursor-pointer whitespace-nowrap ${
              lobbyMode === 'online'
                ? 'bg-[#D97706] text-[#0F172A]'
                : 'text-[#94A3B8] hover:text-[#F8FAFC]'
            }`}
          >
            <Globe className="h-4 w-4" aria-hidden="true" />
            <span>Online 1v1</span>
            {online.roomCode ? (
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-bold ${
                  lobbyMode === 'online'
                    ? 'bg-[#0F172A]/25 text-[#0F172A]'
                    : 'bg-[#16A34A]/20 text-[#86EFAC]'
                }`}
              >
                {online.roomCode}
              </span>
            ) : (
              <span
                className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                  lobbyMode === 'online'
                    ? 'bg-[#0F172A]/20 text-[#0F172A]'
                    : 'bg-[#16A34A]/15 text-[#86EFAC]'
                }`}
              >
                Live
              </span>
            )}
          </button>
        </div>
      </div>

      {lobbyMode === 'online' ? (
        renderOnlineTab()
      ) : (
        <div className="space-y-5">
          {/* Local Mode Sub-Toggle: Play vs AI | Watch AI vs AI */}
          <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-3.5 flex flex-wrap items-center justify-between gap-3">
            <div
              role="group"
              aria-label="Local match mode"
              className="inline-flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] p-1"
            >
              <button
                type="button"
                aria-pressed={!botVsBot}
                onClick={() => setBotVsBot(false)}
                className={`inline-flex items-center gap-1.5 rounded px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  !botVsBot
                    ? 'bg-[#D97706] text-[#0F172A]'
                    : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Play vs AI</span>
              </button>
              <button
                type="button"
                aria-pressed={botVsBot}
                onClick={() => setBotVsBot(true)}
                className={`inline-flex items-center gap-1.5 rounded px-3.5 py-1.5 text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  botVsBot
                    ? 'bg-[#38BDF8] text-[#0F172A]'
                    : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                <Tv className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Watch AI vs AI</span>
              </button>
            </div>

            <p className="text-xs text-[#94A3B8]">
              {botVsBot
                ? 'Observe any two Bot Lab generations battle with Pause, Step 1 Action, Speed presets, Undo, and dual-hand reveal.'
                : 'Challenge any evolved Bot Lab generation from single-player POV with hidden opponent hand.'}
            </p>
          </section>

          {/* Deck Pickers */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {renderDeckPickerCard('player', playerDeck, playerValidation, onSelectP1DeckId)}
            {renderDeckPickerCard('bot', botDeck, botValidation, onSelectP2DeckId)}
          </div>

          {/* Match Options: Bot Lab Generation(s) + First Player */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* Bot Generation Picker(s) */}
            <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Cpu className="h-4 w-4 text-[#A78BFA]" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-[#F8FAFC]">
                    {botVsBot ? 'Bot Lab Generations (P1 vs P2)' : 'Bot Generation'}
                  </h2>
                </div>
                <span className="rounded border border-[#A78BFA]/40 bg-[#7C3AED]/15 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#DDD6FE]">
                  Bot Lab
                </span>
              </div>

              {botVsBot ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(() => {
                    const p1Opt =
                      BOT_BRAIN_OPTIONS.find((opt) => opt.id === p1BotBrain) ??
                      BOT_BRAIN_OPTIONS[0];
                    return (
                      <div className="space-y-1.5">
                        <label
                          htmlFor="ai-vs-ai-p1-brain"
                          className="block text-xs font-medium text-[#CBD5E1]"
                        >
                          P1 Bot Generation (Bottom)
                        </label>
                        <select
                          id="ai-vs-ai-p1-brain"
                          value={p1Opt?.id ?? p1BotBrain}
                          onChange={(e) => setP1BotBrain(resolveBotLabBrain(e.target.value))}
                          className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
                        >
                          {BOT_BRAIN_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        {p1Opt?.tagline && (
                          <p className="text-[11px] leading-snug text-[#94A3B8]">
                            {p1Opt.tagline}
                          </p>
                        )}
                      </div>
                    );
                  })()}

                  {(() => {
                    const p2Opt =
                      BOT_BRAIN_OPTIONS.find((opt) => opt.id === p2BotBrain) ??
                      BOT_BRAIN_OPTIONS[0];
                    return (
                      <div className="space-y-1.5">
                        <label
                          htmlFor="ai-vs-ai-p2-brain"
                          className="block text-xs font-medium text-[#CBD5E1]"
                        >
                          P2 Bot Generation (Top)
                        </label>
                        <select
                          id="ai-vs-ai-p2-brain"
                          value={p2Opt?.id ?? p2BotBrain}
                          onChange={(e) => setP2BotBrain(resolveBotLabBrain(e.target.value))}
                          className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
                        >
                          {BOT_BRAIN_OPTIONS.map((opt) => (
                            <option key={opt.id} value={opt.id}>
                              {opt.label}
                            </option>
                          ))}
                        </select>
                        {p2Opt?.tagline && (
                          <p className="text-[11px] leading-snug text-[#94A3B8]">
                            {p2Opt.tagline}
                          </p>
                        )}
                      </div>
                    );
                  })()}
                </div>
              ) : (
                (() => {
                  const selectedOpt =
                    BOT_BRAIN_OPTIONS.find((opt) => opt.id === botBrain) ??
                    BOT_BRAIN_OPTIONS[0];
                  return (
                    <div className="space-y-1.5">
                      <label
                        htmlFor="solo-bot-generation"
                        className="block text-xs font-medium text-[#CBD5E1]"
                      >
                        Opponent Bot Generation
                      </label>
                      <select
                        id="solo-bot-generation"
                        value={selectedOpt?.id ?? botBrain}
                        onChange={(e) => setBotBrain(resolveBotLabBrain(e.target.value))}
                        className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
                      >
                        {BOT_BRAIN_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                      {selectedOpt?.tagline && (
                        <p className="text-[11px] leading-snug text-[#94A3B8]">
                          {selectedOpt.tagline}
                        </p>
                      )}
                    </div>
                  );
                })()
              )}
            </section>

            {/* First Player */}
            <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 space-y-3 flex flex-col justify-between">
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <Swords className="h-4 w-4 text-[#D97706]" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-[#F8FAFC]">First Player</h2>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'random', label: 'Random', sub: 'Coin flip' },
                      {
                        id: 'P1',
                        label: botVsBot ? 'P1 Bot' : 'You (P1)',
                        sub: botVsBot ? 'P1 goes first' : 'Go first',
                      },
                      {
                        id: 'P2',
                        label: botVsBot ? 'P2 Bot' : 'Bot (P2)',
                        sub: botVsBot ? 'P2 goes first' : 'Go second',
                      },
                    ] as Array<{ id: FirstPlayerChoice; label: string; sub: string }>
                  ).map((opt) => {
                    const selected = firstPlayerChoice === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => setFirstPlayerChoice(opt.id)}
                        className={`rounded-md border p-2.5 text-left transition-colors cursor-pointer space-y-0.5 ${
                          selected
                            ? 'border-[#D97706] bg-[#D97706]/15 text-[#F8FAFC]'
                            : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569]'
                        }`}
                      >
                        <p className="text-xs font-semibold">{opt.label}</p>
                        <p className="text-[11px] text-[#94A3B8]">{opt.sub}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end">
                <button
                  type="button"
                  disabled={!canStart}
                  onClick={handleStartSoloMatch}
                  className={`w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg px-6 py-3 text-sm font-bold text-[#0F172A] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer ${
                    botVsBot
                      ? 'bg-[#38BDF8] hover:bg-[#7DD3FC] shadow-[0_6px_20px_rgba(56,189,248,0.28)]'
                      : 'bg-[#D97706] hover:bg-[#F59E0B] shadow-[0_6px_20px_rgba(217,119,6,0.3)]'
                  }`}
                >
                  {botVsBot ? (
                    <>
                      <Tv className="h-4 w-4" aria-hidden="true" />
                      <span>Watch AI vs AI</span>
                    </>
                  ) : (
                    <>
                      <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                      <span>Start Solo Match</span>
                    </>
                  )}
                </button>
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
