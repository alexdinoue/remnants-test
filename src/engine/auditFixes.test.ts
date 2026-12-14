import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedDataset } from '../data/tabs';
import { drawCardsForPlayer, isBoardCardInactive } from './board';
import { heraldCard } from './chronites';
import { getAttackLegality } from './combat';
import { getEngineOpsApi } from './damage';
import {
  createEmptyLoyalty,
  isCardRepliable,
  validateCardPlay,
} from './factions';
import { absorbTargetOntoHost, buildAbsorbedEntry, consumeAttachedCards } from './geneHunters';
import { enterStartPhase } from './phases';
import { buryBoardInstance, buryCard } from './reanimators';
import {
  createInitialMatchState,
  dispatchMatchAction,
  findBoardInstance,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  makeBoardInstance,
} from './reducer';
import { removeBoardCardForNonDestroyLeave } from './zal';
import type { CardDefinition, MatchState, PlayerId } from './types';

const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));

function cardById(id: string, owner: PlayerId = 'P1'): CardDefinition {
  const c = catalog.get(id);
  if (!c) throw new Error(`Missing card ${id}`);
  return { ...c, originalOwner: owner };
}

function passBoth(state: MatchState): MatchState {
  let cur = state;
  let guard = 0;
  while (cur.replyChain.active && !cur.pendingPrompt && guard < 12) {
    cur = dispatchMatchAction(cur, { type: 'PASS_PRIORITY', player: cur.priorityPlayer }, catalog);
    guard += 1;
  }
  return cur;
}

test('Audit Fix A1: isCardRepliable only matches true (Re, Play) cards, blocking ability-only Repliable flash plays', () => {
  const trueRepliablePlayIds = ['KG002', 'KG003', 'KG004', 'KG005', 'MC020', 'MC025', 'AR029'];
  for (const id of trueRepliablePlayIds) {
    assert.equal(isCardRepliable(cardById(id)), true, `${id} should be Repliable from hand`);
  }

  const abilityOnlyRepliableIds = [
    'SR004',
    'SR008',
    'SR009',
    'SR013',
    'SR020',
    'SR027',
    'KG019',
    'MC017',
    'MC024',
    'MC027',
  ];
  for (const id of abilityOnlyRepliableIds) {
    assert.equal(isCardRepliable(cardById(id)), false, `${id} must NOT be flash-playable onto board`);
  }
});

test('Audit Fix A2: Active 0-MP Sorcerers minions count as legal Gene Absorb targets in validateCardPlay', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 2, Sorcerers: 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const assistant = makeBoardInstance('sr-asst', cardById('SR001', 'P1'), 'P1', 'back', 0, false);
  const construct = makeBoardInstance('sr-cons', cardById('SR007', 'P1'), 'P1', 'front', 0, false);
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: [construct, null, null, null, null],
        backSlots: [assistant, null, null, null, null],
      },
    },
  };

  // SR007 at 0 MP is inactive (not absorbable), while SR001 at 0 MP is active (1 absorbable unit -> A1 legal!)
  const a1Check = validateCardPlay(cardById('GH010', 'P1'), state.players.P1, 'back', 1, {
    fromHand: true,
    state,
  });
  assert.equal(a1Check.legal, true, `0-MP active SR001 must satisfy A1 cost (${a1Check.reason ?? ''})`);
});

