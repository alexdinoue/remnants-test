import { useMemo, useState } from 'react';
import {
  AlertCircle,
  Bot,
  CheckCircle2,
  Cpu,
  Globe,
  Pencil,
  Play,
  Shuffle,
  Sparkles,
  Swords,
} from 'lucide-react';
import type { RemnantsDataset } from '../data/tabs';
import { validateDeck } from '../engine/decks';
import {
  FACTION_COLORS,
  getLeadingLoyalty,
  validateLoyalty,
} from '../engine/factions';
import type { CardDefinition, DeckList, PlayerId } from '../engine/types';
import type { SoloBotBrain } from '../net/matchController';
import { useLocalBotController } from '../net/useLocalBotController';
import { PlayerMatchView } from './PlayerMatchView';

type LobbyMode = 'solo' | 'online';
type FirstPlayerChoice = 'random' | 'P1' | 'P2';

interface ActiveSoloSession {
  sessionId: number;
  playerDeck: DeckList;
  botDeck: DeckList;
  viewerSeat: PlayerId;
  firstPlayer: PlayerId;
  botBrain: SoloBotBrain;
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

const BOT_BRAIN_OPTIONS: Array<{
  id: SoloBotBrain;
  label: string;
  tagline: string;
}> = [
  {
    id: 'heuristic',
    label: 'Heuristic',
    tagline: 'Fast, crisp tactical opponent for everyday matches.',
  },
  {
    id: 'hybrid',
    label: 'Hybrid',
    tagline: 'Stronger strategic lookahead & faction synergy play.',
  },
  {
    id: 'random',
    label: 'Random',
    tagline: 'Unpredictable legal moves for casual testing.',
  },
];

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
      onToggleFullControl={() => setFullControl((prev) => !prev)}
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
}: PlayLobbyProps) {
  const [lobbyMode, setLobbyMode] = useState<LobbyMode>('solo');
  const [botBrain, setBotBrain] = useState<SoloBotBrain>('heuristic');
  const [firstPlayerChoice, setFirstPlayerChoice] = useState<FirstPlayerChoice>('random');
  const [activeSession, setActiveSession] = useState<ActiveSoloSession | null>(null);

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

  const resolveDeck = (deckId: string, fallbackIndex: number): DeckList => {
    const found = allDecks.find((d) => d.id === deckId);
    if (found) return { ...found, leadingOrder: [...found.leadingOrder] };
    const fb = starterDecks[fallbackIndex] ?? starterDecks[0] ?? FALLBACK_DECK;
    return { ...fb, leadingOrder: [...fb.leadingOrder] };
  };

  const playerDeck = useMemo(
    () => resolveDeck(selectedP1DeckId, 0),
    [allDecks, starterDecks, selectedP1DeckId]
  );
  const botDeck = useMemo(
    () => resolveDeck(selectedP2DeckId, 1),
    [allDecks, starterDecks, selectedP2DeckId]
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

  const handleRandomizeBotDeck = () => {
    if (allDecks.length === 0) return;
    const pool = allDecks.filter((d) => d.id !== botDeck.id);
    const list = pool.length > 0 ? pool : allDecks;
    const pick = list[Math.floor(Math.random() * list.length)];
    if (pick) onSelectP2DeckId(pick.id);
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
      seed,
    });
  };

  // Active match view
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
              <span>{role === 'player' ? 'Your Deck (Bottom Seat)' : 'Opponent Bot Deck (Top Seat)'}</span>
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
              {role === 'bot' && (
                <button
                  type="button"
                  onClick={handleRandomizeBotDeck}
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

  return (
    <div className="mx-auto max-w-[1160px] px-4 py-6 space-y-6">
      {/* Header + Mode Switcher */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="space-y-1">
          <h1 className="font-display text-2xl font-bold tracking-tight text-[#F8FAFC]">
            Play Remnants
          </h1>
          <p className="text-sm text-[#94A3B8]">
            Single-player point-of-view battlefield with hidden opponent hands, authentic Reply
            Chains, and tactical bot AI.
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
            <span className="rounded bg-[#0F172A]/70 px-1.5 py-0.5 font-mono text-[10px] text-[#94A3B8]">
              Soon
            </span>
          </button>
        </div>
      </div>

      {lobbyMode === 'online' ? (
        <section
          aria-label="Online 1v1 Coming Soon"
          className="rounded-xl border border-[#334155] bg-[#1E293B] p-8 text-center space-y-4"
        >
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full border border-[#D97706]/50 bg-[#D97706]/15 text-[#FDE68A]">
            <Globe className="h-6 w-6" aria-hidden="true" />
          </div>
          <div className="space-y-1.5 max-w-lg mx-auto">
            <span className="inline-block rounded-full border border-[#D97706]/50 bg-[#D97706]/15 px-3 py-0.5 font-mono text-[11px] font-semibold text-[#FDE68A]">
              Coming Day 2–3
            </span>
            <h2 className="text-xl font-bold text-[#F8FAFC]">
              Online 1v1 Multiplayer Rooms
            </h2>
            <p className="text-sm text-[#94A3B8] leading-relaxed">
              Server-authoritative Cloudflare Durable Object rooms with private invite codes,
              per-seat hidden-information projection, and automatic reconnect are wired to this
              exact single-POV battlefield next.
            </p>
          </div>
          <div className="pt-2">
            <button
              type="button"
              onClick={() => setLobbyMode('solo')}
              className="inline-flex items-center gap-2 rounded-md bg-[#D97706] px-5 py-2.5 text-sm font-semibold text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer transition-colors"
            >
              <Swords className="h-4 w-4" aria-hidden="true" />
              <span>Play Solo vs. Bot Now</span>
            </button>
          </div>
        </section>
      ) : (
        <div className="space-y-5">
          {/* Deck Pickers */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {renderDeckPickerCard('player', playerDeck, playerValidation, onSelectP1DeckId)}
            {renderDeckPickerCard('bot', botDeck, botValidation, onSelectP2DeckId)}
          </div>

          {/* Match Options: Bot Brain + First Player */}
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            {/* Bot Brain */}
            <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 space-y-3">
              <div className="flex items-center gap-2">
                <Cpu className="h-4 w-4 text-[#A78BFA]" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-[#F8FAFC]">Bot Brain</h2>
              </div>
              <div className="grid grid-cols-3 gap-2">
                {BOT_BRAIN_OPTIONS.map((opt) => {
                  const selected = botBrain === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => setBotBrain(opt.id)}
                      className={`rounded-md border p-2.5 text-left transition-colors cursor-pointer space-y-1 ${
                        selected
                          ? 'border-[#D97706] bg-[#D97706]/15 text-[#F8FAFC]'
                          : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569]'
                      }`}
                    >
                      <p className="text-xs font-semibold flex items-center gap-1">
                        {opt.id === 'hybrid' && (
                          <Sparkles className="h-3 w-3 text-[#C4B5FD] shrink-0" aria-hidden="true" />
                        )}
                        <span>{opt.label}</span>
                      </p>
                      <p className="text-[11px] leading-snug text-[#94A3B8]">{opt.tagline}</p>
                    </button>
                  );
                })}
              </div>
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
                      { id: 'P1', label: 'You (P1)', sub: 'Go first' },
                      { id: 'P2', label: 'Bot (P2)', sub: 'Go second' },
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
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-lg bg-[#D97706] px-6 py-3 text-sm font-bold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 disabled:cursor-not-allowed transition-colors cursor-pointer shadow-[0_6px_20px_rgba(217,119,6,0.3)]"
                >
                  <Play className="h-4 w-4 fill-current" aria-hidden="true" />
                  <span>Start Solo Match</span>
                </button>
              </div>
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
