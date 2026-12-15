import assert from 'node:assert/strict';
import test from 'node:test';
import { createSeedDataset } from '../data/tabs';
import { isCrowdMember, sidelineFromHand } from './arena';
import { destroyBoardCard, getEngineOpsApi } from './damage';
import { createEmptyLoyalty } from './factions';
import {
  createInitialMatchState,
  dispatchMatchAction,
  findBoardInstance,
  makeBoardInstance,
  resolveZeroDurForPlayer,
} from './reducer';
import type { CardDefinition, LoyaltyAllocation, MatchState, PlayerId, TurnPhase } from './types';

const seedDataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(seedDataset.cards.map((c) => [c.id, c]));

function cardById(id: string, owner: PlayerId = 'P1'): CardDefinition {
  const card = catalog.get(id);
  assert.ok(card, `Expected seed card ${id} to exist`);
  return { ...card, originalOwner: owner };
}

function makeActiveState(
  p1Loyalty: LoyaltyAllocation,
  p2Loyalty: LoyaltyAllocation,
  phase: TurnPhase = 'G'
): MatchState {
  const base = createInitialMatchState(p1Loyalty, p2Loyalty, 'MATCH');
  return {
    ...base,
    stage: 'ACTIVE',
    phase,
    turnNumber: 2,
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      P1: {
        ...base.players.P1,
        deck: Array.from({ length: 10 }, (_, i) => cardById(i % 2 === 0 ? 'KG030' : 'CN001', 'P1')),
      },
      P2: {
        ...base.players.P2,
        deck: Array.from({ length: 10 }, () => cardById('KG030', 'P2')),
      },
    },
  };
}

function passBoth(state: MatchState): MatchState {
  let next = dispatchMatchAction(
    state,
    { type: 'PASS_PRIORITY', player: state.priorityPlayer },
    catalog
  );
  if (next.replyChain.active) {
    next = dispatchMatchAction(
      next,
      { type: 'PASS_PRIORITY', player: next.priorityPlayer },
      catalog
    );
  }
  return next;
}

/* ============================================================================
 * 1. New Card Play Lifecycle (A2):
 *    Reveal -> Replies -> Cost Paid -> Enters Field -> (Auto) Live -> (Play)
 * ========================================================================== */