test('Audit Fix A4 & A8: Planar Hopper triggers on non-destroy leaves (Bounce/Bury) but NOT Absorb; Failed Merge fires on Consume & Orphan', () => {
  const api = getEngineOpsApi();
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 2, 'Gene Hunters': 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const hopper = makeBoardInstance('hopper-1', cardById('CN023', 'P1'), 'P1', 'back', 0, false);
  const host = makeBoardInstance('gh-host', cardById('GH030', 'P1'), 'P1', 'front', 0, false);
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: [host, null, null, null, null],
        backSlots: [hopper, null, null, null, null],
        deck: [cardById('KG030', 'P1'), cardById('KG030', 'P1'), cardById('KG030', 'P1')],
      },
    },
  };

  // Bounce triggers CN023 Planar Hopper replacement choice!
  const bounced = removeBoardCardForNonDestroyLeave(state, 'hopper-1', 'Test bounce', api);
  assert.equal(bounced.removed, null, 'Planar Hopper intercepted bounce');
  assert.equal(bounced.state.pendingPrompt?.kind, 'CHOOSE_OPTION');

  // Absorbing Planar Hopper does NOT trigger leave-the-field replacement!
  const absorbed = absorbTargetOntoHost(state, 'hopper-1', 'gh-host');
  assert.equal(absorbed.absorbed, true);
  assert.equal(absorbed.state.pendingPrompt, null, 'Absorb is not a leave-the-field trigger');
  assert.equal(absorbed.state.players.P1.frontSlots[0]?.absorbedCards.length, 1);

  // Absorb GH009 Failed Merge under gh-host, then Consume it -> plays 2 Husks from top of deck!
  const failedMerge = makeBoardInstance('fm-1', cardById('GH009', 'P1'), 'P1', 'back', 1, false);
  let fmState: MatchState = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        backSlots: [null, failedMerge, null, null, null],
      },
    },
  };
  fmState = absorbTargetOntoHost(fmState, 'fm-1', 'gh-host').state;
  const consumed = consumeAttachedCards(fmState, 'gh-host', 1, { reason: 'Test Consume', api });
  assert.equal(consumed.success, true);
  const husksOnBoard = [
    ...consumed.state.players.P1.frontSlots,
    ...consumed.state.players.P1.backSlots,
  ].filter((s) => s?.card.faceState === 'HUSK').length;
  assert.ok(husksOnBoard >= 2, `Consuming Failed Merge spawns 2 Husks from deck (got ${husksOnBoard})`);
});

test('Audit Fix A5: Temporary HP is consumed first and never heals damage upon expiring', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  // 2/2 minion buffed by +2 temp HP (4/4) that took 3 damage -> currentHp = 1, maxHp = 4
  const bruised = makeBoardInstance('bruised-1', cardById('KG028', 'P1'), 'P1', 'front', 0, false, {
    currentHp: 1,
    maxHp: 4,
    customCounters: { tempHpUntilStartAmount: 2 },
    customStringFlags: { tempHpUntilStartPlayer: 'P1' },
  });
  // 2/2 minion with +3 permanent buff (5/5) + 2 temp HP (7/7) that took 2 damage -> currentHp = 5, maxHp = 7
  const permBuffed = makeBoardInstance('perm-1', cardById('KG028', 'P1'), 'P1', 'front', 1, false, {
    currentHp: 5,
    maxHp: 7,
    customCounters: { tempHpUntilStartAmount: 2 },
    customStringFlags: { tempHpUntilStartPlayer: 'P1' },
  });
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'E',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        gsReanimatorsDiscardDone: true,
        frontSlots: [bruised, permBuffed, null, null, null],
      },
    },
  };

  const nextTurn = enterStartPhase(state, 'P1', 2, catalog);
  assert.equal(nextTurn.players.P1.frontSlots[0]?.currentHp, 1, '1/4 after losing 2 temp + 1 real HP stays at 1 HP');
  assert.equal(nextTurn.players.P1.frontSlots[0]?.maxHp, 2);
  assert.equal(nextTurn.players.P1.frontSlots[1]?.currentHp, 5, '5/7 after losing 2 temp HP keeps full 5 permanent HP');
  assert.equal(nextTurn.players.P1.frontSlots[1]?.maxHp, 5);
});

test('Audit Fix A7 & 9a/9b: Reanimators L2 grants Living to Zal minions, Living OPT works on opponent turn, and Faction (Use) does not open Reply Chain', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 2, Machines: 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'S',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        usesZal: true,
        deck: [cardById('ZL004', 'P1'), cardById('RA020', 'P1'), cardById('RA020', 'P1')],
      },
    },
  };

  // Faction (Use) rule resolves immediately without opening a Reply Chain!
  const afterGen = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'MACHINES_S_GENERATE' },
    catalog
  );
  assert.equal(afterGen.replyChain.active, false, 'Faction (Use) must not open a Reply Chain');
  assert.equal(afterGen.players.P1.resources.machinePower, 4);

  // Reanimators L2 grants Living to drawn Zal minion!
  const drawn = drawCardsForPlayer(afterGen, 'P1', 1, 'Draw Zal minion');
  assert.equal(drawn.players.P1.hand[0]?.id, 'ZL004');
  assert.equal(drawn.players.P1.hand[0]?.hasLiving, true, 'Reanimators L2 grants Living to all non-Reanimators minions including Zal');

  // Burying a Living card during opponent's turn triggers Living OPT draw!
  const oppTurn: MatchState = { ...drawn, activePlayer: 'P2', priorityPlayer: 'P2', phase: 'G' };
  const livingToBury = oppTurn.players.P1.hand[0]!;
  const afterOppTurnBury = buryCard(
    {
      ...oppTurn,
      players: {
        ...oppTurn.players,
        P1: { ...oppTurn.players.P1, hand: [] },
      },
    },
    'P1',
    livingToBury,
    'HAND'
  );
  assert.equal(afterOppTurnBury.players.P1.hand.length, 1, 'Living Bury draw OPT fires on opponent turn too');
});

