import { nextRandomFloat } from '../engine/decks';
import { createInitialMatchState, dispatchMatchAction } from '../engine/reducer';
import type { CardDefinition, DeckList, MatchState, PlayerId } from '../engine/types';
import { getLegalActions } from './legalActions';
import type { SimBot } from './bots';

export type MatchTermination =
  | 'GAME_OVER'
  | 'TURN_CAP'
  | 'ACTION_CAP'
  | 'STUCK'
  | 'ENGINE_ERROR'
  | 'INVARIANT_VIOLATION';

export interface SingleMatchOptions {
  p1Deck: DeckList;
  p2Deck: DeckList;
  p1Bot: SimBot;
  p2Bot: SimBot;
  cardCatalog: Map<string, CardDefinition>;
  firstPlayer?: PlayerId;
  seed?: number;
  maxTurns?: number;
  maxActions?: number;
  checkInvariants?: boolean;
  fastSim?: boolean;
}

export interface SingleMatchReport {
  seed: number;
  firstPlayer: PlayerId;
  termination: MatchTermination;
  winner: PlayerId | null;
  winReason: string | null;
  turns: number;
  actionsTaken: number;
  p1FinalLife: number;
  p2FinalLife: number;
  p1FinalKingdomLv: number;
  p2FinalKingdomLv: number;
  cardsDrawn: Record<PlayerId, string[]>;
  cardsPlayed: Record<PlayerId, Array<{ cardId: string; turn: number }>>;
  cardsStranded: Record<PlayerId, string[]>;
  errorDetail: string | null;
}

export interface CardTelemetry {
  cardId: string;
  name: string;
  gamesDrawn: number;
  drawnWins: number;
  drawnWinRate: number;
  timesPlayed: number;
  gamesPlayed: number;
  playedWins: number;
  playedWinRate: number;
  avgTurnPlayed: number | null;
  strandedCount: number;
}

export interface BatchSimulationOptions {
  p1Deck: DeckList;
  p2Deck: DeckList;
  p1Bot: SimBot;
  p2Bot: SimBot;
  cardCatalog: Map<string, CardDefinition>;
  games: number;
  baseSeed?: number;
  alternateFirstPlayer?: boolean;
  maxTurns?: number;
  maxActions?: number;
  checkInvariants?: boolean;
}

export interface BatchSimulationReport {
  gamesRequested: number;
  durationMs: number;
  gamesPerSec: number;
  p1DeckName: string;
  p2DeckName: string;
  p1BotName: string;
  p2BotName: string;
  p1Wins: number;
  p2Wins: number;
  unresolved: number;
  p1WinRate: number;
  p2WinRate: number;
  firstPlayerWins: number;
  firstPlayerWinRate: number;
  terminationCounts: Record<MatchTermination, number>;
  winReasonBuckets: Record<string, number>;
  turns: { avg: number; median: number; min: number; max: number };
  avgActionsPerGame: number;
  avgP1FinalLife: number;
  avgP2FinalLife: number;
  p1CardStats: CardTelemetry[];
  p2CardStats: CardTelemetry[];
  sampleFailures: Array<{
    seed: number;
    firstPlayer: PlayerId;
    termination: MatchTermination;
    errorDetail: string | null;
    turns: number;
    actionsTaken: number;
  }>;
}

export function checkStateInvariants(state: MatchState): string | null {
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    if (!Number.isFinite(p.life) || p.life < 0) {
      return `${pid} has invalid life: ${p.life}`;
    }
    if (p.life === 0 && state.stage !== 'GAME_OVER') {
      return `${pid} has 0 life but match stage is ${state.stage}`;
    }
    for (const [rowName, slots] of [
      ['front', p.frontSlots],
      ['back', p.backSlots],
    ] as const) {
      for (let i = 0; i < slots.length; i++) {
        const inst = slots[i];
        if (!inst) continue;
        if (inst.controller !== pid && !inst.customFlags?.occupiesOpponentField) {
          return `${pid} ${rowName}[${i}] (${inst.card.id}) has mismatched controller=${inst.controller}`;
        }
        if (inst.currentAtk !== null && !Number.isFinite(inst.currentAtk)) {
          return `${pid} ${rowName}[${i}] (${inst.card.id}) has NaN ATK`;
        }
        if (inst.currentHp !== null && !Number.isFinite(inst.currentHp)) {
          return `${pid} ${rowName}[${i}] (${inst.card.id}) has NaN HP`;
        }
        if (inst.currentDur !== null && !Number.isFinite(inst.currentDur)) {
          return `${pid} ${rowName}[${i}] (${inst.card.id}) has NaN DUR`;
        }
      }
    }
  }
  return null;
}

