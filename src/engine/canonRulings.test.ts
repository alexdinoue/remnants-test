import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedDataset } from '../data/tabs';
import { getEffectiveBoardAtk, makeBoardInstance } from './board';
import { destroyBoardCard, getEngineOpsApi, obliterateBoardCard } from './damage';
import { getEffectiveFactionTier, hasFactionAccess } from './factionAccess';
import { createEmptyLoyalty, cardMatchesNameSubstring, getEffectiveSpdInState, isCardUnique } from './factions';
import { canPlayCardAsPurityToken } from './harnessHelpers';
import { enterStartPhase } from './phases';
import { reanimateCardFromDiscard } from './reanimators';
import { createInitialMatchState, dispatchMatchAction } from './reducer';
import type { CardDefinition, LoyaltyAllocation, MatchState, PlayerId } from './types';

const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));

function cardById(id: string, originalOwner?: PlayerId): CardDefinition {
  const c = catalog.get(id);
  assert.ok(c, `Expected card ${id} in seed catalog`);
  return originalOwner ? { ...c, originalOwner } : { ...c };
}

function passBoth(state: MatchState): MatchState {
  let s = state;
  let guard = 0;
  while (s.replyChain.active && !s.pendingPrompt && guard < 12) {
    s = dispatchMatchAction(s, { type: 'PASS_PRIORITY', player: s.priorityPlayer }, catalog);
    guard += 1;
  }
  return s;
}

function makeActiveState(
  p1Loyalty: LoyaltyAllocation,
  p2Loyalty: LoyaltyAllocation,
  phase: 'S' | 'D' | 'G' | 'C' | 'R' | 'E' = 'G'
): MatchState {
  const base = createInitialMatchState(p1Loyalty, p2Loyalty, 'MATCH');
  return {
    ...base,
    stage: 'ACTIVE',
    phase,
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    turnNumber: 2,
  };
}

