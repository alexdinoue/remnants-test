import { ArrowUp, BatteryCharging, Flame, Sparkles, Swords, Zap } from 'lucide-react';
import { getCardScript } from '../engine/effects';
import { hasFactionAccess } from '../engine/factionAccess';
import {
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
  getDisplayFaceInfo,
} from '../engine/harnessHelpers';
import {
  getAttackLegality,
  getShelterProvider,
  isBoardCardInactive,
  isSlotLocked,
} from '../engine/reducer';
import type { BoardCardInstance, BoardRow, MatchState, PlayerId } from '../engine/types';
import { resolveCardArtTransform, useCardVisualConfig } from './cardVisualConfig';
import {
  MatchCardHoverPortal,
  buildDisplayCardForMatchFace,
  useMatchCardHover,
} from './MatchCardHoverPreview';
import { computeBoardCardStatDiff, type HpVisualTone, type StatDeltaTone } from './statDiff';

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

function badgeStatColorClass(tone: StatDeltaTone): string {
  if (tone === 'buff') return 'text-[#4ADE80] font-semibold';
  if (tone === 'debuff') return 'text-[#FB7185] font-semibold';
  return 'text-[#D97706]';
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
  interactive?: boolean;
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
  interactive = true,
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
  const { artOverrides } = useCardVisualConfig();
  const hover = useMatchCardHover(Boolean(inst));

  if (!inst) {
    return (
      <button
        type="button"
        onClick={() => onSlotClick(playerId, row, slotIndex, null)}
        aria-label={`${player.name} ${rowLabel} Slot ${slotIndex + 1} — Empty${
          slotLocked ? ' (Locked)' : ''
        }`}
        className={`min-h-[84px] rounded-md border p-2 text-left transition-colors flex flex-col justify-between cursor-pointer ${
          slotLocked
            ? 'border-[#F43F5E]/70 bg-[#4C0519]/30 hover:border-[#FB7185]'
            : isPlaceableTarget
              ? 'border-[#D97706] border-dashed bg-[#D97706]/12 hover:bg-[#D97706]/22 shadow-[0_0_10px_rgba(217,119,6,0.2)]'
              : 'border-[#334155]/60 bg-[#0F172A]/45 hover:border-[#475569]'
        }`}
      >
        <div className="flex h-full flex-col justify-between text-[11px] text-[#64748B]">
          <span className="font-mono tabular-nums">
            Slot {slotIndex + 1}
            {slotLocked ? ' · LOCK' : ''}
          </span>
          {slotLocked ? (
            <span className="font-mono text-[10px] text-[#FB7185]">Locked</span>
          ) : isPlaceableTarget ? (
            <span className="font-semibold text-[#FDE68A]">Place here</span>
          ) : null}
        </div>
      </button>
    );
  }

  const controllerId = inst.controller;
  const controllerPlayer = match.players[controllerId];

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

  const face = getDisplayFaceInfo(inst.card, inst);
  const cardTypeLabel =
    inst.card.faceState === 'CROWD_MEMBER'
      ? 'Minion'
      : inst.card.faceState === 'VOID'
        ? 'Void'
        : inst.card.type;
  const cardIsUnique = !face.isTokenFace && isCardUnique(inst.card);
  const canCrowdExhaust = interactive && canExhaustCrowdMemberNow(match, controllerId, inst);
  const canReturnSidelined = interactive && canReturnSidelinedNow(match, controllerId, inst);
  const storeInfo = canTransferMachinePowerNow(match, controllerId, inst);

  const canQuickAttachMp =
    interactive &&
    match.stage === 'ACTIVE' &&
    !match.replyChain.active &&
    match.pendingPrompt === null &&
    !face.isTokenFace &&
    hasFactionAccess(controllerPlayer, 'Sorcerers', 0, undefined, match) &&
    (match.mode === 'SANDBOX' ||
      (match.activePlayer === controllerId && (match.phase === 'G' || match.phase === 'R'))) &&
    cardHasFaction(inst.card, 'Sorcerers') &&
    getHandMpCardsCount(controllerPlayer) > 0 &&
    (match.mode === 'SANDBOX' || inst.attachedMp.length === 0);

  const showDirectActions =
    interactive &&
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

  // Determine container highlight — activatable effects glow unmistakably in violet,
  // ready attackers glow in warm amber during Combat phase, ready Crowd Members glow warm orange.
  let frameClass = inactive
    ? 'border-[#475569] bg-[#0F172A]/70 opacity-85 hover:border-[#64748B]'
    : 'border-[#334155] bg-[#0F172A] hover:border-[#475569]';

  if (isSelected || isAttackingThis) {
    frameClass = 'border-[#D97706] bg-[#263347] ring-1 ring-[#F59E0B]/60';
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

  const { artUrl, transform: artTransform } = resolveCardArtTransform(inst.card, artOverrides);
  const hoverDisplayCard = buildDisplayCardForMatchFace(inst.card);
  const noHpFrontNoBlock =
    !inactive && row === 'front' && statDiff.hp.current === null && !face.isTokenFace;
  const hoverCaption = face.underlyingName
    ? `Underlying: ${face.underlyingName}`
    : inactive
      ? 'Inactive: occupies slot & targetable/attackable; effects off & does not block Front'
      : noHpFrontNoBlock
        ? 'No HP: cannot be attacked in combat & does not block Front'
        : statDiff.tooltipSummary || null;
  const tileTitleLines: string[] = [
    `${face.displayName}${face.underlyingName ? ` (${face.underlyingName})` : ''}`,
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
  if (face.displayEffects) {
    tileTitleLines.push(
      inst.customFlags?.isPurityToken && statDiff.atk.printed === 2
        ? '2/2 textless Front Minion created by Purity.'
        : face.displayEffects
    );
  }
  const tileTitle = tileTitleLines.join('\n');

  const hpTileDeltaTag = statDiff.hp.compactDelta
    ? `(${statDiff.hp.compactDelta})`
    : statDiff.hp.isDamaged
      ? `(↓${statDiff.hp.damage})`
      : '';

  return (
    <div
      data-activatable={hasActivatableEffect ? 'true' : 'false'}
      data-can-attack={canAttackNow ? 'true' : 'false'}
      onMouseEnter={hover.onMouseEnter}
      onMouseLeave={hover.onMouseLeave}
      onPointerDown={hover.onPointerDown}
      className={`relative overflow-hidden min-h-[88px] rounded-md border transition-all flex flex-col justify-between ${frameClass}`}
    >
      <MatchCardHoverPortal
        anchor={hover.anchor}
        card={hoverDisplayCard}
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
        caption={hoverCaption}
      />
      {artUrl && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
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

      {/* Main clickable card surface (inspect / target / attach) */}
      <button
        type="button"
        onClick={() => onSlotClick(playerId, row, slotIndex, inst)}
        aria-label={`${player.name} ${rowLabel} ${isNonSlot ? 'Non-Slot' : `Slot ${slotIndex + 1}`} — ${face.displayName}${
          hasActivatableEffect ? ' (Effect Activatable)' : ''
        }${canCrowdExhaust ? ' (Crowd Member Ready)' : ''}${canAttackNow ? ' (Ready to Attack)' : ''}${
          inactive ? (row === 'front' ? ' (Inactive — No Block)' : ' (Inactive)') : noHpFrontNoBlock ? ' (No Block)' : ''
        }${slotLocked ? ' (Locked)' : ''}`}
        title={tileTitle}
        className="relative z-10 w-full flex-1 p-2 text-left flex flex-col justify-between gap-1 cursor-pointer focus-visible:outline-offset-[-2px]"
      >
        <div className="space-y-0.5">
          <div className="flex items-center justify-between gap-1">
            <p className="truncate text-xs font-semibold text-[#F8FAFC]">{face.displayName}</p>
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
            ) : !face.isTokenFace && getCardScript(inst.card.id) ? (
              <span
                title="Automated effect script active"
                className="font-mono text-[10px] text-[#64748B] shrink-0"
              >
                FX
              </span>
            ) : null}
          </div>

          <p className="truncate font-mono text-[10px] text-[#94A3B8]">
            {face.tokenBadge ? `${face.tokenBadge} (${cardTypeLabel})` : cardTypeLabel}
            {cardIsUnique && <span className="text-[#FDE68A]"> · Unique</span>}
            {!face.isTokenFace && inst.card.linkedCardId ? ` · ↔${inst.card.linkedCardId}` : ''} ·{' '}
            {inactive
              ? row === 'front'
                ? 'Inactive · No Block'
                : 'Inactive'
              : inst.exhausted
                ? 'Exh'
                : 'Ready'}
            {noHpFrontNoBlock ? ' · No Block' : ''}
            {inst.customFlags?.sidelinedOpponentCard ? ' · Sidelined' : ''}
            {inst.card.hasLiving && !face.isTokenFace ? ' · Living' : ''}
            {inst.effectsDisabled ? ' · Negated' : ''}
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
            {inst.attachedMp.length > 0 ? ` · MP:${inst.attachedMp.length}` : ''}
            {shelterProvider ? ' · Shlt' : ''}
            {inst.shelteredIds.length > 0 ? ` · Sh:${inst.shelteredIds.length}` : ''}
            {inst.mimicOriginalCard ? ' · Mimic' : ''}
            {inst.banishedUnder.length > 0 ? ` · Ban:${inst.banishedUnder.length}` : ''}
            {inst.markedByInstanceIds.length > 0 ? ' · Mrk' : ''}
            {inst.deathtouchUntilEot ? ' · Boom' : ''}
            {slotLocked || inst.lockedUntilStartOfPlayer ? ' · Lock' : ''}
          </p>
        </div>

        <div className="space-y-1 pt-0.5">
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
              ) : face.tokenBadge ? (
                face.tokenBadge
              ) : (
                cardTypeLabel
              )}
            </span>
            <span className="shrink-0">
              <span className={badgeStatColorClass(statDiff.spd.tone)}>
                S{statDiff.spd.current ?? 0}
              </span>
              {statDiff.dur.current !== null && (
                <>
                  <span className="text-[#64748B]">·</span>
                  <span className={badgeStatColorClass(statDiff.dur.tone)}>
                    D{statDiff.dur.current}
                  </span>
                </>
              )}
            </span>
          </div>

          {isAttachMpTarget && (
            <div className="rounded border border-[#C084FC]/70 bg-[#9333EA]/30 px-1.5 py-0.5 text-center font-sans text-[10px] font-semibold text-[#F3E8FF]">
              Attach MP
            </div>
          )}
          {!isAttachMpTarget && attackTargetCheck?.legal && (
            <div className="rounded border border-[#F87171]/70 bg-[#DC2626]/30 px-1.5 py-0.5 text-center font-sans text-[10px] font-semibold text-[#FECACA]">
              Attack Target
            </div>
          )}
        </div>
      </button>

      {/* Direct On-Card Action Buttons — immediately usable right on the card! */}
      {showDirectActions && (
        <div className="relative z-10 border-t border-[#334155]/70 px-1.5 py-1 flex flex-col gap-1 bg-[#0F172A]/85 rounded-b-md">
          {canCrowdExhaust && (
            <div className="grid grid-cols-2 gap-1">
              <button
                type="button"
                aria-label={`Exhaust Crowd Member for +1 Cheer`}
                onClick={() => onExhaustCrowdMember(controllerId, inst.instanceId, 'CHEER')}
                className="inline-flex items-center justify-center rounded bg-[#EA580C] hover:bg-[#F97316] px-1 py-0.5 text-[10px] font-semibold text-white transition-colors cursor-pointer whitespace-nowrap"
              >
                +1 Cheer
              </button>
              <button
                type="button"
                aria-label={`Exhaust Crowd Member for +1 Boo`}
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
              aria-label={`Return Sidelined ${face.displayName} to Front`}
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
                  aria-label={`Store 1 Power into ${face.displayName}`}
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
                  aria-label={`Withdraw 1 Power from ${face.displayName}`}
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
              title={ability.label}
              aria-label={`Activate ${inst.card.name}: ${ability.label}`}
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
                  ? `Cancel attack with ${inst.card.name}`
                  : `Declare attack with ${inst.card.name}`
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
              aria-label={`Attach MP to ${inst.card.name}`}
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