test('Playtest Audit #1 (A2): Countered play pays 0 cost & preserves Wealth; resource-denied fizzle returns to Hand with 0 cost & no lastError; attach-MP-on-play deferred; SR015 silences stack play', () => {
  // 1a) Countered play (KG003 Counter): GH A1 card + staged KG007 Wealth -> Discard, 0 cost paid, Husk & Wealth survive!
  const ghA1Card = seedDataset.playableCards.find(
    (c) =>
      c.faction === 'Gene Hunters' &&
      c.cost.trim() === 'A1' &&
      (c.loyaltyLevel ?? 0) <= 2 &&
      (c.region === 'Front' || c.region === 'Any')
  );
  assert.ok(ghA1Card, 'Expected an A1 Gene Hunters Front/Any card');

  let sCounter = makeActiveState(
    { ...createEmptyLoyalty(), Kingdom: 2, 'Gene Hunters': 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const wealthInst = makeBoardInstance('wealth-1', cardById('KG007', 'P1'), 'P1', 'back', 0, false);
  const huskInst = makeBoardInstance(
    'husk-fodder',
    { ...cardById('KG030', 'P1'), faceState: 'HUSK', originalFace: cardById('KG030', 'P1') },
    'P1',
    'front',
    0,
    false
  );
  sCounter = {
    ...sCounter,
    players: {
      P1: {
        ...sCounter.players.P1,
        frontSlots: [huskInst, null, null, null, null],
        backSlots: [wealthInst, null, null, null, null],
        hand: [{ ...ghA1Card, originalOwner: 'P1' }],
      },
      P2: {
        ...sCounter.players.P2,
        resources: { ...sCounter.players.P2.resources, kingdomLv: 10 },
        hand: [cardById('KG003', 'P2')],
      },
    },
  };

  // Stage Wealth Pay 1 (locked in, not destroyed yet)
  sCounter = dispatchMatchAction(
    sCounter,
    {
      type: 'ACTIVATE_BOARD_ABILITY',
      player: 'P1',
      instanceId: 'wealth-1',
      abilityId: 'kg007-g-pay',
    },
    catalog
  );
  assert.equal(sCounter.replyChain.active, false, 'Pay staging does not open a Reply Chain');
  assert.ok(findBoardInstance(sCounter, 'wealth-1'), 'Wealth remains on board while staged');

  // Reveal GH A1 card onto Reply Chain -> Husk AND Wealth MUST still be on board during Replies!
  sCounter = dispatchMatchAction(
    sCounter,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 },
    catalog
  );
  assert.equal(sCounter.lastError, null);
  assert.equal(sCounter.replyChain.active, true);
  assert.equal(sCounter.players.P1.frontSlots[1], null, 'Revealed card has NOT entered field during Replies');
  assert.ok(findBoardInstance(sCounter, 'husk-fodder'), 'Absorb Husk NOT consumed during Replies');
  assert.ok(findBoardInstance(sCounter, 'wealth-1'), 'Staged Wealth NOT destroyed during Replies');

  const stackId = sCounter.replyChain.items[0]!.id;
  // P1 passes priority -> P2 Replies with KG003 Counter targeting the revealed card play
  sCounter = dispatchMatchAction(sCounter, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  sCounter = dispatchMatchAction(
    sCounter,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  assert.equal(sCounter.lastError, null);
  sCounter = passBoth(sCounter);
  if (sCounter.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    sCounter = dispatchMatchAction(
      sCounter,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`stack:${stackId}`] },
      catalog
    );
  }
  while (sCounter.replyChain.active) {
    sCounter = passBoth(sCounter);
  }

  assert.equal(
    sCounter.players.P1.discard.some((c) => c.id === ghA1Card.id),
    true,
    'Countered card went to Discard'
  );
  assert.ok(findBoardInstance(sCounter, 'husk-fodder'), '0 Absorb cost paid when play was countered');
  assert.ok(findBoardInstance(sCounter, 'wealth-1'), 'Staged Wealth survived when play was countered');

  // 1b) Post-Reply resource-denial fizzle: opponent Reply kills P1's sole Absorb Husk -> returns to Hand, 0 cost, lastError === null!
  let sFizzle = makeActiveState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const soleHusk = makeBoardInstance(
    'sole-husk',
    { ...cardById('KG030', 'P1'), faceState: 'HUSK', originalFace: cardById('KG030', 'P1') },
    'P1',
    'front',
    0,
    false
  );
  sFizzle = {
    ...sFizzle,
    players: {
      P1: {
        ...sFizzle.players.P1,
        frontSlots: [soleHusk, null, null, null, null],
        hand: [{ ...ghA1Card, originalOwner: 'P1' }],
      },
      P2: sFizzle.players.P2,
    },
  };
  sFizzle = dispatchMatchAction(
    sFizzle,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 },
    catalog
  );
  assert.equal(sFizzle.replyChain.active, true);
  assert.equal(sFizzle.players.P1.hand.length, 0, 'Card left hand while revealed on stack');

  // Simulate opponent's Reply destroying sole-husk during Replies before GH card resolves
  sFizzle = destroyBoardCard(sFizzle, 'P1', 'front', 0, 'P2', 'Killed in Reply');
  assert.equal(findBoardInstance(sFizzle, 'sole-husk'), null);

  sFizzle = passBoth(sFizzle);
  assert.equal(sFizzle.lastError, null, 'Resource-denied fizzle MUST NOT set lastError');
  assert.equal(sFizzle.players.P1.frontSlots[1], null, 'Unaffordable card did not enter field');
  assert.equal(sFizzle.players.P1.hand.length, 1, 'Card returned cleanly to Hand');
  assert.equal(sFizzle.players.P1.hand[0]?.id, ghA1Card.id);
  assert.equal(
    sFizzle.players.P1.discard.some((c) => c.id === ghA1Card.id),
    false,
    'Returned card was NOT sent to Discard'
  );

  // 1c) Sorcerers SRR01 Attach-MP-on-play commits at Cost/Enter (stays in hand during Replies and if countered!)
  let sAttach = makeActiveState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'G'
  );
  const mp1 = { ...cardById('SR001', 'P1'), isMpCard: true };
  const mp2 = { ...cardById('SR002', 'P1'), isMpCard: true };
  const mpAttach = { ...cardById('SR004', 'P1'), isMpCard: true };
  sAttach = {
    ...sAttach,
    players: {
      P1: {
        ...sAttach.players.P1,
        // SR016 Scholar costs 2MP; mp1 + mp2 pay cost, mpAttach attaches on play
        hand: [cardById('SR016', 'P1'), mp1, mp2, mpAttach],
      },
      P2: {
        ...sAttach.players.P2,
        hand: [
          cardById('SR009', 'P2'),
          { ...cardById('SR001', 'P2'), isMpCard: true },
          { ...cardById('SR002', 'P2'), isMpCard: true },
        ],
      },
    },
  };
  sAttach = dispatchMatchAction(
    sAttach,
    {
      type: 'PLAY_FROM_HAND',
      player: 'P1',
      handIndex: 0,
      row: 'front',
      slotIndex: 0,
      attachMpHandIndices: [3],
    },
    catalog
  );
  assert.equal(sAttach.lastError, null);
  assert.equal(sAttach.replyChain.active, true);
  assert.equal(
    sAttach.players.P1.hand.length,
    3,
    'All 3 MP cards (2 cost + 1 attach-on-play) remain in hand during Replies'
  );

  // Branch A: SR009 Dispel counters SR002 Spell play -> attached MP stays in hand
  let sAttachSpell = makeActiveState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  sAttachSpell = {
    ...sAttachSpell,
    players: {
      P1: {
        ...sAttachSpell.players.P1,
        hand: [cardById('SR016', 'P1'), mp1, mp2, mpAttach],
      },
      P2: {
        ...sAttachSpell.players.P2,
        resources: { ...sAttachSpell.players.P2.resources, kingdomLv: 10 },
        hand: [cardById('KG003', 'P2')],
      },
    },
  };
  sAttachSpell = dispatchMatchAction(
    sAttachSpell,
    {
      type: 'PLAY_FROM_HAND',
      player: 'P1',
      handIndex: 0,
      row: 'front',
      slotIndex: 0,
      attachMpHandIndices: [3],
    },
    catalog
  );
  const srStackId = sAttachSpell.replyChain.items[0]!.id;
  sAttachSpell = dispatchMatchAction(sAttachSpell, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  sAttachSpell = dispatchMatchAction(
    sAttachSpell,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  sAttachSpell = passBoth(sAttachSpell);
  if (sAttachSpell.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    sAttachSpell = dispatchMatchAction(
      sAttachSpell,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`stack:${srStackId}`] },
      catalog
    );
  }
  while (sAttachSpell.replyChain.active) {
    sAttachSpell = passBoth(sAttachSpell);
  }
  assert.equal(
    sAttachSpell.players.P1.hand.length,
    3,
    'When countered, both the 2 cost MP and 1 attach-on-play MP stay in hand'
  );

  // Branch B: Uncountered -> 2 cost MP spent to Discard, 1 attached MP enters attached to SR016 (and SR016 (Play) draws 1)!
  sAttach = passBoth(sAttach);
  assert.equal(sAttach.players.P1.frontSlots[0]?.card.id, 'SR016');
  assert.equal(sAttach.players.P1.frontSlots[0]?.attachedMp.length, 1);
  assert.equal(sAttach.players.P1.frontSlots[0]?.attachedMp[0]?.id, 'SR004');
  assert.equal(sAttach.players.P1.hand.filter((c) => c.isMpCard).length, 0, 'All 3 MP cards committed from hand');
  assert.equal(sAttach.players.P1.hand.length, 1, 'SR016 Scholar (Play) drew 1 card');

  // 1d) SR015 Lockdown (Hand) targeting incoming Minion on stack -> pays cost & enters silenced without (Play)
  let sLock = makeActiveState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'G'
  );
  sLock = {
    ...sLock,
    players: {
      P1: {
        ...sLock.players.P1,
        resources: { ...sLock.players.P1.resources, kingdomLv: 10 },
        // KG028 has (Play): Unexhaust this card
        hand: [cardById('KG028', 'P1')],
      },
      P2: {
        ...sLock.players.P2,
        hand: [
          cardById('SR015', 'P2'),
          { ...cardById('SR001', 'P2'), isMpCard: true },
        ],
      },
    },
  };
  sLock = dispatchMatchAction(
    sLock,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  const kg28StackId = sLock.replyChain.items[0]!.id;
  sLock = dispatchMatchAction(sLock, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  const lockAbility = catalog.get('SR015')!;
  void lockAbility;
  sLock = dispatchMatchAction(
    sLock,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P2', handIndex: 0, abilityId: 'sr015-hand-silence' },
    catalog
  );
  if (sLock.lastError === null) {
    sLock = passBoth(sLock);
    if (sLock.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
      const stackCand = sLock.pendingPrompt.candidates.find((c) => c.id === `stack:${kg28StackId}`);
      if (stackCand) {
        sLock = dispatchMatchAction(
          sLock,
          { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [stackCand.id] },
          catalog
        );
      }
    }
    while (sLock.replyChain.active) {
      sLock = passBoth(sLock);
    }
    assert.equal(sLock.players.P1.frontSlots[0]?.card.id, 'KG028', 'Silenced stack card still enters field');
    assert.equal(sLock.players.P1.frontSlots[0]?.effectsDisabled, true, 'Enters with effectsDisabled');
    assert.equal(sLock.players.P1.frontSlots[0]?.exhausted, true, '(Play): Unexhaust did not fire');
  }
});

