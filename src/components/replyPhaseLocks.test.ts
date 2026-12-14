import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyLoyalty } from '../engine/factions';
import { createInitialMatchState } from '../engine/reducer';
import type { MatchState } from '../engine/types';
import { computeCurvedTetherPath } from './BattlefieldTetherOverlay';
import {
  computeSmartPhaseAdvanceStep,
  createDefaultReplyPhaseLocks,
  hasAnyMutedReplyPhase,
  makeReplyAutoPassGuardKey,
  normalizeReplyPhaseLocks,
  shouldAutoPassMutedReplyPhase,
  toggleReplyPhaseLock,
} from './replyPhaseLocks';

function makeReplyWindowState(overrides: Partial<MatchState> = {}): MatchState {
  const base = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'MATCH'
  );
  return {
    ...base,
    stage: 'ACTIVE',
    phase: 'D',
    turnNumber: 2,
    activePlayer: 'P2',
    priorityPlayer: 'P1',
    replyChain: {
      active: true,
      speedFloor: 1,
      items: [],
      passedBy: ['P2'],
    },
    ...overrides,
  };
}

test('replyPhaseLocks: defaults enable all 6 phases (S·D·G·C·R·E), normalizes malformed JSON, and toggles cleanly', () => {
  const defaults = createDefaultReplyPhaseLocks();
  assert.deepEqual(defaults, { S: true, D: true, G: true, C: true, R: true, E: true });
  assert.equal(hasAnyMutedReplyPhase(defaults), false);

  const toggled = toggleReplyPhaseLock(defaults, 'D');
  assert.equal(toggled.D, false);
  assert.equal(toggled.C, true);
  assert.equal(hasAnyMutedReplyPhase(toggled), true);

  const normalized = normalizeReplyPhaseLocks({ S: false, D: 'bad', C: true });
  assert.deepEqual(normalized, { S: false, D: true, G: true, C: true, R: true, E: true });
});

test('replyPhaseLocks: shouldAutoPassMutedReplyPhase auto-passes only on viewerSeat active Reply window in a muted phase without prompts or Hold Priority', () => {
  const locksWithDrawMuted = toggleReplyPhaseLock(createDefaultReplyPhaseLocks(), 'D');
  const replyInDraw = makeReplyWindowState({ phase: 'D', priorityPlayer: 'P1' });

  // Muted phase D -> auto-pass true
  assert.equal(
    shouldAutoPassMutedReplyPhase({
      state: replyInDraw,
      viewerSeat: 'P1',
      isObserver: false,
      locks: locksWithDrawMuted,
    }),
    true
  );

  // Unmuted phase C -> auto-pass false
  assert.equal(
    shouldAutoPassMutedReplyPhase({
      state: makeReplyWindowState({ phase: 'C', priorityPlayer: 'P1' }),
      viewerSeat: 'P1',
      isObserver: false,
      locks: locksWithDrawMuted,
    }),
    false
  );

  // Observer / AI-vs-AI -> never auto-passes
  assert.equal(
    shouldAutoPassMutedReplyPhase({
      state: replyInDraw,
      viewerSeat: 'P1',
      isObserver: true,
      locks: locksWithDrawMuted,
    }),
    false
  );

  // Opponent holds priority -> false
  assert.equal(
    shouldAutoPassMutedReplyPhase({
      state: makeReplyWindowState({ phase: 'D', priorityPlayer: 'P2' }),
      viewerSeat: 'P1',
      isObserver: false,
      locks: locksWithDrawMuted,
    }),
    false
  );

  // Explicit Hold Priority or Full Control -> respected (does NOT auto-pass)
  assert.equal(
    shouldAutoPassMutedReplyPhase({
      state: replyInDraw,
      viewerSeat: 'P1',
      isObserver: false,
      locks: locksWithDrawMuted,
      holdPriority: true,
    }),
    false
  );
  assert.equal(
    shouldAutoPassMutedReplyPhase({
      state: replyInDraw,
      viewerSeat: 'P1',
      isObserver: false,
      locks: locksWithDrawMuted,
      fullControl: true,
    }),
    false
  );

  // Pre-game GS_USE stage -> never auto-passed by phase locks
  assert.equal(
    shouldAutoPassMutedReplyPhase({
      state: makeReplyWindowState({ stage: 'GS_USE', phase: 'D', priorityPlayer: 'P1' }),
      viewerSeat: 'P1',
      isObserver: false,
      locks: locksWithDrawMuted,
    }),
    false
  );

  // Active pendingPrompt -> never auto-passes over a prompt
  assert.equal(
    shouldAutoPassMutedReplyPhase({
      state: makeReplyWindowState({
        phase: 'D',
        priorityPlayer: 'P1',
        pendingPrompt: {
          kind: 'DISCARD_TO_HAND_LIMIT',
          player: 'P1',
          handLimit: 7,
          requiredCount: 1,
        },
      }),
      viewerSeat: 'P1',
      isObserver: false,
      locks: locksWithDrawMuted,
    }),
    false
  );

  // Guard key changes when nextEventSeq or passedBy changes
  const k1 = makeReplyAutoPassGuardKey(replyInDraw, 'P1');
  const k2 = makeReplyAutoPassGuardKey({ ...replyInDraw, nextEventSeq: replyInDraw.nextEventSeq + 1 }, 'P1');
  assert.notEqual(k1, k2);
});

