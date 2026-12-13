import { useEffect, useState } from 'react';
import { Sparkles, Zap } from 'lucide-react';
import { CARD_SLEEVE_ART, getCardArtUrl } from '../data/cardArt';
import { getCardScript } from '../engine/effects';
import { hasFactionAccess } from '../engine/factionAccess';
import {
  FACTION_COLORS,
  cardHasFaction,
  computeEffectiveKingdomLvCost,
  getEffectiveSpdInState,
  getHandMpCardsCount,
  getManaBatteryReserveHp,
  isCardRepliable,
  isCardUnique,
  parseKingdomLevelCost,
} from '../engine/factions';
import {
  formatCompactAbilityLabel,
  getDisplayFaceInfo,
  getHandCardActivations,
  isHandCardPlayableNow,
} from '../engine/harnessHelpers';
import { isHiddenCard } from '../engine/projection';
import type {
  CardDefinition,
  MatchState,
  PlayerId,
} from '../engine/types';
import { resolveCardArtTransform, useCardVisualConfig } from './cardVisualConfig';
import {
  MatchCardHoverPortal,
  buildDisplayCardForMatchFace,
  useMatchCardHover,
} from './MatchCardHoverPreview';

interface HandZoneProps {
  match: MatchState;
  playerId: PlayerId;
  cardCatalog: Map<string, CardDefinition>;
  selectedHandIndex: number | null;
  playFutureSide: boolean;
  hidden?: boolean;
  compactStrip?: boolean;
  onSelectHandCard: (playerId: PlayerId, handIndex: number | null) => void;
  onToggleFutureSide: (next: boolean) => void;
  onSubmitMulligan: (playerId: PlayerId, indices: number[]) => void;
  onResolveHandLimitDiscard: (playerId: PlayerId, indices: number[]) => void;
  onActivateHandAbility: (playerId: PlayerId, handIndex: number, abilityId: string) => void;
  onConvertHandToMp: (playerId: PlayerId, handIndex: number) => void;
}