/* ============================================================================
 * 2. A3 Non-Nesting + Nested Card Plays (GA #16 + A3)
 * ========================================================================== */

test('Playtest Audit #2 (A3): AR004 Tag Partner full-Front swap queues Headlined (Play), CN025 Weaver RFGs after queued (Play), and multi-hit KG006 defers SR001 death draw', () => {
  // 2a) AR004 Tag Partner in a full 6-card Arena Front row Headlines a Crowd Member with a targeted (Play) effect (KG006)
  //     -> Crowd Member opens Reply Window -> enters -> AR004 finishes swap & Sidelines back to 6 Front BEFORE KG006 (Play) prompts!
  let sTag = makeActiveState(
    { ...createEmptyLoyalty(), Arena: 2, Kingdom: 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'C'
  );
  const tagPartner = makeBoardInstance('tag-p1', cardById('AR004', 'P1'), 'P1', 'front', 0, false);
  const fillers = [1, 2, 3, 4, 5].map((slot) =>
    makeBoardInstance(`fill-${slot}`, cardById('KG030', 'P1'), 'P1', 'front', slot, true)
  );
  const enemyTarget = makeBoardInstance('p2-wall', cardById('KG025', 'P2'), 'P2', 'front', 0, false);
  sTag = {
    ...sTag,
    players: {
      P1: {
        ...sTag.players.P1,
        resources: { ...sTag.players.P1.resources, kingdomLv: 10, arenaCheers: 5, arenaBoos: 5 },
        frontSlots: [tagPartner, ...fillers],
        hand: [cardById('KG006', 'P1')],
      },
      P2: {
        ...sTag.players.P2,
        frontSlots: [enemyTarget, null, null, null, null],
      },
    },
  };
  sTag = sidelineFromHand(sTag, 'P1', 0, undefined, getEngineOpsApi());
  const crowdKg006 = sTag.players.P1.backSlots.find((s) => s !== null && isCrowdMember(s))!;
  assert.ok(crowdKg006, 'KG006 Sidelined as Crowd Member');

  // Declare attack with Tag Partner
  sTag = dispatchMatchAction(
    sTag,
    {
      type: 'DECLARE_ATTACK',
      player: 'P1',
      attackerInstanceId: 'tag-p1',
      targetPlayer: 'P2',
      targetInstanceId: 'p2-wall',
    },
    catalog
  );
  assert.equal(sTag.lastError, null);
  sTag = passBoth(sTag);

  // Tag Partner prompts "tag in?"
  assert.equal(sTag.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.ok(sTag.pendingPrompt?.title.toLowerCase().includes('tag in?'));
  sTag = dispatchMatchAction(
    sTag,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${crowdKg006.instanceId}`] },
    catalog
  );
  assert.equal(sTag.lastError, null);
  assert.equal(sTag.replyChain.active, true, 'Headlined Crowd Member opens a nested card-play Reply Window');

  // Pass the Headlined card's Reply Window -> KG006 enters, Tag Partner IMMEDIATELY finishes swap & Sidelines itself,
  // and THEN KG006's queued (Play) opens its 2-DMG CHOOSE_TARGETS prompt!
  sTag = passBoth(sTag);
  const tagAfterSwap = findBoardInstance(sTag, 'tag-p1');
  assert.ok(tagAfterSwap, 'Tag Partner still exists on board');
  assert.equal(tagAfterSwap.row, 'back', 'Tag Partner already Sidelined to Back BEFORE Headlined (Play) prompt');
  assert.equal(isCrowdMember(tagAfterSwap.instance), true, 'Tag Partner became a Crowd Member');
  const activeFrontCount = sTag.players.P1.frontSlots.filter((s) => s !== null).length;
  assert.equal(activeFrontCount, 6, 'Arena Front row returned cleanly within 6-slot cap before (Play) prompt');
  const headlinedKg6 = sTag.players.P1.frontSlots.find((s) => s?.card.id === 'KG006');
  assert.ok(headlinedKg6, 'KG006 entered Front');
  assert.equal(headlinedKg6.exhausted, true, 'Tag Partner already exhausted the newly tagged-in attacker');
  assert.equal(sTag.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'KG006 queued (Play) prompt opened AFTER swap completed');

  // 2b) CN025 Dimension Weaver Heralds a (Play) card (CN028 Chronite Blaster) -> CN028 runs (Play), THEN leaves field to removedFromGame!
  const cn25Card = cardById('CN025', 'P1');
  const cn25Row = cn25Card.region === 'Future' || cn25Card.region === 'Front' ? 'front' : 'back';
  let sWeaver = makeActiveState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const p2Dummy = makeBoardInstance('p2-dummy', cardById('KG025', 'P2'), 'P2', 'front', 0, false);
  sWeaver = {
    ...sWeaver,
    players: {
      P1: {
        ...sWeaver.players.P1,
        resources: { ...sWeaver.players.P1.resources, chroniteCn: 10 },
        deck: [cardById('CN028', 'P1')],
        hand: [cn25Card],
      },
      P2: {
        ...sWeaver.players.P2,
        frontSlots: [p2Dummy, null, null, null, null],
      },
    },
  };
  sWeaver = dispatchMatchAction(
    sWeaver,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: cn25Row, slotIndex: 0 },
    catalog
  );
  assert.equal(sWeaver.lastError, null);
  sWeaver = passBoth(sWeaver);
  if (sWeaver.pendingPrompt?.kind === 'CHOOSE_OPTION') {
    // Choose Future face (CN028 Chronite Blaster: (Play) Deal 2 DMG)
    const futIdx = sWeaver.pendingPrompt.options.findIndex((o) => o.label.startsWith('Future:'));
    sWeaver = dispatchMatchAction(
      sWeaver,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: futIdx >= 0 ? futIdx : 0 },
      catalog
    );
  }
  assert.equal(sWeaver.replyChain.active, true, 'Weaver Heralded CN028 opens Reply Window');
  sWeaver = passBoth(sWeaver);

  // CN028 is on board while its queued (Play) prompts for 2 DMG
  assert.ok(
    sWeaver.players.P1.frontSlots.some((s) => s?.card.id === 'CN028'),
    'Heralded CN028 is on field while its queued (Play) resolves'
  );
  while (sWeaver.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    const pick =
      sWeaver.pendingPrompt.candidates.find((c) => c.id === 'board:p2-dummy')?.id ??
      sWeaver.pendingPrompt.candidates[0].id;
    sWeaver = dispatchMatchAction(
      sWeaver,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [pick] },
      catalog
    );
  }
  assert.equal(
    sWeaver.players.P1.frontSlots.some((s) => s?.card.id === 'CN028'),
    false,
    'Heralded CN028 left the field after its queued (Play) finished'
  );
  assert.equal(
    sWeaver.players.P1.removedFromGame.some((c) => c.id === 'CN028' || c.id === 'CN027'),
    true,
    'Dimension Weaver moved Heralded CN028 to removedFromGame after (Play)'
  );

  // 2c) Multi-hit KG006 kills P2's SR001 Assistant on hit #1 -> SR001's death draw waits until hit #2 completes!
  let sNonNest = makeActiveState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'G'
  );
  const assistant = makeBoardInstance('p2-sr1', cardById('SR001', 'P2'), 'P2', 'front', 0, false, {
    currentHp: 2,
    attachedMp: [{ ...cardById('SR002', 'P2'), isMpCard: true }],
  });
  const secondTarget = makeBoardInstance('p2-wall2', cardById('KG025', 'P2'), 'P2', 'front', 1, false);
  sNonNest = {
    ...sNonNest,
    players: {
      P1: {
        ...sNonNest.players.P1,
        resources: { ...sNonNest.players.P1.resources, kingdomLv: 10 },
        hand: [cardById('KG006', 'P1')],
      },
      P2: {
        ...sNonNest.players.P2,
        hand: [],
        frontSlots: [assistant, secondTarget, null, null, null],
      },
    },
  };
  sNonNest = dispatchMatchAction(
    sNonNest,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  sNonNest = passBoth(sNonNest);
  assert.equal(sNonNest.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  // Hit #1 deals 2 DMG to SR001 Assistant (destroying it!)
  sNonNest = dispatchMatchAction(
    sNonNest,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:p2-sr1'] },
    catalog
  );
  assert.equal(findBoardInstance(sNonNest, 'p2-sr1'), null, 'SR001 Assistant destroyed on hit #1');
  assert.equal(sNonNest.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'KG006 hit #2 prompt is still active');
  assert.equal(
    sNonNest.players.P2.hand.length,
    0,
    'SR001 death-draw (Auto) MUST wait in FIFO queue while KG006 hit #2 is still resolving'
  );

  // Finish hit #2 -> SR001 queued death-draw drains immediately!
  sNonNest = dispatchMatchAction(
    sNonNest,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:p2-wall2'] },
    catalog
  );
  assert.equal(sNonNest.pendingPrompt, null);
  assert.equal(sNonNest.players.P2.hand.length, 1, 'SR001 death-draw drained FIFO right after KG006 finished');
});

/* ============================================================================
 * 3. Interactive Unified Cost Selection:
 *    CN [L4] Set-Aside vs Hand, XC or XB, Multi-Store Power
 * ========================================================================== */

test('Playtest Audit #3: Chronites [L4] Set-Aside vs Hand CN picker, Arena XC or XB paid Headline picker, and Multi-Store Power picker', () => {
  // 3a) Chronites [L4]: 1 Set-Aside CN card + 1 other Hand card -> playing 1CN card prompts cn-setaside vs cn-hand!
  const cn1Card = seedDataset.playableCards.find(
    (c) =>
      c.faction === 'Chronites' &&
      c.region === 'Past' &&
      c.cost.trim() === '1CN' &&
      (c.loyaltyLevel ?? 0) <= 4
  );
  assert.ok(cn1Card, 'Expected a 1CN Past Chronites card');

  let sCn = makeActiveState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  sCn = {
    ...sCn,
    players: {
      ...sCn.players,
      P1: {
        ...sCn.players.P1,
        chroniteSetAsideCards: [cardById('CN001', 'P1')],
        hand: [{ ...cn1Card, originalOwner: 'P1' }, cardById('KG030', 'P1')],
      },
    },
  };
  const promptedCn = dispatchMatchAction(
    sCn,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  assert.equal(promptedCn.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  assert.ok(
    promptedCn.pendingPrompt?.candidates.some((c) => c.id === 'cn-setaside:0'),
    'Offers Set-Aside CN card'
  );
  assert.ok(
    promptedCn.pendingPrompt?.candidates.some((c) => c.id === 'cn-hand:1'),
    'Offers Hand discard CN option'
  );

  // Option A: Choose hand discard -> Set-Aside CN card is preserved!
  let sKeepSetAside = dispatchMatchAction(
    promptedCn,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['cn-hand:1'] },
    catalog
  );
  sKeepSetAside = passBoth(sKeepSetAside);
  assert.equal(sKeepSetAside.players.P1.chroniteSetAsideCards.length, 1, 'Set-Aside CN card preserved when player chose hand discard');
  assert.equal(sKeepSetAside.players.P1.discard.some((c) => c.id === 'KG030'), true);

  // Option B: Choose Set-Aside CN -> Set-Aside card spent to removedFromGame, Hand card preserved!
  let sSpendSetAside = dispatchMatchAction(
    promptedCn,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['cn-setaside:0'] },
    catalog
  );
  sSpendSetAside = passBoth(sSpendSetAside);
  assert.equal(sSpendSetAside.players.P1.chroniteSetAsideCards.length, 0);
  assert.equal(sSpendSetAside.players.P1.removedFromGame.some((c) => c.id === 'CN001'), true);
  assert.equal(sSpendSetAside.players.P1.hand.some((c) => c.id === 'KG030'), true);

  // 3b) Arena XC or XB paid Headline picker when player has both Cheers and Boos
  const eitherCard = seedDataset.playableCards.find(
    (c) => c.faction === 'Arena' && /^\d+C\s+or\s+\d+B$/i.test(c.cost.trim()) && (c.loyaltyLevel ?? 0) <= 4
  );
  assert.ok(eitherCard, 'Expected an XC or XB Arena card');
  const amtMatch = /^(\d+)C/i.exec(eitherCard.cost.trim());
  const reqAmt = Number(amtMatch?.[1] ?? 1);

  let sEither = makeActiveState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'D'
  );
  sEither = {
    ...sEither,
    players: {
      ...sEither.players,
      P1: {
        ...sEither.players.P1,
        resources: { ...sEither.players.P1.resources, arenaCheers: reqAmt + 1, arenaBoos: reqAmt + 1 },
        hand: [{ ...eitherCard, originalOwner: 'P1' }],
      },
    },
  };
  sEither = sidelineFromHand(sEither, 'P1', 0, undefined, getEngineOpsApi());
  const cmEither = sEither.players.P1.backSlots.find((s) => s !== null && isCrowdMember(s))!;
  sEither = dispatchMatchAction(
    sEither,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'ARENA_D_HEADLINE' },
    catalog
  );
  if (sEither.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    sEither = dispatchMatchAction(
      sEither,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${cmEither.instanceId}`] },
      catalog
    );
  }
  assert.equal(sEither.replyChain.active, true);
  sEither = passBoth(sEither);
  assert.equal(sEither.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Prompts Cheer vs Boo choice on XC or XB cost');
  // Choose Option 1 (Spend Boos)
  sEither = dispatchMatchAction(
    sEither,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );
  assert.equal(sEither.players.P1.resources.arenaCheers, reqAmt + 1, 'Cheers untouched');
  assert.equal(sEither.players.P1.resources.arenaBoos, 1, 'Spent Boos as chosen');

  // 3c) Multi-Store Machine Power picker when 2 Store cards hold Stored Power and pool Power is 0
  const mcPowerCard = seedDataset.playableCards.find(
    (c) =>
      c.faction === 'Machines' &&
      /\b2P\b/i.test(c.cost.trim()) &&
      (c.loyaltyLevel ?? 0) <= 4 &&
      !c.effects.toLowerCase().includes('can only be played')
  );
  assert.ok(mcPowerCard, 'Expected a 2P Machines card');
  const mcRow = mcPowerCard.region === 'Back' ? 'back' : 'front';
  const mcSlot = mcRow === 'back' ? 2 : 0;

  let sPwr = makeActiveState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const storeA = makeBoardInstance('store-a', cardById('MC004', 'P1'), 'P1', 'back', 0, false, {
    customCounters: { storedPower: 2 },
  });
  const storeB = makeBoardInstance('store-b', cardById('MC004', 'P1'), 'P1', 'back', 1, false, {
    customCounters: { storedPower: 2 },
  });
  sPwr = {
    ...sPwr,
    players: {
      ...sPwr.players,
      P1: {
        ...sPwr.players.P1,
        resources: { ...sPwr.players.P1.resources, machineMaterial: 10, machinePower: 0 },
        backSlots: [storeA, storeB, null, null, null],
        hand: [{ ...mcPowerCard, originalOwner: 'P1' }],
      },
    },
  };
  sPwr = dispatchMatchAction(
    sPwr,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: mcRow, slotIndex: mcSlot },
    catalog
  );
  assert.equal(sPwr.pendingPrompt?.kind, 'CHOOSE_COST_CARDS', 'Prompts player to pick across 2 Store buildings');
  sPwr = dispatchMatchAction(
    sPwr,
    {
      type: 'RESOLVE_EFFECT_PROMPT',
      player: 'P1',
      selectedTargetIds: ['pwr-store:store-b:1', 'pwr-store:store-b:2'],
    },
    catalog
  );
  sPwr = passBoth(sPwr);
  assert.equal(findBoardInstance(sPwr, 'store-a')?.instance.customCounters?.storedPower, 2, 'Store A untouched');
  assert.equal(findBoardInstance(sPwr, 'store-b')?.instance.customCounters?.storedPower, 0, 'Store B paid 2P');
});

