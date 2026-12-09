import { Sparkles, Swords, Zap } from 'lucide-react';
import { getCardArtUrl } from '../data/cardArt';
import { getCardScript } from '../engine/effects';
import { hasFactionAccess } from '../engine/factionAccess';
import { cardHasFaction, getEffectiveSpdInState, getHandMpCardsCount } from '../engine/factions';
import {
  formatCompactAbilityLabel,
  getBoardCardActivations,
  getBoardCardAttackReadiness,
} from '../engine/harnessHelpers';
import {
  getAttackLegality,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  getShelterProvider,
  isBoardCardInactive,
  isSlotLocked,
} from '../engine/reducer';
import type { BoardCardInstance, BoardRow, MatchState, PlayerId } from '../engine/types';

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
  onSlotClick: (
    owner: PlayerId,
    row: BoardRow,
    slotIndex: number,
    existing: BoardCardInstance | null
  ) => void;
  onActivateBoardAbility: (player: PlayerId, instanceId: string, abilityId: string) => void;
  onToggleAttackMode: (instanceId: string) => void;
  onOpenAttachMpPrompt: (player: PlayerId, targetInstanceId: string) => void;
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
  onSlotClick,
  onActivateBoardAbility,
  onToggleAttackMode,
  onOpenAttachMpPrompt,
}: BoardCardTileProps) {
  const player = match.players[playerId];
  const slotLocked = isSlotLocked(match, playerId, row, slotIndex);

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

  const effAtk = getEffectiveBoardAtk(match, controllerId, inst);
  const effHp = getEffectiveBoardHp(inst);
  const inactive = isBoardCardInactive(inst);
  const shelterProvider = getShelterProvider(match, controllerId, inst.instanceId);

  const evaluatedAbilities = getBoardCardActivations(match, controllerId, inst);
  const liveAbilities = evaluatedAbilities.filter((e) => e.activatableNow);
  const hasActivatableEffect = liveAbilities.length > 0;

  const attackReadiness = getBoardCardAttackReadiness(match, controllerId, inst);
  const canAttackNow = attackReadiness.canAttackNow && !attackingInstId;

  const canQuickAttachMp =
    match.stage === 'ACTIVE' &&
    !match.replyChain.active &&
    match.pendingPrompt === null &&
    hasFactionAccess(controllerPlayer, 'Sorcerers', 0) &&
    (match.mode === 'SANDBOX' ||
      (match.activePlayer === controllerId && (match.phase === 'G' || match.phase === 'R'))) &&
    cardHasFaction(inst.card, 'Sorcerers') &&
    getHandMpCardsCount(controllerPlayer) > 0 &&
    (match.mode === 'SANDBOX' || inst.attachedMp.length === 0);

  const showDirectActions =
    !attackingInstId &&
    !isAttachMpTarget &&
    (liveAbilities.length > 0 || canAttackNow || isAttackingThis || canQuickAttachMp);

  // Determine container highlight — activatable effects glow unmistakably in violet,
  // ready attackers glow in warm amber during Combat phase.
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
  } else if (canAttackNow) {
    frameClass =
      'border-[#F59E0B]/85 bg-[#261B0A]/55 hover:border-[#FBBF24] shadow-[0_0_12px_rgba(245,158,11,0.28)]';
  }

  const artUrl = getCardArtUrl(inst.card);

  return (
    <div
      data-activatable={hasActivatableEffect ? 'true' : 'false'}
      data-can-attack={canAttackNow ? 'true' : 'false'}
      className={`relative overflow-hidden min-h-[88px] rounded-md border transition-all flex flex-col justify-between ${frameClass}`}
    >
      {artUrl && (
        <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
          <img
            src={artUrl}
            alt=""
            loading="lazy"
            className={`h-full w-full object-cover object-center transition-all ${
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
        aria-label={`${player.name} ${rowLabel} Slot ${slotIndex + 1} — ${inst.card.name}${
          hasActivatableEffect ? ' (Effect Activatable)' : ''
        }${canAttackNow ? ' (Ready to Attack)' : ''}${slotLocked ? ' (Locked)' : ''}`}
        title={inst.card.effects ? `${inst.card.name}\n${inst.card.effects}` : inst.card.name}
        className="relative z-10 w-full flex-1 p-2 text-left flex flex-col justify-between gap-1 cursor-pointer focus-visible:outline-offset-[-2px]"
      >
        <div className="space-y-0.5">
          <div className="flex items-center justify-between gap-1">
            <p className="truncate text-xs font-semibold text-[#F8FAFC]">{inst.card.name}</p>
            {hasActivatableEffect ? (
              <span className="inline-flex items-center gap-0.5 font-mono text-[10px] font-bold text-[#DDD6FE] shrink-0">
                <Sparkles className="h-2.5 w-2.5 text-[#C4B5FD]" aria-hidden="true" />
                <span>FX</span>
              </span>
            ) : canAttackNow ? (
              <span className="inline-flex items-center gap-0.5 font-mono text-[10px] font-bold text-[#FDE68A] shrink-0">
                <Swords className="h-2.5 w-2.5 text-[#FBBF24]" aria-hidden="true" />
                <span>ATK</span>
              </span>
            ) : getCardScript(inst.card.id) ? (
              <span
                title="Automated effect script active"
                className="font-mono text-[10px] text-[#64748B] shrink-0"
              >
                FX
              </span>
            ) : null}
          </div>

          <p className="truncate font-mono text-[10px] text-[#94A3B8]">
            {inst.card.id}
            {inst.card.linkedCardId ? `↔${inst.card.linkedCardId}` : ''} ·{' '}
            {inactive ? 'Inactive' : inst.exhausted ? 'Exh' : 'Ready'}
            {inst.card.faceState === 'DRONE' ? ' · Drone' : ''}
            {inst.card.faceState === 'HUSK' ? ' · Husk' : ''}
            {inst.card.faceState === 'VOID' ? ' · Void' : ''}
            {inst.effectsDisabled ? ' · Negated' : ''}
            {(inst.customCounters?.storedPower ?? 0) > 0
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

        <div className="flex items-center justify-between font-mono text-[11px] tabular-nums pt-0.5">
          <span className="text-[#CBD5E1]">
            {isAttachMpTarget ? (
              <span className="font-sans font-semibold text-[#E9D5FF]">Attach MP</span>
            ) : attackTargetCheck?.legal ? (
              <span className="font-sans font-semibold text-[#FCA5A5]">Attack Target</span>
            ) : effAtk !== null || effHp !== null ? (
              `${effAtk ?? '—'}/${effHp ?? '—'}`
            ) : (
              inst.card.type
            )}
          </span>
          <span className="text-[#D97706]">
            S{getEffectiveSpdInState(match, inst.card, controllerId, inst)}
            {inst.currentDur !== null ? `·D${inst.currentDur}` : ''}
          </span>
        </div>
      </button>

      {/* Direct On-Card Action Buttons — immediately usable right on the card! */}
      {showDirectActions && (
        <div className="relative z-10 border-t border-[#334155]/70 px-1.5 py-1 flex flex-col gap-1 bg-[#0F172A]/85 rounded-b-md">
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
