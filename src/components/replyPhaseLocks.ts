import { PHASE_SEQUENCE } from '../engine/reducer';
import type { MatchState, PlayerId, TurnPhase } from '../engine/types';

export type ReplyPhaseLocks = Record<TurnPhase, boolean>;

export const REPLY_PHASE_LOCKS_STORAGE_KEY = 'remnants.ui.replyPhaseLocks.v1';

export function createDefaultReplyPhaseLocks(): ReplyPhaseLocks {
  return {
    S: true,
    D: true,
    G: true,
    C: true,
    R: true,
    E: true,
  };
}

export function normalizeReplyPhaseLocks(raw: unknown): ReplyPhaseLocks {
  const defaults = createDefaultReplyPhaseLocks();
  if (!raw || typeof raw !== 'object') return defaults;
  const rec = raw as Partial<Record<TurnPhase, unknown>>;
  for (const phase of PHASE_SEQUENCE) {
    if (typeof rec[phase] === 'boolean') {
      defaults[phase] = rec[phase] as boolean;
    }
  }
  return defaults;
}

export function loadReplyPhaseLocks(): ReplyPhaseLocks {
  if (typeof window === 'undefined') return createDefaultReplyPhaseLocks();
  try {
    const raw = window.localStorage.getItem(REPLY_PHASE_LOCKS_STORAGE_KEY);
    if (!raw) return createDefaultReplyPhaseLocks();
    return normalizeReplyPhaseLocks(JSON.parse(raw));
  } catch {
    return createDefaultReplyPhaseLocks();
  }
}

export function saveReplyPhaseLocks(locks: ReplyPhaseLocks): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(REPLY_PHASE_LOCKS_STORAGE_KEY, JSON.stringify(locks));
  } catch {
    // Ignore storage quota / private mode failures
  }
}

export function toggleReplyPhaseLock(
  locks: ReplyPhaseLocks,
  phase: TurnPhase
): ReplyPhaseLocks {
  return {
    ...locks,
    [phase]: !locks[phase],
  };
}

export function hasAnyMutedReplyPhase(locks: ReplyPhaseLocks): boolean {
  return PHASE_SEQUENCE.some((p) => !locks[p]);
}

export interface ShouldAutoPassReplyParams {
  state: MatchState;
  viewerSeat: PlayerId;
  isObserver: boolean;
  locks: ReplyPhaseLocks;
  holdPriority?: boolean;
  fullControl?: boolean;
}

/**
 * Determines whether an active Reply Window on `viewerSeat` should automatically
 * dispatch `PASS_PRIORITY` because the player muted Reply stops for the current phase.
 *
 * Safety invariants:
 * - Never triggers for observers / AI-vs-AI.
 * - Only triggers during `stage === 'ACTIVE'` (never auto-passes pre-game `GS_USE`).
 * - Never triggers while a prompt (`pendingPrompt`) is open.
 * - Respects explicit `holdPriority` (Online 1v1) and `fullControl` (Solo vs. Bot) overrides.
 */
export function shouldAutoPassMutedReplyPhase({
  state,
  viewerSeat,
  isObserver,
  locks,
  holdPriority = false,
  fullControl = false,
}: ShouldAutoPassReplyParams): boolean {
  if (isObserver) return false;
  if (holdPriority || fullControl) return false;
  if (state.stage !== 'ACTIVE') return false;
  if (!state.replyChain.active) return false;
  if (state.priorityPlayer !== viewerSeat) return false;
  if (state.pendingPrompt !== null) return false;
  return locks[state.phase] === false;
}

/**
 * Builds a unique fingerprint for the current Reply priority state so auto-pass
 * dispatches at most once per distinct Reply window (preventing double-dispatch over WebSockets).
 */
export function makeReplyAutoPassGuardKey(state: MatchState, viewerSeat: PlayerId): string {
  return `${viewerSeat}:${state.turnNumber}:${state.phase}:${state.nextEventSeq}:${state.replyChain.items.length}:${state.replyChain.passedBy.join(',')}`;
}

export type SmartPhaseAdvanceTarget = 'COMBAT' | 'PASS_TURN';

export interface SmartPhaseAdvanceTracker {
  target: SmartPhaseAdvanceTarget;
  originTurnNumber: number;
  viewerSeat: PlayerId;
}

const PRE_COMBAT_PHASES = new Set<TurnPhase>(['S', 'D', 'G']);

/**
 * Pure state-machine decision for "→ Combat" and "Pass Turn" smart phase stepping.
 * Immediately returns `'STOP'` when the target is reached, turn ownership changes,
 * a Reply Chain opens, or an Effect/Discard prompt opens.
 */
export function computeSmartPhaseAdvanceStep(
  state: MatchState,
  tracker: SmartPhaseAdvanceTracker | null,
  isObserver: boolean
): 'DISPATCH_ADVANCE_PHASE' | 'STOP' {
  if (!tracker || isObserver) return 'STOP';
  if (state.stage !== 'ACTIVE') return 'STOP';
  if (state.activePlayer !== tracker.viewerSeat) return 'STOP';
  if (state.turnNumber !== tracker.originTurnNumber) return 'STOP';
  if (state.pendingPrompt !== null) return 'STOP';
  if (state.replyChain.active) return 'STOP';

  if (tracker.target === 'COMBAT') {
    return PRE_COMBAT_PHASES.has(state.phase) ? 'DISPATCH_ADVANCE_PHASE' : 'STOP';
  }

  // PASS_TURN: steps S -> D -> G -> C -> R -> E -> next turn (stopping on any prompt or Reply)
  return 'DISPATCH_ADVANCE_PHASE';
}