test('Canon Ruling #1 & #2: KG017 Mercenary resets 0 HP -> 1 HP on save; KG001 Firestorm enforces distinct targets & prompts final hit (can re-target previous card)', () => {
  // #1: KG017 Mercenary hitting 0 HP from lethal damage resets to 1 HP on -2 LV save
  let s1 = makeActiveState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const merc = makeBoardInstance('merc-1', cardById('KG017', 'P1'), 'P1', 'front', 0, false, {
    currentHp: 0,
  });
  s1 = {
    ...s1,
    players: {
      ...s1.players,
      P1: {
        ...s1.players.P1,
        resources: { ...s1.players.P1.resources, kingdomLv: 5 },
        frontSlots: [merc, null, null, null, null],
      },
    },
  };
  s1 = destroyBoardCard(s1, 'P1', 'front', 0, 'P2', 'lethal damage');
  assert.equal(s1.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Mercenary prompts -2 LV survival');
  s1 = dispatchMatchAction(s1, { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 }, catalog);
  assert.equal(s1.players.P1.frontSlots[0]?.currentHp, 1, 'Mercenary surviving from 0 HP resets to 1 HP');
  assert.equal(s1.players.P1.resources.kingdomLv, 3);

  // #2: KG001 Firestorm enforces distinct targets across 3/2/1/Spell destroy, while final hit can re-target a previous card
  let s2 = makeActiveState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'E'
  );
  const fs = makeBoardInstance('fs-1', cardById('KG001', 'P1'), 'P1', 'back', 0, false);
  const bigCard = makeBoardInstance('big-1', cardById('KG011', 'P2'), 'P2', 'back', 0, false, {
    currentHp: 6,
    maxHp: 6,
  });
  const smallCard = makeBoardInstance('small-1', cardById('KG030', 'P2'), 'P2', 'front', 0, false);
  s2 = {
    ...s2,
    players: {
      ...s2.players,
      P1: { ...s2.players.P1, backSlots: [fs, null, null, null, null] },
      P2: {
        ...s2.players.P2,
        frontSlots: [smallCard, null, null, null, null],
        backSlots: [bigCard, null, null, null, null],
      },
    },
  };
  s2 = dispatchMatchAction(
    s2,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'fs-1', abilityId: 'kg001-e-barrage' },
    catalog
  );
  s2 = passBoth(s2);
  // Pick bigCard for 3 DMG (survives at 3 HP)
  assert.equal(s2.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  s2 = dispatchMatchAction(s2, { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:big-1'] }, catalog);
  assert.equal(s2.players.P2.backSlots[0]?.currentHp, 3);
  // Next prompt (2 DMG) MUST exclude big-1!
  assert.equal(s2.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.ok(
    !s2.pendingPrompt.candidates.some((c) => c.id === 'board:big-1'),
    'Firestorm 2 DMG step must exclude previously targeted big-1'
  );
  // Pick small-1 for 2 DMG (kills it -> 1 destroy)
  s2 = dispatchMatchAction(s2, { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:small-1'] }, catalog);
  // Skip 1 DMG (if any) & Spell destroy -> final burn prompt targets up to 1 card (may re-target big-1, never a player; optional skip allowed)
  assert.equal(s2.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(s2.pendingPrompt.activeOp.op, 'DEAL_DAMAGE');
  assert.equal(s2.pendingPrompt.activeOp.amount, 1);
  assert.equal(s2.pendingPrompt.minTargets, 0, 'Firestorm final burn is optional ("up to 1 card")');
  assert.ok(
    s2.pendingPrompt.candidates.some((c) => c.id === 'board:big-1'),
    'Firestorm final burn MAY re-target a previously targeted card (big-1)'
  );
  assert.ok(
    !s2.pendingPrompt.candidates.some((c) => c.id === 'player:P2'),
    'Firestorm normal E (Exh) final burn targets up to 1 card (cannot target a player)'
  );
  s2 = dispatchMatchAction(s2, { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:big-1'] }, catalog);
  assert.equal(s2.players.P2.backSlots[0]?.currentHp, 2, 'Final 1 DMG hit previously targeted big-1 (3 -> 2 HP)');
});

test('Canon Rulings #6, #7, #8, #9, #10, #22: Arena AR024 battle-only ATK, AR018 L1 enter->Play draw, Crowd Member destruction Boo/Cheer, AR005/AR006 any field, AR004 post-reply optional swap, and Headlined Crowd Member cost', () => {
  // #6: AR024 Confident Combatant +2 ATK expires right after THAT battle (not Combat phase end)
  let s6 = makeActiveState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'C'
  );
  const conf = makeBoardInstance('ar24-1', cardById('AR024', 'P1'), 'P1', 'front', 0, false);
  const tank = makeBoardInstance('tank-1', cardById('KG014', 'P2'), 'P2', 'front', 0, false, {
    currentHp: 10,
    maxHp: 10,
  });
  s6 = {
    ...s6,
    players: {
      ...s6.players,
      P1: { ...s6.players.P1, frontSlots: [conf, null, null, null, null] },
      P2: { ...s6.players.P2, frontSlots: [tank, null, null, null, null] },
    },
  };
  s6 = dispatchMatchAction(
    s6,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'ar24-1', abilityId: 'ar024-c-taunt-attack' },
    catalog
  );
  s6 = passBoth(s6);
  assert.equal(s6.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  s6 = dispatchMatchAction(s6, { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: ['board:tank-1'] }, catalog);
  s6 = passBoth(s6);
  // Confident (base 2 ATK + 2 battle ATK = 4 DMG) dealt 4 DMG (10 -> 6 HP) and now its +2 ATK is cleared!
  assert.equal(s6.players.P2.frontSlots[0]?.currentHp, 6, 'AR024 dealt 4 DMG (2+2) during that battle');
  assert.equal(
    getEffectiveBoardAtk(s6, 'P1', s6.players.P1.frontSlots[0]!),
    2,
    'AR024 +2 ATK cleared immediately after that battle ended'
  );

  // #7: AR018 Tired Combatant at Arena L1 enters exhausted, THEN (Play): Exhaust triggers its draw
  let s7 = makeActiveState(
    { ...createEmptyLoyalty(), Arena: 1 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  s7 = {
    ...s7,
    players: {
      ...s7.players,
      P1: {
        ...s7.players.P1,
        resources: { ...s7.players.P1.resources, arenaCheers: 5, arenaBoos: 5 },
        hand: [{ ...cardById('AR018', 'P1'), l0Override: true }],
        deck: [cardById('AR030', 'P1'), cardById('AR030', 'P1')],
      },
    },
  };
  s7 = dispatchMatchAction(
    s7,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  s7 = passBoth(s7);
  assert.equal(s7.players.P1.frontSlots[0]?.card.id, 'AR018');
  assert.equal(s7.players.P1.hand.length, 1, 'AR018 at L1 still drew 1 from (Play): Exhaust this card');

  // #8: Destroying a Crowd Member awards Boo/Cheer at L1; non-destroy Obliterate does NOT at L1
  let s8 = makeActiveState(
    { ...createEmptyLoyalty(), Arena: 1 },
    { ...createEmptyLoyalty(), Arena: 1 },
    'G'
  );
  const crowd1 = makeBoardInstance('cm-1', { ...cardById('AR030', 'P1'), faceState: 'CROWD_MEMBER' }, 'P1', 'back', 0, false);
  const crowd2 = makeBoardInstance('cm-2', { ...cardById('AR030', 'P1'), faceState: 'CROWD_MEMBER' }, 'P1', 'back', 1, false);
  s8 = {
    ...s8,
    players: {
      ...s8.players,
      P1: { ...s8.players.P1, backSlots: [crowd1, crowd2, null, null, null] },
    },
  };
  s8 = destroyBoardCard(s8, 'P1', 'back', 0, 'P2', 'destroyed crowd member');
  assert.equal(s8.players.P1.resources.arenaBoos, 1, 'Destroying own Crowd Member grants +1 Boo at Arena L1');
  assert.equal(s8.players.P2.resources.arenaCheers, 1, 'Destroying enemy Crowd Member grants +1 Cheer at Arena L1');
  s8 = obliterateBoardCard(s8, 'P1', 'back', 1, 'P2', 'obliterated crowd member');
  assert.equal(s8.players.P1.resources.arenaBoos, 1, 'Non-destruction removal does NOT award Boo at Arena L1');
  assert.equal(s8.players.P2.resources.arenaCheers, 1, 'Non-destruction removal does NOT award Cheer at Arena L1');

  // #9: AR005 Fan Favorite can Headline an OPPONENT'S Back card
  let s9 = makeActiveState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const oppBack = makeBoardInstance('opp-b1', cardById('KG007', 'P2'), 'P2', 'back', 0, false);
  s9 = {
    ...s9,
    players: {
      ...s9.players,
      P1: { ...s9.players.P1, hand: [cardById('AR005', 'P1')], resources: { ...s9.players.P1.resources, arenaCheers: 10 } },
      P2: { ...s9.players.P2, backSlots: [oppBack, null, null, null, null] },
    },
  };
  s9 = dispatchMatchAction(s9, { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 }, catalog);
  s9 = passBoth(s9);
  assert.equal(s9.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.ok(s9.pendingPrompt.candidates.some((c) => c.id === 'board:opp-b1'), 'AR005 can target opponent Back card');
  s9 = dispatchMatchAction(s9, { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:opp-b1'] }, catalog);
  assert.equal(s9.players.P2.frontSlots[0]?.instanceId, 'opp-b1', 'Opponent Back card Headlined to Opponent Front');

  // #10: AR004 Tag Partner triggers automatically after Reply Opportunity with optional Tag-In (and works on Skip too)
  let s10 = makeActiveState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'C'
  );
  const tagPartner = makeBoardInstance('ar04-1', cardById('AR004', 'P1'), 'P1', 'front', 0, false);
  const heavyBack = makeBoardInstance('heavy-1', cardById('KG021', 'P1'), 'P1', 'back', 0, false, {
    currentAtk: 3,
  }); // 3 ATK Knight
  s10 = {
    ...s10,
    players: {
      ...s10.players,
      P1: {
        ...s10.players.P1,
        frontSlots: [tagPartner, null, null, null, null],
        backSlots: [heavyBack, null, null, null, null],
      },
    },
  };
  s10 = dispatchMatchAction(
    s10,
    { type: 'DECLARE_ATTACK', player: 'P1', attackerInstanceId: 'ar04-1', targetPlayer: 'P2', targetInstanceId: null },
    catalog
  );
  s10 = passBoth(s10);
  assert.equal(s10.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'AR004 prompts optional Tag-In right after Reply Opportunity');
  assert.equal(s10.pendingPrompt.minTargets, 0, 'Tag-In is optional (minTargets = 0)');
  s10 = dispatchMatchAction(s10, { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:heavy-1'] }, catalog);
  assert.equal(s10.players.P2.life, 7, 'Headlined Knight (3 ATK) became the new attacker and dealt 3 DMG to P2');
  assert.equal(s10.players.P1.backSlots.some((s) => s?.instanceId === 'ar04-1'), true, 'Tag Partner was Sidelined');

  // #22: ARENA_D_HEADLINE enforces Crowd Member play cost (rejects unaffordable, deducts cost when affordable)
  let s22 = makeActiveState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'D'
  );
  const expensiveCrowd = makeBoardInstance(
    'cm-exp',
    { ...cardById('AR001', 'P1'), faceState: 'CROWD_MEMBER' }, // AR001 costs 2C or 2B
    'P1',
    'back',
    0,
    false
  );
  s22 = {
    ...s22,
    players: {
      ...s22.players,
      P1: { ...s22.players.P1, backSlots: [expensiveCrowd, null, null, null, null] },
    },
  };
  const rejected = dispatchMatchAction(
    s22,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'ARENA_D_HEADLINE' },
    catalog
  );
  assert.ok(rejected.lastError, 'ARENA_D_HEADLINE rejected when player cannot pay Crowd Member play cost');

  // With 2 Boos, Headlining AR001 (cost 1B) succeeds and deducts 1 Boo!
  let s22Paid: MatchState = {
    ...s22,
    players: {
      ...s22.players,
      P1: { ...s22.players.P1, resources: { ...s22.players.P1.resources, arenaBoos: 2 } },
    },
  };
  s22Paid = dispatchMatchAction(
    s22Paid,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'ARENA_D_HEADLINE' },
    catalog
  );
  assert.equal(s22Paid.lastError, null);
  s22Paid = passBoth(s22Paid);
  if (s22Paid.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    s22Paid = dispatchMatchAction(
      s22Paid,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:cm-exp'] },
      catalog
    );
  }
  while (s22Paid.replyChain.active) {
    s22Paid = passBoth(s22Paid);
  }
  assert.equal(s22Paid.players.P1.frontSlots[0]?.card.id, 'AR001', 'Crowd Member Headlined to Front');
  assert.equal(s22Paid.players.P1.resources.arenaBoos, 1, 'Deducted 1 Boo play cost for Headlined Crowd Member');
});

test('Canon Rulings #11, #12, #13, #16: Machines Store transfer window, CN008 0-DUR overflow + wait for E/D, CN038 HP-only Discard Herald, and RA029 GenKeywords #17 non-destroy leave', () => {
  // #11: TRANSFER_MACHINE_POWER blocked outside Store enter/leave/Power-creation window in MATCH mode
  let s11 = makeActiveState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const batt = makeBoardInstance('mc-b', cardById('MC004', 'P1'), 'P1', 'front', 0, false, {
    customCounters: { storedPower: 3 },
  });
  s11 = {
    ...s11,
    players: {
      ...s11.players,
      P1: {
        ...s11.players.P1,
        frontSlots: [batt, null, null, null, null],
        machineStoreWindowOpen: false,
      },
    },
  };
  const blockedTx = dispatchMatchAction(
    s11,
    { type: 'TRANSFER_MACHINE_POWER', player: 'P1', fromInstanceId: 'mc-b', toInstanceId: 'POOL', amount: 1 },
    catalog
  );
  assert.ok(blockedTx.lastError, 'Store power transfer rejected outside enter/leave/Power-creation window');

  // #12: CN008 Sentinel takes damage down to 0 DUR, overflows remaining damage to HP, and waits for E/D to Revert
  let s12 = makeActiveState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'C'
  );
  const sentinel = makeBoardInstance('cn08-1', cardById('CN008', 'P1'), 'P1', 'front', 0, false, {
    currentDur: 2,
    currentHp: 3,
    maxHp: 3,
  });
  const knight = makeBoardInstance('kg21-1', cardById('KG021', 'P2'), 'P2', 'front', 0, false, {
    currentAtk: 3,
  }); // 3 ATK
  s12 = {
    ...s12,
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...s12.players,
      P1: { ...s12.players.P1, frontSlots: [sentinel, null, null, null, null] },
      P2: { ...s12.players.P2, frontSlots: [knight, null, null, null, null] },
    },
  };
  s12 = dispatchMatchAction(
    s12,
    { type: 'DECLARE_ATTACK', player: 'P2', attackerInstanceId: 'kg21-1', targetPlayer: 'P1', targetInstanceId: 'cn08-1' },
    catalog
  );
  s12 = passBoth(s12);
  const sentAfter = s12.players.P1.frontSlots[0]!;
  assert.equal(sentAfter.card.id, 'CN008', 'Sentinel stays as CN008 until E/D 0-DUR phase step');
  assert.equal(sentAfter.currentDur, 0, 'Sentinel took 2 damage to DUR (2 -> 0)');
  assert.equal(sentAfter.currentHp, 2, 'Remaining 1 damage after reaching 0 DUR overflowed to HP (3 -> 2)');

  // #13: CN038 Chronite Commander only offers Discard cards with HP
  let s13 = makeActiveState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'R'
  );
  const cmdr = makeBoardInstance('cn38-1', cardById('CN038', 'P1'), 'P1', 'front', 0, false);
  s13 = {
    ...s13,
    players: {
      ...s13.players,
      P1: {
        ...s13.players.P1,
        frontSlots: [cmdr, null, null, null, null],
        discard: [cardById('KG006', 'P1')], // Fireball has hp === null
      },
    },
  };
  const blockedCmdr = dispatchMatchAction(
    s13,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'cn38-1', abilityId: 'cn038-r-use' },
    catalog
  );
  assert.ok(blockedCmdr.lastError, 'CN038 rejects activation when Discard only has HP-less spells');

  // #16: RA029 Final Resting Place returns banished card to original location on non-destroy leave (Obliterate),
  // and returns to owner's hand on destroy!
  let s16 = makeActiveState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const frpField = makeBoardInstance('ra29-f', cardById('RA029', 'P1'), 'P1', 'back', 0, false, {
    banishedUnder: [
      {
        card: cardById('KG021', 'P2'),
        originalOwner: 'P2',
        originalRow: 'front',
        originalSlotIndex: 1,
        originalZone: 'field',
        returnAtNextEnd: false,
      },
    ],
  });
  const frpDisc = makeBoardInstance('ra29-d', cardById('RA029', 'P1'), 'P1', 'back', 1, false, {
    banishedUnder: [
      {
        card: cardById('KG030', 'P2'),
        originalOwner: 'P2',
        originalRow: 'back',
        originalSlotIndex: 0,
        originalZone: 'discard',
        returnAtNextEnd: false,
      },
    ],
  });
  s16 = {
    ...s16,
    players: {
      ...s16.players,
      P1: { ...s16.players.P1, backSlots: [frpField, frpDisc, null, null, null] },
    },
  };
  // Obliterate frpField -> KG021 returns to P2 Front Slot 1 (original location per GenKeywords #17)
  s16 = obliterateBoardCard(s16, 'P1', 'back', 0, 'P2', 'obliterate test');
  assert.equal(s16.players.P2.frontSlots[1]?.card.id, 'KG021', 'Obliterating RA029 returns banished field card to original slot');
  assert.equal(s16.players.P2.hand.length, 0);

  // Obliterate frpDisc -> KG030 returns to P2 Discard (original location per GenKeywords #17)
  s16 = obliterateBoardCard(s16, 'P1', 'back', 1, 'P2', 'obliterate discard banish test');
  assert.equal(s16.players.P2.discard[0]?.id, 'KG030', 'Obliterating RA029 returns banished discard card to original Discard');
  assert.equal(s16.players.P2.hand.length, 0);
});

test('Canon Rulings #17, #19, #20, #21: ZL003 Purity keeps declared Loyalty, GH013 opponent-owned only, GHR01 Husk in hand with full board, and GH017/GH025 exclude Zal', () => {
  // #17: ZL003 Purity adds L0 to undeclared factions while keeping declared Loyalty intact
  let s17 = makeActiveState(
    { ...createEmptyLoyalty(), Kingdom: 3 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'G'
  );
  s17 = {
    ...s17,
    players: {
      ...s17.players,
      P1: { ...s17.players.P1, usesZal: true, allFactionsL0: true },
    },
  };
  assert.equal(getEffectiveFactionTier(s17.players.P1, 'Kingdom', s17), 3, 'Declared Kingdom L3 preserved with Purity');
  assert.equal(getEffectiveFactionTier(s17.players.P1, 'Arena', s17), 0, 'Undeclared Arena gains L0 from Purity');

  // #19: GH013 Gene Converter Gene triggers ONLY on opponent-owned cards (not own Husks)
  let s19 = makeActiveState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const host = makeBoardInstance('gh-host', cardById('GH029', 'P1'), 'P1', 'front', 0, false, {
    absorbedCards: [
      {
        card: cardById('GH013', 'P1'),
        faceDownHusk: false,
        originalOwner: 'P1',
        attachedAtSeq: 1,
      },
    ],
  });
  const ownHusk: CardDefinition = { ...cardById('GH028', 'P1'), faceState: 'HUSK', cost: '0', region: 'Any' };
  const stolenCard: CardDefinition = { ...cardById('KG030', 'P2'), originalOwner: 'P2', cost: '0' };
  s19 = {
    ...s19,
    players: {
      ...s19.players,
      P1: {
        ...s19.players.P1,
        frontSlots: [host, null, null, null, null],
        hand: [ownHusk, stolenCard],
      },
    },
  };
  const hpStart = s19.players.P1.frontSlots[0]!.currentHp!;
  // Play own Husk -> should NOT trigger GH013 Gene +2 HP
  s19 = dispatchMatchAction(s19, { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 }, catalog);
  s19 = passBoth(s19);
  assert.equal(s19.players.P1.frontSlots[0]!.currentHp, hpStart, 'Own Husk does NOT trigger GH013 Gene +2 HP');
  // Play opponent-owned card -> DOES trigger GH013 Gene +2 HP
  s19 = dispatchMatchAction(s19, { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 2 }, catalog);
  s19 = passBoth(s19);
  assert.equal(s19.players.P1.frontSlots[0]!.currentHp, hpStart + 2, 'Opponent-owned card triggers GH013 Gene +2 HP');

  // #20: GENE_GR_HAND_TO_HUSK works even when the entire board is full (creates Husk in hand!)
  let s20 = makeActiveState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 1 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const fullFront = Array.from({ length: 5 }, (_, i) =>
    makeBoardInstance(`f-${i}`, cardById('GH029', 'P1'), 'P1', 'front', i, false)
  );
  const fullBack = Array.from({ length: 5 }, (_, i) =>
    makeBoardInstance(`b-${i}`, cardById('GH029', 'P1'), 'P1', 'back', i, false)
  );
  s20 = {
    ...s20,
    players: {
      ...s20.players,
      P1: {
        ...s20.players.P1,
        frontSlots: fullFront,
        backSlots: fullBack,
        hand: [cardById('GH028', 'P1')],
      },
    },
  };
  s20 = dispatchMatchAction(
    s20,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'GENE_GR_HAND_TO_HUSK' },
    catalog
  );
  assert.equal(s20.lastError, null, 'Create 1 Husk in hand works even when board is completely full');
  s20 = passBoth(s20);
  assert.equal(s20.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  s20 = dispatchMatchAction(
    s20,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [s20.pendingPrompt.candidates[0].id] },
    catalog
  );
  assert.equal(s20.players.P1.hand[0]?.faceState, 'HUSK', 'Card was flipped into a Husk in hand');

  // #21: GH017 Gene Vault & GH025 Crazed Repurposer exclude Zal cards (Zal is not a faction)
  let s21 = makeActiveState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const vault = makeBoardInstance('gh17-1', cardById('GH017', 'P1'), 'P1', 'back', 0, false);
  const repurp = makeBoardInstance('gh25-1', cardById('GH025', 'P1'), 'P1', 'front', 0, false, {
    absorbedCards: [
      {
        card: cardById('ZL004', 'P1'),
        faceDownHusk: false,
        originalOwner: 'P1',
        attachedAtSeq: 2,
      },
    ],
  });
  s21 = {
    ...s21,
    players: {
      ...s21.players,
      P1: {
        ...s21.players.P1,
        usesZal: true,
        frontSlots: [repurp, null, null, null, null],
        backSlots: [vault, null, null, null, null],
        hand: [cardById('ZL004', 'P1'), cardById('KG030', 'P1')],
      },
    },
  };
  s21 = dispatchMatchAction(
    s21,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'gh17-1', abilityId: 'gh017-gr-use' },
    catalog
  );
  s21 = passBoth(s21);
  // Only KG030 is a valid different-faction candidate (ZL004 excluded!)
  assert.equal(s21.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(s21.pendingPrompt.candidates.length, 1, 'GH017 excluded Zal and offered only Kingdom card');
  assert.equal(s21.pendingPrompt.candidates[0].id, 'hand:P1:1');
  s21 = dispatchMatchAction(
    s21,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P1:1'] },
    catalog
  );
  assert.equal(s21.players.P1.backSlots[0]?.absorbedCards[0]?.card.id, 'KG030', 'GH017 absorbed Kingdom card');

  // Destroying GH025 with only a Zal card absorbed must NOT return the Zal card to hand
  const handCountBefore = s21.players.P1.hand.length;
  s21 = destroyBoardCard(s21, 'P1', 'front', 0, 'P2', 'destroy repurposer');
  assert.equal(s21.players.P1.hand.length, handCountBefore, 'GH025 Gene excluded Zal card as non-faction');
});

test('Balance Patch 1 (Dec 13): MC013 heal 2 (no Initialize), RA022 Play Draw 1 & RA011 HP check, GH019 Back placement, SR015 stack effect cancel, and universal ZL029 Subjugate outside-field discard tax + on-field exemptions', () => {
  // 1) MC013 Defender: no Initialize on Play, and S (Auto) heals up to 2 missing HP without inflating maxHp
  let sDef = makeActiveState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const damagedDef = makeBoardInstance('def-1', cardById('MC013', 'P1'), 'P1', 'front', 0, false, {
    currentHp: 1,
    maxHp: 4,
  });
  sDef = {
    ...sDef,
    players: {
      ...sDef.players,
      P1: {
        ...sDef.players.P1,
        deck: [cardById('MC030', 'P1'), cardById('MC030', 'P1')],
        frontSlots: [damagedDef, null, null, null, null],
      },
    },
  };
  sDef = enterStartPhase(sDef, 'P1', 3, catalog);
  assert.equal(sDef.players.P1.frontSlots[0]?.currentHp, 3, 'MC013 S (Auto) healed 2 missing HP (1/4 -> 3/4)');
  assert.equal(sDef.players.P1.frontSlots[0]?.maxHp, 4, 'MC013 S (Auto) preserved maxHp = 4');
  sDef = enterStartPhase(sDef, 'P1', 4, catalog);
  assert.equal(sDef.players.P1.frontSlots[0]?.currentHp, 4, 'MC013 S (Auto) capped heal at maxHp (3/4 -> 4/4)');

  // 2) RA022 Wandering Spirit (atk: null, hp: null, dur: 3): (Play): Draw 1, and NOT eligible for RA011 Summoning Stone (ATK + HP <= 3 requires HP stat!)
  let sRa = makeActiveState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'R'
  );
  const stone = makeBoardInstance('ra11-1', cardById('RA011', 'P1'), 'P1', 'back', 0, false);
  sRa = {
    ...sRa,
    players: {
      ...sRa.players,
      P1: {
        ...sRa.players.P1,
        backSlots: [stone, null, null, null, null],
        discard: [cardById('RA022', 'P1')],
      },
    },
  };
  const blockedStone = dispatchMatchAction(
    sRa,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'ra11-1', abilityId: 'ra011-r-reanimate' },
    catalog
  );
  assert.ok(blockedStone.lastError, 'RA011 Summoning Stone must reject HP-less RA022 Wandering Spirit');

  // Playing RA022 draws 1 on (Play) and enters with 3 DUR & null HP
  let sRaPlay = makeActiveState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  sRaPlay = {
    ...sRaPlay,
    players: {
      ...sRaPlay.players,
      P1: {
        ...sRaPlay.players.P1,
        hand: [cardById('RA022', 'P1'), cardById('RA020', 'P1')],
        deck: [cardById('RA020', 'P1'), cardById('RA020', 'P1')],
      },
    },
  };
  sRaPlay = dispatchMatchAction(
    sRaPlay,
    {
      type: 'PLAY_FROM_HAND',
      player: 'P1',
      handIndex: 0,
      row: 'front',
      slotIndex: 0,
      buryCostIndices: [1],
    },
    catalog
  );
  sRaPlay = passBoth(sRaPlay);
  assert.equal(sRaPlay.players.P1.frontSlots[0]?.card.id, 'RA022');
  assert.equal(sRaPlay.players.P1.frontSlots[0]?.currentHp, null);
  assert.equal(sRaPlay.players.P1.frontSlots[0]?.currentDur, 3);
  assert.equal(sRaPlay.players.P1.hand.length, 1, 'RA022 (Play): Draw 1 drew 1 card');

  // 3) GH019 Queen Beever (Region: Any): legal in Back row & G (Use) works from Back
  let sGh = makeActiveState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const fodderHusk = makeBoardInstance(
    'gh-fod',
    { ...cardById('GH029', 'P1'), faceState: 'HUSK', atk: 0, hp: 1, dur: 1 },
    'P1',
    'front',
    0,
    false
  );
  const fodderHusk2 = makeBoardInstance(
    'gh-fod2',
    { ...cardById('GH030', 'P1'), faceState: 'HUSK', atk: 0, hp: 1, dur: 1 },
    'P1',
    'front',
    1,
    false
  );
  sGh = {
    ...sGh,
    players: {
      ...sGh.players,
      P1: {
        ...sGh.players.P1,
        frontSlots: [fodderHusk, fodderHusk2, null, null, null],
        hand: [cardById('GH019', 'P1')],
        deck: [cardById('GH029', 'P1'), cardById('GH030', 'P1')],
      },
    },
  };
  sGh = dispatchMatchAction(
    sGh,
    {
      type: 'PLAY_FROM_HAND',
      player: 'P1',
      handIndex: 0,
      row: 'back',
      slotIndex: 0,
      absorbTargetInstanceIds: ['gh-fod', 'gh-fod2'],
    },
    catalog
  );
  assert.equal(sGh.lastError, null, 'GH019 Queen Beever (Region: Any) plays legally into Back row');
  sGh = passBoth(sGh);
  assert.equal(sGh.players.P1.backSlots[0]?.card.id, 'GH019');

  // 4) SR015 Lockdown (Hand) cancels a board Minion/Building's activated effect on the Reply Chain & silences it
  let sLock = makeActiveState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'G'
  );
  const oppScholar = makeBoardInstance('sr18-1', cardById('SR018', 'P2'), 'P2', 'back', 0, false); // Deconstructor G/R (Use): Deal 1 DMG
  sLock = {
    ...sLock,
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...sLock.players,
      P1: { ...sLock.players.P1, hand: [cardById('SR015', 'P1')] },
      P2: { ...sLock.players.P2, backSlots: [oppScholar, null, null, null, null] },
    },
  };
  sLock = dispatchMatchAction(
    sLock,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P2', instanceId: 'sr18-1', abilityId: 'sr018-use-ping' },
    catalog
  );
  sLock = dispatchMatchAction(sLock, { type: 'PASS_PRIORITY', player: 'P2' }, catalog);
  sLock = dispatchMatchAction(
    sLock,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P1', handIndex: 0, abilityId: 'sr015-hand-lockdown' },
    catalog
  );
  assert.equal(sLock.lastError, null);
  sLock = passBoth(sLock);
  assert.equal(sLock.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  sLock = dispatchMatchAction(
    sLock,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:sr18-1'] },
    catalog
  );
  assert.equal(sLock.pendingPrompt, null, 'Canceled SR018 ping never opened its damage target prompt');
  assert.equal(sLock.players.P1.life, 10, 'P1 took 0 damage from canceled SR018 ability');
  assert.equal(sLock.players.P2.backSlots[0]?.effectsDisabled, true, 'SR018 silenced until P1 next Start');

  // 5) ZL029 Subjugate universal outside-the-field +1 discard tax & exemptions:
  let sSub = makeActiveState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Machines: 4 },
    'G'
  );
  sSub = {
    ...sSub,
    players: {
      ...sSub.players,
      P2: {
        ...sSub.players.P2,
        extraDiscardCostUntilStartOf: 'P1',
        blockCostReductionUntilStartOf: null,
        activePayDiscount: { amount: 2, filter: 'ANY', sourceName: 'Wealth' }, // Cost reductions ARE allowed!
        resources: {
          ...sSub.players.P2.resources,
          machinePower: 20,
          arenaCheers: 5,
          arenaBoos: 5,
        },
        deck: [cardById('MC030', 'P2'), cardById('MC030', 'P2'), cardById('MC030', 'P2')],
        discard: [cardById('MC030', 'P2')],
      },
    },
  };

  // 5a) Free Reanimate under Subjugate fails at 0 hand cards, succeeds & discards 1 when 1 hand card exists
  const blockedFreeReanim = reanimateCardFromDiscard(
    sSub,
    'P2',
    'P2',
    0,
    { free: true },
    catalog,
    getEngineOpsApi()
  );
  assert.equal(blockedFreeReanim.players.P2.frontSlots[0], null, 'Free Reanimate blocked at 0 hand cards under Subjugate');

  const withOneHand: MatchState = {
    ...sSub,
    players: {
      ...sSub.players,
      P2: { ...sSub.players.P2, hand: [cardById('AR030', 'P2')] },
    },
  };
  let paidFreeReanim = reanimateCardFromDiscard(
    withOneHand,
    'P2',
    'P2',
    0,
    { free: true },
    catalog,
    getEngineOpsApi()
  );
  while (paidFreeReanim.replyChain.active) {
    paidFreeReanim = passBoth(paidFreeReanim);
  }
  assert.equal(paidFreeReanim.players.P2.frontSlots[0]?.card.id, 'MC030', 'Free Reanimate succeeded after paying 1 discard');
  assert.equal(paidFreeReanim.players.P2.hand.length, 0, 'Subjugate consumed 1 hand card for free Reanimate');
  assert.equal(paidFreeReanim.players.P2.discard[0]?.id, 'AR030', 'Discarded hand card went to Discard');

  // 5b) MC020 Emergency Protocol under Subjugate: each Drone played from deck or hand consumes 1 remaining hand card
  let sEp: MatchState = {
    ...sSub,
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...sSub.players,
      P2: {
        ...sSub.players.P2,
        // After MC020 itself is played + 1 card discarded for MC020, give P2 3 remaining cards [H1, H2, H3]:
        // - Deck-top Drone #1 discards H1 (2 left: [H2, H3])
        // - Hand Drone #1 (H2) discards H3 (0 left -> stops!) => total 2 Drones deployed, 0 left in hand!
        hand: [
          cardById('MC020', 'P2'),
          cardById('AR030', 'P2'),
          cardById('AR030', 'P2'),
          cardById('AR030', 'P2'),
          cardById('AR030', 'P2'),
        ],
      },
    },
  };
  sEp = dispatchMatchAction(
    sEp,
    {
      type: 'PLAY_FROM_HAND',
      player: 'P2',
      handIndex: 0,
      row: 'back',
      slotIndex: 0,
      discardCostIndices: [1],
    },
    catalog
  );
  assert.equal(sEp.lastError, null);
  sEp = passBoth(sEp);
  const epDrones = sEp.players.P2.frontSlots.filter((s) => s?.card.faceState === 'DRONE');
  assert.equal(
    epDrones.length,
    2,
    'Under Subjugate with 3 remaining hand cards, MC020 deployed 1 deck Drone (-1 discard) + 1 hand Drone (-1 discard)'
  );
  assert.equal(sEp.players.P2.hand.length, 0);

  // 5c) Exempt already-on-field Arena Headline: Headlining an on-board Crowd Member with 0 hand cards succeeds!
  const crowdOnBoard = makeBoardInstance(
    'cm-onboard',
    { ...cardById('AR030', 'P2'), faceState: 'CROWD_MEMBER' },
    'P2',
    'back',
    5,
    false
  );
  let sHead: MatchState = {
    ...sSub,
    phase: 'D',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...sSub.players,
      P2: {
        ...sSub.players.P2,
        loyalty: { ...createEmptyLoyalty(), Arena: 4 },
        hand: [], // 0 cards in hand!
        backSlots: [null, null, null, null, null, crowdOnBoard],
      },
    },
  };
  sHead = dispatchMatchAction(
    sHead,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P2', ruleId: 'ARENA_D_HEADLINE' },
    catalog
  );
  assert.equal(sHead.lastError, null, 'Already-on-board Headline is exempt from Subjugate outside-field discard tax');
  sHead = passBoth(sHead);
  if (sHead.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    sHead = dispatchMatchAction(
      sHead,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: ['board:cm-onboard'] },
      catalog
    );
  }
  while (sHead.replyChain.active) {
    sHead = passBoth(sHead);
  }
  assert.equal(sHead.players.P2.frontSlots[0]?.card.id, 'AR030', 'Crowd Member Headlined with 0 hand cards under Subjugate');
});

