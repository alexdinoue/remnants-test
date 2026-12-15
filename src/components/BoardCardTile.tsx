import { useState } from 'react';
import { ArrowUp, BatteryCharging, Check, Crosshair, Flame, RotateCcw, Shield, Sparkles, Swords, Zap } from 'lucide-react';
import { getCardScript } from '../engine/effects';
import { hasFactionAccess } from '../engine/factionAccess';
import {
  FACTION_COLORS,
  cardHasFaction,
  getHandMpCardsCount,
  isCardUnique,
} from '../engine/factions';
import {
  canExhaustCrowdMemberNow,
  canReturnSidelinedNow,
  canTransferMachinePowerNow,
  formatCompactAbilityLabel,
  getBoardCardActivations,
  getBoardCardAttackReadiness,
} from '../engine/harnessHelpers';
import {
  getAttackLegality,
  getShelterProvider,
  isBoardCardInactive,
  isSlotLocked,
} from '../engine/reducer';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  FactionId,
  MatchState,
  PlayerId,
} from '../engine/types';
import { resolveCardArtTransform, useCardVisualConfig } from './cardVisualConfig';
import {
  MatchCardHoverPortal,
  useMatchCardHover,
} from './MatchCardHoverPreview';
import type {
  BoardInstanceVisualPulse,
  DestroyedSlotGhost,
  FloatingBadgeTone,
  TriggeredBoardInstancePulse,
} from './matchVisualFeedback';
import { RemnantsCard } from './RemnantsCard';
import { computeBoardCardStatDiff, type HpVisualTone, type StatDeltaTone } from './statDiff';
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

function statSvgHex(tone: StatDeltaTone): string {
  if (tone === 'buff') return '#4ADE80';
  if (tone === 'debuff') return '#FB7185';
  return '#FFFFFF';
}

function hpSvgHex(tone: HpVisualTone): string {
  if (tone === 'buff') return '#4ADE80';
  if (tone === 'damaged-buffed') return '#FBBF24';
  if (tone === 'debuff') return '#FB7185';
  return '#FFFFFF';
}

function statValueColorClass(tone: StatDeltaTone): string {
  if (tone === 'buff') return 'text-[#4ADE80] font-semibold';
  if (tone === 'debuff') return 'text-[#FB7185] font-semibold';
  return 'text-[#CBD5E1]';
}

function hpValueColorClass(tone: HpVisualTone): string {
  if (tone === 'buff') return 'text-[#4ADE80] font-semibold';
  if (tone === 'damaged-buffed') return 'text-[#FBBF24] font-semibold';
  if (tone === 'debuff') return 'text-[#FB7185] font-semibold';
  return 'text-[#CBD5E1]';
}

function spdStatColorClass(tone: StatDeltaTone): string {
  if (tone === 'buff') return 'text-[#4ADE80] font-semibold';
  if (tone === 'debuff') return 'text-[#FB7185] font-semibold';
  return 'text-[#FBBF24]';
}

function durStatColorClass(tone: StatDeltaTone): string {
  if (tone === 'buff') return 'text-[#4ADE80] font-semibold';
  if (tone === 'debuff') return 'text-[#FB7185] font-semibold';
  return 'text-[#38BDF8]';
}

function floatingBadgeClass(tone: FloatingBadgeTone): string {
  switch (tone) {
    case 'damage':
    case 'destroy':
      return 'border-[#FCA5A5] bg-[#DC2626] text-white shadow-[0_2px_10px_rgba(220,38,38,0.6)]';
    case 'heal':
    case 'buff':
      return 'border-[#86EFAC] bg-[#15803D] text-white shadow-[0_2px_10px_rgba(22,163,74,0.55)]';
    case 'mp':
      return 'border-[#D8B4FE] bg-[#7E22CE] text-white shadow-[0_2px_10px_rgba(126,34,206,0.55)]';
    case 'shelter':
      return 'border-[#7DD3FC] bg-[#0369A1] text-white shadow-[0_2px_10px_rgba(2,132,199,0.55)]';
    case 'resource':
      return 'border-[#FDE68A] bg-[#B45309] text-white shadow-[0_2px_10px_rgba(217,119,6,0.55)]';
  }
}

export interface PromptTargetVisualState {
  eligible: boolean;
  selectedCount: number;
  totalCharges: number;
  isCost: boolean;
}

interface BoardCardTileProps {
  match: MatchState;
  playerId: PlayerId;
  row: BoardRow;
  rowLabel: string;
  slotIndex: number;
  inst: BoardCardInstance | null;
  actingPlayerId: PlayerId;
  attackingInstId: string | null;
  selectedBoardInstId: string | null;
  isPlaceableTarget: boolean;
  isAttachMpTarget: boolean;
  isNonSlot?: boolean;
  compactCrowd?: boolean;
  interactive?: boolean;
  promptTarget?: PromptTargetVisualState | null;
  isStackSpotlightTarget?: boolean;
  visualPulse?: BoardInstanceVisualPulse | null;
  triggerPulse?: TriggeredBoardInstancePulse | null;
  destroyedGhost?: DestroyedSlotGhost | null;
  pendingIncomingPlay?: {
    stackItemId: string;
    card: CardDefinition;
    spd: number;
    actor: PlayerId;
  } | null;
  onPromptTargetClick?: () => void;
  onHoverShelterRelation?: (ids: string[] | null) => void;
  isShelterHighlighted?: boolean;
  isDraggingAny?: boolean;
  onAttackerDragStart?: (instanceId: string) => void;
  onAttackerDragEnd?: () => void;
  onDropAction?: () => void;
  onHoverAttackTarget?: (instanceId: string | null) => void;
  onSlotClick: (
    owner: PlayerId,
    row: BoardRow,
    slotIndex: number,
    existing: BoardCardInstance | null
  ) => void;
  onActivateBoardAbility: (player: PlayerId, instanceId: string, abilityId: string) => void;
  onToggleAttackMode: (instanceId: string) => void;
  onOpenAttachMpPrompt: (player: PlayerId, targetInstanceId: string) => void;
  onExhaustCrowdMember: (player: PlayerId, instanceId: string, resource: 'CHEER' | 'BOO') => void;
  onReturnSidelinedToFront: (player: PlayerId, instanceId: string) => void;
  onTransferMachinePower: (
    player: PlayerId,
    fromInstanceId: string | 'POOL',
    toInstanceId: string | 'POOL',
    amount: number
  ) => void;
}

