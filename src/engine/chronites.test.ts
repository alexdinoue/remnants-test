import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createPlaytestDecks } from '../data/playtestDecks';
import { createSeedDataset } from '../data/tabs';
import { heuristicBot, randomBot } from '../sim/bots';
import { runBatchSimulation } from '../sim/runner';
import { CARD_EFFECT_REGISTRY } from './cards';
import { canSpendChroniteSetAside, heraldCard } from './chronites';
import { destroyBoardCard, obliterateBoardCard } from './damage';
import { createStarterDecks } from './decks';
import { createEmptyLoyalty, getEffectiveSpdInState, getRowSlotCapacity } from './factions';
import { enterStartPhase } from './phases';
import {
  createInitialMatchState,
  dispatchMatchAction,
  findBoardInstance,
  getAttackLegality,
  makeBoardInstance,
  resolveZeroDurForPlayer,
  tickDurationForPlayer,
} from './reducer';
import type { CardDefinition, MatchState, PlayerId } from './types';

const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));
const starterDecks = createStarterDecks(dataset.playableCards);
const playtestDecks = createPlaytestDecks(dataset.playableCards);

function cardById(id: string, owner?: PlayerId): CardDefinition {
  const c = catalog.get(id);
  assert.ok(c, `Expected card ${id} to exist`);
  return owner ? { ...c, originalOwner: owner } : { ...c };
}

function passBoth(state: MatchState): MatchState {
  let next = dispatchMatchAction(
    state,
    { type: 'PASS_PRIORITY', player: state.priorityPlayer },
    catalog
  );
  next = dispatchMatchAction(next, { type: 'PASS_PRIORITY', player: next.priorityPlayer }, catalog);
  return next;
}

test('Chronites Coverage & Architecture Guardrail: all 57 non-textless CN cards scripted & chronites.ts has zero card IDs / RNG leaks', () => {
  const cnPlayable = dataset.playableCards.filter((c) => c.faction === 'Chronites');
  assert.equal(cnPlayable.length, 60);

  const textless = cnPlayable.filter((c) => c.layout === 'Textless').map((c) => c.id).sort();
  assert.deepEqual(textless, ['CN037', 'CN039', 'CN040']);

  const nonTextless = cnPlayable.filter((c) => c.layout !== 'Textless');
  assert.equal(nonTextless.length, 57);

  const missing = nonTextless.filter((c) => !CARD_EFFECT_REGISTRY[c.id]).map((c) => c.id);
  assert.deepEqual(missing, [], `Missing Chronites scripts: ${missing.join(', ')}`);

  const chronitesCoreSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/engine/chronites.ts'),
    'utf8'
  );
  const cardIdHits = chronitesCoreSrc.match(/\b(KG|SR|MC|RA|RM|AR|GH|CN|ZL)\d{3}\b/g) ?? [];
  assert.deepEqual(cardIdHits, [], 'src/engine/chronites.ts must not hardcode card IDs');

  assert.equal(
    /\b(Math\.random|Date\.now)\b/.test(chronitesCoreSrc),
    false,
    'src/engine/chronites.ts must be deterministic'
  );
  const chronitesCardsSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/engine/cards/chronites.ts'),
    'utf8'
  );
  assert.equal(
    /\b(Math\.random|Date\.now)\b/.test(chronitesCardsSrc),
    false,
    'src/engine/cards/chronites.ts must be deterministic'
  );
});

test('Chronites L0 Age/Revert: 0-DUR flips, flippedFromStats, exhausted minions unless Unexhaust, originalOwner & orphan MP', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 1, Kingdom: 3 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );

  // Place CN007 Trainee (L1, Past 1/3, DUR 2, (Play): Unexhaust) in P1 Back #0
  // and CN043 Helpful Chronite (L1, Past 0/2, DUR 0) or CN003 Extend (L1, Past, DUR 2)
  // Let's also test CN001 -> CN002 by placing CN001 at L2 or testing CN007 -> CN008 and CN043 -> CN044 (L1!)
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN007', 'P1'), row: 'back', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN043', 'P1'), row: 'back', slotIndex: 1 },
    catalog
  );
  state = passBoth(state);

  // Attach an MP card to CN007 and set both to 0 DUR
  const cn007 = state.players.P1.backSlots[0]!;
  const cn043 = state.players.P1.backSlots[1]!;
  assert.ok(cn007 && cn043);
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        backSlots: [
          { ...cn007, currentDur: 0, currentAtk: 4, attachedMp: [cardById('KG030', 'P1')] },
          { ...cn043, currentDur: 0 },
          null,
          null,
          null,
        ],
      },
    },
  };

  state = resolveZeroDurForPlayer(state, 'P1', catalog);
  while (state.replyChain.active) {
    state = passBoth(state);
  }

  // Both flipped to Future (frontSlots)
  assert.equal(state.players.P1.backSlots[0], null);
  assert.equal(state.players.P1.backSlots[1], null);

  const agedSentinel = state.players.P1.frontSlots[0]!;
  assert.equal(agedSentinel.card.id, 'CN008');
  assert.equal(agedSentinel.owner, 'P1');
  assert.equal(agedSentinel.exhausted, false, 'Sentinel (Play): Unexhausts self');
  assert.equal(agedSentinel.currentDur, 5, 'Sentinel (Play): +2 DUR if Aged (3 + 2)');
  assert.equal(agedSentinel.flippedFromStats?.reason, 'AGE');
  assert.equal(state.players.P1.orphans.length, 0, 'Orphaned MP destroyed immediately on Chronite flip (SRR02)');
  assert.ok(
    state.players.P1.discard.some((c) => c.id === 'KG030' && c.destroyedBeforeDiscard === true),
    'Orphaned attached MP immediately entered owner Discard as destroyed'
  );

  const agedMedic = state.players.P1.frontSlots[1]!;
  assert.equal(agedMedic.card.id, 'CN044');
  assert.equal(agedMedic.exhausted, true, 'Minions enter exhausted on Age unless unexhausted by (Play)');

  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      {
        type: 'RESOLVE_EFFECT_PROMPT',
        player: state.pendingPrompt.player,
        selectedTargetIds: [state.pendingPrompt.candidates[0].id],
      },
      catalog
    );
  }

  // Now Revert Sentinel (CN008 -> CN007) at 0 DUR
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: [
          { ...agedSentinel, currentDur: 0 },
          agedMedic,
          null,
          null,
          null,
        ],
      },
    },
  };
  state = resolveZeroDurForPlayer(state, 'P1', catalog);
  assert.equal(state.replyChain.active, true, 'Revert opens a Reply Window');
  while (state.replyChain.active) {
    state = passBoth(state);
  }
  const revertedTrainee = state.players.P1.backSlots[0]!;
  assert.equal(revertedTrainee.card.id, 'CN007');
  assert.equal(revertedTrainee.flippedFromStats?.reason, 'REVERT');
  assert.equal(revertedTrainee.exhausted, false, 'Trainee (Play): Unexhausts self');
});