function createSeededRng(initialSeed: number): () => number {
  let seed = initialSeed | 0;
  return () => {
    const step = nextRandomFloat(seed);
    seed = step.nextSeed;
    return step.value;
  };
}

export function runSingleMatch(options: SingleMatchOptions): SingleMatchReport {
  const {
    p1Deck,
    p2Deck,
    p1Bot,
    p2Bot,
    cardCatalog,
    firstPlayer = 'P1',
    seed = 20261209,
    maxTurns = 40,
    maxActions = 2600,
    checkInvariants = true,
    fastSim = true,
  } = options;

  const rng = createSeededRng(seed ^ 0x9e3779b9);

  const base = createInitialMatchState(p1Deck.loyalty, p2Deck.loyalty, 'MATCH');
  let state = dispatchMatchAction(
    base,
    {
      type: 'START_MATCH',
      p1Deck,
      p2Deck,
      firstPlayer,
      seed,
      fastSim,
    },
    cardCatalog
  );

  const cardsSeen: Record<PlayerId, Set<string>> = { P1: new Set(), P2: new Set() };
  const cardsPlayed: Record<PlayerId, Array<{ cardId: string; turn: number }>> = {
    P1: [],
    P2: [],
  };

  const recordHands = (s: MatchState) => {
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      for (const c of s.players[pid].hand) {
        cardsSeen[pid].add(c.id);
      }
    }
  };
  recordHands(state);

  let actionsTaken = 0;
  let consecutiveErrors = 0;
  let termination: MatchTermination = 'GAME_OVER';
  let errorDetail: string | null = null;

  while (state.stage !== 'GAME_OVER') {
    if (state.turnNumber > maxTurns) {
      termination = 'TURN_CAP';
      errorDetail = `Exceeded maxTurns (${maxTurns})`;
      break;
    }
    if (actionsTaken >= maxActions) {
      termination = 'ACTION_CAP';
      errorDetail = `Exceeded maxActions (${maxActions}) at Turn ${state.turnNumber} Phase ${state.phase}`;
      break;
    }

    const { actor, actions } = getLegalActions(state, cardCatalog);
    if (!actor || actions.length === 0) {
      termination = 'STUCK';
      errorDetail = `No legal actions at Turn ${state.turnNumber} Stage ${state.stage} Phase ${state.phase} Prompt=${state.pendingPrompt?.kind ?? 'none'}`;
      break;
    }

    const bot = actor === 'P1' ? p1Bot : p2Bot;
    const chosen = bot.chooseAction(state, actions, actor, rng, cardCatalog);

    // Track card plays before dispatch
    let playedCardId: string | null = null;
    if (chosen.type === 'PLAY_FROM_HAND') {
      const handCard = state.players[chosen.player].hand[chosen.handIndex];
      if (handCard) playedCardId = handCard.id;
    }

    const next = dispatchMatchAction(state, chosen, cardCatalog);
    actionsTaken += 1;

    if (next.lastError !== null) {
      consecutiveErrors += 1;
      if (consecutiveErrors >= 5) {
        termination = 'ENGINE_ERROR';
        errorDetail = `Action ${chosen.type} failed repeatedly: ${next.lastError}`;
        break;
      }
      // Fallback: if a chosen non-pass action failed unexpectedly, try ADVANCE_PHASE or PASS_PRIORITY
      const fallback = actions.find(
        (a) => a.type === 'PASS_PRIORITY' || a.type === 'ADVANCE_PHASE' || a.type === 'CANCEL_COST_PROMPT'
      );
      if (fallback && fallback !== chosen) {
        state = dispatchMatchAction(state, fallback, cardCatalog);
        actionsTaken += 1;
        continue;
      }
      termination = 'ENGINE_ERROR';
      errorDetail = `Action ${chosen.type} failed: ${next.lastError}`;
      break;
    }

    consecutiveErrors = 0;
    if (playedCardId) {
      cardsPlayed[actor].push({ cardId: playedCardId, turn: state.turnNumber });
    }
    state = next;
    recordHands(state);

    if (checkInvariants) {
      const invErr = checkStateInvariants(state);
      if (invErr) {
        termination = 'INVARIANT_VIOLATION';
        errorDetail = invErr;
        break;
      }
    }
  }

  return {
    seed,
    firstPlayer,
    termination,
    winner: state.winner,
    winReason: state.winReason,
    turns: state.turnNumber,
    actionsTaken,
    p1FinalLife: state.players.P1.life,
    p2FinalLife: state.players.P2.life,
    p1FinalKingdomLv: state.players.P1.resources.kingdomLv,
    p2FinalKingdomLv: state.players.P2.resources.kingdomLv,
    cardsDrawn: {
      P1: Array.from(cardsSeen.P1),
      P2: Array.from(cardsSeen.P2),
    },
    cardsPlayed,
    cardsStranded: {
      P1: state.players.P1.hand.filter((c) => !c.isMpCard).map((c) => c.id),
      P2: state.players.P2.hand.filter((c) => !c.isMpCard).map((c) => c.id),
    },
    errorDetail,
  };
}

