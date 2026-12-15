import { ArrowUp, BatteryCharging, Flame, RotateCcw, Sparkles, Swords, X, Zap } from 'lucide-react';
import { hasFactionAccess } from '../engine/factionAccess';
import {
  cardHasFaction,
  computeEffectiveKingdomLvCost,
  getEffectivePlayCost,
  getEffectiveSpdInState,
  getHandMpCardsCount,
  getManaBatteryReserveHp,
  isCardRepliable,
  isCardUnique,
  parseKingdomLevelCost,
} from '../engine/factions';
import {
  canExhaustCrowdMemberNow,
  canPlayCardAsPurityToken,
  canPlayCardWithAlternateCost,
  canReturnSidelinedNow,
  canTransferMachinePowerNow,
  getBoardCardActivations,
  getBoardCardAttackReadiness,
  getHandCardActivations,
} from '../engine/harnessHelpers';
import {
  findBoardInstance,
  getShelterProvider,
  isBoardCardInactive,
  isSlotLocked,
} from '../engine/reducer';
import { isHiddenCard } from '../engine/projection';
import type { BoardRow, CardDefinition, MatchState, PlayerId } from '../engine/types';
import { getDeclaredFactionCount } from '../engine/zal';
import { isKeywordsReferenceCard } from './cardVisualConfig';
import { FormattedEffectText } from './FormattedEffectText';
import { computeBoardCardStatDiff, type HpVisualTone, type StatDeltaTone } from './statDiff';
import { resolveTokenFace } from './tokenFace';

function inspectorStatPillClass(tone: StatDeltaTone | HpVisualTone): string {
  if (tone === 'buff') {
    return 'border-[#4ADE80]/45 bg-[#4ADE80]/10 text-[#4ADE80]';
  }
  if (tone === 'damaged-buffed') {
    return 'border-[#FBBF24]/45 bg-[#FBBF24]/10 text-[#FBBF24]';
  }
  if (tone === 'debuff') {
    return 'border-[#FB7185]/45 bg-[#FB7185]/10 text-[#FB7185]';
  }
  return 'border-[#334155]/80 bg-[#1E293B]/65 text-[#CBD5E1]';
}

function inspectorSpdPillClass(tone: StatDeltaTone): string {
  if (tone === 'buff') return 'border-[#4ADE80]/50 bg-[#4ADE80]/10 text-[#4ADE80]';
  if (tone === 'debuff') return 'border-[#FB7185]/50 bg-[#FB7185]/10 text-[#FB7185]';
  return 'border-[#D97706]/55 bg-[#78350F]/25 text-[#FBBF24]';
}

function inspectorDurPillClass(tone: StatDeltaTone): string {
  if (tone === 'buff') return 'border-[#4ADE80]/50 bg-[#4ADE80]/10 text-[#4ADE80]';
  if (tone === 'debuff') return 'border-[#FB7185]/50 bg-[#FB7185]/10 text-[#FB7185]';
  return 'border-[#0284C7]/55 bg-[#0C4A6E]/30 text-[#38BDF8]';
}

/**
 * Text-and-stats-only Inspector panel showing "The Other Side" (printed original card)
 * of any token, cardback, or Mimic. Strictly zero card art / images (Hard UI Guardrail #1).
 */
