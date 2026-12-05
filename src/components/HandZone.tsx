import { useEffect, useState } from 'react';
import { getCardScript } from '../engine/effects';
import {
  FACTION_COLORS,
  computeEffectiveKingdomLvCost,
  getEffectiveSpd,
  getHandMpCardsCount,
  getManaBatteryReserveHp,
  isCardRepliable,
  parseKingdomLevelCost,
} from '../engine/factions';
import type {
  CardDefinition,
  MatchState,
  PlayerId,
} from '../engine/types';

interface HandZoneProps {
  match: MatchState;
  playerId: PlayerId;
  cardCatalog: Map<string, CardDefinition>;
  selectedHandIndex: number | null;
  playFutureSide: boolean;
  onSelectHandCard: (playerId: PlayerId, handIndex: number | null) => void;
  onToggleFutureSide: (next: boolean) => void;
  onSubmitMulligan: (playerId: PlayerId, indices: number[]) => void;
  onResolveHandLimitDiscard: (playerId: PlayerId, indices: number[]) => void;
}

export function HandZone({
  match,
  playerId,
  cardCatalog,
  selectedHandIndex,
  playFutureSide,
  onSelectHandCard,
  onToggleFutureSide,
  onSubmitMulligan,
  onResolveHandLimitDiscard,
}: HandZoneProps) {
  const player = match.players[playerId];
  const [mulliganSelected, setMulliganSelected] = useState<number[]>([]);
  const [discardSelected, setDiscardSelected] = useState<number[]>([]);

  const isMulliganTurn =
    match.stage === 'MULLIGAN' && match.priorityPlayer === playerId && !player.mulliganDone;
  const discardPrompt =
    match.pendingPrompt?.kind === 'DISCARD_TO_HAND_LIMIT' &&
    match.pendingPrompt.player === playerId
      ? match.pendingPrompt
      : null;
  const isDiscardPrompt = discardPrompt !== null;

  // Clear local multi-select indices when stage/prompt changes
  useEffect(() => {
    if (!isMulliganTurn) setMulliganSelected([]);
  }, [isMulliganTurn]);

  useEffect(() => {
    if (!isDiscardPrompt) setDiscardSelected([]);
  }, [isDiscardPrompt]);

  const toggleIndex = (list: number[], idx: number, maxCount?: number): number[] => {
    if (list.includes(idx)) return list.filter((i) => i !== idx);
    if (maxCount !== undefined && list.length >= maxCount) return list;
    return [...list, idx];
  };

  const canInteractPlay =
    match.stage === 'ACTIVE' &&
    !match.pendingPrompt &&
    (match.replyChain.active
      ? match.priorityPlayer === playerId
      : match.activePlayer === playerId && (match.phase === 'G' || match.phase === 'R'));

  const selectedCard =
    selectedHandIndex !== null && selectedHandIndex < player.hand.length
      ? player.hand[selectedHandIndex]
      : null;

  const canPlaySelectedAsFuture =
    selectedCard !== null &&
    !selectedCard.isMpCard &&
    (player.loyalty.Chronites ?? 0) >= 2 &&
    selectedCard.faction === 'Chronites' &&
    selectedCard.linkedCardId !== null &&
    cardCatalog.has(selectedCard.linkedCardId);

  const futureCardPreview =
    canPlaySelectedAsFuture && selectedCard?.linkedCardId
      ? cardCatalog.get(selectedCard.linkedCardId) ?? null
      : null;

  const handMpCount = getHandMpCardsCount(player);
  const batteryReserveMp = getManaBatteryReserveHp(player);

  return (
    <div className="border-t border-[#334155] pt-2.5 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-[#CBD5E1]">
            Hand (<span className="font-mono tabular-nums">{player.hand.length}</span>)
          </span>
          {(player.loyalty.Sorcerers ?? 0) > 0 && (
            <>
              <span aria-hidden="true" className="text-[#475569]">·</span>
              <span className="text-[#C084FC]">
                Hand MP <span className="font-mono tabular-nums font-semibold">{handMpCount}</span>
              </span>
              {batteryReserveMp > 0 && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="text-[#38BDF8]">
                    Battery MP <span className="font-mono tabular-nums font-semibold">{batteryReserveMp}</span>
                  </span>
                </>
              )}
            </>
          )}
          <span aria-hidden="true" className="text-[#475569]">·</span>
          <span className="text-[#94A3B8]">
            Deck <span className="font-mono tabular-nums text-[#CBD5E1]">{player.deck.length}</span>
          </span>
          <span aria-hidden="true" className="text-[#475569]">·</span>
          <span className="text-[#94A3B8]">
            Discard <span className="font-mono tabular-nums text-[#CBD5E1]">{player.discard.length}</span>
          </span>
          {player.oblivion.length > 0 && (
            <>
              <span aria-hidden="true" className="text-[#475569]">·</span>
              <span className="text-[#94A3B8]">
                Oblivion <span className="font-mono tabular-nums text-[#CBD5E1]">{player.oblivion.length}</span>
              </span>
            </>
          )}
        </div>

        {/* Contextual Action Controls */}
        {isMulliganTurn && (
          <div className="flex items-center gap-2">
            <span className="text-[#D97706] font-medium">
              Mulligan: click cards to shuffle &amp; redraw
            </span>
            <button
              type="button"
              onClick={() => {
                onSubmitMulligan(playerId, mulliganSelected);
                setMulliganSelected([]);
              }}
              className="rounded-md bg-[#D97706] px-3 py-1 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer whitespace-nowrap"
            >
              {mulliganSelected.length === 0
                ? `Keep Hand (${playerId})`
                : `Mulligan ${mulliganSelected.length} Card${mulliganSelected.length > 1 ? 's' : ''}`}
            </button>
          </div>
        )}

        {discardPrompt && (
          <div className="flex items-center gap-2">
            <span className="text-[#D97706] font-medium">
              Select {discardPrompt.requiredCount} card{discardPrompt.requiredCount > 1 ? 's' : ''} to discard (limit {discardPrompt.handLimit})
            </span>
            <button
              type="button"
              disabled={discardSelected.length !== discardPrompt.requiredCount}
              onClick={() => {
                onResolveHandLimitDiscard(playerId, discardSelected);
                setDiscardSelected([]);
              }}
              className="rounded-md bg-[#D97706] px-3 py-1 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 cursor-pointer whitespace-nowrap"
            >
              Discard {discardSelected.length}/{discardPrompt.requiredCount} &amp; End Turn
            </button>
          </div>
        )}

        {!isMulliganTurn && !isDiscardPrompt && canPlaySelectedAsFuture && futureCardPreview && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onToggleFutureSide(!playFutureSide)}
              className={`rounded border px-2.5 py-0.5 text-[11px] font-medium cursor-pointer ${
                playFutureSide
                  ? 'border-[#D97706] bg-[#D97706]/20 text-[#FDE68A]'
                  : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569]'
              }`}
            >
              {playFutureSide
                ? `Playing Future: ${futureCardPreview.name} (${futureCardPreview.cost})`
                : `Chronites L2+: Switch to Future (${futureCardPreview.name})`}
            </button>
          </div>
        )}
      </div>

      {player.hand.length === 0 ? (
        <p className="text-xs text-[#64748B] py-1">No cards in hand.</p>
      ) : (
        <div className="flex gap-2 overflow-x-auto pb-1">
          {player.hand.map((card, idx) => {
            const isSelectedForPlay = selectedHandIndex === idx;
            const isSelectedMulligan = isMulliganTurn && mulliganSelected.includes(idx);
            const isSelectedDiscard = isDiscardPrompt && discardSelected.includes(idx);
            const isMp = Boolean(card.isMpCard);
            const repliable = !isMp && isCardRepliable(card);
            const scripted = !isMp && getCardScript(card.id) !== null;
            const effectiveSpd = getEffectiveSpd(card, player.loyalty);
            const accent = isMp ? '#9333EA' : (FACTION_COLORS[card.faction] ?? '#64748B');

            const baseKingdomLv = !isMp && card.faction === 'Kingdom' ? parseKingdomLevelCost(card.cost) : null;
            const effKingdomLv =
              baseKingdomLv !== null ? computeEffectiveKingdomLvCost(player, card) : null;
            const hasPayDiscount =
              baseKingdomLv !== null && effKingdomLv !== null && effKingdomLv < baseKingdomLv;

            const handleClick = () => {
              if (isMulliganTurn) {
                setMulliganSelected((prev) => toggleIndex(prev, idx));
                return;
              }
              if (discardPrompt) {
                setDiscardSelected((prev) =>
                  toggleIndex(prev, idx, discardPrompt.requiredCount)
                );
                return;
              }
              if (match.stage === 'ACTIVE') {
                onSelectHandCard(playerId, isSelectedForPlay ? null : idx);
              }
            };

            return (
              <button
                key={`${card.id}-${idx}-${isMp ? 'mp' : 'face'}`}
                type="button"
                onClick={handleClick}
                aria-label={
                  isMp
                    ? `${player.name} hand card ${idx + 1}: Facedown MP (${card.name})`
                    : `${player.name} hand card ${idx + 1}: ${card.name} (${card.cost || '0'})`
                }
                style={{ borderLeftWidth: '3px', borderLeftColor: accent }}
                className={`min-w-[144px] max-w-[162px] shrink-0 rounded-md border p-2 text-left transition-colors flex flex-col justify-between gap-1 cursor-pointer ${
                  isSelectedMulligan || isSelectedDiscard
                    ? 'border-[#DC2626] bg-[#DC2626]/20'
                    : isSelectedForPlay
                      ? isMp
                        ? 'border-[#A855F7] bg-[#A855F7]/20'
                        : 'border-[#D97706] bg-[#D97706]/15'
                      : isMp
                        ? 'border-[#7E22CE]/70 bg-[#2E1065]/40 hover:border-[#A855F7]'
                        : canInteractPlay || isMulliganTurn || isDiscardPrompt
                          ? 'border-[#334155] bg-[#0F172A] hover:border-[#475569]'
                          : 'border-[#334155]/60 bg-[#0F172A]/60 opacity-80'
                }`}
              >
                {isMp ? (
                  <>
                    <div className="space-y-0.5">
                      <div className="flex items-start justify-between gap-1">
                        <p className="truncate text-xs font-semibold text-[#E9D5FF]">MP Card</p>
                        <span className="font-mono text-[10px] font-semibold text-[#C084FC] shrink-0">
                          MP
                        </span>
                      </div>
                      <p className="truncate font-mono text-[10px] text-[#A78BFA]">
                        Facedown ({card.name})
                      </p>
                    </div>
                    <div className="flex items-center justify-between font-mono text-[10px] text-[#C4B5FD]">
                      <span>Attach / Spend</span>
                      <span>1 MP</span>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="space-y-0.5">
                      <div className="flex items-start justify-between gap-1">
                        <p className="truncate text-xs font-semibold text-[#F8FAFC]">{card.name}</p>
                        <span
                          className={`font-mono text-[10px] shrink-0 ${
                            hasPayDiscount ? 'text-[#34D399] font-semibold' : 'text-[#D97706]'
                          }`}
                        >
                          {hasPayDiscount ? `LV${baseKingdomLv}→${effKingdomLv}` : card.cost || '0'}
                        </span>
                      </div>
                      <p className="truncate font-mono text-[10px] text-[#94A3B8]">
                        {card.id} · {card.region}
                        {repliable ? ' · (Re)' : ''}
                        {scripted ? ' · FX' : ''}
                      </p>
                    </div>

                    <div className="flex items-center justify-between font-mono text-[10px] tabular-nums text-[#CBD5E1]">
                      <span>
                        {card.atk !== null || card.hp !== null
                          ? `${card.atk ?? '—'}/${card.hp ?? '—'}`
                          : card.type}
                      </span>
                      <span className="text-[#94A3B8]">
                        S{effectiveSpd}
                        {card.dur !== null ? `·D${card.dur}` : ''}
                      </span>
                    </div>
                  </>
                )}

                {(isSelectedMulligan || isSelectedDiscard) && (
                  <p className="text-[10px] font-semibold text-[#FCA5A5]">
                    {isSelectedMulligan ? 'Marked for Mulligan' : 'Marked for Discard'}
                  </p>
                )}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