function classifyWinReason(report: SingleMatchReport): string {
  if (report.termination !== 'GAME_OVER') return report.termination;
  const r = (report.winReason ?? '').toLowerCase();
  if (r.includes('hp reached 0')) return 'HP reached 0';
  if (r.includes('empty deck') || r.includes('could not draw')) return 'Deck-out';
  return report.winReason ?? 'Other';
}

function aggregateCardTelemetry(
  reports: SingleMatchReport[],
  playerId: PlayerId,
  cardCatalog: Map<string, CardDefinition>
): CardTelemetry[] {
  const map = new Map<
    string,
    {
      gamesDrawn: number;
      drawnWins: number;
      timesPlayed: number;
      gamesPlayed: number;
      playedWins: number;
      turnSum: number;
      strandedCount: number;
    }
  >();

  const ensure = (id: string) => {
    let entry = map.get(id);
    if (!entry) {
      entry = {
        gamesDrawn: 0,
        drawnWins: 0,
        timesPlayed: 0,
        gamesPlayed: 0,
        playedWins: 0,
        turnSum: 0,
        strandedCount: 0,
      };
      map.set(id, entry);
    }
    return entry;
  };

  for (const r of reports) {
    const won = r.winner === playerId;
    for (const cardId of r.cardsDrawn[playerId]) {
      const e = ensure(cardId);
      e.gamesDrawn += 1;
      if (won) e.drawnWins += 1;
    }

    const playedInThisGame = new Set<string>();
    for (const play of r.cardsPlayed[playerId]) {
      const e = ensure(play.cardId);
      e.timesPlayed += 1;
      e.turnSum += play.turn;
      playedInThisGame.add(play.cardId);
    }
    for (const cardId of playedInThisGame) {
      const e = ensure(cardId);
      e.gamesPlayed += 1;
      if (won) e.playedWins += 1;
    }

    for (const cardId of r.cardsStranded[playerId]) {
      const e = ensure(cardId);
      e.strandedCount += 1;
    }
  }

  return Array.from(map.entries())
    .map(([cardId, e]) => ({
      cardId,
      name: cardCatalog.get(cardId)?.name ?? cardId,
      gamesDrawn: e.gamesDrawn,
      drawnWins: e.drawnWins,
      drawnWinRate: e.gamesDrawn > 0 ? e.drawnWins / e.gamesDrawn : 0,
      timesPlayed: e.timesPlayed,
      gamesPlayed: e.gamesPlayed,
      playedWins: e.playedWins,
      playedWinRate: e.gamesPlayed > 0 ? e.playedWins / e.gamesPlayed : 0,
      avgTurnPlayed: e.timesPlayed > 0 ? e.turnSum / e.timesPlayed : null,
      strandedCount: e.strandedCount,
    }))
    .sort((a, b) => b.timesPlayed - a.timesPlayed || b.drawnWinRate - a.drawnWinRate);
}

