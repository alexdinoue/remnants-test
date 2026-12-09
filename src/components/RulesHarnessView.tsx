import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Eye,
  EyeOff,
  FastForward,
  Layers,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Trophy,
  Undo2,
} from 'lucide-react';
import { heuristicBot } from '../sim/bots';
import { getLegalActions } from '../sim/legalActions';
import {
  getEffectiveLoyaltyAllocation,
  hasFactionAccess,
} from '../engine/factionAccess';
import {
  FACTION_COLORS,
  NON_ZAL_FACTIONS,
  cardHasFaction,
  getBoardTopology,
  getEndPhaseHandLimit,
  getHandMpCardsCount,
  getLeadingLoyalty,
  getManaBatteryReserveHp,
  getReanimatorHandPlayLimit,
  getRowSlotCapacity,
  isRowAllowedForCard,
  validateCardPlay,
  validateLoyalty,
} from '../engine/factions';
import { getStoredMachinePowerForPlayer } from '../engine/machines';
import {
  dispatchWithAutoPass,
  getDiscardCardActivations,
  getOblivionCardActivations,
  passBothAndResolve,
} from '../engine/harnessHelpers';
import {
  PHASE_LABELS,
  PHASE_SEQUENCE,
  createInitialMatchState,
  getAttackLegality,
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
import { BoardCardTile } from './BoardCardTile';
import { DeckSetupPanel } from './DeckSetupPanel';
import { EffectPromptPanel } from './EffectPromptPanel';
import { FactionEffectsPanel } from './FactionEffectsPanel';
import { HandZone } from './HandZone';
import { InlineCardDrawer } from './InlineCardDrawer';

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
  // Hotseat QOL: Reply Auto-Pass defaults ON so actions resolve immediately until testing replies
  const [autoPassReplies, setAutoPassReplies] = useState(true);
  // Solo Play vs Bot + Hidden Opponent Hand
  const [p2IsBot, setP2IsBot] = useState(true);
  const [botPaused, setBotPaused] = useState(false);
  const [hideP2Hand, setHideP2Hand] = useState(true);
  const botSeedRef = useRef(0x5eed1234);

  const nextBotFloat = () => {
    let t = (botSeedRef.current += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  // Match mode hand card selection
  const [selectedHandCard, setSelectedHandCard] = useState<{
    player: PlayerId;
    handIndex: number;
  } | null>(null);
  const [playFutureSide, setPlayFutureSide] = useState(false);
  const [useAlternateCost, setUseAlternateCost] = useState(false);
  const [asPurityToken, setAsPurityToken] = useState(false);
  const [attachMpOnPlayCount, setAttachMpOnPlayCount] = useState(0);

  const [selectedBoardInstId, setSelectedBoardInstId] = useState<string | null>(null);
  const [attackingInstId, setAttackingInstId] = useState<string | null>(null);
  const [editingLoyaltyFor, setEditingLoyaltyFor] = useState<PlayerId | null>(null);
  const [logNewestFirst, setLogNewestFirst] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'log' | 'zones'>('log');

  const cardCatalog = useMemo(
    () => new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c])),
    [dataset.cards]
  );

  const p2NeedsBotMove = useMemo(() => {
    if (!p2IsBot || botPaused || match.mode !== 'MATCH') return false;
    if (match.stage === 'PRE_GAME' || match.stage === 'GAME_OVER') return false;
    const legal = getLegalActions(match, cardCatalog);
    return legal.actor === 'P2' && legal.actions.length > 0;
  }, [p2IsBot, botPaused, match, cardCatalog]);

  useEffect(() => {
    if (!p2NeedsBotMove) return;
    const timer = window.setTimeout(() => {
      setMatch((prev) => {
        const legal = getLegalActions(prev, cardCatalog);
        if (legal.actor !== 'P2' || legal.actions.length === 0) return prev;
        const chosen = heuristicBot.chooseAction(prev, legal.actions, 'P2', nextBotFloat, cardCatalog);
        let next = dispatchWithAutoPass(prev, chosen, cardCatalog, autoPassReplies);
        if (next.lastError) {
          for (const fallback of legal.actions) {
            const attempt = dispatchWithAutoPass(prev, fallback, cardCatalog, autoPassReplies);
            if (!attempt.lastError) {
              next = attempt;
              break;
            }
          }
        }
        return next;
      });
    }, 320);
    return () => window.clearTimeout(timer);
  }, [p2NeedsBotMove, match, cardCatalog, autoPassReplies]);

  const dispatch = (action: MatchAction) => {
    setMatch((prev) => dispatchWithAutoPass(prev, action, cardCatalog, autoPassReplies));
  };

  const handleToggleAutoPass = () => {
    setAutoPassReplies((prev) => {
      const nextVal = !prev;
      if (nextVal) {
        setMatch((cur) =>
          (cur.stage === 'ACTIVE' || cur.stage === 'GS_USE') &&
          cur.replyChain.active &&
          !cur.pendingPrompt
            ? passBothAndResolve(cur, cardCatalog, { preserveHistoryFrom: cur.history })
            : cur
        );
      }
      return nextVal;
    });
  };

  const handlePassBothAndResolve = () => {
    setMatch((cur) => passBothAndResolve(cur, cardCatalog));
  };

  const actingPlayerId: PlayerId = match.priorityPlayer;

  // Resolve the currently selected hand card definition (accounting for Chronites L2+ Future toggle)
  const resolvedSelectedHandDef: CardDefinition | null = useMemo(() => {
    if (!selectedHandCard) return null;
    const hand = match.players[selectedHandCard.player].hand;
    const base = hand[selectedHandCard.handIndex];
    if (!base) return null;
    if (
      playFutureSide &&
      hasFactionAccess(match.players[selectedHandCard.player], 'Chronites', 2) &&
      cardHasFaction(base, 'Chronites') &&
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

  const clearSelections = () => {
    setSelectedHandCard(null);
    setPlayFutureSide(false);
    setUseAlternateCost(false);
    setAsPurityToken(false);
    setAttachMpOnPlayCount(0);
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
    botSeedRef.current = (seed ^ 0x9e3779b9) >>> 0;
    setBotPaused(false);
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
          targetPlayer: existing.controller,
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
      const attachMpHandIndices: number[] = [];
      if (attachMpOnPlayCount > 0 && !asPurityToken) {
        const hand = match.players[selectedHandCard.player].hand;
        for (let i = 0; i < hand.length && attachMpHandIndices.length < attachMpOnPlayCount; i++) {
          if (i !== selectedHandCard.handIndex && hand[i].isMpCard) {
            attachMpHandIndices.push(i);
          }
        }
      }
      dispatch({
        type: 'PLAY_FROM_HAND',
        player: selectedHandCard.player,
        handIndex: selectedHandCard.handIndex,
        row,
        slotIndex,
        playFutureSide,
        useAlternateCost: useAlternateCost || undefined,
        asPurityToken: asPurityToken || undefined,
        attachMpHandIndices: attachMpHandIndices.length > 0 ? attachMpHandIndices : undefined,
      });
      setSelectedHandCard(null);
      setPlayFutureSide(false);
      setUseAlternateCost(false);
      setAsPurityToken(false);
      setAttachMpOnPlayCount(0);
      return;
    }

    // 3. Toggle inspect clicked board card
    if (existing) {
      setSelectedBoardInstId((prev) => (prev === existing.instanceId ? null : existing.instanceId));
      setSelectedHandCard(null);
      setPlayFutureSide(false);
    } else {
      setSelectedBoardInstId(null);
    }
  };

  const handleActivateBoardAbility = (
    player: PlayerId,
    instanceId: string,
    abilityId: string
  ) => {
    dispatch({ type: 'ACTIVATE_BOARD_ABILITY', player, instanceId, abilityId });
  };

  const handleActivateHandAbility = (
    player: PlayerId,
    handIndex: number,
    abilityId: string
  ) => {
    dispatch({ type: 'ACTIVATE_HAND_ABILITY', player, handIndex, abilityId });
    setSelectedHandCard(null);
    setPlayFutureSide(false);
  };

  const handleConvertHandToMp = (player: PlayerId, handIndex: number) => {
    dispatch({ type: 'CONVERT_HAND_CARD_TO_MP', player, handIndex });
    if (selectedHandCard?.player === player && selectedHandCard.handIndex === handIndex) {
      setSelectedHandCard(null);
      setPlayFutureSide(false);
    }
  };

  const handleConvertBoardToMp = (player: PlayerId, instanceId: string) => {
    dispatch({ type: 'CONVERT_BOARD_CARD_TO_MP', player, instanceId });
    if (selectedBoardInstId === instanceId) {
      setSelectedBoardInstId(null);
    }
    if (attackingInstId === instanceId) {
      setAttackingInstId(null);
    }
  };

  const handleOpenAttachMpPrompt = (player: PlayerId, targetInstanceId: string) => {
    dispatch({ type: 'OPEN_ATTACH_MP_PROMPT', player, targetInstanceId });
  };

  const handleExhaustCrowdMember = (
    player: PlayerId,
    instanceId: string,
    resource: 'CHEER' | 'BOO'
  ) => {
    dispatch({ type: 'EXHAUST_CROWD_MEMBER', player, instanceId, resource });
  };

  const handleReturnSidelinedToFront = (player: PlayerId, instanceId: string) => {
    dispatch({ type: 'RETURN_SIDELINED_TO_FRONT', player, instanceId });
  };

  const handleTransferMachinePower = (
    player: PlayerId,
    fromInstanceId: string | 'POOL',
    toInstanceId: string | 'POOL',
    amount: number
  ) => {
    dispatch({
      type: 'TRANSFER_MACHINE_POWER',
      player,
      fromInstanceId,
      toInstanceId,
      amount,
    });
  };

  const handleActivateFactionRule = (player: PlayerId, ruleId: FactionRuleActionId) => {
    dispatch({ type: 'ACTIVATE_FACTION_RULE', player, ruleId });
  };

  const handleToggleAttackMode = (instanceId: string) => {
    setAttackingInstId((prev) => (prev === instanceId ? null : instanceId));
    setSelectedHandCard(null);
    setPlayFutureSide(false);
  };

  const renderPlayerBoard = (playerId: PlayerId, flipRowOrder: boolean) => {
    const player = match.players[playerId];
    const loyaltyInfo = validateLoyalty(player.loyalty);
    const effectiveLoyalty = getEffectiveLoyaltyAllocation(player);
    const topology = getBoardTopology(effectiveLoyalty, { state: match, player });
    const leadingFaction = getLeadingLoyalty(effectiveLoyalty, player.leadingLoyaltyOrder);
    const accentColor = leadingFaction ? FACTION_COLORS[leadingFaction] : '#64748B';

    const isPriority = match.priorityPlayer === playerId;
    const isActiveTurn = match.activePlayer === playerId;
    const isEditingLoyalty = editingLoyaltyFor === playerId;

    const declaredSummary =
      loyaltyInfo.declaredFactions.length > 0
        ? player.leadingLoyaltyOrder.map((f) => `${f} L${player.loyalty[f]}`).join(' · ')
        : 'Mono-Zal (0 declared)';

    const directAttackCheck = attackingInstId
      ? getAttackLegality(match, actingPlayerId, attackingInstId, playerId, null)
      : null;

    const frontCap = getRowSlotCapacity(match, player, 'front');
    const backCap = getRowSlotCapacity(match, player, 'back');
    const paddedFront: Array<BoardCardInstance | null> = Array.from(
      { length: Math.max(player.frontSlots.length, frontCap) },
      (_, i) => player.frontSlots[i] ?? null
    );
    const paddedBack: Array<BoardCardInstance | null> = Array.from(
      { length: Math.max(player.backSlots.length, backCap) },
      (_, i) => player.backSlots[i] ?? null
    );
    const rowsToRender: Array<{
      row: BoardRow;
      label: string;
      slots: Array<BoardCardInstance | null>;
    }> = flipRowOrder
      ? [
          { row: 'back', label: topology.backLabel, slots: paddedBack },
          { row: 'front', label: topology.frontLabel, slots: paddedFront },
        ]
      : [
          { row: 'front', label: topology.frontLabel, slots: paddedFront },
          { row: 'back', label: topology.backLabel, slots: paddedBack },
        ];

    const oblEntries =
      match.stage === 'ACTIVE'
        ? player.oblivion.flatMap((card, oblIdx) =>
            getOblivionCardActivations(match, playerId, card, cardCatalog).map((ev) => ({
              card,
              oblIdx,
              ...ev,
            }))
          )
        : [];

    const disEntries =
      match.stage === 'ACTIVE'
        ? player.discard.flatMap((card, disIdx) =>
            getDiscardCardActivations(match, playerId, card, cardCatalog).map((ev) => ({
              card,
              disIdx,
              ...ev,
            }))
          )
        : [];

    return (
      <section
        aria-label={`${player.name} field`}
        style={{ borderTopWidth: '3px', borderTopColor: accentColor }}
        className={`rounded-lg border p-3 space-y-2.5 transition-colors ${
          isPriority
            ? 'border-[#D97706] bg-[#1E293B]'
            : 'border-[#334155] bg-[#1E293B]/75'
        }`}
      >
        {/* Player Header & Compact Resource Summary Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5 min-w-0">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <h2 className="font-semibold text-[#F8FAFC]">
                {player.name}
                {playerId === 'P2' && p2IsBot ? ' (Bot)' : ''}
              </h2>
              {playerId === 'P2' && p2NeedsBotMove && (
                <span className="inline-flex items-center gap-1 rounded bg-[#7C3AED]/25 border border-[#A78BFA]/60 px-2 py-0.5 text-[11px] font-medium text-[#DDD6FE] animate-pulse">
                  <Bot className="h-3 w-3" aria-hidden="true" />
                  <span>Thinking…</span>
                </span>
              )}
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
              <span
                className={`text-xs ${
                  isActiveTurn ? 'text-[#FDE68A] font-medium' : 'text-[#94A3B8]'
                }`}
              >
                {isActiveTurn ? 'Active Turn' : 'Opposing Turn'}
                {isPriority ? ' · Priority' : ''}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[#94A3B8]">
              <span>{declaredSummary}</span>
              <span aria-hidden="true" className="text-[#475569]">·</span>
              <span className="font-mono tabular-nums text-[#CBD5E1]">
                Tax T={loyaltyInfo.zalTax}
              </span>
              {match.mode === 'MATCH' && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono tabular-nums text-[#CBD5E1]">
                    Hand Limit {getEndPhaseHandLimit(player, match)}
                  </span>
                </>
              )}

              {/* Live Faction Resource Counters */}
              {hasFactionAccess(player, 'Kingdom', 0, undefined, match) && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono tabular-nums font-semibold text-[#F8FAFC]">
                    LV {player.resources.kingdomLv}
                    {player.kingdomLeveledThisTurn && (
                      <span className="font-sans font-normal text-[#4ADE80]"> (Leveled)</span>
                    )}
                    {player.activePayDiscount && (
                      <span className="font-sans font-medium text-[#34D399]">
                        {' '}· Pay -{player.activePayDiscount.amount}
                      </span>
                    )}
                  </span>
                </>
              )}

              {hasFactionAccess(player, 'Sorcerers', 0, undefined, match) && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono tabular-nums text-[#C084FC]">
                    Hand MP <strong className="text-[#E9D5FF]">{getHandMpCardsCount(player)}</strong>
                    {getManaBatteryReserveHp(player) > 0 && (
                      <span className="text-[#38BDF8]">
                        {' '}· Battery {getManaBatteryReserveHp(player)}
                      </span>
                    )}
                    {player.resources.sorcererMp > 0 && (
                      <span className="text-[#CBD5E1]"> · Pool {player.resources.sorcererMp}</span>
                    )}
                  </span>
                </>
              )}

              {hasFactionAccess(player, 'Machines', 0, undefined, match) && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono tabular-nums text-[#CBD5E1]">
                    M:{player.resources.machineMaterial} · P:{player.resources.machinePower}
                    {getStoredMachinePowerForPlayer(player) > 0 && (
                      <span className="text-[#5EEAD4]">
                        {' '}(+{getStoredMachinePowerForPlayer(player)} Stored)
                      </span>
                    )}
                  </span>
                </>
              )}

              {hasFactionAccess(player, 'Arena', 0, undefined, match) && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono tabular-nums text-[#CBD5E1]">
                    C:{player.resources.arenaCheers} · B:{player.resources.arenaBoos} · Cap:
                    {topology.arenaFrontCap ?? 1}
                  </span>
                </>
              )}

              {hasFactionAccess(player, 'Reanimators', 0, undefined, match) && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono tabular-nums text-[#CBD5E1]">
                    Plays {player.reanimatorHandPlaysThisTurn}/{getReanimatorHandPlayLimit(player)}
                  </span>
                </>
              )}

              {hasFactionAccess(player, 'Chronites', 2, undefined, match) && player.deck.length > 0 && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono text-[#7DD3FC]" title="Chronites [L2]: Top card of deck is always revealed">
                    Top Deck: <strong className="font-sans text-[#E0F2FE]">{player.deck[0].name}</strong>
                  </span>
                </>
              )}

              {player.chroniteSetAsideCards.length > 0 && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono text-[#38BDF8]">
                    Set-Aside: {player.chroniteSetAsideCards.length} CN
                  </span>
                </>
              )}

              {player.blockCostReductionUntilStartOf && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono text-[#FB7185]">Subjugated (No Cost Reduction)</span>
                </>
              )}

              {(player.suppressedFactionTiers?.length ?? 0) > 0 && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono text-[#FB7185]">
                    Outlawed: {player.suppressedFactionTiers!.map((s) => `${s.faction} L${s.tier}`).join(', ')}
                  </span>
                </>
              )}

              {player.forcedOpponentRuleActivation && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono text-[#FBBF24]">
                    Manipulated ({player.forcedOpponentRuleActivation.ruleId})
                  </span>
                </>
              )}

              {match.discardToOblivionAuras.some(
                (a) => a.targetPlayer === 'ALL' || a.targetPlayer === playerId
              ) && (
                <>
                  <span aria-hidden="true" className="text-[#475569]">·</span>
                  <span className="font-mono text-[#F472B6]">Void Anchor: Discard→Oblivion</span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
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
                className={`rounded-md border px-3 py-1.5 text-xs font-semibold whitespace-nowrap cursor-pointer transition-colors ${
                  directAttackCheck?.legal
                    ? 'border-[#DC2626] bg-[#DC2626] text-white hover:bg-[#EF4444]'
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

        {/* Always-Visible Faction Effects Panel (Active, Ready, Used, Inactive + Optional Locked) */}
        <FactionEffectsPanel
          match={match}
          playerId={playerId}
          onActivateFactionRule={handleActivateFactionRule}
        />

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

        {/* 5x2 Spatial Slots with Activatable Glow & Direct On-Card Action Buttons */}
        <div className="space-y-2">
          {rowsToRender.map(({ row, label, slots }) => (
            <div key={row} className="space-y-1">
              <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                <span>{label}</span>
                <span className="font-mono tabular-nums">
                  {slots.filter(Boolean).length} / {slots.length} occupied
                </span>
              </div>
              <div
                className={`grid gap-2 ${
                  slots.length > 5 ? 'grid-cols-3 sm:grid-cols-6' : 'grid-cols-5'
                }`}
              >
                {slots.map((inst, idx) => {
                  const slotLocked = isSlotLocked(match, playerId, row, idx);
                  const rowCap = getRowSlotCapacity(match, player, row);
                  const isPlaceableTarget =
                    !slotLocked &&
                    idx < rowCap &&
                    activePlacementCard !== null &&
                    activePlacementOwner === playerId &&
                    inst === null &&
                    (asPurityToken ? row === 'front' : isRowAllowedForCard(activePlacementCard, row)) &&
                    (match.mode === 'SANDBOX' ||
                      validateCardPlay(activePlacementCard, player, row, idx, {
                        bypassCostChecks: true,
                        fromHand: true,
                        state: match,
                        useAlternateCost,
                        asPurityToken,
                      }).legal);

                  const isAttachMpTarget =
                    isAttachingHandMp &&
                    selectedHandCard?.player === playerId &&
                    inst !== null &&
                    inst.card.faction === 'Sorcerers' &&
                    (match.mode === 'SANDBOX' || inst.attachedMp.length === 0);

                  return (
                    <BoardCardTile
                      key={idx}
                      match={match}
                      playerId={playerId}
                      row={row}
                      rowLabel={label}
                      slotIndex={idx}
                      inst={inst}
                      actingPlayerId={actingPlayerId}
                      attackingInstId={attackingInstId}
                      selectedBoardInstId={selectedBoardInstId}
                      isPlaceableTarget={isPlaceableTarget}
                      isAttachMpTarget={isAttachMpTarget}
                      onSlotClick={handleSlotClick}
                      onActivateBoardAbility={handleActivateBoardAbility}
                      onToggleAttackMode={handleToggleAttackMode}
                      onOpenAttachMpPrompt={handleOpenAttachMpPrompt}
                      onExhaustCrowdMember={handleExhaustCrowdMember}
                      onReturnSidelinedToFront={handleReturnSidelinedToFront}
                      onTransferMachinePower={handleTransferMachinePower}
                    />
                  );
                })}
              </div>
            </div>
          ))}
        </div>

        {/* Contextual Inline Card Action Drawer (right next to the clicked board or hand card!) */}
        <InlineCardDrawer
          match={match}
          playerId={playerId}
          selectedBoardInstId={selectedBoardInstId}
          selectedHandIndex={
            selectedHandCard?.player === playerId ? selectedHandCard.handIndex : null
          }
          resolvedSelectedHandDef={
            selectedHandCard?.player === playerId ? resolvedSelectedHandDef : null
          }
          playFutureSide={selectedHandCard?.player === playerId ? playFutureSide : false}
          useAlternateCost={selectedHandCard?.player === playerId ? useAlternateCost : false}
          asPurityToken={selectedHandCard?.player === playerId ? asPurityToken : false}
          attachMpOnPlayCount={selectedHandCard?.player === playerId ? attachMpOnPlayCount : 0}
          cardCatalog={cardCatalog}
          attackingInstId={attackingInstId}
          onCloseBoard={() => {
            setSelectedBoardInstId(null);
            setAttackingInstId(null);
          }}
          onCloseHand={() => {
            setSelectedHandCard(null);
            setPlayFutureSide(false);
            setUseAlternateCost(false);
            setAsPurityToken(false);
            setAttachMpOnPlayCount(0);
          }}
          onToggleFutureSide={setPlayFutureSide}
          onToggleAlternateCost={setUseAlternateCost}
          onTogglePurityToken={setAsPurityToken}
          onChangeAttachMpOnPlayCount={setAttachMpOnPlayCount}
          onActivateBoardAbility={handleActivateBoardAbility}
          onActivateHandAbility={handleActivateHandAbility}
          onConvertHandToMp={handleConvertHandToMp}
          onConvertBoardToMp={handleConvertBoardToMp}
          onOpenAttachMpPrompt={handleOpenAttachMpPrompt}
          onToggleAttackMode={handleToggleAttackMode}
          onExhaustCrowdMember={handleExhaustCrowdMember}
          onReturnSidelinedToFront={handleReturnSidelinedToFront}
          onTransferMachinePower={handleTransferMachinePower}
          onToggleExhaustSandbox={(pid, r, idx) =>
            dispatch({ type: 'TOGGLE_EXHAUST', player: pid, row: r, slotIndex: idx })
          }
          onRemoveBoardCardSandbox={(pid, r, idx) => {
            dispatch({ type: 'REMOVE_BOARD_CARD', player: pid, row: r, slotIndex: idx });
            setSelectedBoardInstId(null);
            setAttackingInstId(null);
          }}
        />

        {/* Oblivion (Obl) Activatable Abilities Strip */}
        {oblEntries.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-[#334155] pt-2 text-xs">
            <span className="font-mono text-[11px] text-[#94A3B8]">
              Oblivion ({player.oblivion.length}):
            </span>
            {oblEntries.map(({ card, oblIdx, ability, activatableNow, disabledReason }) => (
              <button
                key={`${card.id}-${oblIdx}-${ability.abilityId}`}
                type="button"
                disabled={!activatableNow}
                onClick={() =>
                  dispatch({
                    type: 'ACTIVATE_OBLIVION_ABILITY',
                    player: playerId,
                    oblivionIndex: oblIdx,
                    abilityId: ability.abilityId,
                  })
                }
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-all ${
                  activatableNow
                    ? 'bg-[#7C3AED] text-white hover:bg-[#8B5CF6] shadow-[0_0_12px_rgba(124,58,237,0.45)] cursor-pointer'
                    : 'border border-[#334155] bg-[#0F172A] text-[#94A3B8] opacity-55 cursor-not-allowed'
                }`}
              >
                <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>
                  {card.name} — {ability.label}
                  {!activatableNow && disabledReason ? ` (${disabledReason})` : ''}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Discard (Dis) Activatable Abilities Strip */}
        {disEntries.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 border-t border-[#334155] pt-2 text-xs">
            <span className="font-mono text-[11px] text-[#94A3B8]">
              Discard ({player.discard.length}):
            </span>
            {disEntries.map(({ card, disIdx, ability, activatableNow, disabledReason }) => (
              <button
                key={`${card.id}-dis-${disIdx}-${ability.abilityId}`}
                type="button"
                disabled={!activatableNow}
                onClick={() =>
                  dispatch({
                    type: 'ACTIVATE_DISCARD_ABILITY',
                    player: playerId,
                    discardIndex: disIdx,
                    abilityId: ability.abilityId,
                  })
                }
                className={`inline-flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-all ${
                  activatableNow
                    ? 'bg-[#7C3AED] text-white hover:bg-[#8B5CF6] shadow-[0_0_12px_rgba(124,58,237,0.45)] cursor-pointer'
                    : 'border border-[#334155] bg-[#0F172A] text-[#94A3B8] opacity-55 cursor-not-allowed'
                }`}
              >
                <Sparkles className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>
                  {card.name} — {ability.label}
                  {!activatableNow && disabledReason ? ` (${disabledReason})` : ''}
                </span>
              </button>
            ))}
          </div>
        )}

        {/* Player Hand Zone (Match Mode) */}
        {match.mode === 'MATCH' && (
          <HandZone
            match={match}
            playerId={playerId}
            cardCatalog={cardCatalog}
            hidden={hideP2Hand && playerId === 'P2'}
            selectedHandIndex={
              selectedHandCard?.player === playerId ? selectedHandCard.handIndex : null
            }
            playFutureSide={selectedHandCard?.player === playerId ? playFutureSide : false}
            onSelectHandCard={(pid, idx) => {
              setPlayFutureSide(false);
              setUseAlternateCost(false);
              setAsPurityToken(false);
              setAttachMpOnPlayCount(0);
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
            onActivateHandAbility={handleActivateHandAbility}
            onConvertHandToMp={handleConvertHandToMp}
          />
        )}
      </section>
    );
  };

  return (
    <div className="mx-auto max-w-[1520px] px-4 py-4 space-y-3.5">
      {/* Slim Top Match Toolbar (when in active match) */}
      {match.stage !== 'PRE_GAME' && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#334155] bg-[#1E293B] px-4 py-2">
          <div className="flex flex-wrap items-center gap-2.5 text-xs">
            <span className="font-semibold text-[#F8FAFC]">
              {p2IsBot ? 'Solo Match (vs Heuristic Bot)' : 'Hotseat Match Tester'}
            </span>
            <span aria-hidden="true" className="text-[#475569]">·</span>
            <span className="font-mono text-[#94A3B8]">
              {match.players.P1.deckName} vs {match.players.P2.deckName}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setP2IsBot((prev) => {
                  const next = !prev;
                  setHideP2Hand(next);
                  setBotPaused(false);
                  return next;
                });
              }}
              className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1 text-xs font-medium whitespace-nowrap cursor-pointer ${
                p2IsBot
                  ? 'border-[#A78BFA]/70 bg-[#7C3AED]/20 text-[#DDD6FE] hover:bg-[#7C3AED]/30'
                  : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569]'
              }`}
            >
              <Bot className="h-3.5 w-3.5" aria-hidden="true" />
              <span>P2 Bot: {p2IsBot ? 'ON' : 'OFF'}</span>
            </button>
            {p2IsBot && (
              <button
                type="button"
                onClick={() => setBotPaused((prev) => !prev)}
                className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer ${
                  botPaused
                    ? 'border-[#D97706] bg-[#D97706]/20 text-[#FDE68A]'
                    : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569]'
                }`}
              >
                {botPaused ? (
                  <>
                    <Play className="h-3 w-3" aria-hidden="true" />
                    <span>Resume Bot</span>
                  </>
                ) : (
                  <>
                    <Pause className="h-3 w-3" aria-hidden="true" />
                    <span>Pause Bot</span>
                  </>
                )}
              </button>
            )}
            <button
              type="button"
              onClick={() => setHideP2Hand((prev) => !prev)}
              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer ${
                hideP2Hand
                  ? 'border-[#38BDF8]/60 bg-[#0284C7]/15 text-[#BAE6FD]'
                  : 'border-[#334155] bg-[#0F172A] text-[#94A3B8] hover:text-[#F8FAFC]'
              }`}
            >
              {hideP2Hand ? (
                <>
                  <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>P2 Hand Hidden</span>
                </>
              ) : (
                <>
                  <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>P2 Hand Visible</span>
                </>
              )}
            </button>
            <button
              type="button"
              onClick={() => onOpenDeckBuilder(null)}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] bg-[#0F172A] px-3 py-1 text-xs font-medium text-[#CBD5E1] hover:text-[#F8FAFC] hover:border-[#475569] whitespace-nowrap cursor-pointer"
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
              className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] px-3 py-1 text-xs font-medium text-[#94A3B8] hover:text-[#F8FAFC] hover:border-[#475569] whitespace-nowrap cursor-pointer"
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
          p2IsBot={p2IsBot}
          onChangeP2IsBot={(next) => {
            setP2IsBot(next);
            setHideP2Hand(next);
            setBotPaused(false);
          }}
          onStartMatch={handleStartMatch}
          onEditInDeckBuilder={onOpenDeckBuilder}
        />
      ) : (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 items-start">
          {/* Left 9 Columns: P2 (top) -> Center Command & Auto-Pass Strip -> P1 (bottom) */}
          <div className="lg:col-span-9 space-y-3">
            {renderPlayerBoard('P2', true)}

            {/* Center Command Strip: Phase Advancing, Reply Auto-Pass Toggle, Reply Chain, Prompts & Alerts */}
            <div
              className="space-y-2 lg:sticky lg:top-[64px] lg:z-20"
              aria-label="Match Controls and Reply Chain"
            >
              <section
                aria-label="Turn and Phase Controls"
                className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#D97706]/60 bg-[#1E293B] px-4 py-2 shadow-[0_8px_24px_rgba(15,23,42,0.85)]"
              >
                <div className="flex flex-wrap items-center gap-3">
                  <div className="font-mono text-sm font-semibold tabular-nums text-[#F8FAFC]">
                    {match.stage === 'GS_SETUP'
                      ? 'Game Start (GS) · Starting Card'
                      : match.stage === 'MULLIGAN'
                        ? 'Game Start (GS) · Mulligan'
                        : match.stage === 'GS_USE'
                          ? 'Game Start (GS) · GS (Use)'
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
                  {/* Reply Auto-Pass Toggle */}
                  {match.stage === 'ACTIVE' && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={autoPassReplies}
                      onClick={handleToggleAutoPass}
                      title="When ON, Reply Chains auto-pass and resolve immediately. Turn OFF when you want to test Replies and Speed Floor chains."
                      className={`inline-flex items-center gap-1.5 rounded-md border px-3 py-1.5 text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                        autoPassReplies
                          ? 'border-[#16A34A] bg-[#16A34A]/20 text-[#86EFAC] hover:bg-[#16A34A]/30'
                          : 'border-[#475569] bg-[#0F172A] text-[#CBD5E1] hover:border-[#D97706] hover:text-[#FDE68A]'
                      }`}
                    >
                      <FastForward className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span>Auto-Pass Replies: {autoPassReplies ? 'ON' : 'OFF'}</span>
                    </button>
                  )}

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
                      if (p2IsBot) setBotPaused(true);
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
                  className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#D97706] bg-[#D97706]/10 px-4 py-2.5"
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

              {/* Post-Mulligan GS (Use) Banner (Chronites L4 & Arena L1) */}
              {match.stage === 'GS_USE' && (
                <section
                  aria-label="Game Start GS Use"
                  className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-[#38BDF8] bg-[#38BDF8]/10 px-4 py-2.5"
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2 text-sm">
                      <span className="font-semibold text-[#F8FAFC]">
                        GS (Use) — {match.players[match.priorityPlayer].name}
                      </span>
                      <span aria-hidden="true" className="text-[#475569]">·</span>
                      <span className="font-mono text-xs text-[#38BDF8]">
                        Post-Mulligan GS (Use) Window
                      </span>
                    </div>
                    <p className="text-xs text-[#CBD5E1]">
                      Activate any ready GS (Use) faction rule (Chronites L4 or Arena L1) from Faction Effects, or pass into Turn 1.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={match.pendingPrompt !== null || match.replyChain.active}
                    onClick={() =>
                      dispatch({ type: 'PASS_GS_USE', player: match.priorityPlayer })
                    }
                    className="rounded-md bg-[#38BDF8] px-4 py-2 text-xs font-semibold text-[#0F172A] hover:bg-[#7DD3FC] disabled:opacity-40 transition-colors whitespace-nowrap cursor-pointer"
                  >
                    Pass GS (Use) ({match.priorityPlayer})
                  </button>
                </section>
              )}

              {/* Active Reply Chain Strip (Compact when idle + Auto-Pass ON; Full when open or Auto-Pass OFF) */}
              {(match.stage === 'ACTIVE' || match.stage === 'GS_USE') &&
                (match.replyChain.active || !autoPassReplies) && (
                <section
                  aria-label="Speed Floor Reply Chain"
                  className={`rounded-lg border px-4 py-2.5 transition-colors ${
                    match.replyChain.active
                      ? 'border-[#D97706] bg-[#D97706]/10'
                      : 'border-[#334155] bg-[#1E293B]'
                  }`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-semibold text-[#F8FAFC]">
                          {match.replyChain.active ? 'Reply Chain Open' : 'Manual Reply Mode'}
                        </span>
                        <span aria-hidden="true" className="text-[#475569]">·</span>
                        <span className="font-mono tabular-nums text-[#D97706] font-semibold">
                          Speed Floor: SPD {match.replyChain.active ? match.replyChain.speedFloor : '—'}
                        </span>
                        <span aria-hidden="true" className="text-[#475569]">·</span>
                        <span className="text-[#CBD5E1]">
                          Priority: {match.players[match.priorityPlayer].name}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#94A3B8]">
                        {match.replyChain.active
                          ? `${match.players[match.priorityPlayer].name} may play a glowing (Re) card/effect with SPD >= ${match.replyChain.speedFloor} or pass to resolve LIFO (${match.replyChain.passedBy.length}/2 passes).`
                          : 'Manual Reply testing active — every play, attack, and effect opens a Reply Chain until both players pass.'}
                      </p>
                    </div>

                    {match.replyChain.active && (
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            dispatch({ type: 'PASS_PRIORITY', player: match.priorityPlayer })
                          }
                          className="rounded-md bg-[#D97706] px-3.5 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] transition-colors whitespace-nowrap cursor-pointer"
                        >
                          Pass Priority ({match.priorityPlayer})
                        </button>
                        <button
                          type="button"
                          onClick={handlePassBothAndResolve}
                          className="rounded-md border border-[#D97706]/70 bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-[#FDE68A] hover:bg-[#D97706]/20 transition-colors whitespace-nowrap cursor-pointer"
                        >
                          Pass Both &amp; Resolve
                        </button>
                      </div>
                    )}
                  </div>

                  {match.replyChain.items.length > 0 && (
                    <ol className="mt-2 divide-y divide-[#334155]/70 rounded-md border border-[#334155] bg-[#0F172A] text-xs">
                      {[...match.replyChain.items].reverse().map((item, revIdx) => {
                        const stackNum = match.replyChain.items.length - revIdx;
                        return (
                          <li
                            key={item.id}
                            className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5"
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
                                      : item.kind === 'CONTINUE_ZERO_DUR'
                                        ? `${item.actor} 0-DUR Check (${item.targetPlayerId})`
                                        : item.kind === 'CONTINUE_END_PHASE'
                                          ? `${item.actor} End Phase Continuation`
                                          : `${item.actor} Rule: ${item.label}`}
                            </span>
                            <span className="font-mono tabular-nums text-[#D97706]">
                              {item.kind === 'FINALIZE_BATTLE'
                                ? 'Step 6–7'
                                : item.kind === 'CONTINUE_ZERO_DUR' || item.kind === 'CONTINUE_END_PHASE'
                                  ? 'Auto'
                                  : `SPD ${item.spd}`}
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

          {/* Right 3 Columns (Sticky): Always-Accessible Event Log & Discard/Oblivion Zones */}
          <aside
            aria-label="Match Log and Zones"
            className="lg:col-span-3 lg:sticky lg:top-[72px] space-y-3"
          >
            <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-3 space-y-2.5">
              {/* Segmented Tab Switch: Event Log | Zones */}
              <div className="flex items-center justify-between gap-2">
                <div
                  role="tablist"
                  aria-label="Sidebar views"
                  className="flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] p-0.5 text-xs"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sidebarTab === 'log'}
                    onClick={() => setSidebarTab('log')}
                    className={`rounded px-2.5 py-1 font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      sidebarTab === 'log'
                        ? 'bg-[#D97706] text-[#0F172A]'
                        : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                    }`}
                  >
                    Log ({match.actionLog.length})
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={sidebarTab === 'zones'}
                    onClick={() => setSidebarTab('zones')}
                    className={`rounded px-2.5 py-1 font-medium transition-colors cursor-pointer whitespace-nowrap ${
                      sidebarTab === 'zones'
                        ? 'bg-[#D97706] text-[#0F172A]'
                        : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                    }`}
                  >
                    Zones
                  </button>
                </div>

                {sidebarTab === 'log' && (
                  <button
                    type="button"
                    onClick={() => setLogNewestFirst((prev) => !prev)}
                    className="rounded border border-[#334155] bg-[#0F172A] px-2 py-1 font-mono text-[10px] text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
                    title="Toggle between newest-on-top and chronological oldest-to-newest order"
                  >
                    {logNewestFirst ? 'Newest ↑' : 'Oldest ↓'}
                  </button>
                )}
              </div>

              {sidebarTab === 'log' ? (
                <ol className="max-h-[calc(100vh-190px)] overflow-y-auto divide-y divide-[#334155]/60 rounded-md border border-[#334155] bg-[#0F172A] text-xs">
                  {(logNewestFirst ? match.actionLog : [...match.actionLog].reverse()).map((ev) => (
                    <li key={ev.id} className="px-2.5 py-2 space-y-0.5">
                      <div className="flex items-center justify-between font-mono text-[10px] text-[#94A3B8]">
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
              ) : (
                <div className="max-h-[calc(100vh-190px)] overflow-y-auto space-y-3 pr-0.5">
                  {(['P2', 'P1'] as PlayerId[]).map((pid) => {
                    const p = match.players[pid];
                    return (
                      <div
                        key={pid}
                        className="rounded-md border border-[#334155] bg-[#0F172A] p-2.5 space-y-2 text-xs"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-[#F8FAFC]">{p.name}</span>
                          <span className="font-mono text-[10px] tabular-nums text-[#94A3B8]">
                            Deck {p.deck.length} · Disc {p.discard.length} · Obl {p.oblivion.length}
                            {p.orphans.length > 0 ? ` · Orph ${p.orphans.length}` : ''}
                            {p.chroniteSetAsideCards.length > 0
                              ? ` · SetAside ${p.chroniteSetAsideCards.length}`
                              : ''}
                            {p.removedFromGame.length > 0
                              ? ` · Rem ${p.removedFromGame.length}`
                              : ''}
                          </span>
                        </div>

                        {p.orphans.length > 0 && (
                          <div className="space-y-1 border-b border-[#334155]/70 pb-1.5">
                            <p className="font-mono text-[10px] text-[#FCD34D]">
                              Orphans (discarded at End):
                            </p>
                            <ul className="space-y-0.5 max-h-24 overflow-y-auto">
                              {p.orphans.map((c, i) => (
                                <li
                                  key={`${pid}-orph-${c.id}-${i}`}
                                  className="flex items-center justify-between gap-1 text-[11px] text-[#FDE68A]"
                                >
                                  <span className="truncate">
                                    {c.isMpCard ? `MP (${c.name})` : c.name}
                                  </span>
                                  <span className="font-mono text-[10px] text-[#94A3B8] shrink-0">
                                    {c.isMpCard ? 'MP' : c.id}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}

                        <div className="space-y-1">
                          <p className="font-mono text-[10px] text-[#94A3B8]">
                            Discard (top first):
                          </p>
                          {p.discard.length === 0 ? (
                            <p className="text-[11px] text-[#64748B]">Empty</p>
                          ) : (
                            <ul className="space-y-0.5 max-h-32 overflow-y-auto">
                              {p.discard.map((c, i) => (
                                <li
                                  key={`${pid}-d-${c.id}-${i}`}
                                  className="flex items-center justify-between gap-1 text-[11px] text-[#CBD5E1]"
                                >
                                  <span className="truncate">
                                    {c.isMpCard ? `MP (${c.name})` : c.name}
                                  </span>
                                  <span className="font-mono text-[10px] text-[#64748B] shrink-0">
                                    {c.isMpCard ? 'MP' : c.id}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>

                        <div className="space-y-1 border-t border-[#334155]/70 pt-1.5">
                          <p className="font-mono text-[10px] text-[#94A3B8]">Oblivion:</p>
                          {p.oblivion.length === 0 ? (
                            <p className="text-[11px] text-[#64748B]">Empty</p>
                          ) : (
                            <ul className="space-y-0.5 max-h-28 overflow-y-auto">
                              {p.oblivion.map((c, i) => (
                                <li
                                  key={`${pid}-o-${c.id}-${i}`}
                                  className="flex items-center justify-between gap-1 text-[11px] text-[#DDD6FE]"
                                >
                                  <span className="truncate">{c.name}</span>
                                  <span className="font-mono text-[10px] text-[#64748B] shrink-0">
                                    {c.id}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </aside>
        </div>
      )}
    </div>
  );
}
