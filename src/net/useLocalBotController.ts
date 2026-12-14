import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  getOpponentPromptLabel,
  projectStateForObserver,
  projectStateForSeat,
} from '../engine/projection';
import {
  createInitialMatchState,
  dispatchMatchAction,
  otherPlayer,
} from '../engine/reducer';
import type {
  CardDefinition,
  DeckList,
  EngineEvent,
  MatchAction,
  MatchState,
  PlayerId,
} from '../engine/types';
import { getBotByName, type SimBot } from '../sim/bots';
import { getLegalActions } from '../sim/legalActions';
import {
  DEFAULT_BOT_BRAIN,
  formatBotBrainDisplayName,
  resolveBotLabBrain,
  type BotLabBrain,
  type MatchController,
  type SoloBotBrain,
} from './matchController';

export interface UseLocalBotControllerOptions {
  playerDeck: DeckList;
  botDeck: DeckList;
  viewerSeat?: PlayerId;
  firstPlayer?: PlayerId;
  /** Solo opponent brain (and default brain for AI vs AI if p1BotBrain/p2BotBrain are omitted). */
  botBrain?: SoloBotBrain;
  /** When true, both P1 and P2 are driven by Bot Lab generational bots for AI vs AI observation. */
  botVsBot?: boolean;
  /** Bot Lab generation assigned to P1 in AI vs AI mode (defaults to botBrain ?? 'champion'). */
  p1BotBrain?: SoloBotBrain;
  /** Bot Lab generation assigned to P2 in AI vs AI mode (defaults to botBrain ?? 'champion'). */
  p2BotBrain?: SoloBotBrain;
  cardCatalog: Map<string, CardDefinition>;
  initialSeed?: number;
  stepDelayMs?: number;
  initialPaused?: boolean;
  /** In AI vs AI mode, defaults to true so both bots' hands can be observed simultaneously. */
  initialRevealAllHands?: boolean;
  playerName?: string;
  p1Name?: string;
  p2Name?: string;
  fullControl?: boolean;
  onExitMatch?: () => void;
}

interface LocalBotMatchBundle {
  rawState: MatchState;
  viewerSnapshots: MatchState[];
  lastBotCadence: BotCadenceContext | null;
}

const DEFAULT_STEP_DELAY_MS = 520;
const DEFAULT_BOT_VS_BOT_STEP_DELAY_MS = 380;
const AUTO_PASS_DELAY_MS = 280;
const MAX_VIEWER_UNDO_SNAPSHOTS = 40;

export interface BotCadenceContext {
  lastAction: MatchAction | null;
  resolvedReplyChain: boolean;
}

/**
 * Computes human-cadence adaptive step delay scaled around `baseDelayMs`:
 * - Fast speed (`<= 150ms`) stays snappy (`<= baseDelayMs`) for rapid observation.
 * - Resource/Crowd taps, setup conversions, and empty phase/pass steps run at a crisp `~0.45x` beat.
 * - Card plays, declared attacks, activated card abilities, and stack resolutions hold a fuller `~1.35x` beat.
 */
export function computeAdaptiveBotStepDelayMs(
  baseDelayMs: number,
  cadence?: BotCadenceContext | null
): number {
  const clampedBase = Math.max(20, Math.round(baseDelayMs));
  const lastAction = cadence?.lastAction ?? null;
  const resolvedReplyChain = Boolean(cadence?.resolvedReplyChain);

  if (!lastAction) {
    return clampedBase;
  }

  const isMajorBoardBeat =
    resolvedReplyChain ||
    lastAction.type === 'PLAY_FROM_HAND' ||
    lastAction.type === 'PLAY_CARD' ||
    lastAction.type === 'DECLARE_ATTACK' ||
    lastAction.type === 'ACTIVATE_BOARD_ABILITY' ||
    lastAction.type === 'ACTIVATE_HAND_ABILITY' ||
    lastAction.type === 'ACTIVATE_OBLIVION_ABILITY' ||
    lastAction.type === 'ACTIVATE_DISCARD_ABILITY';

  const isQuickSetupOrAdvanceBeat =
    !resolvedReplyChain &&
    (lastAction.type === 'CONVERT_HAND_CARD_TO_MP' ||
      lastAction.type === 'ATTACH_MP_TO_BOARD_CARD' ||
      lastAction.type === 'ATTACH_MP_BATCH' ||
      lastAction.type === 'OPEN_ATTACH_MP_PROMPT' ||
      lastAction.type === 'EXHAUST_CROWD_MEMBER' ||
      lastAction.type === 'TRANSFER_MACHINE_POWER' ||
      lastAction.type === 'ACTIVATE_FACTION_RULE' ||
      lastAction.type === 'ADVANCE_PHASE' ||
      lastAction.type === 'PASS_PRIORITY' ||
      lastAction.type === 'PASS_GS_USE' ||
      lastAction.type === 'SUBMIT_MULLIGAN');

  if (clampedBase <= 150) {
    if (isQuickSetupOrAdvanceBeat) {
      return Math.max(20, Math.round(clampedBase * 0.6));
    }
    return clampedBase;
  }

  if (isMajorBoardBeat) {
    return Math.round(clampedBase * 1.35);
  }
  if (isQuickSetupOrAdvanceBeat) {
    return Math.max(90, Math.round(clampedBase * 0.45));
  }
  return clampedBase;
}