export function runBatchSimulation(options: BatchSimulationOptions): BatchSimulationReport {
  const {
    p1Deck,
    p2Deck,
    p1Bot,
    p2Bot,
    cardCatalog,
    games,
    baseSeed = 20261209,
    alternateFirstPlayer = true,
    maxTurns = 40,
    maxActions = 2600,
    checkInvariants = true,
  } = options;

  const startMs = performance.now();
  const reports: SingleMatchReport[] = [];

  for (let i = 0; i < games; i++) {
    const firstPlayer: PlayerId = alternateFirstPlayer && i % 2 === 1 ? 'P2' : 'P1';
    const seed = (baseSeed + i * 7919) | 0;
    reports.push(
      runSingleMatch({
        p1Deck,
        p2Deck,
        p1Bot,
        p2Bot,
        cardCatalog,
        firstPlayer,
        seed,
        maxTurns,
        maxActions,
        checkInvariants,
        fastSim: true,
      })
    );
  }

  const durationMs = Math.max(1, performance.now() - startMs);
  const terminationCounts: Record<MatchTermination, number> = {
    GAME_OVER: 0,
    TURN_CAP: 0,
    ACTION_CAP: 0,
    STUCK: 0,
    ENGINE_ERROR: 0,
    INVARIANT_VIOLATION: 0,
  };
  const winReasonBuckets: Record<string, number> = {};
  const turnList: number[] = [];
  const sampleFailures: BatchSimulationReport['sampleFailures'] = [];

  let p1Wins = 0;
  let p2Wins = 0;
  let firstPlayerWins = 0;
  let totalActions = 0;
  let totalP1Life = 0;
  let totalP2Life = 0;

  for (const r of reports) {
    terminationCounts[r.termination] += 1;
    const bucket = classifyWinReason(r);
    winReasonBuckets[bucket] = (winReasonBuckets[bucket] ?? 0) + 1;
    turnList.push(r.turns);
    totalActions += r.actionsTaken;
    totalP1Life += r.p1FinalLife;
    totalP2Life += r.p2FinalLife;

    if (r.winner === 'P1') p1Wins += 1;
    else if (r.winner === 'P2') p2Wins += 1;
    if (r.winner !== null && r.winner === r.firstPlayer) firstPlayerWins += 1;

    if (
      (r.termination === 'STUCK' ||
        r.termination === 'ENGINE_ERROR' ||
        r.termination === 'INVARIANT_VIOLATION') &&
      sampleFailures.length < 10
    ) {
      sampleFailures.push({
        seed: r.seed,
        firstPlayer: r.firstPlayer,
        termination: r.termination,
        errorDetail: r.errorDetail,
        turns: r.turns,
        actionsTaken: r.actionsTaken,
      });
    }
  }

  turnList.sort((a, b) => a - b);
  const decided = p1Wins + p2Wins;
  const avgTurns = turnList.length > 0 ? turnList.reduce((a, b) => a + b, 0) / turnList.length : 0;
  const medianTurns = turnList.length > 0 ? turnList[Math.floor(turnList.length / 2)] : 0;

  return {
    gamesRequested: games,
    durationMs: Math.round(durationMs),
    gamesPerSec: Number(((games / durationMs) * 1000).toFixed(1)),
    p1DeckName: p1Deck.name,
    p2DeckName: p2Deck.name,
    p1BotName: p1Bot.name,
    p2BotName: p2Bot.name,
    p1Wins,
    p2Wins,
    unresolved: games - decided,
    p1WinRate: decided > 0 ? p1Wins / decided : 0,
    p2WinRate: decided > 0 ? p2Wins / decided : 0,
    firstPlayerWins,
    firstPlayerWinRate: decided > 0 ? firstPlayerWins / decided : 0,
    terminationCounts,
    winReasonBuckets,
    turns: {
      avg: Number(avgTurns.toFixed(2)),
      median: medianTurns,
      min: turnList[0] ?? 0,
      max: turnList[turnList.length - 1] ?? 0,
    },
    avgActionsPerGame: Number((totalActions / Math.max(1, games)).toFixed(1)),
    avgP1FinalLife: Number((totalP1Life / Math.max(1, games)).toFixed(2)),
    avgP2FinalLife: Number((totalP2Life / Math.max(1, games)).toFixed(2)),
    p1CardStats: aggregateCardTelemetry(reports, 'P1', cardCatalog),
    p2CardStats: aggregateCardTelemetry(reports, 'P2', cardCatalog),
    sampleFailures,
  };
}

