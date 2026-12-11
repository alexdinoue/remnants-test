import { getCardScript } from '../../engine/cards';
import { nextRandomFloat } from '../../engine/decks';
import { hasFactionAccess } from '../../engine/factionAccess';
import { getRowSlotCapacity, instHasFaction } from '../../engine/factions';
import {
  createInitialMatchState,
  dispatchMatchAction,
  isBoardCardInactive,
  otherPlayer,
} from '../../engine/reducer';
import type {
  BoardCardInstance,
  MatchAction,
  MatchState,
  PlayerId,
} from '../../engine/types';
import { getLegalActions } from '../legalActions';
import {
  checkStateInvariants,
  type MatchTermination,
  type SingleMatchOptions,
  type SingleMatchReport,
} from '../runner';
import { cardHasInstantSelfLossRisk, evaluateState } from './evaluateState';
import { GUIDELINE_GENOME, lookupCardPrior } from './genome';

export interface DeadEndMetrics {
  sorcererCycleLoops: number;
  machineMaterialHoardTurns: number;
  kingdomOrphanStartLevelUps: number;
  reanimatorReshuffleWipes: number;
  chroniteFullRowAgeWipes: number;
  altarSelfLosses: number;
  selfBoardClearBlunders: number;
}

export function createEmptyDeadEndMetrics(): DeadEndMetrics {
  return {
    sorcererCycleLoops: 0,
    machineMaterialHoardTurns: 0,
    kingdomOrphanStartLevelUps: 0,
    reanimatorReshuffleWipes: 0,
    chroniteFullRowAgeWipes: 0,
    altarSelfLosses: 0,
    selfBoardClearBlunders: 0,
  };
}

export function mergeDeadEndMetrics(a: DeadEndMetrics, b: DeadEndMetrics): DeadEndMetrics {
  return {
    sorcererCycleLoops: a.sorcererCycleLoops + b.sorcererCycleLoops,
    machineMaterialHoardTurns: a.machineMaterialHoardTurns + b.machineMaterialHoardTurns,
    kingdomOrphanStartLevelUps: a.kingdomOrphanStartLevelUps + b.kingdomOrphanStartLevelUps,
    reanimatorReshuffleWipes: a.reanimatorReshuffleWipes + b.reanimatorReshuffleWipes,
    chroniteFullRowAgeWipes: a.chroniteFullRowAgeWipes + b.chroniteFullRowAgeWipes,
    altarSelfLosses: a.altarSelfLosses + b.altarSelfLosses,
    selfBoardClearBlunders: a.selfBoardClearBlunders + b.selfBoardClearBlunders,
  };
}

/**
 * Weighted composite penalty across all 7 designer dead-end detectors (lower is better; 0 = clean).
 */
export function computeDeadEndPenalty(metrics: DeadEndMetrics): number {
  return (
    metrics.sorcererCycleLoops * 3.0 +
    metrics.machineMaterialHoardTurns * 2.5 +
    metrics.kingdomOrphanStartLevelUps * 4.0 +
    metrics.reanimatorReshuffleWipes * 5.0 +
    metrics.chroniteFullRowAgeWipes * 3.5 +
    metrics.altarSelfLosses * 12.0 +
    metrics.selfBoardClearBlunders * 4.5
  );
}

export interface BradleyTerryMatchResult {
  playerA: string;
  playerB: string;
  winsA: number;
  winsB: number;
  draws?: number;
}

/**
 * Deterministic Bradley-Terry Elo scorer using Hunter's iterative MM algorithm,
 * anchored at arithmetic mean Elo = 1500.
 */
