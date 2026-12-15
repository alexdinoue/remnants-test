import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Bot,
  Check,
  Crosshair,
  Eye,
  EyeOff,
  FastForward,
  Flag,
  History,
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
  Volume2,
  VolumeX,
  Wifi,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import { RELEASE_FORMATS } from '../engine/decks';
import { isHiddenCard } from '../engine/projection';
import {
  getActiveFactionsForPlayer,
  getEffectiveFactionTier,
  getEffectiveLoyaltyAllocation,
  hasFactionAccess,
} from '../engine/factionAccess';
import { getPlayerFactionEffects } from '../engine/factionEffects';
import {
  FACTION_COLORS,
  cardHasFaction,
  computeEffectiveKingdomLvCost,
  doesCardIgnoreSlotLimit,
  doesInstanceIgnoreSlotLimit,
  getBoardTopology,
  getEffectivePlayCost,
  getEffectiveSpdInState,
  getEndPhaseHandLimit,
  getHandMpCardsCount,
  getLeadingLoyalty,
  getManaBatteryReserveHp,
  getReanimatorHandPlayLimit,
  getRowSlotCapacity,
  instHasFaction,
  isCardCombatPlayable,
  isCardRepliable,
  isCardUnique,
  isRowAllowedForCard,
  parseKingdomLevelCost,
  validateCardPlay,
  validateLoyalty,
} from '../engine/factions';
import { getStoredMachinePowerForPlayer } from '../engine/machines';
import {
  canExhaustCrowdMemberNow,
  canPlayCardAsPurityToken,
  canPlayCardWithAlternateCost,
  getDiscardCardActivations,
  getOblivionCardActivations,
} from '../engine/harnessHelpers';
import {
  PHASE_LABELS,
  PHASE_SEQUENCE,
  STARTING_PLAYER_LIFE,
  canReplyWithSpeed,
  findBoardInstance,
  getAttackLegality,
  isBoardCardInactive,
  isSlotLocked,
  otherPlayer,
} from '../engine/reducer';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  EngineEvent,
  FactionRuleActionId,
  NonZalFactionId,
  PlayerId,
  PromptCandidate,
  TurnPhase,
} from '../engine/types';
import { getDeclaredFactionCount } from '../engine/zal';
import {
  BOT_BRAIN_OPTIONS,
  formatBotBrainDisplayName,
  type MatchController,
} from '../net/matchController';
import {
  BattlefieldTetherOverlay,
  type BattlefieldTetherSpec,
} from './BattlefieldTetherOverlay';
import { BoardCardTile, type PromptTargetVisualState } from './BoardCardTile';
import {
  getCardLoyaltyCrestUrl,
  isKeywordsReferenceCard,
  useCardVisualConfig,
} from './cardVisualConfig';
import { EffectPromptPanel } from './EffectPromptPanel';
import { FactionEffectsPanel } from './FactionEffectsPanel';
import { FormattedEffectText } from './FormattedEffectText';
import { HandZone } from './HandZone';
import { InlineCardDrawer, TokenOtherSideDetails } from './InlineCardDrawer';
import { MatchCardHoverPortal, useMatchCardHover } from './MatchCardHoverPreview';
import { useMatchPriorityAlerts } from './matchAudioAndAlerts';
import {
  diffMatchStatesForVisualFeedback,
  resolveLastActionSpotlight,
  type BoardInstanceVisualPulse,
  type DestroyedSlotGhost,
  type PlayerVisualPulse,
  type TriggeredBoardInstancePulse,
} from './matchVisualFeedback';
import {
  buildPromptTargetIndex,
  findNextInstancePromptCandidateId,
  makeBoardSlotPromptKey,
  makeHandSlotPromptKey,
  makeSetAsideSlotPromptKey,
} from './promptTargetMap';
import {
  computeSmartPhaseAdvanceStep,
  createDefaultReplyPhaseLocks,
  hasAnyMutedReplyPhase,
  loadReplyPhaseLocks,
  makeReplyAutoPassGuardKey,
  saveReplyPhaseLocks,
  shouldAutoPassMutedReplyPhase,
  toggleReplyPhaseLock,
  type ReplyPhaseLocks,
  type SmartPhaseAdvanceTracker,
} from './replyPhaseLocks';
import { resolveTokenFace } from './tokenFace';

type DrawerTab = 'inspector' | 'log' | 'zones';
type LogFilter = 'all' | 'plays' | 'combat' | 'errors';
type ZoneFocus = 'discard' | 'oblivion' | 'removed' | 'setAside' | 'deck';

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

const SOLO_BOT_SPEED_PRESETS: ReadonlyArray<{ ms: number; label: string }> = [
  { ms: 220, label: 'Fast' },
  { ms: 520, label: 'Norm' },
  { ms: 900, label: 'Slow' },
];

interface PlayerMatchViewProps {
  controller: MatchController;
  cardCatalog: Map<string, CardDefinition>;
  fullControl?: boolean;
  onToggleFullControl?: () => void;
  spectator?: boolean;
  isOnlineHost?: boolean;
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
  isOnlineHost = true,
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

  const getDisplayName = useCallback(
    (pid: PlayerId): string => playerNames?.[pid] ?? state.players[pid].name,
    [playerNames, state.players]
  );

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
  const [confirmingNavAction, setConfirmingNavAction] = useState<'lobby-decks' | 'exit' | null>(
    null
  );
  const [hoveredShelterGroupIds, setHoveredShelterGroupIds] = useState<string[] | null>(null);

  // Synced multi-target prompt selection (shared between direct board/hand clicks and EffectPromptPanel)
  const [selectedPromptIds, setSelectedPromptIds] = useState<string[]>([]);

  // Right drawer state (collapsible; starts open on wide desktop >= 1280px)
  const [drawerOpen, setDrawerOpen] = useState<boolean>(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1280 : true
  );
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('inspector');
  const [zonesPlayer, setZonesPlayer] = useState<PlayerId>(viewerSeat);
  const [zonesFocus, setZonesFocus] = useState<ZoneFocus>('discard');
  const [logNewestFirst, setLogNewestFirst] = useState(true);
  const [logFilter, setLogFilter] = useState<LogFilter>('all');

  // Floating state-diff combat/effect feedback state
  const battlefieldContainerRef = useRef<HTMLDivElement | null>(null);
  const prevStateRef = useRef(state);
  const [boardPulses, setBoardPulses] = useState<Record<string, BoardInstanceVisualPulse>>({});
  const [slotGhosts, setSlotGhosts] = useState<Record<string, DestroyedSlotGhost>>({});
  const [playerPulses, setPlayerPulses] = useState<Partial<Record<PlayerId, PlayerVisualPulse>>>(
    {}
  );
  const [triggeredInstances, setTriggeredInstances] = useState<
    Record<string, TriggeredBoardInstancePulse>
  >({});
  const { theme: cardVisualTheme, updateTheme: updateCardVisualTheme } = useCardVisualConfig();
  const [hoveredZoneRowKey, setHoveredZoneRowKey] = useState<string | null>(null);
  const zoneRowHover = useMatchCardHover(true);
  const [recentClashTether, setRecentClashTether] = useState<{
    id: string;
    attackerId: string;
    targetId: string | null;
    targetPlayer: PlayerId;
    expiresAt: number;
  } | null>(null);

  // Per-Phase Reply Window Locks (Special Priority B: S · D · G · C · R · E)
  const [replyPhaseLocks, setReplyPhaseLocks] = useState<ReplyPhaseLocks>(() =>
    loadReplyPhaseLocks()
  );
  const lastAutoPassedReplyKeyRef = useRef<string | null>(null);

  // Smart Phase Auto-Advance ("→ Combat" / "Pass Turn") & Batch Arena Crowd Tap
  const [smartPhaseTracker, setSmartPhaseTracker] = useState<SmartPhaseAdvanceTracker | null>(null);
  const lastSmartPhaseStepSeqRef = useRef<number>(-1);
  const [batchCrowdQueue, setBatchCrowdQueue] = useState<{
    resource: 'CHEER' | 'BOO';
    remainingIds: string[];
  } | null>(null);
  const lastBatchCrowdSeqRef = useRef<number>(-1);

  // Drag-and-Drop & Targeting Hover Tether state
  const [isDraggingAction, setIsDraggingAction] = useState(false);
  const dragDropCommittedRef = useRef(false);
  const dragStartedUnselectedHandRef = useRef(false);
  const dragStartedUnselectedAttackRef = useRef(false);
  const [hoveredAttackTargetId, setHoveredAttackTargetId] = useState<string | null>(null);
  const [hoveredDirectOpponentHp, setHoveredDirectOpponentHp] = useState(false);
  const [isDragOverDirectHp, setIsDragOverDirectHp] = useState(false);
  const [isDragOverNonSlotRow, setIsDragOverNonSlotRow] = useState<BoardRow | null>(null);

  const lastActionHover = useMatchCardHover(true);
  const floorTopHover = useMatchCardHover(true);

  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = state;
    if (prev === state) return;

    // Fresh match / rematch reset: clear all transient combat & trigger feedback immediately
    if (
      (state.turnNumber === 1 && state.nextEventSeq <= 2) ||
      state.nextEventSeq < prev.nextEventSeq ||
      state.stage === 'PRE_GAME'
    ) {
      setBoardPulses((cur) => (Object.keys(cur).length === 0 ? cur : {}));
      setSlotGhosts((cur) => (Object.keys(cur).length === 0 ? cur : {}));
      setPlayerPulses((cur) => (Object.keys(cur).length === 0 ? cur : {}));
      setTriggeredInstances((cur) => (Object.keys(cur).length === 0 ? cur : {}));
      setRecentClashTether(null);
      return;
    }

    const nowMs = typeof performance !== 'undefined' ? performance.now() : 0;

    // Detect resolved attack on stack to show brief 750ms impact clash arrow
    const prevTopItem =
      prev.replyChain.active && prev.replyChain.items.length > 0
        ? prev.replyChain.items[prev.replyChain.items.length - 1]
        : null;
    if (
      prevTopItem &&
      (prevTopItem.kind === 'DECLARE_ATTACK' || prevTopItem.kind === 'FINALIZE_BATTLE') &&
      !state.replyChain.items.some((it) => it.id === prevTopItem.id)
    ) {
      setRecentClashTether({
        id: `clash-${state.nextEventSeq}`,
        attackerId: prevTopItem.attackerInstanceId,
        targetId: prevTopItem.targetInstanceId,
        targetPlayer: prevTopItem.targetPlayer,
        expiresAt: nowMs + 750,
      });
    }

    const diffed = diffMatchStatesForVisualFeedback(prev, state, nowMs);

    const isSlotOccupied = (slotKey: string): boolean => {
      const [pid, row, idxStr] = slotKey.split(':');
      const player = pid === 'P1' || pid === 'P2' ? state.players[pid] : undefined;
      const idx = Number(idxStr);
      if (!player || Number.isNaN(idx)) return false;
      if (row === 'front') return Boolean(player.frontSlots[idx]);
      if (row === 'back') return Boolean(player.backSlots[idx]);
      return false;
    };

    setSlotGhosts((cur) => {
      const incoming = diffed ? diffed.slotGhosts : null;
      const hasIncoming = Boolean(incoming && Object.keys(incoming).length > 0);
      if (!hasIncoming && Object.keys(cur).length === 0) return cur;
      const merged = hasIncoming && incoming ? { ...cur, ...incoming } : cur;
      let changed = hasIncoming;
      const next: Record<string, DestroyedSlotGhost> = {};
      for (const [k, v] of Object.entries(merged)) {
        if (isSlotOccupied(k)) {
          changed = true;
        } else {
          next[k] = v;
        }
      }
      return changed ? next : cur;
    });

    if (!diffed) return;

