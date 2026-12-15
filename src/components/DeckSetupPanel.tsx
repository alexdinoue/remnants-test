import { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Bot, CheckCircle2, AlertCircle, Cpu, Eye, EyeOff, Pencil, Shuffle, Tv, Users } from 'lucide-react';
import { validateDeck } from '../engine/decks';
import {
  FACTION_COLORS,
  getLeadingLoyalty,
  normalizeLeadingOrder,
  validateLoyalty,
} from '../engine/factions';
import type { CardDefinition, DeckList, PlayerId } from '../engine/types';
import {
  BOT_BRAIN_OPTIONS,
  DEFAULT_BOT_BRAIN,
  resolveBotLabBrain,
  type BotLabBrain,
} from '../net/matchController';
import { DeckSelectorPicker } from './DeckSelectorPicker';
import { formatPlayerDeckDescription } from './deckCatalogFilter';
import { MatchCardHoverPortal, useMatchCardHover } from './MatchCardHoverPreview';
import { resolveTokenFace } from './tokenFace';

interface DeckSetupPanelProps {
  playtestDecks: DeckList[];
  customDecks: DeckList[];
  selectedP1DeckId: string;
  selectedP2DeckId: string;
  onSelectP1DeckId: (deckId: string) => void;
  onSelectP2DeckId: (deckId: string) => void;
  cardCatalog: Map<string, CardDefinition>;
  p1IsBot?: boolean;
  p2IsBot?: boolean;
  p1BotBrain?: BotLabBrain;
  p2BotBrain?: BotLabBrain;
  onChangeP1BotBrain?: (next: BotLabBrain) => void;
  onChangeP2BotBrain?: (next: BotLabBrain) => void;
  onChangeBotPlayers: (next: { p1IsBot: boolean; p2IsBot: boolean }) => void;
  hideP2Hand?: boolean;
  onChangeHideP2Hand?: (next: boolean) => void;
  onStartMatch: (p1Deck: DeckList, p2Deck: DeckList, firstPlayer: PlayerId, seed: number) => void;
  onEditInDeckBuilder: (playerId: PlayerId | null, deckId?: string) => void;
}

