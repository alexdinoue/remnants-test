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
  StepForward,
  Trophy,
  Undo2,
} from 'lucide-react';
import { getLegalActions } from '../sim/legalActions';
import {
  BOT_BRAIN_OPTIONS,
  DEFAULT_BOT_BRAIN,
  formatBotBrainDisplayName,
  resolveBotLabBrain,
  type BotLabBrain,
} from '../net/matchController';
import { getResolvedBotLabInstance } from '../net/useLocalBotController';
import {
  getEffectiveLoyaltyAllocation,
  hasFactionAccess,
} from '../engine/factionAccess';
import {
  FACTION_COLORS,
  NON_ZAL_FACTIONS,
  cardHasFaction,
  doesCardIgnoreSlotLimit,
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
  EngineEvent,
  FactionRuleActionId,
  MatchAction,
  MatchState,
  PlayerId,
  TurnPhase,
} from '../engine/types';
import type { RemnantsDataset } from '../data/tabs';
import { BoardCardTile } from './BoardCardTile';
import { DeckSetupPanel } from './DeckSetupPanel';
import { EffectPromptPanel } from './EffectPromptPanel';
import { FactionEffectsPanel } from './FactionEffectsPanel';
import { HandZone } from './HandZone';
import { InlineCardDrawer } from './InlineCardDrawer';

type BotSpeedMs = 120 | 320 | 750;
type LogFilter = 'all' | 'plays' | 'combat' | 'errors';

const BOT_SPEED_OPTIONS: Array<{ ms: BotSpeedMs; label: string }> = [
  { ms: 120, label: 'Fast 120ms' },
  { ms: 320, label: 'Normal 320ms' },
  { ms: 750, label: 'Slow 750ms' },
];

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

interface RulesHarnessViewProps {
  dataset: RemnantsDataset;
  playtestDecks: DeckList[];
  customDecks: DeckList[];
  selectedP1DeckId: string;
  selectedP2DeckId: string;
  onSelectP1DeckId: (deckId: string) => void;
  onSelectP2DeckId: (deckId: string) => void;
  onOpenDeckBuilder: (playerId: PlayerId | null, deckId?: string) => void;
}