export function BoardCardTile({
  match,
  playerId,
  row,
  rowLabel,
  slotIndex,
  inst,
  actingPlayerId,
  attackingInstId,
  selectedBoardInstId,
  isPlaceableTarget,
  isAttachMpTarget,
  isNonSlot,
  compactCrowd = false,
  interactive = true,
  promptTarget = null,
  isStackSpotlightTarget = false,
  visualPulse = null,
  triggerPulse = null,
  destroyedGhost = null,
  pendingIncomingPlay = null,
  onPromptTargetClick,
  onHoverShelterRelation,
  isShelterHighlighted = false,
  isDraggingAny = false,
  onAttackerDragStart,
  onAttackerDragEnd,
  onDropAction,
  onHoverAttackTarget,
  onSlotClick,
  onActivateBoardAbility,
  onToggleAttackMode,
  onOpenAttachMpPrompt,
  onExhaustCrowdMember,
  onReturnSidelinedToFront,
  onTransferMachinePower,
}: BoardCardTileProps) {
  const player = match.players[playerId];
  const slotLocked = isSlotLocked(match, playerId, row, slotIndex);
  const { theme, artOverrides } = useCardVisualConfig();
  const useFullCardFace = theme.boardCardMode === 'full' && !isNonSlot && !compactCrowd;
  const hover = useMatchCardHover(Boolean(inst || pendingIncomingPlay));
  const [isDragOver, setIsDragOver] = useState(false);
  const slotKey = `${playerId}:${row}:${slotIndex}`;

  if (!inst) {
    const isPromptSlot = Boolean(promptTarget?.eligible);
    const isPromptSlotPicked = Boolean(promptTarget && promptTarget.selectedCount > 0);
    const canDropEmptySlot = Boolean(onDropAction) && isPlaceableTarget && !isPromptSlot;
    const incomingFace = pendingIncomingPlay
      ? resolveTokenFace({
          card: pendingIncomingPlay.card,
          ownerPlayer: match.players[pendingIncomingPlay.actor],
        })
      : null;

    return (
      <button
        type="button"
        data-slot-key={slotKey}
        data-pending-play-id={pendingIncomingPlay?.stackItemId}
        onMouseEnter={(e) => {
          if (pendingIncomingPlay && !isDraggingAny) {
            hover.onMouseEnter(e);
          }
        }}
        onMouseLeave={() => {
          if (pendingIncomingPlay) {
            hover.onMouseLeave();
          }
        }}
        onPointerDown={pendingIncomingPlay ? hover.onPointerDown : undefined}
        onDragOver={
          canDropEmptySlot
            ? (e) => {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (!isDragOver) setIsDragOver(true);
              }
            : undefined
        }
        onDragLeave={
          canDropEmptySlot
            ? () => {
                setIsDragOver(false);
              }
            : undefined
        }
        onDrop={
          canDropEmptySlot
            ? (e) => {
                e.preventDefault();
                setIsDragOver(false);
                onDropAction?.();
              }
            : undefined
        }
        onClick={() => {
          if (isPromptSlot && onPromptTargetClick) {
            onPromptTargetClick();
            return;
          }
          onSlotClick(playerId, row, slotIndex, null);
        }}
        aria-label={`${player.name} ${rowLabel} Slot ${slotIndex + 1} — ${
          incomingFace
            ? `Incoming Play: ${incomingFace.displayName} (SPD ${pendingIncomingPlay!.spd})`
            : 'Empty'
        }${slotLocked ? ' (Locked)' : ''}${isPromptSlot ? ' (Selectable Slot)' : ''}`}
        className={`relative ${
          useFullCardFace ? 'min-h-[104px]' : 'min-h-[72px]'
        } rounded-md border p-2 text-left transition-all flex flex-col justify-between cursor-pointer ${
          isPromptSlotPicked
            ? 'border-[#D97706] bg-[#D97706]/25 ring-2 ring-[#F59E0B]/70'
            : isPromptSlot
              ? 'border-[#38BDF8] border-dashed bg-[#0284C7]/18 hover:bg-[#0284C7]/28 shadow-[0_0_12px_rgba(56,189,248,0.3)]'
              : pendingIncomingPlay
                ? 'border-[#C084FC] border-dashed bg-[#2E1065]/45 ring-1 ring-[#A855F7]/65 shadow-[0_0_14px_rgba(192,132,252,0.38)]'
                : slotLocked
                  ? 'border-[#F43F5E]/70 bg-[#4C0519]/30 hover:border-[#FB7185]'
                  : isPlaceableTarget
                    ? isDragOver
                      ? 'border-[#4ADE80] bg-[#16A34A]/32 ring-2 ring-[#4ADE80] shadow-[0_0_16px_rgba(74,222,128,0.5)]'
                      : 'border-[#16A34A] border-dashed bg-[#16A34A]/14 hover:bg-[#16A34A]/24 shadow-[0_0_12px_rgba(22,163,74,0.28)]'
                    : destroyedGhost
                      ? 'border-[#EF4444]/60 bg-[#450A0A]/35'
                      : 'border-[#334155]/55 bg-[#0F172A]/40 hover:border-[#475569]'
        }`}
      >
        {incomingFace && pendingIncomingPlay && (
          <MatchCardHoverPortal
            anchor={isDraggingAny ? null : hover.anchor}
            card={incomingFace.activeFaceCard}
            otherSideCard={incomingFace.otherSideCard}
            otherSideLabel={incomingFace.otherSideHeading}
            activeSideLabel={incomingFace.activeSideLabel ?? 'Incoming Play'}
            caption={`On Floor · SPD ${pendingIncomingPlay.spd} (Awaiting Replies)`}
          />
        )}

        {incomingFace && pendingIncomingPlay ? (
          useFullCardFace ? (
            <div className="mx-auto flex w-full max-w-[144px] flex-col items-center gap-1">
              <span className="inline-flex items-center gap-1 rounded border border-[#D8B4FE]/80 bg-[#3B0764]/90 px-1.5 py-0.5 font-mono text-[9px] font-bold uppercase tracking-wide text-[#F3E8FF]">
                Incoming · SPD {pendingIncomingPlay.spd}
              </span>
              <div className="w-full opacity-75">
                <RemnantsCard card={incomingFace.activeFaceCard} />
              </div>
            </div>
          ) : (
            <div className="flex h-full flex-col justify-between gap-1">
              <div className="flex items-center justify-between gap-1">
                <span className="truncate text-xs font-semibold text-[#F3E8FF]">
                  {incomingFace.displayName}
                </span>
                <span className="shrink-0 rounded border border-[#D8B4FE]/70 bg-[#3B0764]/80 px-1 py-px font-mono text-[9px] font-bold text-[#FDE68A]">
                  SPD {pendingIncomingPlay.spd}
                </span>
              </div>
              <span className="truncate font-mono text-[10px] text-[#D8B4FE]">
                Incoming Play · {incomingFace.displayType} (Replies Open)
              </span>
            </div>
          )
        ) : (
          <div className="flex h-full flex-col justify-between text-[11px] text-[#64748B]">
            <span className="font-mono tabular-nums text-[10px]">
              Slot {slotIndex + 1}
              {slotLocked ? ' · LOCK' : ''}
            </span>
            {isPromptSlot ? (
              <span className="font-semibold text-[#BAE6FD]">
                {isPromptSlotPicked ? 'Selected ✓' : 'Select Slot'}
              </span>
            ) : destroyedGhost ? (
              <span className="truncate font-mono text-[10px] font-semibold text-[#FCA5A5]">
                {destroyedGhost.fate === 'OBLITERATED' ? '✦ Obliterated: ' : '✕ Destroyed: '}
                {destroyedGhost.displayName}
              </span>
            ) : slotLocked ? (
              <span className="font-mono text-[10px] text-[#FB7185]">Locked</span>
            ) : isPlaceableTarget ? (
              <span className="font-semibold text-[#86EFAC]">+ Place Here</span>
            ) : null}
          </div>
        )}
      </button>
    );
  }

  const controllerId = inst.controller;
  const controllerPlayer = match.players[controllerId];
  const ownerPlayer = match.players[inst.owner] ?? controllerPlayer;

  const attackTargetCheck = attackingInstId
    ? getAttackLegality(match, actingPlayerId, attackingInstId, controllerId, inst.instanceId)
    : null;

  const isSelected = inst.instanceId === selectedBoardInstId;
  const isAttackingThis = inst.instanceId === attackingInstId;

  const statDiff = computeBoardCardStatDiff(match, controllerId, inst);
  const effAtk = statDiff.atk.current;
  const effHp = statDiff.hp.current;
  const inactive = isBoardCardInactive(inst);
  const shelterProvider = getShelterProvider(match, controllerId, inst.instanceId);

  const evaluatedAbilities = interactive ? getBoardCardActivations(match, controllerId, inst) : [];
  const liveAbilities = interactive ? evaluatedAbilities.filter((e) => e.activatableNow) : [];
  const hasActivatableEffect = liveAbilities.length > 0;

  const attackReadiness = interactive
    ? getBoardCardAttackReadiness(match, controllerId, inst)
    : { canAttackNow: false, blockReason: null };
  const canAttackNow = interactive && attackReadiness.canAttackNow && !attackingInstId;

  const tokenInfo = resolveTokenFace({
    card: inst.card,
    inst,
    ownerPlayer,
  });
  const cardTypeLabel = tokenInfo.displayType;
  const cardIsUnique = !tokenInfo.isToken && isCardUnique(inst.card);
  const activeFaction = tokenInfo.activeFaceCard.faction;
  const activeLoyalty = tokenInfo.activeFaceCard.loyaltyLevel;
  const factionShort = `${SHORT_FACTION_CODE[activeFaction]}${
    activeLoyalty !== null ? ` L${activeLoyalty}` : ''
  }`;

  const canCrowdExhaust = interactive && canExhaustCrowdMemberNow(match, controllerId, inst);
  const canReturnSidelined = interactive && canReturnSidelinedNow(match, controllerId, inst);
  const storeInfo = canTransferMachinePowerNow(match, controllerId, inst);

  const canQuickAttachMp =
    interactive &&
    match.stage === 'ACTIVE' &&
    !match.replyChain.active &&
    match.pendingPrompt === null &&
    !tokenInfo.isToken &&
    hasFactionAccess(controllerPlayer, 'Sorcerers', 0, undefined, match) &&
    (match.mode === 'SANDBOX' ||
      (match.activePlayer === controllerId && (match.phase === 'G' || match.phase === 'R'))) &&
    cardHasFaction(inst.card, 'Sorcerers') &&
    getHandMpCardsCount(controllerPlayer) > 0 &&
    (match.mode === 'SANDBOX' || inst.attachedMp.length === 0);

  const isPromptEligible = Boolean(promptTarget?.eligible);
  const isPromptPicked = Boolean(promptTarget && promptTarget.selectedCount > 0);

  const showDirectActions =
    interactive &&
    !isPromptEligible &&
    !attackingInstId &&
    !isAttachMpTarget &&
    (liveAbilities.length > 0 ||
      canAttackNow ||
      isAttackingThis ||
      canQuickAttachMp ||
      canCrowdExhaust ||
      canReturnSidelined ||
      storeInfo.canStore ||
      storeInfo.canWithdraw);

  let frameClass = inactive
    ? 'border-[#475569] bg-[#0F172A]/70 opacity-85 hover:border-[#64748B]'
    : 'border-[#334155] bg-[#0F172A] hover:border-[#475569]';

  if (isPromptPicked) {
    frameClass = 'border-[#D97706] bg-[#451A03]/70 ring-2 ring-[#F59E0B] shadow-[0_0_14px_rgba(245,158,11,0.45)]';
  } else if (isPromptEligible) {
    frameClass = promptTarget?.isCost
      ? 'border-[#F59E0B] border-dashed bg-[#451A03]/45 hover:bg-[#451A03]/65 ring-1 ring-[#FBBF24]/60 shadow-[0_0_14px_rgba(245,158,11,0.38)]'
      : 'border-[#C084FC] bg-[#2E1065]/55 hover:border-[#E9D5FF] ring-2 ring-[#A855F7]/70 shadow-[0_0_16px_rgba(168,85,247,0.48)]';
  } else if (isSelected || isAttackingThis) {
    frameClass = 'border-[#D97706] bg-[#263347] ring-1 ring-[#F59E0B]/60';
  } else if (isShelterHighlighted) {
    frameClass = 'border-[#38BDF8] bg-[#0C4A6E]/55 ring-2 ring-[#38BDF8]/70 shadow-[0_0_14px_rgba(56,189,248,0.4)]';
  } else if (triggerPulse) {
    frameClass =
      'border-[#F0ABFC] bg-[#4A044E]/45 ring-2 ring-[#E879F9] shadow-[0_0_20px_rgba(232,121,249,0.62)]';
  } else if (isStackSpotlightTarget) {
    frameClass = 'border-[#F43F5E] bg-[#4C0519]/50 ring-2 ring-[#FB7185]/70 shadow-[0_0_14px_rgba(244,63,94,0.4)]';
  } else if (slotLocked) {
    frameClass = 'border-[#F43F5E]/70 bg-[#4C0519]/30 hover:border-[#FB7185]';
  } else if (isAttachMpTarget) {
    frameClass =
      'border-[#A855F7] border-dashed bg-[#A855F7]/15 hover:bg-[#A855F7]/25 shadow-[0_0_12px_rgba(168,85,247,0.35)]';
  } else if (attackTargetCheck?.legal) {
    frameClass =
      'border-[#DC2626] bg-[#DC2626]/15 hover:bg-[#DC2626]/25 shadow-[0_0_12px_rgba(220,38,38,0.35)]';
  } else if (hasActivatableEffect) {
    frameClass =
      'border-[#A78BFA] bg-[#1E1B4B]/55 hover:border-[#C4B5FD] shadow-[0_0_14px_rgba(167,139,250,0.42)] ring-1 ring-[#A78BFA]/45';
  } else if (canCrowdExhaust) {
    frameClass =
      'border-[#EA580C]/85 bg-[#2A1407]/60 hover:border-[#FB923C] shadow-[0_0_12px_rgba(234,88,12,0.32)]';
  } else if (canAttackNow) {
    frameClass =
      'border-[#F59E0B]/85 bg-[#261B0A]/55 hover:border-[#FBBF24] shadow-[0_0_12px_rgba(245,158,11,0.28)]';
  }

  const pulseAnimClass = triggerPulse
    ? 'animate-remnants-trigger-spotlight'
    : visualPulse?.flash === 'damage'
      ? 'animate-remnants-impact-damage'
      : visualPulse
        ? 'animate-remnants-impact-positive'
        : '';

  const { artUrl: resolvedArtUrl, transform: artTransform } = resolveCardArtTransform(
    tokenInfo.activeFaceCard,
    artOverrides
  );
  const artUrl = tokenInfo.tileArtOverrideUrl ?? resolvedArtUrl;

  const noHpFrontNoBlock =
    !inactive && row === 'front' && statDiff.hp.current === null && !tokenInfo.isToken;
  const hoverCaption = inactive
    ? 'Inactive: occupies slot & targetable/attackable; effects off & does not block Front'
    : noHpFrontNoBlock
      ? 'No HP: cannot be attacked in combat & does not block Front'
      : statDiff.tooltipSummary || null;

  const tileTitleLines: string[] = [
    `${tokenInfo.displayName}${
      tokenInfo.otherSideCard ? ` (Other Side: ${tokenInfo.otherSideCard.name})` : ''
    }`,
  ];
  if (inactive) {
    tileTitleLines.push(
      'Inactive: occupies slot & can be targeted/attacked, but card effects are off and cannot attack or block Front'
    );
  } else if (noHpFrontNoBlock) {
    tileTitleLines.push('No HP: cannot be targeted in combat and does not block Front attacks');
  }
  if (statDiff.tooltipSummary) {
    tileTitleLines.push(statDiff.tooltipSummary);
  }
  if (tokenInfo.displayEffects) {
    tileTitleLines.push(tokenInfo.displayEffects);
  }
  const tileTitle = tileTitleLines.join('\n');

  const hpTileDeltaTag = statDiff.hp.compactDelta
    ? `(${statDiff.hp.compactDelta})`
    : statDiff.hp.isDamaged
      ? `(↓${statDiff.hp.damage})`
      : '';

  const relatedShelterIds = shelterProvider
    ? [shelterProvider.instanceId, inst.instanceId]
    : inst.shelteredIds.length > 0
      ? [inst.instanceId, ...inst.shelteredIds]
      : null;

  const canDragAttacker =
    Boolean(onAttackerDragStart) &&
    interactive &&
    (canAttackNow || isAttackingThis) &&
    !isPromptEligible &&
    !isAttachMpTarget;

  const canDropOccupiedTile =
    Boolean(onDropAction) &&
    !isPromptEligible &&
    (isAttachMpTarget || Boolean(attackTargetCheck?.legal));

  const dragOverRingClass =
    isDragOver && canDropOccupiedTile
      ? isAttachMpTarget
        ? 'ring-2 ring-[#C084FC] bg-[#581C87]/55'
        : 'ring-2 ring-[#F87171] bg-[#7F1D1D]/55'
      : '';

  return (
    <div
      data-board-inst-id={inst.instanceId}
      data-slot-key={slotKey}
      data-activatable={hasActivatableEffect ? 'true' : 'false'}
      data-can-attack={canAttackNow ? 'true' : 'false'}
      draggable={canDragAttacker}
      onDragStart={
        canDragAttacker
          ? (e) => {
              hover.onMouseLeave();
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', `atk:${inst.instanceId}`);
              onAttackerDragStart?.(inst.instanceId);
            }
          : undefined
      }
      onDragEnd={
        canDragAttacker
          ? () => {
              onAttackerDragEnd?.();
            }
          : undefined
      }
      onDragOver={
        canDropOccupiedTile
          ? (e) => {
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (!isDragOver) setIsDragOver(true);
              if (attackTargetCheck?.legal && onHoverAttackTarget) {
                onHoverAttackTarget(inst.instanceId);
              }
            }
          : undefined
      }
      onDragLeave={
        canDropOccupiedTile
          ? () => {
              setIsDragOver(false);
              if (attackTargetCheck?.legal && onHoverAttackTarget) {
                onHoverAttackTarget(null);
              }
            }
          : undefined
      }
      onDrop={
        canDropOccupiedTile
          ? (e) => {
              e.preventDefault();
              setIsDragOver(false);
              onHoverAttackTarget?.(null);
              onDropAction?.();
            }
          : undefined
      }
      onMouseEnter={(e) => {
        if (!isDraggingAny) {
          hover.onMouseEnter(e);
        }
        if (relatedShelterIds && onHoverShelterRelation) {
          onHoverShelterRelation(relatedShelterIds);
        }
        if (attackTargetCheck?.legal && onHoverAttackTarget) {
          onHoverAttackTarget(inst.instanceId);
        }
      }}
      onMouseLeave={() => {
        hover.onMouseLeave();
        if (relatedShelterIds && onHoverShelterRelation) {
          onHoverShelterRelation(null);
        }
        if (onHoverAttackTarget) {
          onHoverAttackTarget(null);
        }
      }}
      onPointerDown={hover.onPointerDown}
      className={`relative ${
        triggerPulse ? 'overflow-visible' : 'overflow-hidden'
      } ${
        useFullCardFace
          ? 'p-1'
          : compactCrowd
            ? 'min-h-[64px]'
            : 'min-h-[82px]'
      } rounded-md border transition-all flex flex-col justify-between ${frameClass} ${dragOverRingClass} ${pulseAnimClass}`}
    >
      <MatchCardHoverPortal
        anchor={isDraggingAny ? null : hover.anchor}
        card={tokenInfo.activeFaceCard}
        liveStats={{
          atk: effAtk,
          hp: effHp,
          spd: statDiff.spd.current,
          dur: statDiff.dur.current,
          atkColor: statSvgHex(statDiff.atk.tone),
          hpColor: hpSvgHex(statDiff.hp.visualTone),
          spdColor: statSvgHex(statDiff.spd.tone),
          durColor: statSvgHex(statDiff.dur.tone),
        }}
        otherSideCard={tokenInfo.otherSideCard}
        otherSideLabel={tokenInfo.otherSideHeading}
        activeSideLabel={
          tokenInfo.isToken
            ? `${tokenInfo.displayName} (Active Token)`
            : (tokenInfo.activeSideLabel ?? 'Active Face')
        }
        caption={hoverCaption}
      />

      {/* Obvious Effect Trigger Callout Badge (top-center, never covers left/right stat rails) */}
      {triggerPulse && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-2.5 left-1/2 -translate-x-1/2 z-30"
        >
          <span className="animate-remnants-float-badge inline-flex items-center gap-1 rounded-full border border-[#FDE68A] bg-gradient-to-r from-[#701A75] via-[#A21CAF] to-[#B45309] px-2 py-0.5 font-mono text-[10px] font-extrabold tracking-wide text-[#FEF3C7] shadow-[0_2px_12px_rgba(232,121,249,0.8)] whitespace-nowrap">
            {triggerPulse.label}
          </span>
        </div>
      )}

      {/* Floating non-obscuring state-diff delta badges (top-right corner above header) */}
      {visualPulse && visualPulse.badges.length > 0 && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute top-1 right-1 z-20 flex flex-wrap justify-end gap-1"
        >
          {visualPulse.badges.map((b, idx) => (
            <span
              key={`${b.text}-${idx}`}
              className={`animate-remnants-float-badge rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none ${floatingBadgeClass(
                b.tone
              )}`}
            >
              {b.text}
            </span>
          ))}
        </div>
      )}

      {!useFullCardFace && artUrl && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden rounded-md">
          <img
            src={artUrl}
            alt=""
            loading="lazy"
            style={{
              objectPosition: `50% ${artTransform.boardFocalY}%`,
              transform: `scale(${Math.max(1.06, artTransform.zoom)})`,
            }}
            className={`h-full w-full object-cover transition-all ${
              inactive
                ? 'opacity-15 grayscale'
                : inst.exhausted
                  ? 'opacity-20 saturate-50'
                  : 'opacity-30'
            }`}
          />
          <div className="absolute inset-0 bg-gradient-to-b from-[#0F172A]/82 via-[#0F172A]/68 to-[#0F172A]/92" />
        </div>
      )}

      {/* Main clickable card surface (inspect / target / attach / prompt target) */}
      <button
        type="button"
        onClick={() => {
          if (isPromptEligible && onPromptTargetClick) {
            onPromptTargetClick();
            return;
          }
          onSlotClick(playerId, row, slotIndex, inst);
        }}
        aria-label={`${player.name} ${rowLabel} ${isNonSlot ? 'Non-Slot' : `Slot ${slotIndex + 1}`} — ${tokenInfo.displayName}${
          tokenInfo.otherSideCard ? ` (Other Side: ${tokenInfo.otherSideCard.name})` : ''
        }${hasActivatableEffect ? ' (Effect Activatable)' : ''}${
          canCrowdExhaust ? ' (Crowd Member Ready)' : ''
        }${canAttackNow ? ' (Ready to Attack)' : ''}${
          inactive
            ? row === 'front'
              ? ' (Inactive — No Block)'
              : ' (Inactive)'
            : noHpFrontNoBlock
              ? ' (No Block)'
              : ''
        }${slotLocked ? ' (Locked)' : ''}${isPromptEligible ? ' (Prompt Target)' : ''}`}
        title={theme.showMatchHoverCard ? undefined : tileTitle}
        className={`relative z-10 w-full flex-1 ${
          useFullCardFace ? 'p-0.5' : compactCrowd ? 'px-2 py-1' : 'p-2'
        } text-left flex flex-col justify-between gap-0.5 cursor-pointer focus-visible:outline-offset-[-2px]`}
      >
        {useFullCardFace ? (
          <div className="mx-auto flex w-full max-w-[148px] xl:max-w-[160px] flex-col gap-1">
            <div
              className={`w-full transition-all ${
                inactive
                  ? 'opacity-65 grayscale'
                  : inst.exhausted
                    ? 'opacity-80 saturate-75'
                    : ''
              }`}
            >
              <RemnantsCard
                card={tokenInfo.activeFaceCard}
                liveStats={{
                  atk: effAtk,
                  hp: effHp,
                  spd: statDiff.spd.current,
                  dur: statDiff.dur.current,
                  atkColor: statSvgHex(statDiff.atk.tone),
                  hpColor: hpSvgHex(statDiff.hp.visualTone),
                  spdColor: statSvgHex(statDiff.spd.tone),
                  durColor: statSvgHex(statDiff.dur.tone),
                }}
              />
            </div>

            {/* Slim non-obscuring status footer below the 5:7 card frame */}
            <div className="flex flex-wrap items-center justify-between gap-1 px-0.5 font-mono text-[9px] text-[#CBD5E1]">
              <span className="truncate">
                {inactive ? (
                  <span className="text-[#FDE68A]">Inactive</span>
                ) : inst.exhausted ? (
                  <span className="text-[#94A3B8]">Exhausted</span>
                ) : (
                  <span className="text-[#4ADE80]">Ready</span>
                )}
                {cardIsUnique && <span className="text-[#FDE68A]"> · Unique</span>}
                {tokenInfo.isToken && tokenInfo.otherSideCard
                  ? ` · ↺ ${tokenInfo.otherSideCard.name}`
                  : ''}
                {!tokenInfo.isToken && inst.card.linkedCardId ? ` · ↔` : ''}
              </span>
              <span className="inline-flex items-center gap-1 shrink-0">
                {inst.attachedMp.length > 0 && (
                  <span className="text-[#E9D5FF]">MP×{inst.attachedMp.length}</span>
                )}
                {shelterProvider && <span className="text-[#7DD3FC]">Shld</span>}
                {(inst.absorbedCards?.length ?? 0) > 0 && (
                  <span className="text-[#D8B4FE]">Abs:{inst.absorbedCards!.length}</span>
                )}
                {storeInfo.capacity > 0 && (
                  <span className="text-[#5EEAD4]">
                    P:{storeInfo.stored}/{storeInfo.capacity}
                  </span>
                )}
                {(slotLocked || inst.lockedUntilStartOfPlayer) && (
                  <span className="text-[#FB7185]">Lock</span>
                )}
              </span>
            </div>

            {isPromptEligible && (
              <div
                className={`inline-flex w-full items-center justify-center gap-1 rounded border px-1.5 py-0.5 text-center font-sans text-[10px] font-semibold ${
                  isPromptPicked
                    ? 'border-[#F59E0B] bg-[#D97706] text-[#0F172A]'
                    : promptTarget?.isCost
                      ? 'border-[#F59E0B]/80 bg-[#D97706]/25 text-[#FDE68A]'
                      : 'border-[#C084FC]/80 bg-[#7C3AED]/35 text-[#F3E8FF]'
                }`}
              >
                {isPromptPicked ? (
                  <>
                    <Check className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                    <span>
                      {promptTarget && promptTarget.totalCharges > 1
                        ? `Selected (${promptTarget.selectedCount}/${promptTarget.totalCharges})`
                        : 'Selected'}
                    </span>
                  </>
                ) : (
                  <>
                    <Crosshair className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                    <span>{promptTarget?.isCost ? 'Click to Spend' : 'Click to Target'}</span>
                  </>
                )}
              </div>
            )}

            {!isPromptEligible && isAttachMpTarget && (
              <div className="rounded border border-[#C084FC]/70 bg-[#9333EA]/30 px-1.5 py-0.5 text-center font-sans text-[10px] font-semibold text-[#F3E8FF]">
                Attach MP
              </div>
            )}
            {!isPromptEligible && !isAttachMpTarget && attackTargetCheck?.legal && (
              <div className="rounded border border-[#F87171]/70 bg-[#DC2626]/30 px-1.5 py-0.5 text-center font-sans text-[10px] font-semibold text-[#FECACA]">
                Attack Target
              </div>
            )}
          </div>
        ) : (
          <>
        <div className="space-y-0.5 min-w-0">
          <div className="flex items-center justify-between gap-1">
            <p className="truncate text-xs font-semibold text-[#F8FAFC]">
              {tokenInfo.displayName}
            </p>
            {hasActivatableEffect ? (
              <span className="inline-flex items-center gap-0.5 font-mono text-[10px] font-bold text-[#DDD6FE] shrink-0">
                <Sparkles className="h-2.5 w-2.5 text-[#C4B5FD]" aria-hidden="true" />
                <span>FX</span>
              </span>
            ) : canCrowdExhaust ? (
              <span className="inline-flex items-center gap-0.5 font-mono text-[10px] font-bold text-[#FDBA74] shrink-0">
                <Flame className="h-2.5 w-2.5 text-[#FB923C]" aria-hidden="true" />
                <span>C/B</span>
              </span>
            ) : canAttackNow ? (
              <span className="inline-flex items-center gap-0.5 font-mono text-[10px] font-bold text-[#FDE68A] shrink-0">
                <Swords className="h-2.5 w-2.5 text-[#FBBF24]" aria-hidden="true" />
                <span>ATK</span>
              </span>
            ) : !tokenInfo.isToken && getCardScript(inst.card.id) ? (
              <span
                title={theme.showMatchHoverCard ? undefined : 'Automated effect script active'}
                className="font-mono text-[10px] text-[#64748B] shrink-0"
              >
                FX
              </span>
            ) : null}
          </div>

          {/* Guardrail #3: Always display Card Type + Unique + Faction/Loyalty */}
          <p className="truncate font-mono text-[10px] text-[#94A3B8]">
            <span
              aria-hidden="true"
              className="mr-1 inline-block h-1.5 w-1.5 rounded-xs align-middle"
              style={{ backgroundColor: FACTION_COLORS[activeFaction] ?? '#64748B' }}
            />
            <span>{factionShort}</span>
            {' · '}
            {tokenInfo.tokenBadge ? `${tokenInfo.tokenBadge} (${cardTypeLabel})` : cardTypeLabel}
            {cardIsUnique && <span className="text-[#FDE68A]"> · Unique</span>}
            {!tokenInfo.isToken && inst.card.linkedCardId ? ` · ↔${inst.card.linkedCardId}` : ''} ·{' '}
            {inactive
              ? 'Inactive'
              : inst.exhausted
                ? 'Exh'
                : 'Ready'}
            {inst.customFlags?.sidelinedOpponentCard ? ' · Sidelined' : ''}
            {!tokenInfo.isToken && inst.card.hasLiving ? ' · Living' : ''}
            {inst.effectsDisabled && !tokenInfo.isToken ? ' · Negated' : ''}
            {storeInfo.capacity > 0
              ? ` · Store ${storeInfo.stored}/${storeInfo.capacity}`
              : (inst.customCounters?.storedPower ?? 0) > 0
                ? ` · P:${inst.customCounters!.storedPower}`
                : ''}
            {(inst.absorbedCards?.length ?? 0) > 0 ? ` · Abs:${inst.absorbedCards!.length}` : ''}
            {(inst.mergedCards?.length ?? 0) > 0 ? ` · Mrg:${inst.mergedCards!.length}` : ''}
            {(inst.attachedActiveCards?.length ?? 0) > 0
              ? ` · Att:${inst.attachedActiveCards!.length}`
              : ''}
            {tokenInfo.isTrueMimic ? ' · Mimic' : ''}
            {inst.banishedUnder.length > 0 ? ` · Ban:${inst.banishedUnder.length}` : ''}
            {inst.markedByInstanceIds.length > 0 ? ' · Mrk' : ''}
            {inst.deathtouchUntilEot ? ' · Boom' : ''}
            {slotLocked || inst.lockedUntilStartOfPlayer ? ' · Lock' : ''}
          </p>

          {/* Subtle "Other Side" sub-label for tokens so multiple tokens are distinguishable at a glance */}
          {tokenInfo.isToken && tokenInfo.otherSideCard && (
            <p className="truncate font-mono text-[10px] text-[#7DD3FC]/90 flex items-center gap-1">
              <RotateCcw className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{tokenInfo.otherSideCard.name}</span>
            </p>
          )}

          {/* Crisp Wave-1 Micro-Badges (MP count, Shelter shield, Front Inactive/No-Block) */}
          {(inst.attachedMp.length > 0 ||
            shelterProvider !== null ||
            inst.shelteredIds.length > 0 ||
            (inactive && row === 'front') ||
            noHpFrontNoBlock) && (
            <div className="flex flex-wrap items-center gap-1 pt-0.5">
              {inst.attachedMp.length > 0 && (
                <span className="inline-flex items-center gap-0.5 rounded border border-[#A855F7]/70 bg-[#3B0764]/75 px-1 py-px font-mono text-[9px] font-semibold text-[#E9D5FF]">
                  <Zap className="h-2 w-2 text-[#C084FC]" aria-hidden="true" />
                  <span>MP ×{inst.attachedMp.length}</span>
                </span>
              )}
              {shelterProvider && (
                <span className="inline-flex items-center gap-0.5 rounded border border-[#38BDF8]/70 bg-[#0C4A6E]/75 px-1 py-px font-mono text-[9px] font-semibold text-[#BAE6FD]">
                  <Shield className="h-2 w-2 text-[#38BDF8]" aria-hidden="true" />
                  <span>Sheltered</span>
                </span>
              )}
              {inst.shelteredIds.length > 0 && (
                <span className="inline-flex items-center gap-0.5 rounded border border-[#38BDF8]/55 bg-[#0C4A6E]/55 px-1 py-px font-mono text-[9px] text-[#7DD3FC]">
                  <Shield className="h-2 w-2" aria-hidden="true" />
                  <span>Shielding {inst.shelteredIds.length}</span>
                </span>
              )}
              {((inactive && row === 'front') || noHpFrontNoBlock) && (
                <span className="rounded border border-[#F59E0B]/60 bg-[#451A03]/75 px-1 py-px font-mono text-[9px] font-semibold text-[#FDE68A]">
                  {inactive ? 'Inactive · No Block' : 'No HP · No Block'}
                </span>
              )}
            </div>
          )}
        </div>

        {/* Guardrail #3: Unobscured ATK/HP & SPD/DUR stat line, with targeting pills cleanly below */}
        <div className="space-y-1 pt-0.5">
          {!compactCrowd && (
            <div className="flex items-center justify-between gap-1 font-mono text-[11px] tabular-nums">
              <span className="truncate text-[#CBD5E1]">
                {effAtk !== null || effHp !== null ? (
                  <>
                    <span className={statValueColorClass(statDiff.atk.tone)}>
                      {effAtk ?? '—'}
                      {statDiff.atk.compactDelta && (
                        <span className="text-[9px] font-normal opacity-90">
                          ({statDiff.atk.compactDelta})
                        </span>
                      )}
                    </span>
                    <span className="text-[#64748B]">/</span>
                    <span className={hpValueColorClass(statDiff.hp.visualTone)}>
                      {effHp ?? '—'}
                      {hpTileDeltaTag && (
                        <span className="text-[9px] font-normal opacity-90">{hpTileDeltaTag}</span>
                      )}
                    </span>
                  </>
                ) : tokenInfo.tokenBadge ? (
                  tokenInfo.tokenBadge
                ) : (
                  cardTypeLabel
                )}
              </span>
              <span className="shrink-0">
                <span className="text-[#FBBF24]">S</span>
                <span className={spdStatColorClass(statDiff.spd.tone)}>
                  {statDiff.spd.current ?? 0}
                </span>
                {statDiff.dur.current !== null && (
                  <>
                    <span className="text-[#64748B]">·</span>
                    <span className="text-[#38BDF8]">D</span>
                    <span className={durStatColorClass(statDiff.dur.tone)}>
                      {statDiff.dur.current}
                    </span>
                  </>
                )}
              </span>
            </div>
          )}

          {isPromptEligible && (
            <div
              className={`inline-flex w-full items-center justify-center gap-1 rounded border px-1.5 py-0.5 text-center font-sans text-[10px] font-semibold ${
                isPromptPicked
                  ? 'border-[#F59E0B] bg-[#D97706] text-[#0F172A]'
                  : promptTarget?.isCost
                    ? 'border-[#F59E0B]/80 bg-[#D97706]/25 text-[#FDE68A]'
                    : 'border-[#C084FC]/80 bg-[#7C3AED]/35 text-[#F3E8FF]'
              }`}
            >
              {isPromptPicked ? (
                <>
                  <Check className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                  <span>
                    {promptTarget && promptTarget.totalCharges > 1
                      ? `Selected (${promptTarget.selectedCount}/${promptTarget.totalCharges})`
                      : 'Selected'}
                  </span>
                </>
              ) : (
                <>
                  <Crosshair className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                  <span>{promptTarget?.isCost ? 'Click to Spend' : 'Click to Target'}</span>
                </>
              )}
            </div>
          )}

          {!isPromptEligible && isAttachMpTarget && (
            <div className="rounded border border-[#C084FC]/70 bg-[#9333EA]/30 px-1.5 py-0.5 text-center font-sans text-[10px] font-semibold text-[#F3E8FF]">
              Attach MP
            </div>
          )}
          {!isPromptEligible && !isAttachMpTarget && attackTargetCheck?.legal && (
            <div className="rounded border border-[#F87171]/70 bg-[#DC2626]/30 px-1.5 py-0.5 text-center font-sans text-[10px] font-semibold text-[#FECACA]">
              Attack Target
            </div>
          )}
        </div>
          </>
        )}
      </button>

      {/* Direct On-Card Action Buttons */}
      {showDirectActions && (
        <div className="relative z-10 border-t border-[#334155]/70 px-1.5 py-1 flex flex-col gap-1 bg-[#0F172A]/85 rounded-b-md">
          {canCrowdExhaust && (
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                aria-label="Exhaust Crowd Member for +1 Cheer"
                onClick={() => onExhaustCrowdMember(controllerId, inst.instanceId, 'CHEER')}
                className="inline-flex items-center justify-center rounded bg-[#EA580C] hover:bg-[#F97316] px-1 py-0.5 text-[10px] font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                +1 Cheer
              </button>
              <button
                type="button"
                aria-label="Exhaust Crowd Member for +1 Boo"
                onClick={() => onExhaustCrowdMember(controllerId, inst.instanceId, 'BOO')}
                className="inline-flex items-center justify-center rounded border border-[#FB923C]/80 bg-[#7C2D12]/60 hover:bg-[#9A3412] px-1 py-0.5 text-[10px] font-semibold text-[#FFEDD5] transition-colors cursor-pointer whitespace-nowrap"
              >
                +1 Boo
              </button>
            </div>
          )}

          {canReturnSidelined && (
            <button
              type="button"
              aria-label={`Return Sidelined ${tokenInfo.displayName} to Front`}
              onClick={() => onReturnSidelinedToFront(controllerId, inst.instanceId)}
              className="w-full inline-flex items-center justify-center gap-1 rounded bg-[#0284C7] hover:bg-[#0EA5E9] px-1.5 py-0.5 text-[10px] font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
            >
              <ArrowUp className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              <span>Return → Front</span>
            </button>
          )}

          {(storeInfo.canStore || storeInfo.canWithdraw) && (
            <div className="grid grid-cols-2 gap-1">
              {storeInfo.canStore && (
                <button
                  type="button"
                  aria-label={`Store 1 Power into ${tokenInfo.displayName}`}
                  onClick={() => onTransferMachinePower(controllerId, 'POOL', inst.instanceId, 1)}
                  className="inline-flex items-center justify-center gap-0.5 rounded bg-[#0F766E] hover:bg-[#14B8A6] px-1 py-0.5 text-[10px] font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
                >
                  <BatteryCharging className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                  <span>+1P</span>
                </button>
              )}
              {storeInfo.canWithdraw && (
                <button
                  type="button"
                  aria-label={`Withdraw 1 Power from ${tokenInfo.displayName}`}
                  onClick={() => onTransferMachinePower(controllerId, inst.instanceId, 'POOL', 1)}
                  className="inline-flex items-center justify-center rounded border border-[#14B8A6]/70 bg-[#134E4A]/50 hover:bg-[#115E59] px-1 py-0.5 text-[10px] font-semibold text-[#CCFBF1] transition-colors cursor-pointer whitespace-nowrap"
                >
                  -1P
                </button>
              )}
            </div>
          )}

          {liveAbilities.map(({ ability }) => (
            <button
              key={ability.abilityId}
              type="button"
              title={theme.showMatchHoverCard ? undefined : ability.label}
              aria-label={`Activate ${tokenInfo.displayName}: ${ability.label}`}
              onClick={() => onActivateBoardAbility(controllerId, inst.instanceId, ability.abilityId)}
              className="w-full inline-flex items-center gap-1 rounded bg-[#7C3AED] hover:bg-[#8B5CF6] px-1.5 py-1 text-[10px] font-semibold text-white transition-colors cursor-pointer text-left"
            >
              <Sparkles className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{formatCompactAbilityLabel(ability.label)}</span>
            </button>
          ))}

          {(canAttackNow || isAttackingThis) && (
            <button
              type="button"
              aria-label={
                isAttackingThis
                  ? `Cancel attack with ${tokenInfo.displayName}`
                  : `Declare attack with ${tokenInfo.displayName}`
              }
              onClick={() => onToggleAttackMode(inst.instanceId)}
              className={`w-full inline-flex items-center justify-center gap-1 rounded px-1.5 py-1 text-[10px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                isAttackingThis
                  ? 'bg-[#DC2626] text-white hover:bg-[#EF4444]'
                  : 'bg-[#D97706] text-[#0F172A] hover:bg-[#F59E0B]'
              }`}
            >
              <Swords className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              <span>{isAttackingThis ? 'Cancel Attack' : 'Attack'}</span>
            </button>
          )}

          {canQuickAttachMp && (
            <button
              type="button"
              aria-label={`Attach MP to ${tokenInfo.displayName}`}
              onClick={() => onOpenAttachMpPrompt(controllerId, inst.instanceId)}
              className="w-full inline-flex items-center justify-center gap-1 rounded border border-[#C084FC]/70 bg-[#C084FC]/15 hover:bg-[#C084FC]/25 px-1.5 py-0.5 text-[10px] font-medium text-[#F3E8FF] transition-colors cursor-pointer whitespace-nowrap"
            >
              <Zap className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
              <span>Attach MP</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
}
