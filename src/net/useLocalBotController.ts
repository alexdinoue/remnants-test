import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getOpponentPromptLabel, projectStateForSeat } from '../engine/projection';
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
import { getBotByName } from '../sim/bots';
import { getLegalActions } from '../sim/legalActions';
import type { MatchController, SoloBotBrain } from './matchController';

export interface UseLocalBotControllerOptions {
  playerDeck: DeckList;
  botDeck: DeckList;
  viewerSeat?: PlayerId;
  firstPlayer?: PlayerId;
  botBrain: SoloBotBrain;
  cardCatalog: Map<string, CardDefinition>;
  initialSeed?: number;
  stepDelayMs?: number;
  playerName?: string;
  fullControl?: boolean;
  onExitMatch?: () => void;
}

interface LocalBotMatchBundle {
  rawState: MatchState;
  viewerSnapshots: MatchState[];
}

const DEFAULT_STEP_DELAY_MS = 520;
const AUTO_PASS_DELAY_MS = 280;
const MAX_VIEWER_UNDO_SNAPSHOTS = 40;

function formatBotDisplayName(brain: SoloBotBrain): string {
  switch (brain) {
    case 'hybrid':
      return 'Hybrid Bot';
    case 'random':
      return 'Random Bot';
    case 'heuristic':
    default:
      return 'Heuristic Bot';
  }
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
  botBrain,
  cardCatalog,
  initialSeed,
  stepDelayMs = DEFAULT_STEP_DELAY_MS,
  playerName = 'You',
  fullControl = false,
  onExitMatch,
}: UseLocalBotControllerOptions): MatchController {
  const botSeat = otherPlayer(viewerSeat);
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

  const [{ rawState, viewerSnapshots }, setBundle] = useState<LocalBotMatchBundle>(() => ({
    rawState: startFreshMatch(
      playerDeck,
      botDeck,
      viewerSeat,
      firstPlayer,
      seedRef.current,
      cardCatalog
    ),
    viewerSnapshots: [],
  }));

  const bot = useMemo(() => getBotByName(botBrain), [botBrain]);
  const playerNames = useMemo<Record<PlayerId, string>>(() => {
    const botLabel = formatBotDisplayName(botBrain);
    return viewerSeat === 'P1'
      ? { P1: playerName, P2: botLabel }
      : { P1: botLabel, P2: playerName };
  }, [viewerSeat, playerName, botBrain]);

  const legalInfo = useMemo(() => {
    if (rawState.stage === 'PRE_GAME' || rawState.stage === 'GAME_OVER') {
      return { actor: null as PlayerId | null, actions: [] as MatchAction[] };
    }
    return getLegalActions(rawState, cardCatalog);
  }, [rawState, cardCatalog]);

  const isBotTurnToAct = legalInfo.actor === botSeat && legalInfo.actions.length > 0;

  // In default mode, automatically pass Reply Chain priority when the viewer
  // has zero legal responses (only PASS_PRIORITY is available).
  const viewerOnlyHasForcedPass =
    !fullControl &&
    (rawState.stage === 'ACTIVE' || rawState.stage === 'GS_USE') &&
    rawState.replyChain.active &&
    rawState.pendingPrompt === null &&
    legalInfo.actor === viewerSeat &&
    legalInfo.actions.length === 1 &&
    legalInfo.actions[0].type === 'PASS_PRIORITY';

  // Bot automatic step timer
  useEffect(() => {
    if (!isBotTurnToAct) return;

    const timer = window.setTimeout(() => {
      setBundle((prev) => {
        const cur = prev.rawState;
        if (cur.stage === 'PRE_GAME' || cur.stage === 'GAME_OVER') return prev;
        const legal = getLegalActions(cur, cardCatalog);
        if (legal.actor !== botSeat || legal.actions.length === 0) return prev;

        const chosen = bot.chooseAction(
          cur,
          legal.actions,
          botSeat,
          nextBotFloat,
          cardCatalog
        );
        let next = dispatchMatchAction(cur, chosen, cardCatalog);
        if (next.lastError) {
          for (const fallback of legal.actions) {
            const attempt = dispatchMatchAction(cur, fallback, cardCatalog);
            if (!attempt.lastError) {
              next = attempt;
              break;
            }
          }
        }
        return { rawState: next, viewerSnapshots: prev.viewerSnapshots };
      });
    }, stepDelayMs);

    return () => window.clearTimeout(timer);
  }, [isBotTurnToAct, rawState, botSeat, bot, cardCatalog, nextBotFloat, stepDelayMs]);

  // Smooth auto-pass for empty viewer Reply Windows (unless Full Control is enabled)
  useEffect(() => {
    if (!viewerOnlyHasForcedPass) return;

    const lastStackItem =
      rawState.replyChain.items.length > 0
        ? rawState.replyChain.items[rawState.replyChain.items.length - 1]
        : null;
    const delay = lastStackItem?.actor === viewerSeat ? 60 : AUTO_PASS_DELAY_MS;

    const timer = window.setTimeout(() => {
      setBundle((prev) => {
        const cur = prev.rawState;
        if (
          (cur.stage !== 'ACTIVE' && cur.stage !== 'GS_USE') ||
          !cur.replyChain.active ||
          cur.pendingPrompt !== null ||
          cur.priorityPlayer !== viewerSeat
        ) {
          return prev;
        }
        const legal = getLegalActions(cur, cardCatalog);
        if (
          legal.actor !== viewerSeat ||
          legal.actions.length !== 1 ||
          legal.actions[0].type !== 'PASS_PRIORITY'
        ) {
          return prev;
        }
        const next = dispatchMatchAction(
          cur,
          { type: 'PASS_PRIORITY', player: viewerSeat },
          cardCatalog
        );
        return { rawState: next, viewerSnapshots: prev.viewerSnapshots };
      });
    }, delay);

    return () => window.clearTimeout(timer);
  }, [viewerOnlyHasForcedPass, rawState, viewerSeat, cardCatalog]);

  const dispatch = useCallback(
    (action: MatchAction) => {
      setBundle((prev) => {
        const cur = prev.rawState;
        if (cur.stage === 'GAME_OVER') return prev;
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
          };
        }
        return { rawState: next, viewerSnapshots: prev.viewerSnapshots };
      });
    },
    [cardCatalog]
  );

  const onUndo = useCallback(() => {
    setBundle((prev) => {
      if (prev.viewerSnapshots.length === 0) return prev;
      const target = prev.viewerSnapshots[prev.viewerSnapshots.length - 1];
      return {
        rawState: target,
        viewerSnapshots: prev.viewerSnapshots.slice(0, -1),
      };
    });
  }, []);

  const onConcede = useCallback(() => {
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
          winner: botSeat,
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
      };
    });
  }, [botSeat, playerNames, viewerSeat]);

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
    });
  }, [playerDeck, botDeck, viewerSeat, firstPlayer, cardCatalog]);

  const projectedState = useMemo(
    () => projectStateForSeat(rawState, viewerSeat),
    [rawState, viewerSeat]
  );

  const opponentPromptLabel = useMemo(() => {
    const baseLabel = getOpponentPromptLabel(rawState, viewerSeat);
    if (baseLabel) return baseLabel;
    if (isBotTurnToAct) {
      if (rawState.stage === 'MULLIGAN') return `${playerNames[botSeat]} is mulliganing…`;
      if (rawState.stage === 'GS_USE') return `${playerNames[botSeat]} is checking GS (Use)…`;
      if (rawState.replyChain.active) return `${playerNames[botSeat]} is considering a reply…`;
      return `${playerNames[botSeat]} is thinking…`;
    }
    return null;
  }, [rawState, viewerSeat, isBotTurnToAct, playerNames, botSeat]);

  return {
    state: projectedState,
    viewerSeat,
    mode: 'solo-bot',
    connectionStatus: 'connected',
    opponentConnected: true,
    opponentPromptLabel,
    playerNames,
    dispatch,
    canUndo: viewerSnapshots.length > 0,
    onUndo,
    onConcede,
    onRematch,
    onExitMatch,
  };
}
