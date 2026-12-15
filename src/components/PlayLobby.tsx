import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeftRight,
  Bot,
  Check,
  CheckCircle2,
  Code2,
  Copy,
  Cpu,
  ExternalLink,
  Eye,
  Globe,
  KeyRound,
  Lock,
  LogOut,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  Shuffle,
  Sparkles,
  Swords,
  Tv,
  UserCheck,
  Users,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { RemnantsDataset } from '../data/tabs';
import {
  PUBLIC_BETA_FORMAT,
  RELEASE_FORMATS,
  isDeckLegalInFormat,
  validateDeck,
} from '../engine/decks';
import {
  FACTION_COLORS,
  getLeadingLoyalty,
  normalizeLeadingOrder,
  validateLoyalty,
} from '../engine/factions';
import type {
  CardDefinition,
  DeckList,
  NonZalFactionId,
  PlayerId,
  ReleaseFormatId,
} from '../engine/types';
import {
  BOT_BRAIN_OPTIONS,
  DEFAULT_BOT_BRAIN,
  resolveBotLabBrain,
  type BotLabBrain,
} from '../net/matchController';
import {
  loadSavedRoomInviteToken,
  saveRoomInviteToken,
  type FirstPlayerPrefChoice,
  type PlaytestPreferences,
  type PreferredLobbyMode,
} from '../net/playtestPreferences';
import type { FirstPlayerPreference } from '../net/protocol';
import { useLocalBotController } from '../net/useLocalBotController';
import {
  loadStoredRoomSession,
  normalizeRoomCodeInput,
  savePlayerName,
  type OnlineRoomController,
} from '../net/useOnlineRoomController';
import { DeckSelectorPicker } from './DeckSelectorPicker';
import { PlayerMatchView } from './PlayerMatchView';
import { parseSharedDeckInput } from './deckShare';
import { EXTERNAL_WEB_DECKBUILDER_URL } from './releaseConfig';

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
  playerName: string;
}

interface PlayLobbyProps {
  online: OnlineRoomController;
  dataset: RemnantsDataset;
  playtestDecks: DeckList[];
  customDecks: DeckList[];
  activeFormat: ReleaseFormatId;
  hasVaultAccess: boolean;
  prefs: PlaytestPreferences;
  onUpdatePrefs: (patch: Partial<PlaytestPreferences>) => void;
  onRefreshPrefs: () => void;
  onOpenFormatModal: () => void;
  onSaveCustomDeck: (deck: DeckList) => void;
  selectedP1DeckId: string;
  selectedP2DeckId: string;
  onSelectP1DeckId: (deckId: string) => void;
  onSelectP2DeckId: (deckId: string) => void;
  onOpenDeckBuilder: (playerId: PlayerId | null, deckId?: string) => void;
  initialRoomCode?: string | null;
  initialSpectate?: boolean;
  initialInviteToken?: string | null;
  onRoomUrlSync?: (
    roomCode: string | null,
    spectate?: boolean,
    inviteToken?: string | null
  ) => void;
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

function buildShareUrl(
  roomCode: string,
  spectate: boolean,
  inviteToken?: string | null
): string {
  if (typeof window === 'undefined') {
    const inv = inviteToken ? `&invite=${encodeURIComponent(inviteToken)}` : '';
    return `?room=${roomCode}${spectate ? '&spectate=1' : ''}${inv}`;
  }
  const url = new URL(window.location.href);
  url.search = '';
  url.searchParams.set('room', roomCode);
  if (spectate) {
    url.searchParams.set('spectate', '1');
  }
  if (inviteToken) {
    url.searchParams.set('invite', inviteToken);
  }
  return url.toString();
}

function ActiveSoloMatch({
  session,
  cardCatalog,
  initialFullControl,
  initialStepDelayMs,
  onPersistFullControl,
  onPersistStepDelayMs,
  onExitMatch,
}: {
  session: ActiveSoloSession;
  cardCatalog: Map<string, CardDefinition>;
  initialFullControl: boolean;
  initialStepDelayMs: number;
  onPersistFullControl: (hold: boolean) => void;
  onPersistStepDelayMs: (ms: number) => void;
  onExitMatch: () => void;
}) {
  const [fullControl, setFullControl] = useState(initialFullControl);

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
    stepDelayMs: initialStepDelayMs,
    playerName: session.playerName || undefined,
    fullControl,
    onExitMatch,
  });

  const wrappedSetStepDelay = useCallback(
    (ms: number) => {
      controller.onSetBotStepDelayMs?.(ms);
      onPersistStepDelayMs(ms);
    },
    [controller, onPersistStepDelayMs]
  );

  return (
    <PlayerMatchView
      controller={{
        ...controller,
        onSetBotStepDelayMs: controller.onSetBotStepDelayMs
          ? wrappedSetStepDelay
          : undefined,
      }}
      cardCatalog={cardCatalog}
      fullControl={fullControl}
      onToggleFullControl={
        session.botVsBot
          ? undefined
          : () =>
              setFullControl((prev) => {
                const next = !prev;
                onPersistFullControl(next);
                return next;
              })
      }
      spectator={session.botVsBot}
    />
  );
}

