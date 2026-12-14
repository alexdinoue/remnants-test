import { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  Bot,
  Eye,
  EyeOff,
  Flag,
  Layers,
  PanelRightClose,
  PanelRightOpen,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Shield,
  Sparkles,
  StepForward,
  Swords,
  Trophy,
  Tv,
  Undo2,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { RELEASE_FORMATS } from '../engine/decks';
import { isHiddenCard } from '../engine/projection';
import {
  getEffectiveLoyaltyAllocation,
  hasFactionAccess,
} from '../engine/factionAccess';
import {
  FACTION_COLORS,
  cardHasFaction,
  doesCardIgnoreSlotLimit,
  getBoardTopology,
  getEndPhaseHandLimit,
  getHandMpCardsCount,
  getLeadingLoyalty,
  getManaBatteryReserveHp,
  getReanimatorHandPlayLimit,
  getRowSlotCapacity,
  isCardRepliable,
  isCardUnique,
  isRowAllowedForCard,
  validateCardPlay,
  validateLoyalty,
} from '../engine/factions';
import { getStoredMachinePowerForPlayer } from '../engine/machines';
import {
  getDiscardCardActivations,
  getOblivionCardActivations,
} from '../engine/harnessHelpers';
import {
  PHASE_LABELS,
  PHASE_SEQUENCE,
  STARTING_PLAYER_LIFE,
  findBoardInstance,
  getAttackLegality,
  isSlotLocked,
  otherPlayer,
} from '../engine/reducer';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  EngineEvent,
  FactionRuleActionId,
  PlayerId,
  TurnPhase,
} from '../engine/types';
import {
  BOT_BRAIN_OPTIONS,
  formatBotBrainDisplayName,
  type MatchController,
} from '../net/matchController';
import { BoardCardTile } from './BoardCardTile';
import { EffectPromptPanel } from './EffectPromptPanel';
import { FactionEffectsPanel } from './FactionEffectsPanel';
import { HandZone } from './HandZone';
import { InlineCardDrawer } from './InlineCardDrawer';

type DrawerTab = 'inspector' | 'log' | 'zones';
type LogFilter = 'all' | 'plays' | 'combat' | 'errors';
type ZoneFocus = 'discard' | 'oblivion' | 'deck';

const SHORT_PHASE_NAMES: Record<TurnPhase, string> = {
  S: 'Start',
  D: 'Draw',
  G: 'Group',
  C: 'Combat',
  R: 'Regroup',
  E: 'End',
};

const COMBAT_LOG_RE =
  /\b(damage|dealt|deals|destroy|destroyed|destroys|attack|attacks|battle|obliterate|obliterated|defeated)\b/i;

function matchesLogFilter(ev: EngineEvent, filter: LogFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'plays') {
    return (
      ev.kind === 'PLAY' ||
      ev.kind === 'REPLY' ||
      ev.kind === 'RESOLVE' ||
      ev.kind === 'EFFECT'
    );
  }
  if (filter === 'combat') {
    return ev.kind === 'COMBAT' || COMBAT_LOG_RE.test(ev.message);
  }
  return ev.kind === 'ERROR';
}

const NOOP = () => {};

const AI_VS_AI_SPEED_PRESETS: ReadonlyArray<{ ms: number; label: string }> = [
  { ms: 120, label: '120ms' },
  { ms: 380, label: '380ms' },
  { ms: 750, label: '750ms' },
];

interface PlayerMatchViewProps {
  controller: MatchController;
  cardCatalog: Map<string, CardDefinition>;
  fullControl?: boolean;
  onToggleFullControl?: () => void;
  spectator?: boolean;
  onlineError?: string | null;
  onDismissOnlineError?: () => void;
  onReconnect?: () => void;
}