/**
 * Resolves a requested Bot Lab brain identifier to a `SimBot` instance while guaranteeing
 * retired legacy bots ('heuristic' and 'random') are never selected — even if an unregistered
 * future `gen-###` string hits `getBotByName`'s default fallback before Track 1 registers it.
 */
export function getResolvedBotLabInstance(brain?: string | null): {
  brain: BotLabBrain;
  bot: SimBot;
} {
  const resolved = resolveBotLabBrain(brain);
  const candidate = getBotByName(resolved);
  if (candidate.name === 'heuristic' || candidate.name === 'random') {
    return {
      brain: DEFAULT_BOT_BRAIN,
      bot: getBotByName(DEFAULT_BOT_BRAIN),
    };
  }
  return {
    brain: resolved,
    bot: candidate,
  };
}

function startFreshMatch(
  playerDeck: DeckList,
  botDeck: DeckList,
  viewerSeat: PlayerId,
  firstPlayer: PlayerId,
  seed: number,
  cardCatalog: Map<string, CardDefinition>
): MatchState {
  const base = createInitialMatchState(undefined, undefined, 'MATCH');
  const p1Deck = viewerSeat === 'P1' ? playerDeck : botDeck;
  const p2Deck = viewerSeat === 'P1' ? botDeck : playerDeck;
  return dispatchMatchAction(
    base,
    {
      type: 'START_MATCH',
      p1Deck,
      p2Deck,
      firstPlayer,
      seed,
    },
    cardCatalog
  );
}