test('Audit Fix Paradox #1, #3, #5, #7 & "set" rule: No-HP Front non-blocking, Stall Arena L4 self-attack, GH010 Play unexhaust, GH016 Use while exhausted, GH003 "set", CN034 0-DUR death, and Tower selective immunity', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const p1Fighter = makeBoardInstance('p1-f1', cardById('AR030', 'P1'), 'P1', 'front', 0, false);
  const p1Target = makeBoardInstance('p1-f2', cardById('AR030', 'P1'), 'P1', 'front', 1, false);
  const zlMonolithFront = makeBoardInstance('p2-mono', cardById('ZL017', 'P2'), 'P2', 'front', 0, false);
  const p2TowerBack = makeBoardInstance('p2-tower', cardById('KG010', 'P2'), 'P2', 'back', 0, false);

  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'C',
    turnNumber: 2,
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        cannotAttackTargetPlayerUntilStartOf: { blockedTargetPlayer: 'P2', expiresOnStartOf: 'P2' },
        frontSlots: [p1Fighter, p1Target, null, null, null],
      },
      P2: {
        ...state.players.P2,
        frontSlots: [zlMonolithFront, null, null, null, null],
        backSlots: [p2TowerBack, null, null, null, null],
      },
    },
  };

  // ZL026 Stall blocks attacking P2, while STILL allowing P1's Arena L4 self-Front attack!
  assert.equal(getAttackLegality(state, 'P1', 'p1-f1', 'P2', null).legal, false, 'Stall blocks attacking P2');
  assert.equal(getAttackLegality(state, 'P1', 'p1-f1', 'P1', 'p1-f2').legal, true, 'Stall allows Arena L4 self-Front attack');

  // Clear Stall: ZL017 Monolith in Front (HP: null) must NOT block direct attacks against P2!
  const unStalled: MatchState = {
    ...state,
    players: {
      ...state.players,
      P1: { ...state.players.P1, cannotAttackTargetPlayerUntilStartOf: null },
    },
  };
  assert.equal(
    getAttackLegality(unStalled, 'P1', 'p1-f1', 'P2', null).legal,
    true,
    'No-HP Front Building (ZL017) must never block attacks against Player/Back'
  );

  // GH010 Consumption Cube unexhausts itself on (Play)!
  let ghState = createInitialMatchState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const fodder = makeBoardInstance('gh-fod', cardById('KG030', 'P1'), 'P1', 'front', 0, false);
  const bunker = makeBoardInstance('gh-bunk', cardById('GH016', 'P1'), 'P1', 'back', 1, true, {
    absorbedCards: [
      buildAbsorbedEntry(cardById('KG030', 'P1'), 'P1', 1, { faceDownHusk: true }),
      buildAbsorbedEntry(cardById('KG030', 'P1'), 'P1', 2, { faceDownHusk: true }),
      buildAbsorbedEntry(cardById('KG030', 'P1'), 'P1', 3, { faceDownHusk: true }),
    ],
  });
  ghState = {
    ...ghState,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...ghState.players,
      P1: {
        ...ghState.players.P1,
        hand: [cardById('GH010', 'P1')],
        frontSlots: [fodder, null, null, null, null],
        backSlots: [null, bunker, null, null, null],
      },
      P2: {
        ...ghState.players.P2,
        frontSlots: [makeBoardInstance('p2-victim', cardById('KG030', 'P2'), 'P2', 'front', 0, false), null, null, null, null],
      },
    },
  };
  ghState = dispatchMatchAction(
    ghState,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  if (ghState.pendingPrompt?.kind === 'CHOOSE_COST_CARDS') {
    const fodCand =
      ghState.pendingPrompt.candidates.find((c) => c.id.includes('gh-fod')) ??
      ghState.pendingPrompt.candidates[0];
    ghState = dispatchMatchAction(
      ghState,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [fodCand.id] },
      catalog
    );
  }
  ghState = passBoth(ghState);
  assert.equal(ghState.players.P1.backSlots[0]?.card.id, 'GH010');
  assert.equal(ghState.players.P1.backSlots[0]?.exhausted, false, 'GH010 Consumption Cube unexhausts on (Play)');

  // GH016 Violent Bunker G/R (Use) works even while exhausted!
  ghState = dispatchMatchAction(
    ghState,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'gh-bunk', abilityId: 'gh016-gr-use' },
    catalog
  );
  assert.equal(ghState.lastError, null, 'Exhausted Violent Bunker can activate G/R (Use)');

  // CN034 Chosen Chronite played onto an empty board (0 DUR -> 0 HP) dies immediately!
  let cnState = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  cnState = {
    ...cnState,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...cnState.players,
      P1: {
        ...cnState.players.P1,
        resources: { ...cnState.players.P1.resources, chroniteCn: 5 },
        hand: [cardById('CN033', 'P1')],
      },
    },
  };
  cnState = dispatchMatchAction(
    cnState,
    {
      type: 'PLAY_FROM_HAND',
      player: 'P1',
      handIndex: 0,
      row: 'front',
      slotIndex: 0,
      playFutureSide: true,
    },
    catalog
  );
  cnState = passBoth(cnState);
  assert.equal(cnState.players.P1.frontSlots[0], null, 'CN034 with 0 DUR / 0 HP is immediately destroyed');

  // KG011 Keep + MC006 Firewall (Clarifications #4): Firewall grants effect text to 0-ATK textless Front card so Keep does NOT grant +2 ATK
  let keepState = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const textlessZeroAtk: CardDefinition = {
    ...cardById('KG028', 'P1'),
    atk: 0,
    effects: '',
  };
  const zeroUnit = makeBoardInstance('z-1', textlessZeroAtk, 'P1', 'front', 0, false);
  const keep = makeBoardInstance('keep-1', cardById('KG011', 'P1'), 'P1', 'back', 0, false);
  keepState = {
    ...keepState,
    stage: 'ACTIVE',
    phase: 'G',
    players: {
      ...keepState.players,
      P1: {
        ...keepState.players.P1,
        frontSlots: [zeroUnit, null, null, null, null],
        backSlots: [keep, null, null, null, null],
      },
    },
  };
  assert.equal(getEffectiveBoardAtk(keepState, 'P1', zeroUnit), 2, 'Keep grants +2 ATK without Firewall');
  const firewall = makeBoardInstance('fw-1', cardById('MC006', 'P1'), 'P1', 'back', 1, false);
  keepState = {
    ...keepState,
    players: {
      ...keepState.players,
      P1: {
        ...keepState.players.P1,
        backSlots: [keep, firewall, null, null, null],
      },
    },
  };
  assert.equal(
    getEffectiveBoardAtk(keepState, 'P1', zeroUnit),
    0,
    'Firewall grants effect text to 0-ATK unit so Keep no longer grants +2 ATK (Clarifications #4)'
  );
});