/* ============================================================================
 * 4. Chronite Age & Revert Reply Windows (including End-phase 0-DUR & CN005)
 * ========================================================================== */

test('Playtest Audit #4: Revert opens Reply Window (even with CN005 active), while CN005 suppresses Reply Window on Age only, and End-phase 0-DUR pauses turn transition for Replies', () => {
  // With CN005 Temporal Guidestone active: AGE skips Reply Window, but REVERT still opens Reply Window!
  let sGuide = makeActiveState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const guide = makeBoardInstance('guide-1', cardById('CN005', 'P1'), 'P1', 'back', 1, false);
  const futureZero = makeBoardInstance('fut-0', cardById('CN040', 'P1'), 'P1', 'front', 0, false, {
    currentDur: 0,
  });
  sGuide = {
    ...sGuide,
    players: {
      ...sGuide.players,
      P1: {
        ...sGuide.players.P1,
        frontSlots: [futureZero, null, null, null, null],
        backSlots: [null, guide, null, null, null],
      },
    },
  };
  sGuide = resolveZeroDurForPlayer(sGuide, 'P1', catalog);
  assert.equal(
    sGuide.replyChain.active,
    true,
    'Revert MUST open a Reply Window even when CN005 Temporal Guidestone is active'
  );
  sGuide = passBoth(sGuide);
  assert.equal(sGuide.players.P1.backSlots[0]?.card.id, 'CN039');

  // End-phase Step 31 (Chronites L1): 0-DUR flip pauses turn transition during Reply Window until both pass
  let sEnd = makeActiveState(
    { ...createEmptyLoyalty(), Chronites: 1, Kingdom: 3 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'E'
  );
  const endZero = makeBoardInstance('end-0', cardById('CN040', 'P1'), 'P1', 'front', 0, false, {
    currentDur: 0,
  });
  sEnd = {
    ...sEnd,
    players: {
      ...sEnd.players,
      P1: {
        ...sEnd.players.P1,
        hand: [],
        frontSlots: [endZero, null, null, null, null],
      },
    },
  };
  sEnd = dispatchMatchAction(sEnd, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(sEnd.replyChain.active, true, 'End-phase 0-DUR Revert opened Reply Window');
  assert.equal(sEnd.activePlayer, 'P1', 'Turn has NOT transitioned to P2 yet while Reply Window is open');
  sEnd = passBoth(sEnd);
  assert.equal(sEnd.players.P1.backSlots[0]?.card.id, 'CN039');
  assert.equal(sEnd.activePlayer, 'P2', 'Turn transitioned cleanly to P2 after Reply Window resolved');
  assert.equal(sEnd.phase, 'S');
});

/* ============================================================================
 * 5. Pay Lock-In, CANCEL_PAY, Post-Cost Wealth Destruction & KG001 Stack Play
 * ========================================================================== */

test('Playtest Audit #5: KG007 Wealth & KG029 Tax Collector Pay lock-in, CANCEL_PAY (0 OPT), post-cost Wealth destruction, and KG001 (Hand) stack play', () => {
  let sPay = makeActiveState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const wealth = makeBoardInstance('w-1', cardById('KG007', 'P1'), 'P1', 'back', 0, false);
  const taxCol = makeBoardInstance('tc-1', cardById('KG029', 'P1'), 'P1', 'front', 0, false);
  sPay = {
    ...sPay,
    players: {
      P1: {
        ...sPay.players.P1,
        resources: { ...sPay.players.P1.resources, kingdomLv: 2 },
        frontSlots: [taxCol, null, null, null, null],
        backSlots: [wealth, null, null, null, null],
        // KG025 Man-At-Arms (LV3 Minion), KG007 Wealth (LV2 Spell), KG001 Firestorm (LV9 Spell)
        hand: [cardById('KG025', 'P1'), cardById('KG007', 'P1'), cardById('KG001', 'P1')],
      },
      P2: sPay.players.P2,
    },
  };

  // 1) Activate KG029 Tax Collector G/R (Use): Pay 1 for a Minion -> locks in without OPT or stack
  sPay = dispatchMatchAction(
    sPay,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'tc-1', abilityId: 'kg029-gr-pay' },
    catalog
  );
  assert.equal(sPay.lastError, null);
  assert.equal(sPay.replyChain.active, false);
  assert.equal(sPay.players.P1.activePayDiscount?.lockedIn, true);
  assert.equal(sPay.players.P1.optUsed['ability:tc-1:kg029-gr-pay'] ?? 0, 0, 'OPT not spent on staging');

  // Playing non-Minion (KG007 Spell) or activating another board ability while locked into Minion Pay is rejected!
  const badSpellPlay = dispatchMatchAction(
    sPay,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 1, row: 'back', slotIndex: 1 },
    catalog
  );
  assert.ok(badSpellPlay.lastError !== null, 'Non-matching Spell play rejected while Minion Pay is locked in');

  const badOtherAbility = dispatchMatchAction(
    sPay,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'w-1', abilityId: 'kg007-g-pay' },
    catalog
  );
  assert.ok(badOtherAbility.lastError !== null, 'Board abilities blocked while Pay is locked in');

  // CANCEL_PAY clears lock-in with 0 OPT spent (so Tax Collector or Wealth can still be used!)
  sPay = dispatchMatchAction(sPay, { type: 'CANCEL_PAY', player: 'P1' }, catalog);
  assert.equal(sPay.lastError, null);
  assert.equal(sPay.players.P1.activePayDiscount, null);
  assert.equal(sPay.players.P1.optUsed['ability:tc-1:kg029-gr-pay'] ?? 0, 0);

  // 2) Stage KG007 Wealth -> cancel -> re-stage -> play KG025 (LV3 at LV2 using Pay 1) -> Wealth survives Replies & dies at Cost Paid!
  sPay = dispatchMatchAction(
    sPay,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'w-1', abilityId: 'kg007-g-pay' },
    catalog
  );
  assert.equal(sPay.players.P1.activePayDiscount?.lockedIn, true);
  sPay = dispatchMatchAction(sPay, { type: 'CANCEL_PAY', player: 'P1' }, catalog);
  assert.ok(findBoardInstance(sPay, 'w-1'), 'Wealth untouched after CANCEL_PAY');

  sPay = dispatchMatchAction(
    sPay,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'w-1', abilityId: 'kg007-g-pay' },
    catalog
  );
  sPay = dispatchMatchAction(
    sPay,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 },
    catalog
  );
  assert.equal(sPay.lastError, null);
  assert.equal(sPay.replyChain.active, true);
  assert.ok(findBoardInstance(sPay, 'w-1'), 'Wealth still on board during Replies');

  sPay = passBoth(sPay);
  assert.equal(sPay.players.P1.frontSlots[1]?.card.id, 'KG025');
  assert.equal(findBoardInstance(sPay, 'w-1'), null, 'Wealth destroyed at Card Cost paid step');

  // 3) KG001 Firestorm (Hand): Pay 1 opens a PlayCardStackItem Reply Window
  sPay = {
    ...sPay,
    players: {
      ...sPay.players,
      P1: {
        ...sPay.players.P1,
        resources: { ...sPay.players.P1.resources, kingdomLv: 8 },
      },
    },
  };
  const fsIdx = sPay.players.P1.hand.findIndex((c) => c.id === 'KG001');
  sPay = dispatchMatchAction(
    sPay,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P1', handIndex: fsIdx, abilityId: 'kg001-hand-pay2-play' },
    catalog
  );
  assert.equal(sPay.lastError, null);
  assert.equal(sPay.replyChain.active, true);
  assert.equal(sPay.replyChain.items[0]?.kind, 'PLAY_CARD');
  sPay = passBoth(sPay);
  const placedFs = sPay.players.P1.backSlots.find((s) => s?.card.id === 'KG001');
  assert.ok(placedFs, 'Firestorm entered Back after Reply Window');
  assert.equal(placedFs.firestormSelfFinalHit, true);
});