export function useLocalBotController({
  playerDeck,
  botDeck,
  viewerSeat = 'P1',
  firstPlayer = 'P1',
  botBrain = DEFAULT_BOT_BRAIN,
  botVsBot = false,
  p1BotBrain,
  p2BotBrain,
  cardCatalog,
  initialSeed,
  stepDelayMs,
  initialPaused = false,
  initialRevealAllHands,
  playerName = 'You',
  p1Name,
  p2Name,
  fullControl = false,
  onExitMatch,
}: UseLocalBotControllerOptions): MatchController {
  const soloOpponentSeat = otherPlayer(viewerSeat);
  const defaultDelay =
    stepDelayMs ?? (botVsBot ? DEFAULT_BOT_VS_BOT_STEP_DELAY_MS : DEFAULT_STEP_DELAY_MS);

  const [botPaused, setBotPaused] = useState<boolean>(initialPaused);
  const [activeStepDelayMs, setActiveStepDelayMs] = useState<number>(defaultDelay);
  const [revealAllHands, setRevealAllHands] = useState<boolean>(
    initialRevealAllHands ?? botVsBot
  );

  useEffect(() => {
    if (stepDelayMs !== undefined) {
      setActiveStepDelayMs(stepDelayMs);
    }
  }, [stepDelayMs]);

  const seedRef = useRef<number>(
    initialSeed ?? (((Date.now() ^ 0x5eed1234) >>> 0) % 90_000_000) + 10_000_000
  );
  const botRngRef = useRef<number>((seedRef.current ^ 0x9e3779b9) >>> 0);

  const nextBotFloat = useCallback(() => {
    let t = (botRngRef.current += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }, []);

  const [{ rawState, viewerSnapshots, lastBotCadence }, setBundle] = useState<LocalBotMatchBundle>(() => ({
    rawState: startFreshMatch(
      playerDeck,
      botDeck,
      viewerSeat,
      firstPlayer,
      seedRef.current,
      cardCatalog
    ),
    viewerSnapshots: [],
    lastBotCadence: null,
  }));

  const seatBots = useMemo<Partial<Record<PlayerId, { brain: BotLabBrain; bot: SimBot }>>>(() => {
    if (botVsBot) {
      return {
        P1: getResolvedBotLabInstance(p1BotBrain ?? botBrain),
        P2: getResolvedBotLabInstance(p2BotBrain ?? botBrain),
      };
    }
    return {
      [soloOpponentSeat]: getResolvedBotLabInstance(botBrain),
    };
  }, [botVsBot, p1BotBrain, p2BotBrain, botBrain, soloOpponentSeat]);

  const botBrains = useMemo<Partial<Record<PlayerId, BotLabBrain>>>(() => {
    const map: Partial<Record<PlayerId, BotLabBrain>> = {};
    if (seatBots.P1) map.P1 = seatBots.P1.brain;
    if (seatBots.P2) map.P2 = seatBots.P2.brain;
    return map;
  }, [seatBots]);

  const playerNames = useMemo<Record<PlayerId, string>>(() => {
    if (botVsBot) {
      const p1Label = p1Name ?? `P1 · ${formatBotBrainDisplayName(seatBots.P1?.brain)}`;
      const p2Label = p2Name ?? `P2 · ${formatBotBrainDisplayName(seatBots.P2?.brain)}`;
      return { P1: p1Label, P2: p2Label };
    }
    const oppLabel = formatBotBrainDisplayName(seatBots[soloOpponentSeat]?.brain);
    return viewerSeat === 'P1'
      ? { P1: p1Name ?? playerName, P2: p2Name ?? oppLabel }
      : { P1: p1Name ?? oppLabel, P2: p2Name ?? playerName };
  }, [botVsBot, p1Name, p2Name, playerName, seatBots, soloOpponentSeat, viewerSeat]);

  const legalInfo = useMemo(() => {
    if (rawState.stage === 'PRE_GAME' || rawState.stage === 'GAME_OVER') {
      return { actor: null as PlayerId | null, actions: [] as MatchAction[] };
    }
    return getLegalActions(rawState, cardCatalog);
  }, [rawState, cardCatalog]);

  const activeBotActor: PlayerId | null =
    legalInfo.actor !== null &&
    legalInfo.actions.length > 0 &&
    seatBots[legalInfo.actor] !== undefined
      ? legalInfo.actor
      : null;

  const isBotTurnToAct = activeBotActor !== null;

  const executeSingleBotAction = useCallback(() => {
    setBundle((prev) => {
      const cur = prev.rawState;
      if (cur.stage === 'PRE_GAME' || cur.stage === 'GAME_OVER') return prev;
      const legal = getLegalActions(cur, cardCatalog);
      if (!legal.actor || legal.actions.length === 0) return prev;
      const entry = seatBots[legal.actor];
      if (!entry) return prev;

      const chosen = entry.bot.chooseAction(
        cur,
        legal.actions,
        legal.actor,
        nextBotFloat,
        cardCatalog
      );
      const wasReplyChainActive = cur.replyChain.active;
      let usedAction: MatchAction = chosen;
      let next = dispatchMatchAction(cur, chosen, cardCatalog);
      if (next.lastError) {
        for (const fallback of legal.actions) {
          const attempt = dispatchMatchAction(cur, fallback, cardCatalog);
          if (!attempt.lastError) {
            next = attempt;
            usedAction = fallback;
            break;
          }
        }
      }
      const nextCadence: BotCadenceContext = {
        lastAction: usedAction,
        resolvedReplyChain: wasReplyChainActive && !next.replyChain.active,
      };
      if (!next.lastError && next !== cur && botVsBot) {
        const snaps =
          prev.viewerSnapshots.length >= MAX_VIEWER_UNDO_SNAPSHOTS
            ? prev.viewerSnapshots.slice(
                prev.viewerSnapshots.length - MAX_VIEWER_UNDO_SNAPSHOTS + 1
              )
            : prev.viewerSnapshots;
        return {
          rawState: next,
          viewerSnapshots: [...snaps, cur],
          lastBotCadence: nextCadence,
        };
      }
      return {
        rawState: next,
        viewerSnapshots: prev.viewerSnapshots,
        lastBotCadence: nextCadence,
      };
    });
  }, [cardCatalog, seatBots, nextBotFloat, botVsBot]);

  // In Solo vs Bot default mode, automatically pass Reply Chain priority or empty GS_USE when the
  // human viewer has zero legal choices (only PASS_PRIORITY or PASS_GS_USE is available).
  const viewerForcedPassType: 'PASS_PRIORITY' | 'PASS_GS_USE' | null =
    !botVsBot &&
    !fullControl &&
    rawState.pendingPrompt === null &&
    legalInfo.actor === viewerSeat &&
    legalInfo.actions.length === 1
      ? (rawState.stage === 'ACTIVE' || rawState.stage === 'GS_USE') &&
          rawState.replyChain.active &&
          legalInfo.actions[0].type === 'PASS_PRIORITY'
        ? 'PASS_PRIORITY'
        : rawState.stage === 'GS_USE' &&
            !rawState.replyChain.active &&
            legalInfo.actions[0].type === 'PASS_GS_USE'
          ? 'PASS_GS_USE'
          : null
      : null;

  const effectiveBotDelayMs = useMemo(
    () => computeAdaptiveBotStepDelayMs(activeStepDelayMs, lastBotCadence),
    [activeStepDelayMs, lastBotCadence]
  );

  // Bot automatic step timer (honors pause state & adaptive human cadence in both Solo and AI vs AI)
  useEffect(() => {
    if (!isBotTurnToAct || botPaused) return;

    const timer = window.setTimeout(() => {
      executeSingleBotAction();
    }, effectiveBotDelayMs);

    return () => window.clearTimeout(timer);
  }, [isBotTurnToAct, botPaused, rawState, executeSingleBotAction, effectiveBotDelayMs]);

  // Smooth auto-pass for empty human viewer Reply / GS_USE Windows (unless Full Control is enabled)
  useEffect(() => {
    if (!viewerForcedPassType) return;

    const lastStackItem =
      rawState.replyChain.items.length > 0
        ? rawState.replyChain.items[rawState.replyChain.items.length - 1]
        : null;
    const delay =
      viewerForcedPassType === 'PASS_GS_USE' || lastStackItem?.actor === viewerSeat
        ? 60
        : AUTO_PASS_DELAY_MS;

    const timer = window.setTimeout(() => {
      setBundle((prev) => {
        const cur = prev.rawState;
        if (cur.pendingPrompt !== null || cur.priorityPlayer !== viewerSeat) {
          return prev;
        }
        const legal = getLegalActions(cur, cardCatalog);
        if (legal.actor !== viewerSeat || legal.actions.length !== 1) {
          return prev;
        }
        const onlyType = legal.actions[0].type;
        if (
          onlyType === 'PASS_PRIORITY' &&
          (cur.stage === 'ACTIVE' || cur.stage === 'GS_USE') &&
          cur.replyChain.active
        ) {
          const next = dispatchMatchAction(
            cur,
            { type: 'PASS_PRIORITY', player: viewerSeat },
            cardCatalog
          );
          return {
            rawState: next,
            viewerSnapshots: prev.viewerSnapshots,
            lastBotCadence: prev.lastBotCadence,
          };
        }
        if (onlyType === 'PASS_GS_USE' && cur.stage === 'GS_USE' && !cur.replyChain.active) {
          const next = dispatchMatchAction(
            cur,
            { type: 'PASS_GS_USE', player: viewerSeat },
            cardCatalog
          );
          return {
            rawState: next,
            viewerSnapshots: prev.viewerSnapshots,
            lastBotCadence: null,
          };
        }
        return prev;
      });
    }, delay);

    return () => window.clearTimeout(timer);
  }, [viewerForcedPassType, rawState, viewerSeat, cardCatalog]);

  const dispatch = useCallback(
    (action: MatchAction) => {
      setBundle((prev) => {
        const cur = prev.rawState;
        if (cur.stage === 'GAME_OVER') return prev;
        if (botVsBot) return prev;
        const next = dispatchMatchAction(cur, action, cardCatalog);
        if (!next.lastError && next !== cur) {
          const snaps =
            prev.viewerSnapshots.length >= MAX_VIEWER_UNDO_SNAPSHOTS
              ? prev.viewerSnapshots.slice(
                  prev.viewerSnapshots.length - MAX_VIEWER_UNDO_SNAPSHOTS + 1
                )
              : prev.viewerSnapshots;
          return {
            rawState: next,
            viewerSnapshots: [...snaps, cur],
            lastBotCadence: null,
          };
        }
        return {
          rawState: next,
          viewerSnapshots: prev.viewerSnapshots,
          lastBotCadence: prev.lastBotCadence,
        };
      });
    },
    [cardCatalog, botVsBot]
  );

  const onUndo = useCallback(() => {
    if (botVsBot) {
      setBotPaused(true);
    }
    setBundle((prev) => {
      if (prev.viewerSnapshots.length === 0) return prev;
      const target = prev.viewerSnapshots[prev.viewerSnapshots.length - 1];
      return {
        rawState: target,
        viewerSnapshots: prev.viewerSnapshots.slice(0, -1),
        lastBotCadence: null,
      };
    });
  }, [botVsBot]);

  const onConcede = useCallback(() => {
    if (botVsBot) return;
    setBundle((prev) => {
      const cur = prev.rawState;
      if (cur.stage === 'GAME_OVER') return prev;
      const reason = `${playerNames[viewerSeat]} conceded the match.`;
      const concedeEvent: EngineEvent = {
        id: cur.nextEventSeq,
        turn: cur.turnNumber,
        phase: cur.phase,
        actor: viewerSeat,
        kind: 'INFO',
        message: reason,
      };
      return {
        rawState: {
          ...cur,
          stage: 'GAME_OVER',
          winner: soloOpponentSeat,
          winReason: reason,
          pendingPrompt: null,
          replyChain: {
            active: false,
            speedFloor: 0,
            items: [],
            passedBy: [],
          },
          lastError: null,
          nextEventSeq: cur.nextEventSeq + 1,
          actionLog: [concedeEvent, ...cur.actionLog],
        },
        viewerSnapshots: prev.viewerSnapshots,
        lastBotCadence: null,
      };
    });
  }, [botVsBot, soloOpponentSeat, playerNames, viewerSeat]);

  const onRematch = useCallback(() => {
    const nextSeed = (((seedRef.current + 7919) >>> 0) % 90_000_000) + 10_000_000;
    seedRef.current = nextSeed;
    botRngRef.current = (nextSeed ^ 0x9e3779b9) >>> 0;
    setBundle({
      rawState: startFreshMatch(
        playerDeck,
        botDeck,
        viewerSeat,
        firstPlayer,
        nextSeed,
        cardCatalog
      ),
      viewerSnapshots: [],
      lastBotCadence: null,
    });
  }, [playerDeck, botDeck, viewerSeat, firstPlayer, cardCatalog]);

  const onToggleBotPause = useCallback(() => {
    setBotPaused((prev) => !prev);
  }, []);

  const onToggleRevealAllHands = useCallback(() => {
    setRevealAllHands((prev) => !prev);
  }, []);

  const projectedState = useMemo(() => {
    if (botVsBot) {
      return revealAllHands
        ? projectStateForObserver(rawState)
        : projectStateForSeat(rawState, 'SPECTATOR');
    }
    return projectStateForSeat(rawState, viewerSeat);
  }, [botVsBot, revealAllHands, rawState, viewerSeat]);

  const opponentPromptLabel = useMemo(() => {
    if (botVsBot) {
      if (!activeBotActor) return null;
      const actorName = playerNames[activeBotActor];
      if (botPaused) return `Paused (${actorName} to act)`;
      if (rawState.stage === 'MULLIGAN') return `${actorName} is mulliganing…`;
      if (rawState.stage === 'GS_USE') return `${actorName} is checking GS (Use)…`;
      if (rawState.pendingPrompt) return `${actorName} is resolving a prompt…`;
      if (rawState.replyChain.active) return `${actorName} is considering a reply…`;
      return `${actorName} is thinking…`;
    }
    const baseLabel = getOpponentPromptLabel(rawState, viewerSeat);
    if (baseLabel) return baseLabel;
    if (activeBotActor) {
      const botLabel = playerNames[activeBotActor];
      if (botPaused) return `Paused (${botLabel} to act)`;
      if (rawState.stage === 'MULLIGAN') return `${botLabel} is mulliganing…`;
      if (rawState.stage === 'GS_USE') return `${botLabel} is checking GS (Use)…`;
      if (rawState.replyChain.active) return `${botLabel} is considering a reply…`;
      return `${botLabel} is thinking…`;
    }
    return null;
  }, [botVsBot, activeBotActor, botPaused, rawState, viewerSeat, playerNames]);

  return {
    state: projectedState,
    viewerSeat,
    mode: 'solo-bot',
    connectionStatus: 'connected',
    opponentConnected: true,
    opponentPromptLabel,
    playerNames,
    isBotVsBot: botVsBot,
    botBrains,
    botPaused,
    isBotPaused: botPaused,
    onToggleBotPause,
    onStepBot: executeSingleBotAction,
    botStepDelayMs: activeStepDelayMs,
    botSpeedMs: activeStepDelayMs,
    onSetBotStepDelayMs: setActiveStepDelayMs,
    onChangeBotSpeed: setActiveStepDelayMs,
    revealAllHands: botVsBot ? revealAllHands : false,
    onToggleRevealAllHands: botVsBot ? onToggleRevealAllHands : undefined,
    dispatch,
    canUndo: viewerSnapshots.length > 0,
    onUndo,
    onConcede: botVsBot ? undefined : onConcede,
    onRematch,
    onExitMatch,
  };
}
