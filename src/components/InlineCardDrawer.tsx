import { Sparkles, Swords, X, Zap } from 'lucide-react';
import { CardArtThumb } from './CardArtThumb';
import {
  computeEffectiveKingdomLvCost,
  getEffectiveSpd,
  getHandMpCardsCount,
  getManaBatteryReserveHp,
  isCardRepliable,
  parseKingdomLevelCost,
} from '../engine/factions';
import {
  getBoardCardActivations,
  getBoardCardAttackReadiness,
  getHandCardActivations,
} from '../engine/harnessHelpers';
import {
  findBoardInstance,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  getShelterProvider,
  isBoardCardInactive,
  isSlotLocked,
} from '../engine/reducer';
import type { BoardRow, CardDefinition, MatchState, PlayerId } from '../engine/types';

interface InlineCardDrawerProps {
  match: MatchState;
  playerId: PlayerId;
  selectedBoardInstId: string | null;
  selectedHandIndex: number | null;
  resolvedSelectedHandDef: CardDefinition | null;
  playFutureSide: boolean;
  cardCatalog: Map<string, CardDefinition>;
  attackingInstId: string | null;
  onCloseBoard: () => void;
  onCloseHand: () => void;
  onToggleFutureSide: (next: boolean) => void;
  onActivateBoardAbility: (player: PlayerId, instanceId: string, abilityId: string) => void;
  onActivateHandAbility: (player: PlayerId, handIndex: number, abilityId: string) => void;
  onConvertHandToMp: (player: PlayerId, handIndex: number) => void;
  onConvertBoardToMp: (player: PlayerId, instanceId: string) => void;
  onOpenAttachMpPrompt: (player: PlayerId, targetInstanceId: string) => void;
  onToggleAttackMode: (instanceId: string) => void;
  onToggleExhaustSandbox: (player: PlayerId, row: BoardRow, slotIndex: number) => void;
  onRemoveBoardCardSandbox: (player: PlayerId, row: BoardRow, slotIndex: number) => void;
}