test('computeSmartPhaseAdvanceStep: advances cleanly toward COMBAT or PASS_TURN and stops immediately on target, Reply Chain, prompt, or turn change', () => {
  const openGroup = makeReplyWindowState({
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    turnNumber: 3,
    phase: 'G',
    replyChain: { active: false, speedFloor: 0, items: [], passedBy: [] },
  });

  // COMBAT target advances from S/D/G and stops upon reaching C
  const combatTracker = { target: 'COMBAT' as const, originTurnNumber: 3, viewerSeat: 'P1' as const };
  assert.equal(computeSmartPhaseAdvanceStep(openGroup, combatTracker, false), 'DISPATCH_ADVANCE_PHASE');
  assert.equal(
    computeSmartPhaseAdvanceStep({ ...openGroup, phase: 'C' }, combatTracker, false),
    'STOP'
  );

  // PASS_TURN advances through E until turn flips or prompt/Reply opens
  const passTracker = { target: 'PASS_TURN' as const, originTurnNumber: 3, viewerSeat: 'P1' as const };
  assert.equal(computeSmartPhaseAdvanceStep({ ...openGroup, phase: 'C' }, passTracker, false), 'DISPATCH_ADVANCE_PHASE');
  assert.equal(computeSmartPhaseAdvanceStep({ ...openGroup, phase: 'E' }, passTracker, false), 'DISPATCH_ADVANCE_PHASE');
  assert.equal(
    computeSmartPhaseAdvanceStep({ ...openGroup, turnNumber: 4, activePlayer: 'P2', phase: 'S' }, passTracker, false),
    'STOP'
  );
  assert.equal(
    computeSmartPhaseAdvanceStep(
      {
        ...openGroup,
        replyChain: { active: true, speedFloor: 1, items: [], passedBy: [] },
      },
      passTracker,
      false
    ),
    'STOP'
  );
  assert.equal(
    computeSmartPhaseAdvanceStep(
      {
        ...openGroup,
        pendingPrompt: {
          kind: 'DISCARD_TO_HAND_LIMIT',
          player: 'P1',
          handLimit: 7,
          requiredCount: 1,
        },
      },
      passTracker,
      false
    ),
    'STOP'
  );
});

test('computeCurvedTetherPath: builds smooth quadratic Bezier arc and suppresses zero-length self-tethers', () => {
  assert.equal(computeCurvedTetherPath({ x: 100, y: 100 }, { x: 104, y: 104 }), null);
  const geom = computeCurvedTetherPath({ x: 120, y: 420 }, { x: 320, y: 110 });
  assert.ok(geom);
  assert.ok(geom.pathD.startsWith('M '));
  assert.ok(geom.pathD.includes(' Q '));
  assert.ok(geom.midPoint.y < 420 && geom.midPoint.y > 110);
});
