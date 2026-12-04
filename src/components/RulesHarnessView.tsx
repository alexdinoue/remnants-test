import { useMemo, useState } from 'react';
import { RotateCcw, Search, Sparkles, Swords, Trophy, Undo2, Zap } from 'lucide-react';
import { createStarterDecks } from '../engine/decks';
import {
  getBoardAbilitiesForCard,
  getCardScript,
  getHandAbilitiesForCard,
} from '../engine/effects';
import {
  ALL_FACTIONS,
  FACTION_COLORS,
  NON_ZAL_FACTIONS,
  computeZalTaxCost,
  getBoardTopology,
  getEffectiveSpd,
  getEndPhaseHandLimit,
  getLeadingLoyalty,
  getReanimatorHandPlayLimit,
  isCardRepliable,
  isRowAllowedForCard,
  parseKingdomLevelCost,
  validateLoyalty,
} from '../engine/factions';
import {
  PHASE_LABELS,
  PHASE_SEQUENCE,
  canReplyWithSpeed,
  createInitialMatchState,
  dispatchMatchAction,
  findBoardInstance,
  getAttackLegality,
} from '../engine/reducer';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  DeckList,
  FactionId,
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
}

export function RulesHarnessView({ dataset }: RulesHarnessViewProps) {
  const [match, setMatch] = useState<MatchState>(() =>
    createInitialMatchState(undefined, undefined, 'MATCH')
  );
  // Sandbox card spawner selection
  const [selectedCardToPlay, setSelectedCardToPlay] = useState<CardDefinition | null>(null);
  // Match mode hand card selection
  const [selectedHandCard, setSelectedHandCard] = useState<{
    player: PlayerId;
    handIndex: number;
  } | null>(null);
  const [playFutureSide, setPlayFutureSide] = useState(false);

  const [selectedBoardInstId, setSelectedBoardInstId] = useState<string | null>(null);
  const [attackingInstId, setAttackingInstId] = useState<string | null>(null);
  const [editingLoyaltyFor, setEditingLoyaltyFor] = useState<PlayerId | null>(null);
  const [spawnerFaction, setSpawnerFaction] = useState<FactionId | 'All'>('All');
  const [spawnerSearch, setSpawnerSearch] = useState('');
  const [bypassCostChecks, setBypassCostChecks] = useState(false);

  const cardCatalog = useMemo(
    () => new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c])),
    [dataset.cards]
  );

  const starterDecks = useMemo(
    () => createStarterDecks(dataset.playableCards),
    [dataset.playableCards]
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

  const activePlacementCard: CardDefinition | null =
    match.mode === 'MATCH' ? resolvedSelectedHandDef : selectedCardToPlay;
  const activePlacementOwner: PlayerId | null =
    match.mode === 'MATCH'
      ? selectedHandCard?.player ?? null
      : selectedCardToPlay
        ? actingPlayerId
        : null;

  // Sandbox spawner list
  const spawnableCards = useMemo(() => {
    const tokenBacks = dataset.backCards.filter(
      (c) => c.layout === 'Back Stats' || c.layout === 'Back Text'
    );
    let list = [...dataset.playableCards, ...tokenBacks];

    if (spawnerFaction !== 'All') {
      list = list.filter((c) => c.faction === spawnerFaction);
    }
    const q = spawnerSearch.trim().toLowerCase();
    if (q) {
      list = list.filter(
        (c) =>
          c.name.toLowerCase().includes(q) ||
          c.id.toLowerCase().includes(q) ||
          c.type.toLowerCase().includes(q) ||
          c.cost.toLowerCase().includes(q)
      );
    }

    return list.sort((a, b) => {
      const aLegal =
        a.faction === 'Zal' || (a.loyaltyLevel ?? 0) <= (actingPlayer.loyalty[a.faction] ?? 0);
      const bLegal =
        b.faction === 'Zal' || (b.loyaltyLevel ?? 0) <= (actingPlayer.loyalty[b.faction] ?? 0);
      if (aLegal !== bLegal) return aLegal ? -1 : 1;
      return a.id.localeCompare(b.id);
    });
  }, [dataset.playableCards, dataset.backCards, spawnerFaction, spawnerSearch, actingPlayer.loyalty]);

  const inspectedBoardEntry = useMemo(
    () => (selectedBoardInstId ? findBoardInstance(match, selectedBoardInstId) : null),
    [match, selectedBoardInstId]
  );

  const clearSelections = () => {
    setSelectedCardToPlay(null);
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

  const getCardQuickStatus = (card: CardDefinition): { ok: boolean; label: string } => {
    if (card.faction !== 'Zal') {
      const declared = actingPlayer.loyalty[card.faction] ?? 0;
      const req = card.loyaltyLevel ?? 0;
      if (req > declared) {
        return { ok: false, label: `Needs ${card.faction} L${req}` };
      }
    }
    if (!bypassCostChecks && card.faction === 'Kingdom') {
      const lv = parseKingdomLevelCost(card.cost);
      if (lv !== null && lv > actingPlayer.resources.kingdomLv) {
        return { ok: false, label: `Needs LV ${lv}` };
      }
    }
    const spd = getEffectiveSpd(card, actingPlayer.loyalty);
    const spdCheck = canReplyWithSpeed(match, spd);
    if (!spdCheck.legal) {
      return { ok: false, label: `SPD ${spd} < Floor ${match.replyChain.speedFloor}` };
    }
    return {
      ok: true,
      label: match.replyChain.active ? `Legal Reply (SPD ${spd})` : `Legal (SPD ${spd})`,
    };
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

    // 2. Match Mode: place selected hand card onto own open slot
    if (
      match.mode === 'MATCH' &&
      selectedHandCard &&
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

    // 3. Sandbox Mode: place spawner card onto acting player's open slot
    if (
      match.mode === 'SANDBOX' &&
      selectedCardToPlay &&
      owner === actingPlayerId &&
      existing === null
    ) {
      dispatch({
        type: 'PLAY_CARD',
        player: actingPlayerId,
        card: selectedCardToPlay,
        row,
        slotIndex,
        bypassCostChecks,
      });
      setSelectedCardToPlay(null);
      return;
    }

    // 4. Inspect clicked board card
    if (existing) {
      setSelectedBoardInstId(existing.instanceId);
      setSelectedCardToPlay(null);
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
    if (match.phase === 'E' && (p.loyalty.Kingdom ?? 0) >= 1 && !p.kingdomLeveledThisTurn) {
      const hasEligibleDiscard = p.hand.some(
        (c) => c.faction === 'Kingdom' && (parseKingdomLevelCost(c.cost) ?? 0) >= p.resources.kingdomLv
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
              </div>
            )}

            {player.loyalty.Sorcerers > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="text-[#94A3B8]">MP</span>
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
                <span className="font-mono tabular-nums font-semibold text-[#F8FAFC]">
                  {player.resources.sorcererMp}
                </span>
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
                  const isPlaceableTarget =
                    activePlacementCard !== null &&
                    activePlacementOwner === playerId &&
                    inst === null &&
                    isRowAllowedForCard(activePlacementCard, row);

                  const attackTargetCheck =
                    attackingInstId && inst
                      ? getAttackLegality(match, actingPlayerId, attackingInstId, playerId, inst.instanceId)
                      : null;

                  const isSelected =
                    (inst && inst.instanceId === selectedBoardInstId) ||
                    (inst && inst.instanceId === attackingInstId);

                  return (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => handleSlotClick(playerId, row, idx, inst)}
                      aria-label={`${player.name} ${label} Slot ${idx + 1} — ${
                        inst ? inst.card.name : 'Empty'
                      }`}
                      className={`min-h-[60px] rounded-md border p-2 text-left transition-colors flex flex-col justify-between cursor-pointer ${
                        isSelected
                          ? 'border-[#D97706] bg-[#263347]'
                          : attackTargetCheck?.legal
                            ? 'border-[#DC2626] bg-[#DC2626]/15 hover:bg-[#DC2626]/25'
                            : isPlaceableTarget
                              ? 'border-[#D97706]/80 border-dashed bg-[#D97706]/10 hover:bg-[#D97706]/20'
                              : inst
                                ? 'border-[#334155] bg-[#0F172A] hover:border-[#475569]'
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
                              {inst.exhausted ? 'Exh' : 'Ready'}
                            </p>
                          </div>
                          <div className="flex items-center justify-between font-mono text-[11px] tabular-nums pt-1">
                            <span className="text-[#CBD5E1]">
                              {inst.currentAtk !== null || inst.currentHp !== null
                                ? `${inst.currentAtk ?? '—'}/${inst.currentHp ?? '—'}`
                                : inst.card.type}
                            </span>
                            <span className="text-[#D97706]">
                              S{getEffectiveSpd(inst.card, player.loyalty)}
                              {inst.currentDur !== null ? `·D${inst.currentDur}` : ''}
                            </span>
                          </div>
                        </>
                      ) : (
                        <div className="flex h-full flex-col justify-between text-[11px] text-[#64748B]">
                          <span className="font-mono tabular-nums">Slot {idx + 1}</span>
                          {isPlaceableTarget && (
                            <span className="font-medium text-[#D97706]">Place here</span>
                          )}
                        </div>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>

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
      {/* Top Mode Switcher + Turn / Phase Controls */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#334155] bg-[#1E293B] px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-4">
          {/* Match vs Sandbox Mode Toggle */}
          <div
            role="group"
            aria-label="Harness mode"
            className="flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] p-1 text-xs"
          >
            <button
              type="button"
              onClick={() => {
                clearSelections();
                dispatch({ type: 'SET_MODE', mode: 'MATCH' });
              }}
              className={`rounded px-2.5 py-1 font-medium cursor-pointer transition-colors ${
                match.mode === 'MATCH'
                  ? 'bg-[#D97706] text-[#0F172A]'
                  : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              Match Mode
            </button>
            <button
              type="button"
              onClick={() => {
                clearSelections();
                dispatch({ type: 'SET_MODE', mode: 'SANDBOX' });
              }}
              className={`rounded px-2.5 py-1 font-medium cursor-pointer transition-colors ${
                match.mode === 'SANDBOX'
                  ? 'bg-[#D97706] text-[#0F172A]'
                  : 'text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              Sandbox Mode
            </button>
          </div>

          {match.stage !== 'PRE_GAME' && (
            <>
              <div className="font-mono text-sm tabular-nums text-[#F8FAFC]">
                {match.stage === 'MULLIGAN'
                  ? 'Game Start · Mulligan'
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
            </>
          )}
        </div>

        {match.stage !== 'PRE_GAME' && (
          <div className="flex flex-wrap items-center gap-2">
            {match.stage === 'ACTIVE' && (
              <button
                type="button"
                disabled={match.replyChain.active || match.pendingPrompt !== null}
                onClick={() => dispatch({ type: 'ADVANCE_PHASE' })}
                className="rounded-md bg-[#D97706] px-3.5 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 transition-colors whitespace-nowrap cursor-pointer"
              >
                {match.phase === 'E' ? 'End Turn' : 'Advance Phase'}
              </button>
            )}

            {match.mode === 'SANDBOX' && (
              <button
                type="button"
                onClick={() => dispatch({ type: 'TICK_DUR', player: actingPlayerId })}
                className="rounded-md border border-[#334155] bg-[#0F172A] px-3.5 py-2 text-xs font-medium text-[#F8FAFC] hover:border-[#475569] transition-colors whitespace-nowrap cursor-pointer"
              >
                Tick DUR ({actingPlayerId})
              </button>
            )}

            <button
              type="button"
              disabled={match.history.length === 0}
              onClick={() => {
                dispatch({ type: 'UNDO' });
                setAttackingInstId(null);
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-2 text-xs font-medium text-[#CBD5E1] hover:border-[#475569] disabled:opacity-40 whitespace-nowrap cursor-pointer"
            >
              <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>Undo</span>
            </button>

            <button
              type="button"
              onClick={() => {
                clearSelections();
                dispatch({ type: 'RESET', mode: match.mode });
              }}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] px-3 py-2 text-xs font-medium text-[#94A3B8] hover:text-[#F8FAFC] hover:border-[#475569] whitespace-nowrap cursor-pointer"
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span>{match.mode === 'MATCH' ? 'New Match Setup' : 'Reset Sandbox'}</span>
            </button>
          </div>
        )}
      </section>

      {/* Pre-Game Deck Setup Screen (Match Mode) */}
      {match.mode === 'MATCH' && match.stage === 'PRE_GAME' ? (
        <DeckSetupPanel
          starterDecks={starterDecks}
          cardCatalog={cardCatalog}
          onStartMatch={handleStartMatch}
          onSwitchToSandbox={() => {
            clearSelections();
            dispatch({ type: 'SET_MODE', mode: 'SANDBOX' });
          }}
        />
      ) : (
        <>
          {/* Game Over Banner */}
          {match.stage === 'GAME_OVER' && match.winner && (
            <section
              role="status"
              className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#16A34A] bg-[#16A34A]/15 px-5 py-4"
            >
              <div className="flex items-center gap-3">
                <Trophy className="h-6 w-6 text-[#86EFAC] shrink-0" aria-hidden="true" />
                <div>
                  <h2 className="text-base font-bold text-[#F8FAFC]">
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
                className="rounded-md bg-[#D97706] px-4 py-2 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer"
              >
                Return to Match Setup
              </button>
            </section>
          )}

          {/* Game Start Mulligan Banner (keeps Mulligan action visible above the fold) */}
          {match.stage === 'MULLIGAN' && (
            <section
              aria-label="Game Start Mulligan"
              className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#D97706] bg-[#D97706]/10 px-5 py-3.5"
            >
              <div className="space-y-0.5">
                <div className="flex flex-wrap items-center gap-2 text-sm">
                  <span className="font-semibold text-[#F8FAFC]">
                    Game Start (GS) · Mulligan — {match.players[match.priorityPlayer].name}
                  </span>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono text-xs tabular-nums text-[#D97706]">
                    Hand: {match.players[match.priorityPlayer].hand.length} cards
                  </span>
                </div>
                <p className="text-xs text-[#CBD5E1]">
                  Click cards in {match.players[match.priorityPlayer].name}&apos;s hand below to shuffle back &amp; redraw, or keep the current opening hand.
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
              className={`rounded-lg border px-5 py-3.5 transition-colors ${
                match.replyChain.active
                  ? 'border-[#D97706] bg-[#D97706]/10'
                  : 'border-[#334155] bg-[#1E293B]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-0.5">
                  <div className="flex flex-wrap items-center gap-3 text-sm">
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
                            : `Activate any ${match.phase} (Use) faction rule above or click Advance Phase.`
                        : 'Select a card from the spawner and click an open slot, or select a Front unit to declare an attack.'}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  {match.replyChain.active && (
                    <button
                      type="button"
                      onClick={() => dispatch({ type: 'PASS_PRIORITY', player: match.priorityPlayer })}
                      className="rounded-md bg-[#D97706] px-4 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F59E0B] transition-colors whitespace-nowrap cursor-pointer"
                    >
                      Pass Priority ({match.priorityPlayer})
                    </button>
                  )}
                </div>
              </div>

              {match.replyChain.items.length > 0 && (
                <ol className="mt-3 divide-y divide-[#334155]/70 rounded-md border border-[#334155] bg-[#0F172A] text-xs">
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
                                : `${item.actor} Rule: ${item.label}`}
                        </span>
                        <span className="font-mono tabular-nums text-[#D97706]">SPD {item.spd}</span>
                      </li>
                    );
                  })}
                </ol>
              )}
            </section>
          )}

          {/* Interactive Effect Target / Modal Choice Prompt */}
          <EffectPromptPanel
            match={match}
            onResolveTargets={(player, selectedTargetIds) =>
              dispatch({ type: 'RESOLVE_EFFECT_PROMPT', player, selectedTargetIds })
            }
            onResolveOption={(player, selectedOptionIndex) =>
              dispatch({ type: 'RESOLVE_EFFECT_PROMPT', player, selectedOptionIndex })
            }
          />

          {/* Engine Validation / Rule Feedback Banner */}
          {match.lastError && (
            <div
              role="alert"
              className="rounded-md border border-[#DC2626]/70 bg-[#DC2626]/10 px-4 py-2.5 text-sm text-[#FCA5A5]"
            >
              Rule Check: {match.lastError}
            </div>
          )}

          {/* Main Tabletop & Right Inspector/Log/Spawner Grid */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
            {/* Left 8 Columns: Opposing P2 (top) and P1 (bottom) 5x2 Boards + Hands */}
            <div className="lg:col-span-8 space-y-4">
              {renderPlayerBoard('P2', true)}
              {renderPlayerBoard('P1', false)}
            </div>

            {/* Right 4 Columns: Card Inspector, Sandbox Spawner (if Sandbox), & Event Log */}
            <div className="lg:col-span-4 space-y-5">
              {/* Selected Hand Card Preview (Match Mode) */}
              {match.mode === 'MATCH' && resolvedSelectedHandDef && selectedHandCard && (
                <section className="rounded-lg border border-[#D97706]/70 bg-[#1E293B] p-4 space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono text-xs text-[#94A3B8]">
                        {selectedHandCard.player} Hand · {resolvedSelectedHandDef.id} ·{' '}
                        {resolvedSelectedHandDef.faction} L{resolvedSelectedHandDef.loyaltyLevel ?? 0}
                      </p>
                      <h3 className="text-base font-semibold text-[#F8FAFC]">
                        {resolvedSelectedHandDef.name}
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
                  <p className="font-mono text-xs tabular-nums text-[#CBD5E1]">
                    Cost {resolvedSelectedHandDef.cost || '0'} · {resolvedSelectedHandDef.region} ·{' '}
                    ATK {resolvedSelectedHandDef.atk ?? '—'} / HP {resolvedSelectedHandDef.hp ?? '—'} ·{' '}
                    SPD {getEffectiveSpd(resolvedSelectedHandDef, match.players[selectedHandCard.player].loyalty)} ·{' '}
                    DUR {resolvedSelectedHandDef.dur ?? '—'}
                    {isCardRepliable(resolvedSelectedHandDef) ? ' · Repliable' : ''}
                  </p>
                  {resolvedSelectedHandDef.effects && (
                    <p className="whitespace-pre-wrap rounded border border-[#334155] bg-[#0F172A] p-2.5 text-xs leading-relaxed text-[#CBD5E1]">
                      {resolvedSelectedHandDef.effects}
                    </p>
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
                    {match.players[selectedHandCard.player].name}&apos;s board to play.
                  </p>
                </section>
              )}

              {/* Inspected Board Card Actions */}
              {inspectedBoardEntry && (
                <section className="rounded-lg border border-[#D97706]/70 bg-[#1E293B] p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <p className="font-mono text-xs text-[#94A3B8]">
                        {inspectedBoardEntry.playerId} ·{' '}
                        {inspectedBoardEntry.row === 'front' ? 'Front' : 'Back'} Slot{' '}
                        {inspectedBoardEntry.slotIndex + 1} · {inspectedBoardEntry.instance.card.id}
                      </p>
                      <h3 className="text-base font-semibold text-[#F8FAFC]">
                        {inspectedBoardEntry.instance.card.name}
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
                    ATK {inspectedBoardEntry.instance.currentAtk ?? '—'} · HP{' '}
                    {inspectedBoardEntry.instance.currentHp ?? '—'} · SPD{' '}
                    {getEffectiveSpd(
                      inspectedBoardEntry.instance.card,
                      match.players[inspectedBoardEntry.playerId].loyalty
                    )}{' '}
                    · DUR {inspectedBoardEntry.instance.currentDur ?? '—'} ·{' '}
                    {inspectedBoardEntry.instance.exhausted ? 'Exhausted' : 'Ready'}
                  </p>
                  {inspectedBoardEntry.instance.card.effects && (
                    <p className="whitespace-pre-wrap rounded border border-[#334155] bg-[#0F172A] p-2.5 text-xs leading-relaxed text-[#CBD5E1]">
                      {inspectedBoardEntry.instance.card.effects}
                    </p>
                  )}
                  {/* Activatable Board Abilities ((Use) / (Exh)) */}
                  {(() => {
                    const boardAbilities = getBoardAbilitiesForCard(inspectedBoardEntry.instance.card);
                    if (
                      boardAbilities.length === 0 ||
                      inspectedBoardEntry.playerId !== actingPlayerId ||
                      match.stage !== 'ACTIVE'
                    ) {
                      return null;
                    }
                    const ownerPlayer = match.players[inspectedBoardEntry.playerId];
                    return (
                      <div className="space-y-1.5">
                        {boardAbilities.map((ab) => {
                          const optKey = `ability:${inspectedBoardEntry.instance.instanceId}:${ab.abilityId}`;
                          const optSpent = Boolean(ab.opt && (ownerPlayer.optUsed[optKey] ?? 0) >= 1);
                          const needsReady =
                            ab.activationType === 'EXH' && inspectedBoardEntry.instance.exhausted;
                          const phaseOk =
                            match.mode === 'SANDBOX' ||
                            ab.allowedPhases.length === 0 ||
                            ab.allowedPhases.includes(match.phase);
                          const disabled =
                            match.pendingPrompt !== null || optSpent || needsReady || !phaseOk;
                          return (
                            <button
                              key={ab.abilityId}
                              type="button"
                              disabled={disabled}
                              onClick={() =>
                                dispatch({
                                  type: 'ACTIVATE_BOARD_ABILITY',
                                  player: inspectedBoardEntry.playerId,
                                  instanceId: inspectedBoardEntry.instance.instanceId,
                                  abilityId: ab.abilityId,
                                })
                              }
                              className="w-full inline-flex items-center justify-between gap-2 rounded-md border border-[#A78BFA]/70 bg-[#A78BFA]/15 px-3 py-1.5 text-xs font-medium text-[#EDE9FE] hover:bg-[#A78BFA]/25 disabled:opacity-40 cursor-pointer text-left"
                            >
                              <span className="inline-flex items-center gap-1.5 truncate">
                                <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                                <span className="truncate">{ab.label}</span>
                              </span>
                              {optSpent ? (
                                <span className="font-mono text-[10px] text-[#94A3B8] shrink-0">OPT Used</span>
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

                  <div className="flex flex-wrap items-center gap-2">
                    {inspectedBoardEntry.playerId === actingPlayerId && match.stage === 'ACTIVE' && (
                      <button
                        type="button"
                        onClick={() =>
                          setAttackingInstId(
                            attackingInstId === inspectedBoardEntry.instance.instanceId
                              ? null
                              : inspectedBoardEntry.instance.instanceId
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-md bg-[#D97706] px-3 py-1.5 text-xs font-medium text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer"
                      >
                        <Swords className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>
                          {attackingInstId === inspectedBoardEntry.instance.instanceId
                            ? 'Cancel Attack'
                            : 'Declare Attack'}
                        </span>
                      </button>
                    )}

                    {match.mode === 'SANDBOX' && (
                      <>
                        <button
                          type="button"
                          onClick={() =>
                            dispatch({
                              type: 'TOGGLE_EXHAUST',
                              player: inspectedBoardEntry.playerId,
                              row: inspectedBoardEntry.row,
                              slotIndex: inspectedBoardEntry.slotIndex,
                            })
                          }
                          className="rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs text-[#CBD5E1] hover:border-[#475569] cursor-pointer"
                        >
                          {inspectedBoardEntry.instance.exhausted ? 'Unexhaust' : 'Exhaust'}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            dispatch({
                              type: 'REMOVE_BOARD_CARD',
                              player: inspectedBoardEntry.playerId,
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
              )}

              {/* Card Spawner Panel (Sandbox Mode Only) */}
              {match.mode === 'SANDBOX' && (
                <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-[#F8FAFC]">
                      Card Spawner ({actingPlayer.name})
                    </h2>
                    <div className="flex items-center gap-1 rounded border border-[#334155] bg-[#0F172A] p-0.5 text-xs">
                      {(['P1', 'P2'] as PlayerId[]).map((pid) => (
                        <button
                          key={pid}
                          type="button"
                          onClick={() => {
                            dispatch({ type: 'SET_PRIORITY_PLAYER', player: pid });
                            setSelectedCardToPlay(null);
                            setAttackingInstId(null);
                          }}
                          className={`rounded px-2 py-0.5 font-mono cursor-pointer ${
                            actingPlayerId === pid
                              ? 'bg-[#D97706] font-semibold text-[#0F172A]'
                              : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                          }`}
                        >
                          {pid}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <div className="relative">
                      <Search
                        className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[#94A3B8]"
                        aria-hidden="true"
                      />
                      <input
                        type="search"
                        value={spawnerSearch}
                        onChange={(e) => setSpawnerSearch(e.target.value)}
                        placeholder="Search 270 cards by name, ID, cost..."
                        aria-label="Search playable cards"
                        className="w-full rounded-md border border-[#334155] bg-[#0F172A] py-1.5 pl-8 pr-3 text-xs text-[#F8FAFC] placeholder-[#64748B] focus:border-[#D97706] focus:outline-none"
                      />
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                      <select
                        aria-label="Filter spawner by faction"
                        value={spawnerFaction}
                        onChange={(e) => setSpawnerFaction(e.target.value as FactionId | 'All')}
                        className="rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1 text-xs text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
                      >
                        <option value="All">All Factions ({dataset.playableCards.length})</option>
                        {ALL_FACTIONS.map((f) => (
                          <option key={f} value={f}>
                            {f}
                          </option>
                        ))}
                      </select>

                      <label className="flex items-center gap-1.5 text-[#94A3B8] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={bypassCostChecks}
                          onChange={(e) => setBypassCostChecks(e.target.checked)}
                          className="accent-[#D97706]"
                        />
                        <span>Bypass LV/Cost gate</span>
                      </label>
                    </div>
                  </div>

                  {selectedCardToPlay && (
                    <div className="rounded-md border border-[#D97706] bg-[#D97706]/10 p-2.5 text-xs space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-[#F8FAFC]">
                          Placing: {selectedCardToPlay.name} ({selectedCardToPlay.id})
                        </span>
                        <button
                          type="button"
                          onClick={() => setSelectedCardToPlay(null)}
                          className="text-[#CBD5E1] hover:text-[#F8FAFC] cursor-pointer"
                        >
                          Cancel
                        </button>
                      </div>
                      <p className="text-[#CBD5E1]">
                        Click any highlighted {selectedCardToPlay.region} slot on {actingPlayer.name}&apos;s board.
                      </p>
                    </div>
                  )}

                  <div className="max-h-72 overflow-y-auto divide-y divide-[#334155]/70 rounded-md border border-[#334155] bg-[#0F172A]">
                    {spawnableCards.slice(0, 60).map((card) => {
                      const status = getCardQuickStatus(card);
                      const isSelected = selectedCardToPlay?.id === card.id;
                      const zalTaxResolved =
                        card.faction === 'Zal'
                          ? computeZalTaxCost(card.cost, validateLoyalty(actingPlayer.loyalty).zalTax)
                          : null;

                      return (
                        <button
                          key={card.id}
                          type="button"
                          onClick={() => {
                            setSelectedCardToPlay(isSelected ? null : card);
                            setSelectedBoardInstId(null);
                            setAttackingInstId(null);
                          }}
                          className={`w-full px-3 py-2 text-left transition-colors cursor-pointer ${
                            isSelected ? 'bg-[#D97706]/20' : 'hover:bg-[#1E293B]'
                          }`}
                        >
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="truncate text-xs font-medium text-[#F8FAFC]">
                              {card.name}{' '}
                              <span className="font-mono text-[11px] text-[#94A3B8]">
                                ({card.id})
                              </span>
                              {getCardScript(card.id) && (
                                <span className="ml-1.5 font-mono text-[10px] font-semibold text-[#C4B5FD]">
                                  FX
                                </span>
                              )}
                            </span>
                            <span
                              className={`font-mono text-[11px] shrink-0 ${
                                status.ok ? 'text-[#16A34A]' : 'text-[#94A3B8]'
                              }`}
                            >
                              {status.label}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center justify-between gap-2 font-mono text-[11px] text-[#94A3B8]">
                            <span>
                              {card.faction} {card.loyaltyLevel !== null ? `L${card.loyaltyLevel}` : 'Zal'} ·{' '}
                              {card.region} · {card.cost || '0'}
                              {zalTaxResolved !== null ? ` (=${zalTaxResolved})` : ''}
                            </span>
                            <span>
                              {card.atk !== null || card.hp !== null
                                ? `${card.atk ?? '—'}/${card.hp ?? '—'}`
                                : card.type}
                              {card.dur !== null ? ` · D${card.dur}` : ''}
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Deterministic Engine Event Log */}
              <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-[#F8FAFC]">Engine Event Log</h2>
                  <span className="font-mono text-xs tabular-nums text-[#94A3B8]">
                    {match.actionLog.length} events
                  </span>
                </div>
                <ol className="max-h-72 overflow-y-auto divide-y divide-[#334155]/60 rounded-md border border-[#334155] bg-[#0F172A] text-xs">
                  {match.actionLog.map((ev) => (
                    <li key={ev.id} className="px-3 py-2 space-y-0.5">
                      <div className="flex items-center justify-between font-mono text-[11px] text-[#94A3B8]">
                        <span>
                          T{ev.turn}·{ev.phase} · {ev.actor}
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