test('Canon Ruling #23: ZL005 Zal Merchant + Chronites [L2] dual-face rule (CNR01)', () => {
  // Verify CN029 Etinoyhcat (num 00230) is Past and CN030 Tachyonite (num 00229) is Future
  assert.equal(cardById('CN029').region, 'Past');
  assert.equal(cardById('CN030').region, 'Future');

  // 1) Self-cast (actor === handOwner, Chronites L2+): actor chooses Future (CN058 Obliterator) & skips self-obliterate (Play)
  let sSelf = makeActiveState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const merchant1 = makeBoardInstance('zl5-self', cardById('ZL005', 'P1'), 'P1', 'front', 0, false);
  sSelf = {
    ...sSelf,
    players: {
      ...sSelf.players,
      P1: {
        ...sSelf.players.P1,
        resources: { ...sSelf.players.P1.resources, chroniteCn: 10 },
        frontSlots: [merchant1, null, null, null, null],
        hand: [cardById('CN057', 'P1')],
      },
    },
  };
  sSelf = dispatchMatchAction(
    sSelf,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl5-self', abilityId: 'zl005-gr-use' },
    catalog
  );
  sSelf = passBoth(sSelf);
  assert.equal(sSelf.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.ok(
    sSelf.pendingPrompt?.candidates[0]?.sublabel?.includes('Future: Obliterator'),
    'Both Past and Future faces shown on visible Chronites hand candidate'
  );
  sSelf = dispatchMatchAction(
    sSelf,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P1:0'] },
    catalog
  );
  assert.equal(sSelf.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Prompts Zal Merchant actor to choose Past or Future');
  assert.equal(sSelf.pendingPrompt?.player, 'P1');
  sSelf = dispatchMatchAction(
    sSelf,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );
  assert.equal(sSelf.pendingPrompt, null);
  assert.equal(sSelf.players.P1.frontSlots[1]?.card.id, 'CN058', 'CN058 Obliterator Future side entered Front');
  assert.equal(sSelf.players.P1.oblivion.length, 0, 'Skipped CN058 self-obliterate (Play) trigger');
  assert.equal(sSelf.players.P1.hand.length, 0);

  // 2) Opponent-cast (actor has 0 CN Loyalty, handOwner has CN L2+): actor forces Future play (CN029 -> CN030) onto handOwner field
  let sOpp = makeActiveState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Chronites: 2, Kingdom: 2 },
    'G'
  );
  const merchant2 = makeBoardInstance('zl5-opp', cardById('ZL005', 'P1'), 'P1', 'front', 0, false);
  sOpp = {
    ...sOpp,
    players: {
      ...sOpp.players,
      P1: {
        ...sOpp.players.P1,
        resources: { ...sOpp.players.P1.resources, chroniteCn: 10 },
        frontSlots: [merchant2, null, null, null, null],
      },
      P2: {
        ...sOpp.players.P2,
        hand: [cardById('CN029', 'P2')],
      },
    },
  };
  sOpp = dispatchMatchAction(
    sOpp,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl5-opp', abilityId: 'zl005-gr-use' },
    catalog
  );
  sOpp = passBoth(sOpp);
  sOpp = dispatchMatchAction(
    sOpp,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P2:0'] },
    catalog
  );
  assert.equal(
    sOpp.pendingPrompt?.kind,
    'CHOOSE_OPTION',
    'Actor with 0 CN Loyalty gets Past/Future choice when handOwner has CN L2+'
  );
  assert.equal(sOpp.pendingPrompt?.player, 'P1');
  assert.ok(sOpp.pendingPrompt?.options[0]?.label.includes('Etinoyhcat'));
  assert.ok(sOpp.pendingPrompt?.options[1]?.label.includes('Tachyonite'));
  sOpp = dispatchMatchAction(
    sOpp,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );
  assert.equal(sOpp.players.P2.frontSlots[0]?.card.id, 'CN030', 'Forced Future CN030 Tachyonite onto P2 Front');
  assert.equal(sOpp.players.P2.frontSlots[0]?.owner, 'P2');
  assert.equal(sOpp.players.P2.frontSlots[0]?.controller, 'P2');
  assert.equal(sOpp.players.P2.hand.length, 0);

  // 3) handOwner has < L2 Chronites (CN L1) even though actor has CN L4 -> restricted strictly to Past side (CN029)
  let sLow = makeActiveState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Chronites: 1, Kingdom: 3 },
    'G'
  );
  const merchant3 = makeBoardInstance('zl5-low', cardById('ZL005', 'P1'), 'P1', 'front', 0, false);
  sLow = {
    ...sLow,
    players: {
      ...sLow.players,
      P1: {
        ...sLow.players.P1,
        resources: { ...sLow.players.P1.resources, chroniteCn: 10 },
        frontSlots: [merchant3, null, null, null, null],
      },
      P2: {
        ...sLow.players.P2,
        hand: [cardById('CN029', 'P2')],
      },
    },
  };
  sLow = dispatchMatchAction(
    sLow,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl5-low', abilityId: 'zl005-gr-use' },
    catalog
  );
  sLow = passBoth(sLow);
  sLow = dispatchMatchAction(
    sLow,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P2:0'] },
    catalog
  );
  assert.equal(sLow.pendingPrompt, null, 'No Past/Future prompt when handOwner lacks Chronites L2+');
  assert.equal(sLow.players.P2.backSlots[0]?.card.id, 'CN029', 'Strictly played default Past side CN029 into P2 Back');
  assert.equal(sLow.players.P2.frontSlots[0], null);

  // 4) Mandatory single-playable-side auto-resolution: when Back is full, Future auto-resolves without fizzling
  let sAuto = makeActiveState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const merchant4 = makeBoardInstance('zl5-auto', cardById('ZL005', 'P1'), 'P1', 'front', 0, false);
  const fullBack = [0, 1, 2, 3, 4].map((idx) =>
    makeBoardInstance(`b-${idx}`, cardById('CN039', 'P1'), 'P1', 'back', idx, false)
  );
  sAuto = {
    ...sAuto,
    players: {
      ...sAuto.players,
      P1: {
        ...sAuto.players.P1,
        resources: { ...sAuto.players.P1.resources, chroniteCn: 10 },
        frontSlots: [merchant4, null, null, null, null],
        backSlots: fullBack,
        hand: [cardById('CN057', 'P1')],
      },
    },
  };
  sAuto = dispatchMatchAction(
    sAuto,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl5-auto', abilityId: 'zl005-gr-use' },
    catalog
  );
  sAuto = passBoth(sAuto);
  sAuto = dispatchMatchAction(
    sAuto,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P1:0'] },
    catalog
  );
  assert.equal(sAuto.pendingPrompt, null, 'Single playable side auto-resolves without opening fizzleable prompt');
  assert.equal(sAuto.players.P1.frontSlots[1]?.card.id, 'CN058', 'Auto-played playable Future side CN058');
});