export function computeBradleyTerryElo(
  results: readonly BradleyTerryMatchResult[]
): Record<string, number> {
  const playerSet = new Set<string>();
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.playerA) playerSet.add(r.playerA);
    if (r.playerB) playerSet.add(r.playerB);
  }
  const players = Array.from(playerSet).sort();
  if (players.length === 0) return {};
  if (players.length === 1) return { [players[0]]: 1500 };

  const idxOf = new Map<string, number>();
  players.forEach((p, idx) => idxOf.set(p, idx));
  const n = players.length;

  const wins: number[] = new Array(n).fill(0);
  const gamesMatrix: number[][] = Array.from({ length: n }, () => new Array(n).fill(0));
  const totalGames: number[] = new Array(n).fill(0);

  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    const a = idxOf.get(r.playerA);
    const b = idxOf.get(r.playerB);
    if (a === undefined || b === undefined || a === b) continue;
    const wA = Math.max(0, r.winsA);
    const wB = Math.max(0, r.winsB);
    const dr = Math.max(0, r.draws ?? 0);
    const g = wA + wB + dr;
    if (g <= 0) continue;
    wins[a] += wA + 0.5 * dr;
    wins[b] += wB + 0.5 * dr;
    gamesMatrix[a][b] += g;
    gamesMatrix[b][a] += g;
    totalGames[a] += g;
    totalGames[b] += g;
  }

  // Use exact MLE (lambda=0) when every player has both wins and losses;
  // add tiny symmetric prior (0.05) only if someone is undefeated or winless to prevent divergence.
  let needsSmoothing = false;
  for (let i = 0; i < n; i++) {
    if (totalGames[i] > 0 && (wins[i] <= 0 || wins[i] >= totalGames[i])) {
      needsSmoothing = true;
      break;
    }
  }
  const prior = needsSmoothing ? 0.05 : 0;

  let p: number[] = new Array(n).fill(1.0);
  const maxIter = 250;

  for (let iter = 0; iter < maxIter; iter++) {
    const nextP: number[] = new Array(n).fill(1.0);
    for (let i = 0; i < n; i++) {
      if (totalGames[i] === 0) {
        nextP[i] = 1.0;
        continue;
      }
      let denom = prior > 0 ? (2 * prior) / (p[i] + 1.0) : 0;
      for (let j = 0; j < n; j++) {
        const gij = gamesMatrix[i][j];
        if (gij > 0) {
          denom += gij / (p[i] + p[j]);
        }
      }
      nextP[i] = denom > 0 ? (wins[i] + prior) / denom : 1.0;
    }

    // Normalize geometric mean to 1.0 so Elo arithmetic mean stays anchored at 1500
    let logSum = 0;
    for (let i = 0; i < n; i++) {
      logSum += Math.log(Math.max(nextP[i], 1e-12));
    }
    const geoMean = Math.exp(logSum / n);
    let maxRelDiff = 0;
    for (let i = 0; i < n; i++) {
      nextP[i] = Math.max(nextP[i], 1e-12) / geoMean;
      const diff = Math.abs(nextP[i] - p[i]) / Math.max(p[i], 1e-12);
      if (diff > maxRelDiff) maxRelDiff = diff;
    }
    p = nextP;
    if (maxRelDiff < 1e-9) break;
  }

  const eloMap: Record<string, number> = {};
  for (let i = 0; i < n; i++) {
    const raw = 1500 + 400 * Math.log10(p[i]);
    eloMap[players[i]] = Math.round(raw * 100) / 100;
  }
  return eloMap;
}

function collectActiveControlled(state: MatchState, pid: PlayerId): BoardCardInstance[] {
  const out: BoardCardInstance[] = [];
  for (const bpId of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[bpId];
    for (const s of bp.frontSlots) {
      if (s && s.controller === pid && !isBoardCardInactive(s)) out.push(s);
    }
    for (const s of bp.backSlots) {
      if (s && s.controller === pid && !isBoardCardInactive(s)) out.push(s);
    }
  }
  return out;
}

function countNonTokenBoard(state: MatchState, pid: PlayerId): number {
  let c = 0;
  for (const inst of collectActiveControlled(state, pid)) {
    const fs = inst.card.faceState;
    if (fs === 'HUSK' || fs === 'CROWD_MEMBER' || fs === 'DRONE') continue;
    c += 1;
  }
  return c;
}

function countOpenRowSlots(state: MatchState, pid: PlayerId, row: 'front' | 'back'): number {
  const p = state.players[pid];
  const cap = getRowSlotCapacity(state, p, row);
  const slots = row === 'front' ? p.frontSlots : p.backSlots;
  let open = 0;
  for (let i = 0; i < cap; i++) {
    if ((slots[i] ?? null) === null) open += 1;
  }
  return open;
}

function isEngineBoardCard(inst: BoardCardInstance): boolean {
  const fs = inst.card.faceState;
  if (fs === 'HUSK' || fs === 'CROWD_MEMBER' || fs === 'DRONE') return false;
  const prior = lookupCardPrior(GUIDELINE_GENOME, inst.card);
  if (prior && (prior.boardEngineBonus ?? 0) >= 2.5) return true;
  const script = getCardScript(inst.card);
  return Boolean(script?.phaseAuto || (script?.abilities && script.abilities.length > 0));
}