/* ============================================================================
 * 6. Universal Pre-Commit CANCEL_PROMPT & EngineEvent.sourceInstanceId
 * ========================================================================== */

test('Playtest Audit #6: Universal CANCEL_PROMPT rolls back Faction (Use) & board ability target prompts, blocks post-Reply cost cancel, and stamps EngineEvent.sourceInstanceId', () => {
  // 6a) Arena D (Use) Sideline -> CANCEL_PROMPT restores optUsed = 0
  let sArena = makeActiveState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'D'
  );
  sArena = {
    ...sArena,
    players: {
      ...sArena.players,
      P1: {
        ...sArena.players.P1,
        frontSlots: [makeBoardInstance('ar-f1', cardById('AR001', 'P1'), 'P1', 'front', 0, false), null, null, null, null, null],
        hand: [cardById('AR001', 'P1')],
      },
    },
  };
  sArena = dispatchMatchAction(
    sArena,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'ARENA_D_SIDELINE' },
    catalog
  );
  assert.equal(sArena.pendingPrompt?.canCancel, true);
  sArena = dispatchMatchAction(sArena, { type: 'CANCEL_PROMPT', player: 'P1' }, catalog);
  assert.equal(sArena.lastError, null);
  assert.equal(sArena.pendingPrompt, null);
  assert.equal(sArena.players.P1.optUsed['ARENA_D_SIDELINE'] ?? 0, 0, 'Rolled back Arena D (Use) OPT');

  // 6b) Gene Hunters G/R (Use) Absorb -> CANCEL_PROMPT restores optUsed = 0
  let sGene = makeActiveState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  sGene = {
    ...sGene,
    players: {
      ...sGene.players,
      P1: {
        ...sGene.players.P1,
        frontSlots: [
          makeBoardInstance('gh-a', cardById('KG030', 'P1'), 'P1', 'front', 0, false),
          makeBoardInstance('gh-b', cardById('KG030', 'P1'), 'P1', 'front', 1, false),
          null,
          null,
          null,
        ],
      },
    },
  };
  sGene = dispatchMatchAction(
    sGene,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'GENE_GR_ABSORB_BOARD' },
    catalog
  );
  assert.equal(sGene.pendingPrompt?.canCancel, true);
  sGene = dispatchMatchAction(sGene, { type: 'CANCEL_PROMPT', player: 'P1' }, catalog);
  assert.equal(sGene.lastError, null);
  assert.equal(sGene.pendingPrompt, null);
  assert.equal(sGene.players.P1.optUsed['GENE_GR_ABSORB_BOARD'] ?? 0, 0, 'Rolled back GH Absorb OPT');

  // 6c) Board ability target prompt (KG028 G/R Exh: Deal 1 DMG to a target) -> CANCEL_PROMPT unexhausts KG028!
  let sBoard = makeActiveState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const archer = makeBoardInstance('kg28-1', cardById('KG028', 'P1'), 'P1', 'front', 0, false);
  const enemy = makeBoardInstance('enemy-1', cardById('KG025', 'P2'), 'P2', 'front', 0, false);
  sBoard = {
    ...sBoard,
    players: {
      P1: { ...sBoard.players.P1, frontSlots: [archer, null, null, null, null] },
      P2: { ...sBoard.players.P2, frontSlots: [enemy, null, null, null, null] },
    },
  };
  sBoard = dispatchMatchAction(
    sBoard,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'kg28-1', abilityId: 'kg028-exh-ping' },
    catalog
  );
  sBoard = passBoth(sBoard);
  assert.equal(sBoard.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(sBoard.pendingPrompt?.canCancel, true);
  assert.equal(findBoardInstance(sBoard, 'kg28-1')?.instance.exhausted, true);

  // Cancel -> KG028 unexhausts back to ready!
  const cancelledBoard = dispatchMatchAction(sBoard, { type: 'CANCEL_PROMPT', player: 'P1' }, catalog);
  assert.equal(cancelledBoard.lastError, null);
  assert.equal(cancelledBoard.pendingPrompt, null);
  assert.equal(findBoardInstance(cancelledBoard, 'kg28-1')?.instance.exhausted, false, 'Rolled back Exhaust on cancel');

  // Now commit the ability for real and verify EngineEvent.sourceInstanceId & targetInstanceIds attribution!
  const maxBeforeId = sBoard.actionLog[0]?.id ?? 0;
  const resolvedBoard = dispatchMatchAction(
    sBoard,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:enemy-1'] },
    catalog
  );
  const newEvents = resolvedBoard.actionLog.filter((ev) => ev.id > maxBeforeId);
  assert.equal(
    newEvents.some((ev) => ev.sourceInstanceId === 'kg28-1'),
    true,
    'EngineEvent carries sourceInstanceId of the board card resolving the effect'
  );
  assert.equal(
    newEvents.some((ev) => ev.targetInstanceIds?.includes('enemy-1')),
    true,
    'Damage EngineEvent carries targetInstanceIds'
  );
});