test('Chronites L2: Future play from hand, Draw-phase 0-DUR flip, full-row (Play)-then-destroy, L2 Past attack, & linked Discard/Hand/Obl abilities', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 2, Kingdom: 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'S',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    turnNumber: 2,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        deck: [cardById('KG030', 'P1'), cardById('CN001', 'P1'), cardById('CN003', 'P1')],
        hand: [
          cardById('CN001', 'P1'), // Past face of CN001/CN002
          cardById('CN003', 'P1'),
          cardById('CN007', 'P1'),
          cardById('CN023', 'P1'), // Past face of CN023/CN024 (L3 -> test L2+ Future play with L2 CN002)
        ],
        discard: [cardById('CN023', 'P1')], // Physical CN023 in Discard -> linked CN024 S (Dis)
        backSlots: [
          // Non-Chronite minion in Back: L2 Chronites lets ANY Past card attack!
          {
            instanceId: 'kg-back-1',
            card: cardById('KG030', 'P1'),
            owner: 'P1',
            controller: 'P1',
            row: 'back',
            slotIndex: 0,
            currentAtk: 1,
            currentHp: 1,
            maxHp: 1,
            currentDur: null,
            exhausted: false,
            flippedFromId: null,
            flippedFromStats: null,
            tempAtkRestore: null,
            tempAtkDeltaUntilEot: 0,
            tempAtkDeltaUntilCombatEnd: 0,
            shelteredIds: [],
            attachedMp: [],
            absorbedCards: [],
            mergedCards: [],
            attachedActiveCards: [],
            copiedEffectCard: null,
            effectsDisabled: false,
            linkedTargetInstanceId: null,
            linkedTargetPlayerId: null,
            lockedExhaustedIds: [],
            lockedUntilStartOfPlayer: null,
            markedByInstanceIds: [],
            mimicOriginalCard: null,
            banishedUnder: [],
            autoRefilledEmptyMpThisTurn: false,
            damagePreventOptUsedThisTurn: false,
            preventDamageCharges: 0,
            deathtouchUntilEot: false,
            firestormSelfFinalHit: false,
            firestormDestroysThisTurn: 0,
            customCounters: {},
            customFlags: {},
            customStringFlags: {},
          },
          null,
          null,
          null,
          null,
        ],
      },
    },
  };

  // Advance S -> D: L2 Chronites draws 2 (1 base + 1 L2) and resolves 0-DUR in Draw phase
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(state.phase, 'D');
  assert.equal(state.players.P1.hand.length, 6, 'Chronites L2 Draw phase drew 2 cards');

  // Advance D -> G: Play CN001 Future side (CN002 Elder Chronite, cost 2CN) from hand!
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(state.phase, 'G');
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_FROM_HAND',
      player: 'P1',
      handIndex: 0,
      row: 'front',
      slotIndex: 0,
      playFutureSide: true,
      discardCostIndices: [1, 2],
    },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.players.P1.frontSlots[0]?.card.id, 'CN002', 'Played Future face from hand at L2');

  // Advance G -> C: Non-Chronite KG030 in Past (Back) can battle an opponent card with HP from anywhere (OPT),
  // but cannot attack the opponent player directly!
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(state.phase, 'C');
  const kgInst = state.players.P1.backSlots[0]!;
  const directPlayerAttack = getAttackLegality(state, 'P1', kgInst.instanceId, 'P2', null);
  assert.equal(directPlayerAttack.legal, false, 'Chronites L2 Past C (Use) targets an opponent card with HP, not the player directly');

  // Put an opponent card in P2 Back (and one in P2 Front to prove Past attack bypasses Front)
  const p2FrontDummy = {
    ...kgInst,
    instanceId: 'p2-front-blocker',
    owner: 'P2' as const,
    controller: 'P2' as const,
    row: 'front' as const,
    slotIndex: 0,
    exhausted: false,
  };
  const p2BackTarget = {
    ...kgInst,
    instanceId: 'p2-back-target',
    owner: 'P2' as const,
    controller: 'P2' as const,
    row: 'back' as const,
    slotIndex: 0,
    exhausted: false,
  };
  const withOppTargets = {
    ...state,
    players: {
      ...state.players,
      P2: {
        ...state.players.P2,
        frontSlots: [p2FrontDummy, null, null, null, null],
        backSlots: [p2BackTarget, null, null, null, null],
      },
    },
  };
  const pastAttackBack = getAttackLegality(withOppTargets, 'P1', kgInst.instanceId, 'P2', p2BackTarget.instanceId);
  assert.equal(pastAttackBack.legal, true, 'Chronites L2 allows a card in Past to battle an opponent card with HP from anywhere (bypassing Front)');

  // Verify Chronites L2 Past attack is Once Per Turn (C (Use))
  const afterOptUsed = {
    ...withOppTargets,
    players: {
      ...withOppTargets.players,
      P1: {
        ...withOppTargets.players.P1,
        optUsed: { ...withOppTargets.players.P1.optUsed, CHRONITES_L2_PAST_ATTACK: 1 },
      },
    },
  };
  const secondPastAttack = getAttackLegality(afterOptUsed, 'P1', kgInst.instanceId, 'P2', p2BackTarget.instanceId);
  assert.equal(secondPastAttack.legal, false, 'Chronites L2 Past C (Use) is Once Per Turn');

  // L2 Full-row Herald/Age/Revert triggers (Play) then destroys card
  // Fill P1 Front slots 0..4 and Herald CN043 Helpful Chronite (Play: +1 HP to controller) to Front -> should heal P1 +1 HP and destroy CN043 to Discard!
  const p1LifeBefore = state.players.P1.life;
  const filledFront = [...state.players.P1.frontSlots];
  for (let i = 1; i < 5; i++) {
    filledFront[i] = {
      ...kgInst,
      instanceId: `filler-${i}`,
      row: 'front',
      slotIndex: i,
    };
  }
  state = {
    ...state,
    players: {
      ...state.players,
      P1: { ...state.players.P1, frontSlots: filledFront },
    },
  };
  // Paid-by-default Herald refuses placement when player has 0 CN and forFree is omitted
  const unpaidFullRow = heraldCard(state, 'P1', cardById('CN043', 'P1'), 'FIELD', {
    actor: 'P1',
    targetRow: 'front',
    cardCatalog: catalog,
  });
  assert.equal(unpaidFullRow.players.P1.life, p1LifeBefore, 'Unpaid Herald without CN does not enter field');

  state = heraldCard(state, 'P1', cardById('CN043', 'P1'), 'FIELD', {
    actor: 'P1',
    targetRow: 'front',
    forFree: true,
    cardCatalog: catalog,
  });
  while (state.replyChain.active) {
    state = passBoth(state);
  }
  assert.equal(state.players.P1.life, p1LifeBefore + 1, 'Full-row L2 Herald triggered (Play) effect');
  assert.equal(state.players.P1.discard[0]?.id, 'CN043', 'Full-row L2 Herald destroyed card after (Play)');

  // L3/L4 linked Future abilities from Discard/Hand/Oblivion while physical card is CN023
  let l4State = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  l4State = {
    ...l4State,
    stage: 'ACTIVE',
    phase: 'S',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...l4State.players,
      P1: {
        ...l4State.players.P1,
        hand: [cardById('CN023', 'P1'), cardById('CN001', 'P1')],
        discard: [cardById('CN023', 'P1')],
        oblivion: [cardById('CN023', 'P1')],
      },
      P2: {
        ...l4State.players.P2,
        frontSlots: [
          {
            ...kgInst,
            instanceId: 'p2-target-1',
            owner: 'P2',
            controller: 'P2',
            row: 'front',
            slotIndex: 0,
            currentAtk: 1,
            currentHp: 2,
            maxHp: 2,
          },
          null,
          null,
          null,
          null,
        ],
      },
    },
  };
  // S (Dis) on physical CN023 -> activates linked CN024 S (Dis) (-1 CN = 1 CN)
  l4State = dispatchMatchAction(
    l4State,
    { type: 'ACTIVATE_DISCARD_ABILITY', player: 'P1', discardIndex: 0, abilityId: 'cn024-s-dis' },
    catalog
  );
  assert.equal(l4State.lastError, null);
  l4State = passBoth(l4State); // resolves ACTIVATE_DISCARD_ABILITY -> reveals CN024 on replyChain
  while (l4State.replyChain.active) {
    l4State = passBoth(l4State);
  }
  // Prompted to pay 1 CN (Set-Aside or Hand discard)
  assert.equal(l4State.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  l4State = dispatchMatchAction(
    l4State,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [l4State.pendingPrompt.candidates[1].id] },
    catalog
  );
  // Prompted by CN024 (Play) to attack opponent card -> pick p2-target-1
  assert.equal(l4State.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  l4State = dispatchMatchAction(
    l4State,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:p2-target-1'] },
    catalog
  );
  assert.equal(l4State.players.P1.frontSlots[0]?.card.id, 'CN024');

  // Now advance to G and use CN023 in Hand as linked CN024 G/R (Hand): Herald free, RFG after battle + 1 DMG
  l4State = passBoth(l4State); // resolve attack
  l4State = dispatchMatchAction(l4State, { type: 'ADVANCE_PHASE' }, catalog); // S -> D
  l4State = dispatchMatchAction(l4State, { type: 'ADVANCE_PHASE' }, catalog); // D -> G
  const lifeBeforeHand = l4State.players.P1.life;
  l4State = dispatchMatchAction(
    l4State,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P1', handIndex: 0, abilityId: 'cn024-gr-hand' },
    catalog
  );
  assert.equal(l4State.lastError, null);
  while (l4State.replyChain.active) {
    l4State = passBoth(l4State);
  }
  // After battle or no target, Planar Wraith RFGs and deals 1 DMG to controller
  assert.equal(l4State.players.P1.removedFromGame.some((c) => c.id === 'CN024' || c.id === 'CN023'), true);
  assert.equal(l4State.players.P1.life, lifeBeforeHand - 1);
});