test('Balance Patch 2 (Dec 14): MC004 1 DMG, ZL001 permanent copy & 4 substring matchers, ZL002 bipartite stats + card-effect immunity, ZL003 (Hand) + 2/2 tokens, ZL016/17/19/23/24/26/27/28/30', () => {
  // 1) MC004 Drone Cannon: S (Auto) / Initialize destroys 1 Drone to deal 1 damage (down from 2)
  let sMc = makeActiveState(
    { ...createEmptyLoyalty(), Machines: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const fodderDrone = makeBoardInstance(
    'mc-dr-1',
    { ...cardById('MC030', 'P1'), faceState: 'DRONE', atk: 1, hp: 1 },
    'P1',
    'front',
    5,
    false,
    { customFlags: { ignoreFrontCap: true } }
  );
  sMc = {
    ...sMc,
    players: {
      ...sMc.players,
      P1: {
        ...sMc.players.P1,
        resources: { ...sMc.players.P1.resources, machineMaterial: 3, machinePower: 4 },
        frontSlots: [null, null, null, null, null, fodderDrone],
        hand: [cardById('MC004', 'P1')],
      },
    },
  };
  sMc = dispatchMatchAction(
    sMc,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  sMc = passBoth(sMc);
  assert.equal(sMc.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  sMc = dispatchMatchAction(
    sMc,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:mc-dr-1'] },
    catalog
  );
  sMc = dispatchMatchAction(
    sMc,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['player:P2'] },
    catalog
  );
  assert.equal(sMc.players.P2.life, 9, 'MC004 Drone Cannon dealt 1 damage to P2 (10 -> 9)');

  // 2) ZL001 Experiment: Mirror: keeps copied effect past next Start phase + matches all 4 substring name matchers
  const mirrorDef = cardById('ZL001', 'P1');
  assert.equal(cardMatchesNameSubstring(mirrorDef, 'zal'), true);
  assert.equal(cardMatchesNameSubstring(mirrorDef, 'Combatant'), true);
  assert.equal(cardMatchesNameSubstring(mirrorDef, 'Crowd'), true);
  assert.equal(cardMatchesNameSubstring(mirrorDef, 'tired'), true);

  let sMir = makeActiveState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'G'
  );
  const bevDist = makeBoardInstance('ar22-1', cardById('AR022', 'P1'), 'P1', 'back', 0, false);
  const mirrorOnBoard = makeBoardInstance('zl1-1', mirrorDef, 'P1', 'front', 0, true, {
    currentDur: 3,
    copiedEffectCard: cardById('ZL007', 'P1'),
  });
  sMir = {
    ...sMir,
    players: {
      ...sMir.players,
      P1: {
        ...sMir.players.P1,
        usesZal: true,
        frontSlots: [mirrorOnBoard, null, null, null, null],
        backSlots: [bevDist, null, null, null, null],
        deck: [mirrorDef, cardById('AR030', 'P1')],
        hand: [cardById('AR021', 'P1')],
        resources: { ...sMir.players.P1.resources, arenaCheers: 4 },
      },
    },
  };
  // Advance to P1 Start: Mirror unexhausts (triggering AR022 "tired" unexhaust +2 Cheers!) AND retains copiedEffectCard!
  sMir = enterStartPhase(sMir, 'P1', 3, catalog);
  assert.equal(
    sMir.players.P1.frontSlots[0]?.copiedEffectCard?.id,
    'ZL007',
    'ZL001 Mirror retains copied effect across Start phase'
  );
  assert.equal(
    sMir.players.P1.resources.arenaCheers,
    6,
    'AR022 Beverage Distributor granted +2 Cheers when ZL001 Mirror ("tired") unexhausted'
  );
  // AR021 Event Organizer SEARCH_DECK_BY_NAME ("Crowd") finds ZL001 Mirror in deck!
  sMir = { ...sMir, phase: 'G', activePlayer: 'P1', priorityPlayer: 'P1' };
  sMir = dispatchMatchAction(
    sMir,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 },
    catalog
  );
  sMir = passBoth(sMir);
  assert.equal(sMir.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(
    sMir.pendingPrompt?.candidates.some((c) => c.label.includes('Mirror')),
    true,
    'SEARCH_DECK_BY_NAME ("Crowd") includes ZL001 Mirror'
  );

  // 3) ZL002 Experiment: Chimera: bipartite X matching (2 same-faction allies + 1 diff-faction ally + Chimera = 3) & symmetrical card-effect immunity
  let sChim = makeActiveState(createEmptyLoyalty(), { ...createEmptyLoyalty(), Kingdom: 4 }, 'G');
  const kg1 = makeBoardInstance('c-kg1', cardById('KG030', 'P1'), 'P1', 'front', 0, false);
  const kg2 = makeBoardInstance('c-kg2', cardById('KG030', 'P1'), 'P1', 'front', 1, false); // 2nd Kingdom card cannot double-count!
  const mc1 = makeBoardInstance('c-mc1', cardById('MC030', 'P1'), 'P1', 'front', 2, false);
  const monoFront = makeBoardInstance('opp-mono', cardById('ZL017', 'P2'), 'P2', 'front', 0, false); // Front Zal Monolith: -1 ATK to all non-Zal cards
  sChim = {
    ...sChim,
    players: {
      ...sChim.players,
      P1: {
        ...sChim.players.P1,
        usesZal: true,
        frontSlots: [kg1, kg2, mc1, null, null],
        hand: [cardById('ZL002', 'P1')],
      },
      P2: {
        ...sChim.players.P2,
        frontSlots: [monoFront, null, null, null, null],
      },
    },
  };
  sChim = dispatchMatchAction(
    sChim,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 3 },
    catalog
  );
  sChim = passBoth(sChim);
  const chimInst = sChim.players.P1.frontSlots[3]!;
  assert.equal(chimInst.currentAtk, 3, '2 Kingdom + 1 Machines + Chimera = 3 distinct matched factions (not 4)');
  assert.equal(chimInst.currentHp, 3);
  assert.equal(chimInst.currentDur, 3);
  assert.equal(getEffectiveSpdInState(sChim, chimInst.card, 'P1', chimInst), 3);
  // ZL017 Zal Monolith in Front reduces KG030 (L0 non-Zal!) 1 -> 0 ATK, while Chimera ignores Monolith & stays 3 ATK!
  assert.equal(getEffectiveBoardAtk(sChim, 'P1', sChim.players.P1.frontSlots[0]!), 0, 'ZL017 Front lowers L0 non-Zal ATK by 1');
  assert.equal(getEffectiveBoardAtk(sChim, 'P1', chimInst), 3, 'ZL002 Chimera immune to global card ATK debuffs');
  // Untargeted destroy/obliterate/damage card effects fail against Chimera while 0-HP battle death succeeds
  sChim = obliterateBoardCard(sChim, 'P1', 'front', 3, 'P2', 'Test obliterate effect', { fromCardOrFactionEffect: true });
  assert.equal(sChim.players.P1.frontSlots[3]?.card.id, 'ZL002', 'Chimera immune to obliterate card effects');
  sChim = destroyBoardCard(sChim, 'P1', 'front', 3, 'P1', 'Desperation Dinosaur', { fromCardOrFactionEffect: true });
  assert.equal(sChim.players.P1.frontSlots[3]?.card.id, 'ZL002', 'Chimera immune to own untargeted destroy card effects');

  // 4) ZL003 Experiment: Purity: 0 declared factions -> 2/2 Purity Tokens!
  let sPur2 = makeActiveState(createEmptyLoyalty(), { ...createEmptyLoyalty(), Kingdom: 4 }, 'G');
  const purBoard = makeBoardInstance('pur-0fac', cardById('ZL003', 'P1'), 'P1', 'back', 0, false, {
    customFlags: { grantsPurityTokenPlay: true },
  });
  sPur2 = {
    ...sPur2,
    players: {
      ...sPur2.players,
      P1: {
        ...sPur2.players.P1,
        usesZal: true,
        backSlots: [purBoard, null, null, null, null],
        hand: [cardById('KG011', 'P1')], // L1 Keep (P1 has 0 Kingdom Loyalty -> lacks Loyalty!)
      },
    },
  };
  sPur2 = dispatchMatchAction(
    sPur2,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0, asPurityToken: true },
    catalog
  );
  sPur2 = passBoth(sPur2);
  assert.equal(sPur2.players.P1.frontSlots[0]?.currentAtk, 2, '0 declared factions -> 2/2 Purity Token');
  assert.equal(sPur2.players.P1.frontSlots[0]?.currentHp, 2);

  // 5) ZL016 Zal Monument C (Exh): Discard 1 to deal 1 damage to a player instead
  let sMon = makeActiveState(createEmptyLoyalty(), { ...createEmptyLoyalty(), Kingdom: 4 }, 'C');
  const monInst = makeBoardInstance('zl16-c', cardById('ZL016', 'P1'), 'P1', 'back', 0, false);
  sMon = {
    ...sMon,
    players: {
      ...sMon.players,
      P1: {
        ...sMon.players.P1,
        usesZal: true,
        backSlots: [monInst, null, null, null, null],
        hand: [cardById('ZL004', 'P1')],
      },
    },
  };
  sMon = dispatchMatchAction(
    sMon,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl16-c', abilityId: 'zl016-c-exh' },
    catalog
  );
  sMon = passBoth(sMon);
  assert.equal(sMon.pendingPrompt?.kind, 'CHOOSE_OPTION');
  const discPlayerIdx = sMon.pendingPrompt!.options.findIndex((o) => o.label.includes('Discard 1'));
  sMon = dispatchMatchAction(
    sMon,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: discPlayerIdx },
    catalog
  );
  assert.equal(sMon.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  sMon = dispatchMatchAction(
    sMon,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P1:0'] },
    catalog
  );
  sMon = dispatchMatchAction(
    sMon,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['player:P2'] },
    catalog
  );
  assert.equal(sMon.players.P2.life, 9, 'ZL016 C (Exh) discarded 1 to deal 1 damage to P2');
  assert.equal(sMon.players.P1.hand.length, 0);

  // 6) ZL019 Zal Arena C (Exh): temporary 1 ATK on no-ATK fighter reverts back to null after that battle!
  let sZa = makeActiveState(createEmptyLoyalty(), { ...createEmptyLoyalty(), Kingdom: 4 }, 'C');
  const zaInst = makeBoardInstance('zl19-b', cardById('ZL019', 'P1'), 'P1', 'back', 0, false); // HP 5, ATK null, DUR 4
  const enemyWall = makeBoardInstance('kg-wall', cardById('KG011', 'P2'), 'P2', 'back', 0, false); // Keep: ATK null, HP 3
  assert.equal(zaInst.currentHp, 5);
  assert.equal(zaInst.currentDur, 4);
  sZa = {
    ...sZa,
    players: {
      ...sZa.players,
      P1: { ...sZa.players.P1, usesZal: true, backSlots: [zaInst, null, null, null, null] },
      P2: { ...sZa.players.P2, backSlots: [enemyWall, null, null, null, null] },
    },
  };
  sZa = dispatchMatchAction(
    sZa,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl19-b', abilityId: 'zl019-c-exh' },
    catalog
  );
  sZa = passBoth(sZa);
  sZa = dispatchMatchAction(
    sZa,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:zl19-b', 'board:kg-wall'] },
    catalog
  );
  assert.equal(sZa.players.P1.backSlots[0]?.currentAtk, 1, 'Granted 1 ATK during battle on chain');
  sZa = passBoth(sZa);
  assert.equal(sZa.players.P1.backSlots[0]?.currentHp, 4, 'Both dealt 1 battle damage');
  assert.equal(sZa.players.P2.backSlots[0]?.currentHp, 2);
  assert.equal(sZa.players.P1.backSlots[0]?.currentAtk, null, 'Temporary 1 ATK reverted to null after battle');
  assert.equal(sZa.players.P2.backSlots[0]?.currentAtk, null, 'Defender temporary 1 ATK reverted to null after battle');

  // 7) ZL023 Summon optional (0 targets), ZL026 Stall D (Auto) <2 hand self-destroy, ZL027/ZL028 Discard 1, & ZL030 Unique + consecutive-turn lock + End expiry
  assert.equal(isCardUnique(cardById('ZL030')), true, 'ZL030 Manipulate is now a Unique Spell');

  let sStall = makeActiveState(createEmptyLoyalty(), { ...createEmptyLoyalty(), Kingdom: 4 }, 'S');
  const stallInst = makeBoardInstance('zl26-d', cardById('ZL026', 'P1'), 'P1', 'back', 0, false);
  const summonInst = makeBoardInstance('zl23-d', cardById('ZL023', 'P1'), 'P1', 'back', 1, false);
  sStall = {
    ...sStall,
    players: {
      ...sStall.players,
      P1: {
        ...sStall.players.P1,
        usesZal: true,
        hand: [], // 0 cards in hand -> draw 1 in D => 1 card (< 2) -> Stall self-destroys!
        deck: [cardById('ZL004', 'P1'), cardById('ZL004', 'P1')],
        discard: [cardById('KG030', 'P1')],
        backSlots: [stallInst, summonInst, null, null, null],
      },
    },
  };
  sStall = dispatchMatchAction(sStall, { type: 'ADVANCE_PHASE' }, catalog); // S -> D
  if (sStall.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    // ZL023 Summon allows 0 targets ("up to 1 minion")!
    assert.equal(sStall.pendingPrompt.minTargets, 0);
    sStall = dispatchMatchAction(
      sStall,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [] },
      catalog
    );
  }
  assert.equal(
    sStall.players.P1.backSlots.some((b) => b?.card.id === 'ZL026'),
    false,
    'ZL026 Stall destroyed itself in D (Auto) when controller had < 2 cards in hand'
  );

  // ZL027 Acquire D (Use) Discard 1 & ZL028 Outlaw R (Exh) Discard 1
  let sDisc1 = makeActiveState(createEmptyLoyalty(), { ...createEmptyLoyalty(), Machines: 4 }, 'D');
  const acqInst = makeBoardInstance('zl27-1', cardById('ZL027', 'P1'), 'P1', 'back', 0, false);
  const outInst = makeBoardInstance('zl28-1', cardById('ZL028', 'P1'), 'P1', 'back', 1, false, {
    customStringFlags: { outlawFaction: 'Machines' },
  });
  sDisc1 = {
    ...sDisc1,
    players: {
      ...sDisc1.players,
      P1: {
        ...sDisc1.players.P1,
        usesZal: true,
        hand: [cardById('ZL004', 'P1')], // Only 1 card in hand!
        backSlots: [acqInst, outInst, null, null, null],
      },
      P2: {
        ...sDisc1.players.P2,
        hand: [cardById('MC030', 'P2')],
      },
    },
  };
  sDisc1 = dispatchMatchAction(
    sDisc1,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl27-1', abilityId: 'zl027-d-use' },
    catalog
  );
  assert.equal(sDisc1.lastError, null, 'ZL027 Acquire D (Use) legal with 1 card in hand');
  sDisc1 = passBoth(sDisc1);
  sDisc1 = dispatchMatchAction(
    sDisc1,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P1:0'] },
    catalog
  );
  sDisc1 = dispatchMatchAction(
    sDisc1,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P2:0'] },
    catalog
  );
  // Now P1 holds the stolen MC030 (1 card in hand); test ZL028 Outlaw R (Exh) with 1 card in hand!
  sDisc1 = { ...sDisc1, phase: 'R', activePlayer: 'P1', priorityPlayer: 'P1' };
  sDisc1 = dispatchMatchAction(
    sDisc1,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl28-1', abilityId: 'zl028-r-exh' },
    catalog
  );
  assert.equal(sDisc1.lastError, null, 'ZL028 Outlaw R (Exh) legal with 1 card in hand');

  // ZL030 Manipulate: E (Exh) borrow lasts through opponent turn + P1's next S..R, expires entering P1's next E, and blocks consecutive-turn repeat!
  let sMan = makeActiveState(createEmptyLoyalty(), { ...createEmptyLoyalty(), Kingdom: 4 }, 'E');
  const manInst = makeBoardInstance('zl30-p2', cardById('ZL030', 'P1'), 'P1', 'back', 0, false, {
    currentDur: 3,
  });
  sMan = {
    ...sMan,
    turnNumber: 1,
    players: {
      ...sMan.players,
      P1: {
        ...sMan.players.P1,
        usesZal: true,
        deck: [cardById('ZL004', 'P1'), cardById('ZL004', 'P1'), cardById('ZL004', 'P1')],
        backSlots: [manInst, null, null, null, null],
      },
      P2: {
        ...sMan.players.P2,
        deck: [cardById('KG030', 'P2'), cardById('KG030', 'P2'), cardById('KG030', 'P2')],
      },
    },
  };
  sMan = dispatchMatchAction(
    sMan,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl30-p2', abilityId: 'zl030-e-gain-exh' },
    catalog
  );
  sMan = passBoth(sMan);
  assert.equal(sMan.pendingPrompt?.kind, 'CHOOSE_OPTION');
  const kgL4Opt = sMan.pendingPrompt.options.findIndex((o) => o.label.includes('Kingdom [L4]'));
  sMan = dispatchMatchAction(
    sMan,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: kgL4Opt },
    catalog
  );
  assert.equal(hasFactionAccess(sMan.players.P1, 'Kingdom', 4, 'TIER:Kingdom:4', sMan), true);
  // End P1 Turn 1 -> P2 Turn 1 -> P1 Turn 2 Start (Kingdom L4 S Auto Draw 1 works!)
  sMan = dispatchMatchAction(sMan, { type: 'ADVANCE_PHASE' }, catalog); // P1 E -> P2 S
  sMan = { ...sMan, phase: 'E', activePlayer: 'P2', priorityPlayer: 'P2' };
  const p1HandBeforeT2S = sMan.players.P1.hand.length;
  sMan = dispatchMatchAction(sMan, { type: 'ADVANCE_PHASE' }, catalog); // P2 E -> P1 Turn 2 S
  assert.equal(
    hasFactionAccess(sMan.players.P1, 'Kingdom', 4, 'TIER:Kingdom:4', sMan),
    true,
    'Borrowed rule stays active during P1 next Start phase'
  );
  assert.equal(sMan.players.P1.hand.length, p1HandBeforeT2S + 1, 'Borrowed Kingdom [L4] S (Auto) drew 1 card');
  // Advance P1 R -> E on Turn 2: borrowed rule expires upon entering P1's next End phase, and Kingdom [L4] is excluded on consecutive turn!
  sMan = { ...sMan, phase: 'R', activePlayer: 'P1', priorityPlayer: 'P1' };
  sMan = dispatchMatchAction(sMan, { type: 'ADVANCE_PHASE' }, catalog); // R -> E
  assert.equal(
    hasFactionAccess(sMan.players.P1, 'Kingdom', 4, 'TIER:Kingdom:4', sMan),
    false,
    'Borrowed rule expired at start of P1 next End phase'
  );
  sMan = dispatchMatchAction(
    sMan,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl30-p2', abilityId: 'zl030-e-gain-exh' },
    catalog
  );
  sMan = passBoth(sMan);
  assert.equal(sMan.pendingPrompt?.kind, 'CHOOSE_OPTION');
  assert.equal(
    sMan.pendingPrompt.options.some((o) => o.label.includes('Kingdom [L4]')),
    false,
    'Manipulate excludes Kingdom [L4] on consecutive turn ("two turns in a row")'
  );
});