function pct(v: number): string {
  return `${(v * 100).toFixed(1)}%`;
}

export function formatSimulationSummary(report: BatchSimulationReport, topCards = 8): string {
  const lines: string[] = [];
  lines.push('================================================================');
  lines.push(`REMNANTS SIMULATION REPORT (${report.gamesRequested} games in ${report.durationMs}ms · ${report.gamesPerSec} games/s)`);
  lines.push('================================================================');
  lines.push(`P1: ${report.p1DeckName} [${report.p1BotName}]`);
  lines.push(`P2: ${report.p2DeckName} [${report.p2BotName}]`);
  lines.push('');
  lines.push(`Results (decided ${report.p1Wins + report.p2Wins}/${report.gamesRequested}, unresolved ${report.unresolved}):`);
  lines.push(`  P1 Wins: ${report.p1Wins} (${pct(report.p1WinRate)}) · Avg Final HP: ${report.avgP1FinalLife}`);
  lines.push(`  P2 Wins: ${report.p2Wins} (${pct(report.p2WinRate)}) · Avg Final HP: ${report.avgP2FinalLife}`);
  lines.push(`  First-Player Win Rate: ${report.firstPlayerWins}/${report.p1Wins + report.p2Wins} (${pct(report.firstPlayerWinRate)})`);
  lines.push(`  Game Length: avg ${report.turns.avg} turns (median ${report.turns.median}, min ${report.turns.min}, max ${report.turns.max}) · ${report.avgActionsPerGame} actions/game`);
  lines.push('');
  lines.push('Win Reasons / Terminations:');
  for (const [reason, count] of Object.entries(report.winReasonBuckets)) {
    lines.push(`  - ${reason}: ${count}`);
  }

  const renderCardSection = (label: string, stats: CardTelemetry[]) => {
    lines.push('');
    lines.push(`${label} — Top ${Math.min(topCards, stats.length)} Most-Played Cards:`);
    lines.push('  ID     Name                     Played   PlayWR   DrawWR   AvgTurn  Stranded');
    for (const c of stats.slice(0, topCards)) {
      const id = c.cardId.padEnd(6);
      const name = c.name.slice(0, 23).padEnd(24);
      const played = String(c.timesPlayed).padStart(6);
      const pwr = pct(c.playedWinRate).padStart(8);
      const dwr = pct(c.drawnWinRate).padStart(8);
      const turn = (c.avgTurnPlayed !== null ? c.avgTurnPlayed.toFixed(1) : '-').padStart(8);
      const stranded = String(c.strandedCount).padStart(9);
      lines.push(`  ${id} ${name} ${played} ${pwr} ${dwr} ${turn} ${stranded}`);
    }
  };

  renderCardSection(`P1 (${report.p1DeckName})`, report.p1CardStats);
  renderCardSection(`P2 (${report.p2DeckName})`, report.p2CardStats);

  if (report.sampleFailures.length > 0) {
    lines.push('');
    lines.push(`Failures / Anomalies (${report.sampleFailures.length} shown):`);
    for (const f of report.sampleFailures) {
      lines.push(`  - seed=${f.seed} first=${f.firstPlayer} [${f.termination}] T${f.turns} (${f.actionsTaken} acts): ${f.errorDetail}`);
    }
  }

  lines.push('================================================================');
  return lines.join('\n');
}