export function PlayerMatchView({
  controller,
  cardCatalog,
  fullControl = false,
  onToggleFullControl,
  spectator = false,
  onlineError = null,
  onDismissOnlineError,
  onReconnect,
}: PlayerMatchViewProps) {
  const {
    state,
    viewerSeat,
    mode,
    roomCode,
    roomFormat,
    roomInviteOnly,
    connectionStatus,
    opponentConnected,
    opponentPromptLabel,
    playerNames,
    holdPriority,
    onSetHoldPriority,
    rematchVotes,
    isBotVsBot = false,
    botBrains,
    botPaused = false,
    onToggleBotPause,
    onStepBot,
    botStepDelayMs = 380,
    onSetBotStepDelayMs,
    revealAllHands = false,
    onToggleRevealAllHands,
    dispatch,
    canUndo,
    onUndo,
    onConcede,
    onRematch,
    onReturnToLobby,
    onExitMatch,
  } = controller;

  const isObserver = spectator || Boolean(isBotVsBot);

  const oppSeat = otherPlayer(viewerSeat);
  const viewerPlayer = state.players[viewerSeat];
  const oppPlayer = state.players[oppSeat];

  const getDisplayName = (pid: PlayerId): string =>
    playerNames?.[pid] ?? state.players[pid].name;

  // Hand play & target selection state
  const [selectedHandIndex, setSelectedHandIndex] = useState<number | null>(null);
  const [playFutureSide, setPlayFutureSide] = useState(false);
  const [useAlternateCost, setUseAlternateCost] = useState(false);
  const [asPurityToken, setAsPurityToken] = useState(false);
  const [attachMpOnPlayCount, setAttachMpOnPlayCount] = useState(0);

  const [selectedBoardInstId, setSelectedBoardInstId] = useState<string | null>(null);
  const [inspectedZoneCard, setInspectedZoneCard] = useState<{
    card: CardDefinition;
    zoneLabel: string;
    ownerName: string;
  } | null>(null);
  const [inspectedHandSlot, setInspectedHandSlot] = useState<{
    player: PlayerId;
    index: number;
  } | null>(null);
  const [attackingInstId, setAttackingInstId] = useState<string | null>(null);
  const [confirmingConcede, setConfirmingConcede] = useState(false);

  // Right drawer state (collapsible; starts open on wide desktop)
  const [drawerOpen, setDrawerOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1180 : true
  );
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('inspector');
  const [zonesPlayer, setZonesPlayer] = useState<PlayerId>(viewerSeat);
  const [zonesFocus, setZonesFocus] = useState<ZoneFocus>('discard');
  const [logNewestFirst, setLogNewestFirst] = useState(true);
  const [logFilter, setLogFilter] = useState<LogFilter>('all');

  // Derived valid selections (never crash on stale indices after board/hand changes)
  const validSelectedHandIndex =
    selectedHandIndex !== null && selectedHandIndex < viewerPlayer.hand.length
      ? selectedHandIndex
      : null;

  const validSelectedBoardEntry = useMemo(
    () => (selectedBoardInstId ? findBoardInstance(state, selectedBoardInstId) : null),
    [state, selectedBoardInstId]
  );

  const validAttackingEntry = useMemo(
    () => (attackingInstId ? findBoardInstance(state, attackingInstId) : null),
    [state, attackingInstId]
  );
  const effectiveAttackingInstId =
    !isObserver &&
    validAttackingEntry &&
    validAttackingEntry.playerId === viewerSeat &&
    state.stage === 'ACTIVE' &&
    state.activePlayer === viewerSeat
      ? validAttackingEntry.instance.instanceId
      : null;

  useEffect(() => {
    if (attackingInstId && !effectiveAttackingInstId) {
      setAttackingInstId(null);
    }
  }, [attackingInstId, effectiveAttackingInstId]);

  useEffect(() => {
    if (state.stage === 'GAME_OVER') {
      setConfirmingConcede(false);
    }
  }, [state.stage]);

  // Resolve currently selected viewer hand card (accounting for Chronites L2+ Future toggle)
  const resolvedSelectedHandDef: CardDefinition | null = useMemo(() => {
    if (validSelectedHandIndex === null) return null;
    const base = viewerPlayer.hand[validSelectedHandIndex];
    if (!base || isHiddenCard(base)) return null;
    if (
      playFutureSide &&
      hasFactionAccess(viewerPlayer, 'Chronites', 2, undefined, state) &&
      cardHasFaction(base, 'Chronites') &&
      base.linkedCardId &&
      cardCatalog.has(base.linkedCardId)
    ) {
      return cardCatalog.get(base.linkedCardId)!;
    }
    return base;
  }, [validSelectedHandIndex, viewerPlayer, playFutureSide, cardCatalog, state]);

  const isAttachingHandMp =
    validSelectedHandIndex !== null && Boolean(resolvedSelectedHandDef?.isMpCard);

  const activePlacementCard: CardDefinition | null = isAttachingHandMp
    ? null
    : resolvedSelectedHandDef;

  const clearSelections = () => {
    setSelectedHandIndex(null);
    setPlayFutureSide(false);
    setUseAlternateCost(false);
    setAsPurityToken(false);
    setAttachMpOnPlayCount(0);
    setSelectedBoardInstId(null);
    setInspectedZoneCard(null);
    setInspectedHandSlot(null);
    setAttackingInstId(null);
  };

  const openInspector = () => {
    setDrawerOpen(true);
    setDrawerTab('inspector');
  };

  const handleInspectObserverHandCard = (pid: PlayerId, idx: number | null) => {
    if (idx === null) {
      setInspectedHandSlot(null);
      setInspectedZoneCard(null);
      return;
    }
    const card = state.players[pid].hand[idx];
    if (!card || isHiddenCard(card)) return;
    setSelectedBoardInstId(null);
    setSelectedHandIndex(null);
    setAttackingInstId(null);
    setPlayFutureSide(false);
    setInspectedHandSlot({ player: pid, index: idx });
    setInspectedZoneCard({
      card,
      zoneLabel: 'Hand',
      ownerName: getDisplayName(pid),
    });
    openInspector();
  };

  const getObserverStripSelectedIndex = (pid: PlayerId): number | null => {
    if (!inspectedHandSlot || inspectedHandSlot.player !== pid || !inspectedZoneCard) {
      return null;
    }
    const cur = state.players[pid].hand[inspectedHandSlot.index];
    if (!cur || cur.id !== inspectedZoneCard.card.id) return null;
    return inspectedHandSlot.index;
  };

  const openZoneDrawer = (pid: PlayerId, focus: ZoneFocus) => {
    setZonesPlayer(pid);
    setZonesFocus(focus);
    setDrawerOpen(true);
    setDrawerTab('zones');
  };

  // Board / Slot click handler
  const handleSlotClick = (
    owner: PlayerId,
    row: BoardRow,
    slotIndex: number,
    existing: BoardCardInstance | null
  ) => {
    if (isObserver) {
      if (existing) {
        setSelectedBoardInstId(existing.instanceId);
        setSelectedHandIndex(null);
        setInspectedZoneCard(null);
        setInspectedHandSlot(null);
        setPlayFutureSide(false);
        openInspector();
      } else {
        setSelectedBoardInstId(null);
      }
      return;
    }

    // 1. Attack target selection
    if (effectiveAttackingInstId) {
      if (existing) {
        if (existing.instanceId === effectiveAttackingInstId) {
          setAttackingInstId(null);
          return;
        }
        const legality = getAttackLegality(
          state,
          viewerSeat,
          effectiveAttackingInstId,
          existing.controller,
          existing.instanceId
        );
        if (legality.legal) {
          dispatch({
            type: 'DECLARE_ATTACK',
            player: viewerSeat,
            attackerInstanceId: effectiveAttackingInstId,
            targetPlayer: existing.controller,
            targetInstanceId: existing.instanceId,
          });
          setAttackingInstId(null);
          return;
        }
      }
      return;
    }

    // 2. Attach facedown MP card from hand to own Sorcerer board card
    if (
      isAttachingHandMp &&
      validSelectedHandIndex !== null &&
      owner === viewerSeat &&
      existing !== null &&
      existing.card.faction === 'Sorcerers'
    ) {
      dispatch({
        type: 'ATTACH_MP_TO_BOARD_CARD',
        player: viewerSeat,
        handIndex: validSelectedHandIndex,
        targetInstanceId: existing.instanceId,
      });
      setSelectedHandIndex(null);
      setPlayFutureSide(false);
      return;
    }

    // 3. Play selected hand card onto own open slot (or non-slot zone)
    if (
      validSelectedHandIndex !== null &&
      !isAttachingHandMp &&
      activePlacementCard !== null &&
      owner === viewerSeat &&
      existing === null
    ) {
      const rowCap = getRowSlotCapacity(state, viewerPlayer, row);
      const cardIgnoresLimit =
        !asPurityToken && doesCardIgnoreSlotLimit(activePlacementCard, row);
      const rowAllowed = asPurityToken
        ? row === 'front'
        : isRowAllowedForCard(activePlacementCard, row);
      const slotPartitionValid = cardIgnoresLimit
        ? slotIndex >= rowCap
        : slotIndex >= 0 && slotIndex < rowCap;
      const canPlaceHere =
        rowAllowed &&
        slotPartitionValid &&
        !isSlotLocked(state, viewerSeat, row, slotIndex) &&
        validateCardPlay(activePlacementCard, viewerPlayer, row, slotIndex, {
          bypassCostChecks: true,
          fromHand: true,
          state,
          useAlternateCost,
          asPurityToken,
        }).legal;

      if (!canPlaceHere) return;

      const attachMpHandIndices: number[] = [];
      if (attachMpOnPlayCount > 0 && !asPurityToken) {
        for (
          let i = 0;
          i < viewerPlayer.hand.length && attachMpHandIndices.length < attachMpOnPlayCount;
          i++
        ) {
          if (i !== validSelectedHandIndex && viewerPlayer.hand[i].isMpCard) {
            attachMpHandIndices.push(i);
          }
        }
      }

      dispatch({
        type: 'PLAY_FROM_HAND',
        player: viewerSeat,
        handIndex: validSelectedHandIndex,
        row,
        slotIndex,
        playFutureSide,
        useAlternateCost: useAlternateCost || undefined,
        asPurityToken: asPurityToken || undefined,
        attachMpHandIndices: attachMpHandIndices.length > 0 ? attachMpHandIndices : undefined,
      });
      setSelectedHandIndex(null);
      setPlayFutureSide(false);
      setUseAlternateCost(false);
      setAsPurityToken(false);
      setAttachMpOnPlayCount(0);
      return;
    }

    // 4. Inspect clicked board card (opens Right Drawer Inspector without shifting layout vertically)
    if (existing) {
      setSelectedBoardInstId(existing.instanceId);
      setSelectedHandIndex(null);
      setInspectedZoneCard(null);
      setInspectedHandSlot(null);
      setPlayFutureSide(false);
      openInspector();
    } else {
      setSelectedBoardInstId(null);
    }
  };

  // Action handlers (scoped strictly to viewerSeat)
  const handleActivateBoardAbility = (
    player: PlayerId,
    instanceId: string,
    abilityId: string
  ) => {
    if (player !== viewerSeat) return;
    dispatch({ type: 'ACTIVATE_BOARD_ABILITY', player, instanceId, abilityId });
  };

  const handleActivateHandAbility = (
    player: PlayerId,
    handIndex: number,
    abilityId: string
  ) => {
    if (player !== viewerSeat) return;
    dispatch({ type: 'ACTIVATE_HAND_ABILITY', player, handIndex, abilityId });
    setSelectedHandIndex(null);
    setPlayFutureSide(false);
  };

  const handleConvertHandToMp = (player: PlayerId, handIndex: number) => {
    if (player !== viewerSeat) return;
    dispatch({ type: 'CONVERT_HAND_CARD_TO_MP', player, handIndex });
    if (validSelectedHandIndex === handIndex) {
      setSelectedHandIndex(null);
      setPlayFutureSide(false);
    }
  };

  const handleConvertBoardToMp = (player: PlayerId, instanceId: string) => {
    if (player !== viewerSeat) return;
    dispatch({ type: 'CONVERT_BOARD_CARD_TO_MP', player, instanceId });
    if (selectedBoardInstId === instanceId) setSelectedBoardInstId(null);
    if (attackingInstId === instanceId) setAttackingInstId(null);
  };

  const handleOpenAttachMpPrompt = (player: PlayerId, targetInstanceId: string) => {
    if (player !== viewerSeat) return;
    dispatch({ type: 'OPEN_ATTACH_MP_PROMPT', player, targetInstanceId });
  };

  const handleExhaustCrowdMember = (
    player: PlayerId,
    instanceId: string,
    resource: 'CHEER' | 'BOO'
  ) => {
    if (player !== viewerSeat) return;
    dispatch({ type: 'EXHAUST_CROWD_MEMBER', player, instanceId, resource });
  };

  const handleReturnSidelinedToFront = (player: PlayerId, instanceId: string) => {
    if (player !== viewerSeat) return;
    dispatch({ type: 'RETURN_SIDELINED_TO_FRONT', player, instanceId });
  };

  const handleTransferMachinePower = (
    player: PlayerId,
    fromInstanceId: string | 'POOL',
    toInstanceId: string | 'POOL',
    amount: number
  ) => {
    if (player !== viewerSeat) return;
    dispatch({
      type: 'TRANSFER_MACHINE_POWER',
      player,
      fromInstanceId,
      toInstanceId,
      amount,
    });
  };

  const handleActivateFactionRule = (player: PlayerId, ruleId: FactionRuleActionId) => {
    if (player !== viewerSeat) return;
    dispatch({ type: 'ACTIVATE_FACTION_RULE', player, ruleId });
  };

  const handleToggleAttackMode = (instanceId: string) => {
    setAttackingInstId((prev) => (prev === instanceId ? null : instanceId));
    setSelectedHandIndex(null);
    setPlayFutureSide(false);
  };

  // Action log grouping (same crisp pattern as RulesHarnessView)
  const annotatedActionLog = useMemo(() => {
    let turnOwner: PlayerId = state.firstPlayer;
    const chronological: Array<{ ev: EngineEvent; turnOwner: PlayerId }> = [];
    for (let i = state.actionLog.length - 1; i >= 0; i--) {
      const ev = state.actionLog[i];
      if (
        ev.kind === 'INFO' &&
        ev.actor !== 'SYSTEM' &&
        ev.message.includes('Start phase (S)')
      ) {
        turnOwner = ev.actor;
      }
      chronological.push({ ev, turnOwner });
    }
    return logNewestFirst ? chronological.reverse() : chronological;
  }, [state.actionLog, state.firstPlayer, logNewestFirst]);

  const errorLogCount = useMemo(
    () => state.actionLog.reduce((acc, ev) => acc + (ev.kind === 'ERROR' ? 1 : 0), 0),
    [state.actionLog]
  );

  const displayedLogEntries = useMemo(
    () => annotatedActionLog.filter(({ ev }) => matchesLogFilter(ev, logFilter)),
    [annotatedActionLog, logFilter]
  );

  // Direct attack check when viewer is declaring an attack
  const directAttackCheck = effectiveAttackingInstId
    ? getAttackLegality(state, viewerSeat, effectiveAttackingInstId, oppSeat, null)
    : null;

  // Turn / Priority visual state flags
  const isViewerPrompt =
    !isObserver &&
    state.pendingPrompt !== null &&
    state.pendingPrompt.player === viewerSeat;
  const isViewerReplyWindow =
    !isObserver &&
    (state.stage === 'ACTIVE' || state.stage === 'GS_USE') &&
    state.replyChain.active &&
    state.priorityPlayer === viewerSeat &&
    !isViewerPrompt;
  const isViewerMulligan =
    !isObserver &&
    state.stage === 'MULLIGAN' &&
    state.priorityPlayer === viewerSeat;
  const isViewerGsUse =
    !isObserver &&
    state.stage === 'GS_USE' &&
    state.priorityPlayer === viewerSeat &&
    !state.replyChain.active;
  const isViewerTurn =
    !isObserver &&
    state.stage === 'ACTIVE' &&
    state.activePlayer === viewerSeat;

  const renderBotSeatBadge = (seat: PlayerId) => {
    const brain = botBrains?.[seat];
    if (!brain && !(mode === 'solo-bot' && (seat === oppSeat || isBotVsBot))) {
      return null;
    }
    const opt = brain ? BOT_BRAIN_OPTIONS.find((o) => o.id === brain) : undefined;
    const shortTag = opt?.shortLabel ? `Bot · ${opt.shortLabel}` : 'Bot';
    const fullTitle = brain ? formatBotBrainDisplayName(brain) : 'Bot Lab Opponent';
    return (
      <span
        title={fullTitle}
        className="inline-flex items-center gap-1 rounded border border-[#A78BFA]/50 bg-[#7C3AED]/20 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#DDD6FE]"
      >
        <Bot className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span>{shortTag}</span>
      </span>
    );
  };

  // Helper: render compact faction loyalty & resource chips for either seat
  const renderStatusResourceChips = (pid: PlayerId) => {
    const p = state.players[pid];
    const loyaltyInfo = validateLoyalty(p.loyalty);
    const effectiveLoyalty = getEffectiveLoyaltyAllocation(p);
    const topology = getBoardTopology(effectiveLoyalty, { state, player: p });
    const topDeckCard = p.deck[0];
    const showTopDeck =
      hasFactionAccess(p, 'Chronites', 2, undefined, state) &&
      topDeckCard !== undefined &&
      !isHiddenCard(topDeckCard);

    return (
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {loyaltyInfo.declaredFactions.length > 0 ? (
          p.leadingLoyaltyOrder.map((f) => (
            <span
              key={f}
              className="inline-flex items-center gap-1 rounded border border-[#334155] bg-[#0F172A]/80 px-1.5 py-0.5 font-mono text-[10px] text-[#CBD5E1]"
            >
              <span
                aria-hidden="true"
                className="h-1.5 w-1.5 rounded-xs shrink-0"
                style={{ backgroundColor: FACTION_COLORS[f] ?? '#64748B' }}
              />
              <span>
                {f} L{p.loyalty[f]}
              </span>
            </span>
          ))
        ) : (
          <span className="rounded border border-[#334155] bg-[#0F172A]/80 px-1.5 py-0.5 font-mono text-[10px] text-[#CBD5E1]">
            Mono-Zal
          </span>
        )}

        {hasFactionAccess(p, 'Kingdom', 0, undefined, state) && (
          <span className="rounded border border-[#334155] bg-[#0F172A] px-1.5 py-0.5 font-mono tabular-nums text-[10px] font-semibold text-[#F8FAFC]">
            LV {p.resources.kingdomLv}
            {p.activePayDiscount ? (
              <span className="text-[#34D399]"> (-{p.activePayDiscount.amount})</span>
            ) : null}
          </span>
        )}

        {hasFactionAccess(p, 'Sorcerers', 0, undefined, state) && (
          <span className="rounded border border-[#7E22CE]/60 bg-[#2E1065]/40 px-1.5 py-0.5 font-mono tabular-nums text-[10px] text-[#E9D5FF]">
            MP {getHandMpCardsCount(p)}
            {getManaBatteryReserveHp(p) > 0 ? ` · Bat ${getManaBatteryReserveHp(p)}` : ''}
            {p.resources.sorcererMp > 0 ? ` · Pool ${p.resources.sorcererMp}` : ''}
          </span>
        )}

        {hasFactionAccess(p, 'Machines', 0, undefined, state) && (
          <span className="rounded border border-[#0F766E]/60 bg-[#134E4A]/30 px-1.5 py-0.5 font-mono tabular-nums text-[10px] text-[#CCFBF1]">
            M:{p.resources.machineMaterial} P:{p.resources.machinePower}
            {getStoredMachinePowerForPlayer(p) > 0
              ? ` (+${getStoredMachinePowerForPlayer(p)}S)`
              : ''}
          </span>
        )}

        {hasFactionAccess(p, 'Arena', 0, undefined, state) && (
          <span className="rounded border border-[#EA580C]/60 bg-[#7C2D12]/30 px-1.5 py-0.5 font-mono tabular-nums text-[10px] text-[#FFEDD5]">
            C:{p.resources.arenaCheers} B:{p.resources.arenaBoos} Cap:{topology.arenaFrontCap ?? 1}
          </span>
        )}

        {hasFactionAccess(p, 'Reanimators', 0, undefined, state) && (
          <span className="rounded border border-[#334155] bg-[#0F172A] px-1.5 py-0.5 font-mono tabular-nums text-[10px] text-[#CBD5E1]">
            Plays {p.reanimatorHandPlaysThisTurn}/{getReanimatorHandPlayLimit(p)}
          </span>
        )}

        {showTopDeck && (
          <span
            title="Chronites [L2]: Top card of deck is revealed"
            className="rounded border border-[#0284C7]/60 bg-[#0C4A6E]/35 px-1.5 py-0.5 text-[10px] text-[#BAE6FD]"
          >
            Top: <strong className="font-semibold">{topDeckCard.name}</strong>
          </span>
        )}

        {p.chroniteSetAsideCards.length > 0 && (
          <span className="rounded border border-[#0284C7]/60 bg-[#0C4A6E]/35 px-1.5 py-0.5 font-mono text-[10px] text-[#7DD3FC]">
            Set-Aside: {p.chroniteSetAsideCards.length} CN
          </span>
        )}

        {pid === viewerSeat && !isObserver && (
          <span className="font-mono text-[10px] text-[#94A3B8]">
            Limit {getEndPhaseHandLimit(p, state)}
          </span>
        )}

        {p.blockCostReductionUntilStartOf && (
          <span className="rounded border border-[#F43F5E]/50 bg-[#4C0519]/40 px-1.5 py-0.5 font-mono text-[10px] text-[#FDA4AF]">
            Subjugated
          </span>
        )}

        {(p.suppressedFactionTiers?.length ?? 0) > 0 && (
          <span className="rounded border border-[#F43F5E]/50 bg-[#4C0519]/40 px-1.5 py-0.5 font-mono text-[10px] text-[#FDA4AF]">
            Outlawed: {p.suppressedFactionTiers!.map((s) => `${s.faction} L${s.tier}`).join(', ')}
          </span>
        )}

        {state.discardToOblivionAuras.some(
          (a) => a.targetPlayer === 'ALL' || a.targetPlayer === pid
        ) && (
          <span className="rounded border border-[#DB2777]/50 bg-[#500724]/40 px-1.5 py-0.5 font-mono text-[10px] text-[#F9A8D4]">
            Void Anchor
          </span>
        )}
      </div>
    );
  };

  // Helper: render a single board half (opponent mirrored outside-in, viewer outside-in)
  const renderBoardSide = (pid: PlayerId, isOpponentSide: boolean) => {
    const allowInteract = !isOpponentSide && !isObserver;
    const p = state.players[pid];
    const effectiveLoyalty = getEffectiveLoyaltyAllocation(p);
    const topology = getBoardTopology(effectiveLoyalty, { state, player: p });
    const frontCap = getRowSlotCapacity(state, p, 'front');
    const backCap = getRowSlotCapacity(state, p, 'back');

    const buildRowMeta = (row: BoardRow, label: string, rowCap: number, rawSlots: Array<BoardCardInstance | null>) => {
      const regularSlots: Array<BoardCardInstance | null> = Array.from(
        { length: rowCap },
        (_, i) => rawSlots[i] ?? null
      );
      const overflowEntries: Array<{ inst: BoardCardInstance; slotIndex: number }> = [];
      for (let i = rowCap; i < rawSlots.length; i++) {
        const cardInst = rawSlots[i];
        if (cardInst) {
          overflowEntries.push({ inst: cardInst, slotIndex: i });
        }
      }
      const placementIgnoresLimit = Boolean(
        allowInteract &&
          activePlacementCard !== null &&
          !asPurityToken &&
          doesCardIgnoreSlotLimit(activePlacementCard, row)
      );
      const overflowTargetIdx = Math.max(rawSlots.length, rowCap);
      const canPlayToNonSlotZone =
        allowInteract &&
        activePlacementCard !== null &&
        placementIgnoresLimit &&
        isRowAllowedForCard(activePlacementCard, row) &&
        validateCardPlay(activePlacementCard, p, row, overflowTargetIdx, {
          bypassCostChecks: true,
          fromHand: true,
          state,
          useAlternateCost,
          asPurityToken,
        }).legal;

      return {
        row,
        label,
        rowCap,
        regularSlots,
        overflowEntries,
        placementIgnoresLimit,
        overflowTargetIdx,
        canPlayToNonSlotZone,
      };
    };

    const frontMeta = buildRowMeta('front', topology.frontLabel, frontCap, p.frontSlots);
    const backMeta = buildRowMeta('back', topology.backLabel, backCap, p.backSlots);

    const renderNonSlotTray = (meta: ReturnType<typeof buildRowMeta>) => {
      if (meta.overflowEntries.length === 0 && !meta.canPlayToNonSlotZone) return null;
      return (
        <div
          key={`${pid}-${meta.row}-nonslot`}
          aria-label={`${getDisplayName(pid)} ${meta.label} Non-Slot Tray`}
          className="rounded-md border border-[#334155]/80 bg-[#0F172A]/60 px-2 py-1.5 space-y-1"
        >
          <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wide text-[#94A3B8]">
            <span>{meta.label} Non-Slot</span>
            <span className="tabular-nums">{meta.overflowEntries.length} active</span>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-1.5">
            {meta.overflowEntries.map(({ inst, slotIndex }) => {
              const isAttachMpTarget =
                allowInteract &&
                isAttachingHandMp &&
                inst.card.faction === 'Sorcerers' &&
                inst.attachedMp.length === 0;

              return (
                <BoardCardTile
                  key={inst.instanceId}
                  match={state}
                  playerId={pid}
                  row={meta.row}
                  rowLabel={meta.label}
                  slotIndex={slotIndex}
                  inst={inst}
                  actingPlayerId={viewerSeat}
                  attackingInstId={effectiveAttackingInstId}
                  selectedBoardInstId={selectedBoardInstId}
                  isPlaceableTarget={false}
                  isAttachMpTarget={isAttachMpTarget}
                  isNonSlot
                  interactive={allowInteract}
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
            {meta.canPlayToNonSlotZone && (
              <button
                type="button"
                onClick={() => handleSlotClick(pid, meta.row, meta.overflowTargetIdx, null)}
                aria-label={`Play ${activePlacementCard?.name ?? 'card'} to ${meta.label} Non-Slot`}
                className="min-h-[82px] rounded-md border border-dashed border-[#D97706] bg-[#D97706]/12 hover:bg-[#D97706]/22 p-2 text-left transition-colors flex flex-col justify-between cursor-pointer shadow-[0_0_10px_rgba(217,119,6,0.2)]"
              >
                <span className="font-mono text-[10px] text-[#FDE68A]">Non-Slot</span>
                <span className="text-xs font-semibold text-[#FDE68A]">+ Play Here</span>
              </button>
            )}
          </div>
        </div>
      );
    };

    const renderSlottedRow = (meta: ReturnType<typeof buildRowMeta>) => (
      <div key={`${pid}-${meta.row}-slotted`} className="space-y-1">
        <div className="flex items-center justify-between text-[10px] text-[#94A3B8] px-0.5">
          <span className="font-medium uppercase tracking-wider">{meta.label}</span>
          <span className="font-mono tabular-nums">
            {meta.regularSlots.filter(Boolean).length}/{meta.rowCap}
            {meta.overflowEntries.length > 0 ? ` · +${meta.overflowEntries.length} non-slot` : ''}
          </span>
        </div>
        <div
          className={`grid gap-1.5 ${
            meta.rowCap >= 6 ? 'grid-cols-3 sm:grid-cols-6' : 'grid-cols-5'
          }`}
        >
          {meta.regularSlots.map((inst, idx) => {
            const slotLocked = isSlotLocked(state, pid, meta.row, idx);
            const isPlaceableTarget =
              allowInteract &&
              !slotLocked &&
              !meta.placementIgnoresLimit &&
              idx < meta.rowCap &&
              activePlacementCard !== null &&
              inst === null &&
              (asPurityToken
                ? meta.row === 'front'
                : isRowAllowedForCard(activePlacementCard, meta.row)) &&
              validateCardPlay(activePlacementCard, p, meta.row, idx, {
                bypassCostChecks: true,
                fromHand: true,
                state,
                useAlternateCost,
                asPurityToken,
              }).legal;

            const isAttachMpTarget =
              allowInteract &&
              isAttachingHandMp &&
              inst !== null &&
              inst.card.faction === 'Sorcerers' &&
              inst.attachedMp.length === 0;

            return (
              <BoardCardTile
                key={idx}
                match={state}
                playerId={pid}
                row={meta.row}
                rowLabel={meta.label}
                slotIndex={idx}
                inst={inst}
                actingPlayerId={viewerSeat}
                attackingInstId={effectiveAttackingInstId}
                selectedBoardInstId={selectedBoardInstId}
                isPlaceableTarget={isPlaceableTarget}
                isAttachMpTarget={isAttachMpTarget}
                interactive={allowInteract}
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
    );

    // STRICTLY OUTSIDE-IN ORDERING:
    // Top (Opponent):  Non-Slot Back -> Back -> Front -> Non-Slot Front (facing center!)
    // Bottom (You):    Non-Slot Front (facing center!) -> Front -> Back -> Non-Slot Back
    if (isOpponentSide) {
      return (
        <div className="space-y-1.5">
          {renderNonSlotTray(backMeta)}
          {renderSlottedRow(backMeta)}
          {renderSlottedRow(frontMeta)}
          {renderNonSlotTray(frontMeta)}
        </div>
      );
    }

    return (
      <div className="space-y-1.5">
        {renderNonSlotTray(frontMeta)}
        {renderSlottedRow(frontMeta)}
        {renderSlottedRow(backMeta)}
        {renderNonSlotTray(backMeta)}
      </div>
    );
  };

  // Viewer Discard & Oblivion activatable abilities
  const viewerOblEntries = useMemo(
    () =>
      state.stage === 'ACTIVE'
        ? viewerPlayer.oblivion.flatMap((card, oblIdx) =>
            getOblivionCardActivations(state, viewerSeat, card, cardCatalog).map((ev) => ({
              card,
              oblIdx,
              ...ev,
            }))
          )
        : [],
    [state, viewerPlayer.oblivion, viewerSeat, cardCatalog]
  );

  const viewerDisEntries = useMemo(
    () =>
      state.stage === 'ACTIVE'
        ? viewerPlayer.discard.flatMap((card, disIdx) =>
            getDiscardCardActivations(state, viewerSeat, card, cardCatalog).map((ev) => ({
              card,
              disIdx,
              ...ev,
            }))
          )
        : [],
    [state, viewerPlayer.discard, viewerSeat, cardCatalog]
  );

  const oppLeading = getLeadingLoyalty(
    getEffectiveLoyaltyAllocation(oppPlayer),
    oppPlayer.leadingLoyaltyOrder
  );
  const viewerLeading = getLeadingLoyalty(
    getEffectiveLoyaltyAllocation(viewerPlayer),
    viewerPlayer.leadingLoyaltyOrder
  );

  const renderReplyStackList = () => {
    if (state.replyChain.items.length === 0) return null;
    return (
      <ol className="mt-2 divide-y divide-[#334155]/70 rounded-md border border-[#334155] bg-[#0F172A]/90 text-xs">
        {[...state.replyChain.items].reverse().map((item, revIdx) => {
          const stackNum = state.replyChain.items.length - revIdx;
          const actorLabel =
            !isObserver && item.actor === viewerSeat ? 'You' : getDisplayName(item.actor);
          return (
            <li
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1"
            >
              <span className="text-[#F8FAFC]">
                <span className="font-mono tabular-nums text-[#94A3B8] mr-1.5">
                  #{stackNum}
                  {revIdx === 0 ? ' (Next)' : ''}
                </span>
                {item.kind === 'PLAY_CARD'
                  ? `${actorLabel} ${item.isReply ? 'Reply' : 'Play'}: ${item.card.name} → ${
                      item.targetRow === 'front' ? 'Front' : 'Back'
                    } #${item.targetSlotIndex + 1}`
                  : item.kind === 'DECLARE_ATTACK'
                    ? `${actorLabel} Attack: ${item.attackerName} → ${item.targetName}`
                    : item.kind === 'ACTIVATE_CARD_EFFECT'
                      ? `${actorLabel} Effect: ${item.sourceCard.name} — ${item.label}`
                      : item.kind === 'FINALIZE_BATTLE'
                        ? `Battle Cleanup: ${item.attackerName} vs ${item.targetName}`
                        : item.kind === 'CONTINUE_ZERO_DUR'
                          ? `0-DUR Check (${getDisplayName(item.targetPlayerId)})`
                          : item.kind === 'CONTINUE_END_PHASE'
                            ? `End Phase Continuation`
                            : `${actorLabel} Rule: ${item.label}`}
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
    );
  };

  return (
    <div className="mx-auto max-w-[1440px] px-3 py-2.5">
      <div className="flex flex-col lg:flex-row items-start gap-3">
        {/* MAIN BATTLEFIELD COLUMN */}
        <div className="flex-1 min-w-0 w-full space-y-2">
          {/* ==============================================================
           * 1. TOP: OPPONENT ZONE
           * ============================================================ */}
          <section
            aria-label="Opponent Zone"
            style={{
              borderTopWidth: '3px',
              borderTopColor: oppLeading ? FACTION_COLORS[oppLeading] : '#64748B',
            }}
            className="rounded-lg border border-[#334155] bg-[#1E293B]/80 p-2.5 space-y-2"
          >
            {/* Compact Opponent Status Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 min-w-0">
                <span className="text-sm font-semibold text-[#F8FAFC] truncate">
                  {getDisplayName(oppSeat)}
                </span>

                {mode === 'solo-bot' ? (
                  renderBotSeatBadge(oppSeat)
                ) : (
                  <span
                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-medium ${
                      opponentConnected
                        ? 'border-[#16A34A]/50 bg-[#16A34A]/15 text-[#86EFAC]'
                        : 'border-[#DC2626]/60 bg-[#DC2626]/15 text-[#FCA5A5]'
                    }`}
                  >
                    {opponentConnected ? (
                      <Wifi className="h-3 w-3 shrink-0" aria-hidden="true" />
                    ) : (
                      <WifiOff className="h-3 w-3 shrink-0" aria-hidden="true" />
                    )}
                    <span>
                      {spectator
                        ? opponentConnected
                          ? 'Online'
                          : 'Offline'
                        : opponentConnected
                          ? 'Opponent Online'
                          : 'Opponent Disconnected'}
                    </span>
                  </span>
                )}

                {/* Opponent HP Pill — Transforms into glowing Attack Directly button when legal! */}
                {effectiveAttackingInstId && directAttackCheck?.legal ? (
                  <button
                    type="button"
                    onClick={() => {
                      dispatch({
                        type: 'DECLARE_ATTACK',
                        player: viewerSeat,
                        attackerInstanceId: effectiveAttackingInstId,
                        targetPlayer: oppSeat,
                        targetInstanceId: null,
                      });
                      setAttackingInstId(null);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#F87171] bg-[#DC2626] px-2.5 py-1 text-xs font-bold text-white shadow-[0_0_16px_rgba(220,38,38,0.65)] ring-2 ring-[#EF4444]/60 hover:bg-[#EF4444] transition-all cursor-pointer animate-pulse"
                  >
                    <Swords className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      Attack Opponent Directly (HP {oppPlayer.life}/{STARTING_PLAYER_LIFE})
                    </span>
                  </button>
                ) : (
                  <div className="inline-flex items-center gap-1.5">
                    <span
                      className={`rounded-md border px-2 py-0.5 font-mono text-xs font-bold tabular-nums ${
                        oppPlayer.life <= 5
                          ? 'border-[#EF4444]/70 bg-[#DC2626]/20 text-[#FECACA]'
                          : 'border-[#334155] bg-[#0F172A] text-[#F8FAFC]'
                      }`}
                    >
                      HP {oppPlayer.life}/{STARTING_PLAYER_LIFE}
                    </span>
                    {effectiveAttackingInstId && directAttackCheck && !directAttackCheck.legal && (
                      <span className="inline-flex items-center gap-1 rounded border border-[#334155] bg-[#0F172A] px-2 py-0.5 text-[10px] text-[#94A3B8]">
                        <Shield className="h-3 w-3 text-[#64748B]" aria-hidden="true" />
                        <span>
                          {directAttackCheck.reason?.includes('First-turn')
                            ? 'Turn 1 Rule'
                            : 'Direct Protected'}
                        </span>
                      </span>
                    )}
                  </div>
                )}

                <span className="hidden sm:inline text-[11px] text-[#94A3B8] truncate max-w-[180px]">
                  {oppPlayer.deckName}
                </span>
              </div>

              {/* Opponent Clickable Zone Buttons */}
              <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                <button
                  type="button"
                  onClick={() => openZoneDrawer(oppSeat, 'deck')}
                  className="rounded border border-[#334155] bg-[#0F172A] px-2 py-0.5 font-mono tabular-nums text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer"
                >
                  Deck ({oppPlayer.deck.length})
                </button>
                <button
                  type="button"
                  onClick={() => openZoneDrawer(oppSeat, 'discard')}
                  className="rounded border border-[#334155] bg-[#0F172A] px-2 py-0.5 font-mono tabular-nums text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer"
                >
                  Discard ({oppPlayer.discard.length})
                </button>
                <button
                  type="button"
                  onClick={() => openZoneDrawer(oppSeat, 'oblivion')}
                  className="rounded border border-[#334155] bg-[#0F172A] px-2 py-0.5 font-mono tabular-nums text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer"
                >
                  Oblivion ({oppPlayer.oblivion.length})
                </button>
                {oppPlayer.orphans.length > 0 && (
                  <button
                    type="button"
                    onClick={() => openZoneDrawer(oppSeat, 'discard')}
                    title="Orphaned non-MP inactive cards set aside until destroyed at End phase Step 31"
                    className="rounded border border-[#F59E0B]/50 bg-[#D97706]/15 px-2 py-0.5 font-mono tabular-nums text-[#FDE68A] cursor-pointer"
                  >
                    Orphans ({oppPlayer.orphans.length})
                  </button>
                )}
              </div>
            </div>

            {renderStatusResourceChips(oppSeat)}

            {/* Compact Opponent Hand Strip */}
            <HandZone
              match={state}
              playerId={oppSeat}
              cardCatalog={cardCatalog}
              selectedHandIndex={getObserverStripSelectedIndex(oppSeat)}
              playFutureSide={false}
              hidden={!revealAllHands}
              compactStrip
              onSelectHandCard={handleInspectObserverHandCard}
              onToggleFutureSide={NOOP}
              onSubmitMulligan={NOOP}
              onResolveHandLimitDiscard={NOOP}
              onActivateHandAbility={NOOP}
              onConvertHandToMp={NOOP}
            />

            {/* Opponent Board: Non-Slot Back -> Back -> Front -> Non-Slot Front */}
            {renderBoardSide(oppSeat, true)}
          </section>

          {/* ==============================================================
           * 2. CENTER STRIP (Sticky)
           * ============================================================ */}
          <div
            aria-label="Turn Priority and Match Controls"
            className="lg:sticky lg:top-[58px] lg:z-20 space-y-1.5"
          >
            {/* Primary Status & CTA Bar */}
            {state.stage === 'GAME_OVER' ? (
              <section
                role="status"
                className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 px-3.5 py-2.5 shadow-[0_8px_24px_rgba(15,23,42,0.85)] ${
                  isObserver
                    ? 'border-[#38BDF8] bg-[#0C4A6E]/90'
                    : state.winner === viewerSeat
                      ? 'border-[#16A34A] bg-[#052E16]/90'
                      : 'border-[#DC2626] bg-[#450A0A]/90'
                }`}
              >
                <div className="flex items-center gap-2.5">
                  <Trophy
                    className={`h-5 w-5 shrink-0 ${
                      isObserver
                        ? 'text-[#7DD3FC]'
                        : state.winner === viewerSeat
                          ? 'text-[#86EFAC]'
                          : 'text-[#FCA5A5]'
                    }`}
                    aria-hidden="true"
                  />
                  <div>
                    <h2 className="text-sm font-bold text-[#F8FAFC]">
                      {isObserver
                        ? state.winner
                          ? `${getDisplayName(state.winner)} Wins the Match`
                          : 'Match Ended'
                        : state.winner === viewerSeat
                          ? 'Victory! You Won the Match'
                          : state.winner
                            ? `Defeat — ${getDisplayName(state.winner)} Wins`
                            : 'Match Ended'}
                    </h2>
                    {state.winReason && (
                      <p className="text-xs text-[#CBD5E1]">{state.winReason}</p>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {mode === 'online-1v1' && roomCode && (
                    <span className="rounded border border-[#475569] bg-[#0F172A]/80 px-2 py-1 font-mono text-[11px] font-semibold text-[#CBD5E1]">
                      Room {roomCode}
                      {roomFormat
                        ? ` · ${roomInviteOnly ? 'Invite-Only' : RELEASE_FORMATS[roomFormat]?.shortLabel ?? roomFormat}`
                        : ''}
                    </span>
                  )}
                  {isBotVsBot && onToggleRevealAllHands && (
                    <button
                      type="button"
                      onClick={onToggleRevealAllHands}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1.5 text-xs font-medium cursor-pointer whitespace-nowrap transition-colors ${
                        revealAllHands
                          ? 'border-[#38BDF8]/70 bg-[#0284C7]/25 text-[#BAE6FD] hover:bg-[#0284C7]/35'
                          : 'border-[#475569] bg-[#0F172A] text-[#CBD5E1] hover:border-[#94A3B8]'
                      }`}
                    >
                      {revealAllHands ? (
                        <>
                          <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Hide Hands</span>
                        </>
                      ) : (
                        <>
                          <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Reveal Hands</span>
                        </>
                      )}
                    </button>
                  )}
                  {isBotVsBot && onUndo && (
                    <button
                      type="button"
                      disabled={!canUndo}
                      onClick={() => {
                        clearSelections();
                        onUndo();
                      }}
                      className="inline-flex items-center gap-1 rounded-md border border-[#475569] bg-[#0F172A] px-2.5 py-1.5 text-xs font-medium text-[#E2E8F0] hover:border-[#94A3B8] disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                    >
                      <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Undo</span>
                    </button>
                  )}
                  {(!spectator || isBotVsBot) && onRematch && (() => {
                    if (mode === 'online-1v1') {
                      const myVote = rematchVotes?.[viewerSeat] ?? false;
                      const oppVote = rematchVotes?.[oppSeat] ?? false;
                      if (myVote && !oppVote) {
                        return (
                          <button
                            type="button"
                            disabled
                            className="inline-flex items-center gap-1.5 rounded-md border border-[#D97706]/70 bg-[#D97706]/20 px-3.5 py-1.5 text-xs font-semibold text-[#FDE68A] cursor-default whitespace-nowrap"
                          >
                            <RotateCcw className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                            <span>Waiting for Opponent…</span>
                          </button>
                        );
                      }
                      if (!myVote && oppVote) {
                        return (
                          <button
                            type="button"
                            onClick={() => {
                              clearSelections();
                              onRematch();
                            }}
                            className="inline-flex items-center gap-1.5 rounded-md bg-[#16A34A] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#22C55E] ring-2 ring-[#4ADE80]/60 cursor-pointer whitespace-nowrap animate-pulse"
                          >
                            <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Opponent wants a Rematch! Accept</span>
                          </button>
                        );
                      }
                      return (
                        <button
                          type="button"
                          onClick={() => {
                            clearSelections();
                            onRematch();
                          }}
                          className="inline-flex items-center gap-1.5 rounded-md bg-[#D97706] px-3.5 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer whitespace-nowrap"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Request Rematch</span>
                        </button>
                      );
                    }
                    return (
                      <button
                        type="button"
                        onClick={() => {
                          clearSelections();
                          onRematch();
                        }}
                        className="inline-flex items-center gap-1.5 rounded-md bg-[#D97706] px-3.5 py-1.5 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer whitespace-nowrap"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Rematch</span>
                      </button>
                    );
                  })()}
                  {!spectator && onReturnToLobby && (
                    <button
                      type="button"
                      onClick={() => {
                        clearSelections();
                        onReturnToLobby();
                      }}
                      title="Return both players to the Room Lobby to switch or import new decks for the next game"
                      className="inline-flex items-center gap-1.5 rounded-md border border-[#38BDF8]/65 bg-[#0C4A6E]/45 px-3 py-1.5 text-xs font-semibold text-[#BAE6FD] hover:bg-[#0C4A6E]/75 cursor-pointer whitespace-nowrap"
                    >
                      <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Change Decks (Room Lobby)</span>
                    </button>
                  )}
                  {onExitMatch && (
                    <button
                      type="button"
                      onClick={onExitMatch}
                      className="inline-flex items-center gap-1.5 rounded-md border border-[#475569] bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-[#E2E8F0] hover:border-[#94A3B8] cursor-pointer whitespace-nowrap"
                    >
                      <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{mode === 'online-1v1' ? 'Leave Room' : 'Back to Lobby'}</span>
                    </button>
                  )}
                </div>
              </section>
            ) : (
              <section
                className={`rounded-lg border px-3 py-2 shadow-[0_8px_24px_rgba(15,23,42,0.85)] transition-colors ${
                  isViewerReplyWindow
                    ? 'border-[#A78BFA] bg-[#1E1B4B]/95 ring-1 ring-[#A78BFA]/50'
                    : isViewerTurn || isViewerMulligan || isViewerGsUse
                      ? 'border-[#D97706] bg-[#1E293B]/95 ring-1 ring-[#D97706]/35'
                      : isObserver
                        ? 'border-[#38BDF8]/60 bg-[#1E293B]/95'
                        : 'border-[#334155] bg-[#1E293B]/95'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  {/* Left: Room/Spectator Pill + Turn / Priority Pill + Phase Pills */}
                  <div className="flex flex-wrap items-center gap-2">
                    {mode === 'online-1v1' && roomCode && (
                      <span
                        title={`Online room ${roomCode} (${connectionStatus ?? 'connected'})`}
                        className={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 font-mono text-[10px] font-semibold ${
                          connectionStatus === 'connected'
                            ? 'border-[#334155] bg-[#0F172A] text-[#CBD5E1]'
                            : connectionStatus === 'reconnecting' || connectionStatus === 'connecting'
                              ? 'border-[#D97706]/70 bg-[#D97706]/15 text-[#FDE68A]'
                              : 'border-[#DC2626]/70 bg-[#DC2626]/15 text-[#FCA5A5]'
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                            connectionStatus === 'connected'
                              ? 'bg-[#4ADE80]'
                              : connectionStatus === 'reconnecting' || connectionStatus === 'connecting'
                                ? 'bg-[#F59E0B] animate-pulse'
                                : 'bg-[#EF4444]'
                          }`}
                        />
                        <span>{roomCode}</span>
                        {connectionStatus !== 'connected' && (
                          <span>
                            ·{' '}
                            {connectionStatus === 'reconnecting'
                              ? 'Reconnecting…'
                              : connectionStatus === 'connecting'
                                ? 'Connecting…'
                                : 'Disconnected'}
                          </span>
                        )}
                      </span>
                    )}

                    {isBotVsBot ? (
                      <span className="inline-flex items-center gap-1 rounded border border-[#38BDF8]/60 bg-[#0C4A6E]/50 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#BAE6FD]">
                        <Tv className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>AI vs AI</span>
                      </span>
                    ) : spectator ? (
                      <span className="inline-flex items-center gap-1 rounded border border-[#38BDF8]/60 bg-[#0C4A6E]/50 px-2 py-0.5 font-mono text-[10px] font-semibold text-[#BAE6FD]">
                        <Eye className="h-3 w-3 shrink-0" aria-hidden="true" />
                        <span>Spectator</span>
                      </span>
                    ) : null}

                    {isObserver ? (
                      <span className="inline-flex items-center gap-1.5 rounded border border-[#475569] bg-[#0F172A] px-2 py-0.5 text-[11px] font-semibold text-[#E2E8F0]">
                        {state.stage === 'MULLIGAN'
                          ? `${getDisplayName(state.priorityPlayer)} Mulligan`
                          : state.stage === 'GS_USE'
                            ? `${getDisplayName(state.priorityPlayer)} GS (Use)`
                            : state.replyChain.active
                              ? `Reply Chain · ${getDisplayName(state.priorityPlayer)} (SPD >= ${state.replyChain.speedFloor})`
                              : `${getDisplayName(state.activePlayer)}'s Turn · T${state.turnNumber}`}
                      </span>
                    ) : isViewerReplyWindow ? (
                      <>
                        <span className="inline-flex items-center gap-1 rounded bg-[#7C3AED] px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-white">
                          <Sparkles className="h-3 w-3" aria-hidden="true" />
                          <span>Your Reply Window</span>
                        </span>
                        <span className="font-mono text-xs font-bold tabular-nums text-[#FDE68A]">
                          SPD &gt;= {state.replyChain.speedFloor}
                        </span>
                      </>
                    ) : isViewerMulligan ? (
                      <>
                        <span className="inline-flex items-center gap-1.5 rounded bg-[#D97706] px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-[#0F172A]">
                          Your Mulligan
                        </span>
                        {viewerPlayer.usesZal &&
                          Object.values(viewerPlayer.loyalty).some((v) => v >= 4) && (
                            <span
                              title="Zal Rules (ZLR01): If you declared an L4 faction with Zal, draw 1 less card to start (6 instead of 7)."
                              className="inline-flex items-center rounded border border-[#64748B]/60 bg-[#0F172A] px-2 py-0.5 text-[11px] font-medium text-[#CBD5E1]"
                            >
                              Zal + L4: 6-card start
                            </span>
                          )}
                      </>
                    ) : isViewerGsUse ? (
                      <span className="inline-flex items-center gap-1.5 rounded bg-[#38BDF8] px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-[#0F172A]">
                        Your GS (Use) Window
                      </span>
                    ) : isViewerTurn ? (
                      <span className="inline-flex items-center gap-1.5 rounded bg-[#D97706] px-2 py-0.5 text-[11px] font-bold uppercase tracking-wide text-[#0F172A]">
                        Your Turn · T{state.turnNumber}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1.5 rounded border border-[#475569] bg-[#0F172A] px-2 py-0.5 text-[11px] font-semibold text-[#CBD5E1]">
                        {state.stage === 'MULLIGAN'
                          ? `${getDisplayName(oppSeat)} Mulligan`
                          : state.stage === 'GS_USE'
                            ? `${getDisplayName(oppSeat)} GS (Use)`
                            : `${getDisplayName(oppSeat)}'s Turn · T${state.turnNumber}`}
                      </span>
                    )}

                    {/* Phase Pills (S D G C R E) */}
                    {state.stage === 'ACTIVE' && (
                      <div
                        aria-label="Turn phases"
                        className="inline-flex items-center gap-0.5 rounded border border-[#334155] bg-[#0F172A] p-0.5 font-mono text-[11px]"
                      >
                        {PHASE_SEQUENCE.map((p) => (
                          <span
                            key={p}
                            title={PHASE_LABELS[p]}
                            className={`rounded px-1.5 py-0.5 ${
                              state.phase === p
                                ? isViewerTurn
                                  ? 'bg-[#D97706] font-bold text-[#0F172A]'
                                  : 'bg-[#475569] font-bold text-[#F8FAFC]'
                                : 'text-[#64748B]'
                            }`}
                          >
                            {p}
                          </span>
                        ))}
                      </div>
                    )}

                    {state.stage === 'ACTIVE' && (
                      <span className="text-xs text-[#94A3B8] hidden sm:inline">
                        {SHORT_PHASE_NAMES[state.phase]}
                      </span>
                    )}

                    {/* Opponent Prompt / Thinking Indicator */}
                    {opponentPromptLabel && (
                      <span
                        role="status"
                        className="inline-flex items-center gap-1 rounded border border-[#A78BFA]/50 bg-[#7C3AED]/15 px-2 py-0.5 text-[11px] font-medium text-[#DDD6FE] animate-pulse"
                      >
                        {opponentPromptLabel}
                      </span>
                    )}
                  </div>

                  {/* Right: Primary CTA + Quick Action Buttons */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {/* Primary Action CTA */}
                    {isViewerReplyWindow && (
                      <button
                        type="button"
                        onClick={() =>
                          dispatch({ type: 'PASS_PRIORITY', player: viewerSeat })
                        }
                        className="rounded-md bg-[#D97706] px-3.5 py-1.5 text-xs font-bold text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer whitespace-nowrap shadow-xs"
                      >
                        Pass Reply
                      </button>
                    )}

                    {isViewerMulligan && (
                      <button
                        type="button"
                        onClick={() =>
                          dispatch({
                            type: 'SUBMIT_MULLIGAN',
                            player: viewerSeat,
                            handIndices: [],
                          })
                        }
                        className="rounded-md bg-[#D97706] px-3.5 py-1.5 text-xs font-bold text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer whitespace-nowrap"
                      >
                        Keep Hand
                      </button>
                    )}

                    {isViewerGsUse && (
                      <button
                        type="button"
                        disabled={state.pendingPrompt !== null}
                        onClick={() =>
                          dispatch({ type: 'PASS_GS_USE', player: viewerSeat })
                        }
                        className="rounded-md bg-[#38BDF8] px-3.5 py-1.5 text-xs font-bold text-[#0F172A] hover:bg-[#7DD3FC] disabled:opacity-40 cursor-pointer whitespace-nowrap"
                      >
                        Pass GS (Use)
                      </button>
                    )}

                    {isViewerTurn && !isViewerReplyWindow && (
                      <button
                        type="button"
                        disabled={state.replyChain.active || state.pendingPrompt !== null}
                        onClick={() => {
                          setAttackingInstId(null);
                          dispatch({ type: 'ADVANCE_PHASE' });
                        }}
                        className="rounded-md bg-[#D97706] px-3.5 py-1.5 text-xs font-bold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 cursor-pointer whitespace-nowrap"
                      >
                        {state.phase === 'E' ? 'End Turn' : 'Advance Phase'}
                      </button>
                    )}

                    {/* Manual Reconnect CTA if auto-reconnect exhausted */}
                    {mode === 'online-1v1' && connectionStatus === 'disconnected' && onReconnect && (
                      <button
                        type="button"
                        onClick={onReconnect}
                        className="inline-flex items-center gap-1 rounded-md bg-[#D97706] px-2.5 py-1 text-xs font-semibold text-[#0F172A] hover:bg-[#F59E0B] cursor-pointer whitespace-nowrap"
                      >
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        <span>Reconnect</span>
                      </button>
                    )}

                    {/* Reply Stop Toggle: Hold Priority (Online 1v1) or Full Control (Solo vs Bot) */}
                    {!isObserver && mode === 'online-1v1' && onSetHoldPriority ? (
                      <button
                        type="button"
                        role="switch"
                        aria-checked={Boolean(holdPriority)}
                        onClick={() => onSetHoldPriority(!holdPriority)}
                        title="Hold Priority to manually confirm every Reply Window even with no legal (Re) cards"
                        className={`rounded-md border px-2 py-1 text-[11px] font-medium cursor-pointer whitespace-nowrap ${
                          holdPriority
                            ? 'border-[#A78BFA] bg-[#7C3AED]/20 text-[#DDD6FE]'
                            : 'border-[#334155] bg-[#0F172A] text-[#94A3B8] hover:text-[#CBD5E1]'
                        }`}
                      >
                        {holdPriority ? 'Hold Priority' : 'Auto-Pass Empty'}
                      </button>
                    ) : (
                      !isObserver &&
                      onToggleFullControl && (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={fullControl}
                          onClick={onToggleFullControl}
                          title="Hold Full Control to manually confirm every Reply Window even with no legal (Re) cards"
                          className={`rounded-md border px-2 py-1 text-[11px] font-medium cursor-pointer whitespace-nowrap ${
                            fullControl
                              ? 'border-[#A78BFA] bg-[#7C3AED]/20 text-[#DDD6FE]'
                              : 'border-[#334155] bg-[#0F172A] text-[#94A3B8] hover:text-[#CBD5E1]'
                          }`}
                        >
                          {fullControl ? 'Full Control: ON' : 'Auto-Pass Empty'}
                        </button>
                      )
                    )}

                    {/* Undo (only in human modes that support undo, e.g. solo-bot) */}
                    {!isObserver && (mode === 'solo-bot' || canUndo) && onUndo && (
                      <button
                        type="button"
                        disabled={!canUndo}
                        onClick={() => {
                          clearSelections();
                          onUndo();
                        }}
                        title="Undo back to your previous decision"
                        className="inline-flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1 text-xs font-medium text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                      >
                        <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Undo</span>
                      </button>
                    )}

                    {/* Concede with 1-click inline confirmation */}
                    {!isObserver && onConcede && (
                      confirmingConcede ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmingConcede(false);
                              clearSelections();
                              onConcede();
                            }}
                            className="rounded-md bg-[#DC2626] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#EF4444] cursor-pointer whitespace-nowrap"
                          >
                            Confirm Concede
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmingConcede(false)}
                            className="rounded-md border border-[#334155] bg-[#0F172A] px-2 py-1 text-xs text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmingConcede(true)}
                          title="Concede match"
                          className="inline-flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1 text-xs font-medium text-[#94A3B8] hover:border-[#DC2626]/60 hover:text-[#FCA5A5] cursor-pointer whitespace-nowrap"
                        >
                          <Flag className="h-3 w-3" aria-hidden="true" />
                          <span>Concede</span>
                        </button>
                      )
                    )}

                    {/* Back to Lobby */}
                    {!spectator && onReturnToLobby && (
                    <button
                      type="button"
                      onClick={() => {
                        clearSelections();
                        onReturnToLobby();
                      }}
                      title="Return both players to the Room Lobby to switch or import new decks for the next game"
                      className="inline-flex items-center gap-1.5 rounded-md border border-[#38BDF8]/65 bg-[#0C4A6E]/45 px-3 py-1.5 text-xs font-semibold text-[#BAE6FD] hover:bg-[#0C4A6E]/75 cursor-pointer whitespace-nowrap"
                    >
                      <Layers className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>Change Decks (Room Lobby)</span>
                    </button>
                  )}
                  {onExitMatch && (
                      <button
                        type="button"
                        onClick={onExitMatch}
                        className="inline-flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1 text-xs font-medium text-[#94A3B8] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
                      >
                        <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                        <span>Lobby</span>
                      </button>
                    )}

                    {/* Right Drawer Toggle */}
                    <button
                      type="button"
                      onClick={() => setDrawerOpen((prev) => !prev)}
                      aria-expanded={drawerOpen}
                      aria-label={drawerOpen ? 'Close side drawer' : 'Open side drawer'}
                      className="inline-flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1 text-xs font-medium text-[#CBD5E1] hover:border-[#D97706] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
                    >
                      {drawerOpen ? (
                        <PanelRightClose className="h-3.5 w-3.5" aria-hidden="true" />
                      ) : (
                        <PanelRightOpen className="h-3.5 w-3.5" aria-hidden="true" />
                      )}
                      <span className="hidden xl:inline">
                        {drawerOpen ? 'Hide Drawer' : 'Inspector / Log'}
                      </span>
                    </button>
                  </div>
                </div>

                {/* Compact AI vs AI Playback Strip */}
                {isBotVsBot && (
                  <div
                    aria-label="AI vs AI Playback Controls"
                    className="mt-2 flex flex-wrap items-center justify-between gap-2 border-t border-[#334155]/80 pt-1.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      {onToggleBotPause && (
                        <button
                          type="button"
                          onClick={onToggleBotPause}
                          className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-semibold cursor-pointer whitespace-nowrap transition-colors ${
                            botPaused
                              ? 'border-[#D97706] bg-[#D97706]/20 text-[#FDE68A] hover:bg-[#D97706]/30'
                              : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC]'
                          }`}
                        >
                          {botPaused ? (
                            <>
                              <Play className="h-3 w-3 fill-current" aria-hidden="true" />
                              <span>Resume</span>
                            </>
                          ) : (
                            <>
                              <Pause className="h-3 w-3" aria-hidden="true" />
                              <span>Pause</span>
                            </>
                          )}
                        </button>
                      )}

                      {onStepBot && (
                        <button
                          type="button"
                          disabled={!botPaused}
                          onClick={onStepBot}
                          title={
                            botPaused
                              ? 'Execute 1 bot action and remain paused'
                              : 'Pause playback to step 1 action at a time'
                          }
                          className="inline-flex items-center gap-1 rounded-md border border-[#38BDF8]/60 bg-[#0284C7]/15 px-2.5 py-1 text-xs font-medium text-[#BAE6FD] hover:bg-[#0284C7]/25 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap transition-colors"
                        >
                          <StepForward className="h-3 w-3" aria-hidden="true" />
                          <span>Step 1 Action</span>
                        </button>
                      )}

                      {onSetBotStepDelayMs && (
                        <div
                          role="group"
                          aria-label="AI vs AI playback speed"
                          className="inline-flex items-center gap-0.5 rounded-md border border-[#334155] bg-[#0F172A] p-0.5"
                        >
                          {AI_VS_AI_SPEED_PRESETS.map((preset) => (
                            <button
                              key={preset.ms}
                              type="button"
                              aria-pressed={botStepDelayMs === preset.ms}
                              onClick={() => onSetBotStepDelayMs(preset.ms)}
                              className={`rounded px-2 py-0.5 font-mono text-[11px] cursor-pointer whitespace-nowrap transition-colors ${
                                botStepDelayMs === preset.ms
                                  ? 'bg-[#334155] font-semibold text-[#F8FAFC]'
                                  : 'text-[#94A3B8] hover:text-[#CBD5E1]'
                              }`}
                            >
                              {preset.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {onToggleRevealAllHands && (
                        <button
                          type="button"
                          aria-pressed={Boolean(revealAllHands)}
                          onClick={onToggleRevealAllHands}
                          className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium cursor-pointer whitespace-nowrap transition-colors ${
                            revealAllHands
                              ? 'border-[#38BDF8]/60 bg-[#0284C7]/15 text-[#BAE6FD] hover:bg-[#0284C7]/25'
                              : 'border-[#334155] bg-[#0F172A] text-[#94A3B8] hover:border-[#64748B] hover:text-[#F8FAFC]'
                          }`}
                        >
                          {revealAllHands ? (
                            <>
                              <EyeOff className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Hide Hands</span>
                            </>
                          ) : (
                            <>
                              <Eye className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Reveal Hands</span>
                            </>
                          )}
                        </button>
                      )}

                      {onUndo && (
                        <button
                          type="button"
                          disabled={!canUndo}
                          onClick={() => {
                            clearSelections();
                            onUndo();
                          }}
                          title="Pause and step back 1 action"
                          className="inline-flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] px-2.5 py-1 text-xs font-medium text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                        >
                          <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Undo</span>
                        </button>
                      )}

                      {onRematch && (
                        <button
                          type="button"
                          onClick={() => {
                            clearSelections();
                            onRematch();
                          }}
                          title="Start a fresh AI vs AI rematch with a new shuffle seed"
                          className="inline-flex items-center gap-1 rounded-md border border-[#D97706]/60 bg-[#D97706]/15 px-2.5 py-1 text-xs font-semibold text-[#FDE68A] hover:bg-[#D97706]/25 cursor-pointer whitespace-nowrap"
                        >
                          <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Rematch</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {/* Compact LIFO Reply Stack whenever Reply Chain is active */}
                {state.replyChain.active && (
                  <div className="mt-1.5">
                    <p className="text-[11px] text-[#CBD5E1]">
                      {isViewerReplyWindow
                        ? `Play a glowing (Re) card/effect with SPD >= ${state.replyChain.speedFloor} or click Pass Reply to resolve LIFO.`
                        : `Reply Chain active (Speed Floor SPD ${state.replyChain.speedFloor}) — waiting on ${getDisplayName(state.priorityPlayer)}.`}
                    </p>
                    {renderReplyStackList()}
                  </div>
                )}
              </section>
            )}

            {/* Attack Mode Helper Strip */}
            {effectiveAttackingInstId && validAttackingEntry && (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#EF4444]/70 bg-[#450A0A]/80 px-3 py-1.5 text-xs text-[#FECACA]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Swords className="h-3.5 w-3.5 text-[#F87171] shrink-0" aria-hidden="true" />
                  <span>
                    Attacking with <strong>{validAttackingEntry.instance.card.name}</strong> —
                    select a highlighted enemy card or click{' '}
                    <strong>Attack Opponent Directly</strong> above.
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setAttackingInstId(null)}
                  className="rounded border border-[#F87171]/60 bg-[#0F172A]/80 px-2 py-0.5 text-[11px] font-semibold text-[#FECACA] hover:bg-[#7F1D1D] cursor-pointer"
                >
                  Cancel Attack
                </button>
              </div>
            )}

            {/* Inline Effect Prompt Panel (ONLY when pendingPrompt belongs to viewerSeat) */}
            {isViewerPrompt && (
              <EffectPromptPanel
                match={state}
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
            )}

            {/* Engine Validation / Rule Error Banner */}
            {state.lastError && (
              <div
                role="alert"
                className="rounded-md border border-[#DC2626]/70 bg-[#DC2626]/15 px-3 py-1.5 text-xs text-[#FCA5A5]"
              >
                Rule Check: {state.lastError}
              </div>
            )}

            {/* Online Server Error Banner */}
            {onlineError && (
              <div
                role="alert"
                className="flex items-center justify-between gap-2 rounded-md border border-[#DC2626]/70 bg-[#DC2626]/15 px-3 py-1.5 text-xs text-[#FCA5A5]"
              >
                <span>Online: {onlineError}</span>
                {onDismissOnlineError && (
                  <button
                    type="button"
                    onClick={onDismissOnlineError}
                    className="rounded border border-[#DC2626]/50 px-1.5 py-0.5 text-[10px] text-[#FECACA] hover:bg-[#DC2626]/25 cursor-pointer shrink-0"
                  >
                    Dismiss
                  </button>
                )}
              </div>
            )}
          </div>

          {/* ==============================================================
           * 3. BOTTOM: YOUR ZONE
           * ============================================================ */}
          <section
            aria-label={isObserver ? `${getDisplayName(viewerSeat)} Zone` : 'Your Zone'}
            style={{
              borderBottomWidth: '3px',
              borderBottomColor: viewerLeading ? FACTION_COLORS[viewerLeading] : '#D97706',
            }}
            className={`rounded-lg border p-2.5 space-y-2 transition-colors ${
              isViewerTurn || isViewerReplyWindow || isViewerMulligan || isViewerGsUse
                ? 'border-[#D97706]/80 bg-[#1E293B]'
                : 'border-[#334155] bg-[#1E293B]/80'
            }`}
          >
            {/* Your Board: Non-Slot Front -> Front -> Back -> Non-Slot Back */}
            {renderBoardSide(viewerSeat, false)}

            {/* Your Compact Status Bar */}
            <div className="border-t border-[#334155] pt-2 space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="text-sm font-semibold text-[#F8FAFC] truncate">
                    {getDisplayName(viewerSeat)}
                  </span>
                  {isBotVsBot && renderBotSeatBadge(viewerSeat)}
                  <span
                    className={`rounded-md border px-2 py-0.5 font-mono text-xs font-bold tabular-nums ${
                      viewerPlayer.life <= 5
                        ? 'border-[#EF4444]/70 bg-[#DC2626]/20 text-[#FECACA]'
                        : 'border-[#D97706]/60 bg-[#0F172A] text-[#F8FAFC]'
                    }`}
                  >
                    HP {viewerPlayer.life}/{STARTING_PLAYER_LIFE}
                  </span>
                  <span className="hidden sm:inline text-[11px] text-[#94A3B8] truncate max-w-[200px]">
                    {viewerPlayer.deckName}
                  </span>
                </div>

                {/* Your Clickable Zone Buttons */}
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <button
                    type="button"
                    onClick={() => openZoneDrawer(viewerSeat, 'deck')}
                    className="rounded border border-[#334155] bg-[#0F172A] px-2 py-0.5 font-mono tabular-nums text-[#CBD5E1] hover:border-[#D97706] hover:text-[#F8FAFC] cursor-pointer"
                  >
                    Deck ({viewerPlayer.deck.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => openZoneDrawer(viewerSeat, 'discard')}
                    className="rounded border border-[#334155] bg-[#0F172A] px-2 py-0.5 font-mono tabular-nums text-[#CBD5E1] hover:border-[#D97706] hover:text-[#F8FAFC] cursor-pointer"
                  >
                    Discard ({viewerPlayer.discard.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => openZoneDrawer(viewerSeat, 'oblivion')}
                    className="rounded border border-[#334155] bg-[#0F172A] px-2 py-0.5 font-mono tabular-nums text-[#CBD5E1] hover:border-[#D97706] hover:text-[#F8FAFC] cursor-pointer"
                  >
                    Oblivion ({viewerPlayer.oblivion.length})
                  </button>
                  {viewerPlayer.orphans.length > 0 && (
                    <button
                      type="button"
                      onClick={() => openZoneDrawer(viewerSeat, 'discard')}
                      title="Orphaned non-MP inactive cards set aside until destroyed at End phase Step 31"
                      className="rounded border border-[#F59E0B]/50 bg-[#D97706]/15 px-2 py-0.5 font-mono tabular-nums text-[#FDE68A] cursor-pointer"
                    >
                      Orphans ({viewerPlayer.orphans.length})
                    </button>
                  )}
                </div>
              </div>

              {renderStatusResourceChips(viewerSeat)}
            </div>

            {/* Compact Collapsible Faction Effects Panel (defaultExpanded={false}) */}
            {!isObserver && (
              <FactionEffectsPanel
                match={state}
                playerId={viewerSeat}
                defaultExpanded={false}
                onActivateFactionRule={handleActivateFactionRule}
              />
            )}

            {/* Activatable Oblivion (Obl) Abilities Strip */}
            {!isObserver && viewerOblEntries.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-[#334155] pt-1.5 text-xs">
                <span className="font-mono text-[10px] text-[#94A3B8]">
                  Oblivion ({viewerPlayer.oblivion.length}):
                </span>
                {viewerOblEntries.map(({ card, oblIdx, ability, activatableNow, disabledReason }) => (
                  <button
                    key={`${card.id}-obl-${oblIdx}-${ability.abilityId}`}
                    type="button"
                    disabled={!activatableNow}
                    onClick={() =>
                      dispatch({
                        type: 'ACTIVATE_OBLIVION_ABILITY',
                        player: viewerSeat,
                        oblivionIndex: oblIdx,
                        abilityId: ability.abilityId,
                      })
                    }
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-all ${
                      activatableNow
                        ? 'bg-[#7C3AED] text-white hover:bg-[#8B5CF6] shadow-[0_0_10px_rgba(124,58,237,0.4)] cursor-pointer'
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

            {/* Activatable Discard (Dis) Abilities Strip */}
            {!isObserver && viewerDisEntries.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 border-t border-[#334155] pt-1.5 text-xs">
                <span className="font-mono text-[10px] text-[#94A3B8]">
                  Discard ({viewerPlayer.discard.length}):
                </span>
                {viewerDisEntries.map(({ card, disIdx, ability, activatableNow, disabledReason }) => (
                  <button
                    key={`${card.id}-dis-${disIdx}-${ability.abilityId}`}
                    type="button"
                    disabled={!activatableNow}
                    onClick={() =>
                      dispatch({
                        type: 'ACTIVATE_DISCARD_ABILITY',
                        player: viewerSeat,
                        discardIndex: disIdx,
                        abilityId: ability.abilityId,
                      })
                    }
                    className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[11px] font-medium transition-all ${
                      activatableNow
                        ? 'bg-[#7C3AED] text-white hover:bg-[#8B5CF6] shadow-[0_0_10px_rgba(124,58,237,0.4)] cursor-pointer'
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

            {/* Your Interactive Hand Zone (or compact observer strip in Spectator / AI vs AI mode) */}
            {isObserver ? (
              <HandZone
                match={state}
                playerId={viewerSeat}
                cardCatalog={cardCatalog}
                selectedHandIndex={getObserverStripSelectedIndex(viewerSeat)}
                playFutureSide={false}
                hidden={!revealAllHands}
                compactStrip
                onSelectHandCard={handleInspectObserverHandCard}
                onToggleFutureSide={NOOP}
                onSubmitMulligan={NOOP}
                onResolveHandLimitDiscard={NOOP}
                onActivateHandAbility={NOOP}
                onConvertHandToMp={NOOP}
              />
            ) : (
              <HandZone
                match={state}
                playerId={viewerSeat}
                cardCatalog={cardCatalog}
                selectedHandIndex={validSelectedHandIndex}
                playFutureSide={playFutureSide}
                onSelectHandCard={(_pid, idx) => {
                  setPlayFutureSide(false);
                  setUseAlternateCost(false);
                  setAsPurityToken(false);
                  setAttachMpOnPlayCount(0);
                  setSelectedBoardInstId(null);
                  setInspectedZoneCard(null);
                  setInspectedHandSlot(null);
                  setAttackingInstId(null);
                  setSelectedHandIndex(idx);
                  if (idx !== null) {
                    openInspector();
                  }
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
        </div>

        {/* ================================================================
         * 4. COLLAPSIBLE RIGHT DRAWER: [Inspector] | [Log] | [Zones]
         * ============================================================== */}
        {drawerOpen && (
          <aside
            aria-label="Match Inspector, Log, and Zones"
            className="w-full lg:w-[340px] xl:w-[360px] shrink-0 lg:sticky lg:top-[58px]"
          >
            <section className="rounded-lg border border-[#334155] bg-[#1E293B] p-3 space-y-2.5">
              {/* Drawer Tabs Header */}
              <div className="flex items-center justify-between gap-2">
                <div
                  role="tablist"
                  aria-label="Drawer tabs"
                  className="flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] p-0.5 text-xs"
                >
                  {(
                    [
                      { id: 'inspector', label: 'Inspector' },
                      { id: 'log', label: `Log (${state.actionLog.length})` },
                      { id: 'zones', label: 'Zones' },
                    ] as Array<{ id: DrawerTab; label: string }>
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      role="tab"
                      aria-selected={drawerTab === t.id}
                      onClick={() => setDrawerTab(t.id)}
                      className={`rounded px-2 py-1 font-medium transition-colors cursor-pointer whitespace-nowrap ${
                        drawerTab === t.id
                          ? 'bg-[#D97706] text-[#0F172A]'
                          : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                      }`}
                    >
                      {t.label}
                    </button>
                  ))}
                </div>

                {drawerTab === 'log' ? (
                  <button
                    type="button"
                    onClick={() => setLogNewestFirst((prev) => !prev)}
                    className="rounded border border-[#334155] bg-[#0F172A] px-2 py-1 font-mono text-[10px] text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
                  >
                    {logNewestFirst ? 'Newest ↑' : 'Oldest ↓'}
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => setDrawerOpen(false)}
                    aria-label="Collapse drawer"
                    className="rounded border border-[#334155] bg-[#0F172A] p-1 text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                  >
                    <X className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                )}
              </div>

              {/* TAB 1: INSPECTOR (zero art preview!) */}
              {drawerTab === 'inspector' && (
                <div className="max-h-[calc(100vh-140px)] overflow-y-auto space-y-2 pr-0.5">
                  {validSelectedBoardEntry ? (
                    <InlineCardDrawer
                      match={state}
                      playerId={validSelectedBoardEntry.playerId}
                      selectedBoardInstId={validSelectedBoardEntry.instance.instanceId}
                      selectedHandIndex={null}
                      resolvedSelectedHandDef={null}
                      playFutureSide={false}
                      useAlternateCost={false}
                      asPurityToken={false}
                      attachMpOnPlayCount={0}
                      cardCatalog={cardCatalog}
                      attackingInstId={effectiveAttackingInstId}
                      readOnly={isObserver || validSelectedBoardEntry.playerId !== viewerSeat}
                      onCloseBoard={() => {
                        setSelectedBoardInstId(null);
                        setAttackingInstId(null);
                      }}
                      onCloseHand={NOOP}
                      onToggleFutureSide={NOOP}
                      onToggleAlternateCost={NOOP}
                      onTogglePurityToken={NOOP}
                      onChangeAttachMpOnPlayCount={NOOP}
                      onActivateBoardAbility={handleActivateBoardAbility}
                      onActivateHandAbility={handleActivateHandAbility}
                      onConvertHandToMp={handleConvertHandToMp}
                      onConvertBoardToMp={handleConvertBoardToMp}
                      onOpenAttachMpPrompt={handleOpenAttachMpPrompt}
                      onToggleAttackMode={handleToggleAttackMode}
                      onExhaustCrowdMember={handleExhaustCrowdMember}
                      onReturnSidelinedToFront={handleReturnSidelinedToFront}
                      onTransferMachinePower={handleTransferMachinePower}
                      onToggleExhaustSandbox={NOOP}
                      onRemoveBoardCardSandbox={NOOP}
                    />
                  ) : validSelectedHandIndex !== null && resolvedSelectedHandDef ? (
                    <InlineCardDrawer
                      match={state}
                      playerId={viewerSeat}
                      selectedBoardInstId={null}
                      selectedHandIndex={validSelectedHandIndex}
                      resolvedSelectedHandDef={resolvedSelectedHandDef}
                      playFutureSide={playFutureSide}
                      useAlternateCost={useAlternateCost}
                      asPurityToken={asPurityToken}
                      attachMpOnPlayCount={attachMpOnPlayCount}
                      cardCatalog={cardCatalog}
                      attackingInstId={effectiveAttackingInstId}
                      readOnly={false}
                      onCloseBoard={NOOP}
                      onCloseHand={() => {
                        setSelectedHandIndex(null);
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
                      onToggleExhaustSandbox={NOOP}
                      onRemoveBoardCardSandbox={NOOP}
                    />
                  ) : inspectedZoneCard ? (
                    <div className="rounded-md border border-[#334155] bg-[#0F172A] p-3 space-y-2 text-xs">
                      <div className="flex items-start justify-between gap-2">
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <h3 className="text-sm font-semibold text-[#F8FAFC]">
                              {inspectedZoneCard.card.isMpCard
                                ? `MP Card (${inspectedZoneCard.card.name})`
                                : inspectedZoneCard.card.name}
                            </h3>
                            <span className="rounded border border-[#334155] bg-[#1E293B] px-1.5 py-0.5 font-mono text-[10px] text-[#E2E8F0]">
                              {inspectedZoneCard.card.type}
                            </span>
                            {isCardUnique(inspectedZoneCard.card) && (
                              <span className="rounded border border-[#F59E0B]/70 bg-[#F59E0B]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#FDE68A]">
                                Unique
                              </span>
                            )}
                          </div>
                          <p className="font-mono text-[10px] text-[#94A3B8]">
                            {inspectedZoneCard.ownerName} · {inspectedZoneCard.zoneLabel} ·{' '}
                            {inspectedZoneCard.card.id} · {inspectedZoneCard.card.faction} L
                            {inspectedZoneCard.card.loyaltyLevel ?? 0}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setInspectedZoneCard(null);
                            setInspectedHandSlot(null);
                          }}
                          className="rounded border border-[#334155] px-1.5 py-0.5 text-[10px] text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                        >
                          Close
                        </button>
                      </div>

                      <div className="flex flex-wrap gap-1.5 font-mono text-[11px] tabular-nums text-[#CBD5E1]">
                        <span className="rounded border border-[#334155] bg-[#1E293B] px-1.5 py-0.5">
                          Cost {inspectedZoneCard.card.cost || '0'}
                        </span>
                        <span className="rounded border border-[#334155] bg-[#1E293B] px-1.5 py-0.5">
                          {inspectedZoneCard.card.atk ?? '—'}/{inspectedZoneCard.card.hp ?? '—'}
                        </span>
                        <span className="rounded border border-[#334155] bg-[#1E293B] px-1.5 py-0.5">
                          SPD {inspectedZoneCard.card.spd ?? 0}
                        </span>
                        {inspectedZoneCard.card.dur !== null && (
                          <span className="rounded border border-[#334155] bg-[#1E293B] px-1.5 py-0.5">
                            DUR {inspectedZoneCard.card.dur}
                          </span>
                        )}
                        {isCardRepliable(inspectedZoneCard.card) && (
                          <span className="rounded border border-[#A78BFA]/50 bg-[#1E1B4B]/60 px-1.5 py-0.5 text-[#DDD6FE]">
                            (Re)
                          </span>
                        )}
                      </div>

                      {inspectedZoneCard.card.effects && (
                        <p className="whitespace-pre-wrap rounded border border-[#334155]/80 bg-[#1E293B]/65 px-2.5 py-2 text-xs leading-relaxed text-[#CBD5E1]">
                          {inspectedZoneCard.card.effects}
                        </p>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-md border border-dashed border-[#334155] bg-[#0F172A]/60 px-3 py-6 text-center text-xs text-[#94A3B8] space-y-1">
                      <p className="font-medium text-[#CBD5E1]">Card Inspector</p>
                      <p className="text-[11px] leading-relaxed">
                        Click any card on either field, in your hand, or in Discard/Oblivion to view
                        its full rules text and available actions.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: ACTION LOG */}
              {drawerTab === 'log' && (
                <div className="space-y-2">
                  <div
                    role="group"
                    aria-label="Action log filter"
                    className="flex flex-wrap items-center gap-1 text-[10px]"
                  >
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'plays', label: 'Plays & FX' },
                        { id: 'combat', label: 'Combat' },
                        {
                          id: 'errors',
                          label: errorLogCount > 0 ? `Errors (${errorLogCount})` : 'Errors',
                        },
                      ] as Array<{ id: LogFilter; label: string }>
                    ).map((pill) => {
                      const active = logFilter === pill.id;
                      const isErrWithCount = pill.id === 'errors' && errorLogCount > 0;
                      return (
                        <button
                          key={pill.id}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setLogFilter(pill.id)}
                          className={`rounded-full border px-2 py-0.5 font-medium transition-colors cursor-pointer whitespace-nowrap ${
                            active
                              ? pill.id === 'errors'
                                ? 'border-[#EF4444] bg-[#DC2626]/25 text-[#FECACA]'
                                : pill.id === 'combat'
                                  ? 'border-[#F43F5E]/80 bg-[#F43F5E]/20 text-[#FDA4AF]'
                                  : 'border-[#D97706] bg-[#D97706]/20 text-[#FDE68A]'
                              : isErrWithCount
                                ? 'border-[#DC2626]/50 bg-[#DC2626]/10 text-[#FCA5A5]'
                                : 'border-[#334155] bg-[#0F172A] text-[#94A3B8] hover:border-[#475569] hover:text-[#CBD5E1]'
                          }`}
                        >
                          {pill.label}
                        </button>
                      );
                    })}
                  </div>

                  <ol className="max-h-[calc(100vh-195px)] overflow-y-auto divide-y divide-[#334155]/50 rounded-md border border-[#334155] bg-[#0F172A] text-xs">
                    {displayedLogEntries.length === 0 ? (
                      <li className="px-3 py-4 text-center text-[11px] text-[#64748B]">
                        No log entries match this filter.
                      </li>
                    ) : (
                      displayedLogEntries.flatMap(({ ev, turnOwner }, idx) => {
                        const prev = idx > 0 ? displayedLogEntries[idx - 1] : null;
                        const groupKey = `${ev.turn}:${turnOwner}:${ev.phase}`;
                        const prevGroupKey = prev
                          ? `${prev.ev.turn}:${prev.turnOwner}:${prev.ev.phase}`
                          : null;
                        const showGroupHeader = groupKey !== prevGroupKey;

                        const isSelfActor = ev.actor === viewerSeat;
                        const isOppActor = ev.actor === oppSeat;

                        const actorBorderClass = isSelfActor
                          ? 'border-l-[#60A5FA]'
                          : isOppActor
                            ? 'border-l-[#34D399]'
                            : 'border-l-[#64748B]';

                        const actorTagClass = isSelfActor
                          ? 'border-[#3B82F6]/40 bg-[#3B82F6]/15 text-[#93C5FD]'
                          : isOppActor
                            ? 'border-[#10B981]/40 bg-[#10B981]/15 text-[#6EE7B7]'
                            : 'border-[#475569]/50 bg-[#334155]/40 text-[#CBD5E1]';

                        const rowHighlightClass =
                          ev.kind === 'ERROR'
                            ? 'bg-[#DC2626]/15'
                            : ev.kind === 'COMBAT'
                              ? 'bg-[#F43F5E]/10'
                              : '';

                        const actorDisplay =
                          ev.actor === 'SYSTEM'
                            ? 'SYS'
                            : isObserver
                              ? ev.actor
                              : ev.actor === viewerSeat
                                ? 'YOU'
                                : 'OPP';

                        const items = [];
                        if (showGroupHeader) {
                          items.push(
                            <li
                              key={`grp-${ev.id}-${groupKey}`}
                              className="sticky top-0 z-10 flex items-center justify-between gap-2 bg-[#1E293B]/95 px-2.5 py-1 font-mono text-[10px] font-semibold tracking-wide border-b border-[#334155]/80"
                            >
                              <span className="flex items-center gap-1.5">
                                <span className="text-[#CBD5E1]">Turn {ev.turn}</span>
                                <span aria-hidden="true" className="text-[#475569]">·</span>
                                <span
                                  className={
                                    turnOwner === viewerSeat
                                      ? 'text-[#93C5FD]'
                                      : 'text-[#6EE7B7]'
                                  }
                                >
                                  {!isObserver && turnOwner === viewerSeat
                                    ? 'You'
                                    : getDisplayName(turnOwner)}
                                </span>
                                <span aria-hidden="true" className="text-[#475569]">·</span>
                                <span className="text-[#FDE68A]">
                                  {SHORT_PHASE_NAMES[ev.phase]}
                                </span>
                              </span>
                              <span className="text-[#64748B] font-normal">{ev.phase}</span>
                            </li>
                          );
                        }

                        items.push(
                          <li
                            key={ev.id}
                            className={`border-l-[3px] ${actorBorderClass} ${rowHighlightClass} px-2.5 py-1.5 space-y-0.5`}
                          >
                            <div className="flex items-center justify-between gap-1.5 font-mono text-[10px]">
                              <span className="inline-flex items-center gap-1.5 text-[#94A3B8]">
                                <span className="text-[#64748B]">#{ev.id}</span>
                                <span
                                  className={`rounded border px-1 py-px text-[9px] font-semibold leading-none ${actorTagClass}`}
                                >
                                  {actorDisplay}
                                </span>
                              </span>
                              <span className="text-[#94A3B8]">{ev.kind}</span>
                            </div>
                            <p
                              className={`leading-snug ${
                                ev.kind === 'ERROR'
                                  ? 'text-[#FECACA]'
                                  : ev.kind === 'COMBAT'
                                    ? 'text-[#FFE4E6]'
                                    : 'text-[#CBD5E1]'
                              }`}
                            >
                              {ev.message}
                            </p>
                          </li>
                        );
                        return items;
                      })
                    )}
                  </ol>
                </div>
              )}

              {/* TAB 3: ZONES (Discard / Oblivion / Deck info) */}
              {drawerTab === 'zones' && (
                <div className="space-y-2.5">
                  <div className="grid grid-cols-2 gap-1 rounded-md border border-[#334155] bg-[#0F172A] p-0.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setZonesPlayer(viewerSeat)}
                      className={`rounded px-2 py-1 font-medium cursor-pointer transition-colors ${
                        zonesPlayer === viewerSeat
                          ? 'bg-[#334155] text-[#F8FAFC]'
                          : 'text-[#94A3B8] hover:text-[#CBD5E1]'
                      }`}
                    >
                      {isObserver ? getDisplayName(viewerSeat) : 'Your Zones'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setZonesPlayer(oppSeat)}
                      className={`rounded px-2 py-1 font-medium cursor-pointer transition-colors ${
                        zonesPlayer === oppSeat
                          ? 'bg-[#334155] text-[#F8FAFC]'
                          : 'text-[#94A3B8] hover:text-[#CBD5E1]'
                      }`}
                    >
                      {getDisplayName(oppSeat)}
                    </button>
                  </div>

                  {(() => {
                    const zp = state.players[zonesPlayer];
                    const zpName = getDisplayName(zonesPlayer);
                    const topCard = zp.deck[0];
                    const topRevealed =
                      topCard !== undefined &&
                      !isHiddenCard(topCard) &&
                      (hasFactionAccess(zp, 'Chronites', 2, undefined, state) ||
                        state.revealedTopDeck[zonesPlayer]);

                    const inspectFromZone = (card: CardDefinition, zoneLabel: string) => {
                      if (isHiddenCard(card)) return;
                      setSelectedBoardInstId(null);
                      setSelectedHandIndex(null);
                      setInspectedHandSlot(null);
                      setInspectedZoneCard({ card, zoneLabel, ownerName: zpName });
                      setDrawerTab('inspector');
                    };

                    return (
                      <div className="max-h-[calc(100vh-200px)] overflow-y-auto space-y-2.5 pr-0.5 text-xs">
                        {/* Deck Summary (never leaks hidden cards) */}
                        <div
                          className={`rounded-md border bg-[#0F172A] p-2.5 space-y-1 ${
                            zonesFocus === 'deck' ? 'border-[#D97706]' : 'border-[#334155]'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-[#F8FAFC]">Deck</span>
                            <span className="font-mono text-[11px] tabular-nums text-[#94A3B8]">
                              {zp.deck.length} cards remaining
                            </span>
                          </div>
                          {topRevealed && topCard ? (
                            <button
                              type="button"
                              onClick={() => inspectFromZone(topCard, 'Top of Deck (Revealed)')}
                              className="w-full flex items-center justify-between rounded border border-[#0284C7]/50 bg-[#0C4A6E]/25 px-2 py-1 text-left text-[11px] text-[#BAE6FD] hover:bg-[#0C4A6E]/40 cursor-pointer"
                            >
                              <span className="truncate">Top: {topCard.name}</span>
                              <span className="font-mono text-[10px] shrink-0">{topCard.id}</span>
                            </button>
                          ) : (
                            <p className="text-[11px] text-[#64748B]">
                              Deck order is hidden.
                            </p>
                          )}
                        </div>

                        {/* Discard Pile */}
                        <div
                          className={`rounded-md border bg-[#0F172A] p-2.5 space-y-1.5 ${
                            zonesFocus === 'discard' ? 'border-[#D97706]' : 'border-[#334155]'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-[#F8FAFC]">
                              Discard (top first)
                            </span>
                            <span className="font-mono text-[11px] tabular-nums text-[#94A3B8]">
                              {zp.discard.length}
                            </span>
                          </div>
                          {zp.discard.length === 0 ? (
                            <p className="text-[11px] text-[#64748B]">Empty</p>
                          ) : (
                            <ul className="space-y-1 max-h-44 overflow-y-auto">
                              {zp.discard.map((c, i) => (
                                <li key={`z-disc-${c.id}-${i}`}>
                                  <button
                                    type="button"
                                    onClick={() => inspectFromZone(c, 'Discard')}
                                    className="w-full flex items-center justify-between gap-2 rounded px-1.5 py-0.5 text-left text-[11px] text-[#CBD5E1] hover:bg-[#1E293B] hover:text-[#F8FAFC] cursor-pointer"
                                  >
                                    <span className="truncate">
                                      {c.isMpCard ? `MP (${c.name})` : c.name}
                                    </span>
                                    <span className="font-mono text-[10px] text-[#64748B] shrink-0">
                                      {c.isMpCard ? 'MP' : c.cost || '0'}
                                    </span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>

                        {/* Oblivion Pile */}
                        <div
                          className={`rounded-md border bg-[#0F172A] p-2.5 space-y-1.5 ${
                            zonesFocus === 'oblivion' ? 'border-[#D97706]' : 'border-[#334155]'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-[#F8FAFC]">Oblivion</span>
                            <span className="font-mono text-[11px] tabular-nums text-[#94A3B8]">
                              {zp.oblivion.length}
                            </span>
                          </div>
                          {zp.oblivion.length === 0 ? (
                            <p className="text-[11px] text-[#64748B]">Empty</p>
                          ) : (
                            <ul className="space-y-1 max-h-44 overflow-y-auto">
                              {zp.oblivion.map((c, i) => (
                                <li key={`z-obl-${c.id}-${i}`}>
                                  <button
                                    type="button"
                                    onClick={() => inspectFromZone(c, 'Oblivion')}
                                    className="w-full flex items-center justify-between gap-2 rounded px-1.5 py-0.5 text-left text-[11px] text-[#DDD6FE] hover:bg-[#1E293B] hover:text-[#F8FAFC] cursor-pointer"
                                  >
                                    <span className="truncate">{c.name}</span>
                                    <span className="font-mono text-[10px] text-[#64748B] shrink-0">
                                      {c.cost || '0'}
                                    </span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>

                        {/* Orphans (if any) */}
                        {zp.orphans.length > 0 && (
                          <div className="rounded-md border border-[#F59E0B]/40 bg-[#0F172A] p-2.5 space-y-1">
                            <p className="font-mono text-[10px] font-semibold text-[#FCD34D]">
                              Orphans ({zp.orphans.length} — destroyed at End)
                            </p>
                            <ul className="space-y-0.5">
                              {zp.orphans.map((c, i) => (
                                <li key={`z-orph-${c.id}-${i}`}>
                                  <button
                                    type="button"
                                    onClick={() => inspectFromZone(c, 'Orphans')}
                                    className="w-full flex items-center justify-between gap-2 rounded px-1.5 py-0.5 text-left text-[11px] text-[#FDE68A] hover:bg-[#1E293B] cursor-pointer"
                                  >
                                    <span className="truncate">
                                      {c.isMpCard ? `MP (${c.name})` : c.name}
                                    </span>
                                    <span className="font-mono text-[10px] text-[#94A3B8] shrink-0">
                                      {c.id}
                                    </span>
                                  </button>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              )}
            </section>
          </aside>
        )}
      </div>
    </div>
  );
}