export function PlayLobby({
  online,
  dataset,
  playtestDecks,
  customDecks,
  activeFormat,
  hasVaultAccess,
  prefs,
  onUpdatePrefs,
  onRefreshPrefs,
  onOpenFormatModal,
  onSaveCustomDeck,
  selectedP1DeckId,
  selectedP2DeckId,
  onSelectP1DeckId,
  onSelectP2DeckId,
  onOpenDeckBuilder,
  initialRoomCode = null,
  initialSpectate = false,
  initialInviteToken = null,
  onRoomUrlSync,
}: PlayLobbyProps) {
  const [lobbyMode, setLobbyMode] = useState<PreferredLobbyMode>(() =>
    initialRoomCode ? 'online' : prefs.preferredLobbyMode
  );
  const [botVsBot, setBotVsBot] = useState<boolean>(false);
  const [botBrain, setBotBrain] = useState<BotLabBrain>(prefs.botBrain);
  const [p1BotBrain, setP1BotBrain] = useState<BotLabBrain>(prefs.p1BotBrain);
  const [p2BotBrain, setP2BotBrain] = useState<BotLabBrain>(prefs.p2BotBrain);
  const [firstPlayerChoice, setFirstPlayerChoice] = useState<FirstPlayerPrefChoice>(
    prefs.firstPlayerChoice
  );
  const [activeSession, setActiveSession] = useState<ActiveSoloSession | null>(null);

  // Online 1v1 state (controller lives at App root so switching to Deck Builder / Codex never disconnects!)
  const [playerName, setPlayerName] = useState<string>(() => prefs.playerName);
  const [joinCodeInput, setJoinCodeInput] = useState<string>(() =>
    initialRoomCode ? normalizeRoomCodeInput(initialRoomCode) : ''
  );
  const [createRoomFormat, setCreateRoomFormat] = useState<ReleaseFormatId>(() =>
    hasVaultAccess ? activeFormat : PUBLIC_BETA_FORMAT
  );
  const [copiedLink, setCopiedLink] = useState<'invite' | 'spectate' | null>(null);

  // Universal Deck Importer state (available in both Solo and Online Room lobbies)
  const [importTarget, setImportTarget] = useState<'P1' | 'P2' | 'ONLINE' | null>(null);
  const [importRawText, setImportRawText] = useState('');
  const [importCustomName, setImportCustomName] = useState('');
  const [importLeadingSwap, setImportLeadingSwap] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);

  // Sync createRoomFormat when activeFormat / vault access changes
  useEffect(() => {
    setCreateRoomFormat(hasVaultAccess ? activeFormat : PUBLIC_BETA_FORMAT);
  }, [hasVaultAccess, activeFormat]);

  // Persist initialInviteToken for initialRoomCode immediately if present
  useEffect(() => {
    if (initialRoomCode && initialInviteToken) {
      const normalized = normalizeRoomCodeInput(initialRoomCode);
      if (normalized) {
        saveRoomInviteToken(normalized, initialInviteToken);
      }
    }
  }, [initialRoomCode, initialInviteToken]);

  const onlineRoomCodeRef = useRef<string | null>(null);
  onlineRoomCodeRef.current = online.roomCode;
  const { joinRoom: joinOnlineRoom } = online;

  // Auto-join on mount when arriving via ?room=CODE&spectate=1 OR returning with a stored reconnectToken
  useEffect(() => {
    if (!initialRoomCode) return;
    const normalized = normalizeRoomCodeInput(initialRoomCode);
    if (!normalized) return;
    if (onlineRoomCodeRef.current === normalized) return;

    const savedInvite = initialInviteToken || loadSavedRoomInviteToken(normalized);

    if (initialSpectate) {
      void joinOnlineRoom(normalized, prefs.playerName, 'SPECTATOR', savedInvite);
      return;
    }

    const stored = loadStoredRoomSession(normalized);
    if (stored?.reconnectToken) {
      void joinOnlineRoom(
        normalized,
        stored.displayName || prefs.playerName,
        undefined,
        savedInvite
      );
    }
  }, [initialRoomCode, initialSpectate, initialInviteToken, joinOnlineRoom, prefs.playerName]);

  // When connected to an online room (especially an invite-only full-set room), refresh parent prefs
  // so invited friends automatically unlock Full Set 1 in React state!
  useEffect(() => {
    if (online.room) {
      onRefreshPrefs();
    }
  }, [online.room?.roomCode, online.room?.format, onRefreshPrefs]);

  // Keep browser URL synced whenever connected to a room
  useEffect(() => {
    if (online.roomCode && online.seat) {
      const activeInvite =
        online.inviteToken ||
        (online.room?.inviteOnly ? loadSavedRoomInviteToken(online.roomCode) : null);
      onRoomUrlSync?.(online.roomCode, online.seat === 'SPECTATOR', activeInvite);
    }
  }, [
    online.roomCode,
    online.seat,
    online.inviteToken,
    online.room?.inviteOnly,
    onRoomUrlSync,
  ]);

  // Clear copy feedback after 2s
  useEffect(() => {
    if (!copiedLink) return;
    const timer = window.setTimeout(() => setCopiedLink(null), 2000);
    return () => window.clearTimeout(timer);
  }, [copiedLink]);

  const handleSwitchLobbyMode = (mode: PreferredLobbyMode) => {
    setLobbyMode(mode);
    onUpdatePrefs({ preferredLobbyMode: mode });
  };

  const handleLeaveOnlineRoom = useCallback(() => {
    online.leaveRoom();
    onRoomUrlSync?.(null, false, null);
  }, [online, onRoomUrlSync]);

  const cardCatalog = useMemo(
    () => new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c])),
    [dataset.cards]
  );

  // Determine the format governing deck legality in the current context:
  // Inside an active Online Room, the room's server format is authoritative; otherwise use activeFormat.
  const effectiveDeckFormat: ReleaseFormatId = online.room
    ? online.room.format
    : activeFormat;

  const formatLegalPlaytestDecks = useMemo(
    () =>
      effectiveDeckFormat === 'full'
        ? playtestDecks
        : playtestDecks.filter((d) =>
            isDeckLegalInFormat(d, cardCatalog, effectiveDeckFormat)
          ),
    [playtestDecks, cardCatalog, effectiveDeckFormat]
  );

  const allDecks = useMemo(
    () => [...customDecks, ...playtestDecks],
    [customDecks, playtestDecks]
  );

  const formatLegalAllDecks = useMemo(
    () =>
      effectiveDeckFormat === 'full'
        ? allDecks
        : allDecks.filter((d) => isDeckLegalInFormat(d, cardCatalog, effectiveDeckFormat)),
    [allDecks, cardCatalog, effectiveDeckFormat]
  );

  const resolveDeck = useCallback(
    (deckId: string, fallbackIndex: number): DeckList => {
      const found = allDecks.find((d) => d.id === deckId);
      if (found) return { ...found, leadingOrder: [...found.leadingOrder] };
      const fb =
        formatLegalPlaytestDecks[fallbackIndex] ??
        formatLegalPlaytestDecks[0] ??
        playtestDecks[fallbackIndex] ??
        playtestDecks[0] ??
        FALLBACK_DECK;
      return { ...fb, leadingOrder: [...fb.leadingOrder] };
    },
    [allDecks, formatLegalPlaytestDecks, playtestDecks]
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
    () =>
      validateDeck(playerDeck, cardCatalog, {
        format: effectiveDeckFormat,
        allowVoidCards: effectiveDeckFormat === 'full' && Boolean(playerDeck.usesZal),
      }),
    [playerDeck, cardCatalog, effectiveDeckFormat]
  );
  const botValidation = useMemo(
    () =>
      validateDeck(botDeck, cardCatalog, {
        format: activeFormat,
        allowVoidCards: activeFormat === 'full' && Boolean(botDeck.usesZal),
      }),
    [botDeck, cardCatalog, activeFormat]
  );

  const canStart = playerValidation.valid && botValidation.valid;

  const handleRandomizeDeck = (target: 'P1' | 'P2') => {
    const poolSource = formatLegalAllDecks.length > 0 ? formatLegalAllDecks : allDecks;
    if (poolSource.length === 0) return;
    const currentId = target === 'P1' ? playerDeck.id : botDeck.id;
    const pool = poolSource.filter((d) => d.id !== currentId);
    const list = pool.length > 0 ? pool : poolSource;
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
      playerName,
    });
  };

  const handleCopyLink = async (kind: 'invite' | 'spectate') => {
    if (!online.roomCode) return;
    const activeInvite =
      online.inviteToken ||
      (online.room?.inviteOnly ? loadSavedRoomInviteToken(online.roomCode) : null);
    const url = buildShareUrl(online.roomCode, kind === 'spectate', activeInvite);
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
    if (
      online.connectionStatus === 'connected' &&
      (online.seat === 'P1' || online.seat === 'P2')
    ) {
      online.submitDeck(chosen);
    }
  };

  // Live preview of pasted alexinoue.com / URL / code / text / JSON deck
  const importPreview = useMemo(() => {
    if (!importRawText.trim()) return null;
    const parsed = parseSharedDeckInput(importRawText, cardCatalog);
    if (parsed.error || !parsed.deck) {
      return { deck: null, parseError: parsed.error ?? 'Invalid deck format.', hasTie: false };
    }
    const baseOrder = normalizeLeadingOrder(parsed.deck.loyalty, parsed.deck.leadingOrder);
    const hasTie =
      baseOrder.length >= 2 &&
      parsed.deck.loyalty[baseOrder[0]] === parsed.deck.loyalty[baseOrder[1]];
    const finalOrder: NonZalFactionId[] =
      hasTie && importLeadingSwap
        ? [baseOrder[1], baseOrder[0], ...baseOrder.slice(2)]
        : baseOrder;
    const finalName = importCustomName.trim() || parsed.deck.name;
    const candidate: DeckList = {
      ...parsed.deck,
      name: finalName,
      leadingOrder: finalOrder,
    };
    return { deck: candidate, parseError: null, hasTie };
  }, [importRawText, importCustomName, importLeadingSwap, cardCatalog]);

  const openImporter = (target: 'P1' | 'P2' | 'ONLINE') => {
    setImportTarget((prev) => (prev === target ? null : target));
    setImportRawText('');
    setImportCustomName('');
    setImportLeadingSwap(false);
    setImportError(null);
  };

  const handleConfirmDeckImport = (target: 'P1' | 'P2' | 'ONLINE') => {
    setImportError(null);
    const formatToCheck = target === 'ONLINE' ? effectiveDeckFormat : activeFormat;
    if (!importPreview || importPreview.parseError || !importPreview.deck) {
      setImportError(
        importPreview?.parseError ??
          'Paste a shareable ?d=... URL from alexinoue.com/remnants/deck-builder/, deck code, text list, or JSON.'
      );
      return;
    }

    const deckToSave = importPreview.deck;
    const validation = validateDeck(deckToSave, cardCatalog, {
      format: formatToCheck,
      allowVoidCards: formatToCheck === 'full' && Boolean(deckToSave.usesZal),
    });

    if (!validation.valid) {
      setImportError(validation.errors.slice(0, 3).join(' '));
      return;
    }

    // Always persist imported decks into My Decks (localStorage) so players keep their brews!
    onSaveCustomDeck(deckToSave);

    if (target === 'P2') {
      onSelectP2DeckId(deckToSave.id);
    } else {
      onSelectP1DeckId(deckToSave.id);
    }

    if (
      target === 'ONLINE' &&
      online.connectionStatus === 'connected' &&
      (online.seat === 'P1' || online.seat === 'P2')
    ) {
      online.submitDeck(deckToSave);
    }

    setImportTarget(null);
    setImportRawText('');
    setImportCustomName('');
    setImportLeadingSwap(false);
  };

  const renderInlineDeckImporter = (target: 'P1' | 'P2' | 'ONLINE') => {
    const isOpen = importTarget === target;
    const previewLoyalty = importPreview?.deck
      ? validateLoyalty(importPreview.deck.loyalty)
      : null;

    return (
      <div className="border-t border-[#334155]/70 pt-3 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            aria-expanded={isOpen}
            onClick={() => openImporter(target)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-[#38BDF8] hover:text-[#7DD3FC] cursor-pointer"
          >
            <Code2 className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
            <span>
              {isOpen
                ? 'Hide Web Deckbuilder / URL Import'
                : 'Import from Web Deckbuilder URL, Code, or JSON'}
            </span>
          </button>

          <a
            href={EXTERNAL_WEB_DECKBUILDER_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-[11px] text-[#94A3B8] hover:text-[#E2E8F0]"
          >
            <span>alexinoue.com builder</span>
            <ExternalLink className="h-2.5 w-2.5" aria-hidden="true" />
          </a>
        </div>

        {isOpen && (
          <div className="rounded-md border border-[#334155] bg-[#0F172A]/85 p-3 space-y-2.5">
            <textarea
              rows={3}
              value={importRawText}
              onChange={(e) => {
                setImportRawText(e.target.value);
                setImportError(null);
              }}
              placeholder="Paste https://alexinoue.com/remnants/deck-builder/?d=KG001:4,... link, ID:QTY code, 4x Card Name list, or JSON"
              className="w-full rounded-md border border-[#334155] bg-[#1E293B] px-3 py-2 font-mono text-xs text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#D97706] focus:outline-none"
            />

            {importPreview?.deck && (
              <div className="rounded border border-[#334155]/90 bg-[#1E293B]/70 p-2.5 space-y-2 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <input
                    type="text"
                    maxLength={48}
                    value={importCustomName}
                    onChange={(e) => setImportCustomName(e.target.value)}
                    placeholder={importPreview.deck.name}
                    aria-label="Imported deck name"
                    className="flex-1 min-w-[160px] rounded border border-[#334155] bg-[#0F172A] px-2.5 py-1 text-xs text-[#F8FAFC] placeholder:text-[#94A3B8] focus:border-[#D97706] focus:outline-none"
                  />
                  <span className="font-mono text-[11px] text-[#CBD5E1]">
                    {importPreview.deck.cardIds.length}/40 cards
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#94A3B8]">
                  <span>
                    Loyalty:{' '}
                    <strong className="text-[#E2E8F0]">
                      {previewLoyalty && previewLoyalty.declaredFactions.length > 0
                        ? importPreview.deck.leadingOrder
                            .map((f, idx) =>
                              `${f} L${importPreview.deck!.loyalty[f]}${idx === 0 && importPreview.deck!.leadingOrder.length > 1 ? ' (Leading)' : ''}`
                            )
                            .join(' · ')
                        : '0-Loyalty Pure Zal'}
                      {importPreview.deck.usesZal &&
                      previewLoyalty &&
                      previewLoyalty.declaredFactions.length > 0
                        ? ' + Zal'
                        : ''}
                    </strong>
                  </span>

                  {importPreview.hasTie && (
                    <button
                      type="button"
                      onClick={() => setImportLeadingSwap((prev) => !prev)}
                      className="inline-flex items-center gap-1 rounded border border-[#D97706]/60 bg-[#D97706]/15 px-2 py-0.5 text-[11px] font-semibold text-[#FDE68A] hover:bg-[#D97706]/25 cursor-pointer"
                    >
                      <ArrowLeftRight className="h-3 w-3" aria-hidden="true" />
                      <span>Swap Leading Faction</span>
                    </button>
                  )}
                </div>
              </div>
            )}

            {(importError || importPreview?.parseError) && (
              <p className="text-xs text-[#FCA5A5]">
                {importError ?? importPreview?.parseError}
              </p>
            )}

            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#94A3B8]">
                Saves automatically to My Decks for reuse across games.
              </span>
              <button
                type="button"
                disabled={
                  !importRawText.trim() ||
                  (target === 'ONLINE' && online.connectionStatus !== 'connected')
                }
                onClick={() => handleConfirmDeckImport(target)}
                className="rounded-md bg-[#D97706] px-3 py-1.5 text-xs font-bold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                {target === 'ONLINE' ? 'Save & Submit Deck' : 'Save to My Decks & Select'}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  };

  const onlineHostSeat: PlayerId =
    ((online.room as { hostSeat?: PlayerId } | null)?.hostSeat ?? 'P1');
  const isOnlineHost = online.seat !== null && online.seat === onlineHostSeat;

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
        isOnlineHost={isOnlineHost}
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
        initialFullControl={prefs.holdPriority}
        initialStepDelayMs={prefs.botStepDelayMs}
        onPersistFullControl={(hold) => onUpdatePrefs({ holdPriority: hold })}
        onPersistStepDelayMs={(ms) => onUpdatePrefs({ botStepDelayMs: ms })}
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
    const seatKey: 'P1' | 'P2' = role === 'player' ? 'P1' : 'P2';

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
            <label htmlFor={`play-deck-${role}`} className="text-xs font-medium text-[#CBD5E1]">
              Choose Deck
            </label>
            <div className="flex items-center gap-3">
              <button
                type="button"
                onClick={() => handleRandomizeDeck(seatKey)}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
              >
                <Shuffle className="h-3 w-3" aria-hidden="true" />
                <span>Randomize</span>
              </button>
              <button
                type="button"
                onClick={() => onOpenDeckBuilder(seatKey, deck.id)}
                className="inline-flex items-center gap-1 text-xs font-medium text-[#D97706] hover:text-[#F59E0B] hover:underline cursor-pointer whitespace-nowrap"
              >
                <Pencil className="h-3 w-3" aria-hidden="true" />
                <span>Edit</span>
              </button>
            </div>
          </div>

          <DeckSelectorPicker
            id={`play-deck-${role}`}
            ariaLabel={role === 'player' ? 'Choose P1 deck' : 'Choose P2 deck'}
            dialogTitle={
              role === 'player'
                ? botVsBot
                  ? 'Select P1 Bot Deck'
                  : 'Select Your Deck'
                : botVsBot
                  ? 'Select P2 Bot Deck'
                  : 'Select Opponent Bot Deck'
            }
            selectedDeckId={deck.id}
            playtestDecks={playtestDecks}
            customDecks={customDecks}
            activeFormat={activeFormat}
            cardCatalog={cardCatalog}
            onSelectDeckId={onSelectId}
          />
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

        {renderInlineDeckImporter(seatKey)}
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
      const youReady = Boolean(mySeatMeta?.ready);
      const onlineDeckLoyalty = validateLoyalty(playerDeck.loyalty);
      const onlineDeckLeading = getLeadingLoyalty(playerDeck.loyalty, playerDeck.leadingOrder);
      const onlineDeckAccent = onlineDeckLeading ? FACTION_COLORS[onlineDeckLeading] : '#94A3B8';
      const isSelectedDeckSubmitted =
        Boolean(mySeatMeta?.deckSubmitted) && mySeatMeta?.deckName === playerDeck.name;
      const roomFormatSpec =
        RELEASE_FORMATS[room.format] ?? RELEASE_FORMATS[PUBLIC_BETA_FORMAT];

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

                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                      room.inviteOnly || room.format === 'full'
                        ? 'border-[#A78BFA]/60 bg-[#2E1065]/50 text-[#E9D5FF]'
                        : 'border-[#38BDF8]/50 bg-[#0C4A6E]/45 text-[#BAE6FD]'
                    }`}
                  >
                    {room.inviteOnly ? (
                      <Lock className="h-2.5 w-2.5" aria-hidden="true" />
                    ) : (
                      <Globe className="h-2.5 w-2.5" aria-hidden="true" />
                    )}
                    <span>
                      {room.inviteOnly
                        ? `Invite-Only · ${roomFormatSpec.shortLabel}`
                        : roomFormatSpec.shortLabel}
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
                    {copiedLink === 'invite'
                      ? 'Invite Link Copied!'
                      : room.inviteOnly
                        ? 'Copy Private Invite Link'
                        : 'Copy Invite Link'}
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

            {room.inviteOnly && (
              <p className="text-xs text-[#C4B5FD]">
                Private Playtest Room: send your opponent the <strong>Copy Private Invite Link</strong>{' '}
                URL above—opening it unlocks all 8 factions for their session automatically.
              </p>
            )}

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
                        {pid === onlineHostSeat && (
                          <span className="rounded bg-[#0284C7]/20 border border-[#38BDF8]/55 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#BAE6FD]">
                            Host
                          </span>
                        )}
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
              {/* Online Deck Picker + Universal Web Deckbuilder Importer */}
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
                      Select Saved or Playtest Deck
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

                  <DeckSelectorPicker
                    id="online-deck-select"
                    ariaLabel="Select Saved or Playtest Deck"
                    dialogTitle={`Select Match Deck (Seat ${seat})`}
                    selectedDeckId={playerDeck.id}
                    playtestDecks={playtestDecks}
                    customDecks={customDecks}
                    activeFormat={room.format}
                    cardCatalog={cardCatalog}
                    disabled={youReady}
                    onSelectDeckId={handleSelectOnlineDeck}
                  />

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
                      disabled={
                        online.connectionStatus !== 'connected' ||
                        !playerValidation.valid ||
                        youReady
                      }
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

                {renderInlineDeckImporter('ONLINE')}
              </section>

              {/* First Player Preference (Host-Controlled) + Start Match / Ready Up Control */}
              <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-5 flex flex-col justify-between space-y-5">
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Swords className="h-4 w-4 text-[#D97706]" aria-hidden="true" />
                      <h2 className="text-sm font-semibold text-[#F8FAFC]">First Player</h2>
                    </div>
                    {!isOnlineHost && (
                      <span className="rounded border border-[#334155] bg-[#0F172A] px-2 py-0.5 font-mono text-[10px] text-[#94A3B8]">
                        Host Setting
                      </span>
                    )}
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
                      if (!isOnlineHost) {
                        return (
                          <div
                            key={opt.id}
                            aria-current={selected ? 'true' : undefined}
                            className={`rounded-md border p-2.5 text-left space-y-0.5 ${
                              selected
                                ? 'border-[#D97706] bg-[#D97706]/15 text-[#F8FAFC]'
                                : 'border-[#334155]/60 bg-[#0F172A]/60 text-[#64748B]'
                            }`}
                          >
                            <p className="text-xs font-semibold truncate">{opt.label}</p>
                            <p className="text-[11px] text-[#94A3B8]">{opt.sub}</p>
                          </div>
                        );
                      }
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

                {(() => {
                  const guestSeat: PlayerId = onlineHostSeat === 'P1' ? 'P2' : 'P1';
                  const guestMeta = room.players[guestSeat];
                  const hostCanStartMatch = Boolean(
                    isOnlineHost &&
                      online.connectionStatus === 'connected' &&
                      mySeatMeta?.deckSubmitted &&
                      guestMeta?.deckSubmitted &&
                      guestMeta?.ready
                  );

                  if (isOnlineHost) {
                    return (
                      <div className="space-y-2.5 border-t border-[#334155]/70 pt-4">
                        <button
                          type="button"
                          disabled={!hostCanStartMatch}
                          onClick={() => {
                            const extOnline = online as OnlineRoomController & {
                              startMatch?: () => void;
                            };
                            if (typeof extOnline.startMatch === 'function') {
                              extOnline.startMatch();
                            } else {
                              online.setReady(true);
                            }
                          }}
                          className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#16A34A] px-5 py-3 text-sm font-bold text-white hover:bg-[#22C55E] shadow-[0_6px_20px_rgba(22,163,74,0.3)] transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                        >
                          <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                          <span>Start Match</span>
                        </button>

                        <p className="text-center text-xs text-[#94A3B8]">
                          {!mySeatMeta?.deckSubmitted
                            ? 'Submit your legal 40-card deck on the left first.'
                            : !guestMeta
                              ? 'Waiting for opponent to join the room…'
                              : !guestMeta.deckSubmitted
                                ? `Waiting for ${guestMeta.displayName} to submit a deck…`
                                : !guestMeta.ready
                                  ? `Waiting for ${guestMeta.displayName} to click Ready Up…`
                                  : 'Both decks submitted and opponent is Ready — click Start Match!'}
                        </p>
                      </div>
                    );
                  }

                  return (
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
                          ? 'Submit a legal 40-card deck on the left to enable Ready Up.'
                          : mySeatMeta.ready
                            ? 'Waiting for Host to start match...'
                            : 'Click Ready Up once your deck is submitted so the Host can start the match.'}
                      </p>
                    </div>
                  );
                })()}
              </section>
            </div>
          ) : null}
        </div>
      );
    }

    // 2. ENTRY VIEW (Not in a room yet: Display Name + Create Room + Join Room)
    const normalizedJoinCode = normalizeRoomCodeInput(joinCodeInput);
    const joinInviteToken =
      (normalizedJoinCode &&
      initialRoomCode &&
      normalizeRoomCodeInput(initialRoomCode) === normalizedJoinCode
        ? initialInviteToken
        : null) ||
      (normalizedJoinCode ? loadSavedRoomInviteToken(normalizedJoinCode) : null);

    return (
      <div className="space-y-5">
        {/* Private Invite Banner when arriving via ?room=CODE&invite=TOKEN */}
        {normalizedJoinCode.length >= 4 && joinInviteToken && (
          <section className="rounded-lg border border-[#A78BFA]/60 bg-[#2E1065]/40 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 text-xs text-[#E9D5FF]">
              <Sparkles className="h-4 w-4 text-[#C4B5FD] shrink-0" aria-hidden="true" />
              <span>
                Private playtest invite ready for room{' '}
                <strong className="font-mono text-[#F8FAFC]">{normalizedJoinCode}</strong> — enter
                your display name and click <strong>Join as Player</strong> below to unlock all 8
                factions.
              </span>
            </div>
            <button
              type="button"
              disabled={online.isBusy}
              onClick={() =>
                void online.joinRoom(
                  normalizedJoinCode,
                  playerName,
                  undefined,
                  joinInviteToken
                )
              }
              className="rounded-md bg-[#D97706] px-3.5 py-1.5 text-xs font-bold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 cursor-pointer whitespace-nowrap"
            >
              Join Room {normalizedJoinCode}
            </button>
          </section>
        )}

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
              Remembered automatically on this browser (cookie + localStorage, no login required).
            </p>
          </div>
          <input
            id="online-player-name"
            type="text"
            maxLength={24}
            value={playerName}
            onChange={(e) => {
              const next = e.target.value;
              setPlayerName(next);
              savePlayerName(next);
              onUpdatePrefs({ playerName: next });
            }}
            placeholder="e.g. Archmage"
            className="w-full sm:w-64 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-sm text-[#F8FAFC] placeholder:text-[#64748B] focus:border-[#D97706] focus:outline-none"
          />
        </section>

        {/* Error Alert (with Watch as Spectator fallback if ROOM_FULL, or Passcode Modal if PLAYTEST_AUTH_REQUIRED) */}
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
              {online.lastErrorCode === 'PLAYTEST_AUTH_REQUIRED' && (
                <button
                  type="button"
                  onClick={onOpenFormatModal}
                  className="inline-flex items-center gap-1 rounded-md border border-[#D97706]/60 bg-[#D97706]/20 px-2.5 py-1 text-xs font-semibold text-[#FDE68A] hover:bg-[#D97706]/35 cursor-pointer"
                >
                  <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Enter Host Passcode</span>
                </button>
              )}
              {online.lastErrorCode === 'ROOM_FULL' && normalizedJoinCode.length >= 4 && (
                <button
                  type="button"
                  onClick={() =>
                    void online.joinRoom(
                      normalizedJoinCode,
                      playerName,
                      'SPECTATOR',
                      joinInviteToken
                    )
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
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-2">
                <div className="inline-flex h-10 w-10 items-center justify-center rounded-lg border border-[#D97706]/50 bg-[#D97706]/15 text-[#FDE68A]">
                  <Plus className="h-5 w-5" aria-hidden="true" />
                </div>
                {!hasVaultAccess && (
                  <button
                    type="button"
                    onClick={onOpenFormatModal}
                    className="inline-flex items-center gap-1 rounded-full border border-[#334155] bg-[#0F172A] px-2.5 py-1 font-mono text-[11px] text-[#94A3B8] hover:border-[#D97706]/60 hover:text-[#FDE68A] cursor-pointer"
                  >
                    <KeyRound className="h-3 w-3" aria-hidden="true" />
                    <span>Host Playtest Vault</span>
                  </button>
                )}
              </div>

              <div className="space-y-1">
                <h2 className="text-lg font-bold text-[#F8FAFC]">Create Private Room</h2>
                <p className="text-sm text-[#94A3B8] leading-relaxed">
                  Spin up an authoritative 1v1 match room with a 6-character code, per-seat hidden
                  hands, server-validated decks, and instant invite &amp; spectator links.
                </p>
              </div>

              {hasVaultAccess ? (
                <div className="space-y-1.5 pt-1">
                  <span className="block text-xs font-medium text-[#CBD5E1]">
                    Room Format &amp; Access
                  </span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <button
                      type="button"
                      aria-pressed={createRoomFormat === 'full'}
                      onClick={() => setCreateRoomFormat('full')}
                      className={`rounded-md border p-2.5 text-left transition-colors cursor-pointer space-y-0.5 ${
                        createRoomFormat === 'full'
                          ? 'border-[#A78BFA] bg-[#2E1065]/45 text-[#F8FAFC]'
                          : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569]'
                      }`}
                    >
                      <p className="text-xs font-semibold flex items-center gap-1">
                        <Lock className="h-3 w-3 text-[#C4B5FD]" aria-hidden="true" />
                        <span>Full Set 1 (Invite-Only)</span>
                      </p>
                      <p className="text-[11px] text-[#94A3B8]">
                        All 8 factions · Private invite link
                      </p>
                    </button>

                    <button
                      type="button"
                      aria-pressed={createRoomFormat === 'wave1'}
                      onClick={() => setCreateRoomFormat('wave1')}
                      className={`rounded-md border p-2.5 text-left transition-colors cursor-pointer space-y-0.5 ${
                        createRoomFormat === 'wave1'
                          ? 'border-[#38BDF8] bg-[#0C4A6E]/45 text-[#F8FAFC]'
                          : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569]'
                      }`}
                    >
                      <p className="text-xs font-semibold flex items-center gap-1">
                        <Globe className="h-3 w-3 text-[#7DD3FC]" aria-hidden="true" />
                        <span>Wave 1 Public Beta</span>
                      </p>
                      <p className="text-[11px] text-[#94A3B8]">
                        KG · SR · AR (90-card launch pool)
                      </p>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="rounded-md border border-[#38BDF8]/35 bg-[#0C4A6E]/20 px-3 py-2 text-xs text-[#BAE6FD]">
                  Format: <strong>{RELEASE_FORMATS.wave1.shortLabel}</strong> —{' '}
                  {RELEASE_FORMATS.wave1.subtitle}
                </div>
              )}
            </div>

            <button
              type="button"
              disabled={online.isBusy}
              onClick={() =>
                void online.createAndJoin(
                  playerName,
                  hasVaultAccess && createRoomFormat === 'full'
                    ? { format: 'full', inviteOnly: true }
                    : { format: PUBLIC_BETA_FORMAT, inviteOnly: false }
                )
              }
              className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-[#D97706] px-5 py-3 text-sm font-bold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-45 transition-colors cursor-pointer shadow-[0_6px_20px_rgba(217,119,6,0.28)]"
            >
              <Globe className="h-4 w-4" aria-hidden="true" />
              <span>
                {online.isBusy
                  ? 'Connecting…'
                  : hasVaultAccess && createRoomFormat === 'full'
                    ? 'Create Invite-Only Full-Set Room'
                    : 'Create Wave 1 Room'}
              </span>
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
                  Enter a friend&apos;s room code (or open their private invite link) to sit down as
                  Player 2 or watch live as a spectator.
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
                      void online.joinRoom(
                        normalizedJoinCode,
                        playerName,
                        undefined,
                        joinInviteToken
                      );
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
                onClick={() =>
                  void online.joinRoom(
                    normalizedJoinCode,
                    playerName,
                    undefined,
                    joinInviteToken
                  )
                }
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-[#D97706] px-4 py-2.5 text-sm font-bold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer"
              >
                <Swords className="h-4 w-4" aria-hidden="true" />
                <span>Join as Player</span>
              </button>

              <button
                type="button"
                disabled={online.isBusy || normalizedJoinCode.length < 4}
                onClick={() =>
                  void online.joinRoom(
                    normalizedJoinCode,
                    playerName,
                    'SPECTATOR',
                    joinInviteToken
                  )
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

  const activeFormatSpec =
    RELEASE_FORMATS[activeFormat] ?? RELEASE_FORMATS[PUBLIC_BETA_FORMAT];

  return (
    <div className="mx-auto max-w-[1160px] px-4 py-6 space-y-6">
      {/* Header + Mode Switcher */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="font-display text-2xl font-bold tracking-tight text-[#F8FAFC]">
              Play Remnants
            </h1>
            <button
              type="button"
              onClick={onOpenFormatModal}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold cursor-pointer ${
                activeFormat === 'full'
                  ? 'border-[#A78BFA]/60 bg-[#2E1065]/45 text-[#E9D5FF] hover:border-[#C4B5FD]'
                  : 'border-[#38BDF8]/55 bg-[#0C4A6E]/40 text-[#BAE6FD] hover:border-[#7DD3FC]'
              }`}
            >
              <span>{activeFormatSpec.shortLabel}</span>
            </button>
          </div>
          <p className="text-sm text-[#94A3B8]">
            {lobbyMode === 'online'
              ? 'Server-authoritative online 1v1 rooms with hidden hands, live Reply Chains, post-game deck swap, and spectator links.'
              : `${activeFormatSpec.label} — ${activeFormatSpec.subtitle}.`}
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
            onClick={() => handleSwitchLobbyMode('solo')}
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
            onClick={() => handleSwitchLobbyMode('online')}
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
                : `Challenge any evolved Bot Lab generation (${formatLegalPlaytestDecks.length} official decks in active pool).`}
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
                          onChange={(e) => {
                            const next = resolveBotLabBrain(e.target.value);
                            setP1BotBrain(next);
                            onUpdatePrefs({ p1BotBrain: next });
                          }}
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
                          onChange={(e) => {
                            const next = resolveBotLabBrain(e.target.value);
                            setP2BotBrain(next);
                            onUpdatePrefs({ p2BotBrain: next });
                          }}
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
                        onChange={(e) => {
                          const next = resolveBotLabBrain(e.target.value);
                          setBotBrain(next);
                          onUpdatePrefs({ botBrain: next });
                        }}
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
                    ] as Array<{ id: FirstPlayerPrefChoice; label: string; sub: string }>
                  ).map((opt) => {
                    const selected = firstPlayerChoice === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          setFirstPlayerChoice(opt.id);
                          onUpdatePrefs({ firstPlayerChoice: opt.id });
                        }}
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
