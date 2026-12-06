import { useMemo, useState } from 'react';
import { Layers, RotateCcw, Sparkles, Swords, Trophy, Undo2, Zap } from 'lucide-react';
import {
  getBoardAbilitiesForCard,
  getCardScript,
  getHandAbilitiesForCard,
} from '../engine/effects';
import {
  FACTION_COLORS,
  NON_ZAL_FACTIONS,
  computeEffectiveKingdomLvCost,
  getBoardTopology,
  getEffectiveSpd,
  getEndPhaseHandLimit,
  getHandMpCardsCount,
  getLeadingLoyalty,
  getManaBatteryReserveHp,
  getReanimatorHandPlayLimit,
  isCardRepliable,
  isRowAllowedForCard,
  parseKingdomLevelCost,
  validateLoyalty,
} from '../engine/factions';
import {
  PHASE_LABELS,
  PHASE_SEQUENCE,
  createInitialMatchState,
  dispatchMatchAction,
  findBoardInstance,
  getAttackLegality,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  getOblivionAbilitiesForCard,
  getShelterProvider,
  isBoardCardInactive,
  isSlotLocked,
} from '../engine/reducer';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  DeckList,
  FactionRuleActionId,
  MatchAction,
  MatchState,
  PlayerId,
} from '../engine/types';
import type { RemnantsDataset } from '../data/tabs';
import { DeckSetupPanel } from './DeckSetupPanel';
import { EffectPromptPanel } from './EffectPromptPanel';
import { HandZone } from './HandZone';

interface RulesHarnessViewProps {
  dataset: RemnantsDataset;
  starterDecks: DeckList[];
  customDecks: DeckList[];
  selectedP1DeckId: string;
  selectedP2DeckId: string;
  onSelectP1DeckId: (deckId: string) => void;
  onSelectP2DeckId: (deckId: string) => void;
  onOpenDeckBuilder: (playerId: PlayerId | null, deckId?: string) => void;
}

