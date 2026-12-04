import { useMemo, useState } from 'react';
import { RotateCcw, Search, Swords, Undo2 } from 'lucide-react';
import {
  ALL_FACTIONS,
  NON_ZAL_FACTIONS,
  computeZalTaxCost,
  getBoardTopology,
  getEffectiveSpd,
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
  FactionId,
  MatchAction,
  MatchState,
  PlayerId,
} from '../engine/types';
import type { RemnantsDataset } from '../data/tabs';

interface RulesHarnessViewProps {
  dataset: RemnantsDataset;
}

export function RulesHarnessView({ dataset }: RulesHarnessViewProps) {
  const [match, setMatch] = useState<MatchState>(() => createInitialMatchState());
  const [selectedCardToPlay, setSelectedCardToPlay] = useState<CardDefinition | null>(null);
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

  const dispatch = (action: MatchAction) => {
    setMatch((prev) => dispatchMatchAction(prev, action, cardCatalog));
  };

  const actingPlayerId: PlayerId = match.priorityPlayer;
  const actingPlayer = match.players[actingPlayerId];

  // Combine playable cards + playable-stat Card Backs (Drone, Husk, Crowd Member)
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

    // Prioritize cards legal for the acting player's declared Loyalty first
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
    return { ok: true, label: match.replyChain.active ? `Legal Reply (SPD ${spd})` : `Legal (SPD ${spd})` };
  };

  const handleSlotClick = (
    owner: PlayerId,
    row: BoardRow,
    slotIndex: number,
    existing: BoardCardInstance | null
  ) => {
    // 1. If in Attack targeting mode, attempt to declare attack on this slot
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

    // 2. If placing a selected card onto an empty slot of the acting player
    if (selectedCardToPlay && owner === actingPlayerId && existing === null) {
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

    // 3. Otherwise inspect the clicked board card
    if (existing) {
      setSelectedBoardInstId(existing.instanceId);
      setSelectedCardToPlay(null);
    } else {
      setSelectedBoardInstId(null);
    }
  };

  const renderPlayerBoard = (playerId: PlayerId, flipRowOrder: boolean) => {
    const player = match.players[playerId];
    const loyaltyInfo = validateLoyalty(player.loyalty);
    const topology = getBoardTopology(player.loyalty);
    const isPriority = match.priorityPlayer === playerId;
    const isActiveTurn = match.activePlayer === playerId;
    const isEditingLoyalty = editingLoyaltyFor === playerId;

    const declaredSummary =
      loyaltyInfo.declaredFactions.length > 0
        ? loyaltyInfo.declaredFactions.map((f) => `${f} L${player.loyalty[f]}`).join(' · ')
        : 'Mono-Zal (0 declared)';

    const directAttackCheck = attackingInstId
      ? getAttackLegality(match, actingPlayerId, attackingInstId, playerId, null)
      : null;

    const rowsToRender: Array<{ row: BoardRow; label: string; slots: Array<BoardCardInstance | null> }> =
      flipRowOrder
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
              <span aria-hidden="true" className="text-[#475569]">·</span>
              <span className="font-mono tabular-nums font-semibold text-[#F8FAFC]">
                HP {player.life}
              </span>
              <span aria-hidden="true" className="text-[#475569]">·</span>
              <span className="text-xs text-[#94A3B8]">
                {isActiveTurn ? 'Active Turn' : 'Opposing Turn'}
                {isPriority ? ' · Has Priority' : ''}
              </span>
            </div>
            <p className="text-xs text-[#94A3B8]">
              {declaredSummary} · Zal Tax <span className="font-mono tabular-nums text-[#CBD5E1]">T={loyaltyInfo.zalTax}</span> · Discard{' '}
              <span className="font-mono tabular-nums text-[#CBD5E1]">{player.discard.length}</span>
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
                  : `Direct Attack Protected`}
              </button>
            )}

            <button
              type="button"
              onClick={() => setEditingLoyaltyFor(isEditingLoyalty ? null : playerId)}
              aria-expanded={isEditingLoyalty}
              className="rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-[#CBD5E1] hover:border-[#475569] hover:text-[#F8FAFC] whitespace-nowrap cursor-pointer"
            >
              {isEditingLoyalty ? 'Done Loyalty' : `Loyalty (${loyaltyInfo.totalPoints}/4)`}
            </button>
          </div>
        </div>

        {/* Active Faction Resource Bar */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 border-y border-[#334155] py-1.5 text-xs">
          {player.loyalty.Kingdom > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="text-[#94A3B8]">LV</span>
              <button
                type="button"
                aria-label={`Decrease Kingdom LV for ${player.name}`}
                onClick={() => dispatch({ type: 'ADJUST_RESOURCE', player: playerId, key: 'kingdomLv', delta: -1 })}
                className="h-6 w-6 rounded border border-[#334155] bg-[#0F172A] font-mono text-[#CBD5E1] hover:border-[#475569] cursor-pointer"
              >
                -
              </button>
              <span className="w-5 text-center font-mono tabular-nums font-medium text-[#F8FAFC]">
                {player.resources.kingdomLv}
              </span>
              <button
                type="button"
                aria-label={`Increase Kingdom LV for ${player.name}`}
                onClick={() => dispatch({ type: 'ADJUST_RESOURCE', player: playerId, key: 'kingdomLv', delta: 1 })}
                className="h-6 w-6 rounded border border-[#334155] bg-[#0F172A] font-mono text-[#CBD5E1] hover:border-[#475569] cursor-pointer"
              >
                +
              </button>
            </div>
          )}

          {player.loyalty.Sorcerers > 0 && (
            <div className="flex items-center gap-1.5">
              <span className="text-[#94A3B8]">MP</span>
              <button
                type="button"
                aria-label={`Decrease MP for ${player.name}`}
                onClick={() => dispatch({ type: 'ADJUST_RESOURCE', player: playerId, key: 'sorcererMp', delta: -1 })}
                className="h-6 w-6 rounded border border-[#334155] bg-[#0F172A] font-mono text-[#CBD5E1] cursor-pointer"
              >
                -
              </button>
              <span className="w-5 text-center font-mono tabular-nums font-medium text-[#F8FAFC]">
                {player.resources.sorcererMp}
              </span>
              <button
                type="button"
                aria-label={`Increase MP for ${player.name}`}
                onClick={() => dispatch({ type: 'ADJUST_RESOURCE', player: playerId, key: 'sorcererMp', delta: 1 })}
                className="h-6 w-6 rounded border border-[#334155] bg-[#0F172A] font-mono text-[#CBD5E1] cursor-pointer"
              >
                +
              </button>
            </div>
          )}

          {player.loyalty.Machines > 0 && (
            <div className="flex items-center gap-3">
              <span className="font-mono tabular-nums text-[#CBD5E1]">
                M: {player.resources.machineMaterial} · P: {player.resources.machinePower}
              </span>
              <button
                type="button"
                onClick={() => {
                  dispatch({ type: 'ADJUST_RESOURCE', player: playerId, key: 'machineMaterial', delta: 1 });
                  dispatch({ type: 'ADJUST_RESOURCE', player: playerId, key: 'machinePower', delta: 4 });
                }}
                className="text-[#D97706] hover:underline cursor-pointer"
              >
                +1M/+4P (S Use)
              </button>
            </div>
          )}

          {player.loyalty.Arena > 0 && (
            <div className="flex items-center gap-3 font-mono tabular-nums text-[#CBD5E1]">
              <span>Cheers: {player.resources.arenaCheers}</span>
              <span>Boos: {player.resources.arenaBoos}</span>
              <span className="text-[#94A3B8]">
                Arena Front Cap: {topology.arenaFrontCap}
              </span>
            </div>
          )}

          {player.loyalty.Reanimators > 0 && (
            <span className="font-mono tabular-nums text-[#94A3B8]">
              Hand Plays/Turn: {2 + Math.floor(player.discard.length / 8)}
            </span>
          )}

          {player.loyalty.Chronites >= 4 && (
            <span className="font-mono text-[#D97706]">Chronites L4: Min SPD 1</span>
          )}
        </div>

        {/* Inline 4-Point Loyalty Allocator */}
        {isEditingLoyalty && (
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
                    selectedCardToPlay !== null &&
                    ownerCanPlace(playerId, actingPlayerId, selectedCardToPlay, row, inst);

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
                      className={`min-h-[72px] rounded-md border p-2 text-left transition-colors flex flex-col justify-between cursor-pointer ${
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
                            <p className="truncate text-xs font-semibold text-[#F8FAFC]">
                              {inst.card.name}
                            </p>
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
      </section>
    );
  };

  return (
    <div className="mx-auto max-w-[1440px] px-6 py-6 space-y-5">
      {/* Turn / Phase / Harness Controls */}
      <section className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#334155] bg-[#1E293B] px-5 py-3.5">
        <div className="flex flex-wrap items-center gap-4">
          <div className="font-mono text-sm tabular-nums text-[#F8FAFC]">
            Turn {match.turnNumber} · {match.players[match.activePlayer].name}
          </div>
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
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => dispatch({ type: 'ADVANCE_PHASE' })}
            className="rounded-md bg-[#D97706] px-3.5 py-2 text-xs font-medium text-[#0F172A] hover:bg-[#F59E0B] transition-colors whitespace-nowrap cursor-pointer"
          >
            Advance Phase
          </button>
          <button
            type="button"
            onClick={() => dispatch({ type: 'TICK_DUR', player: actingPlayerId })}
            className="rounded-md border border-[#334155] bg-[#0F172A] px-3.5 py-2 text-xs font-medium text-[#F8FAFC] hover:border-[#475569] transition-colors whitespace-nowrap cursor-pointer"
          >
            Tick DUR ({actingPlayerId})
          </button>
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
              dispatch({ type: 'RESET' });
              setSelectedCardToPlay(null);
              setSelectedBoardInstId(null);
              setAttackingInstId(null);
            }}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] px-3 py-2 text-xs font-medium text-[#94A3B8] hover:text-[#F8FAFC] hover:border-[#475569] whitespace-nowrap cursor-pointer"
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Reset Match</span>
          </button>
        </div>
      </section>

      {/* Active Reply Chain / Speed Floor Strip */}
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
                ? `Play a card with SPD >= ${match.replyChain.speedFloor} to Reply, or Pass Priority to resolve LIFO (${match.replyChain.passedBy.length}/2 passed).`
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
                      : `${item.actor} Attack: ${item.attackerName} → ${item.targetName}`}
                  </span>
                  <span className="font-mono tabular-nums text-[#D97706]">SPD {item.spd}</span>
                </li>
              );
            })}
          </ol>
        )}
      </section>

      {/* Engine Validation / Rule Feedback Banner */}
      {match.lastError && (
        <div
          role="alert"
          className="rounded-md border border-[#DC2626]/70 bg-[#DC2626]/10 px-4 py-2.5 text-sm text-[#FCA5A5]"
        >
          Rule Check: {match.lastError}
        </div>
      )}

      {/* Main Tabletop & Spawner Grid */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12 items-start">
        {/* Left 8 Columns: Opposing P2 (top) and P1 (bottom) 5x2 Boards */}
        <div className="lg:col-span-8 space-y-4">
          {renderPlayerBoard('P2', true)}
          {renderPlayerBoard('P1', false)}
        </div>

        {/* Right 4 Columns: Card Spawner, Board Card Inspector & Deterministic Event Log */}
        <div className="lg:col-span-4 space-y-5">
          {/* Inspected Board Card Actions */}
          {inspectedBoardEntry && (
            <section className="rounded-lg border border-[#D97706]/70 bg-[#1E293B] p-4 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-mono text-xs text-[#94A3B8]">
                    {inspectedBoardEntry.playerId} · {inspectedBoardEntry.row === 'front' ? 'Front' : 'Back'} Slot{' '}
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
              <div className="flex flex-wrap items-center gap-2">
                {inspectedBoardEntry.playerId === actingPlayerId && (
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
              </div>
            </section>
          )}

          {/* Card Spawner */}
          <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Card Spawner</h2>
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
                    className={`rounded px-2.5 py-1 font-medium cursor-pointer transition-colors ${
                      actingPlayerId === pid
                        ? 'bg-[#D97706] text-[#0F172A]'
                        : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                    }`}
                  >
                    Act as {pid}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div>
                <label htmlFor="spawner-faction" className="sr-only">
                  Spawner faction filter
                </label>
                <select
                  id="spawner-faction"
                  value={spawnerFaction}
                  onChange={(e) => setSpawnerFaction(e.target.value as FactionId | 'All')}
                  className="w-full rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-2 text-xs text-[#F8FAFC]"
                >
                  <option value="All">All Factions</option>
                  {ALL_FACTIONS.map((f) => (
                    <option key={f} value={f}>
                      {f}
                    </option>
                  ))}
                </select>
              </div>
              <div className="relative">
                <Search
                  className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-[#94A3B8]"
                  aria-hidden="true"
                />
                <label htmlFor="spawner-search" className="sr-only">
                  Search spawner cards
                </label>
                <input
                  id="spawner-search"
                  type="search"
                  value={spawnerSearch}
                  onChange={(e) => setSpawnerSearch(e.target.value)}
                  placeholder="Filter cards..."
                  className="w-full rounded-md border border-[#334155] bg-[#0F172A] py-2 pl-8 pr-2.5 text-xs text-[#F8FAFC] placeholder:text-[#64748B]"
                />
              </div>
            </div>

            <label className="flex items-center gap-2 text-xs text-[#94A3B8] cursor-pointer">
              <input
                type="checkbox"
                checked={bypassCostChecks}
                onChange={(e) => setBypassCostChecks(e.target.checked)}
                className="rounded border-[#334155] bg-[#0F172A] accent-[#D97706]"
              />
              <span>Bypass Kingdom LV gate in sandbox</span>
            </label>

            {selectedCardToPlay && (
              <div className="rounded-md border border-[#D97706] bg-[#0F172A] p-3 space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#F8FAFC]">
                    Selected: {selectedCardToPlay.name} ({selectedCardToPlay.id})
                  </span>
                  <button
                    type="button"
                    onClick={() => setSelectedCardToPlay(null)}
                    className="text-xs text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
                <p className="text-xs text-[#D97706]">
                  Click any highlighted open {selectedCardToPlay.region} slot on {actingPlayer.name}&apos;s board to play.
                </p>
                {selectedCardToPlay.effects && (
                  <p className="whitespace-pre-wrap text-[11px] leading-relaxed text-[#CBD5E1] pt-1 border-t border-[#334155]">
                    {selectedCardToPlay.effects}
                  </p>
                )}
              </div>
            )}

            <div className="max-h-72 overflow-y-auto divide-y divide-[#334155] rounded-md border border-[#334155] bg-[#0F172A]">
              {spawnableCards.slice(0, 60).map((card) => {
                const status = getCardQuickStatus(card);
                const isSelected = selectedCardToPlay?.id === card.id;
                const zalTaxVal =
                  card.faction === 'Zal'
                    ? computeZalTaxCost(card.cost, validateLoyalty(actingPlayer.loyalty).zalTax)
                    : null;

                return (
                  <button
                    key={`${card.id}-${card.num}`}
                    type="button"
                    onClick={() => {
                      setSelectedCardToPlay(isSelected ? null : card);
                      setSelectedBoardInstId(null);
                      setAttackingInstId(null);
                    }}
                    className={`w-full px-3 py-2 text-left transition-colors cursor-pointer ${
                      isSelected
                        ? 'bg-[#263347]'
                        : 'hover:bg-[#1E293B]'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-2">
                      <span className="truncate text-xs font-medium text-[#F8FAFC]">
                        {card.name}
                      </span>
                      <span className="font-mono text-[11px] tabular-nums text-[#D97706] shrink-0">
                        {card.cost || '0'}
                        {zalTaxVal !== null ? ` (=${zalTaxVal})` : ''}
                      </span>
                    </div>
                    <div className="mt-0.5 flex items-center justify-between gap-2 font-mono text-[11px] tabular-nums">
                      <span className="text-[#94A3B8] truncate">
                        {card.faction} · {card.region} · LR {card.loyaltyLevel ?? 0} ·{' '}
                        {card.atk ?? '—'}/{card.hp ?? '—'} · S{getEffectiveSpd(card, actingPlayer.loyalty)}
                        {card.dur !== null ? ` · D${card.dur}` : ''}
                      </span>
                      <span className={status.ok ? 'text-[#16A34A] shrink-0' : 'text-[#94A3B8] shrink-0'}>
                        {status.ok ? 'Legal' : status.label}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </section>

          {/* Deterministic Action Log */}
          <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-semibold text-[#F8FAFC]">Deterministic Event Log</h2>
              <span className="font-mono text-xs tabular-nums text-[#94A3B8]">
                {match.actionLog.length} events
              </span>
            </div>
            <ol className="max-h-56 overflow-y-auto divide-y divide-[#334155]/70 rounded-md border border-[#334155] bg-[#0F172A] text-xs">
              {match.actionLog.map((evt) => (
                <li key={evt.id} className="px-3 py-2 space-y-0.5">
                  <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-[#94A3B8]">
                    <span>
                      #{evt.id} · T{evt.turn} {evt.phase} · {evt.actor}
                    </span>
                    <span
                      className={
                        evt.kind === 'ERROR'
                          ? 'text-[#DC2626]'
                          : evt.kind === 'REPLY' || evt.kind === 'COMBAT'
                            ? 'text-[#D97706]'
                            : evt.kind === 'RESOLVE'
                              ? 'text-[#16A34A]'
                              : 'text-[#94A3B8]'
                      }
                    >
                      {evt.kind}
                    </span>
                  </div>
                  <p className="text-[#CBD5E1] leading-snug">{evt.message}</p>
                </li>
              ))}
            </ol>
          </section>
        </div>
      </div>
    </div>
  );
}

function ownerCanPlace(
  boardOwner: PlayerId,
  actingPlayer: PlayerId,
  card: CardDefinition,
  row: BoardRow,
  existing: BoardCardInstance | null
): boolean {
  if (boardOwner !== actingPlayer) return false;
  if (existing !== null) return false;
  return isRowAllowedForCard(card, row);
}