function isSorcererRecursionAction(state: MatchState, actor: PlayerId, action: MatchAction): boolean {
  const p = state.players[actor];
  let cardName = '';
  let cardEff = '';
  if (action.type === 'PLAY_FROM_HAND') {
    const c = p.hand[action.handIndex];
    if (c) {
      cardName = c.name.toLowerCase();
      cardEff = c.effects.toLowerCase();
    }
  } else if (action.type === 'ACTIVATE_BOARD_ABILITY') {
    for (const inst of collectActiveControlled(state, actor)) {
      if (inst.instanceId === action.instanceId) {
        cardName = inst.card.name.toLowerCase();
        cardEff = inst.card.effects.toLowerCase();
        break;
      }
    }
  } else if (action.type === 'ACTIVATE_HAND_ABILITY') {
    const c = p.hand[action.handIndex];
    if (c) {
      cardName = c.name.toLowerCase();
      cardEff = c.effects.toLowerCase();
    }
  }
  if (!cardName) return false;
  if (cardName.includes('reconstitute')) return true;
  return (
    cardEff.includes('oblivion') &&
    (cardEff.includes('top of your deck') || cardEff.includes('bottom of your deck'))
  );
}

export class DeadEndTracker {
  private metrics: Record<PlayerId, DeadEndMetrics> = {
    P1: createEmptyDeadEndMetrics(),
    P2: createEmptyDeadEndMetrics(),
  };

  private pendingKingdomSUse: Record<PlayerId, { turn: number; lvAfterSUse: number } | null> = {
    P1: null,
    P2: null,
  };

  private machineHoardCountedTurn: Record<PlayerId, number> = { P1: -1, P2: -1 };

  private lastSorcCycle: Record<
    PlayerId,
    { turn: number; boardCount: number; nonMpHand: number } | null
  > = { P1: null, P2: null };

  private altarFinalized = false;

  reset(): void {
    this.metrics = {
      P1: createEmptyDeadEndMetrics(),
      P2: createEmptyDeadEndMetrics(),
    };
    this.pendingKingdomSUse = { P1: null, P2: null };
    this.machineHoardCountedTurn = { P1: -1, P2: -1 };
    this.lastSorcCycle = { P1: null, P2: null };
    this.altarFinalized = false;
  }

  observeStep(
    prevState: MatchState,
    action: MatchAction,
    nextState: MatchState,
    actor: PlayerId
  ): void {
    // 1. Sorcerers Cycle Loop detector
    if (isSorcererRecursionAction(prevState, actor, action)) {
      const boardCount = countNonTokenBoard(nextState, actor);
      const nonMpHand = nextState.players[actor].hand.filter((c) => !c.isMpCard).length;
      const prev = this.lastSorcCycle[actor];
      if (
        prev &&
        prevState.turnNumber - prev.turn <= 2 &&
        boardCount <= prev.boardCount &&
        nonMpHand <= prev.nonMpHand
      ) {
        this.metrics[actor].sorcererCycleLoops += 1;
      }
      this.lastSorcCycle[actor] = {
        turn: prevState.turnNumber,
        boardCount,
        nonMpHand,
      };
    }

    // 2. Machines Material Hoard / Hand-Cap Bleed detector
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const prevP = prevState.players[pid];
      const endTransition =
        prevState.activePlayer === pid &&
        prevState.phase === 'E' &&
        (nextState.activePlayer !== pid ||
          nextState.turnNumber > prevState.turnNumber ||
          action.type === 'RESOLVE_HAND_LIMIT_DISCARD');

      if (
        endTransition &&
        this.machineHoardCountedTurn[pid] !== prevState.turnNumber &&
        hasFactionAccess(prevP, 'Machines', 0, undefined, prevState) &&
        prevP.resources.machineMaterial >= 5
      ) {
        let frontPlusDrone = 0;
        for (const inst of collectActiveControlled(prevState, pid)) {
          if (inst.row === 'front' || inst.card.faceState === 'DRONE') {
            frontPlusDrone += 1;
          }
        }
        const hitHandCapDiscard = action.type === 'RESOLVE_HAND_LIMIT_DISCARD' && actor === pid;
        if (frontPlusDrone <= 1 || hitHandCapDiscard) {
          this.metrics[pid].machineMaterialHoardTurns += 1;
          this.machineHoardCountedTurn[pid] = prevState.turnNumber;
        }
      }
    }

    // 3. Kingdom Orphan S (Use) detector
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const prevP = prevState.players[pid];
      const nextP = nextState.players[pid];

      // Detect S (Use) activation
      const triggeredSUse =
        (action.type === 'ACTIVATE_FACTION_RULE' &&
          action.ruleId === 'KINGDOM_S_LEVEL_UP' &&
          actor === pid) ||
        (!prevP.kingdomSkippedBattleAndDraw && nextP.kingdomSkippedBattleAndDraw);