export function RulesHarnessView({
  dataset,
  starterDecks,
  customDecks,
  selectedP1DeckId,
  selectedP2DeckId,
  onSelectP1DeckId,
  onSelectP2DeckId,
  onOpenDeckBuilder,
}: RulesHarnessViewProps) {
  const [match, setMatch] = useState<MatchState>(() =>
    createInitialMatchState(undefined, undefined, 'MATCH')
  );
  // Match mode hand card selection
  const [selectedHandCard, setSelectedHandCard] = useState<{
    player: PlayerId;
    handIndex: number;
  } | null>(null);
  const [playFutureSide, setPlayFutureSide] = useState(false);

  const [selectedBoardInstId, setSelectedBoardInstId] = useState<string | null>(null);
  const [attackingInstId, setAttackingInstId] = useState<string | null>(null);
  const [editingLoyaltyFor, setEditingLoyaltyFor] = useState<PlayerId | null>(null);
  const [logNewestFirst, setLogNewestFirst] = useState(true);

  const cardCatalog = useMemo(
    () => new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c])),
    [dataset.cards]
  );

  const dispatch = (action: MatchAction) => {
    setMatch((prev) => dispatchMatchAction(prev, action, cardCatalog));
  };

  const actingPlayerId: PlayerId = match.priorityPlayer;
  const actingPlayer = match.players[actingPlayerId];

  // Resolve the currently selected hand card definition (accounting for Chronites L2+ Future toggle)
  const resolvedSelectedHandDef: CardDefinition | null = useMemo(() => {
    if (!selectedHandCard) return null;
    const hand = match.players[selectedHandCard.player].hand;
    const base = hand[selectedHandCard.handIndex];
    if (!base) return null;
    if (
      playFutureSide &&
      (match.players[selectedHandCard.player].loyalty.Chronites ?? 0) >= 2 &&
      base.faction === 'Chronites' &&
      base.linkedCardId &&
      cardCatalog.has(base.linkedCardId)
    ) {
      return cardCatalog.get(base.linkedCardId)!;
    }
    return base;
  }, [selectedHandCard, match.players, playFutureSide, cardCatalog]);

  const isAttachingHandMp =
    match.mode === 'MATCH' &&
    selectedHandCard !== null &&
    Boolean(resolvedSelectedHandDef?.isMpCard);

  const activePlacementCard: CardDefinition | null = isAttachingHandMp
    ? null
    : resolvedSelectedHandDef;
  const activePlacementOwner: PlayerId | null = isAttachingHandMp
    ? null
    : selectedHandCard?.player ?? null;

  const inspectedBoardEntry = useMemo(
    () => (selectedBoardInstId ? findBoardInstance(match, selectedBoardInstId) : null),
    [match, selectedBoardInstId]
  );

  const clearSelections = () => {
    setSelectedHandCard(null);
    setPlayFutureSide(false);
    setSelectedBoardInstId(null);
    setAttackingInstId(null);
  };

  const handleStartMatch = (
    p1Deck: DeckList,
    p2Deck: DeckList,
    firstPlayer: PlayerId,
    seed: number
  ) => {
    clearSelections();
    dispatch({ type: 'START_MATCH', p1Deck, p2Deck, firstPlayer, seed });
  };

  const handleSlotClick = (
    owner: PlayerId,
    row: BoardRow,
    slotIndex: number,
    existing: BoardCardInstance | null
  ) => {
    // 1. Attack targeting mode
    if (attackingInstId) {
      if (existing) {
        dispatch({
          type: 'DECLARE_ATTACK',
          player: actingPlayerId,
          attackerInstanceId: attackingInstId,
          targetPlayer: owner,
          targetInstanceId: existing.instanceId,
        });
        setAttackingInstId(null);
      }
      return;
    }

    // 1.5. Match Mode: Attach selected facedown MP card to own Sorcerer board card
    if (
      isAttachingHandMp &&
      selectedHandCard &&
      owner === selectedHandCard.player &&
      existing !== null &&
      existing.card.faction === 'Sorcerers'
    ) {
      dispatch({
        type: 'ATTACH_MP_TO_BOARD_CARD',
        player: selectedHandCard.player,
        handIndex: selectedHandCard.handIndex,
        targetInstanceId: existing.instanceId,
      });
      setSelectedHandCard(null);
      setPlayFutureSide(false);
      return;
    }

    // 2. Match Mode: place selected hand card onto own open slot
    if (
      match.mode === 'MATCH' &&
      selectedHandCard &&
      !isAttachingHandMp &&
      owner === selectedHandCard.player &&
      existing === null
    ) {
      dispatch({
        type: 'PLAY_FROM_HAND',
        player: selectedHandCard.player,
        handIndex: selectedHandCard.handIndex,
        row,
        slotIndex,
        playFutureSide,
      });
      setSelectedHandCard(null);
      setPlayFutureSide(false);
      return;
    }

    // 3. Inspect clicked board card
    if (existing) {
      setSelectedBoardInstId(existing.instanceId);
      setSelectedHandCard(null);
      setPlayFutureSide(false);
    } else {
      setSelectedBoardInstId(null);
    }
  };

  const getAvailableFactionRuleButtons = (
    playerId: PlayerId
  ): Array<{ ruleId: FactionRuleActionId; label: string; enabled: boolean }> => {
    if (match.stage !== 'ACTIVE' || match.activePlayer !== playerId || match.replyChain.active) {
      return [];
    }
    const p = match.players[playerId];
    const buttons: Array<{ ruleId: FactionRuleActionId; label: string; enabled: boolean }> = [];

    if (match.phase === 'S' && (p.loyalty.Machines ?? 0) >= 1) {
      buttons.push({
        ruleId: 'MACHINES_S_GENERATE',
        label: 'S (Use): +1M / +4P',
        enabled: (p.optUsed['MACHINES_S_GENERATE'] ?? 0) < 1,
      });
    }
    if (match.phase === 'S' && (p.loyalty.Kingdom ?? 0) >= 2) {
      buttons.push({
        ruleId: 'KINGDOM_S_LEVEL_UP',
        label: 'L2 S (Use): +1 LV (Skip Draw/Battle)',
        enabled: (p.optUsed['KINGDOM_S_LEVEL_UP'] ?? 0) < 1,
      });
    }
    if ((match.phase === 'G' || match.phase === 'R') && (p.loyalty.Arena ?? 0) >= 1) {
      const maxUses = (p.loyalty.Arena ?? 0) >= 2 ? 2 : 1;
      const used =
        (p.optUsed['ARENA_GR_BOOS_TO_CHEER'] ?? 0) +
        (p.optUsed['ARENA_GR_CHEERS_TO_BOO'] ?? 0);
      buttons.push({
        ruleId: 'ARENA_GR_BOOS_TO_CHEER',
        label: 'G/R (Use): 2B → +1C',
        enabled: used < maxUses && p.resources.arenaBoos >= 2,
      });
      buttons.push({
        ruleId: 'ARENA_GR_CHEERS_TO_BOO',
        label: 'G/R (Use): 2C → +1B',
        enabled: used < maxUses && p.resources.arenaCheers >= 2,
      });
    }
    if ((match.phase === 'G' || match.phase === 'R') && (p.loyalty.Sorcerers ?? 0) >= 1) {
      buttons.push({
        ruleId: 'SORCERERS_GR_DISCARD_3MP_DRAW_1',
        label: 'G/R (Use): 3 Hand MP → Draw 1',
        enabled: getHandMpCardsCount(p) + p.resources.sorcererMp >= 3 && p.deck.length > 0,
      });
    }
    if (match.phase === 'E' && (p.loyalty.Kingdom ?? 0) >= 1 && !p.kingdomLeveledThisTurn) {
      const hasEligibleDiscard = p.hand.some(
        (c) =>
          !c.isMpCard &&
          c.faction === 'Kingdom' &&
          (parseKingdomLevelCost(c.cost) ?? 0) >= p.resources.kingdomLv
      );
      buttons.push({
        ruleId: 'KINGDOM_E_DISCARD_LEVEL',
        label: `E (Use): Discard LV${p.resources.kingdomLv}+ → +1 LV`,
        enabled: (p.optUsed['KINGDOM_E_DISCARD_LEVEL'] ?? 0) < 1 && hasEligibleDiscard,
      });
    }

    return buttons;
  };

  const renderPlayerBoard = (playerId: PlayerId, flipRowOrder: boolean) => {
    const player = match.players[playerId];
    const loyaltyInfo = validateLoyalty(player.loyalty);
    const topology = getBoardTopology(player.loyalty);
    const leadingFaction = getLeadingLoyalty(player.loyalty, player.leadingLoyaltyOrder);
    const accentColor = leadingFaction ? FACTION_COLORS[leadingFaction] : '#64748B';

    const isPriority = match.priorityPlayer === playerId;
    const isActiveTurn = match.activePlayer === playerId;
    const isEditingLoyalty = editingLoyaltyFor === playerId;
    const factionButtons = getAvailableFactionRuleButtons(playerId);

    const declaredSummary =
      loyaltyInfo.declaredFactions.length > 0
        ? player.leadingLoyaltyOrder.map((f) => `${f} L${player.loyalty[f]}`).join(' · ')
        : 'Mono-Zal (0 declared)';

    const directAttackCheck = attackingInstId
      ? getAttackLegality(match, actingPlayerId, attackingInstId, playerId, null)
      : null;

    const rowsToRender: Array<{
      row: BoardRow;
      label: string;
      slots: Array<BoardCardInstance | null>;
    }> = flipRowOrder
      ? [
          { row: 'back', label: topology.backLabel, slots: player.backSlots },
          { row: 'front', label: topology.frontLabel, slots: player.frontSlots },
        ]
      : [
          { row: 'front', label: topology.frontLabel, slots: player.frontSlots },
          { row: 'back', label: topology.backLabel, slots: player.backSlots },
        ];

    return (
      <section
        aria-label={`${player.name} field`}
        style={{ borderLeftWidth: '4px', borderLeftColor: accentColor }}
        className={`rounded-lg border p-3 space-y-2.5 transition-colors ${
          isPriority
            ? 'border-[#D97706] bg-[#1E293B]'
            : 'border-[#334155] bg-[#1E293B]/75'
        }`}
      >
        {/* Player Header Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <h2 className="font-semibold text-[#F8FAFC]">{player.name}</h2>
              {match.mode === 'MATCH' && (
                <span className="text-xs text-[#94A3B8]">({player.deckName})</span>
              )}
              <span aria-hidden="true" className="text-[#475569]">·</span>
              <span className="font-mono tabular-nums font-semibold text-[#F8FAFC]">
                HP {player.life}
              </span>
              {match.mode === 'SANDBOX' && (
                <span className="inline-flex items-center gap-1">
                  <button
                    type="button"
                    aria-label={`Decrease HP for ${player.name}`}
                    onClick={() => dispatch({ type: 'ADJUST_LIFE', player: playerId, delta: -1 })}
                    className="h-5 w-5 rounded border border-[#334155] bg-[#0F172A] font-mono text-[11px] text-[#CBD5E1] cursor-pointer"
                  >
                    -
                  </button>
                  <button
                    type="button"
                    aria-label={`Increase HP for ${player.name}`}
                    onClick={() => dispatch({ type: 'ADJUST_LIFE', player: playerId, delta: 1 })}
                    className="h-5 w-5 rounded border border-[#334155] bg-[#0F172A] font-mono text-[11px] text-[#CBD5E1] cursor-pointer"
                  >
                    +
                  </button>
                </span>
              )}
              <span aria-hidden="true" className="text-[#475569]">·</span>
              <span className="text-xs text-[#94A3B8]">
                {isActiveTurn ? 'Active Turn' : 'Opposing Turn'}
                {isPriority ? ' · Has Priority' : ''}
              </span>
            </div>
            <p className="text-xs text-[#94A3B8]">
              {declaredSummary} · Zal Tax{' '}
              <span className="font-mono tabular-nums text-[#CBD5E1]">T={loyaltyInfo.zalTax}</span>
              {match.mode === 'MATCH' ? (
                <>
                  {' '}· Hand Limit{' '}
                  <span className="font-mono tabular-nums text-[#CBD5E1]">
                    {getEndPhaseHandLimit(player)}
                  </span>
                </>
              ) : (
                <>
                  {' '}· Discard{' '}
                  <span className="font-mono tabular-nums text-[#CBD5E1]">
                    {player.discard.length}
                  </span>
                </>
              )}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {attackingInstId && playerId !== actingPlayerId && (
              <button
                type="button"
                onClick={() => {
                  dispatch({
                    type: 'DECLARE_ATTACK',
                    player: actingPlayerId,
                    attackerInstanceId: attackingInstId,
                    targetPlayer: playerId,
                    targetInstanceId: null,
                  });
                  setAttackingInstId(null);
                }}
                className={`rounded-md border px-3 py-1.5 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                  directAttackCheck?.legal
                    ? 'border-[#DC2626] bg-[#DC2626]/20 text-[#FCA5A5] hover:bg-[#DC2626]/30'
                    : 'border-[#334155] bg-[#0F172A] text-[#94A3B8]'
                }`}
              >
                {directAttackCheck?.legal
                  ? `Attack ${player.name} Directly`
                  : directAttackCheck?.reason?.includes('First-turn')
                    ? 'Blocked (Turn 1 Rule)'
                    : 'Direct Attack Protected'}
              </button>
            )}

            {match.mode === 'SANDBOX' && (
              <button
                type="button"
                onClick={() => setEditingLoyaltyFor(isEditingLoyalty ? null : playerId)}
                aria-expanded={isEditingLoyalty}
                className="rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:border-[#475569] hover:text-[#F8FAFC] whitespace-nowrap cursor-pointer"
              >
                {isEditingLoyalty ? 'Done Loyalty' : `Loyalty (${loyaltyInfo.totalPoints}/4)`}
              </button>
            )}
          </div>
        </div>

        {/* Active Faction Resource Bar & Phase OPT Rule Triggers */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-y border-[#334155] py-1.5 text-xs">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {player.loyalty.Kingdom > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="text-[#94A3B8]">LV</span>
                {match.mode === 'SANDBOX' && (
                  <button
                    type="button"
                    aria-label={`Decrease Kingdom LV for ${player.name}`}
                    onClick={() =>
                      dispatch({ type: 'ADJUST_RESOURCE', player: playerId, key: 'kingdomLv', delta: -1 })
                    }
                    className="h-5 w-5 rounded border border-[#334155] bg-[#0F172A] font-mono text-[#CBD5E1] cursor-pointer"
                  >
                    -
                  </button>
                )}
                <span className="font-mono tabular-nums font-semibold text-[#F8FAFC]">
                  {player.resources.kingdomLv}
                </span>
                {match.mode === 'SANDBOX' && (
                  <button
                    type="button"
                    aria-label={`Increase Kingdom LV for ${player.name}`}
                    onClick={() =>
                      dispatch({ type: 'ADJUST_RESOURCE', player: playerId, key: 'kingdomLv', delta: 1 })
                    }
                    className="h-5 w-5 rounded border border-[#334155] bg-[#0F172A] font-mono text-[#CBD5E1] cursor-pointer"
                  >
                    +
                  </button>
                )}
                {player.kingdomLeveledThisTurn && (
                  <span className="text-[11px] text-[#16A34A]">(Leveled)</span>
                )}
                {player.activePayDiscount && (
                  <span className="text-[11px] font-medium text-[#34D399]">
                    · Pay -{player.activePayDiscount.amount} ({player.activePayDiscount.sourceName})
                  </span>
                )}
              </div>
            )}

            {player.loyalty.Sorcerers > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono tabular-nums text-[#C084FC]">
                  Hand MP: <span className="font-semibold text-[#E9D5FF]">{getHandMpCardsCount(player)}</span>
                </span>
                {getManaBatteryReserveHp(player) > 0 && (
                  <span className="font-mono tabular-nums text-[#94A3B8]">
                    Battery: {getManaBatteryReserveHp(player)}
                  </span>
                )}
                {(match.mode === 'SANDBOX' || player.resources.sorcererMp > 0) && (
                  <div className="flex items-center gap-1">
                    <span className="text-[#94A3B8]">Pool</span>
                    {match.mode === 'SANDBOX' && (
                      <button
                        type="button"
                        aria-label={`Decrease MP for ${player.name}`}
                        onClick={() =>
                          dispatch({ type: 'ADJUST_RESOURCE', player: playerId, key: 'sorcererMp', delta: -1 })
                        }
                        className="h-5 w-5 rounded border border-[#334155] bg-[#0F172A] font-mono text-[#CBD5E1] cursor-pointer"
                      >
                        -
                      </button>
                    )}
                    <span className="font-mono tabular-nums font-semibold text-[#F8FAFC]">
                      {player.resources.sorcererMp}
                    </span>
                    {match.mode === 'SANDBOX' && (
                      <button
                        type="button"
                        aria-label={`Increase MP for ${player.name}`}
                        onClick={() =>
                          dispatch({ type: 'ADJUST_RESOURCE', player: playerId, key: 'sorcererMp', delta: 1 })
                        }
                        className="h-5 w-5 rounded border border-[#334155] bg-[#0F172A] font-mono text-[#CBD5E1] cursor-pointer"
                      >
                        +
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}

            {player.loyalty.Machines > 0 && (
              <span className="font-mono tabular-nums text-[#CBD5E1]">
                M: {player.resources.machineMaterial} · P: {player.resources.machinePower}
              </span>
            )}

            {player.loyalty.Arena > 0 && (
              <span className="font-mono tabular-nums text-[#CBD5E1]">
                Cheers: {player.resources.arenaCheers} · Boos: {player.resources.arenaBoos} · Cap:{' '}
                {topology.arenaFrontCap}
              </span>
            )}

            {player.loyalty.Reanimators > 0 && (
              <span className="font-mono tabular-nums text-[#94A3B8]">
                Reanimator Plays: {player.reanimatorHandPlaysThisTurn}/
                {getReanimatorHandPlayLimit(player)}
              </span>
            )}

            {player.loyalty.Chronites >= 4 && (
              <span className="font-mono text-[#D97706]">Chronites L4: Min SPD 1</span>
            )}

            {match.discardToOblivionAuras.some(
              (a) => a.targetPlayer === 'ALL' || a.targetPlayer === playerId
            ) && (
              <span className="font-mono text-[#F472B6]">Void Anchor: Discard→Oblivion</span>
            )}
          </div>

          {/* Active Phase OPT Faction Rules */}
          {factionButtons.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5">
              {factionButtons.map((btn) => (
                <button
                  key={btn.ruleId}
                  type="button"
                  disabled={!btn.enabled}
                  onClick={() =>
                    dispatch({
                      type: 'ACTIVATE_FACTION_RULE',
                      player: playerId,
                      ruleId: btn.ruleId,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded border border-[#D97706]/70 bg-[#D97706]/15 px-2.5 py-1 text-[11px] font-medium text-[#FDE68A] hover:bg-[#D97706]/25 disabled:opacity-40 cursor-pointer whitespace-nowrap"
                >
                  <Zap className="h-3 w-3" aria-hidden="true" />
                  <span>{btn.label}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Inline 4-Point Loyalty Allocator (Sandbox Mode) */}
        {match.mode === 'SANDBOX' && isEditingLoyalty && (
          <div className="rounded-md border border-[#334155] bg-[#0F172A] p-3 space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-medium text-[#F8FAFC]">
                4-Point Loyalty Allocation ({player.name})
              </span>
              <span className="font-mono tabular-nums text-[#94A3B8]">
                Used {loyaltyInfo.totalPoints} / 4 · Zal Tax T = {loyaltyInfo.zalTax}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {NON_ZAL_FACTIONS.map((faction) => {
                const lvl = player.loyalty[faction];
                return (
                  <div
                    key={faction}
                    className="flex items-center justify-between gap-2 rounded border border-[#334155] bg-[#1E293B] px-2.5 py-1.5 text-xs"
                  >
                    <span className="truncate text-[#CBD5E1]">{faction}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        aria-label={`Decrease ${faction} Loyalty for ${player.name}`}
                        disabled={lvl <= 0}
                        onClick={() =>
                          dispatch({
                            type: 'SET_LOYALTY',
                            player: playerId,
                            faction,
                            level: lvl - 1,
                          })
                        }
                        className="h-6 w-6 rounded border border-[#334155] bg-[#0F172A] font-mono text-[#CBD5E1] disabled:opacity-40 cursor-pointer"
                      >
                        -
                      </button>
                      <span className="w-5 text-center font-mono tabular-nums text-[#F8FAFC]">
                        {lvl}
                      </span>
                      <button
                        type="button"
                        aria-label={`Increase ${faction} Loyalty for ${player.name}`}
                        disabled={loyaltyInfo.totalPoints >= 4}
                        onClick={() =>
                          dispatch({
                            type: 'SET_LOYALTY',
                            player: playerId,
                            faction,
                            level: lvl + 1,
                          })
                        }
                        className="h-6 w-6 rounded border border-[#334155] bg-[#0F172A] font-mono text-[#CBD5E1] disabled:opacity-40 cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* 5x2 Spatial Slots */}
        <div className="space-y-2.5">
          {rowsToRender.map(({ row, label, slots }) => (
            <div key={row} className="space-y-1">
              <div className="flex items-center justify-between text-xs text-[#94A3B8]">
                <span>{label}</span>
                <span className="font-mono tabular-nums">
                  {slots.filter(Boolean).length} / {slots.length} occupied
                </span>
              </div>
              <div className="grid grid-cols-5 gap-2">
                {slots.map((inst, idx) => {
                  const slotLocked = isSlotLocked(match, playerId, row, idx);
                  const isPlaceableTarget =
                    !slotLocked &&
                    activePlacementCard !== null &&
                    activePlacementOwner === playerId &&
                    inst === null &&
                    isRowAllowedForCard(activePlacementCard, row);

                  const isAttachMpTarget =
                    isAttachingHandMp &&
                    selectedHandCard?.player === playerId &&
                    inst !== null &&
                    inst.card.faction === 'Sorcerers' &&
                    (match.mode === 'SANDBOX' || inst.attachedMp.length === 0);

                  const attackTargetCheck =
                    attackingInstId && inst
                      ? getAttackLegality(match, actingPlayerId, attackingInstId, playerId, inst.instanceId)
                      : null;

                  const isSelected =
                    (inst && inst.instanceId === selectedBoardInstId) ||
                    (inst && inst.instanceId === attackingInstId);

                  const effAtk = inst ? getEffectiveBoardAtk(match, playerId, inst) : null;
                  const effHp = inst ? getEffectiveBoardHp(inst) : null;
                  const inactive = inst ? isBoardCardInactive(inst) : false;
                  const shelterProvider = inst ? getShelterProvider(match, playerId, inst.instanceId) : null;

                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleSlotClick(playerId, row, idx, inst)}
                      aria-label={`${player.name} ${label} Slot ${idx + 1} — ${
                        inst ? inst.card.name : 'Empty'
                      }${slotLocked ? ' (Locked)' : ''}`}
                      className={`min-h-[60px] rounded-md border p-2 text-left transition-colors flex flex-col justify-between cursor-pointer ${
                        isSelected
                          ? 'border-[#D97706] bg-[#263347]'
                          : slotLocked
                            ? 'border-[#F43F5E]/70 bg-[#4C0519]/30 hover:border-[#FB7185]'
                            : isAttachMpTarget
                              ? 'border-[#A855F7] border-dashed bg-[#A855F7]/15 hover:bg-[#A855F7]/25'
                              : attackTargetCheck?.legal
                                ? 'border-[#DC2626] bg-[#DC2626]/15 hover:bg-[#DC2626]/25'
                                : isPlaceableTarget
                                  ? 'border-[#D97706]/80 border-dashed bg-[#D97706]/10 hover:bg-[#D97706]/20'
                                  : inst
                                    ? inactive
                                      ? 'border-[#475569] bg-[#0F172A]/70 opacity-85 hover:border-[#64748B]'
                                      : 'border-[#334155] bg-[#0F172A] hover:border-[#475569]'
                                    : 'border-[#334155]/60 bg-[#0F172A]/45 hover:border-[#475569]'
                      }`}
                    >
                      {inst ? (
                        <>
                          <div className="space-y-0.5">
                            <div className="flex items-center justify-between gap-1">
                              <p className="truncate text-xs font-semibold text-[#F8FAFC]">
                                {inst.card.name}
                              </p>
                              {getCardScript(inst.card.id) && (
                                <span
                                  title="Automated effect script active"
                                  className="font-mono text-[10px] font-semibold text-[#C4B5FD] shrink-0"
                                >
                                  FX
                                </span>
                              )}
                            </div>
                            <p className="truncate font-mono text-[11px] text-[#94A3B8]">
                              {inst.card.id}
                              {inst.card.linkedCardId ? `↔${inst.card.linkedCardId}` : ''} ·{' '}
                              {inactive ? 'Inactive' : inst.exhausted ? 'Exh' : 'Ready'}
                              {inst.attachedMp.length > 0 ? ` · MP:${inst.attachedMp.length}` : ''}
                              {shelterProvider ? ' · Shlt' : ''}
                              {inst.shelteredIds.length > 0 ? ` · Sh:${inst.shelteredIds.length}` : ''}
                              {inst.mimicOriginalCard ? ' · Mimic' : ''}
                              {inst.banishedUnder.length > 0 ? ` · Ban:${inst.banishedUnder.length}` : ''}
                              {inst.markedByInstanceIds.length > 0 ? ' · Mrk' : ''}
                              {slotLocked || inst.lockedUntilStartOfPlayer ? ' · Lock' : ''}
                            </p>
                          </div>
                          <div className="flex items-center justify-between font-mono text-[11px] tabular-nums pt-1">
                            <span className="text-[#CBD5E1]">
                              {isAttachMpTarget ? (
                                <span className="font-sans font-medium text-[#E9D5FF]">Attach MP</span>
                              ) : effAtk !== null || effHp !== null ? (
                                `${effAtk ?? '—'}/${effHp ?? '—'}`
                              ) : (
                                inst.card.type
                              )}
                            </span>
                            <span className="text-[#D97706]">
                              S{getEffectiveSpd(inst.card, player.loyalty)}
                              {inst.currentDur !== null ? `·D${inst.currentDur}` : ''}
                            </span>
                          </div>
                        </>
                      ) : (
                        <div className="flex h-full flex-col justify-between text-[11px] text-[#64748B]">
                          <span className="font-mono tabular-nums">
                            Slot {idx + 1}
                            {slotLocked ? ' · LOCK' : ''}
                          </span>
                          {slotLocked ? (
                            <span className="font-mono text-[10px] text-[#FB7185]">Locked</span>
                          ) : isPlaceableTarget ? (
                            <span className="font-medium text-[#D97706]">Place here</span>
                          ) : null}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Oblivion (Obl) Activatable Abilities Strip */}
        {match.stage === 'ACTIVE' &&
          (() => {
            const oblEntries = player.oblivion.flatMap((card, oblIdx) =>
              getOblivionAbilitiesForCard(card).map((ab) => ({ card, oblIdx, ab }))
            );
            if (oblEntries.length === 0) return null;
            return (
              <div className="flex flex-wrap items-center gap-2 border-t border-[#334155] pt-2 text-xs">
                <span className="font-mono text-[11px] text-[#94A3B8]">
                  Oblivion ({player.oblivion.length}):
                </span>
                {oblEntries.map(({ card, oblIdx, ab }) => {
                  const phaseOk =
                    match.mode === 'SANDBOX' ||
                    ab.allowedPhases.length === 0 ||
                    ab.allowedPhases.includes(match.phase);
                  const turnOk =
                    match.mode === 'SANDBOX' ||
                    match.activePlayer === playerId ||
                    Boolean(ab.repliable);
                  const disabled = match.pendingPrompt !== null || !phaseOk || !turnOk;
                  return (
                    <button
                      key={`${card.id}-${oblIdx}-${ab.abilityId}`}
                      type="button"
                      disabled={disabled}
                      onClick={() =>
                        dispatch({
                          type: 'ACTIVATE_OBLIVION_ABILITY',
                          player: playerId,
                          oblivionIndex: oblIdx,
                          abilityId: ab.abilityId,
                        })
                      }
                      className="inline-flex items-center gap-1.5 rounded border border-[#A78BFA]/70 bg-[#A78BFA]/15 px-2.5 py-1 text-[11px] font-medium text-[#EDE9FE] hover:bg-[#A78BFA]/25 disabled:opacity-40 cursor-pointer"
                    >
                      <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>
                        {card.name} — {ab.label}
                      </span>
                    </button>
                  );
                })}
              </div>
            );
          })()}

        {/* Player Hand Zone (Match Mode) */}
        {match.mode === 'MATCH' && (
          <HandZone
            match={match}
            playerId={playerId}
            cardCatalog={cardCatalog}
            selectedHandIndex={
              selectedHandCard?.player === playerId ? selectedHandCard.handIndex : null
            }
            playFutureSide={selectedHandCard?.player === playerId ? playFutureSide : false}
            onSelectHandCard={(pid, idx) => {
              setPlayFutureSide(false);
              setSelectedBoardInstId(null);
              setAttackingInstId(null);
              setSelectedHandCard(idx === null ? null : { player: pid, handIndex: idx });
            }}
            onToggleFutureSide={setPlayFutureSide}
            onSubmitMulligan={(pid, indices) =>
              dispatch({ type: 'SUBMIT_MULLIGAN', player: pid, handIndices: indices })
            }
            onResolveHandLimitDiscard={(pid, indices) =>
              dispatch({ type: 'RESOLVE_HAND_LIMIT_DISCARD', player: pid, handIndices: indices })
            }
          />
        )}
      </section>
    );
  };

  return (
    <div className="mx-auto max-w-[1440px] px-6 py-6 space-y-5">
      {/* Top Match Header Bar (when in active match) */}
      {match.stage !== 'PRE_GAME' && (
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#334155] bg-[#1E293B] px-5 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs font-semibold text-[#F8FAFC]">Match Mode</span>
            <span aria-hidden="true" className="text-[#475569]">·</span>
            <span className="font-mono text-xs text-[#94A3B8]">
              {match.players.P1.deckName} vs {match.players.P2.deckName}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onOpenDeckBuilder(null)}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:text-[#F8FAFC] hover:border-[#475569] whitespace-nowrap cursor-pointer"
            >
              <Layers className="h-3.5 w-3.5 text-[#D97706]" aria-hidden="true" />
              <span>Deck Builder</span>
            </button>
            <button
              type="button"
              onClick={() => {
                clearSelections();
                dispatch({ type: 'RESET', mode: 'MATCH' });
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] px-3 py-1.5 text-xs font-medium text-[#94A3B8] hover:text-[#F8FAFC] hover:border-[#475569] whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>New Match Setup</span>
            </button>
          </div>
        </section>
      )}

      {/* Pre-Game Deck Setup Screen (Match Mode) */}
      {match.stage === 'PRE_GAME' ? (
        <DeckSetupPanel
          starterDecks={starterDecks}
          customDecks={customDecks}
          selectedP1DeckId={selectedP1DeckId}
          selectedP2DeckId={selectedP2DeckId}
          onSelectP1DeckId={onSelectP1DeckId}
          onSelectP2DeckId={onSelectP2DeckId}
          cardCatalog={cardCatalog}
          onStartMatch={handleStartMatch}
          onEditInDeckBuilder={onOpenDeckBuilder}
        />
      ) : (
        <>
          {/* Main Tabletop & Right Inspector/Log/Spawner Grid */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
            {/* Left 8 Columns: P2 (top) -> Center Phase & Reply Chain Command Strip -> P1 (bottom) */}
            <div className="lg:col-span-8 space-y-3">
              {renderPlayerBoard('P2', true)}

              {/* Center Command Strip: Phase Advancing, Reply Chain, Prompts & Alerts (between P2 and P1) */}
              <div className="space-y-2.5" aria-label="Match Controls and Reply Chain">
                {/* Turn / Phase Advancement + Undo Bar */}
                <section
                  aria-label="Turn and Phase Controls"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#D97706]/50 bg-[#1E293B] px-4 py-2.5"
                >
                  <div className="flex flex-wrap items-center gap-3">
                    <div className="font-mono text-sm font-semibold tabular-nums text-[#F8FAFC]">
                      {match.stage === 'GS_SETUP'
                        ? 'Game Start (GS) · Starting Card'
                        : match.stage === 'MULLIGAN'
                          ? 'Game Start (GS) · Mulligan'
                          : match.stage === 'GAME_OVER'
                            ? `Game Over · ${match.winner} Wins`
                            : `Turn ${match.turnNumber} · ${match.players[match.activePlayer].name}`}
                    </div>

                    {match.stage === 'ACTIVE' && (
                      <>
                        <div
                          aria-label="Turn phases"
                          className="flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] p-1 font-mono text-xs"
                        >
                          {PHASE_SEQUENCE.map((p) => (
                            <span
                              key={p}
                              className={`rounded px-2 py-0.5 ${
                                match.phase === p
                                  ? 'bg-[#D97706] font-semibold text-[#0F172A]'
                                  : 'text-[#94A3B8]'
                              }`}
                              title={PHASE_LABELS[p]}
                            >
                              {p}
                            </span>
                          ))}
                        </div>
                        <span className="text-xs text-[#94A3B8]">{PHASE_LABELS[match.phase]}</span>
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {match.stage === 'ACTIVE' && (
                      <button
                        type="button"
                        disabled={match.replyChain.active || match.pendingPrompt !== null}
                        onClick={() => dispatch({ type: 'ADVANCE_PHASE' })}
                        className="rounded-md bg-[#D97706] px-3.5 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 transition-colors whitespace-nowrap cursor-pointer"
                      >
                        {match.phase === 'E' ? 'End Turn' : 'Advance Phase'}
                      </button>
                    )}

                    <button
                      type="button"
                      disabled={match.history.length === 0}
                      onClick={() => {
                        dispatch({ type: 'UNDO' });
                        setAttackingInstId(null);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:border-[#475569] disabled:opacity-40 whitespace-nowrap cursor-pointer"
                    >
                      <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Undo</span>
                    </button>
                  </div>
                </section>

                {/* Game Over Banner */}
                {match.stage === 'GAME_OVER' && match.winner && (
                  <section
                    role="status"
                    className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#16A34A] bg-[#16A34A]/15 px-4 py-3"
                  >
                    <div className="flex items-center gap-3">
                      <Trophy className="h-5 w-5 text-[#86EFAC] shrink-0" aria-hidden="true" />
                      <div>
                        <h2 className="text-sm font-bold text-[#F8FAFC]">
                          {match.players[match.winner].name} Wins the Match!
                        </h2>
                        <p className="text-xs text-[#CBD5E1]">{match.winReason}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        clearSelections();
                        dispatch({ type: 'RESET', mode: match.mode });
                      }}
                      className="rounded-md bg-[#D97706] px-3.5 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer"
                    >
                      Return to Match Setup
                    </button>
                  </section>
                )}

                {/* Game Start Mulligan Banner */}
                {match.stage === 'MULLIGAN' && (
                  <section
                    aria-label="Game Start Mulligan"
                    className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#D97706] bg-[#D97706]/10 px-4 py-3"
                  >
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="font-semibold text-[#F8FAFC]">
                          Mulligan — {match.players[match.priorityPlayer].name}
                        </span>
                        <span aria-hidden="true" className="text-[#475569]">·</span>
                        <span className="font-mono text-xs tabular-nums text-[#D97706]">
                          Hand: {match.players[match.priorityPlayer].hand.length} cards
                        </span>
                      </div>
                      <p className="text-xs text-[#CBD5E1]">
                        Select cards in {match.players[match.priorityPlayer].name}&apos;s hand to shuffle back &amp; redraw, or keep the current opening hand.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        dispatch({
                          type: 'SUBMIT_MULLIGAN',
                          player: match.priorityPlayer,
                          handIndices: [],
                        })
                      }
                      className="rounded-md bg-[#D97706] px-4 py-2 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Keep Opening Hand ({match.priorityPlayer})
                    </button>
                  </section>
                )}

                {/* Active Reply Chain / Speed Floor Strip */}
                {match.stage === 'ACTIVE' && (
                  <section
                    aria-label="Speed Floor Reply Chain"
                    className={`rounded-lg border px-4 py-3 transition-colors ${
                      match.replyChain.active
                        ? 'border-[#D97706] bg-[#D97706]/10'
                        : 'border-[#334155] bg-[#1E293B]'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2.5 text-sm">
                          <span className="font-semibold text-[#F8FAFC]">
                            {match.replyChain.active ? 'Reply Chain Open' : 'Reply Chain Idle'}
                          </span>
                          <span aria-hidden="true" className="text-[#475569]">·</span>
                          <span className="font-mono tabular-nums text-[#D97706] font-semibold">
                            Speed Floor: SPD {match.replyChain.active ? match.replyChain.speedFloor : '—'}
                          </span>
                          <span aria-hidden="true" className="text-[#475569]">·</span>
                          <span className="text-xs text-[#CBD5E1]">
                            Priority: {match.players[match.priorityPlayer].name}
                          </span>
                        </div>
                        <p className="text-xs text-[#94A3B8]">
                          {match.replyChain.active
                            ? `${match.players[match.priorityPlayer].name} may play a Repliable card with SPD >= ${match.replyChain.speedFloor} or Pass Priority to resolve LIFO (${match.replyChain.passedBy.length}/2 consecutive passes).`
                            : match.mode === 'MATCH'
                              ? match.phase === 'G' || match.phase === 'R'
                                ? `${match.players[match.activePlayer].name}: select a card from hand and click an open slot, or Advance Phase.`
                                : match.phase === 'C'
                                  ? `${match.players[match.activePlayer].name}: click a ready Front unit to declare an attack, or Advance Phase.`
                                  : `Activate any ${match.phase} (Use) faction rule or click Advance Phase.`
                              : 'Select a card from the spawner and click an open slot, or select a Front unit to declare an attack.'}
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        {match.replyChain.active && (
                          <button
                            type="button"
                            onClick={() =>
                              dispatch({ type: 'PASS_PRIORITY', player: match.priorityPlayer })
                            }
                            className="rounded-md bg-[#D97706] px-4 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] transition-colors whitespace-nowrap cursor-pointer"
                          >
                            Pass Priority ({match.priorityPlayer})
                          </button>
                        )}
                      </div>
                    </div>

                    {match.replyChain.items.length > 0 && (
                      <ol className="mt-2.5 divide-y divide-[#334155]/70 rounded-md border border-[#334155] bg-[#0F172A] text-xs">
                        {[...match.replyChain.items].reverse().map((item, revIdx) => {
                          const stackNum = match.replyChain.items.length - revIdx;
                          return (
                            <li
                              key={item.id}
                              className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                            >
                              <span className="text-[#F8FAFC]">
                                <span className="font-mono tabular-nums text-[#94A3B8] mr-2">
                                  #{stackNum} {revIdx === 0 ? '(Resolves Next)' : ''}
                                </span>
                                {item.kind === 'PLAY_CARD'
                                  ? `${item.actor} ${item.isReply ? 'Reply' : 'Play'}: ${item.card.name} → ${
                                      item.targetRow === 'front' ? 'Front' : 'Back'
                                    } Slot ${item.targetSlotIndex + 1}`
                                  : item.kind === 'DECLARE_ATTACK'
                                    ? `${item.actor} Attack: ${item.attackerName} → ${item.targetName}`
                                    : item.kind === 'ACTIVATE_CARD_EFFECT'
                                      ? `${item.actor} Effect: ${item.sourceCard.name} — ${item.label}`
                                      : item.kind === 'FINALIZE_BATTLE'
                                        ? `${item.actor} Battle Cleanup: ${item.attackerName} vs ${item.targetName}`
                                        : `${item.actor} Rule: ${item.label}`}
                              </span>
                              <span className="font-mono tabular-nums text-[#D97706]">
                                {item.kind === 'FINALIZE_BATTLE' ? 'Step 6–7' : `SPD ${item.spd}`}
                              </span>
                            </li>
                          );
                        })}
                      </ol>
                    )}
                  </section>
                )}

                {/* Interactive Effect Target / Cost Choice / GS Starting Card Prompt */}
                <EffectPromptPanel
                  match={match}
                  onResolveTargets={(player, selectedTargetIds) =>
                    dispatch({ type: 'RESOLVE_EFFECT_PROMPT', player, selectedTargetIds })
                  }
                  onResolveOption={(player, selectedOptionIndex) =>
                    dispatch({ type: 'RESOLVE_EFFECT_PROMPT', player, selectedOptionIndex })
                  }
                  onCancelCostPrompt={(player) =>
                    dispatch({ type: 'CANCEL_COST_PROMPT', player })
                  }
                />

                {/* Engine Validation / Rule Feedback Banner */}
                {match.lastError && (
                  <div
                    role="alert"
                    className="rounded-md border border-[#DC2626]/70 bg-[#DC2626]/10 px-4 py-2 text-xs text-[#FCA5A5]"
                  >
                    Rule Check: {match.lastError}
                  </div>
                )}
              </div>

              {renderPlayerBoard('P1', false)}
            </div>

            {/* Right 4 Columns: Card Inspector, Sandbox Spawner (if Sandbox), & Event Log */}
            <div className="lg:col-span-4 space-y-5">
              {/* Selected Hand Card Preview (Match Mode) */}
              {match.mode === 'MATCH' && resolvedSelectedHandDef && selectedHandCard && (() => {
                const handOwner = match.players[selectedHandCard.player];
                const isMp = Boolean(resolvedSelectedHandDef.isMpCard);
                const baseKingdomLv =
                  !isMp && resolvedSelectedHandDef.faction === 'Kingdom'
                    ? parseKingdomLevelCost(resolvedSelectedHandDef.cost)
                    : null;
                const effKingdomLv =
                  baseKingdomLv !== null
                    ? computeEffectiveKingdomLvCost(handOwner, resolvedSelectedHandDef)
                    : null;
                const canFlipToMp =
                  !isMp &&
                  (handOwner.loyalty.Sorcerers ?? 0) >= 1 &&
                  match.stage === 'ACTIVE' &&
                  !match.replyChain.active &&
                  match.pendingPrompt === null &&
                  match.activePlayer === selectedHandCard.player &&
                  (match.phase === 'G' || match.phase === 'R');

                return (
                  <section
                    className={`rounded-lg border bg-[#1E293B] p-4 space-y-2.5 ${
                      isMp ? 'border-[#A855F7]/70' : 'border-[#D97706]/70'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-mono text-xs text-[#94A3B8]">
                          {selectedHandCard.player} Hand ·{' '}
                          {isMp
                            ? `Facedown MP (${resolvedSelectedHandDef.id})`
                            : `${resolvedSelectedHandDef.id} · ${resolvedSelectedHandDef.faction} L${resolvedSelectedHandDef.loyaltyLevel ?? 0}`}
                        </p>
                        <h3 className="text-base font-semibold text-[#F8FAFC]">
                          {isMp ? 'MP Card (Facedown)' : resolvedSelectedHandDef.name}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedHandCard(null);
                          setPlayFutureSide(false);
                        }}
                        className="text-xs text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>

                    {isMp ? (
                      <>
                        <p className="text-xs text-[#CBD5E1]">
                          Original card: <span className="font-medium text-[#E9D5FF]">{resolvedSelectedHandDef.name}</span>. Counts as 1 MP while in hand.
                        </p>
                        <p className="text-xs text-[#C084FC]">
                          Click any highlighted Sorcerer card on {handOwner.name}&apos;s board to Attach this MP, or keep it in hand to pay MP costs.
                        </p>
                      </>
                    ) : (
                      <>
                        <p className="font-mono text-xs tabular-nums text-[#CBD5E1]">
                          Cost{' '}
                          {baseKingdomLv !== null && effKingdomLv !== null && effKingdomLv < baseKingdomLv
                            ? `LV${baseKingdomLv} → LV${effKingdomLv}`
                            : resolvedSelectedHandDef.cost || '0'}{' '}
                          · {resolvedSelectedHandDef.region} · ATK {resolvedSelectedHandDef.atk ?? '—'} / HP{' '}
                          {resolvedSelectedHandDef.hp ?? '—'} · SPD{' '}
                          {getEffectiveSpd(resolvedSelectedHandDef, handOwner.loyalty)} · DUR{' '}
                          {resolvedSelectedHandDef.dur ?? '—'}
                          {isCardRepliable(resolvedSelectedHandDef) ? ' · Repliable' : ''}
                        </p>
                        {resolvedSelectedHandDef.effects && (
                          <p className="whitespace-pre-wrap rounded border border-[#334155] bg-[#0F172A] p-2.5 text-xs leading-relaxed text-[#CBD5E1]">
                            {resolvedSelectedHandDef.effects}
                          </p>
                        )}

                        {canFlipToMp && (
                          <button
                            type="button"
                            onClick={() => {
                              dispatch({
                                type: 'CONVERT_HAND_CARD_TO_MP',
                                player: selectedHandCard.player,
                                handIndex: selectedHandCard.handIndex,
                              });
                              setSelectedHandCard(null);
                              setPlayFutureSide(false);
                            }}
                            className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-[#A855F7]/70 bg-[#A855F7]/15 px-3 py-1.5 text-xs font-medium text-[#E9D5FF] hover:bg-[#A855F7]/25 cursor-pointer"
                          >
                            <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>G/R (Use): Flip to Facedown MP</span>
                          </button>
                        )}

                        {/* Activatable (Hand) Abilities */}
                        {(() => {
                          const handAbilities = getHandAbilitiesForCard(resolvedSelectedHandDef);
                          if (handAbilities.length === 0 || match.stage !== 'ACTIVE') return null;
                          return (
                            <div className="space-y-1.5 pt-1">
                              {handAbilities.map((ab) => (
                                <button
                                  key={ab.abilityId}
                                  type="button"
                                  disabled={match.pendingPrompt !== null}
                                  onClick={() => {
                                    dispatch({
                                      type: 'ACTIVATE_HAND_ABILITY',
                                      player: selectedHandCard.player,
                                      handIndex: selectedHandCard.handIndex,
                                      abilityId: ab.abilityId,
                                    });
                                    setSelectedHandCard(null);
                                    setPlayFutureSide(false);
                                  }}
                                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-md border border-[#A78BFA]/70 bg-[#A78BFA]/15 px-3 py-1.5 text-xs font-medium text-[#EDE9FE] hover:bg-[#A78BFA]/25 disabled:opacity-40 cursor-pointer"
                                >
                                  <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                  <span className="truncate">{ab.label}</span>
                                </button>
                              ))}
                            </div>
                          );
                        })()}

                        <p className="text-xs text-[#D97706]">
                          Click an open highlighted {resolvedSelectedHandDef.region} slot on{' '}
                          {handOwner.name}&apos;s board to play.
                        </p>
                      </>
                    )}
                  </section>
                );
              })()}

              {/* Inspected Board Card Actions */}
              {inspectedBoardEntry && (() => {
                const inst = inspectedBoardEntry.instance;
                const ownerId = inspectedBoardEntry.playerId;
                const ownerPlayer = match.players[ownerId];
                const effAtk = getEffectiveBoardAtk(match, ownerId, inst);
                const effHp = getEffectiveBoardHp(inst);
                const inactive = isBoardCardInactive(inst);
                const shelterProvider = getShelterProvider(match, ownerId, inst.instanceId);
                const shelteredNames = inst.shelteredIds
                  .map((sid) => findBoardInstance(match, sid)?.instance.card.name)
                  .filter((n): n is string => Boolean(n));

                const attackBlockReason: string | null = (() => {
                  if (effAtk === null) return 'Cannot attack (— ATK)';
                  if (inactive) return 'Inactive (attach MP to activate)';
                  if (inst.exhausted) return 'Exhausted';
                  if (shelterProvider?.card.id === 'KG010') return 'Sheltered by Tower (cannot attack)';
                  if (inst.row === 'back' && (ownerPlayer.loyalty.Chronites ?? 0) < 2) {
                    return 'Back row card cannot attack';
                  }
                  if (match.mode === 'MATCH' && match.phase !== 'C') {
                    return 'Attacks only in Combat phase (C)';
                  }
                  if (match.replyChain.active) return 'Resolve Reply Chain first';
                  return null;
                })();

                const canConvertFieldToMp =
                  ownerId === actingPlayerId &&
                  match.stage === 'ACTIVE' &&
                  !match.replyChain.active &&
                  match.pendingPrompt === null &&
                  (ownerPlayer.loyalty.Sorcerers ?? 0) >= 1 &&
                  (match.mode === 'SANDBOX' ||
                    (match.activePlayer === ownerId && (match.phase === 'G' || match.phase === 'R')));
                const convertFieldOptSpent =
                  (ownerPlayer.loyalty.Sorcerers ?? 0) < 4 &&
                  (ownerPlayer.optUsed['SORCERERS_FIELD_TO_MP'] ?? 0) >= 1;

                return (
                  <section className="rounded-lg border border-[#D97706]/70 bg-[#1E293B] p-4 space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="font-mono text-xs text-[#94A3B8]">
                          {ownerId} ·{' '}
                          {inspectedBoardEntry.row === 'front' ? 'Front' : 'Back'} Slot{' '}
                          {inspectedBoardEntry.slotIndex + 1} · {inst.card.id}
                        </p>
                        <h3 className="text-base font-semibold text-[#F8FAFC]">
                          {inst.card.name}
                        </h3>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedBoardInstId(null);
                          setAttackingInstId(null);
                        }}
                        className="text-xs text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                      >
                        Close
                      </button>
                    </div>
                    <p className="font-mono text-xs tabular-nums text-[#CBD5E1]">
                      ATK {effAtk ?? '—'} · HP {effHp ?? '—'} · SPD{' '}
                      {getEffectiveSpd(inst.card, ownerPlayer.loyalty)} · DUR {inst.currentDur ?? '—'} ·{' '}
                      {inactive ? 'Inactive' : inst.exhausted ? 'Exhausted' : 'Ready'}
                    </p>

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
                      isSlotLocked(match, ownerId, inspectedBoardEntry.row, inspectedBoardEntry.slotIndex)) && (
                      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-[#94A3B8]">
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
                        {isSlotLocked(
                          match,
                          ownerId,
                          inspectedBoardEntry.row,
                          inspectedBoardEntry.slotIndex
                        ) && <span className="text-[#FB7185]">Slot Locked (Lockdown)</span>}
                        {shelterProvider && (
                          <span className="text-[#38BDF8]">
                            Sheltered by {shelterProvider.card.name}
                          </span>
                        )}
                        {shelteredNames.length > 0 && (
                          <span className="text-[#38BDF8]">
                            Sheltering: {shelteredNames.join(', ')}
                          </span>
                        )}
                        {inst.preventDamageCharges > 0 && (
                          <span className="text-[#34D399]">
                            Prevent DMG: {inst.preventDamageCharges}
                          </span>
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

                    {inst.card.effects && (
                      <p className="whitespace-pre-wrap rounded border border-[#334155] bg-[#0F172A] p-2.5 text-xs leading-relaxed text-[#CBD5E1]">
                        {inst.card.effects}
                      </p>
                    )}

                    {/* Activatable Board Abilities ((Use) / (Exh)) */}
                    {(() => {
                      const boardAbilities = getBoardAbilitiesForCard(inst.card);
                      if (
                        boardAbilities.length === 0 ||
                        ownerId !== actingPlayerId ||
                        match.stage !== 'ACTIVE'
                      ) {
                        return null;
                      }
                      const reserveHp = getManaBatteryReserveHp(ownerPlayer);
                      const hasDrainAbility = boardAbilities.some((a) => a.minAttachedMp !== undefined);
                      return (
                        <div className="space-y-1.5">
                          {hasDrainAbility && reserveHp > 0 && (
                            <p className="text-[11px] font-mono text-[#38BDF8]">
                              Mana Battery Reserve: +{reserveHp} HP usable for Drain
                            </p>
                          )}
                          {boardAbilities.map((ab) => {
                            const optKey = `ability:${inst.instanceId}:${ab.abilityId}`;
                            const optSpent = Boolean(ab.opt && (ownerPlayer.optUsed[optKey] ?? 0) >= 1);
                            const needsReady = ab.activationType === 'EXH' && inst.exhausted;
                            const needsMp =
                              ab.minAttachedMp !== undefined &&
                              inst.attachedMp.length + reserveHp < ab.minAttachedMp;
                            const phaseOk =
                              ab.allowedPhases.length === 0 ||
                              ab.allowedPhases.includes(match.phase);
                            const disabled =
                              match.pendingPrompt !== null ||
                              inactive ||
                              optSpent ||
                              needsReady ||
                              needsMp ||
                              !phaseOk;
                            return (
                              <button
                                key={ab.abilityId}
                                type="button"
                                disabled={disabled}
                                onClick={() =>
                                  dispatch({
                                    type: 'ACTIVATE_BOARD_ABILITY',
                                    player: ownerId,
                                    instanceId: inst.instanceId,
                                    abilityId: ab.abilityId,
                                  })
                                }
                                className="w-full inline-flex items-center justify-between gap-2 rounded-md border border-[#A78BFA]/70 bg-[#A78BFA]/15 px-3 py-1.5 text-xs font-medium text-[#EDE9FE] hover:bg-[#A78BFA]/25 disabled:opacity-40 cursor-pointer text-left"
                              >
                                <span className="inline-flex items-center gap-1.5 truncate">
                                  <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                  <span className="truncate">{ab.label}</span>
                                </span>
                                {inactive ? (
                                  <span className="font-mono text-[10px] text-[#94A3B8] shrink-0">Inactive</span>
                                ) : optSpent ? (
                                  <span className="font-mono text-[10px] text-[#94A3B8] shrink-0">OPT Used</span>
                                ) : needsMp ? (
                                  <span className="font-mono text-[10px] text-[#94A3B8] shrink-0">
                                    Needs {ab.minAttachedMp} MP
                                  </span>
                                ) : needsReady ? (
                                  <span className="font-mono text-[10px] text-[#94A3B8] shrink-0">Exhausted</span>
                                ) : !phaseOk ? (
                                  <span className="font-mono text-[10px] text-[#94A3B8] shrink-0">
                                    {ab.allowedPhases.join('/')} only
                                  </span>
                                ) : null}
                              </button>
                            );
                          })}
                        </div>
                      );
                    })()}

                    {/* Sorcerers Batch Attach MP (for 0-MP Sorcerer cards in Match Mode) */}
                    {canConvertFieldToMp &&
                      inst.card.faction === 'Sorcerers' &&
                      getHandMpCardsCount(ownerPlayer) > 0 &&
                      (match.mode === 'SANDBOX' || inst.attachedMp.length === 0) && (
                        <button
                          type="button"
                          onClick={() =>
                            dispatch({
                              type: 'OPEN_ATTACH_MP_PROMPT',
                              player: ownerId,
                              targetInstanceId: inst.instanceId,
                            })
                          }
                          className="w-full inline-flex items-center justify-between gap-2 rounded-md border border-[#C084FC]/70 bg-[#C084FC]/15 px-3 py-1.5 text-xs font-medium text-[#F3E8FF] hover:bg-[#C084FC]/25 cursor-pointer"
                        >
                          <span className="inline-flex items-center gap-1.5">
                            <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                            <span>G/R (Use): Attach MP from Hand (Batch)</span>
                          </span>
                          <span className="font-mono text-[10px] text-[#E9D5FF]">
                            {getHandMpCardsCount(ownerPlayer)} MP in hand
                          </span>
                        </button>
                      )}

                    {/* Sorcerers Field → MP Conversion */}
                    {canConvertFieldToMp && (
                      <button
                        type="button"
                        disabled={convertFieldOptSpent}
                        onClick={() => {
                          dispatch({
                            type: 'CONVERT_BOARD_CARD_TO_MP',
                            player: ownerId,
                            instanceId: inst.instanceId,
                          });
                          setSelectedBoardInstId(null);
                          setAttackingInstId(null);
                        }}
                        className="w-full inline-flex items-center justify-between gap-2 rounded-md border border-[#A855F7]/70 bg-[#A855F7]/15 px-3 py-1.5 text-xs font-medium text-[#E9D5FF] hover:bg-[#A855F7]/25 disabled:opacity-40 cursor-pointer"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Zap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                          <span>G/R (Use): Convert to MP (Return to Hand)</span>
                        </span>
                        {convertFieldOptSpent && (
                          <span className="font-mono text-[10px] text-[#94A3B8]">OPT Used</span>
                        )}
                      </button>
                    )}

                    <div className="flex flex-wrap items-center gap-2">
                      {ownerId === actingPlayerId && match.stage === 'ACTIVE' && (
                        attackingInstId === inst.instanceId || attackBlockReason === null ? (
                          <button
                            type="button"
                            onClick={() =>
                              setAttackingInstId(
                                attackingInstId === inst.instanceId ? null : inst.instanceId
                              )
                            }
                            className="inline-flex items-center gap-1.5 rounded-md bg-[#D97706] px-3 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer"
                          >
                            <Swords className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>
                              {attackingInstId === inst.instanceId
                                ? 'Cancel Attack'
                                : 'Declare Attack'}
                            </span>
                          </button>
                        ) : (
                          <span className="text-xs text-[#94A3B8]">{attackBlockReason}</span>
                        )
                      )}

                      {match.mode === 'SANDBOX' && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              dispatch({
                                type: 'TOGGLE_EXHAUST',
                                player: ownerId,
                                row: inspectedBoardEntry.row,
                                slotIndex: inspectedBoardEntry.slotIndex,
                              })
                            }
                            className="rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs text-[#CBD5E1] hover:border-[#475569] cursor-pointer"
                          >
                            {inst.exhausted ? 'Unexhaust' : 'Exhaust'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              dispatch({
                                type: 'REMOVE_BOARD_CARD',
                                player: ownerId,
                                row: inspectedBoardEntry.row,
                                slotIndex: inspectedBoardEntry.slotIndex,
                              });
                              setSelectedBoardInstId(null);
                              setAttackingInstId(null);
                            }}
                            className="rounded-md border border-[#DC2626]/50 px-3 py-1.5 text-xs text-[#FCA5A5] hover:bg-[#DC2626]/15 cursor-pointer"
                          >
                            Destroy
                          </button>
                        </>
                      )}
                    </div>
                  </section>
                );
              })()}

              {/* Deterministic Engine Event Log */}
              <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-semibold text-[#F8FAFC]">Engine Event Log</h2>
                    <span className="font-mono text-xs tabular-nums text-[#94A3B8]">
                      {match.actionLog.length} events
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setLogNewestFirst((prev) => !prev)}
                    className="rounded border border-[#334155] bg-[#0F172A] px-2 py-0.5 font-mono text-[11px] text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer"
                    title="Toggle between newest-on-top and chronological oldest-to-newest order"
                  >
                    {logNewestFirst ? 'Order: Newest ↑' : 'Order: Chronological ↓'}
                  </button>
                </div>
                <ol className="max-h-72 overflow-y-auto divide-y divide-[#334155]/60 rounded-md border border-[#334155] bg-[#0F172A] text-xs">
                  {(logNewestFirst ? match.actionLog : [...match.actionLog].reverse()).map((ev) => (
                    <li key={ev.id} className="px-3 py-2 space-y-0.5">
                      <div className="flex items-center justify-between font-mono text-[11px] text-[#94A3B8]">
                        <span>
                          <span className="text-[#64748B]">#{ev.id}</span> · T{ev.turn}·{ev.phase} · {ev.actor}
                        </span>
                        <span
                          className={
                            ev.kind === 'ERROR'
                              ? 'text-[#FCA5A5]'
                              : ev.kind === 'COMBAT'
                                ? 'text-[#F87171]'
                                : ev.kind === 'EFFECT'
                                  ? 'text-[#C4B5FD]'
                                  : ev.kind === 'REPLY' || ev.kind === 'RESOLVE'
                                    ? 'text-[#D97706]'
                                    : ev.kind === 'DUR'
                                      ? 'text-[#38BDF8]'
                                      : 'text-[#94A3B8]'
                          }
                        >
                          {ev.kind}
                        </span>
                      </div>
                      <p className="leading-snug text-[#CBD5E1]">{ev.message}</p>
                    </li>
                  ))}
                </ol>
              </section>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