export function TokenOtherSideDetails({
  heading,
  card,
}: {
  heading: string;
  card: CardDefinition;
}) {
  if (isHiddenCard(card)) return null;
  const origUnique = isCardUnique(card);
  const origRepliable = isCardRepliable(card);

  return (
    <div
      aria-label={`${heading}: ${card.name}`}
      className="rounded-md border border-[#38BDF8]/40 bg-[#0B1120]/90 p-2.5 space-y-1.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-1.5">
        <span className="inline-flex items-center gap-1 font-mono text-[10px] font-bold uppercase tracking-wider text-[#7DD3FC]">
          <RotateCcw className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
          <span>{heading}</span>
        </span>
        <span className="font-mono text-[10px] text-[#94A3B8]">
          {card.id} · {card.faction}
          {card.loyaltyLevel !== null ? ` L${card.loyaltyLevel}` : ''}
          {card.region && card.region !== 'None' ? ` · ${card.region}` : ''}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="font-semibold text-[#F8FAFC]">{card.name}</span>
        <span className="rounded border border-[#334155] bg-[#1E293B] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#E2E8F0]">
          {card.type}
        </span>
        {origUnique && (
          <span className="rounded border border-[#F59E0B]/70 bg-[#F59E0B]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#FDE68A]">
            Unique
          </span>
        )}
        {origRepliable && (
          <span className="rounded border border-[#A78BFA]/50 bg-[#1E1B4B]/60 px-1.5 py-0.5 font-mono text-[10px] text-[#DDD6FE]">
            (Re)
          </span>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums text-[#CBD5E1]">
        <span className="rounded border border-[#334155] bg-[#1E293B]/80 px-1.5 py-0.5">
          Cost {card.cost || '0'}
        </span>
        <span className="rounded border border-[#334155] bg-[#1E293B]/80 px-1.5 py-0.5">
          ATK {card.atk ?? '—'}
        </span>
        <span className="rounded border border-[#334155] bg-[#1E293B]/80 px-1.5 py-0.5">
          HP {card.hp ?? '—'}
        </span>
        <span className="rounded border border-[#D97706]/55 bg-[#78350F]/25 px-1.5 py-0.5 text-[#FBBF24]">
          SPD {card.spd ?? 0}
        </span>
        {card.dur !== null && (
          <span className="rounded border border-[#0284C7]/55 bg-[#0C4A6E]/30 px-1.5 py-0.5 text-[#38BDF8]">
            DUR {card.dur}
          </span>
        )}
      </div>

      <div className="rounded border border-[#334155]/70 bg-[#1E293B]/55 px-2.5 py-1.5 text-xs leading-relaxed text-[#CBD5E1]">
        <FormattedEffectText
          text={card.effects}
          layout={card.layout}
          isKeywordsCard={isKeywordsReferenceCard(card)}
          emptyFallback="Textless card."
        />
      </div>
    </div>
  );
}

interface InlineCardDrawerProps {
  match: MatchState;
  playerId: PlayerId;
  selectedBoardInstId: string | null;
  selectedHandIndex: number | null;
  resolvedSelectedHandDef: CardDefinition | null;
  playFutureSide: boolean;
  useAlternateCost: boolean;
  asPurityToken: boolean;
  attachMpOnPlayCount: number;
  cardCatalog: Map<string, CardDefinition>;
  attackingInstId: string | null;
  readOnly?: boolean;
  onCloseBoard: () => void;
  onCloseHand: () => void;
  onToggleFutureSide: (next: boolean) => void;
  onToggleAlternateCost: (next: boolean) => void;
  onTogglePurityToken: (next: boolean) => void;
  onChangeAttachMpOnPlayCount: (next: number) => void;
  onActivateBoardAbility: (player: PlayerId, instanceId: string, abilityId: string) => void;
  onActivateHandAbility: (player: PlayerId, handIndex: number, abilityId: string) => void;
  onConvertHandToMp: (player: PlayerId, handIndex: number) => void;
  onConvertBoardToMp: (player: PlayerId, instanceId: string) => void;
  onOpenAttachMpPrompt: (player: PlayerId, targetInstanceId: string) => void;
  onToggleAttackMode: (instanceId: string) => void;
  onExhaustCrowdMember: (player: PlayerId, instanceId: string, resource: 'CHEER' | 'BOO') => void;
  onReturnSidelinedToFront: (player: PlayerId, instanceId: string) => void;
  onTransferMachinePower: (
    player: PlayerId,
    fromInstanceId: string | 'POOL',
    toInstanceId: string | 'POOL',
    amount: number
  ) => void;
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
  useAlternateCost,
  asPurityToken,
  attachMpOnPlayCount,
  cardCatalog,
  attackingInstId,
  readOnly = false,
  onCloseBoard,
  onCloseHand,
  onToggleFutureSide,
  onToggleAlternateCost,
  onTogglePurityToken,
  onChangeAttachMpOnPlayCount,
  onActivateBoardAbility,
  onActivateHandAbility,
  onConvertHandToMp,
  onConvertBoardToMp,
  onOpenAttachMpPrompt,
  onToggleAttackMode,
  onExhaustCrowdMember,
  onReturnSidelinedToFront,
  onTransferMachinePower,
  onToggleExhaustSandbox,
  onRemoveBoardCardSandbox,
}: InlineCardDrawerProps) {
  const player = match.players[playerId];

  // 1. Selected Board Card belonging to this player
  const boardEntry = selectedBoardInstId ? findBoardInstance(match, selectedBoardInstId) : null;
  if (boardEntry && boardEntry.playerId === playerId) {
    const inst = boardEntry.instance;
    const ownerPlayer = match.players[inst.owner] ?? player;
    const statDiff = computeBoardCardStatDiff(match, playerId, inst);
    const inactive = isBoardCardInactive(inst);
    const shelterProvider = getShelterProvider(match, playerId, inst.instanceId);
    const shelteredNames = inst.shelteredIds
      .map((sid) => {
        const sf = findBoardInstance(match, sid);
        return sf
          ? resolveTokenFace({
              card: sf.instance.card,
              inst: sf.instance,
              ownerPlayer: match.players[sf.instance.owner],
              cardCatalog,
            }).displayName
          : null;
      })
      .filter((n): n is string => Boolean(n));

    const evaluatedAbilities = getBoardCardActivations(match, playerId, inst);
    const attackReadiness = getBoardCardAttackReadiness(match, playerId, inst);
    const reserveHp = getManaBatteryReserveHp(player);
    const hasDrainAbility = evaluatedAbilities.some((e) => e.ability.minAttachedMp !== undefined);
    const tokenInfo = resolveTokenFace({
      card: inst.card,
      inst,
      ownerPlayer,
      cardCatalog,
    });
    const boardCardType = tokenInfo.displayType;
    const boardIsUnique = !tokenInfo.isToken && isCardUnique(inst.card);
    const activeFaction = tokenInfo.activeFaceCard.faction;
    const activeLoyalty = tokenInfo.activeFaceCard.loyaltyLevel;
    const canCrowdExhaust = canExhaustCrowdMemberNow(match, playerId, inst);
    const canReturnSidelined = canReturnSidelinedNow(match, playerId, inst);
    const storeInfo = canTransferMachinePowerNow(match, playerId, inst);

    const canSorcererFieldAction =
      match.stage === 'ACTIVE' &&
      !match.replyChain.active &&
      match.pendingPrompt === null &&
      hasFactionAccess(player, 'Sorcerers', 0, undefined, match) &&
      (match.mode === 'SANDBOX' ||
        (match.activePlayer === playerId && (match.phase === 'G' || match.phase === 'R')));
    const convertFieldOptSpent =
      !hasFactionAccess(player, 'Sorcerers', 4, undefined, match) &&
      (player.optUsed['SORCERERS_FIELD_TO_MP'] ?? 0) >= 1;

    return (
      <div
        role="region"
        aria-label={`${player.name} Selected Card Actions: ${tokenInfo.displayName}`}
        className="rounded-md border border-[#D97706]/80 bg-[#0F172A] p-3 space-y-2.5"
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-1.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <h3 className="text-sm font-semibold text-[#F8FAFC]">{tokenInfo.displayName}</h3>
              <span className="rounded border border-[#334155] bg-[#1E293B] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#E2E8F0]">
                {boardCardType}
              </span>
              {tokenInfo.isToken && (
                <span className="rounded border border-[#D97706]/60 bg-[#D97706]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#FDE68A]">
                  Token
                </span>
              )}
              {boardIsUnique && (
                <span className="rounded border border-[#F59E0B]/70 bg-[#F59E0B]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#FDE68A]">
                  Unique
                </span>
              )}
              <span className="font-mono text-[11px] text-[#94A3B8]">
                {boardEntry.row === 'front' ? 'Front' : 'Back'} #{boardEntry.slotIndex + 1} ·{' '}
                {tokenInfo.isToken
                  ? `${tokenInfo.tokenBadge ?? tokenInfo.displayName}${
                      tokenInfo.otherSideCard ? ` (↺ ${tokenInfo.otherSideCard.name})` : ''
                    }`
                  : inst.card.id}
                {' · '}
                {activeFaction}
                {activeLoyalty !== null ? ` L${activeLoyalty}` : ''}
                {' · '}
                {inactive
                  ? boardEntry.row === 'front'
                    ? 'Inactive · No Block'
                    : 'Inactive'
                  : inst.exhausted
                    ? 'Exhausted'
                    : 'Ready'}
                {!inactive &&
                boardEntry.row === 'front' &&
                statDiff.hp.current === null &&
                !tokenInfo.isToken
                  ? ' · No Block'
                  : ''}
              </span>
            </div>

            <div
              aria-label="Board card stats"
              className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] tabular-nums"
            >
              <span
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${inspectorStatPillClass(statDiff.atk.tone)}`}
              >
                <span>ATK {statDiff.atk.current ?? '—'}</span>
                {statDiff.atk.detailText && (
                  <span className="font-semibold">({statDiff.atk.detailText})</span>
                )}
              </span>

              <span
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${inspectorStatPillClass(statDiff.hp.visualTone)}`}
              >
                <span>
                  HP{' '}
                  {statDiff.hp.current === null
                    ? '—'
                    : statDiff.hp.isDamaged || statDiff.hp.isMaxModified
                      ? `${statDiff.hp.current}/${statDiff.hp.maxHp}`
                      : statDiff.hp.current}
                </span>
                {statDiff.hp.inspectorBreakdown && (
                  <span className="font-semibold">({statDiff.hp.inspectorBreakdown})</span>
                )}
              </span>

              <span
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${inspectorSpdPillClass(statDiff.spd.tone)}`}
              >
                <span>
                  <span className="text-[#FBBF24]">SPD</span> {statDiff.spd.current ?? 0}
                </span>
                {statDiff.spd.detailText && (
                  <span className="font-semibold">({statDiff.spd.detailText})</span>
                )}
              </span>

              <span
                className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 ${inspectorDurPillClass(statDiff.dur.tone)}`}
              >
                <span>
                  <span className="text-[#38BDF8]">DUR</span> {statDiff.dur.current ?? '—'}
                </span>
                {statDiff.dur.detailText && (
                  <span className="font-semibold">({statDiff.dur.detailText})</span>
                )}
              </span>
            </div>

            {inactive && (
              <p className="rounded border border-[#64748B]/70 bg-[#1E293B]/80 px-2.5 py-1.5 text-[11px] leading-snug text-[#CBD5E1]">
                <span className="font-semibold text-[#F8FAFC]">Inactive:</span> Occupies slot &amp;
                can be targeted, buffed, attacked, and destroyed, but card effects are off and it
                cannot attack, activate abilities, or block Front.
              </p>
            )}

            {!inactive &&
              boardEntry.row === 'front' &&
              statDiff.hp.current === null &&
              !tokenInfo.isToken && (
                <p className="rounded border border-[#475569]/70 bg-[#1E293B]/65 px-2.5 py-1 text-[11px] leading-snug text-[#CBD5E1]">
                  <span className="font-semibold text-[#E2E8F0]">
                    No HP — Does not block Front attacks:
                  </span>{' '}
                  Cannot be targeted in standard combat and never blocks attacks against Back cards
                  or Players.
                </p>
              )}

            {(inst.attachedMp.length > 0 ||
              (!tokenInfo.isToken && inst.card.faction === 'Sorcerers') ||
              storeInfo.capacity > 0 ||
              (inst.absorbedCards?.length ?? 0) > 0 ||
              (inst.mergedCards?.length ?? 0) > 0 ||
              (inst.attachedActiveCards?.length ?? 0) > 0 ||
              inst.customFlags?.sidelinedOpponentCard ||
              shelterProvider ||
              shelteredNames.length > 0 ||
              inst.preventDamageCharges > 0 ||
              inst.linkedTargetInstanceId ||
              inst.linkedTargetPlayerId ||
              tokenInfo.isTrueMimic ||
              inst.banishedUnder.length > 0 ||
              inst.markedByInstanceIds.length > 0 ||
              inst.lockedUntilStartOfPlayer ||
              inst.lockedUntilEndOfPlayer ||
              inst.copiedEffectCard ||
              inst.customStringFlags?.outlawFaction ||
              (!tokenInfo.isToken && inst.card.hasLiving) ||
              isSlotLocked(match, playerId, boardEntry.row, boardEntry.slotIndex)) && (
              <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[11px] text-[#94A3B8]">
                {storeInfo.capacity > 0 && (
                  <span className="font-mono text-[#5EEAD4]">
                    Stored Power: {storeInfo.stored}/{storeInfo.capacity} (Pool: {player.resources.machinePower})
                  </span>
                )}
                {inst.customFlags?.sidelinedOpponentCard && (
                  <span className="text-[#38BDF8]">Sidelined in Back (Exhaust in G to return to Front)</span>
                )}
                {(inst.absorbedCards?.length ?? 0) > 0 && (
                  <span className="text-[#E879F9]">
                    Absorbed ({inst.absorbedCards!.length}):{' '}
                    {inst.absorbedCards!
                      .map((c) =>
                        c.faceDownHusk
                          ? `Husk (${(c.card.originalFace ?? c.card).name})`
                          : (c.card.originalFace ?? c.card).name
                      )
                      .join(', ')}
                  </span>
                )}
                {(inst.mergedCards?.length ?? 0) > 0 && (
                  <span className="text-[#5EEAD4]">
                    Merged ({inst.mergedCards!.length}): {inst.mergedCards!.map((c) => c.name).join(', ')}
                  </span>
                )}
                {(inst.attachedActiveCards?.length ?? 0) > 0 && (
                  <span className="text-[#93C5FD]">
                    Attached Active ({inst.attachedActiveCards!.length}):{' '}
                    {inst.attachedActiveCards!.map((a) => a.card.name).join(', ')}
                  </span>
                )}
                {(inst.attachedMp.length > 0 || (!tokenInfo.isToken && inst.card.faction === 'Sorcerers')) && (
                  <span className="font-mono text-[#C084FC]">
                    Attached MP: {inst.attachedMp.length}
                    {inst.attachedMp.length > 0 && (
                      <span className="font-sans text-[#DDD6FE]">
                        {' '}({inst.attachedMp.map((m) => (m.originalFace ?? m).name).join(', ')})
                      </span>
                    )}
                  </span>
                )}
                {inst.copiedEffectCard && (
                  <span className="text-[#F472B6]">
                    Copying: {inst.copiedEffectCard.name}
                  </span>
                )}
                {inst.customStringFlags?.outlawFaction && (
                  <span className="text-[#FB7185]">
                    Outlawed: {inst.customStringFlags.outlawFaction}
                  </span>
                )}
                {!tokenInfo.isToken && inst.card.hasLiving && (
                  <span className="text-[#4ADE80]">Living</span>
                )}
                {tokenInfo.isTrueMimic && inst.mimicOriginalCard && (
                  <span className="text-[#F472B6]">
                    Mimic (orig: {inst.mimicOriginalCard.name})
                  </span>
                )}
                {inst.banishedUnder.length > 0 && (
                  <span className="text-[#FBBF24]">
                    Banished Under: {inst.banishedUnder.map((b) => (b.card.originalFace ?? b.card).name).join(', ')}
                  </span>
                )}
                {inst.markedByInstanceIds.length > 0 && (
                  <span className="text-[#FB7185]">
                    Marked (
                    {inst.markedByInstanceIds
                      .map((id) => findBoardInstance(match, id)?.instance.card.name ?? 'Card')
                      .join(', ')}
                    )
                  </span>
                )}
                {inst.lockedUntilStartOfPlayer && (
                  <span className="text-[#FB7185]">
                    Exhaust-locked until {inst.lockedUntilStartOfPlayer} Start
                  </span>
                )}
                {inst.lockedUntilEndOfPlayer && (
                  <span className="text-[#FB7185]">
                    Exhaust-locked until {inst.lockedUntilEndOfPlayer} End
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

          <button
            type="button"
            onClick={onCloseBoard}
            aria-label={`Close ${tokenInfo.displayName} drawer`}
            className="inline-flex items-center gap-1 rounded border border-[#334155] px-2 py-1 text-[11px] text-[#94A3B8] hover:text-[#F8FAFC] hover:border-[#475569] cursor-pointer shrink-0"
          >
            <X className="h-3 w-3" aria-hidden="true" />
            <span>Close</span>
          </button>
        </div>

        {tokenInfo.displayEffects && (
          <div className="rounded border border-[#334155]/80 bg-[#1E293B]/65 px-2.5 py-2 text-xs leading-relaxed text-[#CBD5E1]">
            <FormattedEffectText
              text={tokenInfo.displayEffects}
              layout={tokenInfo.activeFaceCard.layout}
              isKeywordsCard={isKeywordsReferenceCard(tokenInfo.activeFaceCard)}
            />
          </div>
        )}

        {hasDrainAbility && reserveHp > 0 && (
          <p className="text-[11px] font-mono text-[#38BDF8]">
            Mana Battery Reserve: +{reserveHp} HP usable for Drain
          </p>
        )}

        {/* Inline Action Buttons Row */}
        {!readOnly && (
          <div className="flex flex-wrap items-center gap-2">
            {canCrowdExhaust && (
              <>
                <button
                  type="button"
                  onClick={() => onExhaustCrowdMember(playerId, inst.instanceId, 'CHEER')}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#EA580C] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#F97316] cursor-pointer whitespace-nowrap"
                >
                  <Flame className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Exhaust → +1 Cheer</span>
                </button>
                <button
                  type="button"
                  onClick={() => onExhaustCrowdMember(playerId, inst.instanceId, 'BOO')}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#FB923C]/80 bg-[#7C2D12]/60 px-3 py-1.5 text-xs font-semibold text-[#FFEDD5] hover:bg-[#9A3412] cursor-pointer whitespace-nowrap"
                >
                  <Flame className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Exhaust → +1 Boo</span>
                </button>
              </>
            )}

            {canReturnSidelined && (
              <button
                type="button"
                onClick={() => onReturnSidelinedToFront(playerId, inst.instanceId)}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#0284C7] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0EA5E9] cursor-pointer whitespace-nowrap"
              >
                <ArrowUp className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Exhaust → Return to Front</span>
              </button>
            )}

            {storeInfo.canStore && (
              <>
                <button
                  type="button"
                  onClick={() => onTransferMachinePower(playerId, 'POOL', inst.instanceId, 1)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#0F766E] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#14B8A6] cursor-pointer whitespace-nowrap"
                >
                  <BatteryCharging className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span>Store +1 Power</span>
                </button>
                {Math.min(player.resources.machinePower, storeInfo.capacity - storeInfo.stored) > 1 && (
                  <button
                    type="button"
                    onClick={() =>
                      onTransferMachinePower(
                        playerId,
                        'POOL',
                        inst.instanceId,
                        Math.min(player.resources.machinePower, storeInfo.capacity - storeInfo.stored)
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#14B8A6]/70 bg-[#0F766E]/30 px-2.5 py-1.5 text-xs font-medium text-[#CCFBF1] hover:bg-[#0F766E]/50 cursor-pointer whitespace-nowrap"
                  >
                    <span>Fill Store</span>
                  </button>
                )}
              </>
            )}

            {storeInfo.canWithdraw && (
              <button
                type="button"
                onClick={() => onTransferMachinePower(playerId, inst.instanceId, 'POOL', 1)}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#14B8A6]/70 bg-[#134E4A]/50 px-3 py-1.5 text-xs font-medium text-[#CCFBF1] hover:bg-[#115E59] cursor-pointer whitespace-nowrap"
              >
                <span>Withdraw 1 Power</span>
              </button>
            )}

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
              !tokenInfo.isToken &&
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
        )}

        {/* Dedicated "Other Side" panel for tokens, Mimic, and Chronites Past/Future — zero art per Hard Guardrail #1 */}
        {tokenInfo.otherSideCard && (
          <TokenOtherSideDetails
            heading={tokenInfo.otherSideHeading ?? 'Other Side (Original Card)'}
            card={tokenInfo.otherSideCard}
          />
        )}
      </div>
    );
  }

  // 2. Selected Hand Card belonging to this player
  if (
    match.mode === 'MATCH' &&
    selectedHandIndex !== null &&
    resolvedSelectedHandDef &&
    !isHiddenCard(resolvedSelectedHandDef)
  ) {
    const tokenInfo = resolveTokenFace({
      card: resolvedSelectedHandDef,
      ownerPlayer: player,
      cardCatalog,
    });
    const isMp = tokenInfo.tokenKind === 'MP';
    const isVoid = tokenInfo.tokenKind === 'VOID';
    const isHandToken = tokenInfo.isToken;

    const baseKingdomLv =
      !isHandToken && resolvedSelectedHandDef.faction === 'Kingdom'
        ? parseKingdomLevelCost(resolvedSelectedHandDef.cost)
        : null;
    const effKingdomLv =
      baseKingdomLv !== null ? computeEffectiveKingdomLvCost(player, resolvedSelectedHandDef) : null;

    const canFlipToMp =
      !isMp &&
      !isVoid &&
      hasFactionAccess(player, 'Sorcerers', 0, undefined, match) &&
      match.stage === 'ACTIVE' &&
      !match.replyChain.active &&
      match.pendingPrompt === null &&
      match.activePlayer === playerId &&
      (match.phase === 'G' || match.phase === 'R');

    const baseCard = player.hand[selectedHandIndex];
    const canSwitchFuture =
      baseCard &&
      !baseCard.isMpCard &&
      !isHandToken &&
      hasFactionAccess(player, 'Chronites', 2, undefined, match) &&
      cardHasFaction(baseCard, 'Chronites') &&
      baseCard.linkedCardId !== null &&
      cardCatalog.has(baseCard.linkedCardId);
    const futureDef =
      canSwitchFuture && baseCard?.linkedCardId
        ? cardCatalog.get(baseCard.linkedCardId) ?? null
        : null;
    const canUseAltCost = canPlayCardWithAlternateCost(match, playerId, resolvedSelectedHandDef);
    const canUsePurity = canPlayCardAsPurityToken(match, playerId, resolvedSelectedHandDef);
    const effHandCost = getEffectivePlayCost(match, player, resolvedSelectedHandDef, {
      useAlternateCost,
      asPurityToken,
    });
    const batteryReserveMp = getManaBatteryReserveHp(player);
    const mpReservedForPlayCost = Math.max(
      0,
      effHandCost.sorcererMp - batteryReserveMp - player.resources.sorcererMp
    );
    const availableAttachMp =
      !isMp &&
      !isVoid &&
      cardHasFaction(resolvedSelectedHandDef, 'Sorcerers') &&
      hasFactionAccess(player, 'Sorcerers', 0, undefined, match)
        ? Math.max(0, getHandMpCardsCount(player) - mpReservedForPlayCost)
        : 0;
    const handCardType = tokenInfo.displayType;
    const handIsUnique = !isHandToken && isCardUnique(resolvedSelectedHandDef);

    const evaluatedHandAbilities = !isMp && !isVoid
      ? getHandCardActivations(match, playerId, resolvedSelectedHandDef, cardCatalog)
      : [];

    return (
      <div
        role="region"
        aria-label={`${player.name} Selected Hand Card: ${tokenInfo.displayName}`}
        className={`rounded-md border bg-[#0F172A] p-3 space-y-2 ${
          isMp ? 'border-[#A855F7]/80' : 'border-[#D97706]/80'
        }`}
      >
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <h3 className="text-sm font-semibold text-[#F8FAFC]">
                {tokenInfo.displayName}
              </h3>
              <span className="rounded border border-[#334155] bg-[#1E293B] px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#E2E8F0]">
                {handCardType}
              </span>
              {isHandToken && (
                <span className="rounded border border-[#D97706]/60 bg-[#D97706]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#FDE68A]">
                  Token
                </span>
              )}
              {handIsUnique && (
                <span className="rounded border border-[#F59E0B]/70 bg-[#F59E0B]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#FDE68A]">
                  Unique
                </span>
              )}
              <span className="font-mono text-[11px] text-[#94A3B8]">
                Hand ·{' '}
                {isHandToken
                  ? `${tokenInfo.tokenBadge ?? tokenInfo.displayName}${
                      tokenInfo.otherSideCard ? ` (↺ ${tokenInfo.otherSideCard.name})` : ''
                    }`
                  : resolvedSelectedHandDef.id}{' '}
                · {tokenInfo.activeFaceCard.faction}
                {tokenInfo.activeFaceCard.loyaltyLevel !== null
                  ? ` L${tokenInfo.activeFaceCard.loyaltyLevel}`
                  : ''}
              </span>
              {!isMp && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono text-[11px] tabular-nums text-[#CBD5E1]">
                    Cost{' '}
                    {baseKingdomLv !== null && effKingdomLv !== null && effKingdomLv < baseKingdomLv
                      ? `LV${baseKingdomLv}→LV${effKingdomLv}`
                      : tokenInfo.activeFaceCard.cost || '0'}{' '}
                    {tokenInfo.activeFaceCard.region !== 'None'
                      ? `· ${tokenInfo.activeFaceCard.region} `
                      : ''}
                    · {tokenInfo.activeFaceCard.atk ?? '—'}/
                    {tokenInfo.activeFaceCard.hp ?? '—'} ·{' '}
                    <span className="text-[#FBBF24]">
                      SPD {getEffectiveSpdInState(match, tokenInfo.activeFaceCard, playerId)}
                    </span>
                    {tokenInfo.activeFaceCard.dur !== null && (
                      <>
                        {' · '}
                        <span className="text-[#38BDF8]">DUR {tokenInfo.activeFaceCard.dur}</span>
                      </>
                    )}
                    {!isHandToken && isCardRepliable(resolvedSelectedHandDef) ? ' · (Re)' : ''}
                  </span>
                </>
              )}
            </div>
          </div>

          <button
            type="button"
            onClick={onCloseHand}
            aria-label={`${readOnly ? 'Close' : 'Cancel selection of'} ${tokenInfo.displayName}`}
            className="inline-flex items-center gap-1 rounded border border-[#334155] px-2 py-1 text-[11px] text-[#94A3B8] hover:text-[#F8FAFC] hover:border-[#475569] cursor-pointer shrink-0"
          >
            <X className="h-3 w-3" aria-hidden="true" />
            <span>{readOnly ? 'Close' : 'Cancel'}</span>
          </button>
        </div>

        {isMp ? (
          <p className="text-xs text-[#C084FC]">
            {readOnly
              ? `Counts as 1 MP while in ${player.name}'s hand.`
              : `Counts as 1 MP while in hand. Click a highlighted Sorcerer card on ${player.name}'s board to Attach, or keep in hand to pay MP costs.`}
          </p>
        ) : (
          <>
            {tokenInfo.displayEffects && (
              <div className="rounded border border-[#334155]/80 bg-[#1E293B]/65 px-2.5 py-2 text-xs leading-relaxed text-[#CBD5E1]">
                <FormattedEffectText
                  text={tokenInfo.displayEffects}
                  layout={tokenInfo.activeFaceCard.layout}
                  isKeywordsCard={isKeywordsReferenceCard(tokenInfo.activeFaceCard)}
                />
              </div>
            )}

            {!readOnly && (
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

                {canUseAltCost && (
                  <button
                    type="button"
                    onClick={() => onToggleAlternateCost(!useAlternateCost)}
                    className={`rounded-md border px-3 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap ${
                      useAlternateCost
                        ? 'border-[#16A34A] bg-[#16A34A]/20 text-[#86EFAC]'
                        : 'border-[#334155] bg-[#1E293B] text-[#CBD5E1] hover:border-[#475569]'
                    }`}
                  >
                    {useAlternateCost ? 'Using Alternate Cost' : 'Use Alternate Cost'}
                  </button>
                )}

                {canUsePurity && (() => {
                  const purityTokenStat = getDeclaredFactionCount(player) === 0 ? '2/2' : '1/1';
                  return (
                    <button
                      type="button"
                      onClick={() => onTogglePurityToken(!asPurityToken)}
                      className={`rounded-md border px-3 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap ${
                        asPurityToken
                          ? 'border-[#E2E8F0] bg-[#E2E8F0]/20 text-[#F8FAFC]'
                          : 'border-[#334155] bg-[#1E293B] text-[#CBD5E1] hover:border-[#475569]'
                      }`}
                    >
                      {asPurityToken
                        ? `Playing as ${purityTokenStat} Purity Token (Front)`
                        : `Play as Purity Token (${purityTokenStat})`}
                    </button>
                  );
                })()}

                {availableAttachMp > 0 && !asPurityToken && !isVoid && (
                  <div className="inline-flex items-center gap-1 rounded-md border border-[#A855F7]/60 bg-[#2E1065]/30 px-2 py-1 text-xs text-[#E9D5FF]">
                    <span>Attach MP on play:</span>
                    <button
                      type="button"
                      disabled={attachMpOnPlayCount <= 0}
                      onClick={() => onChangeAttachMpOnPlayCount(Math.max(0, attachMpOnPlayCount - 1))}
                      className="h-5 w-5 rounded border border-[#A855F7]/60 font-mono disabled:opacity-35 cursor-pointer"
                    >
                      -
                    </button>
                    <span className="font-mono tabular-nums w-4 text-center">{attachMpOnPlayCount}</span>
                    <button
                      type="button"
                      disabled={attachMpOnPlayCount >= availableAttachMp}
                      onClick={() =>
                        onChangeAttachMpOnPlayCount(Math.min(availableAttachMp, attachMpOnPlayCount + 1))
                      }
                      className="h-5 w-5 rounded border border-[#A855F7]/60 font-mono disabled:opacity-35 cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                )}

                {(!isVoid || asPurityToken) && (
                  <span className="text-xs text-[#D97706]">
                    Click a highlighted {asPurityToken ? 'Front' : resolvedSelectedHandDef.region} slot above to play.
                  </span>
                )}
              </div>
            )}
          </>
        )}

        {/* Dedicated "Other Side" panel for hand tokens (MP, Void, Husk) and Chronites Past/Future — zero art per Hard Guardrail #1 */}
        {tokenInfo.otherSideCard && (
          <TokenOtherSideDetails
            heading={tokenInfo.otherSideHeading ?? 'Other Side (Original Card)'}
            card={tokenInfo.otherSideCard}
          />
        )}
      </div>
    );
  }

  return null;
}