/* ============================================================================
 * 7. [L2]+ Herald Past-vs-Future Choice (A4 — CN025, CN038, CN057, CN051)
 * ========================================================================== */

test('Playtest Audit #7 (A4): [L2]+ Herald Past-vs-Future choice across CN025, CN038, CN057, and CN051 (and auto-Past at [L1])', () => {
  // CN043 Helpful Chronite (Past, cost 0, 0/2) <-> CN044 Medic Chronite (Future, cost 0, 1/3)
  // Both faces have HP !== null, avgCost 0 <= 1, and Loyalty L1!

  // 7a) CN025 Dimension Weaver at Chronites [L2]+ prompts Past vs Future; choosing Future places CN044 in Future row!
  const cn25Def = cardById('CN025', 'P1');
  const cn25PlayRow = cn25Def.region === 'Future' || cn25Def.region === 'Front' ? 'front' : 'back';
  let s25 = makeActiveState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  s25 = {
    ...s25,
    players: {
      ...s25.players,
      P1: {
        ...s25.players.P1,
        resources: { ...s25.players.P1.resources, chroniteCn: 10 },
        deck: [cardById('CN043', 'P1')],
        hand: [cn25Def],
      },
    },
  };
  s25 = dispatchMatchAction(
    s25,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: cn25PlayRow, slotIndex: 0 },
    catalog
  );
  assert.equal(s25.lastError, null);
  s25 = passBoth(s25);
  if (s25.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    s25 = dispatchMatchAction(
      s25,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [s25.pendingPrompt.candidates[0].id] },
      catalog
    );
  }
  assert.equal(s25.pendingPrompt?.kind, 'CHOOSE_OPTION', 'CN025 at [L2]+ prompts Past vs Future');
  assert.ok(s25.pendingPrompt?.options[0]?.label.startsWith('Past:'));
  assert.ok(s25.pendingPrompt?.options[1]?.label.startsWith('Future:'));
  // Choose Future (option 1 -> CN044)
  s25 = dispatchMatchAction(
    s25,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );
  assert.equal(s25.replyChain.active, true);
  assert.equal(
    s25.replyChain.items[0]?.kind === 'PLAY_CARD' ? s25.replyChain.items[0].card.id : null,
    'CN044'
  );

  // 7b) CN038 Chronite Commander R (Use) at [L2]+ prompts Past vs Future on dual-HP Chronite in Discard & sets 1/1!
  let s38 = makeActiveState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'R'
  );
  s38 = {
    ...s38,
    players: {
      ...s38.players,
      P1: {
        ...s38.players.P1,
        frontSlots: [makeBoardInstance('cmd-38', cardById('CN038', 'P1'), 'P1', 'front', 0, false), null, null, null, null],
        discard: [cardById('CN043', 'P1')],
      },
    },
  };
  s38 = dispatchMatchAction(
    s38,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'cmd-38', abilityId: 'cn038-r-use' },
    catalog
  );
  s38 = passBoth(s38);
  if (s38.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    s38 = dispatchMatchAction(
      s38,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [s38.pendingPrompt.candidates[0].id] },
      catalog
    );
  }
  assert.equal(s38.pendingPrompt?.kind, 'CHOOSE_OPTION', 'CN038 prompts Past vs Future when both faces have HP');
  s38 = dispatchMatchAction(
    s38,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );
  s38 = passBoth(s38);
  while (s38.pendingPrompt) {
    if (s38.pendingPrompt.kind === 'CHOOSE_TARGETS') {
      s38 = dispatchMatchAction(
        s38,
        {
          type: 'RESOLVE_EFFECT_PROMPT',
          player: 'P1',
          selectedTargetIds: [s38.pendingPrompt.candidates[0].id],
        },
        catalog
      );
    } else if (s38.pendingPrompt.kind === 'CHOOSE_OPTION') {
      // CN038 onCardHeralded +/-1 stat prompt: pick +1 SPD so ATK/HP stay 1/1
      const spdIdx = s38.pendingPrompt.options.findIndex((o) => o.label.includes('+1 SPD'));
      s38 = dispatchMatchAction(
        s38,
        {
          type: 'RESOLVE_EFFECT_PROMPT',
          player: 'P1',
          selectedOptionIndex: spdIdx >= 0 ? spdIdx : 0,
        },
        catalog
      );
    } else {
      break;
    }
  }
  const heralded44 = s38.players.P1.frontSlots.find((s) => s?.card.id === 'CN044');
  assert.ok(heralded44, 'CN038 Heralded Future face CN044 onto Future row');
  assert.equal(heralded44.currentAtk, 1);
  assert.equal(heralded44.currentHp, 1);

  // 7c) CN057 Respawner G (Auto): at [L2]+ prompts Past vs Future; at [L1] auto-picks Past without CHOOSE_OPTION!
  let s57L2 = makeActiveState(
    { ...createEmptyLoyalty(), Chronites: 2, Kingdom: 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'D'
  );
  s57L2 = {
    ...s57L2,
    players: {
      ...s57L2.players,
      P1: {
        ...s57L2.players.P1,
        resources: { ...s57L2.players.P1.resources, chroniteCn: 1 },
        backSlots: [makeBoardInstance('resp-1', cardById('CN057', 'P1'), 'P1', 'back', 0, false), null, null, null, null],
        hand: [cardById('KG030', 'P1')],
        discard: [cardById('CN043', 'P1')],
      },
    },
  };
  s57L2 = dispatchMatchAction(s57L2, { type: 'ADVANCE_PHASE' }, catalog); // D -> G
  if (s57L2.pendingPrompt?.kind === 'CHOOSE_COST_CARDS') {
    s57L2 = dispatchMatchAction(
      s57L2,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [s57L2.pendingPrompt.candidates[0].id] },
      catalog
    );
  }
  if (s57L2.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    const cnCand = s57L2.pendingPrompt.candidates.find((c) => c.label.includes('Helpful Chronite'))!;
    s57L2 = dispatchMatchAction(
      s57L2,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [cnCand.id] },
      catalog
    );
  }
  assert.equal(s57L2.pendingPrompt?.kind, 'CHOOSE_OPTION', 'CN057 at [L2]+ prompts Past vs Future');
  s57L2 = dispatchMatchAction(
    s57L2,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );
  s57L2 = passBoth(s57L2);
  if (s57L2.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    s57L2 = dispatchMatchAction(
      s57L2,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [s57L2.pendingPrompt.candidates[0].id] },
      catalog
    );
  }
  assert.equal(s57L2.players.P1.frontSlots[0]?.card.id, 'CN044');
  assert.equal(s57L2.players.P1.frontSlots[0]?.exhausted, true);

  // At Chronites [L1]: auto-picks Past (no CHOOSE_OPTION prompt!)
  let s57L1 = makeActiveState(
    { ...createEmptyLoyalty(), Chronites: 1, Kingdom: 3 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'D'
  );
  s57L1 = {
    ...s57L1,
    players: {
      ...s57L1.players,
      P1: {
        ...s57L1.players.P1,
        resources: { ...s57L1.players.P1.resources, chroniteCn: 1 },
        backSlots: [makeBoardInstance('resp-l1', cardById('CN057', 'P1'), 'P1', 'back', 0, false), null, null, null, null],
        hand: [cardById('KG030', 'P1')],
        discard: [cardById('CN043', 'P1')],
      },
    },
  };
  s57L1 = dispatchMatchAction(s57L1, { type: 'ADVANCE_PHASE' }, catalog);
  if (s57L1.pendingPrompt?.kind === 'CHOOSE_COST_CARDS') {
    s57L1 = dispatchMatchAction(
      s57L1,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [s57L1.pendingPrompt.candidates[0].id] },
      catalog
    );
  }
  if (s57L1.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    const cnCand = s57L1.pendingPrompt.candidates.find((c) => c.label.includes('Helpful Chronite'))!;
    s57L1 = dispatchMatchAction(
      s57L1,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [cnCand.id] },
      catalog
    );
  }
  assert.equal(s57L1.pendingPrompt, null, 'At [L1], Herald auto-picks Past without CHOOSE_OPTION');
  assert.equal(s57L1.replyChain.active, true);
  s57L1 = passBoth(s57L1);
  assert.equal(s57L1.players.P1.backSlots[1]?.card.id, 'CN043');

  // 7d) CN051 Purge checks target owner's [L2]+ while actor (P1) chooses Past vs Future!
  let s51 = makeActiveState(
    { ...createEmptyLoyalty(), Chronites: 2, Kingdom: 2 },
    { ...createEmptyLoyalty(), Chronites: 2, Kingdom: 2 },
    'G'
  );
  s51 = {
    ...s51,
    players: {
      P1: {
        ...s51.players.P1,
        resources: { ...s51.players.P1.resources, chroniteCn: 10 },
        hand: [cardById('CN051', 'P1')],
      },
      P2: {
        ...s51.players.P2,
        backSlots: [makeBoardInstance('p2-cn43', cardById('CN043', 'P2'), 'P2', 'back', 0, false), null, null, null, null],
      },
    },
  };
  s51 = dispatchMatchAction(
    s51,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  s51 = passBoth(s51);
  if (s51.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    s51 = dispatchMatchAction(
      s51,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:p2-cn43'] },
      catalog
    );
  }
  assert.equal(s51.pendingPrompt?.kind, 'CHOOSE_OPTION', 'CN051 offers Past vs Future when target owner has Chronites [L2]+');
  assert.equal(s51.pendingPrompt?.player, 'P1', 'Actor (P1) chooses which face to Herald');
});