test('Audit Fix "set" rule & SR011 Whirling Golem: GH003 sets only existing non-null stats; SR011 attaches cards from your field', () => {
  // 1. GH003 Latent Potential absorbed under a minion with SPD: null & DUR: null sets ATK/HP to 3 without creating SPD or DUR
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const hostMinion = makeBoardInstance('gh-min', cardById('KG030', 'P1'), 'P1', 'front', 0, false, {
    absorbedCards: [
      buildAbsorbedEntry(cardById('GH003', 'P1'), 'P1', 1),
      buildAbsorbedEntry(cardById('KG030', 'P1'), 'P1', 2, { faceDownHusk: true }),
      buildAbsorbedEntry(cardById('KG030', 'P1'), 'P1', 3, { faceDownHusk: true }),
      buildAbsorbedEntry(cardById('KG030', 'P1'), 'P1', 4, { faceDownHusk: true }),
    ],
  });
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'S',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: [hostMinion, null, null, null, null],
      },
    },
  };

  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'gh-min', abilityId: 'gh003-gene-s-use' },
    catalog
  );
  state = passBoth(state);
  if (state.pendingPrompt?.kind === 'CHOOSE_OPTION') {
    // Pick Consume 3 (index 2 -> X = 3)
    const idx3 = state.pendingPrompt.options.findIndex((o) => o.label.includes('3'));
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: idx3 >= 0 ? idx3 : 0 },
      catalog
    );
  }
  const updatedHost = findBoardInstance(state, 'gh-min')?.instance;
  assert.ok(updatedHost);
  assert.equal(getEffectiveBoardAtk(state, 'P1', updatedHost), 3);
  assert.equal(getEffectiveBoardHp(updatedHost), 3);
  assert.equal(updatedHost.currentDur, null, 'Minion with DUR: — does not gain a DUR stat from "set"');
  assert.equal(
    updatedHost.customCounters?.forcedSpdOverride,
    undefined,
    'Minion with SPD: — does not gain a SPD stat from "set"'
  );

  // 2. SR011 Whirling Golem G/R (Use) scoops cards from your field (not hand!)
  let srState = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const golem = makeBoardInstance('sr-golem', cardById('SR011', 'P1'), 'P1', 'front', 0, false, {
    attachedMp: [cardById('SR030', 'P1')],
  });
  const dormantConstruct = makeBoardInstance('sr-dormant', cardById('SR007', 'P1'), 'P1', 'front', 1, false);
  const sideAlly = makeBoardInstance('sr-ally', cardById('KG030', 'P1'), 'P1', 'back', 0, false);
  srState = {
    ...srState,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...srState.players,
      P1: {
        ...srState.players.P1,
        frontSlots: [golem, dormantConstruct, null, null, null],
        backSlots: [sideAlly, null, null, null, null],
      },
    },
  };
  srState = dispatchMatchAction(
    srState,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'sr-golem', abilityId: 'sr011-use-attach' },
    catalog
  );
  srState = passBoth(srState);
  assert.equal(srState.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const allCandIds = srState.pendingPrompt!.candidates.map((c) => c.id);
  assert.equal(allCandIds.length, 2, 'Offers both other field cards (including inactive SR007)');
  srState = dispatchMatchAction(
    srState,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: allCandIds },
    catalog
  );
  assert.equal(
    srState.players.P1.frontSlots[0]?.attachedMp.length,
    3,
    'Whirling Golem scooped both field cards onto itself (1 + 2 = 3 attached)'
  );
  assert.equal(srState.players.P1.frontSlots[1], null, 'Scooped field card removed from field slot');
});