export function RulesHarnessView({
  dataset,
  playtestDecks,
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
  // Bot Controls (Solo vs Bot, 2P Hotseat, Bot vs Bot Spectate) + Pause-on-Phase Breakpoints
  const [p1IsBot, setP1IsBot] = useState(false);
  const [p2IsBot, setP2IsBot] = useState(true);
  const [p1BotBrain, setP1BotBrain] = useState<BotLabBrain>(DEFAULT_BOT_BRAIN);
  const [p2BotBrain, setP2BotBrain] = useState<BotLabBrain>(DEFAULT_BOT_BRAIN);
  const [botPaused, setBotPaused] = useState(false);
  const [botSpeedMs, setBotSpeedMs] = useState<BotSpeedMs>(320);
  const [pauseOnPhases, setPauseOnPhases] = useState<Set<TurnPhase>>(() => new Set());
  const [pauseBadge, setPauseBadge] = useState<string | null>(null);
  const [hideP2Hand, setHideP2Hand] = useState(true);
  const botSeedRef = useRef(0x5eed1234);
  const prevPhaseKeyRef = useRef<string | null>(null);
  const pausedForPhaseKeyRef = useRef<string | null>(null);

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
  const [logFilter, setLogFilter] = useState<LogFilter>('all');
  const [sidebarTab, setSidebarTab] = useState<'log' | 'zones'>('log');

  const cardCatalog = useMemo(
    () => new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c])),
    [dataset.cards]
  );

  const anyBotActive = p1IsBot || p2IsBot;
  const isBotPlayer = (pid: PlayerId): boolean => (pid === 'P1' ? p1IsBot : p2IsBot);

  const currentPhaseKey =
    match.stage === 'ACTIVE'
      ? `${match.turnNumber}:${match.activePlayer}:${match.phase}`
      : null;

  const pendingBotActor: PlayerId | null = useMemo(() => {
    if (!anyBotActive || match.mode !== 'MATCH') return null;
    if (match.stage === 'PRE_GAME' || match.stage === 'GAME_OVER') return null;
    const legal = getLegalActions(match, cardCatalog);
    if (legal.actions.length === 0) return null;
    if (legal.actor === 'P1' && p1IsBot) return 'P1';
    if (legal.actor === 'P2' && p2IsBot) return 'P2';
    return null;
  }, [anyBotActive, p1IsBot, p2IsBot, match, cardCatalog]);

  const botNeedsAutoStep = pendingBotActor !== null && !botPaused;

  const executeSingleBotStep = () => {
    setMatch((prev) => {
      if (prev.mode !== 'MATCH' || prev.stage === 'PRE_GAME' || prev.stage === 'GAME_OVER') {
        return prev;
      }
      const legal = getLegalActions(prev, cardCatalog);
      const actor = legal.actor;
      if (!actor || legal.actions.length === 0) return prev;
      const actorIsBot =
        (actor === 'P1' && p1IsBot) || (actor === 'P2' && p2IsBot);
      if (!actorIsBot) return prev;
      const resolvedBot = getResolvedBotLabInstance(
        actor === 'P1' ? p1BotBrain : p2BotBrain
      ).bot;
      const chosen = resolvedBot.chooseAction(
        prev,
        legal.actions,
        actor,
        nextBotFloat,
        cardCatalog
      );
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
  };

  const handleResumeBots = () => {
    pausedForPhaseKeyRef.current = null;
    setPauseBadge(null);
    setBotPaused(false);
  };

  const handlePauseBots = (reason?: string) => {
    setBotPaused(true);
    setPauseBadge(reason ?? null);
  };

  const togglePausePhase = (phase: TurnPhase) => {
    setPauseOnPhases((prev) => {
      const next = new Set(prev);
      if (next.has(phase)) {
        next.delete(phase);
      } else {
        next.add(phase);
      }
      return next;
    });
  };

  // Pause-on-Phase Breakpoint Detector (runs before auto-step effect so breakpoint cancels timer immediately)
  useEffect(() => {
    const prevKey = prevPhaseKeyRef.current;
    prevPhaseKeyRef.current = currentPhaseKey;

    if (currentPhaseKey === null) {
      pausedForPhaseKeyRef.current = null;
      setPauseBadge(null);
      return;
    }

    if (currentPhaseKey === prevKey) return;

    if (anyBotActive && pauseOnPhases.has(match.phase)) {
      const label = `Paused at T${match.turnNumber} · ${SHORT_PHASE_NAMES[match.phase]} (${match.activePlayer})`;
      setPauseBadge(label);
      if (!botPaused) {
        pausedForPhaseKeyRef.current = currentPhaseKey;
        setBotPaused(true);
      }
    } else if (botPaused) {
      setPauseBadge(null);
    }
  }, [
    currentPhaseKey,
    match.turnNumber,
    match.activePlayer,
    match.phase,
    anyBotActive,
    botPaused,
    pauseOnPhases,
  ]);

  // Generalized Bot Auto-Step (fires whenever active legal actor is a bot)
  useEffect(() => {
    if (!botNeedsAutoStep) return;
    if (currentPhaseKey !== null && pausedForPhaseKeyRef.current === currentPhaseKey) {
      return;
    }
    const timer = window.setTimeout(() => {
      executeSingleBotStep();
    }, botSpeedMs);
    return () => window.clearTimeout(timer);
  }, [
    botNeedsAutoStep,
    match,
    cardCatalog,
    autoPassReplies,
    botSpeedMs,
    p1IsBot,
    p2IsBot,
    p1BotBrain,
    p2BotBrain,
    currentPhaseKey,
  ]);

  const annotatedActionLog = useMemo(() => {
    // Walk oldest -> newest to infer exact turn active player across round-based turn numbers
    let turnOwner: PlayerId = match.firstPlayer;
    const chronological: Array<{ ev: EngineEvent; turnOwner: PlayerId }> = [];
    for (let i = match.actionLog.length - 1; i >= 0; i--) {
      const ev = match.actionLog[i];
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
  }, [match.actionLog, match.firstPlayer, logNewestFirst]);

  const errorLogCount = useMemo(
    () => match.actionLog.reduce((acc, ev) => acc + (ev.kind === 'ERROR' ? 1 : 0), 0),
    [match.actionLog]
  );

  const displayedLogEntries = useMemo(
    () => annotatedActionLog.filter(({ ev }) => matchesLogFilter(ev, logFilter)),
    [annotatedActionLog, logFilter]
  );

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
    prevPhaseKeyRef.current = null;
    pausedForPhaseKeyRef.current = null;
    setPauseBadge(null);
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

    // 2. Match Mode: place selected hand card onto own open slot (strictly guarded by placement legality)
    if (
      match.mode === 'MATCH' &&
      selectedHandCard &&
      !isAttachingHandMp &&
      activePlacementCard !== null &&
      owner === selectedHandCard.player &&
      existing === null
    ) {
      const targetPlayer = match.players[owner];
      const rowCap = getRowSlotCapacity(match, targetPlayer, row);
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
        !isSlotLocked(match, owner, row, slotIndex) &&
        validateCardPlay(activePlacementCard, targetPlayer, row, slotIndex, {
          bypassCostChecks: true,
          fromHand: true,
          state: match,
          useAlternateCost,
          asPurityToken,
        }).legal;

      if (!canPlaceHere) {
        return;
      }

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
    const rowsToRender: Array<{
      row: BoardRow;
      label: string;
      rowCap: number;
      rawSlots: Array<BoardCardInstance | null>;
    }> = flipRowOrder
      ? [
          { row: 'back', label: topology.backLabel, rowCap: backCap, rawSlots: player.backSlots },
          { row: 'front', label: topology.frontLabel, rowCap: frontCap, rawSlots: player.frontSlots },
        ]
      : [
          { row: 'front', label: topology.frontLabel, rowCap: frontCap, rawSlots: player.frontSlots },
          { row: 'back', label: topology.backLabel, rowCap: backCap, rawSlots: player.backSlots },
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
                {isBotPlayer(playerId)
                  ? ` (${formatBotBrainDisplayName(playerId === 'P1' ? p1BotBrain : p2BotBrain)})`
                  : ''}
              </h2>
              {pendingBotActor === playerId && !botPaused && (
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

        {/* Spatial Regular Slots (0..rowCap-1) + Non-Slot / Overflow Zone (>= rowCap) */}
        <div className="space-y-2">
          {rowsToRender.map(({ row, label, rowCap, rawSlots }) => {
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
              activePlacementCard !== null &&
                !asPurityToken &&
                doesCardIgnoreSlotLimit(activePlacementCard, row)
            );
            const overflowTargetIdx = Math.max(rawSlots.length, rowCap);
            const canPlayToNonSlotZone =
              activePlacementCard !== null &&
              activePlacementOwner === playerId &&
              placementIgnoresLimit &&
              isRowAllowedForCard(activePlacementCard, row) &&
              (match.mode === 'SANDBOX' ||
                validateCardPlay(activePlacementCard, player, row, overflowTargetIdx, {
                  bypassCostChecks: true,
                  fromHand: true,
                  state: match,
                  useAlternateCost,
                  asPurityToken,
                }).legal);

            const nonSlotBeforeRegular = flipRowOrder ? row === 'back' : row === 'front';

            const nonSlotSection =
              overflowEntries.length > 0 || canPlayToNonSlotZone ? (
                <div className="rounded-md border border-[#334155]/80 bg-[#0F172A]/60 p-2 space-y-1.5">
                  <div className="flex items-center justify-between text-[10px] font-mono uppercase tracking-wide text-[#94A3B8]">
                    <span>{label} Non-Slot / Overflow Zone</span>
                    <span className="tabular-nums">{overflowEntries.length} active</span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    {overflowEntries.map(({ inst, slotIndex }) => {
                      const isAttachMpTarget =
                        isAttachingHandMp &&
                        selectedHandCard?.player === playerId &&
                        inst.card.faction === 'Sorcerers' &&
                        (match.mode === 'SANDBOX' || inst.attachedMp.length === 0);

                      return (
                        <BoardCardTile
                          key={inst.instanceId}
                          match={match}
                          playerId={playerId}
                          row={row}
                          rowLabel={label}
                          slotIndex={slotIndex}
                          inst={inst}
                          actingPlayerId={actingPlayerId}
                          attackingInstId={attackingInstId}
                          selectedBoardInstId={selectedBoardInstId}
                          isPlaceableTarget={false}
                          isAttachMpTarget={isAttachMpTarget}
                          isNonSlot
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
                    {canPlayToNonSlotZone && (
                      <button
                        type="button"
                        onClick={() => handleSlotClick(playerId, row, overflowTargetIdx, null)}
                        aria-label={`Play ${activePlacementCard?.name ?? 'card'} to ${player.name} ${label} Non-Slot Zone`}
                        className="min-h-[84px] rounded-md border border-dashed border-[#D97706] bg-[#D97706]/12 hover:bg-[#D97706]/22 p-2 text-left transition-colors flex flex-col justify-between cursor-pointer shadow-[0_0_10px_rgba(217,119,6,0.2)]"
                      >
                        <span className="font-mono text-[10px] text-[#FDE68A]">Non-Slot</span>
                        <span className="text-xs font-semibold text-[#FDE68A]">
                          + Play to Non-Slot Zone
                        </span>
                      </button>
                    )}
                  </div>
                </div>
              ) : null;

            return (
              <div key={row} className="space-y-1.5">
                {nonSlotBeforeRegular && nonSlotSection}
                <div className="flex items-center justify-between text-[11px] text-[#94A3B8]">
                  <span>{label}</span>
                  <span className="font-mono tabular-nums">
                    {regularSlots.filter(Boolean).length} / {rowCap} occupied
                    {overflowEntries.length > 0 ? ` · +${overflowEntries.length} non-slot` : ''}
                  </span>
                </div>
                <div
                  className={`grid gap-2 ${
                    rowCap >= 6 ? 'grid-cols-3 sm:grid-cols-6' : 'grid-cols-5'
                  }`}
                >
                  {regularSlots.map((inst, idx) => {
                    const slotLocked = isSlotLocked(match, playerId, row, idx);
                    const isPlaceableTarget =
                      !slotLocked &&
                      !placementIgnoresLimit &&
                      idx < rowCap &&
                      activePlacementCard !== null &&
                      activePlacementOwner === playerId &&
                      inst === null &&
                      (asPurityToken
                        ? row === 'front'
                        : isRowAllowedForCard(activePlacementCard, row)) &&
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
                {!nonSlotBeforeRegular && nonSlotSection}
              </div>
            );
          })}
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
        <section className="rounded-lg border border-[#334155] bg-[#1E293B] px-4 py-2 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 text-xs">
              <span className="font-semibold text-[#F8FAFC]">
                {p1IsBot && p2IsBot
                  ? `Bot vs Bot (${formatBotBrainDisplayName(p1BotBrain)} vs ${formatBotBrainDisplayName(p2BotBrain)})`
                  : p2IsBot
                    ? `Solo Match (vs ${formatBotBrainDisplayName(p2BotBrain)})`
                    : p1IsBot
                      ? `Match (${formatBotBrainDisplayName(p1BotBrain)} vs P2)`
                      : 'Hotseat Match Tester'}
              </span>
              <span aria-hidden="true" className="text-[#475569]">·</span>
              <span className="font-mono text-[#94A3B8]">
                {match.players.P1.deckName} vs {match.players.P2.deckName}
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    const nextP1 = !p1IsBot;
                    setP1IsBot(nextP1);
                    if (nextP1 && p2IsBot) {
                      setHideP2Hand(false);
                    }
                    if (!nextP1 && !p2IsBot) {
                      handleResumeBots();
                    }
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer ${
                    p1IsBot
                      ? 'border-[#38BDF8]/70 bg-[#0284C7]/20 text-[#BAE6FD] hover:bg-[#0284C7]/30'
                      : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569]'
                  }`}
                >
                  <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>P1 Bot: {p1IsBot ? 'ON' : 'OFF'}</span>
                </button>
                {p1IsBot && (
                  <select
                    aria-label="P1 Bot Generation"
                    value={p1BotBrain}
                    onChange={(e) => setP1BotBrain(resolveBotLabBrain(e.target.value))}
                    className="rounded-md border border-[#38BDF8]/50 bg-[#0F172A] px-2 py-1 text-xs text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
                  >
                    {BOT_BRAIN_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>
              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => {
                    const nextP2 = !p2IsBot;
                    setP2IsBot(nextP2);
                    if (p1IsBot && nextP2) {
                      setHideP2Hand(false);
                    } else if (!p1IsBot) {
                      setHideP2Hand(nextP2);
                    }
                    if (!p1IsBot && !nextP2) {
                      handleResumeBots();
                    }
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer ${
                    p2IsBot
                      ? 'border-[#A78BFA]/70 bg-[#7C3AED]/20 text-[#DDD6FE] hover:bg-[#7C3AED]/30'
                      : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569]'
                  }`}
                >
                  <Bot className="h-3.5 w-3.5" aria-hidden="true" />
                  <span>P2 Bot: {p2IsBot ? 'ON' : 'OFF'}</span>
                </button>
                {p2IsBot && (
                  <select
                    aria-label="P2 Bot Generation"
                    value={p2BotBrain}
                    onChange={(e) => setP2BotBrain(resolveBotLabBrain(e.target.value))}
                    className="rounded-md border border-[#A78BFA]/50 bg-[#0F172A] px-2 py-1 text-xs text-[#F8FAFC] focus:border-[#D97706] focus:outline-none"
                  >
                    {BOT_BRAIN_OPTIONS.map((opt) => (
                      <option key={opt.id} value={opt.id}>
                        {opt.label}
                      </option>
                    ))}
                  </select>
                )}
              </div>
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
                  prevPhaseKeyRef.current = null;
                  pausedForPhaseKeyRef.current = null;
                  setPauseBadge(null);
                  setBotPaused(false);
                  dispatch({ type: 'RESET', mode: 'MATCH' });
                }}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#334155] px-3 py-1 text-xs font-medium text-[#94A3B8] hover:text-[#F8FAFC] hover:border-[#475569] whitespace-nowrap cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                <span>New Match Setup</span>
              </button>
            </div>
          </div>

          {/* Compact Bot Playback, Speed & Pause-on-Phase Breakpoints Bar */}
          {anyBotActive && (
            <div
              aria-label="Bot Playback and Phase Breakpoints"
              className="flex flex-wrap items-center justify-between gap-2.5 border-t border-[#334155]/70 pt-2 text-xs"
            >
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => (botPaused ? handleResumeBots() : handlePauseBots())}
                  className={`inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium whitespace-nowrap cursor-pointer transition-colors ${
                    botPaused
                      ? 'border-[#D97706] bg-[#D97706]/20 text-[#FDE68A] hover:bg-[#D97706]/30'
                      : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#475569]'
                  }`}
                >
                  {botPaused ? (
                    <>
                      <Play className="h-3 w-3" aria-hidden="true" />
                      <span>Resume</span>
                    </>
                  ) : (
                    <>
                      <Pause className="h-3 w-3" aria-hidden="true" />
                      <span>Pause</span>
                    </>
                  )}
                </button>

                {botPaused && (
                  <button
                    type="button"
                    disabled={pendingBotActor === null}
                    onClick={executeSingleBotStep}
                    title={
                      pendingBotActor
                        ? `Execute 1 bot action for ${pendingBotActor} and stay paused`
                        : 'Waiting for a bot decision'
                    }
                    className="inline-flex items-center gap-1 rounded-md border border-[#38BDF8]/60 bg-[#0284C7]/15 px-2.5 py-1 text-xs font-medium text-[#BAE6FD] hover:bg-[#0284C7]/25 disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap cursor-pointer transition-colors"
                  >
                    <StepForward className="h-3 w-3" aria-hidden="true" />
                    <span>Step 1 Action</span>
                  </button>
                )}

                <div
                  role="group"
                  aria-label="Bot speed"
                  className="inline-flex items-center gap-0.5 rounded-md border border-[#334155] bg-[#0F172A] p-0.5"
                >
                  {BOT_SPEED_OPTIONS.map((opt) => (
                    <button
                      key={opt.ms}
                      type="button"
                      aria-pressed={botSpeedMs === opt.ms}
                      onClick={() => setBotSpeedMs(opt.ms)}
                      className={`rounded px-2 py-0.5 font-mono text-[11px] whitespace-nowrap cursor-pointer transition-colors ${
                        botSpeedMs === opt.ms
                          ? 'bg-[#334155] font-semibold text-[#F8FAFC]'
                          : 'text-[#94A3B8] hover:text-[#CBD5E1]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                {botPaused && pauseBadge && (
                  <span
                    role="status"
                    className="inline-flex items-center rounded border border-[#D97706]/50 bg-[#D97706]/15 px-2 py-0.5 font-mono text-[11px] font-medium text-[#FDE68A]"
                  >
                    {pauseBadge}
                  </span>
                )}
              </div>

              {/* Pause on Phase Breakpoint Chips */}
              <div
                role="group"
                aria-label="Pause on Phase breakpoints"
                className="flex flex-wrap items-center gap-1.5"
              >
                <span className="text-[11px] font-medium text-[#94A3B8]">Pause on Phase:</span>
                <div className="inline-flex items-center gap-0.5 rounded-md border border-[#334155] bg-[#0F172A] p-0.5 font-mono">
                  {PHASE_SEQUENCE.map((p) => {
                    const active = pauseOnPhases.has(p);
                    return (
                      <button
                        key={p}
                        type="button"
                        aria-pressed={active}
                        onClick={() => togglePausePhase(p)}
                        title={`Auto-pause when entering ${PHASE_LABELS[p]}`}
                        className={`rounded px-1.5 py-0.5 text-[11px] font-semibold cursor-pointer transition-colors ${
                          active
                            ? 'bg-[#D97706] text-[#0F172A]'
                            : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                        }`}
                      >
                        {p}
                      </button>
                    );
                  })}
                </div>
                {pauseOnPhases.size < PHASE_SEQUENCE.length && (
                  <button
                    type="button"
                    onClick={() => setPauseOnPhases(new Set(PHASE_SEQUENCE))}
                    className="rounded border border-[#334155] bg-[#0F172A] px-2 py-0.5 text-[11px] font-medium text-[#CBD5E1] hover:border-[#D97706] hover:text-[#FDE68A] cursor-pointer whitespace-nowrap"
                  >
                    Every Phase
                  </button>
                )}
                {pauseOnPhases.size > 0 && (
                  <button
                    type="button"
                    onClick={() => setPauseOnPhases(new Set())}
                    className="rounded border border-[#334155] bg-[#0F172A] px-2 py-0.5 text-[11px] font-medium text-[#94A3B8] hover:border-[#475569] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
                  >
                    Off
                  </button>
                )}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Pre-Game Deck Setup Screen (Match Mode) */}
      {match.stage === 'PRE_GAME' ? (
        <DeckSetupPanel
          playtestDecks={playtestDecks}
          customDecks={customDecks}
          selectedP1DeckId={selectedP1DeckId}
          selectedP2DeckId={selectedP2DeckId}
          onSelectP1DeckId={onSelectP1DeckId}
          onSelectP2DeckId={onSelectP2DeckId}
          cardCatalog={cardCatalog}
          p1IsBot={p1IsBot}
          p2IsBot={p2IsBot}
          p1BotBrain={p1BotBrain}
          p2BotBrain={p2BotBrain}
          onChangeP1BotBrain={setP1BotBrain}
          onChangeP2BotBrain={setP2BotBrain}
          onChangeBotPlayers={({ p1IsBot: nextP1, p2IsBot: nextP2 }) => {
            setP1IsBot(nextP1);
            setP2IsBot(nextP2);
            setHideP2Hand(!nextP1 && nextP2);
            pausedForPhaseKeyRef.current = null;
            setPauseBadge(null);
            setBotPaused(false);
          }}
          hideP2Hand={hideP2Hand}
          onChangeHideP2Hand={setHideP2Hand}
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
                      if (anyBotActive) {
                        handlePauseBots('Paused (Undo)');
                      }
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
                      prevPhaseKeyRef.current = null;
                      pausedForPhaseKeyRef.current = null;
                      setPauseBadge(null);
                      setBotPaused(false);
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
                <div className="space-y-2">
                  {/* Compact Log Filter Pills */}
                  <div
                    role="group"
                    aria-label="Action log filter"
                    className="flex flex-wrap items-center gap-1 text-[10px]"
                  >
                    {(
                      [
                        { id: 'all', label: 'All' },
                        { id: 'plays', label: 'Plays & Effects' },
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
                                ? 'border-[#DC2626]/50 bg-[#DC2626]/10 text-[#FCA5A5] hover:border-[#EF4444]'
                                : 'border-[#334155] bg-[#0F172A] text-[#94A3B8] hover:border-[#475569] hover:text-[#CBD5E1]'
                          }`}
                        >
                          {pill.label}
                        </button>
                      );
                    })}
                  </div>

                  <ol className="max-h-[calc(100vh-226px)] overflow-y-auto divide-y divide-[#334155]/50 rounded-md border border-[#334155] bg-[#0F172A] text-xs">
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

                        const actorBorderClass =
                          ev.actor === 'P1'
                            ? 'border-l-[#60A5FA]'
                            : ev.actor === 'P2'
                              ? 'border-l-[#34D399]'
                              : 'border-l-[#64748B]';

                        const actorTagClass =
                          ev.actor === 'P1'
                            ? 'border-[#3B82F6]/40 bg-[#3B82F6]/15 text-[#93C5FD]'
                            : ev.actor === 'P2'
                              ? 'border-[#10B981]/40 bg-[#10B981]/15 text-[#6EE7B7]'
                              : 'border-[#475569]/50 bg-[#334155]/40 text-[#CBD5E1]';

                        const rowHighlightClass =
                          ev.kind === 'ERROR'
                            ? 'bg-[#DC2626]/15'
                            : ev.kind === 'COMBAT'
                              ? 'bg-[#F43F5E]/10'
                              : '';

                        const kindBadgeClass =
                          ev.kind === 'ERROR'
                            ? 'rounded border border-[#EF4444]/50 bg-[#DC2626]/25 px-1.5 py-px font-semibold text-[#FCA5A5]'
                            : ev.kind === 'COMBAT'
                              ? 'rounded border border-[#F43F5E]/40 bg-[#F43F5E]/20 px-1.5 py-px font-semibold text-[#FDA4AF]'
                              : ev.kind === 'EFFECT'
                                ? 'text-[#C4B5FD]'
                                : ev.kind === 'PLAY' || ev.kind === 'REPLY' || ev.kind === 'RESOLVE'
                                  ? 'text-[#FBBF24]'
                                  : ev.kind === 'DUR'
                                    ? 'text-[#38BDF8]'
                                    : 'text-[#94A3B8]';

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
                                    turnOwner === 'P1' ? 'text-[#93C5FD]' : 'text-[#6EE7B7]'
                                  }
                                >
                                  {turnOwner}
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
                                  {ev.actor}
                                </span>
                              </span>
                              <span className={kindBadgeClass}>{ev.kind}</span>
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
                              Orphans (destroyed at End):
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
