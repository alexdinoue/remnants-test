import { useEffect, useState } from 'react';
import { Check, Crosshair, RotateCcw, Sparkles, Zap } from 'lucide-react';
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
  getHandCardActivations,
  isHandCardPlayableNow,
} from '../engine/harnessHelpers';
import { isHiddenCard } from '../engine/projection';
import type {
  CardDefinition,
  FactionId,
  MatchState,
  PlayerId,
  PromptCandidate,
} from '../engine/types';
import { resolveCardArtTransform, useCardVisualConfig } from './cardVisualConfig';
import {
  MatchCardHoverPortal,
  useMatchCardHover,
} from './MatchCardHoverPreview';
import { resolveTokenFace } from './tokenFace';

const SHORT_FACTION_CODE: Record<FactionId, string> = {
  Kingdom: 'KG',
  Sorcerers: 'SR',
  Machines: 'MC',
  Reanimators: 'RA',
  Arena: 'AR',
  'Gene Hunters': 'GH',
  Chronites: 'CN',
  Zal: 'ZL',
};

interface HandZoneProps {
  match: MatchState;
  playerId: PlayerId;
  cardCatalog: Map<string, CardDefinition>;
  selectedHandIndex: number | null;
  playFutureSide: boolean;
  hidden?: boolean;
  compactStrip?: boolean;
  /** Optional direct in-hand prompt candidates keyed by hand index for this playerId. */
  promptCandidatesByIndex?: ReadonlyMap<number, PromptCandidate> | null;
  selectedPromptIds?: ReadonlyArray<string>;
  isCostPrompt?: boolean;
  onPromptCandidateClick?: (candId: string) => void;
  isDraggingAny?: boolean;
  onHandDragStart?: (playerId: PlayerId, handIndex: number) => void;
  onHandDragEnd?: () => void;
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
  promptCandidatesByIndex = null,
  selectedPromptIds = [],
  isCostPrompt = false,
  onPromptCandidateClick,
  isDraggingAny = false,
  onHandDragStart,
  onHandDragEnd,
  onSelectHandCard,
  onToggleFutureSide,
  onSubmitMulligan,
  onResolveHandLimitDiscard,
  onActivateHandAbility,
  onConvertHandToMp,
}: HandZoneProps) {
  const player = match.players[playerId];
  const { theme, artOverrides } = useCardVisualConfig();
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
  const isViewerReplyWindow =
    (match.stage === 'ACTIVE' || match.stage === 'GS_USE') &&
    match.replyChain.active &&
    match.priorityPlayer === playerId &&
    match.pendingPrompt === null;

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
    !promptCandidatesByIndex?.size &&
    hasFactionAccess(player, 'Sorcerers', 0, undefined, match) &&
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
    hasFactionAccess(player, 'Chronites', 2, undefined, match) &&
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
        className="flex flex-wrap items-center gap-2 rounded-md border border-[#334155]/80 bg-[#0F172A]/70 px-2.5 py-1"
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
              const promptCand = promptCandidatesByIndex?.get(idx) ?? null;
              const isPromptPicked = Boolean(promptCand && selectedPromptIds.includes(promptCand.id));

              if (isRedacted) {
                if (promptCand && onPromptCandidateClick) {
                  return (
                    <button
                      key={`strip-hidden-prompt-${idx}-${card.num || idx}`}
                      type="button"
                      onClick={() => onPromptCandidateClick(promptCand.id)}
                      title={`Select ${player.name} Hidden Hand Card #${idx + 1}`}
                      className={`relative h-9 w-6.5 shrink-0 rounded overflow-hidden border cursor-pointer ${
                        isPromptPicked
                          ? 'border-[#F59E0B] ring-2 ring-[#F59E0B]'
                          : 'border-[#C084FC] ring-1 ring-[#A855F7]/70'
                      }`}
                    >
                      <img
                        src={CARD_SLEEVE_ART}
                        alt="Selectable hidden card"
                        className="h-full w-full object-cover"
                      />
                    </button>
                  );
                }
                return (
                  <div
                    key={`strip-hidden-${idx}-${card.num || idx}`}
                    title="Hidden hand card"
                    className="relative h-9 w-6.5 shrink-0 rounded overflow-hidden border border-[#334155] bg-[#0F172A] shadow-xs"
                  >
                    <img
                      src={CARD_SLEEVE_ART}
                      alt="Hidden card"
                      className="h-full w-full object-cover"
                    />
                  </div>
                );
              }

              const tokenInfo = resolveTokenFace({
                card,
                ownerPlayer: player,
                cardCatalog,
              });
              const thumbArt =
                tokenInfo.tileArtOverrideUrl ?? getCardArtUrl(tokenInfo.activeFaceCard);

              return (
                <div
                  key={`strip-pub-${idx}-${card.id}-${card.faceState ?? 'n'}-${card.isMpCard ? 'm' : 'f'}`}
                  onMouseEnter={(e) => {
                    setHoveredHandIdx(idx);
                    handHover.onMouseEnter(e);
                  }}
                  onMouseLeave={() => {
                    setHoveredHandIdx((cur) => (cur === idx ? null : cur));
                    handHover.onMouseLeave();
                  }}
                  onPointerDown={handHover.onPointerDown}
                >
                  {!isDraggingAny && hoveredHandIdx === idx && (
                    <MatchCardHoverPortal
                      anchor={handHover.anchor}
                      card={tokenInfo.activeFaceCard}
                      otherSideCard={tokenInfo.otherSideCard}
                      otherSideLabel={tokenInfo.otherSideHeading}
                      activeSideLabel={
                        tokenInfo.isToken
                          ? `${tokenInfo.displayName} (Hand)`
                          : (tokenInfo.activeSideLabel ?? undefined)
                      }
                      caption={
                        tokenInfo.otherSideCard
                          ? `Other Side: ${tokenInfo.otherSideCard.name}`
                          : null
                      }
                    />
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      if (promptCand && onPromptCandidateClick) {
                        onPromptCandidateClick(promptCand.id);
                        return;
                      }
                      onSelectHandCard(playerId, isSelected ? null : idx);
                    }}
                    title={
                      theme.showMatchHoverCard
                        ? undefined
                        : tokenInfo.isToken
                          ? `${tokenInfo.displayName}${
                              tokenInfo.otherSideCard
                                ? ` (Other Side: ${tokenInfo.otherSideCard.name})`
                                : ''
                            } — hover or click to inspect`
                          : `${card.revealedInHand ? 'Revealed: ' : ''}${card.name} · ${card.type}${
                              isCardUnique(card) ? ' (Unique)' : ''
                            } · ${card.faction} L${card.loyaltyLevel ?? 0} (Cost ${card.cost || '0'})`
                    }
                    aria-label={`Inspect ${player.name} ${tokenInfo.displayName}${
                      tokenInfo.otherSideCard ? ` (${tokenInfo.otherSideCard.name})` : ''
                    }`}
                    className={`inline-flex items-center gap-1.5 h-9 max-w-[172px] rounded border px-1.5 py-0.5 text-left transition-colors cursor-pointer ${
                      isPromptPicked
                        ? 'border-[#F59E0B] bg-[#451A03]/80 ring-2 ring-[#F59E0B]'
                        : promptCand
                          ? 'border-[#C084FC] bg-[#2E1065]/75 ring-1 ring-[#A855F7]/70'
                          : isSelected
                            ? 'border-[#38BDF8] bg-[#0C4A6E]/80 ring-1 ring-[#38BDF8]/70'
                            : tokenInfo.tokenKind === 'MP'
                              ? 'border-[#7E22CE]/80 bg-[#2E1065]/60 hover:border-[#A855F7]'
                              : tokenInfo.isToken
                                ? 'border-[#475569] bg-[#1E293B]/85 hover:border-[#94A3B8]'
                                : 'border-[#38BDF8]/75 bg-[#0F172A] hover:border-[#7DD3FC]'
                    }`}
                  >
                    {thumbArt && (
                      <img
                        src={thumbArt}
                        alt=""
                        className="h-6.5 w-4.5 shrink-0 rounded-xs object-cover border border-[#475569]/70"
                      />
                    )}
                    <div className="min-w-0 leading-tight">
                      <span className="block truncate text-[10px] font-semibold text-[#F8FAFC]">
                        {tokenInfo.isToken
                          ? tokenInfo.tokenBadge ?? tokenInfo.displayName
                          : card.name}
                      </span>
                      <span className="block truncate font-mono text-[9px] text-[#7DD3FC]">
                        {tokenInfo.isToken
                          ? tokenInfo.otherSideCard
                            ? `↺ ${tokenInfo.otherSideCard.name}`
                            : tokenInfo.displayType
                          : `${card.revealedInHand ? 'Rev · ' : ''}${card.type} · ${card.cost || '0'}`}
                      </span>
                    </div>
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="border-t border-[#334155] pt-2 space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-[#CBD5E1]">
            Hand (<span className="font-mono tabular-nums">{player.hand.length}</span>)
          </span>
          {hasFactionAccess(player, 'Sorcerers', 0, undefined, match) && (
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
          <span aria-hidden="true" className="text-[#475569]">·</span>
          <span className="text-[#94A3B8]">
            Oblivion <span className="font-mono tabular-nums text-[#CBD5E1]">{player.oblivion.length}</span>
          </span>
          {player.removedFromGame.length > 0 && (
            <>
              <span aria-hidden="true" className="text-[#475569]">·</span>
              <span className="text-[#FCA5A5]">
                Removed{' '}
                <span className="font-mono tabular-nums font-semibold">
                  {player.removedFromGame.length}
                </span>
              </span>
            </>
          )}
          {player.chroniteSetAsideCards.length > 0 && (
            <>
              <span aria-hidden="true" className="text-[#475569]">·</span>
              <span className="text-[#E9D5FF]">
                Set-Aside CN{' '}
                <span className="font-mono tabular-nums font-semibold">
                  {player.chroniteSetAsideCards.length}
                </span>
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
        <div
          className="flex flex-wrap items-center gap-1.5 py-1"
          aria-label={`${player.name} hidden hand (${player.hand.length} cards)`}
        >
          {player.hand.map((card, idx) => {
            const isPublicFace =
              Boolean(card.revealedInHand) ||
              Boolean(card.isMpCard) ||
              (card.faceState !== undefined && card.faceState !== 'NORMAL');
            if (isHiddenCard(card) || !isPublicFace) {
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
            const tokenInfo = resolveTokenFace({ card, ownerPlayer: player, cardCatalog });
            const thumbArt =
              tokenInfo.tileArtOverrideUrl ?? getCardArtUrl(tokenInfo.activeFaceCard);

            return (
              <div
                key={`hidden-pub-${idx}-${card.id}`}
                onMouseEnter={(e) => {
                  setHoveredHandIdx(idx);
                  handHover.onMouseEnter(e);
                }}
                onMouseLeave={() => {
                  setHoveredHandIdx((cur) => (cur === idx ? null : cur));
                  handHover.onMouseLeave();
                }}
                onPointerDown={handHover.onPointerDown}
              >
                {hoveredHandIdx === idx && (
                  <MatchCardHoverPortal
                    anchor={handHover.anchor}
                    card={tokenInfo.activeFaceCard}
                    otherSideCard={tokenInfo.otherSideCard}
                    otherSideLabel={tokenInfo.otherSideHeading}
                    activeSideLabel={
                      tokenInfo.isToken
                        ? `${tokenInfo.displayName} (Hand)`
                        : (tokenInfo.activeSideLabel ?? undefined)
                    }
                  />
                )}
                <button
                  type="button"
                  onClick={() => onSelectHandCard(playerId, isSelected ? null : idx)}
                  title={
                    theme.showMatchHoverCard
                      ? undefined
                      : `${tokenInfo.displayName}${
                          tokenInfo.otherSideCard ? ` (Other Side: ${tokenInfo.otherSideCard.name})` : ''
                        }`
                  }
                  className={`relative h-14 w-24 rounded overflow-hidden border bg-[#0F172A] px-1.5 py-1 flex flex-col justify-between text-left shadow-xs cursor-pointer ${
                    isSelected ? 'border-[#7DD3FC] ring-1 ring-[#38BDF8]/70' : 'border-[#38BDF8]'
                  }`}
                >
                  {thumbArt && (
                    <img
                      src={thumbArt}
                      alt=""
                      className="pointer-events-none absolute inset-0 h-full w-full object-cover opacity-25"
                    />
                  )}
                  <span className="relative text-[10px] font-semibold text-[#F8FAFC] leading-tight truncate">
                    {tokenInfo.displayName}
                  </span>
                  <span className="relative truncate font-mono text-[9px] text-[#7DD3FC]">
                    {tokenInfo.isToken && tokenInfo.otherSideCard
                      ? `↺ ${tokenInfo.otherSideCard.name}`
                      : `Revealed · ${card.cost || '0'}`}
                  </span>
                </button>
              </div>
            );
          })}
        </div>
      ) : (
        /* Single-Row Horizontal Hand Dock — keeps Opponent Board + Your Hand simultaneously visible on 1280x800+ laptops! */
        <div className="flex items-stretch gap-1.5 overflow-x-auto pb-1 pt-0.5">
          {player.hand.map((card, idx) => {
            if (isHiddenCard(card)) {
              return (
                <div
                  key={`dock-hidden-${idx}-${card.num || idx}`}
                  title="Hidden hand card"
                  className="relative overflow-hidden min-h-[78px] w-[132px] shrink-0 rounded-md border border-[#334155] bg-[#0F172A] flex items-center justify-center"
                >
                  <img
                    src={CARD_SLEEVE_ART}
                    alt="Hidden card"
                    className="h-14 w-10 rounded object-cover opacity-90"
                  />
                </div>
              );
            }

            const tokenInfo = resolveTokenFace({
              card,
              ownerPlayer: player,
              cardCatalog,
            });
            const isSelectedForPlay = selectedHandIndex === idx;
            const isSelectedMulligan = isMulliganTurn && mulliganSelected.includes(idx);
            const isSelectedDiscard = isDiscardPrompt && discardSelected.includes(idx);
            const promptCand = promptCandidatesByIndex?.get(idx) ?? null;
            const isPromptEligible = promptCand !== null;
            const isPromptPicked = Boolean(promptCand && selectedPromptIds.includes(promptCand.id));

            const isMp = tokenInfo.tokenKind === 'MP';
            const isVoid = tokenInfo.tokenKind === 'VOID';
            const isHandToken = tokenInfo.isToken;
            const repliable = !isHandToken && isCardRepliable(card);
            const scripted = !isHandToken && getCardScript(card.id) !== null;
            const effectiveSpd = getEffectiveSpdInState(match, tokenInfo.activeFaceCard, playerId);
            const activeFaction = tokenInfo.activeFaceCard.faction;
            const activeLoyalty = tokenInfo.activeFaceCard.loyaltyLevel;
            const accent = isMp
              ? '#9333EA'
              : isVoid
                ? '#475569'
                : (FACTION_COLORS[activeFaction] ?? '#64748B');

            const evaluatedHandAbilities =
              !isMp && !isVoid ? getHandCardActivations(match, playerId, card, cardCatalog) : [];
            const liveHandAbilities = evaluatedHandAbilities.filter((e) => e.activatableNow);
            const hasLiveHandFx =
              !isMulliganTurn && !isDiscardPrompt && !isPromptEligible && liveHandAbilities.length > 0;
            const linkedFutureCard =
              !isHandToken &&
              hasFactionAccess(player, 'Chronites', 2, undefined, match) &&
              cardHasFaction(card, 'Chronites') &&
              card.linkedCardId
                ? cardCatalog.get(card.linkedCardId) ?? null
                : null;
            const playableNow =
              !isMulliganTurn &&
              !isDiscardPrompt &&
              !isPromptEligible &&
              !isMp &&
              (isHandCardPlayableNow(match, playerId, card) ||
                (linkedFutureCard !== null &&
                  isHandCardPlayableNow(match, playerId, linkedFutureCard)));

            const dimmedInReplyWindow =
              isViewerReplyWindow && !playableNow && !hasLiveHandFx && !isPromptEligible;

            const baseKingdomLv =
              !isHandToken && card.faction === 'Kingdom' ? parseKingdomLevelCost(card.cost) : null;
            const effKingdomLv =
              baseKingdomLv !== null ? computeEffectiveKingdomLvCost(player, card) : null;
            const hasPayDiscount =
              baseKingdomLv !== null && effKingdomLv !== null && effKingdomLv < baseKingdomLv;

            const showQuickFlip = canQuickFlipAnyToMp && !isMp && !isVoid;

            const handleClick = () => {
              if (promptCand && onPromptCandidateClick) {
                onPromptCandidateClick(promptCand.id);
                return;
              }
              if (isMulliganTurn) {
                setMulliganSelected((prev) => toggleIndex(prev, idx));
                return;
              }
              if (discardPrompt) {
                setDiscardSelected((prev) => toggleIndex(prev, idx, discardPrompt.requiredCount));
                return;
              }
              if (match.stage === 'ACTIVE') {
                onSelectHandCard(playerId, isSelectedForPlay ? null : idx);
              }
            };

            let containerClass = dimmedInReplyWindow
              ? 'border-[#334155]/45 bg-[#0F172A]/45 opacity-45'
              : 'border-[#334155]/65 bg-[#0F172A]/65 opacity-85 hover:opacity-100';

            if (isPromptPicked) {
              containerClass =
                'border-[#D97706] bg-[#451A03]/75 ring-2 ring-[#F59E0B] shadow-[0_0_12px_rgba(245,158,11,0.4)]';
            } else if (isPromptEligible) {
              containerClass = isCostPrompt
                ? 'border-[#F59E0B] border-dashed bg-[#451A03]/45 hover:bg-[#451A03]/65 ring-1 ring-[#FBBF24]/60'
                : 'border-[#C084FC] bg-[#2E1065]/55 hover:border-[#E9D5FF] ring-1 ring-[#A855F7]/70';
            } else if (isSelectedMulligan || isSelectedDiscard) {
              containerClass = 'border-[#DC2626] bg-[#DC2626]/20 ring-1 ring-[#F87171]/60';
            } else if (isSelectedForPlay) {
              containerClass = isMp
                ? 'border-[#A855F7] bg-[#A855F7]/20 ring-1 ring-[#A855F7]/60 -translate-y-0.5'
                : 'border-[#D97706] bg-[#D97706]/15 ring-1 ring-[#F59E0B]/60 -translate-y-0.5';
            } else if (hasLiveHandFx) {
              containerClass =
                'border-[#A78BFA] bg-[#1E1B4B]/60 hover:border-[#C4B5FD] shadow-[0_0_12px_rgba(167,139,250,0.4)] ring-1 ring-[#A78BFA]/45 hover:-translate-y-0.5';
            } else if (isMp) {
              containerClass = 'border-[#7E22CE]/70 bg-[#2E1065]/40 hover:border-[#A855F7] hover:-translate-y-0.5';
            } else if (playableNow) {
              containerClass =
                'border-[#16A34A]/75 bg-[#0F172A] hover:border-[#4ADE80] shadow-[0_0_8px_rgba(22,163,74,0.22)] hover:-translate-y-0.5';
            } else if (isMulliganTurn || isDiscardPrompt) {
              containerClass = 'border-[#334155] bg-[#0F172A] hover:border-[#475569]';
            }

            const { artUrl: resolvedArtUrl, transform: handArtTransform } = resolveCardArtTransform(
              tokenInfo.activeFaceCard,
              artOverrides
            );
            const cardArtUrl = tokenInfo.tileArtOverrideUrl ?? resolvedArtUrl;

            const replyBlockReason = dimmedInReplyWindow
              ? !repliable
                ? 'Not (Re)'
                : effectiveSpd < match.replyChain.speedFloor
                  ? `SPD ${effectiveSpd} < ${match.replyChain.speedFloor}`
                  : 'Unpayable'
              : null;

            const canDragCard =
              Boolean(onHandDragStart) &&
              !isMulliganTurn &&
              !isDiscardPrompt &&
              !isPromptEligible &&
              match.stage === 'ACTIVE' &&
              (playableNow || isMp);

            return (
              <div
                key={`${card.id}-${idx}-${isMp ? 'mp' : card.faceState ?? 'face'}`}
                data-hand-index={idx}
                data-activatable={hasLiveHandFx ? 'true' : 'false'}
                data-playable={playableNow ? 'true' : 'false'}
                draggable={canDragCard}
                onDragStart={
                  canDragCard
                    ? (e) => {
                        setHoveredHandIdx(null);
                        handHover.onMouseLeave();
                        e.dataTransfer.effectAllowed = 'move';
                        e.dataTransfer.setData('text/plain', `hand:${playerId}:${idx}`);
                        onHandDragStart?.(playerId, idx);
                      }
                    : undefined
                }
                onDragEnd={
                  canDragCard
                    ? () => {
                        onHandDragEnd?.();
                      }
                    : undefined
                }
                onMouseEnter={(e) => {
                  if (isDraggingAny) return;
                  setHoveredHandIdx(idx);
                  handHover.onMouseEnter(e);
                }}
                onMouseLeave={() => {
                  setHoveredHandIdx((cur) => (cur === idx ? null : cur));
                  handHover.onMouseLeave();
                }}
                onPointerDown={handHover.onPointerDown}
                style={{ borderTopWidth: '2px', borderTopColor: accent }}
                className={`relative overflow-hidden min-w-[144px] max-w-[205px] flex-1 shrink-0 rounded-md border transition-all flex flex-col justify-between ${containerClass}`}
              >
                {!isDraggingAny && hoveredHandIdx === idx && (
                  <MatchCardHoverPortal
                    anchor={handHover.anchor}
                    card={tokenInfo.activeFaceCard}
                    liveStats={
                      !isHandToken
                        ? {
                            spd: effectiveSpd,
                            costLabel: hasPayDiscount ? `Cost: LV${effKingdomLv}` : undefined,
                            costColor: hasPayDiscount ? '#16A34A' : undefined,
                          }
                        : undefined
                    }
                    otherSideCard={tokenInfo.otherSideCard}
                    otherSideLabel={tokenInfo.otherSideHeading}
                    activeSideLabel={
                      isHandToken
                        ? `${tokenInfo.displayName} (Hand)`
                        : (tokenInfo.activeSideLabel ?? undefined)
                    }
                    caption={
                      replyBlockReason
                        ? `Cannot Reply: ${replyBlockReason}`
                        : tokenInfo.otherSideCard
                          ? `Other Side: ${tokenInfo.otherSideCard.name}`
                          : null
                    }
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
                    theme.showMatchHoverCard
                      ? undefined
                      : isHandToken
                        ? `${tokenInfo.displayName}${
                            tokenInfo.otherSideCard
                              ? ` (Other Side: ${tokenInfo.otherSideCard.name})`
                              : ''
                          }`
                        : card.effects
                          ? `${card.name}\n${card.effects}`
                          : card.name
                  }
                  aria-label={`${player.name} hand card ${idx + 1}: ${tokenInfo.displayName}${
                    tokenInfo.otherSideCard ? ` (${tokenInfo.otherSideCard.name})` : ''
                  }${!isHandToken ? ` (${card.cost || '0'})` : ''}${
                    hasLiveHandFx ? ' (Hand Effect Activatable)' : ''
                  }${playableNow ? ' (Playable)' : ''}${
                    isPromptEligible ? ' (Prompt Selectable)' : ''
                  }`}
                  className="relative z-10 w-full flex-1 px-2 py-1.5 text-left flex flex-col justify-between gap-1 cursor-pointer focus-visible:outline-offset-[-2px]"
                >
                  {isMp ? (
                    <>
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-start justify-between gap-1">
                          <p className="truncate text-xs font-semibold text-[#E9D5FF]">MP Card</p>
                          <span className="font-mono text-[10px] font-semibold text-[#C084FC] shrink-0">
                            1 MP
                          </span>
                        </div>
                        <p className="truncate font-mono text-[10px] text-[#A78BFA]">
                          SR L0 · MP
                        </p>
                        {tokenInfo.otherSideCard && (
                          <p className="truncate font-mono text-[10px] text-[#DDD6FE]/90 flex items-center gap-1">
                            <RotateCcw className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">{tokenInfo.otherSideCard.name}</span>
                          </p>
                        )}
                      </div>
                      <div className="flex items-center justify-between font-mono text-[10px] text-[#C4B5FD]">
                        <span>Attach / Spend</span>
                        <span>MP</span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex items-start justify-between gap-1">
                          <p className="truncate text-xs font-semibold text-[#F8FAFC]">
                            {tokenInfo.displayName}
                          </p>
                          <span
                            className={`font-mono text-[10px] shrink-0 ${
                              hasPayDiscount ? 'text-[#34D399] font-semibold' : 'text-[#D97706]'
                            }`}
                          >
                            {hasPayDiscount
                              ? `LV${baseKingdomLv}→${effKingdomLv}`
                              : tokenInfo.activeFaceCard.cost || '0'}
                          </span>
                        </div>
                        <p className="truncate font-mono text-[10px] text-[#94A3B8]">
                          <span>
                            {SHORT_FACTION_CODE[activeFaction]}
                            {activeLoyalty !== null ? ` L${activeLoyalty}` : ''}
                          </span>
                          {' · '}
                          {tokenInfo.displayType}
                          {!isHandToken && isCardUnique(card) && (
                            <span className="text-[#FDE68A]"> · Unique</span>
                          )}
                          {tokenInfo.activeFaceCard.region !== 'None'
                            ? ` · ${tokenInfo.activeFaceCard.region}`
                            : ''}
                          {!isHandToken && card.hasLiving ? ' · Living' : ''}
                          {repliable ? ' · (Re)' : ''}
                          {hasLiveHandFx ? (
                            <span className="text-[#DDD6FE] font-semibold"> · FX</span>
                          ) : scripted ? (
                            ' · FX'
                          ) : (
                            ''
                          )}
                        </p>
                        {isHandToken && tokenInfo.otherSideCard && (
                          <p className="truncate font-mono text-[10px] text-[#7DD3FC]/90 flex items-center gap-1">
                            <RotateCcw className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                            <span className="truncate">{tokenInfo.otherSideCard.name}</span>
                          </p>
                        )}
                      </div>

                      <div className="flex items-center justify-between font-mono text-[10px] tabular-nums text-[#CBD5E1]">
                        <span>
                          {tokenInfo.activeFaceCard.atk !== null ||
                          tokenInfo.activeFaceCard.hp !== null
                            ? `${tokenInfo.activeFaceCard.atk ?? '—'}/${
                                tokenInfo.activeFaceCard.hp ?? '—'
                              }`
                            : replyBlockReason
                              ? replyBlockReason
                              : tokenInfo.displayType}
                        </span>
                        <span className="shrink-0">
                          <span className="text-[#FBBF24]">S{effectiveSpd}</span>
                          {tokenInfo.activeFaceCard.dur !== null && (
                            <>
                              <span className="text-[#64748B]">·</span>
                              <span className="text-[#38BDF8]">
                                D{tokenInfo.activeFaceCard.dur}
                              </span>
                            </>
                          )}
                        </span>
                      </div>
                    </>
                  )}

                  {isPromptEligible && (
                    <div
                      className={`inline-flex w-full items-center justify-center gap-1 rounded border px-1.5 py-0.5 font-sans text-[10px] font-semibold ${
                        isPromptPicked
                          ? 'border-[#F59E0B] bg-[#D97706] text-[#0F172A]'
                          : isCostPrompt
                            ? 'border-[#F59E0B]/80 bg-[#D97706]/25 text-[#FDE68A]'
                            : 'border-[#C084FC]/80 bg-[#7C3AED]/35 text-[#F3E8FF]'
                      }`}
                    >
                      {isPromptPicked ? (
                        <>
                          <Check className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                          <span>Selected</span>
                        </>
                      ) : (
                        <>
                          <Crosshair className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                          <span>{isCostPrompt ? 'Click to Spend' : 'Click to Select'}</span>
                        </>
                      )}
                    </div>
                  )}

                  {(isSelectedMulligan || isSelectedDiscard) && (
                    <p className="text-[10px] font-semibold text-[#FCA5A5]">
                      {isSelectedMulligan ? 'Marked for Mulligan' : 'Marked for Discard'}
                    </p>
                  )}
                </button>

                {/* Compact Direct Hand Actions: Activatable (Hand) Abilities + Compact ->MP Action */}
                {!isMulliganTurn && !isDiscardPrompt && !isPromptEligible && (hasLiveHandFx || showQuickFlip) && (
                  <div className="relative z-10 border-t border-[#334155]/70 px-1.5 py-0.5 flex items-center gap-1 bg-[#0F172A]/85 rounded-b-md">
                    {liveHandAbilities.map(({ ability }) => (
                      <button
                        key={ability.abilityId}
                        type="button"
                        title={ability.label}
                        aria-label={`Activate ${card.name} from hand: ${ability.label}`}
                        onClick={() => onActivateHandAbility(playerId, idx, ability.abilityId)}
                        className="flex-1 min-w-0 inline-flex items-center gap-1 rounded bg-[#7C3AED] hover:bg-[#8B5CF6] px-1.5 py-0.5 text-[10px] font-semibold text-white transition-colors cursor-pointer text-left"
                      >
                        <Sparkles className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">{formatCompactAbilityLabel(ability.label)}</span>
                      </button>
                    ))}
                    {showQuickFlip && (
                      <button
                        type="button"
                        title={`Flip ${card.name} facedown into 1 Hand MP`}
                        aria-label={`Flip ${card.name} to Facedown MP`}
                        onClick={() => onConvertHandToMp(playerId, idx)}
                        className={`${
                          hasLiveHandFx ? 'shrink-0' : 'ml-auto'
                        } inline-flex items-center justify-center gap-0.5 rounded border border-[#A855F7]/70 bg-[#A855F7]/15 hover:bg-[#A855F7]/30 px-1.5 py-0.5 text-[10px] font-medium text-[#E9D5FF] transition-colors cursor-pointer whitespace-nowrap`}
                      >
                        <Zap className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                        <span>→MP</span>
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