export function InlineCardDrawer({
  match,
  playerId,
  selectedBoardInstId,
  selectedHandIndex,
  resolvedSelectedHandDef,
  playFutureSide,
  cardCatalog,
  attackingInstId,
  onCloseBoard,
  onCloseHand,
  onToggleFutureSide,
  onActivateBoardAbility,
  onActivateHandAbility,
  onConvertHandToMp,
  onConvertBoardToMp,
  onOpenAttachMpPrompt,
  onToggleAttackMode,
  onToggleExhaustSandbox,
  onRemoveBoardCardSandbox,
}: InlineCardDrawerProps) {
  const player = match.players[playerId];

  // 1. Selected Board Card belonging to this player
  const boardEntry = selectedBoardInstId ? findBoardInstance(match, selectedBoardInstId) : null;
  if (boardEntry && boardEntry.playerId === playerId) {
    const inst = boardEntry.instance;
    const effAtk = getEffectiveBoardAtk(match, playerId, inst);
    const effHp = getEffectiveBoardHp(inst);
    const inactive = isBoardCardInactive(inst);
    const shelterProvider = getShelterProvider(match, playerId, inst.instanceId);
    const shelteredNames = inst.shelteredIds
      .map((sid) => findBoardInstance(match, sid)?.instance.card.name)
      .filter((n): n is string => Boolean(n));

    const evaluatedAbilities = getBoardCardActivations(match, playerId, inst);
    const attackReadiness = getBoardCardAttackReadiness(match, playerId, inst);
    const reserveHp = getManaBatteryReserveHp(player);
    const hasDrainAbility = evaluatedAbilities.some((e) => e.ability.minAttachedMp !== undefined);

    const canSorcererFieldAction =
      match.stage === 'ACTIVE' &&
      !match.replyChain.active &&
      match.pendingPrompt === null &&
      (player.loyalty.Sorcerers ?? 0) >= 1 &&
      (match.mode === 'SANDBOX' ||
        (match.activePlayer === playerId && (match.phase === 'G' || match.phase === 'R')));
    const convertFieldOptSpent =
      (player.loyalty.Sorcerers ?? 0) < 4 &&
      (player.optUsed['SORCERERS_FIELD_TO_MP'] ?? 0) >= 1;

    return (
      <div
        role="region"
        aria-label={`${player.name} Selected Card Actions: ${inst.card.name}`}
        className="rounded-md border border-[#D97706]/80 bg-[#0F172A] p-3 space-y-2.5"
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0 flex-1">
            <CardArtThumb card={inst.card} className="w-16 h-24 sm:w-20 sm:h-28" expandable />
            <div className="space-y-0.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <h3 className="text-sm font-semibold text-[#F8FAFC]">{inst.card.name}</h3>
              <span className="font-mono text-[11px] text-[#94A3B8]">
                {boardEntry.row === 'front' ? 'Front' : 'Back'} #{boardEntry.slotIndex + 1} · {inst.card.id}
              </span>
              <span aria-hidden="true" className="text-[#475569]">·</span>
              <span className="font-mono text-[11px] tabular-nums text-[#CBD5E1]">
                ATK {effAtk ?? '—'} / HP {effHp ?? '—'} · SPD {getEffectiveSpd(inst.card, player.loyalty)} · DUR{' '}
                {inst.currentDur ?? '—'} · {inactive ? 'Inactive' : inst.exhausted ? 'Exhausted' : 'Ready'}
              </span>
            </div>

            {(inst.attachedMp.length > 0 ||
              inst.card.faction === 'Sorcerers' ||
              shelterProvider ||
              shelteredNames.length > 0 ||
              inst.preventDamageCharges > 0 ||
              inst.linkedTargetInstanceId ||
              inst.linkedTargetPlayerId ||
              inst.mimicOriginalCard ||
              inst.banishedUnder.length > 0 ||
              inst.markedByInstanceIds.length > 0 ||
              inst.lockedUntilStartOfPlayer ||
              isSlotLocked(match, playerId, boardEntry.row, boardEntry.slotIndex)) && (
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[#94A3B8]">
                {(inst.attachedMp.length > 0 || inst.card.faction === 'Sorcerers') && (
                  <span className="font-mono text-[#C084FC]">
                    Attached MP: {inst.attachedMp.length}
                  </span>
                )}
                {inst.mimicOriginalCard && (
                  <span className="text-[#F472B6]">
                    Mimic (orig: {inst.mimicOriginalCard.name})
                  </span>
                )}
                {inst.banishedUnder.length > 0 && (
                  <span className="text-[#FBBF24]">
                    Banished Under: {inst.banishedUnder.map((b) => b.card.name).join(', ')}
                  </span>
                )}
                {inst.markedByInstanceIds.length > 0 && (
                  <span className="text-[#FB7185]">Marked (Numb)</span>
                )}
                {inst.lockedUntilStartOfPlayer && (
                  <span className="text-[#FB7185]">
                    Exhaust-locked until {inst.lockedUntilStartOfPlayer} Start
                  </span>
                )}
                {isSlotLocked(match, playerId, boardEntry.row, boardEntry.slotIndex) && (
                  <span className="text-[#FB7185]">Slot Locked</span>
                )}
                {shelterProvider && (
                  <span className="text-[#38BDF8]">Sheltered by {shelterProvider.card.name}</span>
                )}
                {shelteredNames.length > 0 && (
                  <span className="text-[#38BDF8]">Sheltering: {shelteredNames.join(', ')}</span>
                )}
                {inst.preventDamageCharges > 0 && (
                  <span className="text-[#34D399]">Prevent DMG: {inst.preventDamageCharges}</span>
                )}
                {inst.linkedTargetInstanceId && (
                  <span className="text-[#38BDF8]">
                    Linked:{' '}
                    {findBoardInstance(match, inst.linkedTargetInstanceId)?.instance.card.name ??
                      inst.linkedTargetInstanceId}
                  </span>
                )}
                {inst.linkedTargetPlayerId && (
                  <span className="text-[#38BDF8]">
                    Protecting: {match.players[inst.linkedTargetPlayerId].name}
                  </span>
                )}
              </div>
            )}
            </div>
          </div>

          <button
            type="button"
            onClick={onCloseBoard}
            aria-label={`Close ${inst.card.name} drawer`}
            className="inline-flex items-center gap-1 rounded border border-[#334155] px-2 py-1 text-[11px] text-[#94A3B8] hover:text-[#F8FAFC] hover:border-[#475569] cursor-pointer shrink-0"
          >
            <X className="h-3 w-3" aria-hidden="true" />
            <span>Close</span>
          </button>
        </div>

        {inst.card.effects && (
          <p className="whitespace-pre-wrap rounded border border-[#334155]/80 bg-[#1E293B]/65 px-2.5 py-2 text-xs leading-relaxed text-[#CBD5E1]">
            {inst.card.effects}
          </p>
        )}

        {hasDrainAbility && reserveHp > 0 && (
          <p className="text-[11px] font-mono text-[#38BDF8]">
            Mana Battery Reserve: +{reserveHp} HP usable for Drain
          </p>
        )}

        {/* Inline Action Buttons Row */}
        <div className="flex flex-wrap items-center gap-2">
          {evaluatedAbilities.map(({ ability, activatableNow, disabledReason }) => (
            <button
              key={ability.abilityId}
              type="button"
              disabled={!activatableNow}
              onClick={() => onActivateBoardAbility(playerId, inst.instanceId, ability.abilityId)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                activatableNow
                  ? 'bg-[#7C3AED] text-white hover:bg-[#8B5CF6] shadow-[0_0_10px_rgba(124,58,237,0.4)] cursor-pointer'
                  : 'border border-[#334155] bg-[#1E293B] text-[#94A3B8] opacity-55 cursor-not-allowed'
              }`}
            >
              <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{ability.label}</span>
              {!activatableNow && disabledReason && (
                <span className="font-mono text-[10px] text-[#94A3B8]">({disabledReason})</span>
              )}
            </button>
          ))}

          {match.stage === 'ACTIVE' &&
            (attackingInstId === inst.instanceId || attackReadiness.canAttackNow ? (
              <button
                type="button"
                onClick={() => onToggleAttackMode(inst.instanceId)}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#D97706] px-3 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer whitespace-nowrap"
              >
                <Swords className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{attackingInstId === inst.instanceId ? 'Cancel Attack' : 'Declare Attack'}</span>
              </button>
            ) : (
              <span className="text-[11px] text-[#64748B]">{attackReadiness.blockReason}</span>
            ))}

          {canSorcererFieldAction &&
            inst.card.faction === 'Sorcerers' &&
            getHandMpCardsCount(player) > 0 &&
            (match.mode === 'SANDBOX' || inst.attachedMp.length === 0) && (
              <button
                type="button"
                onClick={() => onOpenAttachMpPrompt(playerId, inst.instanceId)}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#C084FC]/70 bg-[#C084FC]/15 px-3 py-1.5 text-xs font-medium text-[#F3E8FF] hover:bg-[#C084FC]/25 cursor-pointer whitespace-nowrap"
              >
                <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Attach MP ({getHandMpCardsCount(player)} in hand)</span>
              </button>
            )}

          {canSorcererFieldAction && (
            <button
              type="button"
              disabled={convertFieldOptSpent}
              onClick={() => onConvertBoardToMp(playerId, inst.instanceId)}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#A855F7]/70 bg-[#A855F7]/15 px-3 py-1.5 text-xs font-medium text-[#E9D5FF] hover:bg-[#A855F7]/25 disabled:opacity-40 cursor-pointer whitespace-nowrap"
            >
              <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>
                Convert Field → MP{convertFieldOptSpent ? ' (OPT Used)' : ''}
              </span>
            </button>
          )}

          {match.mode === 'SANDBOX' && (
            <>
              <button
                type="button"
                onClick={() => onToggleExhaustSandbox(playerId, boardEntry.row, boardEntry.slotIndex)}
                className="rounded-md border border-[#334155] bg-[#1E293B] px-2.5 py-1.5 text-xs text-[#CBD5E1] hover:border-[#475569] cursor-pointer"
              >
                {inst.exhausted ? 'Unexhaust' : 'Exhaust'}
              </button>
              <button
                type="button"
                onClick={() =>
                  onRemoveBoardCardSandbox(playerId, boardEntry.row, boardEntry.slotIndex)
                }
                className="rounded-md border border-[#DC2626]/50 px-2.5 py-1.5 text-xs text-[#FCA5A5] hover:bg-[#DC2626]/15 cursor-pointer"
              >
                Destroy
              </button>
            </>
          )}
        </div>
      </div>
    );
  }

  // 2. Selected Hand Card belonging to this player
  if (match.mode === 'MATCH' && selectedHandIndex !== null && resolvedSelectedHandDef) {
    const isMp = Boolean(resolvedSelectedHandDef.isMpCard);
    const baseKingdomLv =
      !isMp && resolvedSelectedHandDef.faction === 'Kingdom'
        ? parseKingdomLevelCost(resolvedSelectedHandDef.cost)
        : null;
    const effKingdomLv =
      baseKingdomLv !== null ? computeEffectiveKingdomLvCost(player, resolvedSelectedHandDef) : null;

    const canFlipToMp =
      !isMp &&
      (player.loyalty.Sorcerers ?? 0) >= 1 &&
      match.stage === 'ACTIVE' &&
      !match.replyChain.active &&
      match.pendingPrompt === null &&
      match.activePlayer === playerId &&
      (match.phase === 'G' || match.phase === 'R');

    const baseCard = player.hand[selectedHandIndex];
    const canSwitchFuture =
      baseCard &&
      !baseCard.isMpCard &&
      (player.loyalty.Chronites ?? 0) >= 2 &&
      baseCard.faction === 'Chronites' &&
      baseCard.linkedCardId !== null &&
      cardCatalog.has(baseCard.linkedCardId);
    const futureDef =
      canSwitchFuture && baseCard?.linkedCardId
        ? cardCatalog.get(baseCard.linkedCardId) ?? null
        : null;

    const evaluatedHandAbilities = getHandCardActivations(match, playerId, resolvedSelectedHandDef);

    return (
      <div
        role="region"
        aria-label={`${player.name} Selected Hand Card: ${resolvedSelectedHandDef.name}`}
        className={`rounded-md border bg-[#0F172A] p-3 space-y-2 ${
          isMp ? 'border-[#A855F7]/80' : 'border-[#D97706]/80'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0 flex-1">
            <CardArtThumb card={resolvedSelectedHandDef} className="w-16 h-24 sm:w-20 sm:h-28" expandable />
            <div className="space-y-0.5 min-w-0">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <h3 className="text-sm font-semibold text-[#F8FAFC]">
                  {isMp ? `MP Card (${resolvedSelectedHandDef.name})` : resolvedSelectedHandDef.name}
                </h3>
              <span className="font-mono text-[11px] text-[#94A3B8]">
                Hand · {resolvedSelectedHandDef.id} · {resolvedSelectedHandDef.faction} L
                {resolvedSelectedHandDef.loyaltyLevel ?? 0}
              </span>
              {!isMp && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#CBD5E1]">
                    Cost{' '}
                    {baseKingdomLv !== null && effKingdomLv !== null && effKingdomLv < baseKingdomLv
                      ? `LV${baseKingdomLv}→LV${effKingdomLv}`
                      : resolvedSelectedHandDef.cost || '0'}{' '}
                    · {resolvedSelectedHandDef.region} · {resolvedSelectedHandDef.atk ?? '—'}/
                    {resolvedSelectedHandDef.hp ?? '—'} · SPD{' '}
                    {getEffectiveSpd(resolvedSelectedHandDef, player.loyalty)}
                    {resolvedSelectedHandDef.dur !== null ? ` · DUR ${resolvedSelectedHandDef.dur}` : ''}
                    {isCardRepliable(resolvedSelectedHandDef) ? ' · (Re)' : ''}
                  </span>
                </>
              )}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onCloseHand}
            aria-label={`Cancel selection of ${resolvedSelectedHandDef.name}`}
            className="inline-flex items-center gap-1 rounded border border-[#334155] px-2 py-1 text-[11px] text-[#94A3B8] hover:text-[#F8FAFC] hover:border-[#475569] cursor-pointer shrink-0"
          >
            <X className="h-3 w-3" aria-hidden="true" />
            <span>Cancel</span>
          </button>
        </div>

        {isMp ? (
          <p className="text-xs text-[#C084FC]">
            Counts as 1 MP while in hand. Click a highlighted Sorcerer card on {player.name}&apos;s board to Attach, or keep in hand to pay MP costs.
          </p>
        ) : (
          <>
            {resolvedSelectedHandDef.effects && (
              <p className="whitespace-pre-wrap rounded border border-[#334155]/80 bg-[#1E293B]/65 px-2.5 py-2 text-xs leading-relaxed text-[#CBD5E1]">
                {resolvedSelectedHandDef.effects}
              </p>
            )}

            <div className="flex flex-wrap items-center gap-2">
              {evaluatedHandAbilities.map(({ ability, activatableNow, disabledReason }) => (
                <button
                  key={ability.abilityId}
                  type="button"
                  disabled={!activatableNow}
                  onClick={() => onActivateHandAbility(playerId, selectedHandIndex, ability.abilityId)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                    activatableNow
                      ? 'bg-[#7C3AED] text-white hover:bg-[#8B5CF6] shadow-[0_0_10px_rgba(124,58,237,0.4)] cursor-pointer'
                      : 'border border-[#334155] bg-[#1E293B] text-[#94A3B8] opacity-55 cursor-not-allowed'
                  }`}
                >
                  <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>{ability.label}</span>
                  {!activatableNow && disabledReason && (
                    <span className="font-mono text-[10px] text-[#94A3B8]">({disabledReason})</span>
                  )}
                </button>
              ))}

              {canFlipToMp && (
                <button
                  type="button"
                  onClick={() => onConvertHandToMp(playerId, selectedHandIndex)}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#A855F7]/70 bg-[#A855F7]/15 px-3 py-1.5 text-xs font-medium text-[#E9D5FF] hover:bg-[#A855F7]/25 cursor-pointer whitespace-nowrap"
                >
                  <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Flip to Facedown MP</span>
                </button>
              )}

              {canSwitchFuture && futureDef && (
                <button
                  type="button"
                  onClick={() => onToggleFutureSide(!playFutureSide)}
                  className={`rounded-md border px-3 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap ${
                    playFutureSide
                      ? 'border-[#D97706] bg-[#D97706]/20 text-[#FDE68A]'
                      : 'border-[#334155] bg-[#1E293B] text-[#CBD5E1] hover:border-[#475569]'
                  }`}
                >
                  {playFutureSide
                    ? `Playing Future: ${futureDef.name} (${futureDef.cost})`
                    : `Switch to Future (${futureDef.name})`}
                </button>
              )}

              <span className="text-xs text-[#D97706]">
                Click a highlighted {resolvedSelectedHandDef.region} slot above to play.
              </span>
            </div>
          </>
        )}
      </div>
    );
  }

  return null;
}