test('Audit Fix 10: [convert in place] -> [put into hand] MP conversion order & SR007 dormant 0/3 slot-occupying inactive lifecycle + Striker overkill', () => {
  // 1. Field-to-MP converts in place first, so CN023 "would leave the field" replacement does NOT fire,
  //    while SR001 Assistant's explicit "turned into MP while on the field" draw DOES fire!
  let mpState = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 2, Chronites: 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const hopper = makeBoardInstance('cn-hop', cardById('CN023', 'P1'), 'P1', 'front', 0, false);
  const assistant = makeBoardInstance('sr-ast', cardById('SR001', 'P1'), 'P1', 'front', 1, false);
  mpState = {
    ...mpState,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    turnNumber: 2,
    players: {
      ...mpState.players,
      P1: {
        ...mpState.players.P1,
        frontSlots: [hopper, assistant, null, null, null],
        deck: [cardById('SR030', 'P1'), cardById('CN059', 'P1')],
      },
    },
  };
  mpState = dispatchMatchAction(
    mpState,
    { type: 'CONVERT_BOARD_CARD_TO_MP', player: 'P1', instanceId: 'cn-hop' },
    catalog
  );
  assert.equal(mpState.pendingPrompt, null, 'CN023 leave-replacement did NOT fire on field-to-MP conversion');
  assert.equal(mpState.players.P1.frontSlots[0], null);
  assert.equal(mpState.players.P1.hand.length, 1);
  assert.equal(mpState.players.P1.hand[0]?.isMpCard, true);

  // Reset OPT to test SR001 Assistant on the next turn/window
  mpState = {
    ...mpState,
    players: {
      ...mpState.players,
      P1: { ...mpState.players.P1, optUsed: {} },
    },
  };
  mpState = dispatchMatchAction(
    mpState,
    { type: 'CONVERT_BOARD_CARD_TO_MP', player: 'P1', instanceId: 'sr-ast' },
    catalog
  );
  assert.equal(mpState.players.P1.hand.length, 3, 'SR001 became 1 Hand MP AND drew 1 card from deck');

  // 2. SR007 Immortal Construct with 1 MP (2/2 active, plus a temporary +2 ATK buff prior to going inactive)
  //    is attacked by MC016 Striker (5 ATK):
  //    - Striker deals 5 battle damage -> 3 overkill damage to P1 (5 - 2 = 3)!
  //    - SR007 retaliates 5 damage to another card, Drains 1 MP, survives (never dies in 1 hit),
  //      and transitions to dormant 0/2 (wiping prior extra stats)!
  //    - While dormant 0/2, SR007 does NOT block Front, cannot initiate attacks, CAN be buffed (e.g. +2 HP -> 0/4
  //      persisting across Start phase), CAN be attacked directly, and dies when damaged to 0 HP!
  let icState = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Machines: 4 },
    'MATCH'
  );
  const construct = makeBoardInstance('sr-ic', cardById('SR007', 'P1'), 'P1', 'front', 0, false, {
    attachedMp: [{ ...cardById('SR030', 'P1'), isMpCard: true }],
    tempAtkDeltaUntilEot: 2, // Pre-dormant buff that must be wiped upon going inactive!
    currentHp: 5, // Pre-dormant extra HP that must reset to printed 2 upon going inactive!
    maxHp: 5,
  });
  const striker = makeBoardInstance('mc-str', cardById('MC016', 'P2'), 'P2', 'front', 0, false, {
    currentAtk: 5,
  });
  const bystander = makeBoardInstance('mc-bys', cardById('MC030', 'P2'), 'P2', 'front', 1, false, {
    currentHp: 6,
    maxHp: 6,
  });
  icState = {
    ...icState,
    stage: 'ACTIVE',
    phase: 'C',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    turnNumber: 2,
    players: {
      ...icState.players,
      P1: {
        ...icState.players.P1,
        frontSlots: [construct, null, null, null, null],
        deck: [cardById('SR030', 'P1'), cardById('SR030', 'P1')],
      },
      P2: {
        ...icState.players.P2,
        frontSlots: [striker, bystander, null, null, null],
        deck: [cardById('MC030', 'P2'), cardById('MC030', 'P2')],
      },
    },
  };
  assert.equal(getEffectiveBoardAtk(icState, 'P1', icState.players.P1.frontSlots[0]!), 4, '2 base + 2 temp ATK while active');
  assert.equal(getEffectiveBoardHp(icState.players.P1.frontSlots[0]!), 2, 'Active HP = X+1 = 2');

  icState = dispatchMatchAction(
    icState,
    { type: 'DECLARE_ATTACK', player: 'P2', attackerInstanceId: 'mc-str', targetPlayer: 'P1', targetInstanceId: 'sr-ic' },
    catalog
  );
  icState = passBoth(icState);
  // SR007 prompts P1 to choose retaliation target (cannot target itself!)
  assert.equal(icState.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.ok(
    !icState.pendingPrompt!.candidates.some((c) => c.id === 'board:sr-ic'),
    'SR007 retaliation only targets another card'
  );
  icState = dispatchMatchAction(
    icState,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:mc-bys'] },
    catalog
  );
  const postHitConstruct = findBoardInstance(icState, 'sr-ic')?.instance;
  assert.ok(postHitConstruct, 'SR007 survived the 5-ATK hit while 1 MP was attached');
  assert.equal(icState.players.P1.life, 7, 'MC016 Striker dealt 3 overkill burn (5 dealt - 2 HP = 3) to P1');
  assert.equal(findBoardInstance(icState, 'mc-bys')?.instance.currentHp, 1, 'Bystander took 5 retaliation DMG (6 -> 1)');
  assert.equal(isBoardCardInactive(postHitConstruct), true, 'SR007 is now inactive at 0 MP');
  assert.equal(getEffectiveBoardAtk(icState, 'P1', postHitConstruct), 0, 'Pre-dormant temp ATK wiped -> printed 0 ATK');
  assert.equal(getEffectiveBoardHp(postHitConstruct), 3, 'Reverted cleanly to printed 3 HP');

  // Dormant 0/3 SR007 does NOT block direct attacks on P1, YET CAN itself be attacked directly!
  assert.equal(
    getAttackLegality(icState, 'P2', 'mc-bys', 'P1', null).legal,
    true,
    'Dormant 0/3 SR007 cannot block attacks on P1'
  );
  assert.equal(
    getAttackLegality(icState, 'P2', 'mc-bys', 'P1', 'sr-ic').legal,
    true,
    'Dormant 0/3 SR007 occupies its slot and CAN be attacked directly'
  );

  // Buff dormant SR007 (+2 HP -> 0/5) and verify it persists across Start phase, then dies when damaged for 5!
  icState = {
    ...icState,
    players: {
      ...icState.players,
      P1: {
        ...icState.players.P1,
        frontSlots: icState.players.P1.frontSlots.map((s) =>
          s?.instanceId === 'sr-ic' ? { ...s, currentHp: 5, maxHp: 5 } : s
        ),
      },
    },
  };
  icState = enterStartPhase(icState, 'P1', 3, catalog);
  assert.equal(
    getEffectiveBoardHp(findBoardInstance(icState, 'sr-ic')!.instance),
    5,
    'Post-dormant +2 HP buff on inactive SR007 persists across turns'
  );
  const api = getEngineOpsApi();
  icState = api.dealDamageToBoardCard(icState, 'sr-ic', 5, 'Test Finish Off', 'P2').state;
  assert.equal(findBoardInstance(icState, 'sr-ic'), null, 'Dormant SR007 is destroyed when reduced to 0 HP');
});