      if (triggeredSUse) {
        this.pendingKingdomSUse[pid] = {
          turn: prevState.turnNumber,
          lvAfterSUse: nextP.resources.kingdomLv,
        };
      }

      const pending = this.pendingKingdomSUse[pid];
      if (pending) {
        // Did the player ALSO level up at E on that same turn?
        if (
          nextState.turnNumber === pending.turn &&
          nextP.resources.kingdomLv > pending.lvAfterSUse
        ) {
          this.pendingKingdomSUse[pid] = null;
        } else if (
          nextState.activePlayer !== pid ||
          nextState.turnNumber > pending.turn ||
          nextState.stage === 'GAME_OVER'
        ) {
          // Turn finished without a second level-up!
          if (!(nextState.stage === 'GAME_OVER' && nextState.winner === pid)) {
            this.metrics[pid].kingdomOrphanStartLevelUps += 1;
          }
          this.pendingKingdomSUse[pid] = null;
        }
      }
    }

    // 4. Reanimators Self-Reshuffle Reset detector
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const prevP = prevState.players[pid];
      const nextP = nextState.players[pid];
      if (
        hasFactionAccess(prevP, 'Reanimators', 0, undefined, prevState) &&
        prevP.discard.length >= 8 &&
        prevP.deck.length <= 2 &&
        nextP.deck.length >= prevP.deck.length + 5 &&
        nextP.discard.length <= prevP.discard.length - 6
      ) {
        this.metrics[pid].reanimatorReshuffleWipes += 1;
      }
    }

    // 5. Chronites Avoidable Full-Row Age/Revert Wipe detector
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const prevP = prevState.players[pid];
      const nextP = nextState.players[pid];
      if (!hasFactionAccess(prevP, 'Chronites', 0, undefined, prevState)) continue;

      let detectedViaEvents = 0;
      if (nextState.actionLog.length > prevState.actionLog.length) {
        for (let i = prevState.actionLog.length; i < nextState.actionLog.length; i++) {
          const ev = nextState.actionLog[i];
          if (
            ev.actor === pid &&
            /no open (?:future|past) slot/i.test(ev.message)
          ) {
            detectedViaEvents += 1;
          }
        }
      }

      if (detectedViaEvents > 0) {
        this.metrics[pid].chroniteFullRowAgeWipes += detectedViaEvents;
      } else if (
        action.type === 'ADVANCE_PHASE' &&
        nextP.discard.length > prevP.discard.length
      ) {
        // fastSim-safe structural check: 1-DUR Chronite vanished into Discard when opposite row was full
        const openFront = countOpenRowSlots(prevState, pid, 'front');
        const openBack = countOpenRowSlots(prevState, pid, 'back');
        const nextInstIds = new Set(collectActiveControlled(nextState, pid).map((b) => b.instanceId));
        const nextLinkedIds = new Set(
          collectActiveControlled(nextState, pid).map((b) => b.card.id)
        );
        let wiped = 0;
        for (const inst of collectActiveControlled(prevState, pid)) {
          if (!instHasFaction(inst, 'Chronites') || !inst.card.linkedCardId) continue;
          if (inst.currentDur !== 1) continue;
          const destRowFull = inst.row === 'back' ? openFront === 0 : openBack === 0;
          if (!destRowFull) continue;
          if (!nextInstIds.has(inst.instanceId) && !nextLinkedIds.has(inst.card.linkedCardId)) {
            wiped += 1;
          }
        }
        if (wiped > 0) {
          this.metrics[pid].chroniteFullRowAgeWipes += wiped;
        }
      }
    }

    // 6. Altar of Desire Self-Loss detector
    if (nextState.stage === 'GAME_OVER' && !this.altarFinalized) {
      this.checkAltarLoss(nextState, prevState);
    }

    // 7. Self-Board Clear Without Payoff detector
    const isVoluntaryNonCombat =
      action.type === 'PLAY_FROM_HAND' ||
      action.type === 'ACTIVATE_BOARD_ABILITY' ||
      action.type === 'ACTIVATE_HAND_ABILITY' ||
      action.type === 'CONVERT_BOARD_CARD_TO_MP' ||
      action.type === 'RESOLVE_EFFECT_PROMPT';

    if (isVoluntaryNonCombat && nextState.stage !== 'GAME_OVER') {
      const prevEngines = collectActiveControlled(prevState, actor).filter(isEngineBoardCard);
      if (prevEngines.length > 0) {
        const nextOwnIds = new Set(collectActiveControlled(nextState, actor).map((b) => b.instanceId));
        const lostEngine = prevEngines.some((e) => !nextOwnIds.has(e.instanceId));
        const prevP = prevState.players[actor];
        const nextP = nextState.players[actor];
        const graveGrew =
          nextP.discard.length + nextP.oblivion.length + nextP.removedFromGame.length >
          prevP.discard.length + prevP.oblivion.length + prevP.removedFromGame.length;

        if (lostEngine && graveGrew) {
          const opp = otherPlayer(actor);
          const oppBoardBefore = collectActiveControlled(prevState, opp).length;
          const oppBoardAfter = collectActiveControlled(nextState, opp).length;
          if (oppBoardAfter >= oppBoardBefore) {
            const delta =
              evaluateState(nextState, actor, GUIDELINE_GENOME) -
              evaluateState(prevState, actor, GUIDELINE_GENOME);
            if (delta <= -8.0) {
              this.metrics[actor].selfBoardClearBlunders += 1;
            }
          }
        }
      }
    }
  }

  private checkAltarLoss(finalState: MatchState, prevState?: MatchState): void {
    if (this.altarFinalized || finalState.stage !== 'GAME_OVER' || !finalState.winner) return;
    this.altarFinalized = true;
    const loser = otherPlayer(finalState.winner);
    const reason = (finalState.winReason ?? '').toLowerCase();
    if (reason.includes('altar of desire')) {
      this.metrics[loser].altarSelfLosses += 1;
      return;
    }
    if (prevState && finalState.players[loser].life > 0) {
      const hadAltarAt1 = collectActiveControlled(prevState, loser).some(
        (b) => cardHasInstantSelfLossRisk(b.card, GUIDELINE_GENOME) && (b.currentDur ?? 99) <= 1
      );
      if (hadAltarAt1) {
        this.metrics[loser].altarSelfLosses += 1;
      }
    }
  }

  finalizeMatch(finalState: MatchState): void {
    this.checkAltarLoss(finalState);
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const pending = this.pendingKingdomSUse[pid];
      if (pending) {
        if (
          finalState.players[pid].resources.kingdomLv <= pending.lvAfterSUse &&
          !(finalState.stage === 'GAME_OVER' && finalState.winner === pid)
        ) {
          this.metrics[pid].kingdomOrphanStartLevelUps += 1;
        }
        this.pendingKingdomSUse[pid] = null;
      }
    }
  }

  getMetrics(player?: PlayerId): DeadEndMetrics {
    if (player) {
      return { ...this.metrics[player] };
    }
    return mergeDeadEndMetrics(this.metrics.P1, this.metrics.P2);
  }

  getPlayerMetrics(): Record<PlayerId, DeadEndMetrics> {
    return {
      P1: { ...this.metrics.P1 },
      P2: { ...this.metrics.P2 },
    };
  }
}