const FALLBACK_EMPTY_DECK: DeckList = {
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

export function DeckSetupPanel({
  playtestDecks,
  customDecks,
  selectedP1DeckId,
  selectedP2DeckId,
  onSelectP1DeckId,
  onSelectP2DeckId,
  cardCatalog,
  p1IsBot = false,
  p2IsBot = true,
  p1BotBrain = DEFAULT_BOT_BRAIN,
  p2BotBrain = DEFAULT_BOT_BRAIN,
  onChangeP1BotBrain,
  onChangeP2BotBrain,
  onChangeBotPlayers,
  hideP2Hand = true,
  onChangeHideP2Hand,
  onStartMatch,
  onEditInDeckBuilder,
}: DeckSetupPanelProps) {
  const allDecks = useMemo(() => [...customDecks, ...playtestDecks], [customDecks, playtestDecks]);

  const resolveDeck = (deckId: string, fallbackIndex: number): DeckList => {
    const exact = allDecks.find((d) => d.id === deckId);
    if (exact) return { ...exact, leadingOrder: [...exact.leadingOrder] };
    const fb = playtestDecks[fallbackIndex] ?? playtestDecks[0] ?? FALLBACK_EMPTY_DECK;
    return { ...fb, leadingOrder: [...fb.leadingOrder] };
  };

  const [p1LeadingOverride, setP1LeadingOverride] = useState<DeckList['leadingOrder'] | null>(null);
  const [p2LeadingOverride, setP2LeadingOverride] = useState<DeckList['leadingOrder'] | null>(null);
  const [firstPlayer, setFirstPlayer] = useState<PlayerId>('P1');
  const [seed, setSeed] = useState<number>(20261204);
  const [inspectPlayer, setInspectPlayer] = useState<PlayerId | null>(null);
  const [hoveredRowKey, setHoveredRowKey] = useState<string | null>(null);
  const rowHover = useMatchCardHover(true);

  useEffect(() => {
    setP1LeadingOverride(null);
  }, [selectedP1DeckId]);

  useEffect(() => {
    setP2LeadingOverride(null);
  }, [selectedP2DeckId]);

  const p1Deck = useMemo(() => {
    const base = resolveDeck(selectedP1DeckId, 0);
    return p1LeadingOverride ? { ...base, leadingOrder: p1LeadingOverride } : base;
  }, [allDecks, playtestDecks, selectedP1DeckId, p1LeadingOverride]);

  const p2Deck = useMemo(() => {
    const base = resolveDeck(selectedP2DeckId, 1);
    return p2LeadingOverride ? { ...base, leadingOrder: p2LeadingOverride } : base;
  }, [allDecks, playtestDecks, selectedP2DeckId, p2LeadingOverride]);

  const p1Validation = useMemo(
    () => validateDeck(p1Deck, cardCatalog, { allowVoidCards: Boolean(p1Deck.usesZal) }),
    [p1Deck, cardCatalog]
  );
  const p2Validation = useMemo(
    () => validateDeck(p2Deck, cardCatalog, { allowVoidCards: Boolean(p2Deck.usesZal) }),
    [p2Deck, cardCatalog]
  );

  const canStart = p1Validation.valid && p2Validation.valid;

  const isSoloVsBot = !p1IsBot && p2IsBot;
  const isHotseat = !p1IsBot && !p2IsBot;
  const isSpectate = p1IsBot && p2IsBot;

  const p1DeckLabel = p1IsBot
    ? 'Player 1 Deck (Bot)'
    : p2IsBot
      ? 'Player 1 Deck (You)'
      : 'Player 1 Deck (Human)';
  const p2DeckLabel = p2IsBot ? 'Player 2 Deck (Bot)' : 'Player 2 Deck (Human)';

  const renderDeckCard = (
    playerId: PlayerId,
    label: string,
    deck: DeckList,
    onSelectId: (id: string) => void,
    onOverrideLeading: (order: DeckList['leadingOrder']) => void,
    validation: ReturnType<typeof validateDeck>
  ) => {
    const loyaltyInfo = validateLoyalty(deck.loyalty);
    const orderedFactions = normalizeLeadingOrder(deck.loyalty, deck.leadingOrder);
    const leadingFaction = getLeadingLoyalty(deck.loyalty, deck.leadingOrder);
    const accentColor = leadingFaction ? FACTION_COLORS[leadingFaction] : '#94A3B8';
    const isCustom = customDecks.some((d) => d.id === deck.id);

    const hasLeadingTie =
      orderedFactions.length >= 2 &&
      deck.loyalty[orderedFactions[0]] === deck.loyalty[orderedFactions[1]];

    const groupedEntries = Object.entries(validation.copyCounts)
      .map(([id, count]) => ({ card: cardCatalog.get(id), id, count }))
      .sort((a, b) => a.id.localeCompare(b.id));

    const isInspecting = inspectPlayer === playerId;
    const isSeatBot = playerId === 'P1' ? p1IsBot : p2IsBot;
    const seatBotBrain = playerId === 'P1' ? p1BotBrain : p2BotBrain;
    const onChangeSeatBrain = playerId === 'P1' ? onChangeP1BotBrain : onChangeP2BotBrain;
    const selectedBrainOpt =
      BOT_BRAIN_OPTIONS.find((opt) => opt.id === seatBotBrain) ?? BOT_BRAIN_OPTIONS[0];
    const playerDescription = formatPlayerDeckDescription(deck, cardCatalog);

    return (
      <div className="rounded-lg border border-[#334155] bg-[#1E293B] p-5 space-y-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="text-xs font-medium text-[#94A3B8]">
              <span>{label}</span>
              <span aria-hidden="true"> · </span>
              <span style={{ color: accentColor }}>{leadingFaction ?? 'Mono-Zal'}</span>
              {isCustom && (
                <>
                  <span aria-hidden="true"> · </span>
                  <span className="text-[#D97706]">Custom Deck</span>
                </>
              )}
            </p>
            <h3 className="text-lg font-semibold text-[#F8FAFC] truncate">{deck.name}</h3>
            {playerDescription && (
              <p className="text-xs text-[#94A3B8]">{playerDescription}</p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-1.5 text-xs font-mono tabular-nums pt-0.5">
            {validation.valid ? (
              <span className="inline-flex items-center gap-1 text-[#16A34A] font-medium">
                <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
                {validation.cardCount}/{validation.targetSize} Legal
              </span>
            ) : (
              <span className="inline-flex items-center gap-1 text-[#FCA5A5] font-medium">
                <AlertCircle className="h-4 w-4" aria-hidden="true" />
                {validation.errors.length} Error{validation.errors.length > 1 ? 's' : ''}
              </span>
            )}
          </div>
        </div>

        {/* Deck Picker + Edit in Deck Builder */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <label
              htmlFor={`preset-${playerId}`}
              className="block text-xs font-medium text-[#CBD5E1]"
            >
              Select Deck
            </label>
            <button
              type="button"
              onClick={() => onEditInDeckBuilder(playerId, deck.id)}
              className="inline-flex items-center gap-1 text-xs font-medium text-[#D97706] hover:text-[#F59E0B] hover:underline cursor-pointer whitespace-nowrap"
            >
              <Pencil className="h-3 w-3" aria-hidden="true" />
              <span>Edit in Deck Builder</span>
            </button>
          </div>
          <DeckSelectorPicker
            id={`preset-${playerId}`}
            ariaLabel={`Select ${playerId} deck`}
            dialogTitle={`Select ${label}`}
            selectedDeckId={deck.id}
            playtestDecks={playtestDecks}
            customDecks={customDecks}
            onSelectDeckId={onSelectId}
          />
        </div>

        {/* Bot Lab Generation Picker (shown when this seat is AI-controlled) */}
        {isSeatBot && onChangeSeatBrain && (
          <div className="rounded-md border border-[#A78BFA]/40 bg-[#0F172A] p-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor={`harness-bot-gen-${playerId}`}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-[#DDD6FE]"
              >
                <Cpu className="h-3.5 w-3.5 text-[#A78BFA]" aria-hidden="true" />
                <span>{playerId} Bot Generation</span>
              </label>
              <span className="font-mono text-[10px] text-[#A78BFA]">
                {selectedBrainOpt?.shortLabel ?? 'Bot Lab'}
              </span>
            </div>
            <select
              id={`harness-bot-gen-${playerId}`}
              value={selectedBrainOpt?.id ?? seatBotBrain}
              onChange={(e) => onChangeSeatBrain(resolveBotLabBrain(e.target.value))}
              className="w-full rounded-md border border-[#334155] bg-[#1E293B] px-3 py-1.5 text-xs text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
            >
              {BOT_BRAIN_OPTIONS.map((opt) => (
                <option key={opt.id} value={opt.id}>
                  {opt.label}
                </option>
              ))}
            </select>
            {selectedBrainOpt?.tagline && (
              <p className="text-[11px] leading-snug text-[#94A3B8]">
                {selectedBrainOpt.tagline}
              </p>
            )}
          </div>
        )}

        {/* Declared Loyalty, Leading Tie-Break & Zal Summary */}
        <div className="rounded-md border border-[#334155] bg-[#0F172A] p-3 space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#94A3B8]">Declared Loyalty ({loyaltyInfo.totalPoints}/4)</span>
            <span className="font-mono text-[#F8FAFC]">
              {orderedFactions.length > 0
                ? orderedFactions.map((f) => `${f} L${deck.loyalty[f]}`).join(' · ')
                : 'Mono-Zal (0 pts)'}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[#94A3B8]">
              Leading Loyalty: <strong className="text-[#F8FAFC]">{leadingFaction ?? 'None'}</strong>
            </span>
            {hasLeadingTie && (
              <button
                type="button"
                onClick={() => {
                  const swapped = [orderedFactions[1], orderedFactions[0], ...orderedFactions.slice(2)];
                  onOverrideLeading(swapped);
                }}
                className="text-[#D97706] hover:text-[#F59E0B] hover:underline cursor-pointer"
              >
                Swap Tie-Break Lead
              </button>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#334155] pt-2">
            <span className="text-[#94A3B8]">
              Zal Declared: <strong className="text-[#CBD5E1]">{deck.usesZal ? 'Yes' : 'No'}</strong> · Tax{' '}
              <span className="font-mono tabular-nums text-[#F8FAFC]">T={loyaltyInfo.zalTax}</span>
            </span>
            <button
              type="button"
              onClick={() => setInspectPlayer(isInspecting ? null : playerId)}
              className="text-[#D97706] hover:text-[#F59E0B] hover:underline cursor-pointer"
            >
              {isInspecting ? 'Hide Decklist' : `Inspect ${groupedEntries.length} Unique Cards`}
            </button>
          </div>
        </div>

        {validation.errors.length > 0 && (
          <ul className="space-y-1 rounded-md border border-[#DC2626]/60 bg-[#DC2626]/10 p-3 text-xs text-[#FCA5A5]">
            {validation.errors.map((err) => (
              <li key={err}>{err}</li>
            ))}
          </ul>
        )}

        {isInspecting && (
          <div className="max-h-56 overflow-y-auto rounded-md border border-[#334155] bg-[#0F172A]">
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-[#1E293B] text-[#94A3B8]">
                <tr className="border-b border-[#334155]">
                  <th className="px-2.5 py-1.5 font-medium">Qty</th>
                  <th className="px-2.5 py-1.5 font-medium">Card</th>
                  <th className="px-2.5 py-1.5 font-medium">LR</th>
                  <th className="px-2.5 py-1.5 font-medium">Cost</th>
                  <th className="px-2.5 py-1.5 font-medium text-right">Stats</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#334155]/60">
                {groupedEntries.map(({ card, id, count }) => {
                  const rowKey = `${playerId}-${id}`;
                  const face = card ? resolveTokenFace({ card, cardCatalog }) : null;
                  return (
                    <tr
                      key={id}
                      onMouseEnter={(e) => {
                        if (!face) return;
                        setHoveredRowKey(rowKey);
                        rowHover.onMouseEnter(e);
                      }}
                      onMouseLeave={() => {
                        if (hoveredRowKey === rowKey) setHoveredRowKey(null);
                        rowHover.onMouseLeave();
                      }}
                      onPointerDown={rowHover.onPointerDown}
                      className="hover:bg-[#1E293B]/60"
                    >
                      <td className="px-2.5 py-1 font-mono tabular-nums text-[#D97706]">
                        {face && hoveredRowKey === rowKey && (
                          <MatchCardHoverPortal
                            anchor={rowHover.anchor}
                            card={face.activeFaceCard}
                            otherSideCard={face.otherSideCard}
                            otherSideLabel={face.otherSideHeading}
                            activeSideLabel={face.activeSideLabel ?? undefined}
                          />
                        )}
                        {count}×
                      </td>
                      <td className="px-2.5 py-1 text-[#F8FAFC]">
                        {card?.name ?? id}{' '}
                        <span className="font-mono text-[11px] text-[#64748B]">({id})</span>
                      </td>
                      <td className="px-2.5 py-1 font-mono text-[#94A3B8]">
                        {card?.faction === 'Zal' ? 'Zal' : `L${card?.loyaltyLevel ?? 0}`}
                      </td>
                      <td className="px-2.5 py-1 font-mono text-[#CBD5E1]">{card?.cost || '0'}</td>
                      <td className="px-2.5 py-1 text-right font-mono tabular-nums text-[#CBD5E1]">
                        {card?.atk !== null || card?.hp !== null ? (
                          `${card?.atk ?? '—'}/${card?.hp ?? '—'}`
                        ) : (
                          <>
                            <span className="text-[#FBBF24]">S{card?.spd ?? 0}</span>
                            {card?.dur !== null && (
                              <>
                                <span className="text-[#64748B]">·</span>
                                <span className="text-[#38BDF8]">D{card?.dur}</span>
                              </>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    );
  };

  return (
    <section className="space-y-5">
      <div className="rounded-lg border border-[#334155] bg-[#1E293B] p-5 flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-1">
          <p className="text-xs font-medium text-[#D97706]">Pre-Game (PG) · Match Setup</p>
          <h2 className="text-xl font-bold text-[#F8FAFC]">
            Declare Loyalties &amp; Select 40-Card Decks
          </h2>
          <p className="text-xs text-[#94A3B8]">
            Enforces official Remnants rules: 10 starting HP, 40-card decks (max 4 copies), 7-card opening draw, Mulligan, Turn 1 direct-battle limit, and S/D/G/C/R/E timing.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div
            role="group"
            aria-label="Match mode"
            className="flex flex-wrap items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] p-1 text-xs"
          >
            <button
              type="button"
              aria-pressed={isSoloVsBot}
              onClick={() => onChangeBotPlayers({ p1IsBot: false, p2IsBot: true })}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 font-medium cursor-pointer whitespace-nowrap transition-colors ${
                isSoloVsBot
                  ? 'bg-[#7C3AED] text-white'
                  : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              <Bot className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Solo vs Bot</span>
            </button>
            <button
              type="button"
              aria-pressed={isHotseat}
              onClick={() => onChangeBotPlayers({ p1IsBot: false, p2IsBot: false })}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 font-medium cursor-pointer whitespace-nowrap transition-colors ${
                isHotseat
                  ? 'bg-[#D97706] text-[#0F172A]'
                  : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              <Users className="h-3.5 w-3.5" aria-hidden="true" />
              <span>2P Hotseat</span>
            </button>
            <button
              type="button"
              aria-pressed={isSpectate}
              onClick={() => onChangeBotPlayers({ p1IsBot: true, p2IsBot: true })}
              className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 font-medium cursor-pointer whitespace-nowrap transition-colors ${
                isSpectate
                  ? 'bg-[#0EA5E9] text-[#0F172A] font-semibold'
                  : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              <Tv className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Bot vs Bot (Spectate)</span>
            </button>
          </div>

          {isSoloVsBot && onChangeHideP2Hand && (
            <button
              type="button"
              role="switch"
              aria-checked={hideP2Hand}
              onClick={() => onChangeHideP2Hand(!hideP2Hand)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap transition-colors ${
                hideP2Hand
                  ? 'border-[#38BDF8]/60 bg-[#0284C7]/15 text-[#BAE6FD]'
                  : 'border-[#334155] bg-[#0F172A] text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              {hideP2Hand ? (
                <>
                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Hide P2 Hand: ON</span>
                </>
              ) : (
                <>
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>Hide P2 Hand: OFF</span>
                </>
              )}
            </button>
          )}

          <div className="flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] p-1 text-xs">
            <button
              type="button"
              onClick={() => setFirstPlayer('P1')}
              className={`rounded px-2.5 py-1 font-medium cursor-pointer whitespace-nowrap ${
                firstPlayer === 'P1'
                  ? 'bg-[#D97706] text-[#0F172A]'
                  : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              P1 Goes First
            </button>
            <button
              type="button"
              onClick={() => setFirstPlayer('P2')}
              className={`rounded px-2.5 py-1 font-medium cursor-pointer whitespace-nowrap ${
                firstPlayer === 'P2'
                  ? 'bg-[#D97706] text-[#0F172A]'
                  : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              P2 Goes First
            </button>
          </div>

          <button
            type="button"
            onClick={() => setSeed((prev) => ((prev * 1664525 + 1013904223) >>> 0) % 99999999)}
            title="Randomize shuffle seed"
            className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 font-mono text-xs text-[#CBD5E1] hover:border-[#475569] cursor-pointer whitespace-nowrap"
          >
            <Shuffle className="h-3.5 w-3.5 text-[#94A3B8]" aria-hidden="true" />
            <span>Seed {seed}</span>
          </button>

          <button
            type="button"
            disabled={!canStart}
            onClick={() => onStartMatch(p1Deck, p2Deck, firstPlayer, seed)}
            className="inline-flex items-center gap-2 rounded-md bg-[#D97706] px-5 py-2 text-sm font-semibold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 transition-colors cursor-pointer whitespace-nowrap"
          >
            <span>Start Match (GS · 10 HP)</span>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        {renderDeckCard('P1', p1DeckLabel, p1Deck, onSelectP1DeckId, setP1LeadingOverride, p1Validation)}
        {renderDeckCard(
          'P2',
          p2DeckLabel,
          p2Deck,
          onSelectP2DeckId,
          setP2LeadingOverride,
          p2Validation
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#334155]/70 bg-[#1E293B]/50 px-4 py-3 text-xs text-[#94A3B8]">
        <span>
          Want to build a custom deck or test all 30 Kingdom / Sorcerers cards together in Match Mode?
        </span>
        <button
          type="button"
          onClick={() => onEditInDeckBuilder(null)}
          className="font-medium text-[#D97706] hover:text-[#F59E0B] hover:underline cursor-pointer whitespace-nowrap"
        >
          Open Deck Builder
        </button>
      </div>
    </section>
  );
}