test('Regression: ZL003 Experiment: Purity continuous grantsPurityTokenPlay hook works after ZL015 Zal Cell return, ZL005 Zal Merchant play, and ZL001 Mirror copy', () => {
  // 1) Banish ZL003 under ZL015 Zal Cell, return at next Start (no onPlay re-run), and play a 2/2 Purity Token!
  let sCell = makeActiveState(createEmptyLoyalty(), { ...createEmptyLoyalty(), Kingdom: 4 }, 'E');
  const cellInst = makeBoardInstance('zl15-cell', cardById('ZL015', 'P1'), 'P1', 'front', 0, false);
  const purInst = makeBoardInstance('zl03-ban', cardById('ZL003', 'P1'), 'P1', 'back', 0, false); // No customFlags needed!
  assert.equal(
    Boolean(purInst.customFlags?.grantsPurityTokenPlay),
    false,
    'Fresh BoardCardInstance has no customFlags.grantsPurityTokenPlay'
  );
  sCell = {
    ...sCell,
    players: {
      ...sCell.players,
      P1: {
        ...sCell.players.P1,
        usesZal: true,
        frontSlots: [cellInst, null, null, null, null],
        backSlots: [purInst, null, null, null, null],
        hand: [cardById('KG011', 'P1')], // L1 Keep (0 Kingdom Loyalty -> lacks Loyalty)
        deck: [cardById('ZL004', 'P1'), cardById('ZL004', 'P1')],
      },
      P2: {
        ...sCell.players.P2,
        deck: [cardById('KG030', 'P2'), cardById('KG030', 'P2')],
      },
    },
  };
  assert.equal(canPlayCardAsPurityToken(sCell, 'P1', sCell.players.P1.hand[0]), true);

  // Banish ZL003 with Zal Cell E (Exh) -> while banished, Purity Token play is unavailable
  sCell = dispatchMatchAction(
    sCell,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl15-cell', abilityId: 'zl015-e-exh' },
    catalog
  );
  sCell = passBoth(sCell);
  sCell = dispatchMatchAction(
    sCell,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:zl03-ban'] },
    catalog
  );
  assert.equal(sCell.players.P1.backSlots[0], null);
  assert.equal(canPlayCardAsPurityToken(sCell, 'P1', sCell.players.P1.hand[0]), false);

  // Advance to P1's next Start phase -> Zal Cell S (Auto) returns ZL003 to Back #0 without running (Play)
  sCell = enterStartPhase(sCell, 'P1', 3, catalog);
  assert.equal(sCell.players.P1.backSlots[0]?.card.id, 'ZL003');
  assert.equal(Boolean(sCell.players.P1.backSlots[0]?.customFlags?.grantsPurityTokenPlay), false);
  assert.equal(
    canPlayCardAsPurityToken(sCell, 'P1', sCell.players.P1.hand[0]),
    true,
    'Returned ZL003 continuously grants Purity Token plays via CardHooks.grantsPurityTokenPlay'
  );
  sCell = { ...sCell, phase: 'G', activePlayer: 'P1', priorityPlayer: 'P1' };
  sCell = dispatchMatchAction(
    sCell,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1, asPurityToken: true },
    catalog
  );
  assert.equal(sCell.lastError, null);
  sCell = passBoth(sCell);
  assert.equal(sCell.players.P1.frontSlots[1]?.currentAtk, 2);
  assert.equal(sCell.players.P1.frontSlots[1]?.currentHp, 2);

  // 2) ZL005 Zal Merchant plays ZL003 without (Play) effects -> still grants Purity Token plays!
  let sMerc = makeActiveState(createEmptyLoyalty(), { ...createEmptyLoyalty(), Kingdom: 4 }, 'G');
  const mercInst = makeBoardInstance('zl05-pur', cardById('ZL005', 'P1'), 'P1', 'front', 0, false);
  sMerc = {
    ...sMerc,
    players: {
      ...sMerc.players,
      P1: {
        ...sMerc.players.P1,
        usesZal: true,
        frontSlots: [mercInst, null, null, null, null],
        hand: [cardById('ZL003', 'P1'), cardById('KG011', 'P1')],
      },
    },
  };
  sMerc = dispatchMatchAction(
    sMerc,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl05-pur', abilityId: 'zl005-gr-use' },
    catalog
  );
  sMerc = passBoth(sMerc);
  sMerc = dispatchMatchAction(
    sMerc,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P1:0'] },
    catalog
  );
  assert.equal(canPlayCardAsPurityToken(sMerc, 'P1', sMerc.players.P1.hand[0]), true);

  // 3) ZL001 Experiment: Mirror copying ZL003 (copiedEffectCard) grants Purity Token plays even without ZL003 on field!
  let sMirPur = makeActiveState(createEmptyLoyalty(), { ...createEmptyLoyalty(), Kingdom: 4 }, 'G');
  const mirCopyPur = makeBoardInstance('zl01-copy-pur', cardById('ZL001', 'P1'), 'P1', 'back', 0, false, {
    copiedEffectCard: cardById('ZL003', 'P1'),
  });
  sMirPur = {
    ...sMirPur,
    players: {
      ...sMirPur.players,
      P1: {
        ...sMirPur.players.P1,
        usesZal: true,
        backSlots: [mirCopyPur, null, null, null, null],
        hand: [cardById('KG011', 'P1')],
      },
    },
  };
  assert.equal(canPlayCardAsPurityToken(sMirPur, 'P1', sMirPur.players.P1.hand[0]), true);
  sMirPur = dispatchMatchAction(
    sMirPur,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0, asPurityToken: true },
    catalog
  );
  assert.equal(sMirPur.lastError, null);
  sMirPur = passBoth(sMirPur);
  assert.equal(sMirPur.players.P1.frontSlots[0]?.currentAtk, 2);
  assert.equal(sMirPur.players.P1.frontSlots[0]?.currentHp, 2);
});