test('Chronites L4: min-1 SPD, opp-End 0-DUR shield, GS (Use) set-aside 2 + spend to removedFromGame', () => {
  const cnDeck = starterDecks.find((d) => d.id === 'starter-chronites-l4')!;
  const kgDeck = starterDecks.find((d) => d.id === 'starter-kingdom-l4')!;
  let state = createInitialMatchState(cnDeck.loyalty, kgDeck.loyalty, 'MATCH');
  state = dispatchMatchAction(
    state,
    { type: 'START_MATCH', p1Deck: cnDeck, p2Deck: kgDeck, firstPlayer: 'P1', seed: 101 },
    catalog
  );
  state = dispatchMatchAction(state, { type: 'SUBMIT_MULLIGAN', player: 'P1', handIndices: [] }, catalog);
  state = dispatchMatchAction(state, { type: 'SUBMIT_MULLIGAN', player: 'P2', handIndices: [] }, catalog);

  assert.equal(state.stage, 'GS_USE', 'Entered post-Mulligan GS_USE for Chronites L4');
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'CHRONITES_L4_GS_SET_ASIDE' },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  state = dispatchMatchAction(
    state,
    {
      type: 'RESOLVE_EFFECT_PROMPT',
      player: 'P1',
      selectedTargetIds: [state.pendingPrompt.candidates[0].id, state.pendingPrompt.candidates[1].id],
    },
    catalog
  );
  assert.equal(state.stage, 'ACTIVE', 'Transitioned into Turn 1 Start phase after GS_USE');
  assert.equal(canSpendChroniteSetAside(state, 'P1'), 2);
  assert.equal(state.players.P1.hand.length, 7, 'Set 2 aside from 7 -> 5, then drew 2 -> 7');

  // Verify L4 min-1 SPD on CN039 Anomaly alpha (printed SPD 0)
  const anomaly = cardById('CN039', 'P1');
  assert.equal(getEffectiveSpdInState(state, anomaly, 'P1'), 1, 'Chronites L4 enforces min 1 SPD');

  // Spend 1 set-aside CN card on playing CN001 (1CN) during Group phase
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // S -> D
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // D -> G
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        hand: [cardById('CN001', 'P1')],
      },
    },
  };
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_FROM_HAND',
      player: 'P1',
      handIndex: 0,
      row: 'back',
      slotIndex: 0,
      useChroniteSetAsideCount: 1,
    },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(canSpendChroniteSetAside(state, 'P1'), 1);
  assert.equal(state.players.P1.removedFromGame.length, 1, 'Used set-aside CN moved to removedFromGame');

  // Verify Opponent End phase 0-DUR shield: set CN001 to 0 DUR and end P2's turn -> CN001 stays protected!
  state = {
    ...state,
    activePlayer: 'P2',
    phase: 'E',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        backSlots: [
          { ...state.players.P1.backSlots[0]!, currentDur: 0 },
          null,
          null,
          null,
          null,
        ],
      },
    },
  };
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // P2 E -> P1 S
  assert.equal(state.players.P1.backSlots[0]?.card.id, 'CN001', '0-DUR card protected on opponent End phase at L4');
});