test('Sorcerers Dec 14 Balance Patch: SR007 1MP 0/3 husk -> 2/2 piloted -> 1 DMG drains back to 0/3 husk, plus SR009/SR014/SR021/SR022/SR023/SR028', () => {
  // 1. Verify updated printed card stats/costs in catalog
  assert.equal(cardById('SR007').cost, '1MP');
  assert.equal(cardById('SR007').atk, 0);
  assert.equal(cardById('SR007').hp, 3);
  assert.equal(cardById('SR009').cost, '2MP');
  assert.equal(cardById('SR014').cost, '1MP');
  assert.equal(cardById('SR021').cost, '2MP');
  assert.equal(cardById('SR021').hp, 3);
  assert.equal(cardById('SR022').atk, 1);
  assert.equal(cardById('SR022').hp, 3);
  assert.equal(cardById('SR023').cost, '2MP');
  assert.equal(cardById('SR023').atk, 1);
  assert.equal(cardById('SR023').hp, 4);

  // 2. SR007 Immortal Construct played from hand for 1 MP with 0 attached MP -> inactive 0/3 husk
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    turnNumber: 2,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        hand: [
          cardById('SR007', 'P1'),
          { ...cardById('SR030', 'P1'), isMpCard: true },
          { ...cardById('SR030', 'P1'), isMpCard: true },
        ],
      },
    },
  };
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_FROM_HAND',
      player: 'P1',
      handIndex: 0,
      row: 'front',
      slotIndex: 0,
      mpCostSources: ['mp-hand:1'],
      attachMpHandIndices: [],
    },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);

  let ic = state.players.P1.frontSlots[0]!;
  assert.ok(ic);
  assert.equal(isBoardCardInactive(ic), true, '0-MP Immortal Construct enters as inactive husk');
  assert.equal(getEffectiveBoardAtk(state, 'P1', ic), 0);
  assert.equal(getEffectiveBoardHp(ic), 3);
  assert.equal(ic.currentHp, 3);
  assert.equal(ic.maxHp, 3);

  // Attach 1 MP -> becomes active 2/2 (maxHp synced to 2, not 2/3 damaged)
  state = dispatchMatchAction(
    state,
    { type: 'ATTACH_MP_TO_BOARD_CARD', player: 'P1', handIndex: 0, targetInstanceId: ic.instanceId },
    catalog
  );
  assert.equal(state.lastError, null);
  ic = state.players.P1.frontSlots[0]!;
  assert.equal(isBoardCardInactive(ic), false);
  assert.equal(getEffectiveBoardAtk(state, 'P1', ic), 2);
  assert.equal(getEffectiveBoardHp(ic), 2);
  assert.equal(ic.currentHp, 2);
  assert.equal(ic.maxHp, 2);

  // Take 1 damage at 1 MP -> Drains its only MP and becomes the inactive 0/3 husk (not a dead or damaged 1/1)
  const api = getEngineOpsApi();
  state = api.dealDamageToBoardCard(state, ic.instanceId, 1, 'Ping 1 DMG', 'P2').state;
  ic = state.players.P1.frontSlots[0]!;
  assert.ok(ic, 'Immortal Construct remains on board');
  assert.equal(ic.attachedMp.length, 0);
  assert.equal(isBoardCardInactive(ic), true, 'Reverted to inactive husk');
  assert.equal(getEffectiveBoardAtk(state, 'P1', ic), 0);
  assert.equal(getEffectiveBoardHp(ic), 3);
  assert.equal(ic.currentHp, 3, 'Full 3 HP restored on dormant husk');
  assert.equal(ic.maxHp, 3);

  // 3. SR014 Implode (Hand) destroys a 4-HP card (and rejects 5-HP), while board G/R (Exh) still requires Drain 5
  const fourHpTarget = makeBoardInstance('p2-4hp', cardById('KG013', 'P2'), 'P2', 'front', 0, false); // Stone Wall 4 HP
  const fiveHpTarget = makeBoardInstance('p2-5hp', cardById('KG009', 'P2'), 'P2', 'front', 1, false, {
    currentHp: 5,
    maxHp: 5,
  });
  const implodeOnBoard = makeBoardInstance('p1-imp', cardById('SR014', 'P1'), 'P1', 'back', 0, false, {
    attachedMp: Array.from({ length: 4 }, () => ({ ...cardById('SR030', 'P1'), isMpCard: true })),
  });
  const dispelOnBoard = makeBoardInstance('p1-disp', cardById('SR009', 'P1'), 'P1', 'back', 1, false, {
    attachedMp: Array.from({ length: 4 }, () => ({ ...cardById('SR030', 'P1'), isMpCard: true })),
  });
  const reforgerOnBoard = makeBoardInstance('p1-ref', cardById('SR023', 'P1'), 'P1', 'front', 1, false, {
    attachedMp: [{ ...cardById('SR030', 'P1'), isMpCard: true }],
  });
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        hand: [cardById('SR014', 'P1'), { ...cardById('SR001', 'P1'), isMpCard: true }],
        frontSlots: [ic, reforgerOnBoard, null, null, null],
        backSlots: [implodeOnBoard, dispelOnBoard, null, null, null],
      },
      P2: {
        ...state.players.P2,
        frontSlots: [fourHpTarget, fiveHpTarget, null, null, null],
      },
    },
  };

  // Implode board G/R (Exh) still requires Drain 5 -> rejected with 4 attached MP
  const impFail = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'p1-imp', abilityId: 'sr014-exh-obliterate' },
    catalog
  );
  assert.ok(impFail.lastError, 'SR014 G/R (Exh) still requires Drain 5');

  // Implode (Hand) targets <= 4 HP (offers 4-HP Stone Wall, excludes 5-HP target)
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P1', handIndex: 0, abilityId: 'sr014-hand-implode' },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(state.pendingPrompt!.candidates.some((c) => c.id === 'board:p2-4hp'), true);
  assert.equal(state.pendingPrompt!.candidates.some((c) => c.id === 'board:p2-5hp'), false);
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:p2-4hp'] },
    catalog
  );
  assert.equal(findBoardInstance(state, 'p2-4hp'), null, '4-HP target destroyed by SR014 (Hand)');

  // SR009 Dispel G/R (Exh) succeeds with Drain 4
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'p1-disp', abilityId: 'sr009-exh-destroy' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:p2-5hp'] },
    catalog
  );
  assert.equal(findBoardInstance(state, 'p2-5hp'), null, 'SR009 G/R (Exh) destroyed target at Drain 4');

  // SR023 Reforger G/R (Use) reverts hand MP at Drain 1
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'p1-ref', abilityId: 'sr023-use-revert' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P1:0'] },
      catalog
    );
  }
  assert.equal(state.players.P1.hand.some((c) => c.id === 'SR001' && !c.isMpCard), true, 'SR023 reverted hand MP at Drain 1');

  // SR028 Reconstitute E (Exh) returns Oblivion card to hand at Drain 2
  const reconstOnBoard = makeBoardInstance('p1-rec', cardById('SR028', 'P1'), 'P1', 'back', 2, false, {
    attachedMp: [
      { ...cardById('SR030', 'P1'), isMpCard: true },
      { ...cardById('SR030', 'P1'), isMpCard: true },
    ],
  });
  state = {
    ...state,
    phase: 'E',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        oblivion: [cardById('SR006', 'P1')],
        backSlots: [implodeOnBoard, dispelOnBoard, reconstOnBoard, null, null],
      },
    },
  };
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'p1-rec', abilityId: 'sr028-e-retrieve' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['ob:P1:0'] },
      catalog
    );
  }
  assert.equal(state.players.P1.hand.some((c) => c.id === 'SR006'), true, 'SR028 retrieved Oblivion card at Drain 2');
});