export function HandZone({
  match,
  playerId,
  cardCatalog,
  selectedHandIndex,
  playFutureSide,
  hidden = false,
  compactStrip = false,
  onSelectHandCard,
  onToggleFutureSide,
  onSubmitMulligan,
  onResolveHandLimitDiscard,
  onActivateHandAbility,
  onConvertHandToMp,
}: HandZoneProps) {
  const player = match.players[playerId];
  const { artOverrides } = useCardVisualConfig();
  const [mulliganSelected, setMulliganSelected] = useState<number[]>([]);
  const [discardSelected, setDiscardSelected] = useState<number[]>([]);
  const [hoveredHandIdx, setHoveredHandIdx] = useState<number | null>(null);
  const handHover = useMatchCardHover(true);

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

  const canQuickFlipAnyToMp =
    !isMulliganTurn &&
    !isDiscardPrompt &&
    hasFactionAccess(player, 'Sorcerers', 0) &&
    match.stage === 'ACTIVE' &&
    !match.replyChain.active &&
    match.pendingPrompt === null &&
    match.activePlayer === playerId &&
    (match.phase === 'G' || match.phase === 'R');

  const selectedCard =
    selectedHandIndex !== null && selectedHandIndex < player.hand.length
      ? player.hand[selectedHandIndex]
      : null;

  const canPlaySelectedAsFuture =
    selectedCard !== null &&
    !selectedCard.isMpCard &&
    hasFactionAccess(player, 'Chronites', 2) &&
    cardHasFaction(selectedCard, 'Chronites') &&
    selectedCard.linkedCardId !== null &&
    cardCatalog.has(selectedCard.linkedCardId);

  const futureCardPreview =
    canPlaySelectedAsFuture && selectedCard?.linkedCardId
      ? cardCatalog.get(selectedCard.linkedCardId) ?? null
      : null;

  const handMpCount = getHandMpCardsCount(player);
  const batteryReserveMp = getManaBatteryReserveHp(player);

  if (compactStrip) {
    return (
      <div
        aria-label={`${player.name} compact hand strip (${player.hand.length} cards)`}
        className="flex flex-wrap items-center gap-2 rounded-md border border-[#334155]/80 bg-[#0F172A]/70 px-2.5 py-1.5"
      >
        <div className="flex items-center gap-1.5 text-[11px] shrink-0">
          <span className="inline-flex items-center gap-1 rounded border border-[#334155] bg-[#1E293B] px-1.5 py-0.5 font-medium text-[#E2E8F0]">
            <span>Hand</span>
            <span className="font-mono tabular-nums font-semibold text-[#F8FAFC]">
              {player.hand.length}
            </span>
          </span>
          {handMpCount > 0 && (
            <span className="rounded border border-[#7E22CE]/60 bg-[#2E1065]/50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#E9D5FF] tabular-nums">
              MP {handMpCount}
            </span>
          )}
        </div>

        {player.hand.length === 0 ? (
          <span className="text-[11px] text-[#64748B]">Empty</span>
        ) : (
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            {player.hand.map((card, idx) => {
              const isPublicFace =
                Boolean(card.revealedInHand) ||
                Boolean(card.isMpCard) ||
                (card.faceState !== undefined && card.faceState !== 'NORMAL');
              const isRedacted = isHiddenCard(card) || (hidden && !isPublicFace);
              const isSelected = selectedHandIndex === idx;

              if (isRedacted) {
                return (
                  <div
                    key={`strip-hidden-${idx}-${card.num || idx}`}
                    title="Hidden hand card"
                    className="relative h-10 w-7 shrink-0 rounded overflow-hidden border border-[#334155] bg-[#0F172A] shadow-xs"
                  >
                    <img
                      src={CARD_SLEEVE_ART}
                      alt="Hidden card"
                      className="h-full w-full object-cover"
                    />
                  </div>
                );
              }

              if (card.isMpCard) {
                return (
                  <button
                    key={`strip-mp-${idx}-${card.id}`}
                    type="button"
                    onClick={() => onSelectHandCard(playerId, isSelected ? null : idx)}
                    title={`Facedown MP (${card.name}) — click to inspect`}
                    aria-label={`Inspect ${player.name} MP card (${card.name})`}
                    className={`inline-flex items-center gap-1.5 h-10 max-w-[160px] rounded border px-1.5 py-1 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'border-[#C084FC] bg-[#4C1D95]/70 ring-1 ring-[#C084FC]/70'
                        : 'border-[#7E22CE]/80 bg-[#2E1065]/60 hover:border-[#A855F7]'
                    }`}
                  >
                    <img
                      src="/cards/SRB01.png"
                      alt=""
                      className="h-7 w-5 shrink-0 rounded-xs object-cover border border-[#A855F7]/50"
                    />
                    <div className="min-w-0 leading-tight">
                      <span className="block font-mono text-[9px] font-bold text-[#D8B4FE]">MP</span>
                      <span className="block truncate text-[10px] font-medium text-[#F5F3FF]">
                        {card.name}
                      </span>
                    </div>
                  </button>
                );
              }

              if (card.faceState && card.faceState !== 'NORMAL') {
                const tokenFace = getDisplayFaceInfo(card);
                const tokenArt = getCardArtUrl(card);
                return (
                  <button
                    key={`strip-token-${idx}-${card.id}-${card.faceState}`}
                    type="button"
                    onClick={() => onSelectHandCard(playerId, isSelected ? null : idx)}
                    title={`${tokenFace.displayName} (${card.name}) — click to inspect`}
                    aria-label={`Inspect ${player.name} ${tokenFace.displayName} (${card.name})`}
                    className={`inline-flex items-center gap-1.5 h-10 max-w-[168px] rounded border px-1.5 py-1 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'border-[#F59E0B] bg-[#451A03]/70 ring-1 ring-[#F59E0B]/70'
                        : 'border-[#475569] bg-[#1E293B]/85 hover:border-[#94A3B8]'
                    }`}
                  >
                    {tokenArt && (
                      <img
                        src={tokenArt}
                        alt=""
                        className="h-7 w-5 shrink-0 rounded-xs object-cover border border-[#475569]"
                      />
                    )}
                    <div className="min-w-0 leading-tight">
                      <span className="block font-mono text-[9px] font-bold text-[#FDE68A]">
                        {tokenFace.tokenBadge ?? tokenFace.displayName}
                      </span>
                      <span className="block truncate text-[10px] font-medium text-[#F8FAFC]">
                        {card.name}
                      </span>
                    </div>
                  </button>
                );
              }

              const revArt = getCardArtUrl(card);
              return (
                <button
                  key={`strip-rev-${idx}-${card.id}`}
                  type="button"
                  onClick={() => onSelectHandCard(playerId, isSelected ? null : idx)}
                  title={`${card.revealedInHand ? 'Revealed: ' : ''}${card.name} · ${card.type}${isCardUnique(card) ? ' (Unique)' : ''} · ${card.faction} L${card.loyaltyLevel ?? 0} (Cost ${card.cost || '0'})${card.effects ? `\n${card.effects}` : ''}`}
                  aria-label={`Inspect ${player.name} hand card ${card.name}`}
                  className={`inline-flex items-center gap-1.5 h-10 max-w-[176px] rounded border px-1.5 py-1 text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-[#38BDF8] bg-[#0C4A6E]/80 ring-1 ring-[#38BDF8]/70'
                      : 'border-[#38BDF8]/75 bg-[#0F172A] hover:border-[#7DD3FC]'
                  }`}
                >
                  {revArt && (
                    <img
                      src={revArt}
                      alt=""
                      className="h-7 w-5 shrink-0 rounded-xs object-cover border border-[#38BDF8]/40"
                    />
                  )}
                  <div className="min-w-0 leading-tight">
                    <span className="block truncate text-[10px] font-semibold text-[#F8FAFC]">
                      {card.name}
                    </span>
                    <span className="block truncate font-mono text-[9px] text-[#7DD3FC]">
                      {card.revealedInHand ? 'Revealed · ' : ''}
                      {card.type} · {card.cost || '0'}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="border-t border-[#334155] pt-2.5 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-[#CBD5E1]">
            Hand (<span className="font-mono tabular-nums">{player.hand.length}</span>)
          </span>
          {hasFactionAccess(player, 'Sorcerers', 0) && (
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
          {player.orphans.length > 0 && (
            <>
              <span aria-hidden="true" className="text-[#475569]">·</span>
              <span
                title="Orphaned non-MP inactive cards set aside until destroyed at End phase Step 31"
                className="text-[#FCD34D]"
              >
                Orphans <span className="font-mono tabular-nums font-semibold">{player.orphans.length}</span>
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
      ) : hidden ? (
        <div className="flex flex-wrap items-center gap-1.5 py-1" aria-label={`${player.name} hidden hand (${player.hand.length} cards)`}>
          {player.hand.map((card, idx) => {
            if (isHiddenCard(card)) {
              return (
                <div
                  key={`hidden-${idx}-${card.num || idx}`}
                  title="Hidden hand card"
                  className="relative h-14 w-10 rounded overflow-hidden border border-[#334155] bg-[#0F172A] shadow-xs"
                >
                  <img
                    src={CARD_SLEEVE_ART}
                    alt="Hidden card"
                    className="h-full w-full object-cover"
                  />
                </div>
              );
            }
            const isSelected = selectedHandIndex === idx;
            if (card.revealedInHand) {
              const revArt = getCardArtUrl(card);
              return (
                <button
                  key={`hidden-rev-${idx}-${card.id}`}
                  type="button"
                  onClick={() => onSelectHandCard(playerId, isSelected ? null : idx)}
                  title={`Revealed: ${card.name} (${card.cost || '0'})\n${card.effects}`}
                  className={`relative h-14 w-24 rounded overflow-hidden border bg-[#0F172A] px-1.5 py-1 flex flex-col justify-between text-left shadow-xs cursor-pointer ${
                    isSelected ? 'border-[#7DD3FC] ring-1 ring-[#38BDF8]/70' : 'border-[#38BDF8]'
                  }`}
                >
                  {revArt && (
                    <img
                      src={revArt}
                      alt=""
                      className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-25"
                    />
                  )}
                  <span className="relative text-[10px] font-semibold text-[#F8FAFC] leading-tight line-clamp-2">
                    {card.name}
                  </span>
                  <span className="relative font-mono text-[9px] text-[#7DD3FC]">
                    Revealed · {card.cost || '0'}
                  </span>
                </button>
              );
            }
            if (card.isMpCard) {
              return (
                <button
                  key={`hidden-${idx}-mp-${card.id}`}
                  type="button"
                  onClick={() => onSelectHandCard(playerId, isSelected ? null : idx)}
                  title={`Facedown MP Card (${card.name})`}
                  className={`relative h-14 w-10 rounded overflow-hidden border bg-[#0F172A] shadow-xs cursor-pointer ${
                    isSelected ? 'border-[#C084FC] ring-1 ring-[#A855F7]/70' : 'border-[#7E22CE]/80'
                  }`}
                >
                  <img
                    src="/cards/SRB01.png"
                    alt={`MP Card (${card.name})`}
                    className="h-full w-full object-cover"
                  />
                  <span className="absolute bottom-0 inset-x-0 bg-[#2E1065]/90 text-center font-mono text-[9px] font-bold text-[#E9D5FF]">
                    MP
                  </span>
                </button>
              );
            }
            if (card.faceState && card.faceState !== 'NORMAL') {
              const tokenFace = getDisplayFaceInfo(card);
              const tokenArt = getCardArtUrl(card);
              return (
                <button
                  key={`hidden-${idx}-token-${card.id}-${card.faceState}`}
                  type="button"
                  onClick={() => onSelectHandCard(playerId, isSelected ? null : idx)}
                  title={`${tokenFace.displayName} (${card.name})`}
                  className={`relative h-14 w-12 rounded overflow-hidden border bg-[#0F172A] shadow-xs cursor-pointer ${
                    isSelected ? 'border-[#F59E0B] ring-1 ring-[#F59E0B]/70' : 'border-[#475569]'
                  }`}
                >
                  <img
                    src={tokenArt ?? CARD_SLEEVE_ART}
                    alt={`${tokenFace.displayName} (${card.name})`}
                    className="h-full w-full object-cover"
                  />
                  <span className="absolute bottom-0 inset-x-0 bg-[#0F172A]/90 text-center font-mono text-[8px] font-bold text-[#FDE68A] truncate px-0.5">
                    {tokenFace.tokenBadge ?? tokenFace.displayName}
                  </span>
                </button>
              );
            }
            return (
              <div
                key={`hidden-${idx}-card`}
                title="Hidden hand card"
                className="relative h-14 w-10 rounded overflow-hidden border border-[#334155] bg-[#0F172A] shadow-xs"
              >
                <img
                  src={CARD_SLEEVE_ART}
                  alt="Hidden card"
                  className="h-full w-full object-cover"
                />
              </div>
            );
          })}
        </div>
      ) : (
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-6">
          {player.hand.map((card, idx) => {
            if (isHiddenCard(card)) {
              return (
                <div
                  key={`grid-hidden-${idx}-${card.num || idx}`}
                  title="Hidden hand card"
                  className="relative overflow-hidden min-h-[76px] rounded-md border border-[#334155] bg-[#0F172A] flex items-center justify-center"
                >
                  <img
                    src={CARD_SLEEVE_ART}
                    alt="Hidden card"
                    className="h-16 w-12 rounded object-cover opacity-90"
                  />
                </div>
              );
            }
            const isSelectedForPlay = selectedHandIndex === idx;
            const isSelectedMulligan = isMulliganTurn && mulliganSelected.includes(idx);
            const isSelectedDiscard = isDiscardPrompt && discardSelected.includes(idx);
            const isMp = Boolean(card.isMpCard);
            const isVoid = card.faceState === 'VOID';
            const repliable = !isMp && !isVoid && isCardRepliable(card);
            const scripted = !isMp && !isVoid && getCardScript(card.id) !== null;
            const effectiveSpd = getEffectiveSpdInState(match, card, playerId);
            const accent = isMp ? '#9333EA' : isVoid ? '#475569' : (FACTION_COLORS[card.faction] ?? '#64748B');

            const evaluatedHandAbilities = !isMp && !isVoid
              ? getHandCardActivations(match, playerId, card, cardCatalog)
              : [];
            const liveHandAbilities = evaluatedHandAbilities.filter((e) => e.activatableNow);
            const hasLiveHandFx =
              !isMulliganTurn && !isDiscardPrompt && liveHandAbilities.length > 0;
            const linkedFutureCard =
              !isMp &&
              !isVoid &&
              hasFactionAccess(player, 'Chronites', 2, undefined, match) &&
              cardHasFaction(card, 'Chronites') &&
              card.linkedCardId
                ? cardCatalog.get(card.linkedCardId) ?? null
                : null;
            const playableNow =
              !isMulliganTurn &&
              !isDiscardPrompt &&
              !isMp &&
              (isHandCardPlayableNow(match, playerId, card) ||
                (linkedFutureCard !== null &&
                  isHandCardPlayableNow(match, playerId, linkedFutureCard)));

            const baseKingdomLv = !isMp && !isVoid && card.faction === 'Kingdom' ? parseKingdomLevelCost(card.cost) : null;
            const effKingdomLv =
              baseKingdomLv !== null ? computeEffectiveKingdomLvCost(player, card) : null;
            const hasPayDiscount =
              baseKingdomLv !== null && effKingdomLv !== null && effKingdomLv < baseKingdomLv;

            const showQuickFlip = canQuickFlipAnyToMp && !isMp && !isVoid;
            const showFooterActions = !isMulliganTurn && !isDiscardPrompt && (hasLiveHandFx || showQuickFlip);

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

            let containerClass = 'border-[#334155]/60 bg-[#0F172A]/60 opacity-80';
            if (isSelectedMulligan || isSelectedDiscard) {
              containerClass = 'border-[#DC2626] bg-[#DC2626]/20';
            } else if (isSelectedForPlay) {
              containerClass = isMp
                ? 'border-[#A855F7] bg-[#A855F7]/20 ring-1 ring-[#A855F7]/60'
                : 'border-[#D97706] bg-[#D97706]/15 ring-1 ring-[#F59E0B]/60';
            } else if (hasLiveHandFx) {
              containerClass =
                'border-[#A78BFA] bg-[#1E1B4B]/60 hover:border-[#C4B5FD] shadow-[0_0_14px_rgba(167,139,250,0.42)] ring-1 ring-[#A78BFA]/45';
            } else if (isMp) {
              containerClass = 'border-[#7E22CE]/70 bg-[#2E1065]/40 hover:border-[#A855F7]';
            } else if (playableNow) {
              containerClass =
                'border-[#16A34A]/70 bg-[#0F172A] hover:border-[#4ADE80] shadow-[0_0_8px_rgba(22,163,74,0.2)]';
            } else if (isMulliganTurn || isDiscardPrompt) {
              containerClass = 'border-[#334155] bg-[#0F172A] hover:border-[#475569]';
            }

            const { artUrl: cardArtUrl, transform: handArtTransform } = resolveCardArtTransform(
              card,
              artOverrides
            );
            const hoverFace = buildDisplayCardForMatchFace(card);

            return (
              <div
                key={`${card.id}-${idx}-${isMp ? 'mp' : 'face'}`}
                data-activatable={hasLiveHandFx ? 'true' : 'false'}
                data-playable={playableNow ? 'true' : 'false'}
                onMouseEnter={(e) => {
                  setHoveredHandIdx(idx);
                  handHover.onMouseEnter(e);
                }}
                onMouseLeave={() => {
                  setHoveredHandIdx((cur) => (cur === idx ? null : cur));
                  handHover.onMouseLeave();
                }}
                onPointerDown={handHover.onPointerDown}
                style={{ borderTopWidth: '2px', borderTopColor: accent }}
                className={`relative overflow-hidden min-w-0 rounded-md border transition-all flex flex-col justify-between ${containerClass}`}
              >
                {hoveredHandIdx === idx && (
                  <MatchCardHoverPortal
                    anchor={handHover.anchor}
                    card={hoverFace}
                    liveStats={
                      !isMp && !isVoid
                        ? {
                            spd: effectiveSpd,
                            costLabel: hasPayDiscount
                              ? `Cost: LV${effKingdomLv}`
                              : undefined,
                            costColor: hasPayDiscount ? '#16A34A' : undefined,
                          }
                        : undefined
                    }
                    caption={isMp ? `Facedown MP (${card.name})` : null}
                  />
                )}
                {cardArtUrl && (
                  <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
                    <img
                      src={cardArtUrl}
                      alt=""
                      loading="lazy"
                      style={{
                        objectPosition: `50% ${handArtTransform.boardFocalY}%`,
                        transform: `scale(${Math.max(1.06, handArtTransform.zoom)})`,
                      }}
                      className="h-full w-full object-cover opacity-25"
                    />
                    <div className="absolute inset-0 bg-gradient-to-b from-[#0F172A]/82 via-[#0F172A]/72 to-[#0F172A]/92" />
                  </div>
                )}

                <button
                  type="button"
                  onClick={handleClick}
                  title={
                    isMp
                      ? `Facedown MP (${card.name})`
                      : card.effects
                        ? `${card.name}\n${card.effects}`
                        : card.name
                  }
                  aria-label={
                    isMp
                      ? `${player.name} hand card ${idx + 1}: Facedown MP (${card.name})`
                      : `${player.name} hand card ${idx + 1}: ${card.name} (${card.cost || '0'})${
                          hasLiveHandFx ? ' (Hand Effect Activatable)' : ''
                        }${playableNow ? ' (Playable)' : ''}`
                  }
                  className="relative z-10 w-full flex-1 p-2 text-left flex flex-col justify-between gap-1 cursor-pointer focus-visible:outline-offset-[-2px]"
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
                          {isVoid ? 'VOID' : card.type}
                          {!isVoid && isCardUnique(card) && (
                            <span className="text-[#FDE68A]"> · Unique</span>
                          )}
                          {' · '}
                          {card.region}
                          {card.hasLiving ? ' · Living' : ''}
                          {repliable ? ' · (Re)' : ''}
                          {hasLiveHandFx ? (
                            <span className="text-[#DDD6FE] font-semibold"> · FX Ready</span>
                          ) : scripted ? (
                            ' · FX'
                          ) : (
                            ''
                          )}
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

                {/* Direct On-Card Hand Actions: Activatable (Hand) Abilities + Sorcerers Quick Flip to MP */}
                {showFooterActions && (
                  <div className="relative z-10 border-t border-[#334155]/70 px-1.5 py-1 flex flex-col gap-1 bg-[#0F172A]/85 rounded-b-md">
                    {liveHandAbilities.map(({ ability }) => (
                      <button
                        key={ability.abilityId}
                        type="button"
                        title={ability.label}
                        aria-label={`Activate ${card.name} from hand: ${ability.label}`}
                        onClick={() => onActivateHandAbility(playerId, idx, ability.abilityId)}
                        className="w-full inline-flex items-center gap-1 rounded bg-[#7C3AED] hover:bg-[#8B5CF6] px-1.5 py-1 text-[10px] font-semibold text-white transition-colors cursor-pointer text-left"
                      >
                        <Sparkles className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">{formatCompactAbilityLabel(ability.label)}</span>
                      </button>
                    ))}
                    {showQuickFlip && (
                      <button
                        type="button"
                        aria-label={`Flip ${card.name} to Facedown MP`}
                        onClick={() => onConvertHandToMp(playerId, idx)}
                        className="w-full inline-flex items-center justify-center gap-1 rounded border border-[#A855F7]/70 bg-[#A855F7]/15 hover:bg-[#A855F7]/25 px-1.5 py-0.5 text-[10px] font-medium text-[#E9D5FF] transition-colors cursor-pointer whitespace-nowrap"
                      >
                        <Zap className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                        <span>Flip → MP</span>
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