function createSeededRng(initialSeed: number): () => number {
  let seed = initialSeed | 0;
  return () => {
    const step = nextRandomFloat(seed);
    seed = step.nextSeed;
    return step.value;
  };
}

export interface TrackedMatchResult {
  report: SingleMatchReport;
  metrics: Record<PlayerId, DeadEndMetrics>;
  combinedMetrics: DeadEndMetrics;
}

/**
 * Runs a single deterministic match while feeding every transition into a `DeadEndTracker`.
 * Useful for Generational Bot Lab evaluation loops without modifying core `runner.ts`.
 */
export function runMatchWithTelemetry(options: SingleMatchOptions): TrackedMatchResult {
  const {
    p1Deck,
    p2Deck,
    p1Bot,
    p2Bot,
    cardCatalog,
    firstPlayer = 'P1',
    seed = 20261209,
    maxTurns = 40,
    maxActions = 1500,
    checkInvariants = true,
    fastSim = true,
  } = options;

  const rng = createSeededRng(seed ^ 0x9e3779b9);
  const tracker = new DeadEndTracker();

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
      const fallback = actions.find(
        (a) =>
          a.type === 'PASS_PRIORITY' ||
          a.type === 'ADVANCE_PHASE' ||
          a.type === 'CANCEL_COST_PROMPT'
      );
      if (fallback && fallback !== chosen) {
        const recovered = dispatchMatchAction(state, fallback, cardCatalog);
        tracker.observeStep(state, fallback, recovered, actor);
        state = recovered;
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
    tracker.observeStep(state, chosen, next, actor);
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

  tracker.finalizeMatch(state);

  const report: SingleMatchReport = {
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

  return {
    report,
    metrics: tracker.getPlayerMetrics(),
    combinedMetrics: tracker.getMetrics(),
  };
}
