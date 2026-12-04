import { useMemo, useState } from 'react';
import { ArrowRight, CheckCircle2, AlertCircle, Shuffle } from 'lucide-react';
import { validateDeck } from '../engine/decks';
import {
  FACTION_COLORS,
  getLeadingLoyalty,
  normalizeLeadingOrder,
  validateLoyalty,
} from '../engine/factions';
import type { CardDefinition, DeckList, PlayerId } from '../engine/types';

interface DeckSetupPanelProps {
  starterDecks: DeckList[];
  cardCatalog: Map<string, CardDefinition>;
  onStartMatch: (p1Deck: DeckList, p2Deck: DeckList, firstPlayer: PlayerId, seed: number) => void;
  onSwitchToSandbox: () => void;
}

export function DeckSetupPanel({
  starterDecks,
  cardCatalog,
  onStartMatch,
  onSwitchToSandbox,
}: DeckSetupPanelProps) {
  const [p1Deck, setP1Deck] = useState<DeckList>(
    () => starterDecks[0] ?? {
      id: 'empty-p1',
      name: 'Empty Deck',
      loyalty: { Kingdom: 4, Sorcerers: 0, Machines: 0, Reanimators: 0, Arena: 0, 'Gene Hunters': 0, Chronites: 0 },
      leadingOrder: ['Kingdom'],
      usesZal: false,
      cardIds: [],
    }
  );
  const [p2Deck, setP2Deck] = useState<DeckList>(
    () => starterDecks[1] ?? starterDecks[0] ?? p1Deck
  );
  const [firstPlayer, setFirstPlayer] = useState<PlayerId>('P1');
  const [seed, setSeed] = useState<number>(20261204);
  const [inspectPlayer, setInspectPlayer] = useState<PlayerId | null>(null);

  const p1Validation = useMemo(() => validateDeck(p1Deck, cardCatalog), [p1Deck, cardCatalog]);
  const p2Validation = useMemo(() => validateDeck(p2Deck, cardCatalog), [p2Deck, cardCatalog]);

  const canStart = p1Validation.valid && p2Validation.valid;

  const renderDeckCard = (
    playerId: PlayerId,
    label: string,
    deck: DeckList,
    setDeck: (next: DeckList) => void,
    validation: ReturnType<typeof validateDeck>
  ) => {
    const loyaltyInfo = validateLoyalty(deck.loyalty);
    const orderedFactions = normalizeLeadingOrder(deck.loyalty, deck.leadingOrder);
    const leadingFaction = getLeadingLoyalty(deck.loyalty, deck.leadingOrder);
    const accentColor = leadingFaction ? FACTION_COLORS[leadingFaction] : '#64748B';

    // Check if top two declared factions are tied in Loyalty points
    const hasLeadingTie =
      orderedFactions.length >= 2 &&
      deck.loyalty[orderedFactions[0]] === deck.loyalty[orderedFactions[1]];

    const groupedEntries = Object.entries(validation.copyCounts)
      .map(([id, count]) => ({ card: cardCatalog.get(id), id, count }))
      .sort((a, b) => a.id.localeCompare(b.id));

    const isInspecting = inspectPlayer === playerId;

    return (
      <div
        className="rounded-lg border border-[#334155] bg-[#1E293B] p-5 space-y-4"
        style={{ borderLeftWidth: '4px', borderLeftColor: accentColor }}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <p className="font-mono text-xs uppercase tracking-wider text-[#94A3B8]">{label}</p>
            <h3 className="text-lg font-semibold text-[#F8FAFC]">{deck.name}</h3>
            {deck.description && (
              <p className="mt-0.5 text-xs text-[#94A3B8]">{deck.description}</p>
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

        {/* Starter Preset Picker */}
        <div className="space-y-1.5">
          <label
            htmlFor={`preset-${playerId}`}
            className="block text-xs font-medium text-[#CBD5E1]"
          >
            Starter Deck Preset
          </label>
          <select
            id={`preset-${playerId}`}
            value={deck.id}
            onChange={(e) => {
              const found = starterDecks.find((d) => d.id === e.target.value);
              if (found) setDeck({ ...found, leadingOrder: [...found.leadingOrder] });
            }}
            className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-sm text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
          >
            {starterDecks.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {preset.name} ({preset.cardIds.length} cards)
              </option>
            ))}
          </select>
        </div>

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
                  setDeck({ ...deck, leadingOrder: swapped });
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
                {groupedEntries.map(({ card, id, count }) => (
                  <tr key={id} className="hover:bg-[#1E293B]/60">
                    <td className="px-2.5 py-1 font-mono tabular-nums text-[#D97706]">{count}×</td>
                    <td className="px-2.5 py-1 text-[#F8FAFC]">
                      {card?.name ?? id}{' '}
                      <span className="font-mono text-[11px] text-[#64748B]">({id})</span>
                    </td>
                    <td className="px-2.5 py-1 font-mono text-[#94A3B8]">
                      {card?.faction === 'Zal' ? 'Zal' : `L${card?.loyaltyLevel ?? 0}`}
                    </td>
                    <td className="px-2.5 py-1 font-mono text-[#CBD5E1]">{card?.cost || '0'}</td>
                    <td className="px-2.5 py-1 text-right font-mono tabular-nums text-[#94A3B8]">
                      {card?.atk !== null || card?.hp !== null
                        ? `${card?.atk ?? '—'}/${card?.hp ?? '—'}`
                        : `S${card?.spd ?? 0}${card?.dur !== null ? `·D${card?.dur}` : ''}`}
                    </td>
                  </tr>
                ))}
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
          <p className="font-mono text-xs text-[#D97706]">PRE-GAME (PG) · STRICT MATCH SETUP</p>
          <h2 className="text-xl font-bold text-[#F8FAFC]">
            Declare Loyalties &amp; Select 40-Card Decks
          </h2>
          <p className="text-xs text-[#94A3B8]">
            Enforces official Remnants rules: 10 starting HP, 40-card decks (max 4 copies), 7-card opening draw, Mulligan, Turn 1 direct-battle limit, and S/D/G/C/R/E timing.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] p-1 text-xs">
            <button
              type="button"
              onClick={() => setFirstPlayer('P1')}
              className={`rounded px-2.5 py-1 font-medium cursor-pointer ${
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
              className={`rounded px-2.5 py-1 font-medium cursor-pointer ${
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
            className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 font-mono text-xs text-[#CBD5E1] hover:border-[#475569] cursor-pointer"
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
        {renderDeckCard('P1', 'Player 1 Deck', p1Deck, setP1Deck, p1Validation)}
        {renderDeckCard('P2', 'Player 2 Deck', p2Deck, setP2Deck, p2Validation)}
      </div>

      <div className="flex items-center justify-between rounded-md border border-[#334155]/70 bg-[#1E293B]/50 px-4 py-3 text-xs text-[#94A3B8]">
        <span>
          Need to test arbitrary edge cases or spawn any of the 270 cards onto the board directly?
        </span>
        <button
          type="button"
          onClick={onSwitchToSandbox}
          className="font-medium text-[#D97706] hover:text-[#F59E0B] hover:underline cursor-pointer whitespace-nowrap ml-4"
        >
          Switch to Sandbox Spawner
        </button>
      </div>
    </section>
  );
}