test('Chronites Key Cards: CN005, CN020, CN022, CN026, CN034, CN035, CN045, CN046, CN048, CN051, CN055, CN056, CN060', () => {
  // 1. CN005 Temporal Guidestone (-1 opp SPD) & CN020 Decelerate (lower SPD -> lock Reply)
  let s1 = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 5 },
    'SANDBOX'
  );
  s1 = dispatchMatchAction(
    s1,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN005', 'P1'), row: 'back', slotIndex: 0 },
    catalog
  );
  s1 = passBoth(s1);
  assert.equal(
    getEffectiveSpdInState(s1, cardById('KG020', 'P2'), 'P2'),
    Math.max(0, (cardById('KG020', 'P2').spd ?? 0) - 1),
    'CN005 lowers opponent SPD by 1'
  );

  // CN020 Decelerate locks opponent from Replying when lowering SPD prevents Reply
  s1 = dispatchMatchAction(
    s1,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN020', 'P1'), row: 'front', slotIndex: 0 },
    catalog
  );
  s1 = passBoth(s1);
  const decel = s1.players.P1.frontSlots[0]!;
  // Remove CN005 so P2 KG002 keeps SPD 2, give P2 Kingdom LV 10 & KG002 in hand, then P1 plays SPD 2 card (CN053) and P2 Replies with KG002 (SPD 2), then P1 uses CN020 (SPD 3)
  s1 = {
    ...s1,
    players: {
      ...s1.players,
      P1: { ...s1.players.P1, backSlots: [null, null, null, null, null] },
      P2: {
        ...s1.players.P2,
        hand: [cardById('KG002', 'P2')],
        resources: { ...s1.players.P2.resources, kingdomLv: 10 },
      },
    },
  };
  s1 = dispatchMatchAction(
    s1,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN053', 'P1'), row: 'back', slotIndex: 0 },
    catalog
  );
  s1 = dispatchMatchAction(s1, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  s1 = dispatchMatchAction(
    s1,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  assert.equal(s1.lastError, null);
  s1 = dispatchMatchAction(
    s1,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: decel.instanceId, abilityId: 'cn020-use-decel' },
    catalog
  );
  assert.equal(s1.lastError, null);
  s1 = passBoth(s1);
  if (s1.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    s1 = dispatchMatchAction(
      s1,
      { type: 'RESOLVE_EFFECT_PROMPT', player: s1.pendingPrompt.player, selectedTargetIds: [s1.pendingPrompt.candidates[0].id] },
      catalog
    );
  }
  assert.equal(s1.players.P2.backSlots[0], null, 'KG002 Reply was prevented by Decelerate');
  assert.equal(s1.players.P2.discard[0]?.id, 'KG002');

  // 2. CN022 Time Thief steals 3 DUR from first Heralded-to-field card
  let s2 = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  s2 = dispatchMatchAction(
    s2,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN022', 'P1'), row: 'front', slotIndex: 0 },
    catalog
  );
  s2 = passBoth(s2);
  s2 = heraldCard(s2, 'P1', cardById('CN015', 'P1'), 'FIELD', {
    actor: 'P1',
    forFree: true,
    skipPlayEffects: true,
    cardCatalog: catalog,
  });
  while (s2.replyChain.active) {
    s2 = passBoth(s2);
  }
  assert.equal(s2.players.P1.frontSlots[0]?.currentDur, 10, 'CN022 gained +3 DUR (7 -> 10)');
  assert.equal(s2.players.P1.backSlots[0]?.currentDur, 0, 'Heralded CN015 lost 3 DUR (3 -> 0)');

  // 3. CN026 Dimension Eraser banishes Oblivion and returns on leave
  let s3 = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  s3 = {
    ...s3,
    players: {
      ...s3.players,
      P1: { ...s3.players.P1, oblivion: [cardById('CN001', 'P1')] },
    },
  };
  s3 = dispatchMatchAction(
    s3,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN026', 'P1'), row: 'front', slotIndex: 0 },
    catalog
  );
  s3 = passBoth(s3);
  assert.equal(s3.pendingPrompt?.kind, 'CHOOSE_OPTION');
  s3 = dispatchMatchAction(
    s3,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(s3.players.P1.oblivion.length, 0, 'Oblivion banished under CN026');
  s3 = destroyBoardCard(s3, 'P1', 'front', 0, 'P2', 'Test leave');
  assert.equal(s3.players.P1.oblivion.length, 1, 'Banished Oblivion returned on CN026 leave');

  // 4. CN034 Chosen Chronite + CN035 Spell Hunter + CN045 Taunting Chronite + CN046 Converting Chronite
  let s4 = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  s4 = dispatchMatchAction(
    s4,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN003', 'P1'), row: 'back', slotIndex: 0 },
    catalog
  );
  s4 = passBoth(s4);
  s4 = dispatchMatchAction(
    s4,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN005', 'P1'), row: 'back', slotIndex: 1 },
    catalog
  );
  s4 = passBoth(s4);
  s4 = dispatchMatchAction(
    s4,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN034', 'P1'), row: 'front', slotIndex: 0 },
    catalog
  );
  s4 = passBoth(s4);
  const chosen = s4.players.P1.frontSlots[0]!;
  assert.equal(chosen.currentDur, 2, 'CN034 drained 1 DUR each from 2 cards');
  assert.equal(chosen.currentHp, 2, 'CN034 HP = DUR');

  // CN035 Spell Hunter can attack spells
  s4 = dispatchMatchAction(
    s4,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('CN013', 'P2'), row: 'back', slotIndex: 0 },
    catalog
  );
  s4 = passBoth(s4);
  if (s4.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    s4 = dispatchMatchAction(
      s4,
      { type: 'RESOLVE_EFFECT_PROMPT', player: s4.pendingPrompt.player, selectedTargetIds: [] },
      catalog
    );
  }
  const p2SpellInst = s4.players.P2.backSlots[0]!;
  assert.ok(p2SpellInst);
  s4 = {
    ...s4,
    players: {
      ...s4.players,
      P2: {
        ...s4.players.P2,
        backSlots: [{ ...p2SpellInst, currentDur: null }, null, null, null, null],
      },
    },
  };
  s4 = dispatchMatchAction(
    s4,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN035', 'P1'), row: 'back', slotIndex: 2 },
    catalog
  );
  s4 = passBoth(s4);
  if (s4.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    s4 = dispatchMatchAction(
      s4,
      { type: 'RESOLVE_EFFECT_PROMPT', player: s4.pendingPrompt.player, selectedTargetIds: [s4.pendingPrompt.candidates[0].id] },
      catalog
    );
  }
  s4 = passBoth(s4);
  const oppSpell = s4.players.P2.backSlots[0]!;
  assert.equal(oppSpell.currentHp, 1, 'Spell Hunter gave spell 3 HP (no DUR) and dealt 2 DMG -> 1 HP');

  // CN045 Taunting Chronite intercepts attack on Future minion in Combat
  s4 = { ...s4, phase: 'C', activePlayer: 'P2', priorityPlayer: 'P2' };
  s4 = dispatchMatchAction(
    s4,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN045', 'P1'), row: 'back', slotIndex: 3 },
    catalog
  );
  s4 = passBoth(s4);
  s4 = dispatchMatchAction(
    s4,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG030', 'P2'), row: 'front', slotIndex: 0 },
    catalog
  );
  s4 = passBoth(s4);
  const p2Minion = { ...s4.players.P2.frontSlots[0]!, exhausted: false };
  s4 = {
    ...s4,
    players: { ...s4.players, P2: { ...s4.players.P2, frontSlots: [p2Minion, null, null, null, null] } },
  };
  s4 = dispatchMatchAction(
    s4,
    {
      type: 'DECLARE_ATTACK',
      player: 'P2',
      attackerInstanceId: p2Minion.instanceId,
      targetPlayer: 'P1',
      targetInstanceId: chosen.instanceId,
    },
    catalog
  );
  assert.equal(s4.lastError, null);
  const atkItem = s4.replyChain.items[0];
  assert.equal(atkItem.kind, 'DECLARE_ATTACK');
  if (atkItem.kind === 'DECLARE_ATTACK') {
    assert.equal(
      atkItem.targetInstanceId,
      s4.players.P1.backSlots[3]!.instanceId,
      'CN045 forced attack onto itself'
    );
  }
  s4 = passBoth(s4);

  // CN046 Converting Chronite steals opponent minion with ATK+HP <= 3
  s4 = dispatchMatchAction(
    s4,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN046', 'P1'), row: 'front', slotIndex: 2 },
    catalog
  );
  s4 = passBoth(s4);
  assert.equal(s4.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  s4 = dispatchMatchAction(
    s4,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${p2Minion.instanceId}`] },
    catalog
  );
  assert.equal(s4.players.P2.frontSlots[0], null, 'Stole P2 KG030');
  assert.equal(s4.players.P1.frontSlots[1]?.card.id, 'KG030');
  assert.equal(s4.players.P1.frontSlots[1]?.owner, 'P2', 'Preserved originalOwner P2');
  assert.equal(s4.players.P1.frontSlots[2]?.currentDur, 2, 'CN046 reduced DUR 5 -> 2');

  // 5. CN048 Ancient Watcher + CN051 Purge + CN055 Expand + CN056 Collapse + CN060 Phoenix
  let s5 = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  s5 = {
    ...s5,
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...s5.players,
      P2: { ...s5.players.P2, resources: { ...s5.players.P2.resources, kingdomLv: 10 } },
    },
  };
  s5 = dispatchMatchAction(
    s5,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG027', 'P2'), row: 'front', slotIndex: 0 },
    catalog
  );
  assert.equal(s5.lastError, null);
  s5 = passBoth(s5);
  s5 = { ...s5, activePlayer: 'P1', priorityPlayer: 'P1' };
  s5 = dispatchMatchAction(
    s5,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN048', 'P1'), row: 'front', slotIndex: 1 },
    catalog
  );
  assert.equal(s5.lastError, null);
  s5 = passBoth(s5);
  const kg27 = s5.players.P2.frontSlots[0]!;
  if (s5.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    s5 = dispatchMatchAction(
      s5,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${kg27.instanceId}`] },
      catalog
    );
  }
  // Test CN048 negates first attack targeting it
  const watcher = s5.players.P1.frontSlots[1]!;
  s5 = {
    ...s5,
    phase: 'C',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...s5.players,
      P2: { ...s5.players.P2, frontSlots: [{ ...kg27, exhausted: false }, null, null, null, null] },
    },
  };
  s5 = dispatchMatchAction(
    s5,
    {
      type: 'DECLARE_ATTACK',
      player: 'P2',
      attackerInstanceId: kg27.instanceId,
      targetPlayer: 'P1',
      targetInstanceId: watcher.instanceId,
    },
    catalog
  );
  assert.equal(s5.replyChain.active, false, 'CN048 ended battle initiation before Reply Triggers');
  assert.equal(s5.players.P2.frontSlots[0]?.exhausted, true);

  // CN055 Expand (+1 Future slot -> 6) & CN056 Collapse (-1 empty opp & own slot -> 4 / 5)
  s5 = dispatchMatchAction(
    s5,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN055', 'P1'), row: 'back', slotIndex: 0 },
    catalog
  );
  s5 = passBoth(s5);
  assert.equal(s5.pendingPrompt?.kind, 'CHOOSE_OPTION');
  s5 = dispatchMatchAction(
    s5,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(getRowSlotCapacity(s5, s5.players.P1, 'front'), 6);

  s5 = dispatchMatchAction(
    s5,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN056', 'P1'), row: 'front', slotIndex: 2 },
    catalog
  );
  s5 = passBoth(s5);
  // Resolve opponent row + own row prompts
  while (s5.pendingPrompt?.kind === 'CHOOSE_OPTION') {
    s5 = dispatchMatchAction(
      s5,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
      catalog
    );
  }
  assert.equal(getRowSlotCapacity(s5, s5.players.P2, 'front'), 4, 'Collapse removed 1 P2 Front slot');
  assert.equal(getRowSlotCapacity(s5, s5.players.P1, 'front'), 5, 'Collapse removed 1 P1 Front slot');

  // CN051 Purge when Reverted disables opponent card effects
  s5 = {
    ...s5,
    players: {
      ...s5.players,
      P1: {
        ...s5.players.P1,
        frontSlots: [
          {
            ...watcher,
            card: cardById('CN052', 'P1'),
            currentDur: 0,
          },
          null,
          null,
          null,
          null,
        ],
      },
    },
  };
  s5 = tickDurationForPlayer(s5, 'P1', catalog);
  while (s5.replyChain.active) {
    s5 = passBoth(s5);
  }
  if (s5.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    s5 = dispatchMatchAction(
      s5,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${kg27.instanceId}`] },
      catalog
    );
  }
  while (s5.replyChain.active) {
    s5 = passBoth(s5);
  }
  assert.equal(s5.players.P2.frontSlots[0]?.effectsDisabled, true, 'Reverted CN051 disabled Heralded card effects');

  // CN060 Chronite Phoenix Reverts to CN059 instead of being destroyed
  s5 = dispatchMatchAction(
    s5,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN060', 'P1'), row: 'front', slotIndex: 0 },
    catalog
  );
  s5 = passBoth(s5);
  s5 = destroyBoardCard(s5, 'P1', 'front', 0, 'P2', 'Destroy test');
  while (s5.replyChain.active) {
    s5 = passBoth(s5);
  }
  assert.equal(s5.players.P1.frontSlots[0], null, 'Phoenix left Front');
  const revertedEgg = s5.players.P1.backSlots.find((s) => s?.card.id === 'CN059');
  assert.ok(revertedEgg, 'CN060 Phoenix Reverted to CN059 Egg instead of dying');
  assert.equal(revertedEgg.currentHp, 4, 'Egg Reverted bonus +3 HP (1 -> 4)');
  assert.equal(revertedEgg.currentDur, 2, 'Egg Reverted -3 DUR (5 -> 2)');
});

test('Chronites Simulation Gate: randomBot & heuristicBot run 15+ games on playtest-hybrid-kg2-cn2-tax-collector-flatten-snipers & starter-chronites-l4 with 0 errors/stuck/violations', () => {
  const cnStarter = starterDecks.find((d) => d.id === 'starter-chronites-l4')!;
  const kgStarter = starterDecks.find((d) => d.id === 'starter-kingdom-l4')!;
  const playtestKgCn = playtestDecks.find((d) => d.id === 'playtest-hybrid-kg2-cn2-tax-collector-flatten-snipers')!;
  assert.ok(cnStarter, 'starter-chronites-l4 exists');
  assert.ok(playtestKgCn, 'playtest-hybrid-kg2-cn2-tax-collector-flatten-snipers exists');

  for (const [label, p1Deck, p2Deck] of [
    ['starter-chronites-l4 vs starter-kingdom-l4', cnStarter, kgStarter],
    ['playtest-hybrid-kg2-cn2-tax-collector-flatten-snipers vs starter-chronites-l4', playtestKgCn, cnStarter],
  ] as const) {
    const randReport = runBatchSimulation({
      p1Deck,
      p2Deck,
      p1Bot: randomBot,
      p2Bot: randomBot,
      cardCatalog: catalog,
      games: 16,
      baseSeed: 7000,
    });
    assert.equal(
      randReport.terminationCounts.ENGINE_ERROR,
      0,
      `${label} (random) ENGINE_ERROR: ${JSON.stringify(randReport.sampleFailures)}`
    );
    assert.equal(
      randReport.terminationCounts.STUCK,
      0,
      `${label} (random) STUCK: ${JSON.stringify(randReport.sampleFailures)}`
    );
    assert.equal(
      randReport.terminationCounts.INVARIANT_VIOLATION,
      0,
      `${label} (random) INVARIANT_VIOLATION: ${JSON.stringify(randReport.sampleFailures)}`
    );

    const heurReport = runBatchSimulation({
      p1Deck,
      p2Deck,
      p1Bot: heuristicBot,
      p2Bot: heuristicBot,
      cardCatalog: catalog,
      games: 16,
      baseSeed: 8000,
    });
    assert.equal(
      heurReport.terminationCounts.ENGINE_ERROR,
      0,
      `${label} (heuristic) ENGINE_ERROR: ${JSON.stringify(heurReport.sampleFailures)}`
    );
    assert.equal(
      heurReport.terminationCounts.STUCK,
      0,
      `${label} (heuristic) STUCK: ${JSON.stringify(heurReport.sampleFailures)}`
    );
    assert.equal(
      heurReport.terminationCounts.INVARIANT_VIOLATION,
      0,
      `${label} (heuristic) INVARIANT_VIOLATION: ${JSON.stringify(heurReport.sampleFailures)}`
    );
  }
});

test('Regression: CN020 Decelerate reply lock must not leak into subsequent Reply Chains', () => {
  const cnL4 = { ...createEmptyLoyalty(), Chronites: 4 };
  const kgL2 = { ...createEmptyLoyalty(), Kingdom: 2 };
  let state = createInitialMatchState(cnL4, kgL2, 'MATCH');
  const decelInst = makeBoardInstance('cn020-reg', cardById('CN020', 'P1'), 'P1', 'back', 0, false, {
    customFlags: { decelAbilityReady: true },
  });
  const p1Deck = Array.from({ length: 10 }, () => cardById('CN001', 'P1'));
  const p2Deck = Array.from({ length: 10 }, () => cardById('KG001', 'P2'));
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
        backSlots: [decelInst, null, null, null, null],
        hand: [cardById('CN016', 'P1'), cardById('CN043', 'P1'), cardById('KG001', 'P1'), cardById('KG001', 'P1')],
        deck: p1Deck,
      },
      P2: {
        ...state.players.P2,
        resources: { ...state.players.P2.resources, kingdomLv: 7 },
        hand: [cardById('KG002', 'P2'), cardById('KG002', 'P2')],
        deck: p2Deck,
      },
    },
  };

  // Chain 1: P1 plays CN016 (SPD 2), P2 replies with KG002 (SPD 2), P1 uses CN020 (SPD 3)
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0, discardCostIndices: [2, 3] },
    catalog
  );
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'cn020-reg', abilityId: 'cn020-use-decel' },
    catalog
  );
  while (state.replyChain.active) {
    state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: state.priorityPlayer }, catalog);
  }

  assert.equal(
    state.players.P2.replyLockedForChain,
    false,
    'replyLockedForChain must clear once Chain 1 finishes resolving'
  );

  // Chain 2: P1 plays CN043 (0-cost, SPD 1) -> P2 must be able to Reply on the new chain
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 1 },
    catalog
  );
  state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  const p2Chain2 = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  assert.equal(p2Chain2.lastError, null, `P2 should be able to reply on Chain 2: ${p2Chain2.lastError}`);
});

test('Regression: CN035 Spell Hunter temporary Spell HP must expire at End of Turn even if CN035 leaves the field', () => {
  const cnL2 = { ...createEmptyLoyalty(), Chronites: 2 };
  let state = createInitialMatchState(cnL2, createEmptyLoyalty(), 'MATCH');
  const hunter = makeBoardInstance('cn035-reg', cardById('CN035', 'P1'), 'P1', 'back', 0, false);
  const spell3 = makeBoardInstance('sp-reg', cardById('CN015', 'P2'), 'P2', 'back', 0, false);
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'C',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        backSlots: [hunter, null, null, null, null],
        deck: Array.from({ length: 10 }, () => cardById('CN001', 'P1')),
      },
      P2: {
        ...state.players.P2,
        backSlots: [spell3, null, null, null, null],
        deck: Array.from({ length: 10 }, () => cardById('KG001', 'P2')),
      },
    },
  };

  state = dispatchMatchAction(
    state,
    { type: 'DECLARE_ATTACK', player: 'P1', attackerInstanceId: 'cn035-reg', targetPlayer: 'P2', targetInstanceId: 'sp-reg' },
    catalog
  );
  while (state.replyChain.active) {
    state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: state.priorityPlayer }, catalog);
  }
  assert.equal(findBoardInstance(state, 'sp-reg')?.instance.currentHp, 1);

  // CN035 leaves field before End phase, then turn ends
  state = dispatchMatchAction(state, { type: 'REMOVE_BOARD_CARD', player: 'P1', row: 'back', slotIndex: 0 }, catalog);
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // C -> R
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // R -> E
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // E -> P2 S (EOT)

  assert.equal(
    findBoardInstance(state, 'sp-reg')?.instance.currentHp,
    null,
    'Temporary Spell HP granted by CN035 must revert to null at End of Turn'
  );
});

test('Regression: CN034 Chosen Chronite dies to lethal battle damage at 1 DUR, 3 DUR overflow, and post-tick 2->1 DUR', () => {
  const cnL4 = { ...createEmptyLoyalty(), Chronites: 4 };
  const kgL4 = { ...createEmptyLoyalty(), Kingdom: 4 };

  // Case A: 3 DUR taking 3 battle damage -> absorbs 2 to DUR (3->1), takes 1 to HP (1->0), destroyed in Step 6
  let sA = createInitialMatchState(cnL4, kgL4, 'MATCH');
  const chosen3 = makeBoardInstance('cn034-3dur', cardById('CN034', 'P1'), 'P1', 'front', 0, false, {
    currentDur: 3,
    currentHp: 3,
    maxHp: 3,
  });
  const attacker3 = makeBoardInstance('atk-3', cardById('KG027', 'P2'), 'P2', 'front', 0, false, {
    currentAtk: 3,
    currentHp: 5,
    maxHp: 5,
  });
  sA = {
    ...sA,
    stage: 'ACTIVE',
    phase: 'C',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...sA.players,
      P1: { ...sA.players.P1, frontSlots: [chosen3, null, null, null, null] },
      P2: { ...sA.players.P2, frontSlots: [attacker3, null, null, null, null] },
    },
  };
  sA = dispatchMatchAction(
    sA,
    { type: 'DECLARE_ATTACK', player: 'P2', attackerInstanceId: 'atk-3', targetPlayer: 'P1', targetInstanceId: 'cn034-3dur' },
    catalog
  );
  while (sA.replyChain.active) {
    sA = dispatchMatchAction(sA, { type: 'PASS_PRIORITY', player: sA.priorityPlayer }, catalog);
  }
  assert.equal(findBoardInstance(sA, 'cn034-3dur'), null, 'CN034 at 3 DUR taking 3 battle DMG must be destroyed in Step 6');
  assert.equal(sA.players.P1.discard.some((c) => c.id === 'CN034'), true, 'Destroyed CN034 went to P1 Discard');

  // Case B: 1 DUR taking 1 battle damage -> destroyed in Step 6 (not masked at 1 HP)
  let sB = createInitialMatchState(cnL4, kgL4, 'MATCH');
  const chosen1 = makeBoardInstance('cn034-1dur', cardById('CN034', 'P1'), 'P1', 'front', 0, false, {
    currentDur: 1,
    currentHp: 1,
    maxHp: 1,
  });
  const attacker1 = makeBoardInstance('atk-1', cardById('KG030', 'P2'), 'P2', 'front', 0, false, {
    currentAtk: 1,
    currentHp: 1,
    maxHp: 1,
  });
  sB = {
    ...sB,
    stage: 'ACTIVE',
    phase: 'C',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...sB.players,
      P1: { ...sB.players.P1, frontSlots: [chosen1, null, null, null, null] },
      P2: { ...sB.players.P2, frontSlots: [attacker1, null, null, null, null] },
    },
  };
  sB = dispatchMatchAction(
    sB,
    { type: 'DECLARE_ATTACK', player: 'P2', attackerInstanceId: 'atk-1', targetPlayer: 'P1', targetInstanceId: 'cn034-1dur' },
    catalog
  );
  while (sB.replyChain.active) {
    sB = dispatchMatchAction(sB, { type: 'PASS_PRIORITY', player: sB.priorityPlayer }, catalog);
  }
  assert.equal(findBoardInstance(sB, 'cn034-1dur'), null, 'CN034 at 1 DUR taking 1 battle DMG must be destroyed in Step 6');

  // Case C: 2 DUR ticked down to 1 DUR via Start phase, then taking 1 battle damage -> destroyed in Step 6
  let sC = createInitialMatchState(cnL4, kgL4, 'MATCH');
  const chosen2 = makeBoardInstance('cn034-2dur', cardById('CN034', 'P1'), 'P1', 'front', 0, false, {
    currentDur: 2,
    currentHp: 2,
    maxHp: 2,
  });
  const attacker1c = makeBoardInstance('atk-1c', cardById('KG030', 'P2'), 'P2', 'front', 0, false, {
    currentAtk: 1,
    currentHp: 1,
    maxHp: 1,
  });
  sC = {
    ...sC,
    stage: 'ACTIVE',
    phase: 'E',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...sC.players,
      P1: { ...sC.players.P1, frontSlots: [chosen2, null, null, null, null], deck: Array.from({ length: 6 }, () => cardById('CN001', 'P1')) },
      P2: { ...sC.players.P2, frontSlots: [attacker1c, null, null, null, null], deck: Array.from({ length: 6 }, () => cardById('KG030', 'P2')) },
    },
  };
  // P2 E -> P1 S (ticks CN034 DUR 2 -> 1), then P1 D -> G -> C -> R -> E -> P2 S -> D -> G -> C
  sC = dispatchMatchAction(sC, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(findBoardInstance(sC, 'cn034-2dur')?.instance.currentDur, 1);
  sC = { ...sC, phase: 'C', activePlayer: 'P2', priorityPlayer: 'P2' };
  sC = dispatchMatchAction(
    sC,
    { type: 'DECLARE_ATTACK', player: 'P2', attackerInstanceId: 'atk-1c', targetPlayer: 'P1', targetInstanceId: 'cn034-2dur' },
    catalog
  );
  while (sC.replyChain.active) {
    sC = dispatchMatchAction(sC, { type: 'PASS_PRIORITY', player: sC.priorityPlayer }, catalog);
  }
  assert.equal(findBoardInstance(sC, 'cn034-2dur'), null, 'CN034 ticked 2->1 DUR taking 1 battle DMG must be destroyed in Step 6');
});

test('Regression: CN005 Temporal Guidestone suppresses Reply Opportunity on Aging', () => {
  const cnL4 = { ...createEmptyLoyalty(), Chronites: 4 };
  const kgL4 = { ...createEmptyLoyalty(), Kingdom: 4 };

  // 1. Without CN005: Aging CN039 -> CN040 opens a Reply Opportunity (and P2 can Reply)
  let sNoGuide = createInitialMatchState(cnL4, kgL4, 'MATCH');
  const pastNoGuide = makeBoardInstance('past-1', cardById('CN039', 'P1'), 'P1', 'back', 0, false, {
    currentDur: 0,
  });
  sNoGuide = {
    ...sNoGuide,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...sNoGuide.players,
      P1: { ...sNoGuide.players.P1, backSlots: [pastNoGuide, null, null, null, null] },
      P2: {
        ...sNoGuide.players.P2,
        hand: [cardById('KG002', 'P2')],
        resources: { ...sNoGuide.players.P2.resources, kingdomLv: 7 },
      },
    },
  };
  sNoGuide = resolveZeroDurForPlayer(sNoGuide, 'P1', catalog);
  assert.equal(sNoGuide.replyChain.active, true, 'Aging without CN005 opens a Reply Opportunity');
  assert.equal(
    sNoGuide.replyChain.items[0]?.kind === 'PLAY_CARD' ? sNoGuide.replyChain.items[0].card.id : null,
    'CN040'
  );
  assert.equal(sNoGuide.players.P1.frontSlots[0], null, 'Aged face enters field only after Replies');
  sNoGuide = dispatchMatchAction(sNoGuide, { type: 'PASS_PRIORITY', player: 'P1' }, catalog);
  sNoGuide = dispatchMatchAction(
    sNoGuide,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  assert.equal(sNoGuide.lastError, null, 'Opponent can Reply to Aged play when CN005 is absent');
  while (sNoGuide.replyChain.active || sNoGuide.pendingPrompt) {
    if (sNoGuide.replyChain.active) {
      sNoGuide = passBoth(sNoGuide);
    } else if (sNoGuide.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
      const ids =
        sNoGuide.pendingPrompt.minTargets === 0
          ? []
          : sNoGuide.pendingPrompt.candidates
              .slice(0, sNoGuide.pendingPrompt.minTargets)
              .map((c) => c.id);
      sNoGuide = dispatchMatchAction(
        sNoGuide,
        { type: 'RESOLVE_EFFECT_PROMPT', player: sNoGuide.pendingPrompt.player, selectedTargetIds: ids },
        catalog
      );
    } else {
      break;
    }
  }
  assert.equal(sNoGuide.players.P1.frontSlots[0]?.card.id, 'CN040');

  // 2. With active CN005 on P1 field: Aging CN039 -> CN040 does NOT open a Reply Opportunity
  let sWithGuide = createInitialMatchState(cnL4, kgL4, 'MATCH');
  const guide = makeBoardInstance('cn005-1', cardById('CN005', 'P1'), 'P1', 'back', 1, false);
  const pastWithGuide = makeBoardInstance('past-2', cardById('CN039', 'P1'), 'P1', 'back', 0, false, {
    currentDur: 0,
  });
  sWithGuide = {
    ...sWithGuide,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...sWithGuide.players,
      P1: { ...sWithGuide.players.P1, backSlots: [pastWithGuide, guide, null, null, null] },
    },
  };
  sWithGuide = resolveZeroDurForPlayer(sWithGuide, 'P1', catalog);
  assert.equal(sWithGuide.players.P1.frontSlots[0]?.card.id, 'CN040');
  assert.equal(sWithGuide.replyChain.active, false, 'CN005 Temporal Guidestone suppresses Reply Opportunity on Aging');

  // 3. With CN005 effectsDisabled: Aging opens a Reply Opportunity again
  let sDisabledGuide = createInitialMatchState(cnL4, kgL4, 'MATCH');
  const disabledGuide = makeBoardInstance('cn005-dis', cardById('CN005', 'P1'), 'P1', 'back', 1, false, {
    effectsDisabled: true,
  });
  const pastDis = makeBoardInstance('past-3', cardById('CN039', 'P1'), 'P1', 'back', 0, false, {
    currentDur: 0,
  });
  sDisabledGuide = {
    ...sDisabledGuide,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...sDisabledGuide.players,
      P1: { ...sDisabledGuide.players.P1, backSlots: [pastDis, disabledGuide, null, null, null] },
    },
  };
  sDisabledGuide = resolveZeroDurForPlayer(sDisabledGuide, 'P1', catalog);
  assert.equal(sDisabledGuide.replyChain.active, true, 'Disabled CN005 does not suppress Reply Opportunity on Aging');
});

test('Regression: CN026 Dimension Eraser skips cards locked under RA029 Final Resting Place', () => {
  const cnL4 = { ...createEmptyLoyalty(), Chronites: 4 };
  const raL4 = { ...createEmptyLoyalty(), Reanimators: 4 };
  let state = createInitialMatchState(cnL4, raL4, 'SANDBOX');
  const lockedCard = cardById('KG030', 'P1');
  const finalResting = makeBoardInstance('ra029-1', cardById('RA029', 'P2'), 'P2', 'back', 0, false, {
    banishedUnder: [
      {
        card: lockedCard,
        originalOwner: 'P1',
        originalRow: 'front',
        originalSlotIndex: 0,
        returnAtNextEnd: false,
      },
    ],
    customFlags: { lockBanishedUnder: true },
  });
  state = {
    ...state,
    players: {
      ...state.players,
      P2: { ...state.players.P2, backSlots: [finalResting, null, null, null, null] },
    },
  };

  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN026', 'P1'), row: 'front', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt, null, 'CN026 must not prompt to steal RA029 lockBanishedUnder cards');
  assert.equal(findBoardInstance(state, 'ra029-1')?.instance.banishedUnder.length, 1, 'RA029 banishedUnder remains intact');
});

test('Regression: Full-row L2+ Age preserves flippedFromStats for CN016 draw & rescues absorbed faceDownHusk under GH L3', () => {
  const cnL2GhL3 = { ...createEmptyLoyalty(), Chronites: 2, 'Gene Hunters': 3 };
  let state = createInitialMatchState(cnL2GhL3, createEmptyLoyalty(), 'SANDBOX');
  const filler = (idx: number) =>
    makeBoardInstance(`fill-${idx}`, cardById('KG030', 'P1'), 'P1', 'front', idx, false);
  const huskSource = cardById('KG030', 'P1');
  const cn015WithHusk = makeBoardInstance('cn015-husk', cardById('CN015', 'P1'), 'P1', 'back', 0, false, {
    currentDur: 0,
    absorbedCards: [
      {
        card: huskSource,
        originalOwner: 'P1',
        attachedAtSeq: 1,
        faceDownHusk: true,
      },
    ],
  });
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        life: 6,
        deck: [cardById('CN001', 'P1'), cardById('CN003', 'P1')],
        frontSlots: [filler(0), filler(1), filler(2), filler(3), filler(4)],
        backSlots: [cn015WithHusk, null, null, null, null],
      },
    },
  };

  state = resolveZeroDurForPlayer(state, 'P1', catalog);
  while (state.replyChain.active) {
    state = passBoth(state);
  }
  // CN015 Aged -> CN016 into full Front: heals +3 (6 -> 9), draws 1 for Aged (deck 2 -> 1, hand 0 -> 1), then destroyed to Discard
  assert.equal(state.players.P1.life, 9, 'Full-row L2+ Age of CN016 healed 3 missing HP');
  assert.equal(state.players.P1.hand.length, 1, 'Full-row L2+ Age of CN016 drew 1 card because it Aged');
  assert.equal(state.players.P1.discard.some((c) => c.id === 'CN016'), true, 'Full-row CN016 destroyed to Discard');
  // Absorbed faceDownHusk was rescued to the open Back slot (Slot 0 was vacated by CN015 leaving) under GH L3!
  const rescuedHusk = state.players.P1.backSlots[0];
  assert.ok(rescuedHusk, 'GH L3 rescued orphaned faceDownHusk onto Back slot');
  assert.equal(rescuedHusk.card.faceState, 'HUSK');
});

test('Regression: CN046 Converting Chronite S (Auto) in MATCH mode obliterates foreign Front card & gains +2 HP/+2 DUR', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const peasant = makeBoardInstance('p2-peasant-reg', cardById('KG030', 'P2'), 'P2', 'front', 0, false);
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    turnNumber: 1,
    players: {
      P1: { ...state.players.P1, deck: Array.from({ length: 10 }, () => cardById('CN001', 'P1')) },
      P2: {
        ...state.players.P2,
        frontSlots: [peasant, null, null, null, null],
        deck: Array.from({ length: 10 }, () => cardById('KG030', 'P2')),
      },
    },
  };
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('CN046', 'P1'), row: 'front', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:p2-peasant-reg'] },
    catalog
  );
  assert.equal(state.players.P1.frontSlots[1]?.card.id, 'KG030');
  assert.equal(state.players.P1.frontSlots[0]?.currentDur, 2);

  // Advance through P2's turn into P1's next Start phase (Turn 2 P1 S)
  while (!(state.turnNumber === 2 && state.activePlayer === 'P1' && state.phase === 'S')) {
    state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  }
  assert.equal(state.players.P1.frontSlots[1], null, 'CN046 S (Auto) obliterated foreign Peasant from P1 Front');
  assert.equal(state.players.P2.oblivion.some((c) => c.id === 'KG030'), true, 'Obliterated Peasant went to P2 Oblivion');
  assert.equal(state.players.P1.frontSlots[0]?.currentDur, 3, 'CN046 ticked 2->1 then gained +2 DUR (3)');
  assert.equal(state.players.P1.frontSlots[0]?.currentHp, 5, 'CN046 gained +2 HP (3->5)');
});

test('Regression: heraldCard / Herald off field invokes onBeforeLeaveField hooks (ZL028 Outlaw) & respects ZL002 Chimera card-effect immunity', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  // 1) Direct heraldCard with fromInstanceId on ZL028 Outlaw invokes onBeforeLeaveField to clear L4 suppression
  const outlaw = makeBoardInstance('zl028-herald', cardById('ZL028', 'P2'), 'P2', 'back', 0, false, {
    customStringFlags: { outlawFaction: 'Chronites' },
  });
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
        suppressedFactionTiers: [{ faction: 'Chronites', tier: 4, sourceInstanceId: 'zl028-herald' }],
      },
      P2: {
        ...state.players.P2,
        suppressedFactionTiers: [{ faction: 'Chronites', tier: 4, sourceInstanceId: 'zl028-herald' }],
        backSlots: [outlaw, null, null, null, null],
      },
    },
  };
  state = heraldCard(state, 'P2', outlaw.card, 'HAND', {
    actor: 'P1',
    fromInstanceId: 'zl028-herald',
    reason: 'Test Herald leave',
    cardCatalog: catalog,
  });
  assert.equal(findBoardInstance(state, 'zl028-herald'), null, 'ZL028 left the field');
  assert.equal(state.players.P2.hand.some((c) => c.id === 'ZL028'), true, 'ZL028 returned to P2 hand');
  assert.equal(
    state.players.P1.suppressedFactionTiers.length,
    0,
    'heraldCard invoked ZL028 onBeforeLeaveField to clear suppressedFactionTiers'
  );

  // 2) Active ZL002 Chimera (immuneToAllCardEffects) cannot be targeted or Heralded off the field by CN050
  let state2 = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const cn050 = makeBoardInstance('cn050-reg', cardById('CN050', 'P1'), 'P1', 'front', 0, false);
  const chimera2 = makeBoardInstance('zl002-herald-2', cardById('ZL002', 'P2'), 'P2', 'front', 0, false);
  state2 = {
    ...state2,
    stage: 'ACTIVE',
    phase: 'E',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state2.players,
      P1: { ...state2.players.P1, frontSlots: [cn050, null, null, null, null] },
      P2: { ...state2.players.P2, frontSlots: [chimera2, null, null, null, null] },
    },
  };
  state2 = heraldCard(state2, 'P2', chimera2.card, 'HAND', {
    actor: 'P1',
    fromInstanceId: 'zl002-herald-2',
    reason: 'Attempted Herald on Chimera',
    cardCatalog: catalog,
  });
  assert.ok(findBoardInstance(state2, 'zl002-herald-2'), 'Active ZL002 Chimera is immune to Herald card effects');
  state2 = dispatchMatchAction(
    state2,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'cn050-reg', abilityId: 'cn050-e-use' },
    catalog
  );
  state2 = passBoth(state2);
  assert.equal(state2.pendingPrompt, null, 'ZL002 Chimera excluded from CN050 target candidates');
  assert.ok(findBoardInstance(state2, 'zl002-herald-2'), 'ZL002 Chimera remained on field');
});

test('Regression: heraldCard DISCARD_BOTTOM honors Sorcerers L3 suppression (ZL028 Outlaw / ZL003 Purity)', () => {
  // 1. ZL028 Outlaw R (Exh) suppresses Sorcerers L3 on P2
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'SANDBOX'
  );
  state = {
    ...state,
    players: {
      ...state.players,
      P2: {
        ...state.players.P2,
        suppressedFactionTiers: [{ faction: 'Sorcerers', tier: 3, expiresOnStartOf: 'P1' }],
      },
    },
  };
  const afterOutlaw = heraldCard(state, 'P2', cardById('KG030', 'P2'), 'DISCARD_BOTTOM', {
    actor: 'P1',
    reason: 'ZL028 Outlaw suppression regression check',
    cardCatalog: catalog,
  });
  assert.equal(
    afterOutlaw.players.P2.discard[0]?.isMpCard,
    false,
    'heraldCard DISCARD_BOTTOM must not turn card into MP when Sorcerers L3 is suppressed'
  );

  // 2. ZL003 Purity sets allFactionsL0=true (effective Sorcerers tier is L0, not L3)
  const statePurity: MatchState = {
    ...state,
    players: {
      ...state.players,
      P2: {
        ...state.players.P2,
        loyalty: createEmptyLoyalty(),
        suppressedFactionTiers: [],
        allFactionsL0: true,
      },
    },
  };
  const afterPurity = heraldCard(statePurity, 'P2', cardById('KG030', 'P2'), 'DISCARD_BOTTOM', {
    actor: 'P1',
    reason: 'ZL003 Purity allFactionsL0 regression check',
    cardCatalog: catalog,
  });
  assert.equal(
    afterPurity.players.P2.discard[0]?.isMpCard,
    false,
    'heraldCard DISCARD_BOTTOM must not turn card into MP when allFactionsL0 is active'
  );
});

test('Regression: CN019 Accelerate (Use) does not wipe its own pendingSpdModifier and CN052 Empower temp HP expires even if Empower leaves field', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const accel = makeBoardInstance('cn19-reg', cardById('CN019', 'P1'), 'P1', 'back', 0, false, {
    customFlags: { accelAbilityReady: true },
  });
  const target = makeBoardInstance('cn52-tgt', cardById('KG030', 'P1'), 'P1', 'front', 0, false, {
    currentHp: 4,
    maxHp: 4,
    customCounters: { tempHpUntilStartAmount: 2 },
    customStringFlags: { tempHpUntilStartPlayer: 'P1' },
  });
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
        frontSlots: [target, null, null, null, null],
        backSlots: [accel, null, null, null, null],
      },
    },
  };

  // Activate CN019 Accelerate (Use) -> pendingSpdModifier must stay +2 (not immediately wiped by its own activation!)
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'cn19-reg', abilityId: 'cn019-use-spd' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.players.P1.pendingSpdModifier, 2, 'CN019 Accelerate retains +2 pendingSpdModifier after resolving');

  // Entering P1 Start phase reverts CN052 temp +2 HP even though CN052 is not on the field
  const nextTurn = enterStartPhase(state, 'P1', 2, catalog);
  assert.equal(
    findBoardInstance(nextTurn, 'cn52-tgt')?.instance.maxHp,
    2,
    'CN052 Empower temp +2 HP expires at P1 Start phase even if CN052 left play'
  );
});

test('Regression: 0-DUR Chronites check flips each initial 0-DUR card at most once per batch (no CN019 <-> CN020 infinite flip loop)', () => {
  const cnL2 = { ...createEmptyLoyalty(), Chronites: 2 };
  const kgL4 = { ...createEmptyLoyalty(), Kingdom: 4 };

  // 1. Two 0-DUR CN019 Accelerate copies during Chronites [L2] D (Auto):
  // Previously had NO finite exit because every flip kept 2 0-DUR Chronites on the board.
  let twoAccel = createInitialMatchState(cnL2, kgL4, 'MATCH');
  const accelA = makeBoardInstance('accel-a', cardById('CN019', 'P1'), 'P1', 'back', 0, false);
  const accelB = makeBoardInstance('accel-b', cardById('CN019', 'P1'), 'P1', 'back', 1, false);
  twoAccel = {
    ...twoAccel,
    stage: 'ACTIVE',
    phase: 'S',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    turnNumber: 1,
    players: {
      ...twoAccel.players,
      P1: {
        ...twoAccel.players.P1,
        deck: Array.from({ length: 6 }, () => cardById('CN001', 'P1')),
        backSlots: [accelA, accelB, null, null, null],
      },
    },
  };

  // Advance S -> D triggers Chronites [L2] D (Auto) 0-DUR sweep with promptOnMultipleChronites: true
  twoAccel = dispatchMatchAction(twoAccel, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(twoAccel.phase, 'D');
  assert.equal(twoAccel.pendingPrompt?.kind, 'CHOOSE_OPTION');
  assert.equal(twoAccel.pendingPrompt?.title, '0-DUR Chronites Flip Order');

  // Choosing option 0 flips accel-a (CN019 -> CN020 at 0 DUR), then auto-flips the sole remaining
  // initial candidate accel-b (CN019 -> CN020 at 0 DUR) and terminates cleanly with NO re-flip prompt!
  twoAccel = dispatchMatchAction(
    twoAccel,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  while (twoAccel.replyChain.active) {
    twoAccel = passBoth(twoAccel);
  }
  assert.equal(twoAccel.pendingPrompt, null, '0-DUR batch must terminate after each initial CN019 flips once');
  assert.equal(twoAccel.players.P1.frontSlots[0]?.card.id, 'CN020', 'First CN019 Aged once into CN020 and stayed CN020');
  assert.equal(twoAccel.players.P1.frontSlots[1]?.card.id, 'CN020', 'Second CN019 Aged once into CN020 and stayed CN020');
  assert.equal(twoAccel.players.P1.backSlots[0], null);
  assert.equal(twoAccel.players.P1.backSlots[1], null);

  // 2. Three 0-DUR Chronites cards (CN019, CN020, CN001) at End phase Step 31 (Chronites L1):
  // Verifies CONTINUE_ZERO_DUR stays ahead of CONTINUE_END_PHASE across multiple Flip Order prompts
  // and neither CN019->CN020 nor CN020->CN019 flips a second time before Turn 2 begins.
  const cnL1 = { ...createEmptyLoyalty(), Chronites: 1, Kingdom: 3 };
  let endBatch = createInitialMatchState(cnL1, kgL4, 'MATCH');
  const endDecel = makeBoardInstance('end-decel', cardById('CN020', 'P1'), 'P1', 'front', 0, false);
  const endAccel = makeBoardInstance('end-accel', cardById('CN019', 'P1'), 'P1', 'back', 0, false);
  const endFledgling = makeBoardInstance('end-fledg', cardById('CN001', 'P1'), 'P1', 'back', 1, false, {
    currentDur: 0,
  });
  endBatch = {
    ...endBatch,
    stage: 'ACTIVE',
    phase: 'E',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    turnNumber: 1,
    players: {
      ...endBatch.players,
      P1: {
        ...endBatch.players.P1,
        deck: Array.from({ length: 6 }, () => cardById('CN001', 'P1')),
        frontSlots: [endDecel, null, null, null, null],
        backSlots: [endAccel, endFledgling, null, null, null],
      },
      P2: {
        ...endBatch.players.P2,
        deck: Array.from({ length: 6 }, () => cardById('KG030', 'P2')),
      },
    },
  };

  // Advance out of E -> Step 31 opens 3-way Flip Order prompt before transitioning to P2's turn
  endBatch = dispatchMatchAction(endBatch, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(endBatch.pendingPrompt?.kind, 'CHOOSE_OPTION');
  assert.equal(endBatch.pendingPrompt?.options.length, 3);
  assert.equal(endBatch.activePlayer, 'P1', 'Still in P1 End phase while resolving 0-DUR batch');

  // Pick option 0 (CN020 Decelerate -> Reverts to CN019 Accelerate at 0 DUR)
  endBatch = dispatchMatchAction(
    endBatch,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  while (endBatch.replyChain.active) {
    endBatch = passBoth(endBatch);
  }
  // Only the 2 remaining initial candidates (end-accel and end-fledg) may appear in the next Flip Order prompt!
  assert.equal(endBatch.pendingPrompt?.kind, 'CHOOSE_OPTION');
  assert.equal(
    endBatch.pendingPrompt?.options.length,
    2,
    'Newly Reverted CN019 (0 DUR) must NOT re-enter the 2nd Flip Order prompt'
  );
  assert.equal(endBatch.activePlayer, 'P1', 'End phase must wait for remaining P1 0-DUR flips before advancing turn');

  // Pick option 0 (end-accel CN019 -> Ages to CN020 at 0 DUR), which auto-resolves end-fledg (CN001 -> CN002)
  // and then advances cleanly into P2's Start phase!
  endBatch = dispatchMatchAction(
    endBatch,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  while (endBatch.replyChain.active) {
    endBatch = passBoth(endBatch);
  }
  assert.equal(endBatch.pendingPrompt, null);
  assert.equal(endBatch.activePlayer, 'P2', 'Turn transitioned to P2 after all 3 initial 0-DUR flips resolved once');
  assert.equal(endBatch.phase, 'S');
  assert.equal(
    endBatch.players.P1.backSlots.filter((s) => s?.card.id === 'CN019').length,
    1,
    'Reverted CN019 stayed in Past without flipping back'
  );
  assert.equal(
    endBatch.players.P1.frontSlots.filter((s) => s?.card.id === 'CN020').length,
    1,
    'Aged CN020 stayed in Future without flipping back'
  );
  assert.equal(
    endBatch.players.P1.frontSlots.filter((s) => s?.card.id === 'CN002').length,
    1,
    'CN001 Aged into CN002'
  );

  // 3. Mid-batch (Play) target prompt during 0-DUR sweep (CN009 -> CN010 CHOOSE_TARGETS + CN019 -> CN020):
  // Resuming CONTINUE_ZERO_DUR after CN010's (Play) prompt must still process only remaining initial candidates.
  let promptBatch = createInitialMatchState(cnL2, kgL4, 'MATCH');
  const cn009Zero = makeBoardInstance('cn09-zero', cardById('CN009', 'P1'), 'P1', 'back', 0, false, {
    currentDur: 0,
  });
  const cn019Zero = makeBoardInstance('cn19-zero', cardById('CN019', 'P1'), 'P1', 'back', 1, false);
  const nonChroniteTarget = makeBoardInstance('kg-replay', cardById('KG030', 'P1'), 'P1', 'front', 0, false);
  const otherPastOneDur = makeBoardInstance('cn01-onedur', cardById('CN001', 'P1'), 'P1', 'back', 2, false, {
    currentDur: 1,
  });
  promptBatch = {
    ...promptBatch,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...promptBatch.players,
      P1: {
        ...promptBatch.players.P1,
        frontSlots: [nonChroniteTarget, null, null, null, null],
        backSlots: [cn009Zero, cn019Zero, otherPastOneDur, null, null],
      },
    },
  };

  // Sequential sweep (orderInstanceIds: cn09-zero first, then cn19-zero)
  promptBatch = resolveZeroDurForPlayer(promptBatch, 'P1', catalog, {
    orderInstanceIds: ['cn09-zero', 'cn19-zero'],
  });
  while (promptBatch.replyChain.active) {
    promptBatch = passBoth(promptBatch);
  }
  assert.equal(promptBatch.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'CN010 (Play) opened target prompt mid-batch');
  // Target kg-replay so CN010 finishes its (Play), then CONTINUE_ZERO_DUR flips cn19-zero -> CN020 once and stops
  promptBatch = dispatchMatchAction(
    promptBatch,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:kg-replay'] },
    catalog
  );
  while (promptBatch.replyChain.active) {
    promptBatch = passBoth(promptBatch);
  }
  assert.equal(promptBatch.pendingPrompt, null, 'Mid-batch prompt resumed and completed without looping on CN020');
  assert.equal(
    promptBatch.players.P1.frontSlots.some((s) => s?.card.id === 'CN010'),
    true,
    'CN009 Aged into CN010'
  );
  assert.equal(
    promptBatch.players.P1.frontSlots.some((s) => s?.card.id === 'CN020'),
    true,
    'Remaining initial candidate CN019 Aged once into CN020 and did not flip back'
  );
});