    if (Object.keys(diffed.boardPulses).length > 0) {
      setBoardPulses((cur) => ({ ...cur, ...diffed.boardPulses }));
    }
    if (Object.keys(diffed.playerPulses).length > 0) {
      setPlayerPulses((cur) => ({ ...cur, ...diffed.playerPulses }));
    }
    if (Object.keys(diffed.triggeredInstances).length > 0) {
      setTriggeredInstances((cur) => ({ ...cur, ...diffed.triggeredInstances }));
    }
  }, [state]);

  // Dedicated expiry sweep across all 5 transient feedback maps (immune to rapid follow-up state updates)
  useEffect(() => {
    let earliestExpiresAt = Infinity;
    for (const v of Object.values(boardPulses)) {
      if (v.expiresAt < earliestExpiresAt) earliestExpiresAt = v.expiresAt;
    }
    for (const v of Object.values(slotGhosts)) {
      if (v.expiresAt < earliestExpiresAt) earliestExpiresAt = v.expiresAt;
    }
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const v = playerPulses[pid];
      if (v && v.expiresAt < earliestExpiresAt) earliestExpiresAt = v.expiresAt;
    }
    for (const v of Object.values(triggeredInstances)) {
      if (v.expiresAt < earliestExpiresAt) earliestExpiresAt = v.expiresAt;
    }
    if (recentClashTether && recentClashTether.expiresAt < earliestExpiresAt) {
      earliestExpiresAt = recentClashTether.expiresAt;
    }

    if (!Number.isFinite(earliestExpiresAt)) return;

    const nowMs = typeof performance !== 'undefined' ? performance.now() : 0;
    const delayMs = Math.max(16, Math.ceil(earliestExpiresAt - nowMs) + 20);
    const timerId = window.setTimeout(() => {
      const cutoffMs = Math.max(
        typeof performance !== 'undefined' ? performance.now() : 0,
        earliestExpiresAt
      );
      setBoardPulses((cur) => {
        let changed = false;
        const next: Record<string, BoardInstanceVisualPulse> = {};
        for (const [k, v] of Object.entries(cur)) {
          if (v.expiresAt > cutoffMs) next[k] = v;
          else changed = true;
        }
        return changed ? next : cur;
      });
      setSlotGhosts((cur) => {
        let changed = false;
        const next: Record<string, DestroyedSlotGhost> = {};
        for (const [k, v] of Object.entries(cur)) {
          if (v.expiresAt > cutoffMs) next[k] = v;
          else changed = true;
        }
        return changed ? next : cur;
      });
      setPlayerPulses((cur) => {
        let changed = false;
        const next: Partial<Record<PlayerId, PlayerVisualPulse>> = {};
        for (const pid of ['P1', 'P2'] as PlayerId[]) {
          const entry = cur[pid];
          if (!entry) continue;
          if (entry.expiresAt > cutoffMs) next[pid] = entry;
          else changed = true;
        }
        return changed ? next : cur;
      });
      setTriggeredInstances((cur) => {
        let changed = false;
        const next: Record<string, TriggeredBoardInstancePulse> = {};
        for (const [k, v] of Object.entries(cur)) {
          if (v.expiresAt > cutoffMs) next[k] = v;
          else changed = true;
        }
        return changed ? next : cur;
      });
      setRecentClashTether((cur) => (cur && cur.expiresAt <= cutoffMs ? null : cur));
    }, delayMs);

    return () => {
      window.clearTimeout(timerId);
    };
  }, [boardPulses, slotGhosts, playerPulses, triggeredInstances, recentClashTether]);

  const promptResetKey =
    state.pendingPrompt && state.pendingPrompt.kind !== 'DISCARD_TO_HAND_LIMIT'
      ? `${state.nextEventSeq}:${state.pendingPrompt.kind}:${state.pendingPrompt.player}:${state.pendingPrompt.title}:${state.pendingPrompt.description}`
      : null;

  useEffect(() => {
    setSelectedPromptIds([]);
  }, [promptResetKey]);

  const promptTargetIdx = useMemo(
    () => buildPromptTargetIndex(state, viewerSeat, isObserver),
    [state, viewerSeat, isObserver]
  );

  // Derived valid selections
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
    if (!effectiveAttackingInstId) {
      if (hoveredAttackTargetId !== null) setHoveredAttackTargetId(null);
      if (hoveredDirectOpponentHp) setHoveredDirectOpponentHp(false);
    } else if (hoveredAttackTargetId && !findBoardInstance(state, hoveredAttackTargetId)) {
      setHoveredAttackTargetId(null);
    }
    if (
      hoveredShelterGroupIds &&
      (!hoveredShelterGroupIds[0] || !findBoardInstance(state, hoveredShelterGroupIds[0]))
    ) {
      setHoveredShelterGroupIds(null);
    }
  }, [
    state,
    attackingInstId,
    effectiveAttackingInstId,
    hoveredAttackTargetId,
    hoveredDirectOpponentHp,
    hoveredShelterGroupIds,
  ]);

  useEffect(() => {
    if (state.stage === 'GAME_OVER') {
      setConfirmingConcede(false);
      setConfirmingNavAction(null);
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

  // Honest play timing + cost validation helper for activePlacementCard
  const evaluateHandPlacement = useCallback(
    (card: CardDefinition, row: BoardRow, slotIndex: number): { legal: boolean; reason: string | null } => {
      if (state.stage !== 'ACTIVE') {
        return { legal: false, reason: 'Match is not in an active turn.' };
      }
      if (state.pendingPrompt !== null) {
        return { legal: false, reason: 'Resolve the pending prompt first.' };
      }

      const isReply = state.replyChain.active;
      const isNormalTiming =
        !isReply &&
        state.activePlayer === viewerSeat &&
        (state.phase === 'G' ||
          state.phase === 'R' ||
          (state.phase === 'C' && isCardCombatPlayable(card)));

      if (!isNormalTiming) {
        if (!isReply) {
          return {
            legal: false,
            reason: isCardRepliable(card)
              ? `Can only be played during your Group (G) or Regroup (R) phase, or during a Reply Window.`
              : `Can only be played during your Group (G) or Regroup (R) phase.`,
          };
        }
        if (state.priorityPlayer !== viewerSeat) {
          return { legal: false, reason: 'Waiting on opponent priority.' };
        }
        if (viewerPlayer.replyLockedForChain) {
          return { legal: false, reason: 'Locked out from further Replies in this chain.' };
        }
        if (!isCardRepliable(card)) {
          return { legal: false, reason: 'Not a Repliable (Re) card.' };
        }
      }

      const effSpd = getEffectiveSpdInState(state, card, viewerSeat);
      const spdCheck = canReplyWithSpeed(state, effSpd);
      if (!spdCheck.legal) {
        return {
          legal: false,
          reason: spdCheck.reason ?? `Requires SPD >= ${state.replyChain.speedFloor} (card has SPD ${effSpd}).`,
        };
      }

      const rowCap = getRowSlotCapacity(state, viewerPlayer, row);
      const cardIgnoresLimit = !asPurityToken && doesCardIgnoreSlotLimit(card, row);
      const rowAllowed = asPurityToken ? row === 'front' : isRowAllowedForCard(card, row);
      if (!rowAllowed) {
        return {
          legal: false,
          reason: `Must be played into a ${asPurityToken ? 'Front' : card.region} slot.`,
        };
      }
      const slotPartitionValid = cardIgnoresLimit
        ? slotIndex >= rowCap
        : slotIndex >= 0 && slotIndex < rowCap;
      if (!slotPartitionValid) {
        return { legal: false, reason: 'Invalid slot partition.' };
      }
      if (isSlotLocked(state, viewerSeat, row, slotIndex)) {
        return { legal: false, reason: 'Target slot is locked.' };
      }

      return validateCardPlay(card, viewerPlayer, row, slotIndex, {
        bypassCostChecks: false,
        fromHand: true,
        state,
        useAlternateCost,
        asPurityToken,
      });
    },
    [state, viewerSeat, viewerPlayer, useAlternateCost, asPurityToken]
  );

  // Summary of whether the currently selected hand card can be placed anywhere right now (and if not, why)
  const selectedHandPlayDiagnostic = useMemo(() => {
    if (!activePlacementCard || isObserver) return null;
    let firstReason: string | null = null;
    let anyLegal = false;
    for (const row of ['front', 'back'] as BoardRow[]) {
      const rowCap = getRowSlotCapacity(state, viewerPlayer, row);
      const ignoresLimit = !asPurityToken && doesCardIgnoreSlotLimit(activePlacementCard, row);
      if (ignoresLimit) {
        const rawSlots = row === 'front' ? viewerPlayer.frontSlots : viewerPlayer.backSlots;
        const targetIdx = Math.max(rawSlots.length, rowCap);
        const res = evaluateHandPlacement(activePlacementCard, row, targetIdx);
        if (res.legal) {
          anyLegal = true;
          break;
        }
        if (!firstReason && res.reason) firstReason = res.reason;
      } else {
        const rawSlots = row === 'front' ? viewerPlayer.frontSlots : viewerPlayer.backSlots;
        let checkedOpen = false;
        for (let i = 0; i < rowCap; i++) {
          if ((rawSlots[i] ?? null) !== null) continue;
          checkedOpen = true;
          const res = evaluateHandPlacement(activePlacementCard, row, i);
          if (res.legal) {
            anyLegal = true;
            break;
          }
          if (!firstReason && res.reason && res.reason !== 'Invalid slot partition.') {
            firstReason = res.reason;
          }
        }
        if (anyLegal) break;
        if (!checkedOpen && isRowAllowedForCard(activePlacementCard, row) && !firstReason) {
          firstReason = `No open ${row === 'front' ? 'Front' : 'Back'} slots available.`;
        }
      }
    }
    return { anyLegal, blockReason: anyLegal ? null : firstReason };
  }, [activePlacementCard, isObserver, state, viewerPlayer, asPurityToken, evaluateHandPlacement]);

  const clearSelections = useCallback(() => {
    setSelectedHandIndex(null);
    setPlayFutureSide(false);
    setUseAlternateCost(false);
    setAsPurityToken(false);
    setAttachMpOnPlayCount(0);
    setSelectedBoardInstId(null);
    setInspectedZoneCard(null);
    setInspectedHandSlot(null);
    setAttackingInstId(null);
    setSmartPhaseTracker(null);
    setBatchCrowdQueue(null);
    setHoveredAttackTargetId(null);
    setHoveredDirectOpponentHp(false);
  }, []);

  const openInspector = () => {
    setDrawerOpen(true);
    setDrawerTab('inspector');
  };

  const handleTogglePromptCandidateId = useCallback(
    (candId: string) => {
      if (!promptTargetIdx) return;
      if (promptTargetIdx.isSingleImmediate) {
        dispatch({
          type: 'RESOLVE_EFFECT_PROMPT',
          player: promptTargetIdx.prompt.player,
          selectedTargetIds: [candId],
        });
        return;
      }
      setSelectedPromptIds((prev) => {
        if (prev.includes(candId)) {
          return prev.filter((id) => id !== candId);
        }
        if (prev.length >= promptTargetIdx.maxTargets) {
          return prev;
        }
        return [...prev, candId];
      });
    },
    [promptTargetIdx, dispatch]
  );

  // Determine whether an active prompt or locked-in Pay mode is cancellable via Esc / right-click
  const isViewerPayLockedIn =
    !isObserver && Boolean(viewerPlayer.activePayDiscount?.lockedIn);

  const canCancelActiveCostPrompt = useMemo(() => {
    if (isObserver || !state.pendingPrompt || state.pendingPrompt.player !== viewerSeat) {
      return false;
    }
    if (state.pendingPrompt.canCancel) {
      return true;
    }
    if (state.pendingPrompt.kind !== 'CHOOSE_COST_CARDS') return false;
    const hasCnCandidates = state.pendingPrompt.candidates.some(
      (c) => c.id.startsWith('cn-hand:') || c.id.startsWith('cn-setaside:')
    );
    const cont = state.pendingPrompt.continuation;
    return (
      hasCnCandidates ||
      cont.kind === 'PLAY_FROM_HAND_DISCARD' ||
      cont.kind === 'PLAY_FROM_HAND_OBLITERATE' ||
      cont.kind === 'PLAY_FROM_HAND_BURY' ||
      cont.kind === 'PLAY_FROM_HAND_ABSORB' ||
      cont.kind === 'PLAY_FROM_HAND_MP' ||
      cont.kind === 'PLAY_FROM_HAND_CN' ||
      cont.kind === 'PLAY_FROM_HAND_POWER' ||
      cont.kind === 'COMMIT_STACK_PLAY_COST' ||
      cont.kind === 'KINGDOM_E_DISCARD_LEVEL' ||
      cont.kind === 'SORCERERS_GR_3MP_DRAW' ||
      cont.kind === 'ATTACH_MP_BATCH'
    );
  }, [isObserver, state.pendingPrompt, viewerSeat]);

  const handleUniversalCancel = useCallback((): boolean => {
    if (smartPhaseTracker) {
      setSmartPhaseTracker(null);
      return true;
    }
    if (batchCrowdQueue) {
      setBatchCrowdQueue(null);
      return true;
    }
    if (confirmingConcede) {
      setConfirmingConcede(false);
      return true;
    }
    if (confirmingNavAction) {
      setConfirmingNavAction(null);
      return true;
    }
    if (canCancelActiveCostPrompt) {
      dispatch({ type: 'CANCEL_PROMPT', player: viewerSeat });
      return true;
    }
    if (effectiveAttackingInstId) {
      setAttackingInstId(null);
      return true;
    }
    if (validSelectedHandIndex !== null) {
      setSelectedHandIndex(null);
      setPlayFutureSide(false);
      setUseAlternateCost(false);
      setAsPurityToken(false);
      setAttachMpOnPlayCount(0);
      return true;
    }
    if (selectedPromptIds.length > 0) {
      setSelectedPromptIds([]);
      return true;
    }
    if (isViewerPayLockedIn && !state.pendingPrompt) {
      dispatch({ type: 'CANCEL_PAY', player: viewerSeat });
      return true;
    }
    return false;
  }, [
    confirmingConcede,
    confirmingNavAction,
    canCancelActiveCostPrompt,
    dispatch,
    viewerSeat,
    effectiveAttackingInstId,
    validSelectedHandIndex,
    selectedPromptIds.length,
    smartPhaseTracker,
    batchCrowdQueue,
    isViewerPayLockedIn,
    state.pendingPrompt,
  ]);

  const handleToggleReplyPhaseLock = useCallback((phase: TurnPhase) => {
    setReplyPhaseLocks((prev) => {
      const next = toggleReplyPhaseLock(prev, phase);
      saveReplyPhaseLocks(next);
      return next;
    });
  }, []);

  const handleResetReplyPhaseLocks = useCallback(() => {
    const defaults = createDefaultReplyPhaseLocks();
    saveReplyPhaseLocks(defaults);
    setReplyPhaseLocks(defaults);
  }, []);

  const anyReplyPhaseMuted = useMemo(
    () => hasAnyMutedReplyPhase(replyPhaseLocks),
    [replyPhaseLocks]
  );

  // Special Priority B: Auto-pass Reply Window when current phase is muted in Reply Locks
  useEffect(() => {
    if (
      !shouldAutoPassMutedReplyPhase({
        state,
        viewerSeat,
        isObserver,
        locks: replyPhaseLocks,
        holdPriority: Boolean(holdPriority),
        fullControl,
      })
    ) {
      return;
    }
    const guardKey = makeReplyAutoPassGuardKey(state, viewerSeat);
    if (lastAutoPassedReplyKeyRef.current === guardKey) return;

    const timer = window.setTimeout(() => {
      if (lastAutoPassedReplyKeyRef.current === guardKey) return;
      lastAutoPassedReplyKeyRef.current = guardKey;
      dispatch({ type: 'PASS_PRIORITY', player: viewerSeat });
    }, 120);

    return () => window.clearTimeout(timer);
  }, [state, viewerSeat, isObserver, replyPhaseLocks, holdPriority, fullControl, dispatch]);

  // Smart Phase Auto-Advance ("→ Combat" & "Pass Turn") reactive stepper
  useEffect(() => {
    if (!smartPhaseTracker) return;
    const step = computeSmartPhaseAdvanceStep(state, smartPhaseTracker, isObserver);
    if (step === 'STOP') {
      setSmartPhaseTracker(null);
      return;
    }
    if (lastSmartPhaseStepSeqRef.current === state.nextEventSeq) return;

    const timer = window.setTimeout(() => {
      if (lastSmartPhaseStepSeqRef.current === state.nextEventSeq) return;
      lastSmartPhaseStepSeqRef.current = state.nextEventSeq;
      setAttackingInstId(null);
      dispatch({ type: 'ADVANCE_PHASE' });
    }, 130);

    return () => window.clearTimeout(timer);
  }, [state, smartPhaseTracker, isObserver, dispatch]);

  // Batch Arena Crowd Tap reactive stepper
  useEffect(() => {
    if (!batchCrowdQueue) return;
    if (
      isObserver ||
      state.stage !== 'ACTIVE' ||
      state.pendingPrompt !== null ||
      batchCrowdQueue.remainingIds.length === 0
    ) {
      setBatchCrowdQueue(null);
      return;
    }

    const nextReadyId = batchCrowdQueue.remainingIds.find((instId) => {
      const found = findBoardInstance(state, instId);
      return Boolean(
        found &&
          found.playerId === viewerSeat &&
          canExhaustCrowdMemberNow(state, viewerSeat, found.instance)
      );
    });
    if (!nextReadyId) {
      setBatchCrowdQueue(null);
      return;
    }
    if (lastBatchCrowdSeqRef.current === state.nextEventSeq) return;

    const timer = window.setTimeout(() => {
      if (lastBatchCrowdSeqRef.current === state.nextEventSeq) return;
      lastBatchCrowdSeqRef.current = state.nextEventSeq;
      setBatchCrowdQueue((prev) =>
        prev
          ? {
              ...prev,
              remainingIds: prev.remainingIds.filter((id) => id !== nextReadyId),
            }
          : null
      );
      dispatch({
        type: 'EXHAUST_CROWD_MEMBER',
        player: viewerSeat,
        instanceId: nextReadyId,
        resource: batchCrowdQueue.resource,
      });
    }, 85);

    return () => window.clearTimeout(timer);
  }, [state, batchCrowdQueue, isObserver, viewerSeat, dispatch]);

  // Drag-and-Drop handlers
  const handleHandDragStart = useCallback(
    (_pid: PlayerId, idx: number) => {
      dragDropCommittedRef.current = false;
      dragStartedUnselectedHandRef.current = validSelectedHandIndex !== idx;
      setIsDraggingAction(true);
      setAttackingInstId(null);
      setSelectedBoardInstId(null);
      setInspectedZoneCard(null);
      setInspectedHandSlot(null);
      if (validSelectedHandIndex !== idx) {
        setPlayFutureSide(false);
        setUseAlternateCost(false);
        setAsPurityToken(false);
        setAttachMpOnPlayCount(0);
        setSelectedHandIndex(idx);
      }
    },
    [validSelectedHandIndex]
  );

  const handleHandDragEnd = useCallback(() => {
    setIsDraggingAction(false);
    setIsDragOverNonSlotRow(null);
    if (!dragDropCommittedRef.current && dragStartedUnselectedHandRef.current) {
      setSelectedHandIndex(null);
      setPlayFutureSide(false);
      setUseAlternateCost(false);
      setAsPurityToken(false);
      setAttachMpOnPlayCount(0);
    }
    dragStartedUnselectedHandRef.current = false;
  }, []);

  const handleAttackerDragStart = useCallback(
    (instId: string) => {
      dragDropCommittedRef.current = false;
      dragStartedUnselectedAttackRef.current = effectiveAttackingInstId !== instId;
      setIsDraggingAction(true);
      setSelectedHandIndex(null);
      setPlayFutureSide(false);
      setAttackingInstId(instId);
    },
    [effectiveAttackingInstId]
  );

  const handleAttackerDragEnd = useCallback(() => {
    setIsDraggingAction(false);
    setIsDragOverDirectHp(false);
    setHoveredAttackTargetId(null);
    setHoveredDirectOpponentHp(false);
    if (!dragDropCommittedRef.current && dragStartedUnselectedAttackRef.current) {
      setAttackingInstId(null);
    }
    dragStartedUnselectedAttackRef.current = false;
  }, []);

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

  const { sfxMuted, toggleSfxMuted, priorityFlashKind } = useMatchPriorityAlerts({
    enabled: !isObserver && state.stage !== 'GAME_OVER' && state.stage !== 'PRE_GAME',
    isViewerTurn,
    isViewerReplyWindow,
    isViewerPrompt,
    isViewerMulligan,
    isViewerGsUse,
    turnNumber: state.turnNumber,
  });

  // Keyboard ergonomics:
  // - Esc cancels active selection/attack/cost prompt
  // - P toggles Bot Pause/Resume (Bot-vs-Bot & Solo vs. Bot)
  // - . (Period) steps 1 bot action while paused
  // - Space toggles Pause/Resume in Bot-vs-Bot, or triggers Pass Reply / Pass GS / Advance Phase in human play
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tgt = e.target as HTMLElement | null;
      if (
        tgt &&
        (tgt.tagName === 'INPUT' ||
          tgt.tagName === 'TEXTAREA' ||
          tgt.tagName === 'SELECT' ||
          tgt.isContentEditable)
      ) {
        return;
      }

      if (e.key === 'Escape') {
        if (handleUniversalCancel()) {
          e.preventDefault();
        }
        return;
      }

      if ((e.key === 'p' || e.key === 'P') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (onToggleBotPause && state.stage !== 'GAME_OVER') {
          e.preventDefault();
          onToggleBotPause();
        }
        return;
      }

      if (e.key === '.' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (botPaused && onStepBot && state.stage !== 'GAME_OVER') {
          e.preventDefault();
          onStepBot();
        }
        return;
      }

      if (e.code === 'Space' && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // Never hijack Space if a button or link currently holds keyboard focus
        if (tgt && (tgt.tagName === 'BUTTON' || tgt.tagName === 'A')) {
          return;
        }
        if (isBotVsBot && onToggleBotPause && state.stage !== 'GAME_OVER') {
          e.preventDefault();
          onToggleBotPause();
          return;
        }
        if (isObserver || state.pendingPrompt !== null) return;
        if (isViewerReplyWindow) {
          e.preventDefault();
          dispatch({ type: 'PASS_PRIORITY', player: viewerSeat });
          return;
        }
        if (isViewerGsUse) {
          e.preventDefault();
          dispatch({ type: 'PASS_GS_USE', player: viewerSeat });
          return;
        }
        if (isViewerTurn && !state.replyChain.active) {
          e.preventDefault();
          setAttackingInstId(null);
          dispatch({ type: 'ADVANCE_PHASE' });
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleUniversalCancel,
    onToggleBotPause,
    botPaused,
    onStepBot,
    state.stage,
    state.pendingPrompt,
    state.replyChain.active,
    isBotVsBot,
    isObserver,
    isViewerReplyWindow,
    isViewerGsUse,
    isViewerTurn,
    dispatch,
    viewerSeat,
  ]);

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
      existing.card.faction === 'Sorcerers' &&
      existing.attachedMp.length === 0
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
      const check = evaluateHandPlacement(activePlacementCard, row, slotIndex);
      if (!check.legal) return;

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

    // 4. Inspect clicked board card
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

  // Surfaced READY Faction Rules for viewerSeat (never hidden inside a collapsed accordion!)
  const readyViewerFactionRules = useMemo(() => {
    if (isObserver || state.stage !== 'ACTIVE' || state.pendingPrompt !== null) return [];
    return getPlayerFactionEffects(state, viewerSeat).filter(
      (e) => e.status === 'READY' && Boolean(e.actionRuleId)
    );
  }, [isObserver, state, viewerSeat]);

  // "What Just Happened?" Last Action Spotlight
  const lastActionSpotlight = useMemo(
    () => resolveLastActionSpotlight(state, cardCatalog),
    [state, cardCatalog]
  );

  // Active Reply Chain top item spotlight (highlighted target on board + card preview)
  const topReplyStackItem =
    state.replyChain.active && state.replyChain.items.length > 0
      ? state.replyChain.items[state.replyChain.items.length - 1]
      : null;

  const topReplyPreviewCard: CardDefinition | null = useMemo(() => {
    if (!topReplyStackItem) return null;
    if (topReplyStackItem.kind === 'PLAY_CARD') return topReplyStackItem.card;
    if (topReplyStackItem.kind === 'ACTIVATE_CARD_EFFECT') return topReplyStackItem.sourceCard;
    if (topReplyStackItem.kind === 'DECLARE_ATTACK') {
      return findBoardInstance(state, topReplyStackItem.attackerInstanceId)?.instance.card ?? null;
    }
    return null;
  }, [topReplyStackItem, state]);

  const stackSpotlightBoardIds = useMemo(() => {
    const ids = new Set<string>();
    if (!topReplyStackItem) return ids;
    if (
      topReplyStackItem.kind === 'DECLARE_ATTACK' ||
      topReplyStackItem.kind === 'FINALIZE_BATTLE'
    ) {
      ids.add(topReplyStackItem.attackerInstanceId);
      if (topReplyStackItem.targetInstanceId) ids.add(topReplyStackItem.targetInstanceId);
    } else if (
      topReplyStackItem.kind === 'ACTIVATE_CARD_EFFECT' &&
      topReplyStackItem.sourceInstanceId
    ) {
      ids.add(topReplyStackItem.sourceInstanceId);
    }
    return ids;
  }, [topReplyStackItem]);

  // Map pending PLAY_CARD items on the Reply Chain to their target board slot (`${actor}:${row}:${slotIndex}`)
  const pendingIncomingPlaysBySlotKey = useMemo(() => {
    const map = new Map<
      string,
      { stackItemId: string; card: CardDefinition; spd: number; actor: PlayerId; row: BoardRow; slotIndex: number }
    >();
    if (!state.replyChain.active) return map;
    for (const item of state.replyChain.items) {
      if (item.kind === 'PLAY_CARD') {
        map.set(`${item.actor}:${item.targetRow}:${item.targetSlotIndex}`, {
          stackItemId: item.id,
          card: item.card,
          spd: item.spd,
          actor: item.actor,
          row: item.targetRow,
          slotIndex: item.targetSlotIndex,
        });
      }
    }
    return map;
  }, [state.replyChain.active, state.replyChain.items]);

  // SVG Curved Battlefield Tethers (Attack Aim, Active Floor Stack Attacks/Plays, Triggered Effects, Recent Clash, Shelter Links)
  const activeBattlefieldTethers: BattlefieldTetherSpec[] = useMemo(() => {
    const list: BattlefieldTetherSpec[] = [];

    // 1. Live Attacker -> Hovered Legal Enemy Card or Opponent HP Pill
    if (effectiveAttackingInstId) {
      if (hoveredAttackTargetId) {
        list.push({
          id: `aim-${effectiveAttackingInstId}-${hoveredAttackTargetId}`,
          fromSelector: `[data-board-inst-id="${effectiveAttackingInstId}"]`,
          toSelector: `[data-board-inst-id="${hoveredAttackTargetId}"]`,
          tone: 'attack-aim',
          label: 'Attack',
        });
      } else if (hoveredDirectOpponentHp || isDragOverDirectHp) {
        list.push({
          id: `aim-direct-${effectiveAttackingInstId}-${oppSeat}`,
          fromSelector: `[data-board-inst-id="${effectiveAttackingInstId}"]`,
          toSelector: `[data-player-hp="${oppSeat}"]`,
          tone: 'attack-aim',
          label: 'Direct Attack',
        });
      }
    }

    // 2. Active Reply Chain Stack Attacks & Pending Card Plays
    if (state.replyChain.active) {
      for (let i = 0; i < state.replyChain.items.length; i++) {
        const item = state.replyChain.items[i];
        const isTop = i === state.replyChain.items.length - 1;
        if (item.kind === 'DECLARE_ATTACK' || item.kind === 'FINALIZE_BATTLE') {
          list.push({
            id: `stack-atk-${item.id}`,
            fromSelector: `[data-board-inst-id="${item.attackerInstanceId}"]`,
            toSelector: item.targetInstanceId
              ? `[data-board-inst-id="${item.targetInstanceId}"]`
              : `[data-player-hp="${item.targetPlayer}"]`,
            tone: 'stack-attack',
            label: isTop ? `SPD ${item.kind === 'DECLARE_ATTACK' ? item.spd : 'Clash'}` : undefined,
          });
        } else if (item.kind === 'PLAY_CARD') {
          list.push({
            id: `stack-play-${item.id}`,
            fromSelector: `[data-reply-stack-item-id="${item.id}"]`,
            toSelector: `[data-pending-play-id="${item.id}"]`,
            tone: 'stack-play',
            label: isTop ? `SPD ${item.spd}` : undefined,
          });
        }
      }
    }

    // 3. Transient Effect Trigger Tethers (Source Card -> Affected Target Card(s))
    for (const trig of Object.values(triggeredInstances)) {
      for (let i = 0; i < trig.targetInstanceIds.length; i++) {
        const tgtId = trig.targetInstanceIds[i];
        list.push({
          id: `trig-${trig.instanceId}-${tgtId}`,
          fromSelector: `[data-board-inst-id="${trig.instanceId}"]`,
          toSelector: `[data-board-inst-id="${tgtId}"]`,
          tone: 'effect-trigger',
          label: i === 0 ? trig.label : undefined,
        });
      }
    }

    // 4. Recent Resolved Attack Clash Flash (750ms)
    if (recentClashTether && !state.replyChain.active) {
      list.push({
        id: recentClashTether.id,
        fromSelector: `[data-board-inst-id="${recentClashTether.attackerId}"]`,
        toSelector: recentClashTether.targetId
          ? `[data-board-inst-id="${recentClashTether.targetId}"]`
          : `[data-player-hp="${recentClashTether.targetPlayer}"]`,
        tone: 'recent-clash',
      });
    }

    // 5. Hovered Shelter Building -> Sheltered Minions
    if (hoveredShelterGroupIds && hoveredShelterGroupIds.length >= 2) {
      const providerId = hoveredShelterGroupIds[0];
      for (let i = 1; i < hoveredShelterGroupIds.length; i++) {
        const childId = hoveredShelterGroupIds[i];
        list.push({
          id: `shelter-${providerId}-${childId}`,
          fromSelector: `[data-board-inst-id="${providerId}"]`,
          toSelector: `[data-board-inst-id="${childId}"]`,
          tone: 'shelter',
          label: i === 1 ? 'Shelter' : undefined,
        });
      }
    }

    return list;
  }, [
    effectiveAttackingInstId,
    hoveredAttackTargetId,
    hoveredDirectOpponentHp,
    isDragOverDirectHp,
    oppSeat,
    state.replyChain.active,
    state.replyChain.items,
    triggeredInstances,
    recentClashTether,
    hoveredShelterGroupIds,
  ]);

  // Action log grouping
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

  const directAttackCheck = effectiveAttackingInstId
    ? getAttackLegality(state, viewerSeat, effectiveAttackingInstId, oppSeat, null)
    : null;

  // Hand prompt candidates per seat
  const viewerHandPromptMap = useMemo(() => {
    if (!promptTargetIdx) return null;
    const map = new Map<number, PromptCandidate>();
    viewerPlayer.hand.forEach((_, idx) => {
      const hit = promptTargetIdx.byHandSlotKey.get(makeHandSlotPromptKey(viewerSeat, idx));
      if (hit) map.set(idx, hit);
    });
    return map.size > 0 ? map : null;
  }, [promptTargetIdx, viewerPlayer.hand, viewerSeat]);

  const oppHandPromptMap = useMemo(() => {
    if (!promptTargetIdx) return null;
    const map = new Map<number, PromptCandidate>();
    oppPlayer.hand.forEach((_, idx) => {
      const hit = promptTargetIdx.byHandSlotKey.get(makeHandSlotPromptKey(oppSeat, idx));
      if (hit) map.set(idx, hit);
    });
    return map.size > 0 ? map : null;
  }, [promptTargetIdx, oppPlayer.hand, oppSeat]);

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

  const renderPlayerFloatingPulses = (pid: PlayerId) => {
    const pulse = playerPulses[pid];
    if (!pulse || pulse.badges.length === 0) return null;
    return (
      <span aria-hidden="true" className="inline-flex items-center gap-1">
        {pulse.badges.map((b, i) => (
          <span
            key={`${b.text}-${i}`}
            className={`animate-remnants-float-badge rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold leading-none ${
              b.tone === 'damage'
                ? 'border-[#FCA5A5] bg-[#DC2626] text-white'
                : b.tone === 'heal'
                  ? 'border-[#86EFAC] bg-[#15803D] text-white'
                  : 'border-[#FDE68A] bg-[#B45309] text-white'
            }`}
          >
            {b.text}
          </span>
        ))}
      </span>
    );
  };

  // Helper: render compact faction loyalty (including dynamically unlocked L0!) & resource chips for either seat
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

    const activeFactions = getActiveFactionsForPlayer(p, state);
    const orderedTierFactions: Array<{
      faction: NonZalFactionId;
      declared: number;
      effective: number;
    }> = [];
    const seenPositive = new Set<NonZalFactionId>();
    for (const f of p.leadingLoyaltyOrder) {
      const eff = getEffectiveFactionTier(p, f, state) ?? 0;
      const decl = p.loyalty[f] ?? 0;
      if (decl > 0 || eff > 0) {
        orderedTierFactions.push({ faction: f, declared: decl, effective: eff });
        seenPositive.add(f);
      }
    }
    for (const entry of activeFactions) {
      const eff = getEffectiveFactionTier(p, entry.faction, state);
      if (eff !== null && eff > 0 && !seenPositive.has(entry.faction)) {
        orderedTierFactions.push({
          faction: entry.faction,
          declared: p.loyalty[entry.faction] ?? 0,
          effective: eff,
        });
        seenPositive.add(entry.faction);
      }
    }

    const activeL0Factions = activeFactions
      .map((entry) => entry.faction)
      .filter((f) => !seenPositive.has(f) && getEffectiveFactionTier(p, f, state) === 0);

    const hasZalActive =
      Boolean(p.usesZal) ||
      p.frontSlots.some((inst) => inst && inst.card.faction === 'Zal') ||
      p.backSlots.some((inst) => inst && inst.card.faction === 'Zal') ||
      p.hand.some((c) => !isHiddenCard(c) && c.faction === 'Zal') ||
      p.discard.some((c) => !isHiddenCard(c) && c.faction === 'Zal') ||
      p.oblivion.some((c) => !isHiddenCard(c) && c.faction === 'Zal');

    const collapseAllL0 =
      Boolean(p.allFactionsL0) && !p.suppressAllLr0AndGrantedRules && activeL0Factions.length >= 4;

    return (
      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
        {orderedTierFactions.length > 0 ? (
          orderedTierFactions.map(({ faction: f, declared, effective }) => (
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
                {f}{' '}
                {declared > 0 && effective !== declared
                  ? `L${declared}→L${effective}`
                  : `L${effective}`}
              </span>
            </span>
          ))
        ) : loyaltyInfo.declaredFactions.length === 0 ? (
          <span className="rounded border border-[#E2E8F0]/50 bg-[#0F172A]/85 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#F8FAFC]">
            Mono-Zal
          </span>
        ) : null}

        {orderedTierFactions.length > 0 && hasZalActive && (
          <span className="rounded border border-[#E2E8F0]/45 bg-[#0F172A]/80 px-1.5 py-0.5 font-mono text-[10px] text-[#F8FAFC]">
            Zal
          </span>
        )}

        {collapseAllL0 ? (
          <span
            title={`All L0 Faction Rules Active: ${activeL0Factions.join(', ')}`}
            className="inline-flex items-center gap-1 rounded border border-dashed border-[#38BDF8]/65 bg-[#0C4A6E]/35 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#BAE6FD]"
          >
            <Sparkles className="h-2.5 w-2.5 text-[#38BDF8]" aria-hidden="true" />
            <span>All Factions L0</span>
          </span>
        ) : (
          activeL0Factions.map((f) => {
            const l0Icon = getCardLoyaltyCrestUrl(f, 0);
            return (
              <span
                key={`${f}-l0`}
                title={`${f} L0 Faction Rules unlocked`}
                className="inline-flex items-center gap-1 rounded border border-dashed border-[#64748B]/80 bg-[#0F172A]/70 px-1.5 py-0.5 font-mono text-[10px] text-[#E2E8F0]"
              >
                {l0Icon ? (
                  <img
                    src={l0Icon}
                    alt=""
                    aria-hidden="true"
                    className="h-3 w-3 shrink-0 object-contain"
                  />
                ) : (
                  <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 rounded-xs shrink-0"
                    style={{ backgroundColor: FACTION_COLORS[f] ?? '#64748B' }}
                  />
                )}
                <span>{f} L0</span>
              </span>
            );
          })
        )}

        {hasFactionAccess(p, 'Kingdom', 0, undefined, state) && (
          <span className="inline-flex items-center gap-1 rounded border border-[#F59E0B]/55 bg-[#451A03]/50 px-2 py-0.5 font-mono tabular-nums text-[10px] font-bold text-[#FEF3C7]">
            <span>LV {p.resources.kingdomLv}</span>
            {p.activePayDiscount && (
              <span className="rounded bg-[#065F46] px-1 py-px text-[9px] font-semibold text-[#6EE7B7]">
                Pay -{p.activePayDiscount.amount}
              </span>
            )}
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
          <span className="rounded border border-[#EA580C]/60 bg-[#7C2D12]/35 px-1.5 py-0.5 font-mono tabular-nums text-[10px] text-[#FFEDD5]">
            Cheers:{p.resources.arenaCheers} · Boos:{p.resources.arenaBoos} · Cap:{topology.arenaFrontCap ?? 1}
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
          <span className="inline-flex items-center gap-1 flex-wrap">
            {pid === viewerSeat &&
            !isObserver &&
            promptTargetIdx &&
            p.chroniteSetAsideCards.some((_, sIdx) =>
              promptTargetIdx.bySetAsideSlotKey.has(makeSetAsideSlotPromptKey(pid, sIdx))
            ) ? (
              p.chroniteSetAsideCards.map((sc, sIdx) => {
                const cand = promptTargetIdx.bySetAsideSlotKey.get(
                  makeSetAsideSlotPromptKey(pid, sIdx)
                );
                if (!cand) return null;
                const picked = selectedPromptIds.includes(cand.id);
                return (
                  <button
                    key={`sa-pick-${sIdx}`}
                    type="button"
                    onClick={() => handleTogglePromptCandidateId(cand.id)}
                    className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono text-[10px] font-semibold transition-colors cursor-pointer ${
                      picked
                        ? 'border-[#F59E0B] bg-[#D97706] text-[#0F172A] ring-1 ring-[#FDE68A]'
                        : 'border-[#C084FC] bg-[#3B0764]/75 text-[#F3E8FF] hover:border-[#E9D5FF]'
                    }`}
                  >
                    <span>
                      {picked ? '✓ ' : ''}Set-Aside CN #{sIdx + 1}
                      {!isHiddenCard(sc) ? ` (${sc.name})` : ''}
                    </span>
                  </button>
                );
              })
            ) : (
              <button
                type="button"
                onClick={() => openZoneDrawer(pid, 'setAside')}
                className="rounded border border-[#C084FC]/60 bg-[#3B0764]/35 px-1.5 py-0.5 font-mono text-[10px] text-[#E9D5FF] hover:border-[#E9D5FF] cursor-pointer"
              >
                Set-Aside: {p.chroniteSetAsideCards.length} CN
              </button>
            )}
          </span>
        )}

        {pid === viewerSeat && !isObserver && (
          <span className="font-mono text-[10px] text-[#94A3B8]">
            Limit {getEndPhaseHandLimit(p, state)}
          </span>
        )}

        {p.extraDiscardCostUntilStartOf && (
          <span className="rounded border border-[#F43F5E]/50 bg-[#4C0519]/40 px-1.5 py-0.5 font-mono text-[10px] text-[#FDA4AF]">
            Subjugated (+1 Discard)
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

  const getBoardInstancePromptVisual = (inst: BoardCardInstance): PromptTargetVisualState | null => {
    if (!promptTargetIdx) return null;
    const matching = promptTargetIdx.prompt.candidates.filter(
      (c) => c.ref.kind === 'BOARD_CARD' && c.ref.instanceId === inst.instanceId
    );
    if (matching.length === 0) return null;
    const selectedCount = matching.filter((c) => selectedPromptIds.includes(c.id)).length;
    return {
      eligible: true,
      selectedCount,
      totalCharges: matching.length,
      isCost: promptTargetIdx.isCostPrompt,
    };
  };

  const getEmptySlotPromptVisual = (
    owner: PlayerId,
    row: BoardRow,
    slotIndex: number
  ): PromptTargetVisualState | null => {
    if (!promptTargetIdx) return null;
    const cand = promptTargetIdx.byBoardSlotKey.get(makeBoardSlotPromptKey(owner, row, slotIndex));
    if (!cand) return null;
    return {
      eligible: true,
      selectedCount: selectedPromptIds.includes(cand.id) ? 1 : 0,
      totalCharges: 1,
      isCost: promptTargetIdx.isCostPrompt,
    };
  };

  // Helper: render a single board half (opponent mirrored outside-in, viewer outside-in)
  const renderBoardSide = (pid: PlayerId, isOpponentSide: boolean) => {
    const allowInteract = !isOpponentSide && !isObserver;
    const p = state.players[pid];
    const effectiveLoyalty = getEffectiveLoyaltyAllocation(p);
    const topology = getBoardTopology(effectiveLoyalty, { state, player: p });
    const frontCap = getRowSlotCapacity(state, p, 'front');
    const backCap = getRowSlotCapacity(state, p, 'back');

    const activeArenaFrontCount =
      topology.arenaFrontCap !== null
        ? p.frontSlots.filter(
            (s) =>
              s !== null &&
              !isBoardCardInactive(s) &&
              instHasFaction(s, 'Arena') &&
              !doesInstanceIgnoreSlotLimit(s, 'front')
          ).length
        : null;

    const buildRowMeta = (
      row: BoardRow,
      label: string,
      rowCap: number,
      rawSlots: Array<BoardCardInstance | null>
    ) => {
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
        evaluateHandPlacement(activePlacementCard, row, overflowTargetIdx).legal;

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
      const nonSlotIncomingPlays = Array.from(pendingIncomingPlaysBySlotKey.values()).filter(
        (it) => it.actor === pid && it.row === meta.row && it.slotIndex >= meta.rowCap
      );
      if (
        meta.overflowEntries.length === 0 &&
        !meta.canPlayToNonSlotZone &&
        nonSlotIncomingPlays.length === 0
      ) {
        return null;
      }
      const allCrowdTokens =
        meta.overflowEntries.length > 0 &&
        meta.overflowEntries.every(({ inst }) => inst.card.faceState === 'CROWD_MEMBER');
      const readyCrowdIds = allowInteract
        ? meta.overflowEntries
            .filter(
              ({ inst }) =>
                inst.card.faceState === 'CROWD_MEMBER' &&
                canExhaustCrowdMemberNow(state, pid, inst)
            )
            .map(({ inst }) => inst.instanceId)
        : [];

      return (
        <div
          key={`${pid}-${meta.row}-nonslot`}
          aria-label={`${getDisplayName(pid)} ${meta.label} Non-Slot Tray`}
          onDragOver={
            meta.canPlayToNonSlotZone
              ? (e) => {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (isDragOverNonSlotRow !== meta.row) setIsDragOverNonSlotRow(meta.row);
                }
              : undefined
          }
          onDragLeave={
            meta.canPlayToNonSlotZone
              ? () => {
                  setIsDragOverNonSlotRow((cur) => (cur === meta.row ? null : cur));
                }
              : undefined
          }
          onDrop={
            meta.canPlayToNonSlotZone
              ? (e) => {
                  e.preventDefault();
                  setIsDragOverNonSlotRow(null);
                  dragDropCommittedRef.current = true;
                  handleSlotClick(pid, meta.row, meta.overflowTargetIdx, null);
                }
              : undefined
          }
          className={`rounded-md border px-2 py-1 space-y-1 transition-colors ${
            meta.canPlayToNonSlotZone && isDragOverNonSlotRow === meta.row
              ? 'border-[#4ADE80] bg-[#16A34A]/20 ring-2 ring-[#4ADE80]'
              : 'border-[#334155]/80 bg-[#0F172A]/60'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10px] font-mono uppercase tracking-wide text-[#94A3B8]">
            <span>
              {meta.label} Non-Slot{allCrowdTokens ? ' · Crowd' : ''}
            </span>
            <div className="flex items-center gap-1.5">
              {readyCrowdIds.length >= 2 && (
                <div className="inline-flex items-center gap-1 font-sans normal-case">
                  <button
                    type="button"
                    disabled={batchCrowdQueue !== null}
                    title={`Exhaust all ${readyCrowdIds.length} ready Crowd Members for +${readyCrowdIds.length} Cheers`}
                    onClick={() => {
                      lastBatchCrowdSeqRef.current = -1;
                      setBatchCrowdQueue({
                        resource: 'CHEER',
                        remainingIds: readyCrowdIds,
                      });
                    }}
                    className="rounded bg-[#EA580C] hover:bg-[#F97316] disabled:opacity-40 px-1.5 py-0.5 text-[10px] font-semibold text-white cursor-pointer whitespace-nowrap"
                  >
                    All +{readyCrowdIds.length} Cheers
                  </button>
                  <button
                    type="button"
                    disabled={batchCrowdQueue !== null}
                    title={`Exhaust all ${readyCrowdIds.length} ready Crowd Members for +${readyCrowdIds.length} Boos`}
                    onClick={() => {
                      lastBatchCrowdSeqRef.current = -1;
                      setBatchCrowdQueue({
                        resource: 'BOO',
                        remainingIds: readyCrowdIds,
                      });
                    }}
                    className="rounded border border-[#FB923C]/80 bg-[#7C2D12]/70 hover:bg-[#9A3412] disabled:opacity-40 px-1.5 py-0.5 text-[10px] font-semibold text-[#FFEDD5] cursor-pointer whitespace-nowrap"
                  >
                    All +{readyCrowdIds.length} Boos
                  </button>
                </div>
              )}
              <span className="tabular-nums">{meta.overflowEntries.length} active</span>
            </div>
          </div>
          <div
            className={`grid gap-1.5 ${
              allCrowdTokens ? 'grid-cols-2 sm:grid-cols-4 lg:grid-cols-6' : 'grid-cols-2 sm:grid-cols-5'
            }`}
          >
            {meta.overflowEntries.map(({ inst, slotIndex }) => {
              const isAttachMpTarget =
                allowInteract &&
                isAttachingHandMp &&
                inst.card.faction === 'Sorcerers' &&
                inst.attachedMp.length === 0;
              const promptVis = getBoardInstancePromptVisual(inst);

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
                  compactCrowd={inst.card.faceState === 'CROWD_MEMBER'}
                  interactive={allowInteract}
                  promptTarget={promptVis}
                  isStackSpotlightTarget={stackSpotlightBoardIds.has(inst.instanceId)}
                  visualPulse={boardPulses[inst.instanceId] ?? null}
                  triggerPulse={triggeredInstances[inst.instanceId] ?? null}
                  isShelterHighlighted={Boolean(hoveredShelterGroupIds?.includes(inst.instanceId))}
                  onHoverShelterRelation={setHoveredShelterGroupIds}
                  isDraggingAny={isDraggingAction}
                  onAttackerDragStart={allowInteract ? handleAttackerDragStart : undefined}
                  onAttackerDragEnd={allowInteract ? handleAttackerDragEnd : undefined}
                  onHoverAttackTarget={setHoveredAttackTargetId}
                  onDropAction={() => {
                    dragDropCommittedRef.current = true;
                    handleSlotClick(pid, meta.row, slotIndex, inst);
                  }}
                  onPromptTargetClick={
                    promptVis && promptTargetIdx
                      ? () => {
                          const nextId = findNextInstancePromptCandidateId(
                            promptTargetIdx.prompt.candidates,
                            inst.instanceId,
                            selectedPromptIds
                          );
                          if (nextId) handleTogglePromptCandidateId(nextId);
                        }
                      : undefined
                  }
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
            {nonSlotIncomingPlays.map((incoming) => (
              <BoardCardTile
                key={`incoming-${incoming.stackItemId}`}
                match={state}
                playerId={pid}
                row={meta.row}
                rowLabel={meta.label}
                slotIndex={incoming.slotIndex}
                inst={null}
                actingPlayerId={viewerSeat}
                attackingInstId={effectiveAttackingInstId}
                selectedBoardInstId={selectedBoardInstId}
                isPlaceableTarget={false}
                isAttachMpTarget={false}
                isNonSlot
                interactive={false}
                pendingIncomingPlay={incoming}
                onSlotClick={handleSlotClick}
                onActivateBoardAbility={handleActivateBoardAbility}
                onToggleAttackMode={handleToggleAttackMode}
                onOpenAttachMpPrompt={handleOpenAttachMpPrompt}
                onExhaustCrowdMember={handleExhaustCrowdMember}
                onReturnSidelinedToFront={handleReturnSidelinedToFront}
                onTransferMachinePower={handleTransferMachinePower}
              />
            ))}
            {meta.canPlayToNonSlotZone && (
              <button
                type="button"
                onClick={() => handleSlotClick(pid, meta.row, meta.overflowTargetIdx, null)}
                aria-label={`Play ${activePlacementCard?.name ?? 'card'} to ${meta.label} Non-Slot`}
                className="min-h-[68px] rounded-md border border-dashed border-[#16A34A] bg-[#16A34A]/14 hover:bg-[#16A34A]/24 p-2 text-left transition-colors flex flex-col justify-between cursor-pointer shadow-[0_0_10px_rgba(22,163,74,0.25)]"
              >
                <span className="font-mono text-[10px] text-[#86EFAC]">Non-Slot</span>
                <span className="text-xs font-semibold text-[#86EFAC]">+ Play Here</span>
              </button>
            )}
          </div>
        </div>
      );
    };

    const renderSlottedRow = (meta: ReturnType<typeof buildRowMeta>) => {
      const occupiedCount = meta.regularSlots.filter(Boolean).length;
      const hasAnySlotLock = meta.regularSlots.some((_, idx) =>
        isSlotLocked(state, pid, meta.row, idx)
      );
      const hasAnyGhost = meta.regularSlots.some(
        (_, idx) => Boolean(slotGhosts[`${pid}:${meta.row}:${idx}`])
      );
      const hasAnySlotPrompt = meta.regularSlots.some(
        (_, idx) => getEmptySlotPromptVisual(pid, meta.row, idx) !== null
      );
      const hasAnyPlaceable =
        allowInteract &&
        !meta.placementIgnoresLimit &&
        activePlacementCard !== null &&
        meta.regularSlots.some(
          (inst, idx) =>
            inst === null && evaluateHandPlacement(activePlacementCard, meta.row, idx).legal
        );

      const hasAnyIncomingPlay = meta.regularSlots.some((_, idx) =>
        pendingIncomingPlaysBySlotKey.has(`${pid}:${meta.row}:${idx}`)
      );

      const renderSlimEmptyLane =
        occupiedCount === 0 &&
        !hasAnySlotLock &&
        !hasAnyGhost &&
        !hasAnySlotPrompt &&
        !hasAnyPlaceable &&
        !hasAnyIncomingPlay;

      const showHeadlinerBadge =
        meta.row === 'front' && topology.arenaFrontCap !== null && activeArenaFrontCount !== null;

      if (renderSlimEmptyLane) {
        return (
          <div
            key={`${pid}-${meta.row}-slotted-slim`}
            aria-label={`${getDisplayName(pid)} ${meta.label} (0/${meta.rowCap} empty)`}
            className="flex items-center justify-between rounded border border-dashed border-[#334155]/60 bg-[#0F172A]/35 px-2.5 py-1 text-[10px] text-[#64748B]"
          >
            <div className="flex items-center gap-2">
              <span className="font-medium uppercase tracking-wider text-[#94A3B8]/80">
                {meta.label}
              </span>
              {showHeadlinerBadge && (
                <span className="rounded border border-[#EA580C]/40 bg-[#7C2D12]/25 px-1.5 py-px font-mono text-[9px] text-[#FDBA74]">
                  Headliners 0/{topology.arenaFrontCap}
                </span>
              )}
            </div>
            <span className="font-mono tabular-nums">
              0/{meta.rowCap} Empty
              {meta.overflowEntries.length > 0 ? ` · +${meta.overflowEntries.length} non-slot` : ''}
            </span>
          </div>
        );
      }

      return (
        <div key={`${pid}-${meta.row}-slotted`} className="space-y-1">
          <div className="flex items-center justify-between text-[10px] text-[#94A3B8] px-0.5">
            <div className="flex items-center gap-2">
              <span className="font-medium uppercase tracking-wider">{meta.label}</span>
              {showHeadlinerBadge && (
                <span
                  title="Arena Front Headliner Cap — additional Front cards enter Inactive (effects off & do not block Front)"
                  className={`rounded border px-1.5 py-px font-mono text-[9px] font-semibold ${
                    activeArenaFrontCount! >= topology.arenaFrontCap!
                      ? 'border-[#F59E0B]/70 bg-[#451A03]/70 text-[#FDE68A]'
                      : 'border-[#EA580C]/45 bg-[#7C2D12]/30 text-[#FDBA74]'
                  }`}
                >
                  Headliners: {activeArenaFrontCount}/{topology.arenaFrontCap} Active
                </span>
              )}
            </div>
            <span className="font-mono tabular-nums">
              {occupiedCount}/{meta.rowCap}
              {meta.overflowEntries.length > 0 ? ` · +${meta.overflowEntries.length} non-slot` : ''}
            </span>
          </div>
          <div
            className={`grid gap-1.5 ${
              meta.rowCap >= 6 ? 'grid-cols-3 sm:grid-cols-6' : 'grid-cols-5'
            }`}
          >
            {meta.regularSlots.map((inst, idx) => {
              const isPlaceableTarget =
                allowInteract &&
                !meta.placementIgnoresLimit &&
                idx < meta.rowCap &&
                activePlacementCard !== null &&
                inst === null &&
                evaluateHandPlacement(activePlacementCard, meta.row, idx).legal;

              const isAttachMpTarget =
                allowInteract &&
                isAttachingHandMp &&
                inst !== null &&
                inst.card.faction === 'Sorcerers' &&
                inst.attachedMp.length === 0;

              const promptVis = inst
                ? getBoardInstancePromptVisual(inst)
                : getEmptySlotPromptVisual(pid, meta.row, idx);
              const emptySlotCand = !inst
                ? promptTargetIdx?.byBoardSlotKey.get(makeBoardSlotPromptKey(pid, meta.row, idx))
                : null;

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
                  promptTarget={promptVis}
                  isStackSpotlightTarget={Boolean(
                    inst && stackSpotlightBoardIds.has(inst.instanceId)
                  )}
                  visualPulse={inst ? boardPulses[inst.instanceId] ?? null : null}
                  triggerPulse={inst ? triggeredInstances[inst.instanceId] ?? null : null}
                  destroyedGhost={!inst ? slotGhosts[`${pid}:${meta.row}:${idx}`] ?? null : null}
                  pendingIncomingPlay={
                    !inst ? pendingIncomingPlaysBySlotKey.get(`${pid}:${meta.row}:${idx}`) ?? null : null
                  }
                  isShelterHighlighted={Boolean(
                    inst && hoveredShelterGroupIds?.includes(inst.instanceId)
                  )}
                  onHoverShelterRelation={setHoveredShelterGroupIds}
                  isDraggingAny={isDraggingAction}
                  onAttackerDragStart={allowInteract ? handleAttackerDragStart : undefined}
                  onAttackerDragEnd={allowInteract ? handleAttackerDragEnd : undefined}
                  onHoverAttackTarget={setHoveredAttackTargetId}
                  onDropAction={() => {
                    dragDropCommittedRef.current = true;
                    handleSlotClick(pid, meta.row, idx, inst);
                  }}
                  onPromptTargetClick={
                    promptVis && promptTargetIdx
                      ? () => {
                          if (inst) {
                            const nextId = findNextInstancePromptCandidateId(
                              promptTargetIdx.prompt.candidates,
                              inst.instanceId,
                              selectedPromptIds
                            );
                            if (nextId) handleTogglePromptCandidateId(nextId);
                          } else if (emptySlotCand) {
                            handleTogglePromptCandidateId(emptySlotCand.id);
                          }
                        }
                      : undefined
                  }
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
    };

    // STRICTLY OUTSIDE-IN ORDERING (Hard UI Guardrail #2):
    // Top (Opponent):  Non-Slot Back -> Back -> Front -> Non-Slot Front
    // Bottom (You):    Non-Slot Front -> Front -> Back -> Non-Slot Back
    if (isOpponentSide) {
      return (
        <div className="space-y-1">
          {renderNonSlotTray(backMeta)}
          {renderSlottedRow(backMeta)}
          {renderSlottedRow(frontMeta)}
          {renderNonSlotTray(frontMeta)}
        </div>
      );
    }

    return (
      <div className="space-y-1">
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
      <ol className="mt-1.5 divide-y divide-[#334155]/70 rounded-md border border-[#334155] bg-[#0F172A]/90 text-xs">
        {[...state.replyChain.items].reverse().map((item, revIdx) => {
          const stackNum = state.replyChain.items.length - revIdx;
          const actorLabel =
            !isObserver && item.actor === viewerSeat ? 'You' : getDisplayName(item.actor);
          const stackPromptCand = promptTargetIdx?.byStackItemId.get(item.id) ?? null;
          const isStackPicked = Boolean(
            stackPromptCand && selectedPromptIds.includes(stackPromptCand.id)
          );

          const textContent = (
            <>
              <span className="text-[#F8FAFC]">
                <span className="font-mono tabular-nums text-[#94A3B8] mr-1.5">
                  #{stackNum}
                  {revIdx === 0 ? ' (Floor Top)' : ''}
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
              <span className="inline-flex items-center gap-1.5 font-mono tabular-nums text-[#D97706]">
                {stackPromptCand && (
                  <span className="rounded bg-[#7C3AED] px-1.5 py-px font-sans text-[10px] font-semibold text-white">
                    {isStackPicked ? 'Selected ✓' : 'Target Stack Item'}
                  </span>
                )}
                <span>
                  {item.kind === 'FINALIZE_BATTLE'
                    ? 'Step 6–7'
                    : item.kind === 'CONTINUE_ZERO_DUR' || item.kind === 'CONTINUE_END_PHASE'
                      ? 'Auto'
                      : `SPD ${item.spd}`}
                </span>
              </span>
            </>
          );

          if (stackPromptCand) {
            return (
              <li key={item.id} data-reply-stack-item-id={item.id}>
                <button
                  type="button"
                  onClick={() => handleTogglePromptCandidateId(stackPromptCand.id)}
                  className={`w-full flex flex-wrap items-center justify-between gap-2 px-2.5 py-1 text-left transition-colors cursor-pointer ${
                    isStackPicked
                      ? 'bg-[#D97706]/25 ring-1 ring-[#F59E0B]'
                      : 'bg-[#2E1065]/45 hover:bg-[#2E1065]/70'
                  }`}
                >
                  {textContent}
                </button>
              </li>
            );
          }

          return (
            <li
              key={item.id}
              data-reply-stack-item-id={item.id}
              className="flex flex-wrap items-center justify-between gap-2 px-2.5 py-1"
            >
              {textContent}
            </li>
          );
        })}
      </ol>
    );
  };

  // Show pinned Bot Playback & Speed Dock in AI-vs-AI AND Solo vs. Bot (Special Priority A)
  const showPinnedBotPlaybackDock =
    isBotVsBot ||
    (mode === 'solo-bot' && (Boolean(onToggleBotPause) || Boolean(onSetBotStepDelayMs)));
  const activeSpeedPresets = isBotVsBot ? AI_VS_AI_SPEED_PRESETS : SOLO_BOT_SPEED_PRESETS;

  // Compute inline Active Play Bar options when viewer selects a hand card
  const selectedHandPlayOptions = useMemo(() => {
    if (isObserver || validSelectedHandIndex === null || !resolvedSelectedHandDef) return null;
    if (resolvedSelectedHandDef.isMpCard) {
      return {
        isMp: true as const,
        tokenInfo: resolveTokenFace({
          card: resolvedSelectedHandDef,
          ownerPlayer: viewerPlayer,
          cardCatalog,
        }),
      };
    }

    const baseCard = viewerPlayer.hand[validSelectedHandIndex];
    const canSwitchFuture =
      Boolean(baseCard) &&
      !baseCard.isMpCard &&
      hasFactionAccess(viewerPlayer, 'Chronites', 2, undefined, state) &&
      cardHasFaction(baseCard, 'Chronites') &&
      baseCard.linkedCardId !== null &&
      cardCatalog.has(baseCard.linkedCardId);
    const futureDef =
      canSwitchFuture && baseCard?.linkedCardId
        ? cardCatalog.get(baseCard.linkedCardId) ?? null
        : null;

    const canUseAltCost = canPlayCardWithAlternateCost(state, viewerSeat, resolvedSelectedHandDef);
    const canUsePurity = canPlayCardAsPurityToken(state, viewerSeat, resolvedSelectedHandDef);
    const effHandCost = getEffectivePlayCost(state, viewerPlayer, resolvedSelectedHandDef, {
      useAlternateCost,
      asPurityToken,
    });
    const batteryReserveMp = getManaBatteryReserveHp(viewerPlayer);
    const mpReservedForPlayCost = Math.max(
      0,
      effHandCost.sorcererMp - batteryReserveMp - viewerPlayer.resources.sorcererMp
    );
    const availableAttachMp =
      cardHasFaction(resolvedSelectedHandDef, 'Sorcerers') &&
      hasFactionAccess(viewerPlayer, 'Sorcerers', 0, undefined, state)
        ? Math.max(0, getHandMpCardsCount(viewerPlayer) - mpReservedForPlayCost)
        : 0;

    const baseLv =
      resolvedSelectedHandDef.faction === 'Kingdom'
        ? parseKingdomLevelCost(resolvedSelectedHandDef.cost)
        : null;
    const effLv =
      baseLv !== null ? computeEffectiveKingdomLvCost(viewerPlayer, resolvedSelectedHandDef) : null;

    return {
      isMp: false as const,
      tokenInfo: resolveTokenFace({
        card: resolvedSelectedHandDef,
        ownerPlayer: viewerPlayer,
        cardCatalog,
      }),
      canSwitchFuture,
      futureDef,
      canUseAltCost,
      canUsePurity,
      availableAttachMp,
      costDisplay:
        baseLv !== null && effLv !== null && effLv < baseLv
          ? `LV${baseLv}→LV${effLv}`
          : resolvedSelectedHandDef.cost || '0',
    };
  }, [
    isObserver,
    validSelectedHandIndex,
    resolvedSelectedHandDef,
    viewerPlayer,
    cardCatalog,
    state,
    viewerSeat,
    useAlternateCost,
    asPurityToken,
  ]);

  const oppPlayerPromptCand = promptTargetIdx?.byPlayerId.get(oppSeat) ?? null;
  const oppPlayerPromptPicked = Boolean(
    oppPlayerPromptCand && selectedPromptIds.includes(oppPlayerPromptCand.id)
  );
  const viewerPlayerPromptCand = promptTargetIdx?.byPlayerId.get(viewerSeat) ?? null;
  const viewerPlayerPromptPicked = Boolean(
    viewerPlayerPromptCand && selectedPromptIds.includes(viewerPlayerPromptCand.id)
  );

  return (
    <div
      onContextMenu={(e) => {
        // Right-click anywhere on the battlefield cancels active hand play / attack / cost prompt!
        if (handleUniversalCancel()) {
          e.preventDefault();
        }
      }}
      className="mx-auto max-w-[1440px] px-3 py-2 space-y-2"
    >
      {/* ====================================================================
       * 0. ROCK-STEADY PINNED BOT PLAYBACK & SPEED DOCK (Special Priority A)
       * Sits ABOVE the board in a fixed-height sticky bar with locked button
       * pixel widths so Pause/Resume & Bot Speed NEVER shift by even 1px!
       * ================================================================== */}
      {showPinnedBotPlaybackDock && (
        <section
          aria-label={isBotVsBot ? 'AI vs AI Playback Controls' : 'Bot Pacing Controls'}
          className="sticky top-[56px] z-30 flex h-10 items-center justify-between gap-2 rounded-lg border border-[#38BDF8]/45 bg-[#0F172A]/96 px-2.5 shadow-[0_6px_20px_rgba(15,23,42,0.85)] backdrop-blur-xs"
        >
          {/* Left Locked-Width Cluster: [Pause/Resume 98px] [Step 1 78px] [Speed Presets Fixed] */}
          <div className="flex shrink-0 items-center gap-1.5">
            {onToggleBotPause && (
              <button
                type="button"
                disabled={state.stage === 'GAME_OVER'}
                onClick={onToggleBotPause}
                title={
                  isBotVsBot
                    ? 'Toggle Pause / Resume (Shortcut: P or Space)'
                    : 'Pause or resume bot actions (Shortcut: P)'
                }
                className={`inline-flex h-7 w-[98px] shrink-0 items-center justify-center gap-1.5 rounded-md border text-xs font-semibold transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
                  botPaused
                    ? 'border-[#D97706] bg-[#D97706] text-[#0F172A] hover:bg-[#F59E0B]'
                    : 'border-[#475569] bg-[#1E293B] text-[#F8FAFC] hover:border-[#94A3B8]'
                }`}
              >
                {botPaused ? (
                  <>
                    <Play className="h-3 w-3 shrink-0 fill-current" aria-hidden="true" />
                    <span>Resume</span>
                  </>
                ) : (
                  <>
                    <Pause className="h-3 w-3 shrink-0" aria-hidden="true" />
                    <span>Pause</span>
                  </>
                )}
              </button>
            )}

            {onStepBot && (
              <button
                type="button"
                disabled={!botPaused || state.stage === 'GAME_OVER'}
                onClick={onStepBot}
                title={
                  botPaused
                    ? 'Execute 1 bot action and remain paused (Shortcut: .)'
                    : 'Pause first to step 1 bot action at a time'
                }
                className="inline-flex h-7 w-[78px] shrink-0 items-center justify-center gap-1 rounded-md border border-[#38BDF8]/60 bg-[#0284C7]/15 text-xs font-medium text-[#BAE6FD] hover:bg-[#0284C7]/25 disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                <StepForward className="h-3 w-3 shrink-0" aria-hidden="true" />
                <span>Step 1</span>
              </button>
            )}

            {onSetBotStepDelayMs && (
              <div
                role="group"
                aria-label="Bot step speed"
                className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md border border-[#334155] bg-[#1E293B]/90 p-0.5"
              >
                {activeSpeedPresets.map((preset) => {
                  const isActive = botStepDelayMs === preset.ms;
                  return (
                    <button
                      key={preset.ms}
                      type="button"
                      aria-pressed={isActive}
                      onClick={() => onSetBotStepDelayMs(preset.ms)}
                      className={`inline-flex h-5.5 w-[54px] shrink-0 items-center justify-center rounded font-mono text-[11px] cursor-pointer transition-colors ${
                        isActive
                          ? 'bg-[#D97706] font-bold text-[#0F172A]'
                          : 'text-[#94A3B8] hover:text-[#E2E8F0]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Center Elastic Truncated Status Slot (never pushes left or right controls!) */}
          <div className="min-w-0 flex-1 hidden sm:flex items-center justify-center px-2">
            <span className="truncate font-mono text-[11px] text-[#CBD5E1]">
              {state.stage === 'GAME_OVER'
                ? state.winner
                  ? `Match Complete — ${getDisplayName(state.winner)} Wins`
                  : 'Match Complete'
                : opponentPromptLabel
                  ? opponentPromptLabel
                  : botPaused
                    ? 'Bot Paused (press P to resume, . to step)'
                    : isBotVsBot
                      ? `Observing T${state.turnNumber} · ${SHORT_PHASE_NAMES[state.phase]} (press Space or P to pause)`
                      : `Solo vs Bot · Shortcut: P to pause bot`}
            </span>
          </div>

          {/* Right Locked Observer Utilities */}
          <div className="flex shrink-0 items-center gap-1.5">
            {isBotVsBot && onToggleRevealAllHands && (
              <button
                type="button"
                aria-pressed={Boolean(revealAllHands)}
                onClick={onToggleRevealAllHands}
                className={`inline-flex h-7 w-[108px] shrink-0 items-center justify-center gap-1 rounded-md border text-xs font-medium cursor-pointer transition-colors ${
                  revealAllHands
                    ? 'border-[#38BDF8]/60 bg-[#0284C7]/20 text-[#BAE6FD] hover:bg-[#0284C7]/30'
                    : 'border-[#334155] bg-[#1E293B] text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                {revealAllHands ? (
                  <>
                    <EyeOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Hide Hands</span>
                  </>
                ) : (
                  <>
                    <Eye className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>Show Hands</span>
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
                title="Pause and step back 1 action"
                className="inline-flex h-7 w-[68px] shrink-0 items-center justify-center gap-1 rounded-md border border-[#334155] bg-[#1E293B] text-xs font-medium text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer"
              >
                <Undo2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Undo</span>
              </button>
            )}

            {isBotVsBot && onRematch && (
              <button
                type="button"
                onClick={() => {
                  clearSelections();
                  onRematch();
                }}
                title="Start a fresh AI vs AI rematch with a new shuffle seed"
                className="inline-flex h-7 w-[88px] shrink-0 items-center justify-center gap-1 rounded-md border border-[#D97706]/60 bg-[#D97706]/15 text-xs font-semibold text-[#FDE68A] hover:bg-[#D97706]/25 cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>Rematch</span>
              </button>
            )}
          </div>
        </section>
      )}

      <div className="flex flex-col lg:flex-row items-start gap-2.5">
        {/* MAIN BATTLEFIELD COLUMN */}
        <div ref={battlefieldContainerRef} className="relative flex-1 min-w-0 w-full space-y-1.5">
          <BattlefieldTetherOverlay
            containerRef={battlefieldContainerRef}
            tethers={activeBattlefieldTethers}
          />
          {/* ==============================================================
           * 1. TOP: OPPONENT ZONE
           * ============================================================ */}
          <section
            aria-label="Opponent Zone"
            style={{
              borderTopWidth: '3px',
              borderTopColor: oppLeading ? FACTION_COLORS[oppLeading] : '#64748B',
            }}
            className="rounded-lg border border-[#334155] bg-[#1E293B]/80 p-2 space-y-1.5"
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

                {/* Opponent HP Pill — Transforms into clickable target during direct attacks OR player-target prompts! */}
                {oppPlayerPromptCand ? (
                  <button
                    type="button"
                    data-player-hp={oppSeat}
                    onClick={() => handleTogglePromptCandidateId(oppPlayerPromptCand.id)}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-xs font-bold transition-all cursor-pointer ${
                      oppPlayerPromptPicked
                        ? 'border-[#F59E0B] bg-[#D97706] text-[#0F172A] ring-2 ring-[#FDE68A]'
                        : 'border-[#C084FC] bg-[#7C3AED] text-white shadow-[0_0_14px_rgba(168,85,247,0.65)] ring-2 ring-[#A855F7]/60 hover:bg-[#8B5CF6]'
                    }`}
                  >
                    {oppPlayerPromptPicked ? (
                      <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    ) : (
                      <Crosshair className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    )}
                    <span>
                      {oppPlayerPromptPicked ? 'Selected: ' : 'Target '}
                      {getDisplayName(oppSeat)} (HP {oppPlayer.life}/{STARTING_PLAYER_LIFE})
                    </span>
                  </button>
                ) : effectiveAttackingInstId && directAttackCheck?.legal ? (
                  <button
                    type="button"
                    data-player-hp={oppSeat}
                    onMouseEnter={() => setHoveredDirectOpponentHp(true)}
                    onMouseLeave={() => setHoveredDirectOpponentHp(false)}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      if (!isDragOverDirectHp) setIsDragOverDirectHp(true);
                    }}
                    onDragLeave={() => setIsDragOverDirectHp(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setIsDragOverDirectHp(false);
                      setHoveredDirectOpponentHp(false);
                      dragDropCommittedRef.current = true;
                      dispatch({
                        type: 'DECLARE_ATTACK',
                        player: viewerSeat,
                        attackerInstanceId: effectiveAttackingInstId,
                        targetPlayer: oppSeat,
                        targetInstanceId: null,
                      });
                      setAttackingInstId(null);
                    }}
                    onClick={() => {
                      setHoveredDirectOpponentHp(false);
                      dispatch({
                        type: 'DECLARE_ATTACK',
                        player: viewerSeat,
                        attackerInstanceId: effectiveAttackingInstId,
                        targetPlayer: oppSeat,
                        targetInstanceId: null,
                      });
                      setAttackingInstId(null);
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-xs font-bold text-white transition-all cursor-pointer ${
                      isDragOverDirectHp
                        ? 'border-[#FEE2E2] bg-[#EF4444] ring-4 ring-[#FCA5A5] shadow-[0_0_20px_rgba(248,113,113,0.9)]'
                        : 'border-[#F87171] bg-[#DC2626] shadow-[0_0_16px_rgba(220,38,38,0.65)] ring-2 ring-[#EF4444]/60 hover:bg-[#EF4444] animate-pulse'
                    }`}
                  >
                    <Swords className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span>
                      Attack Opponent Directly (HP {oppPlayer.life}/{STARTING_PLAYER_LIFE})
                    </span>
                  </button>
                ) : (
                  <div className="inline-flex items-center gap-1.5" data-player-hp={oppSeat}>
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

                {renderPlayerFloatingPulses(oppSeat)}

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
                <button
                  type="button"
                  onClick={() => openZoneDrawer(oppSeat, 'removed')}
                  title="Cards permanently removed from the game"
                  className={`rounded border px-2 py-0.5 font-mono tabular-nums cursor-pointer ${
                    oppPlayer.removedFromGame.length > 0
                      ? 'border-[#F43F5E]/55 bg-[#4C0519]/35 text-[#FDA4AF] hover:border-[#FB7185]'
                      : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC]'
                  }`}
                >
                  Removed ({oppPlayer.removedFromGame.length})
                </button>
                {oppPlayer.chroniteSetAsideCards.length > 0 && (
                  <button
                    type="button"
                    onClick={() => openZoneDrawer(oppSeat, 'setAside')}
                    title="Chronites [L4] Set-Aside CN cards"
                    className="rounded border border-[#C084FC]/55 bg-[#3B0764]/35 px-2 py-0.5 font-mono tabular-nums text-[#E9D5FF] hover:border-[#E9D5FF] cursor-pointer"
                  >
                    CN Set-Aside ({oppPlayer.chroniteSetAsideCards.length})
                  </button>
                )}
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

            {/* Opponent Read-Only Collapsible Faction Effects Panel */}
            <FactionEffectsPanel
              match={state}
              playerId={oppSeat}
              defaultExpanded={false}
              readOnly
              headingLabel={
                isObserver ? `${getDisplayName(oppSeat)} Faction Effects` : 'Opponent Faction Effects'
              }
            />

            {/* Compact Opponent Hand Strip */}
            <HandZone
              match={state}
              playerId={oppSeat}
              cardCatalog={cardCatalog}
              selectedHandIndex={getObserverStripSelectedIndex(oppSeat)}
              playFutureSide={false}
              hidden={!revealAllHands}
              compactStrip
              promptCandidatesByIndex={oppHandPromptMap}
              selectedPromptIds={selectedPromptIds}
              isCostPrompt={Boolean(promptTargetIdx?.isCostPrompt)}
              onPromptCandidateClick={handleTogglePromptCandidateId}
              isDraggingAny={isDraggingAction}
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
           * 2. CENTER STRIP (Sticky Priority, Last Action & Active Play Bar)
           * ============================================================ */}
          <div
            aria-label="Turn Priority and Match Controls"
            className={`lg:sticky ${
              showPinnedBotPlaybackDock ? 'lg:top-[102px]' : 'lg:top-[58px]'
            } lg:z-20 space-y-1.5`}
          >
            {/* Primary Status & CTA Bar */}
            {state.stage === 'GAME_OVER' ? (
              <section
                role="status"
                className={`flex flex-wrap items-center justify-between gap-3 rounded-lg border-2 px-3.5 py-2 shadow-[0_8px_24px_rgba(15,23,42,0.85)] ${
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
                  {!spectator && onReturnToLobby && (mode !== 'online-1v1' || isOnlineHost) && (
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
                className={`rounded-lg border px-3 py-1.5 shadow-[0_8px_24px_rgba(15,23,42,0.85)] transition-all ${
                  priorityFlashKind === 'reply'
                    ? 'border-[#C084FC] bg-[#2E1065]/95 ring-2 ring-[#C084FC]/80 shadow-[0_0_22px_rgba(192,132,252,0.55)]'
                    : priorityFlashKind === 'turn'
                      ? 'border-[#F59E0B] bg-[#1E293B]/96 ring-2 ring-[#F59E0B]/75 shadow-[0_0_22px_rgba(245,158,11,0.45)]'
                      : isViewerReplyWindow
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

                    {/* Phase Pills & Interactive Reply Window Locks (Special Priority B: S · D · G · C · R · E) */}
                    {state.stage === 'ACTIVE' && (
                      <div className="inline-flex items-center gap-1">
                        <div
                          role="group"
                          aria-label={
                            isObserver
                              ? 'Turn phases'
                              : 'Turn phases and per-phase Reply Window locks'
                          }
                          className="inline-flex items-center gap-0.5 rounded border border-[#334155] bg-[#0F172A] p-0.5 font-mono text-[11px]"
                        >
                          {PHASE_SEQUENCE.map((p) => {
                            const isCurrent = state.phase === p;
                            const stopEnabled = replyPhaseLocks[p];
                            if (isObserver) {
                              return (
                                <span
                                  key={p}
                                  title={PHASE_LABELS[p]}
                                  className={`rounded px-1.5 py-0.5 ${
                                    isCurrent
                                      ? 'bg-[#475569] font-bold text-[#F8FAFC]'
                                      : 'text-[#64748B]'
                                  }`}
                                >
                                  {p}
                                </span>
                              );
                            }

                            return (
                              <button
                                key={p}
                                type="button"
                                aria-pressed={stopEnabled}
                                aria-label={`${SHORT_PHASE_NAMES[p]} (${p}) Reply Stop ${
                                  stopEnabled ? 'ON' : 'Muted (Auto-Pass)'
                                }`}
                                title={
                                  stopEnabled
                                    ? `${PHASE_LABELS[p]} — Reply Window Stop: ON (click to auto-pass Replies during ${SHORT_PHASE_NAMES[p]})`
                                    : `${PHASE_LABELS[p]} — Reply Window Stop: MUTED / Auto-Pass (click to ask for Replies during ${SHORT_PHASE_NAMES[p]})`
                                }
                                onClick={() => handleToggleReplyPhaseLock(p)}
                                className={`relative inline-flex flex-col items-center justify-center rounded px-1.5 py-0.5 leading-none transition-colors cursor-pointer ${
                                  isCurrent
                                    ? isViewerTurn
                                      ? 'bg-[#D97706] font-bold text-[#0F172A]'
                                      : 'bg-[#475569] font-bold text-[#F8FAFC]'
                                    : stopEnabled
                                      ? 'text-[#CBD5E1] hover:bg-[#1E293B]'
                                      : 'text-[#64748B] line-through decoration-[#F43F5E] decoration-2 opacity-75 hover:opacity-100'
                                } ${!stopEnabled && isCurrent ? 'ring-1 ring-[#F43F5E]' : ''}`}
                              >
                                <span
                                  className={
                                    !stopEnabled && isCurrent
                                      ? 'line-through decoration-[#DC2626] decoration-2'
                                      : ''
                                  }
                                >
                                  {p}
                                </span>
                                <span
                                  aria-hidden="true"
                                  className={`mt-0.5 h-1 w-1 rounded-full ${
                                    stopEnabled
                                      ? isCurrent && isViewerTurn
                                        ? 'bg-[#0F172A]/80'
                                        : 'bg-[#A78BFA]'
                                      : 'bg-[#F43F5E]/50'
                                  }`}
                                />
                              </button>
                            );
                          })}
                        </div>
                        {!isObserver && anyReplyPhaseMuted && (
                          <button
                            type="button"
                            onClick={handleResetReplyPhaseLocks}
                            title="Re-enable Reply Window stops across all 6 phases (S·D·G·C·R·E)"
                            className="rounded border border-[#F43F5E]/50 bg-[#4C0519]/40 hover:bg-[#4C0519]/70 px-1.5 py-0.5 font-mono text-[10px] font-medium text-[#FDA4AF] cursor-pointer whitespace-nowrap"
                          >
                            Reset Stops
                          </button>
                        )}
                      </div>
                    )}

                    {state.stage === 'ACTIVE' && (
                      <span className="text-xs text-[#94A3B8] hidden sm:inline">
                        {SHORT_PHASE_NAMES[state.phase]}
                      </span>
                    )}

                    {!showPinnedBotPlaybackDock && opponentPromptLabel && (
                      <span
                        role="status"
                        className="inline-flex items-center gap-1 rounded border border-[#A78BFA]/50 bg-[#7C3AED]/15 px-2 py-0.5 text-[11px] font-medium text-[#DDD6FE] animate-pulse"
                      >
                        {opponentPromptLabel}
                      </span>
                    )}
                  </div>

                  {/* Right: Surfaced READY Faction Rules + Primary CTA + Safe Controls */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {/* Surfaced READY Faction Rule Actions (never buried in collapsed accordion!) */}
                    {readyViewerFactionRules.map((entry) => (
                      <button
                        key={entry.id}
                        type="button"
                        title={`${entry.faction} · ${entry.timing} — ${entry.description}`}
                        onClick={() => handleActivateFactionRule(viewerSeat, entry.actionRuleId!)}
                        className="inline-flex items-center gap-1 rounded-md border border-[#F59E0B] bg-[#D97706]/20 px-2.5 py-1 text-[11px] font-semibold text-[#FDE68A] hover:bg-[#D97706]/35 shadow-[0_0_10px_rgba(217,119,6,0.28)] cursor-pointer whitespace-nowrap"
                      >
                        <Zap className="h-3 w-3 text-[#FBBF24] shrink-0" aria-hidden="true" />
                        <span>{entry.actionLabel ?? entry.title}</span>
                      </button>
                    ))}

                    {/* Primary Action CTA */}
                    {isViewerReplyWindow && (
                      <button
                        type="button"
                        title="Pass Reply priority (Shortcut: Space)"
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
                        title="Pass Pre-Game GS (Use) window (Shortcut: Space)"
                        onClick={() =>
                          dispatch({ type: 'PASS_GS_USE', player: viewerSeat })
                        }
                        className="rounded-md bg-[#38BDF8] px-3.5 py-1.5 text-xs font-bold text-[#0F172A] hover:bg-[#7DD3FC] disabled:opacity-40 cursor-pointer whitespace-nowrap"
                      >
                        Pass GS (Use)
                      </button>
                    )}

                    {isViewerTurn && !isViewerReplyWindow && (
                      <>
                        <button
                          type="button"
                          disabled={state.replyChain.active || state.pendingPrompt !== null}
                          title="Advance to next phase (Shortcut: Space)"
                          onClick={() => {
                            setSmartPhaseTracker(null);
                            setAttackingInstId(null);
                            dispatch({ type: 'ADVANCE_PHASE' });
                          }}
                          className="rounded-md bg-[#D97706] px-3.5 py-1.5 text-xs font-bold text-[#0F172A] hover:bg-[#F59E0B] disabled:opacity-40 cursor-pointer whitespace-nowrap"
                        >
                          {state.phase === 'E' ? 'End Turn' : 'Advance Phase'}
                        </button>

                        {/* Smart Auto-Advance: "→ Combat" (from S/D/G) and "Pass Turn" (from S/D/G/C/R) */}
                        {!state.replyChain.active &&
                          state.pendingPrompt === null &&
                          (smartPhaseTracker ? (
                            <button
                              type="button"
                              onClick={() => setSmartPhaseTracker(null)}
                              title="Stop auto-advancing phases (Shortcut: Esc)"
                              className="inline-flex items-center gap-1 rounded-md border border-[#F59E0B] bg-[#451A03] px-2.5 py-1 text-xs font-semibold text-[#FDE68A] cursor-pointer whitespace-nowrap animate-pulse"
                            >
                              <X className="h-3 w-3 shrink-0" aria-hidden="true" />
                              <span>
                                Stop ({smartPhaseTracker.target === 'COMBAT' ? '→ Combat' : 'Pass Turn'})
                              </span>
                            </button>
                          ) : (
                            <>
                              {(state.phase === 'S' || state.phase === 'D' || state.phase === 'G') && (
                                <button
                                  type="button"
                                  title="Auto-step phases to Combat (C); stops immediately if any Reply or prompt opens"
                                  onClick={() => {
                                    lastSmartPhaseStepSeqRef.current = -1;
                                    setAttackingInstId(null);
                                    setSmartPhaseTracker({
                                      target: 'COMBAT',
                                      originTurnNumber: state.turnNumber,
                                      viewerSeat,
                                    });
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-[#475569] bg-[#0F172A] px-2.5 py-1 text-xs font-medium text-[#E2E8F0] hover:border-[#F59E0B] hover:text-[#FDE68A] cursor-pointer whitespace-nowrap"
                                >
                                  <Swords className="h-3 w-3 shrink-0 text-[#F59E0B]" aria-hidden="true" />
                                  <span>→ Combat</span>
                                </button>
                              )}
                              {state.phase !== 'E' && (
                                <button
                                  type="button"
                                  title="Auto-step through End Turn; stops immediately if any Reply, hand-limit discard, or prompt opens"
                                  onClick={() => {
                                    lastSmartPhaseStepSeqRef.current = -1;
                                    setAttackingInstId(null);
                                    setSmartPhaseTracker({
                                      target: 'PASS_TURN',
                                      originTurnNumber: state.turnNumber,
                                      viewerSeat,
                                    });
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-[#475569] bg-[#0F172A] px-2.5 py-1 text-xs font-medium text-[#CBD5E1] hover:border-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
                                >
                                  <FastForward className="h-3 w-3 shrink-0 text-[#94A3B8]" aria-hidden="true" />
                                  <span>Pass Turn</span>
                                </button>
                              )}
                            </>
                          ))}
                      </>
                    )}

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

                    {/* Reply Stop Toggle */}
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

                    {/* Persisted Board Card Display Toggle: Compact Boxes vs Full 5:7 Cards */}
                    <button
                      type="button"
                      aria-pressed={cardVisualTheme.boardCardMode === 'full'}
                      onClick={() =>
                        updateCardVisualTheme({
                          boardCardMode:
                            cardVisualTheme.boardCardMode === 'full' ? 'compact' : 'full',
                        })
                      }
                      title="Switch board slots between Compact Card Boxes and Full 5:7 Classic Cards (saved across sessions)"
                      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium cursor-pointer whitespace-nowrap transition-colors ${
                        cardVisualTheme.boardCardMode === 'full'
                          ? 'border-[#38BDF8] bg-[#0284C7]/25 text-[#BAE6FD]'
                          : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC]'
                      }`}
                    >
                      <Layers className="h-3 w-3 shrink-0" aria-hidden="true" />
                      <span>
                        Cards: {cardVisualTheme.boardCardMode === 'full' ? 'Full' : 'Compact'}
                      </span>
                    </button>

                    {/* Sound Chime Toggle */}
                    {!isObserver && (
                      <button
                        type="button"
                        aria-pressed={!sfxMuted}
                        onClick={toggleSfxMuted}
                        title={
                          sfxMuted
                            ? 'Turn/Reply sound alerts muted — click to enable subtle chime'
                            : 'Turn/Reply subtle chime enabled — click to mute'
                        }
                        aria-label={sfxMuted ? 'Unmute turn alert chime' : 'Mute turn alert chime'}
                        className={`inline-flex items-center justify-center rounded-md border p-1.5 text-xs cursor-pointer transition-colors ${
                          sfxMuted
                            ? 'border-[#334155] bg-[#0F172A] text-[#64748B] hover:text-[#CBD5E1]'
                            : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#D97706] hover:text-[#F8FAFC]'
                        }`}
                      >
                        {sfxMuted ? (
                          <VolumeX className="h-3.5 w-3.5" aria-hidden="true" />
                        ) : (
                          <Volume2 className="h-3.5 w-3.5" aria-hidden="true" />
                        )}
                      </button>
                    )}

                    {/* Undo (human Solo mode) */}
                    {!isObserver && (mode === 'solo-bot' || canUndo) && onUndo && (
                      <button
                        type="button"
                        disabled={!canUndo}
                        onClick={() => {
                          clearSelections();
                          onUndo();
                        }}
                        title="Undo back to your previous decision"
                        className="inline-flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] px-2 py-1 text-xs font-medium text-[#CBD5E1] hover:border-[#64748B] hover:text-[#F8FAFC] disabled:opacity-35 disabled:cursor-not-allowed cursor-pointer whitespace-nowrap"
                      >
                        <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Undo</span>
                      </button>
                    )}

                    {/* Concede with 2-click inline confirmation */}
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
                          onClick={() => {
                            setConfirmingNavAction(null);
                            setConfirmingConcede(true);
                          }}
                          title="Concede match"
                          className="inline-flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] px-2 py-1 text-xs font-medium text-[#94A3B8] hover:border-[#DC2626]/60 hover:text-[#FCA5A5] cursor-pointer whitespace-nowrap"
                        >
                          <Flag className="h-3 w-3" aria-hidden="true" />
                          <span>Concede</span>
                        </button>
                      )
                    )}

                    {/* Mid-Game Navigation Protected by 2-Click Inline Confirmation! (Hidden in active online-1v1 matches) */}
                    {!spectator && onReturnToLobby && mode !== 'online-1v1' && (
                      confirmingNavAction === 'lobby-decks' ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmingNavAction(null);
                              clearSelections();
                              onReturnToLobby();
                            }}
                            className="rounded-md bg-[#0284C7] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#0EA5E9] cursor-pointer whitespace-nowrap"
                          >
                            Confirm End &amp; Change Decks
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmingNavAction(null)}
                            className="rounded-md border border-[#334155] bg-[#0F172A] px-2 py-1 text-xs text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmingConcede(false);
                            setConfirmingNavAction('lobby-decks');
                          }}
                          title="Return both players to the Room Lobby to switch decks (asks confirmation)"
                          className="inline-flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] px-2 py-1 text-xs font-medium text-[#94A3B8] hover:border-[#38BDF8]/60 hover:text-[#BAE6FD] cursor-pointer whitespace-nowrap"
                        >
                          <Layers className="h-3 w-3" aria-hidden="true" />
                          <span className="hidden sm:inline">Decks</span>
                        </button>
                      )
                    )}

                    {onExitMatch && (
                      !isObserver && confirmingNavAction === 'exit' ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmingNavAction(null);
                              onExitMatch();
                            }}
                            className="rounded-md bg-[#DC2626] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#EF4444] cursor-pointer whitespace-nowrap"
                          >
                            Confirm Leave
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmingNavAction(null)}
                            className="rounded-md border border-[#334155] bg-[#0F172A] px-2 py-1 text-xs text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            if (isObserver) {
                              onExitMatch();
                              return;
                            }
                            setConfirmingConcede(false);
                            setConfirmingNavAction('exit');
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-[#334155] bg-[#0F172A] px-2 py-1 text-xs font-medium text-[#94A3B8] hover:border-[#64748B] hover:text-[#F8FAFC] cursor-pointer whitespace-nowrap"
                        >
                          <ArrowLeft className="h-3 w-3" aria-hidden="true" />
                          <span>Lobby</span>
                        </button>
                      )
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

                {/* "What Just Happened?" Always-Visible Last Action Callout Strip */}
                {lastActionSpotlight && !state.replyChain.active && (
                  <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-[#334155]/60 pt-1 text-[11px]">
                    <div
                      onMouseEnter={
                        lastActionSpotlight.matchedCard ? lastActionHover.onMouseEnter : undefined
                      }
                      onMouseLeave={
                        lastActionSpotlight.matchedCard ? lastActionHover.onMouseLeave : undefined
                      }
                      onPointerDown={
                        lastActionSpotlight.matchedCard ? lastActionHover.onPointerDown : undefined
                      }
                      className="min-w-0 flex-1 flex items-center gap-1.5"
                    >
                      {lastActionSpotlight.matchedCard && (() => {
                        const laTok = resolveTokenFace({
                          card: lastActionSpotlight.matchedCard,
                          cardCatalog,
                        });
                        return (
                          <MatchCardHoverPortal
                            anchor={lastActionHover.anchor}
                            card={laTok.activeFaceCard}
                            otherSideCard={laTok.otherSideCard}
                            otherSideLabel={laTok.otherSideHeading}
                            activeSideLabel={laTok.activeSideLabel ?? undefined}
                          />
                        );
                      })()}
                      <History className="h-3 w-3 shrink-0 text-[#94A3B8]" aria-hidden="true" />
                      <span
                        className={`shrink-0 rounded border px-1 py-px font-mono text-[9px] font-semibold ${
                          lastActionSpotlight.event.actor === viewerSeat
                            ? 'border-[#3B82F6]/40 bg-[#3B82F6]/15 text-[#93C5FD]'
                            : lastActionSpotlight.event.actor === oppSeat
                              ? 'border-[#10B981]/40 bg-[#10B981]/15 text-[#6EE7B7]'
                              : 'border-[#475569]/50 bg-[#334155]/40 text-[#CBD5E1]'
                        }`}
                      >
                        {lastActionSpotlight.event.actor === 'SYSTEM'
                          ? 'SYS'
                          : isObserver
                            ? lastActionSpotlight.event.actor
                            : lastActionSpotlight.event.actor === viewerSeat
                              ? 'YOU'
                              : 'OPP'}
                      </span>
                      <span className="truncate text-[#CBD5E1]">
                        {lastActionSpotlight.event.message}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDrawerOpen(true);
                        setDrawerTab('log');
                      }}
                      className="shrink-0 font-mono text-[10px] text-[#94A3B8] hover:text-[#F8FAFC] cursor-pointer"
                    >
                      Full Log ({state.actionLog.length}) →
                    </button>
                  </div>
                )}

                {/* Active Floor Spotlight + LIFO Reply Stack whenever Reply Chain is active */}
                {state.replyChain.active && (
                  <div className="mt-1.5 border-t border-[#A78BFA]/35 pt-1.5 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <p className="text-[#E2E8F0]">
                        {isViewerReplyWindow
                          ? `Play a glowing (Re) card/effect with SPD >= ${state.replyChain.speedFloor} or press Space / Pass Reply to resolve.`
                          : `Floor Active (Speed Floor SPD ${state.replyChain.speedFloor}) — waiting on ${getDisplayName(state.priorityPlayer)}.`}
                      </p>
                      {topReplyPreviewCard && !isHiddenCard(topReplyPreviewCard) && (() => {
                        const flTok = resolveTokenFace({
                          card: topReplyPreviewCard,
                          cardCatalog,
                        });
                        return (
                          <div
                            onMouseEnter={floorTopHover.onMouseEnter}
                            onMouseLeave={floorTopHover.onMouseLeave}
                            onPointerDown={floorTopHover.onPointerDown}
                            className="inline-flex items-center gap-1.5 rounded border border-[#A78BFA]/60 bg-[#0F172A]/90 px-2 py-0.5 text-[11px] text-[#DDD6FE] cursor-help"
                          >
                            <MatchCardHoverPortal
                              anchor={floorTopHover.anchor}
                              card={flTok.activeFaceCard}
                              otherSideCard={flTok.otherSideCard}
                              otherSideLabel={flTok.otherSideHeading}
                              activeSideLabel={flTok.activeSideLabel ?? undefined}
                              caption="Currently on Top of the Floor (hover preview)"
                            />
                            <Sparkles className="h-3 w-3 text-[#C4B5FD]" aria-hidden="true" />
                            <span>
                              Floor Card:{' '}
                              <strong className="text-[#F8FAFC]">{flTok.displayName}</strong> (hover)
                            </span>
                          </div>
                        );
                      })()}
                    </div>
                    {renderReplyStackList()}
                  </div>
                )}
              </section>
            )}

            {/* Slim Non-Shifting Active Hand Play Bar (no forced Right-Drawer layout shift!) */}
            {selectedHandPlayOptions && (
              <div
                role="status"
                className={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-1.5 text-xs ${
                  selectedHandPlayOptions.isMp
                    ? 'border-[#A855F7]/75 bg-[#2E1065]/80 text-[#F3E8FF]'
                    : selectedHandPlayDiagnostic?.anyLegal
                      ? 'border-[#16A34A]/80 bg-[#052E16]/80 text-[#DCFCE7]'
                      : 'border-[#F59E0B]/75 bg-[#451A03]/80 text-[#FEF3C7]'
                }`}
              >
                {selectedHandPlayOptions.isMp ? (
                  <span className="inline-flex items-center gap-1.5">
                    <Zap className="h-3.5 w-3.5 text-[#C084FC] shrink-0" aria-hidden="true" />
                    <span>
                      Attaching <strong>MP Card</strong>
                      {selectedHandPlayOptions.tokenInfo.otherSideCard
                        ? ` (↺ ${selectedHandPlayOptions.tokenInfo.otherSideCard.name})`
                        : ''}
                      {' '}— click a highlighted 0-MP Sorcerer card on your board to attach.
                    </span>
                  </span>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    <span>
                      Selected <strong>{selectedHandPlayOptions.tokenInfo.displayName}</strong> (Cost{' '}
                      <span className="font-mono">{selectedHandPlayOptions.costDisplay}</span>) —{' '}
                      {selectedHandPlayDiagnostic?.anyLegal ? (
                        <span className="text-[#86EFAC] font-medium">
                          click a highlighted {asPurityToken ? 'Front' : resolvedSelectedHandDef?.region} slot below to play
                        </span>
                      ) : (
                        <span className="text-[#FCD34D]">
                          {selectedHandPlayDiagnostic?.blockReason ?? 'Not playable right now'}
                        </span>
                      )}
                    </span>

                    {selectedHandPlayOptions.canSwitchFuture && selectedHandPlayOptions.futureDef && (
                      <button
                        type="button"
                        onClick={() => setPlayFutureSide(!playFutureSide)}
                        className={`rounded border px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                          playFutureSide
                            ? 'border-[#F59E0B] bg-[#D97706]/30 text-[#FDE68A]'
                            : 'border-[#475569] bg-[#0F172A]/80 text-[#CBD5E1] hover:border-[#94A3B8]'
                        }`}
                      >
                        {playFutureSide
                          ? `Future: ${selectedHandPlayOptions.futureDef.name}`
                          : `Switch → Future (${selectedHandPlayOptions.futureDef.name})`}
                      </button>
                    )}

                    {selectedHandPlayOptions.canUseAltCost && (
                      <button
                        type="button"
                        onClick={() => setUseAlternateCost(!useAlternateCost)}
                        className={`rounded border px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                          useAlternateCost
                            ? 'border-[#4ADE80] bg-[#16A34A]/30 text-[#DCFCE7]'
                            : 'border-[#475569] bg-[#0F172A]/80 text-[#CBD5E1]'
                        }`}
                      >
                        {useAlternateCost ? 'Alt Cost: ON' : 'Use Alt Cost'}
                      </button>
                    )}

                    {selectedHandPlayOptions.canUsePurity && (
                      <button
                        type="button"
                        onClick={() => setAsPurityToken(!asPurityToken)}
                        className={`rounded border px-2 py-0.5 text-[11px] font-medium cursor-pointer ${
                          asPurityToken
                            ? 'border-[#F8FAFC] bg-[#F8FAFC]/20 text-white'
                            : 'border-[#475569] bg-[#0F172A]/80 text-[#CBD5E1]'
                        }`}
                      >
                        {asPurityToken
                          ? `Purity Token (${getDeclaredFactionCount(viewerPlayer) === 0 ? '2/2' : '1/1'}): ON`
                          : `Play as Purity Token (${getDeclaredFactionCount(viewerPlayer) === 0 ? '2/2' : '1/1'})`}
                      </button>
                    )}

                    {selectedHandPlayOptions.availableAttachMp > 0 && !asPurityToken && (
                      <span className="inline-flex items-center gap-1 rounded border border-[#A855F7]/70 bg-[#2E1065]/70 px-2 py-0.5 text-[11px] text-[#E9D5FF]">
                        <span>Attach MP on play:</span>
                        <button
                          type="button"
                          disabled={attachMpOnPlayCount <= 0}
                          onClick={() =>
                            setAttachMpOnPlayCount(Math.max(0, attachMpOnPlayCount - 1))
                          }
                          className="h-4 w-4 rounded border border-[#A855F7]/60 font-mono leading-none disabled:opacity-35 cursor-pointer"
                        >
                          -
                        </button>
                        <span className="font-mono tabular-nums w-3 text-center font-bold">
                          {attachMpOnPlayCount}
                        </span>
                        <button
                          type="button"
                          disabled={attachMpOnPlayCount >= selectedHandPlayOptions.availableAttachMp}
                          onClick={() =>
                            setAttachMpOnPlayCount(
                              Math.min(
                                selectedHandPlayOptions.availableAttachMp,
                                attachMpOnPlayCount + 1
                              )
                            )
                          }
                          className="h-4 w-4 rounded border border-[#A855F7]/60 font-mono leading-none disabled:opacity-35 cursor-pointer"
                        >
                          +
                        </button>
                      </span>
                    )}
                  </div>
                )}

                <div className="flex items-center gap-1.5 shrink-0">
                  {!drawerOpen && (
                    <button
                      type="button"
                      onClick={openInspector}
                      className="rounded border border-[#475569] bg-[#0F172A]/85 px-2 py-0.5 text-[11px] text-[#CBD5E1] hover:text-[#F8FAFC] cursor-pointer"
                    >
                      Inspect
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedHandIndex(null);
                      setPlayFutureSide(false);
                      setUseAlternateCost(false);
                      setAsPurityToken(false);
                      setAttachMpOnPlayCount(0);
                    }}
                    className="rounded border border-[#475569] bg-[#0F172A]/85 px-2 py-0.5 text-[11px] font-medium text-[#E2E8F0] hover:bg-[#1E293B] cursor-pointer"
                  >
                    Cancel (Esc)
                  </button>
                </div>
              </div>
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
                    Attacking with{' '}
                    <strong>
                      {
                        resolveTokenFace({
                          card: validAttackingEntry.instance.card,
                          inst: validAttackingEntry.instance,
                          ownerPlayer: state.players[validAttackingEntry.instance.owner],
                          cardCatalog,
                        }).displayName
                      }
                    </strong>{' '}
                    — select a highlighted enemy card or click{' '}
                    <strong>Attack Opponent Directly</strong> above.
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => setAttackingInstId(null)}
                  className="rounded border border-[#F87171]/60 bg-[#0F172A]/80 px-2 py-0.5 text-[11px] font-semibold text-[#FECACA] hover:bg-[#7F1D1D] cursor-pointer"
                >
                  Cancel (Esc)
                </button>
              </div>
            )}

            {/* Inline Effect Prompt Panel (synced with direct on-board & in-hand clicking!) */}
            {isViewerPrompt && (
              <EffectPromptPanel
                match={state}
                cardCatalog={cardCatalog}
                selectedIds={selectedPromptIds}
                onToggleCandidateId={handleTogglePromptCandidateId}
                onResolveTargets={(player, selectedTargetIds) =>
                  dispatch({ type: 'RESOLVE_EFFECT_PROMPT', player, selectedTargetIds })
                }
                onResolveOption={(player, selectedOptionIndex) =>
                  dispatch({ type: 'RESOLVE_EFFECT_PROMPT', player, selectedOptionIndex })
                }
                onCancelCostPrompt={(player) =>
                  dispatch({ type: 'CANCEL_PROMPT', player })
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
            className={`rounded-lg border p-2 space-y-1.5 transition-colors ${
              isViewerTurn || isViewerReplyWindow || isViewerMulligan || isViewerGsUse
                ? 'border-[#D97706]/80 bg-[#1E293B]'
                : 'border-[#334155] bg-[#1E293B]/80'
            }`}
          >
            {/* Your Board: Non-Slot Front -> Front -> Back -> Non-Slot Back */}
            {renderBoardSide(viewerSeat, false)}

            {/* Your Compact Status Bar */}
            <div className="border-t border-[#334155] pt-1.5 space-y-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 min-w-0">
                  <span className="text-sm font-semibold text-[#F8FAFC] truncate">
                    {getDisplayName(viewerSeat)}
                  </span>
                  {isBotVsBot && renderBotSeatBadge(viewerSeat)}

                  {viewerPlayerPromptCand ? (
                    <button
                      type="button"
                      data-player-hp={viewerSeat}
                      onClick={() => handleTogglePromptCandidateId(viewerPlayerPromptCand.id)}
                      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-0.5 text-xs font-bold transition-all cursor-pointer ${
                        viewerPlayerPromptPicked
                          ? 'border-[#F59E0B] bg-[#D97706] text-[#0F172A] ring-2 ring-[#FDE68A]'
                          : 'border-[#C084FC] bg-[#7C3AED] text-white shadow-[0_0_14px_rgba(168,85,247,0.65)] ring-2 ring-[#A855F7]/60 hover:bg-[#8B5CF6]'
                      }`}
                    >
                      {viewerPlayerPromptPicked ? (
                        <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      ) : (
                        <Crosshair className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      )}
                      <span>
                        {viewerPlayerPromptPicked ? 'Selected: You' : 'Target Yourself'} (HP{' '}
                        {viewerPlayer.life}/{STARTING_PLAYER_LIFE})
                      </span>
                    </button>
                  ) : (
                    <span
                      data-player-hp={viewerSeat}
                      className={`rounded-md border px-2 py-0.5 font-mono text-xs font-bold tabular-nums ${
                        viewerPlayer.life <= 5
                          ? 'border-[#EF4444]/70 bg-[#DC2626]/20 text-[#FECACA]'
                          : 'border-[#D97706]/60 bg-[#0F172A] text-[#F8FAFC]'
                      }`}
                    >
                      HP {viewerPlayer.life}/{STARTING_PLAYER_LIFE}
                    </span>
                  )}

                  {renderPlayerFloatingPulses(viewerSeat)}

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
                  <button
                    type="button"
                    onClick={() => openZoneDrawer(viewerSeat, 'removed')}
                    title="Cards permanently removed from the game"
                    className={`rounded border px-2 py-0.5 font-mono tabular-nums cursor-pointer ${
                      viewerPlayer.removedFromGame.length > 0
                        ? 'border-[#F43F5E]/55 bg-[#4C0519]/35 text-[#FDA4AF] hover:border-[#FB7185]'
                        : 'border-[#334155] bg-[#0F172A] text-[#CBD5E1] hover:border-[#D97706] hover:text-[#F8FAFC]'
                    }`}
                  >
                    Removed ({viewerPlayer.removedFromGame.length})
                  </button>
                  {viewerPlayer.chroniteSetAsideCards.length > 0 && (
                    <button
                      type="button"
                      onClick={() => openZoneDrawer(viewerSeat, 'setAside')}
                      title="Chronites [L4] Set-Aside CN cards"
                      className="rounded border border-[#C084FC]/55 bg-[#3B0764]/35 px-2 py-0.5 font-mono tabular-nums text-[#E9D5FF] hover:border-[#E9D5FF] cursor-pointer"
                    >
                      CN Set-Aside ({viewerPlayer.chroniteSetAsideCards.length})
                    </button>
                  )}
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

            {/* Compact Collapsible Faction Effects Reference Panel */}
            <FactionEffectsPanel
              match={state}
              playerId={viewerSeat}
              defaultExpanded={false}
              readOnly={isObserver}
              headingLabel={
                isObserver ? `${getDisplayName(viewerSeat)} Faction Effects` : 'Your Faction Effects'
              }
              onActivateFactionRule={isObserver ? undefined : handleActivateFactionRule}
            />

            {/* Kingdom Pay Lock-In & Cancel Banner */}
            {isViewerPayLockedIn && viewerPlayer.activePayDiscount && (
              <div
                role="status"
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#10B981]/75 bg-[#064E3B]/70 px-3 py-1.5 text-xs text-[#ECFDF5]"
              >
                <span className="inline-flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-[#6EE7B7] shrink-0" aria-hidden="true" />
                  <span>
                    <strong>Pay Active (-{viewerPlayer.activePayDiscount.amount}):</strong> Select an
                    eligible card from your hand to play with this Pay discount.
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => dispatch({ type: 'CANCEL_PAY', player: viewerSeat })}
                  className="inline-flex items-center gap-1 rounded border border-[#6EE7B7]/60 bg-[#0F172A]/85 px-2.5 py-0.5 text-[11px] font-semibold text-[#A7F3D0] hover:border-[#A7F3D0] hover:text-white cursor-pointer whitespace-nowrap"
                >
                  <X className="h-3 w-3" aria-hidden="true" />
                  <span>Cancel Pay (Esc)</span>
                </button>
              </div>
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

            {/* Your Interactive Hand Dock (or compact observer strip in Spectator / AI vs AI mode) */}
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
                promptCandidatesByIndex={viewerHandPromptMap}
                selectedPromptIds={selectedPromptIds}
                isCostPrompt={Boolean(promptTargetIdx?.isCostPrompt)}
                onPromptCandidateClick={handleTogglePromptCandidateId}
                isDraggingAny={isDraggingAction}
                onHandDragStart={handleHandDragStart}
                onHandDragEnd={handleHandDragEnd}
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
                  // Keep drawer steady (no forced pop-open layout shift on hand selection!)
                  if (idx !== null && drawerOpen) {
                    setDrawerTab('inspector');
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
            className={`w-full lg:w-[340px] xl:w-[360px] shrink-0 lg:sticky ${
              showPinnedBotPlaybackDock ? 'lg:top-[102px]' : 'lg:top-[58px]'
            }`}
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

              {/* TAB 1: INSPECTOR (strictly zero art preview per Hard UI Guardrail #1!) */}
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
                    (() => {
                      const zTok = resolveTokenFace({
                        card: inspectedZoneCard.card,
                        cardCatalog,
                      });
                      const zActive = zTok.activeFaceCard;
                      return (
                        <div className="rounded-md border border-[#334155] bg-[#0F172A] p-3 space-y-2 text-xs">
                          <div className="flex items-start justify-between gap-2">
                            <div className="space-y-0.5 min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <h3 className="text-sm font-semibold text-[#F8FAFC]">
                                  {zTok.displayName}
                                </h3>
                                <span className="rounded border border-[#334155] bg-[#1E293B] px-1.5 py-0.5 font-mono text-[10px] text-[#E2E8F0]">
                                  {zTok.displayType}
                                </span>
                                {zTok.isToken && (
                                  <span className="rounded border border-[#D97706]/60 bg-[#D97706]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#FDE68A]">
                                    Token
                                  </span>
                                )}
                                {!zTok.isToken && isCardUnique(inspectedZoneCard.card) && (
                                  <span className="rounded border border-[#F59E0B]/70 bg-[#F59E0B]/15 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#FDE68A]">
                                    Unique
                                  </span>
                                )}
                              </div>
                              <p className="font-mono text-[10px] text-[#94A3B8]">
                                {inspectedZoneCard.ownerName} · {inspectedZoneCard.zoneLabel} ·{' '}
                                {zTok.isToken
                                  ? `${zTok.tokenBadge ?? zTok.displayName}${
                                      zTok.otherSideCard ? ` (↺ ${zTok.otherSideCard.name})` : ''
                                    }`
                                  : inspectedZoneCard.card.id}{' '}
                                · {zActive.faction}
                                {zActive.loyaltyLevel !== null ? ` L${zActive.loyaltyLevel}` : ''}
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
                              Cost {zActive.cost || '0'}
                            </span>
                            <span className="rounded border border-[#334155] bg-[#1E293B] px-1.5 py-0.5">
                              {zActive.atk ?? '—'}/{zActive.hp ?? '—'}
                            </span>
                            <span className="rounded border border-[#D97706]/55 bg-[#78350F]/25 px-1.5 py-0.5 text-[#FBBF24]">
                              SPD {zActive.spd ?? 0}
                            </span>
                            {zActive.dur !== null && (
                              <span className="rounded border border-[#0284C7]/55 bg-[#0C4A6E]/30 px-1.5 py-0.5 text-[#38BDF8]">
                                DUR {zActive.dur}
                              </span>
                            )}
                            {!zTok.isToken && isCardRepliable(inspectedZoneCard.card) && (
                              <span className="rounded border border-[#A78BFA]/50 bg-[#1E1B4B]/60 px-1.5 py-0.5 text-[#DDD6FE]">
                                (Re)
                              </span>
                            )}
                          </div>

                          {zTok.displayEffects && (
                            <div className="rounded border border-[#334155]/80 bg-[#1E293B]/65 px-2.5 py-2 text-xs leading-relaxed text-[#CBD5E1]">
                              <FormattedEffectText
                                text={zTok.displayEffects}
                                layout={zActive.layout}
                                isKeywordsCard={isKeywordsReferenceCard(zActive)}
                              />
                            </div>
                          )}

                          {zTok.otherSideCard && (
                            <TokenOtherSideDetails
                              heading={zTok.otherSideHeading ?? 'Other Side (Original Card)'}
                              card={zTok.otherSideCard}
                            />
                          )}
                        </div>
                      );
                    })()
                  ) : (
                    <div className="rounded-md border border-dashed border-[#334155] bg-[#0F172A]/60 px-3 py-6 text-center text-xs text-[#94A3B8] space-y-1">
                      <p className="font-medium text-[#CBD5E1]">No Card Selected</p>
                      <p>
                        Hover any card for an instant preview, or click any board/zone card to
                        inspect live stats, tokens &amp; Other Side details.
                      </p>
                    </div>
                  )}
                </div>
              )}

              {/* TAB 2: LOG */}
              {drawerTab === 'log' && (
                <div className="space-y-2">
                  <div
                    role="group"
                    aria-label="Filter action log"
                    className="flex flex-wrap items-center gap-1 text-[11px]"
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

              {/* TAB 3: ZONES */}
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

                    const formatZoneEntryLabel = (c: CardDefinition): string => {
                      if (isHiddenCard(c)) return 'Hidden Card (Face-Down)';
                      const tok = resolveTokenFace({ card: c, cardCatalog });
                      if (tok.isToken) {
                        return tok.otherSideCard
                          ? `${tok.tokenBadge ?? tok.displayName} (↺ ${tok.otherSideCard.name})`
                          : tok.displayName;
                      }
                      return c.name;
                    };

                    const renderZoneCardRow = (
                      c: CardDefinition,
                      zoneLabel: string,
                      rowKey: string,
                      textToneClass = 'text-[#CBD5E1]',
                      rightBadge?: string
                    ) => {
                      const hidden = isHiddenCard(c);
                      const tok = hidden ? null : resolveTokenFace({ card: c, cardCatalog });
                      return (
                        <li
                          key={rowKey}
                          onMouseEnter={(e) => {
                            if (hidden) return;
                            setHoveredZoneRowKey(rowKey);
                            zoneRowHover.onMouseEnter(e);
                          }}
                          onMouseLeave={() => {
                            if (hoveredZoneRowKey === rowKey) setHoveredZoneRowKey(null);
                            zoneRowHover.onMouseLeave();
                          }}
                          onPointerDown={zoneRowHover.onPointerDown}
                        >
                          {tok && hoveredZoneRowKey === rowKey && (
                            <MatchCardHoverPortal
                              anchor={zoneRowHover.anchor}
                              card={tok.activeFaceCard}
                              otherSideCard={tok.otherSideCard}
                              otherSideLabel={tok.otherSideHeading}
                              activeSideLabel={tok.activeSideLabel ?? undefined}
                              caption={`${zpName} · ${zoneLabel}`}
                            />
                          )}
                          {hidden ? (
                            <div className="w-full flex items-center justify-between gap-2 rounded px-1.5 py-0.5 text-[11px] text-[#94A3B8]">
                              <span className="truncate italic">Face-Down Set-Aside Card</span>
                              <span className="font-mono text-[10px] text-[#64748B] shrink-0">
                                1 CN
                              </span>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() => inspectFromZone(c, zoneLabel)}
                              className={`w-full flex items-center justify-between gap-2 rounded px-1.5 py-0.5 text-left text-[11px] ${textToneClass} hover:bg-[#1E293B] hover:text-[#F8FAFC] cursor-pointer`}
                            >
                              <span className="truncate">{formatZoneEntryLabel(c)}</span>
                              <span className="font-mono text-[10px] text-[#64748B] shrink-0">
                                {rightBadge ??
                                  (c.isMpCard
                                    ? 'MP'
                                    : c.faceState === 'VOID'
                                      ? 'Void'
                                      : c.cost || '0')}
                              </span>
                            </button>
                          )}
                        </li>
                      );
                    };

                    return (
                      <div className="max-h-[calc(100vh-200px)] overflow-y-auto space-y-2.5 pr-0.5 text-xs">
                        {/* Deck Summary */}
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
                              <span className="truncate">
                                Top: {formatZoneEntryLabel(topCard)}
                              </span>
                              <span className="font-mono text-[10px] shrink-0">{topCard.id}</span>
                            </button>
                          ) : (
                            <p className="text-[11px] text-[#64748B]">Deck order is hidden.</p>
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
                              {zp.discard.map((c, i) =>
                                renderZoneCardRow(c, 'Discard', `z-disc-${c.id}-${i}`)
                              )}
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
                              {zp.oblivion.map((c, i) =>
                                renderZoneCardRow(
                                  c,
                                  'Oblivion',
                                  `z-obl-${c.id}-${i}`,
                                  'text-[#DDD6FE]'
                                )
                              )}
                            </ul>
                          )}
                        </div>

                        {/* Permanently Removed from Game */}
                        <div
                          className={`rounded-md border bg-[#0F172A] p-2.5 space-y-1.5 ${
                            zonesFocus === 'removed' ? 'border-[#D97706]' : 'border-[#334155]'
                          }`}
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-[#F8FAFC]">Removed from Game</span>
                            <span className="font-mono text-[11px] tabular-nums text-[#94A3B8]">
                              {zp.removedFromGame.length}
                            </span>
                          </div>
                          {zp.removedFromGame.length === 0 ? (
                            <p className="text-[11px] text-[#64748B]">Empty</p>
                          ) : (
                            <ul className="space-y-1 max-h-44 overflow-y-auto">
                              {zp.removedFromGame.map((c, i) =>
                                renderZoneCardRow(
                                  c,
                                  'Removed from Game',
                                  `z-rem-${c.id}-${i}`,
                                  'text-[#FDA4AF]'
                                )
                              )}
                            </ul>
                          )}
                        </div>

                        {/* Chronites [L4] Set-Aside CN */}
                        {(zp.chroniteSetAsideCards.length > 0 ||
                          zonesFocus === 'setAside' ||
                          hasFactionAccess(zp, 'Chronites', 4, undefined, state)) && (
                          <div
                            className={`rounded-md border bg-[#0F172A] p-2.5 space-y-1.5 ${
                              zonesFocus === 'setAside'
                                ? 'border-[#D97706]'
                                : 'border-[#C084FC]/45'
                            }`}
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-semibold text-[#F3E8FF]">CN Set-Aside</span>
                              <span className="font-mono text-[11px] tabular-nums text-[#E9D5FF]">
                                {zp.chroniteSetAsideCards.length} CN
                              </span>
                            </div>
                            {zp.chroniteSetAsideCards.length === 0 ? (
                              <p className="text-[11px] text-[#64748B]">None remaining</p>
                            ) : (
                              <ul className="space-y-1 max-h-40 overflow-y-auto">
                                {zp.chroniteSetAsideCards.map((c, i) =>
                                  renderZoneCardRow(
                                    c,
                                    'CN Set-Aside',
                                    `z-cn-sa-${c.id}-${i}`,
                                    'text-[#E9D5FF]',
                                    '1 CN'
                                  )
                                )}
                              </ul>
                            )}
                          </div>
                        )}

                        {/* Orphans */}
                        {zp.orphans.length > 0 && (
                          <div className="rounded-md border border-[#F59E0B]/40 bg-[#0F172A] p-2.5 space-y-1">
                            <p className="font-mono text-[10px] font-semibold text-[#FCD34D]">
                              Orphans ({zp.orphans.length} — destroyed at End)
                            </p>
                            <ul className="space-y-0.5">
                              {zp.orphans.map((c, i) =>
                                renderZoneCardRow(
                                  c,
                                  'Orphans',
                                  `z-orph-${c.id}-${i}`,
                                  'text-[#FDE68A]',
                                  c.id
                                )
                              )}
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
