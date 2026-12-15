import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createPlaytestDecks } from '../data/playtestDecks';
import { createSeedDataset } from '../data/tabs';
import { drawCardsForPlayer, sendCardToDiscard } from './board';
import { CARD_EFFECT_REGISTRY } from './cards';
import { destroyBoardCard, getEngineOpsApi } from './damage';
import { runEffectOps } from './effectRunner';
import { createStarterDecks } from './decks';
import {
  computeCardAverageCost,
  createEmptyLoyalty,
  getEffectivePlayCost,
  getReanimatorHandPlayLimit,
  parseCardCost,
} from './factions';
import { enqueueOrRunReanimatorsGsDiscard, enterStartPhase, tickDurationForPlayer } from './phases';
import {
  buryCard,
  canReanimateCard,
  clearLivingStatus,
  returnFromDiscard,
} from './reanimators';
import {
  createInitialMatchState,
  dispatchMatchAction,
  makeBoardInstance,
} from './reducer';
import { heuristicBot, randomBot } from '../sim/bots';
import { runBatchSimulation } from '../sim/runner';
import type { CardDefinition, MatchState } from './types';

const dataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(dataset.cards.map((c) => [c.id, c]));
const starterDecks = createStarterDecks(dataset.playableCards);
const playtestDecks = createPlaytestDecks(dataset.playableCards);

function cardById(id: string): CardDefinition {
  const c = catalog.get(id);
  assert.ok(c, `Expected card ${id} to exist`);
  return c;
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

test('Reanimators Coverage & Architecture Guardrail: all 29 non-textless RA cards scripted & reanimators.ts clean', () => {
  const raPlayable = dataset.playableCards.filter((c) => c.faction === 'Reanimators');
  assert.equal(raPlayable.length, 30);

  const nonTextless = raPlayable.filter((c) => c.layout !== 'Textless');
  assert.equal(nonTextless.length, 29);

  const missing = nonTextless.filter((c) => !CARD_EFFECT_REGISTRY[c.id]).map((c) => c.id);
  assert.deepEqual(missing, [], `Missing Reanimators scripts: ${missing.join(', ')}`);

  const coreSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/engine/reanimators.ts'),
    'utf8'
  );
  const cardIdHits = coreSrc.match(/\b(KG|SR|MC|RA|RM|AR|GH|CN|ZL)\d{3}\b/g) ?? [];
  assert.deepEqual(cardIdHits, [], 'src/engine/reanimators.ts must not hardcode card IDs');

  assert.equal(/\bMath\.random\s*\(/.test(coreSrc), false, 'No Math.random in reanimators.ts');
  assert.equal(/\bDate\.now\s*\(/.test(coreSrc), false, 'No Date.now in reanimators.ts');
});

test('Reanimators L0 discard-as-hand cap (2 + floor(discard/8)) and B# Bury costs', () => {
  const cRA005 = parseCardCost(cardById('RA005'), 1);
  assert.equal(cRA005.reanimatorBury, 2);

  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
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
        hand: [
          cardById('RA006'),
          cardById('RA008'),
          cardById('RA023'),
          cardById('RA024'),
        ],
      },
    },
  };

  assert.equal(getReanimatorHandPlayLimit(state.players.P1), 2);

  // Play 1st RA card from hand (RA006)
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);

  // Play 2nd RA card from hand (RA023)
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 1, row: 'front', slotIndex: 1 },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.players.P1.reanimatorHandPlaysThisTurn, 2);

  // 3rd RA card from hand blocked at < 8 discard
  const blocked = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 1, row: 'front', slotIndex: 2 },
    catalog
  );
  assert.ok(blocked.lastError?.includes('hand-play cap'));

  // With 8 cards in discard, cap increases to 3!
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        discard: Array.from({ length: 8 }, () => cardById('RA020')),
      },
    },
  };
  assert.equal(getReanimatorHandPlayLimit(state.players.P1), 3);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 1, row: 'front', slotIndex: 2 },
    catalog
  );
  assert.equal(state.lastError, null);
});

test('Reanimators Living Bury draw (L0 OPT 1x vs L4 Repeatable 1 -> 2x) and RA005 +1 HP hook', () => {
  const api = getEngineOpsApi();

  // L0: Living Bury draws once per turn
  let sL0 = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 0 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  sL0 = {
    ...sL0,
    players: {
      ...sL0.players,
      P1: {
        ...sL0.players.P1,
        deck: [cardById('RA020'), cardById('RA020'), cardById('RA020')],
      },
    },
  };
  const livingCard = { ...cardById('RA006'), originalOwner: 'P1' as const, hasLiving: true };
  sL0 = buryCard(sL0, 'P1', livingCard, 'HAND', api);
  assert.equal(sL0.players.P1.hand.length, 1, 'L0 draws 1 on 1st Living Bury');
  assert.equal(sL0.players.P1.discard[0].hasLiving, false, 'Living cleared upon entering Discard');

  // 2nd Living Bury at L0 does NOT draw
  sL0 = buryCard(sL0, 'P1', livingCard, 'HAND', api);
  assert.equal(sL0.players.P1.hand.length, 1, 'L0 OPT prevents 2nd Living Bury draw');

  // L4: Repeatable 1 allows 2 Living Bury draws per turn! Also test RA005 +1 HP
  let sL4 = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  sL4 = {
    ...sL4,
    players: {
      ...sL4.players,
      P1: {
        ...sL4.players.P1,
        deck: [cardById('RA020'), cardById('RA020'), cardById('RA020')],
      },
    },
  };
  sL4 = dispatchMatchAction(
    sL4,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('RA005'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  sL4 = passBoth(sL4);
  const ra005Inst = sL4.players.P1.backSlots[0]!;
  const hpBefore = sL4.players.P1.life;

  // Generic Bury NOT caused by RA005 itself must NOT trigger RA005's +1 HP (canon ruling #15)
  sL4 = buryCard(sL4, 'P1', livingCard, 'HAND', api);
  assert.equal(sL4.players.P1.hand.length, 1, 'L4 draws 1 on 1st Living Bury');
  assert.equal(sL4.players.P1.life, hpBefore, 'RA005 does not heal when a different source buries a Living card');

  // Bury caused by RA005 itself grants +1 HP (OPT)
  sL4 = buryCard(sL4, 'P1', livingCard, 'FIELD', api, ra005Inst.instanceId);
  assert.equal(sL4.players.P1.hand.length, 2, 'L4 Repeatable 1 allows 2nd Living Bury draw');
  assert.equal(sL4.players.P1.life, hpBefore + 1, 'RA005 grants +1 HP on first Living Bury by RA005 itself');

  sL4 = buryCard(sL4, 'P1', livingCard, 'FIELD', api, ra005Inst.instanceId);
  assert.equal(sL4.players.P1.hand.length, 2, 'L4 caps at 2 Living Bury draws per turn');
  assert.equal(sL4.players.P1.life, hpBefore + 1, 'RA005 +1 HP is once per turn');

  assert.equal(clearLivingStatus(livingCard).hasLiving, false);
});

test('Reanimators L2 non-Reanimator minion Living on draw & Turn 1 Start auto-discard', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 2, Kingdom: 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        deck: [{ ...cardById('KG030'), originalOwner: 'P1' }],
        hand: [{ ...cardById('RA020'), originalOwner: 'P1' }],
      },
    },
  };

  // Post-Mulligan GS (Auto) auto-discards 1 card from hand
  state = enqueueOrRunReanimatorsGsDiscard(state, catalog);
  assert.equal(state.players.P1.hand.length, 0);
  assert.equal(state.players.P1.discard.length, 1);

  // Drawing owned non-Reanimator minion at L2 grants Living
  state = drawCardsForPlayer(state, 'P1', 1, 'Test draw');
  assert.equal(state.players.P1.hand.length, 1);
  assert.equal(state.players.P1.hand[0].id, 'KG030');
  assert.equal(state.players.P1.hand[0].hasLiving, true, 'L2 grants Living to owned non-Reanimator minion');
});

test('Reanimators L3 opponent Bury theft + GA #17 owner return on deck entry', () => {
  const api = getEngineOpsApi();
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 3 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  const oppCard: CardDefinition = { ...cardById('KG030'), originalOwner: 'P2' };
  state = {
    ...state,
    players: {
      ...state.players,
      P2: { ...state.players.P2, deck: [oppCard] },
    },
  };

  // P1 (Reanimators L3) buries P2's card -> goes to P1's discard!
  state = buryCard(state, 'P1', oppCard, 'DECK', api);
  assert.equal(state.players.P1.discard.length, 1, 'L3 steals buried opponent card into P1 discard');
  assert.equal(state.players.P1.discard[0].originalOwner, 'P2');
  assert.equal(state.players.P2.discard.length, 0);

  // Returning stolen card to P1's deck must instead return it to P2's discard (GA #17 / RAR01 L3)!
  state = returnFromDiscard(state, 'P1', 'P1', 0, 'DECK_TOP', api);
  assert.equal(state.players.P1.deck.length, 0, 'Foreign card never enters P1 deck');
  assert.equal(state.players.P2.discard.length, 1, 'Foreign card returned to original owner discard');
  assert.equal(state.players.P2.discard[0].id, 'KG030');
});

test('Return + RA027 Necronomicon (Exh) intercept, Reanimate, and RA021 (Dis) activation', () => {
  const api = getEngineOpsApi();
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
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
        hand: [cardById('RA020'), cardById('RA020'), cardById('RA020')],
        discard: [cardById('RA021'), cardById('RA006')],
        deck: [cardById('RA020'), cardById('RA020')],
      },
    },
  };

  // Place RA027 Necronomicon on P1 Back #0
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('RA027'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);

  // Return RA006 (index 1 in discard) -> RA027 intercepts and exhausts self to put RA006 in Hand!
  state = returnFromDiscard(state, 'P1', 'P1', 1, 'DECK_TOP', api);
  assert.equal(state.players.P1.backSlots[0]?.exhausted, true, 'RA027 exhausted to intercept Return');
  assert.equal(state.players.P1.hand[state.players.P1.hand.length - 1].id, 'RA006', 'RA006 went to hand instead of deck');

  // Activate RA021 Restless Ghost S (Dis): Bury 2 + pay B1 to Reanimate self
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_DISCARD_ABILITY', player: 'P1', discardIndex: 0, abilityId: 'ra021-s-dis-reanimate' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  for (let i = 0; i < 10 && (state.pendingPrompt?.kind === 'CHOOSE_COST_CARDS' || state.replyChain.active); i++) {
    if (state.replyChain.active) {
      state = passBoth(state);
      continue;
    }
    if (state.pendingPrompt?.kind !== 'CHOOSE_COST_CARDS') break;
    const ids = state.pendingPrompt.candidates
      .slice(0, state.pendingPrompt.minTargets)
      .map((c) => c.id);
    state = dispatchMatchAction(
      state,
      {
        type: 'RESOLVE_EFFECT_PROMPT',
        player: 'P1',
        selectedTargetIds: ids,
      },
      catalog
    );
    assert.equal(state.lastError, null);
  }
  assert.equal(state.pendingPrompt, null);
  assert.equal(state.players.P1.frontSlots[0]?.card.id, 'RA021', 'RA021 Reanimated via (Dis)');
  assert.equal(state.players.P1.hand.length, 1, 'Paid 2 Bury for S (Dis) + 1 Bury for B1 cost from 4 cards');

  // Advance to Regroup (R): RA021 R (Auto) gains 1 ATK and loses 1 HP (0/5 -> 1/4)
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // S -> D
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // D -> G
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // G -> C
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // C -> R
  assert.equal(state.players.P1.frontSlots[0]?.currentAtk, 1);
  assert.equal(state.players.P1.frontSlots[0]?.currentHp, 4);
});

test('Reanimators card mechanics: RA012 self-bury, RA014 R Auto, RA016 spell immunity, RA026 battle reduction, RA028 Desecrated Grounds, RA030 Ominous Sign', () => {
  const api = getEngineOpsApi();

  // RA016 spell immunity & RA026 battle damage reduction (-1) & RA028 Desecrated Grounds (-1 battle ATK + damage Bury)
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'C',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        hand: [cardById('RA020')],
        deck: [cardById('RA020'), cardById('RA020')],
      },
      P2: {
        ...state.players.P2,
        hand: [cardById('KG030')],
      },
    },
  };

  // Place RA016 (3/1 spell immune) & RA026 (1/3 battle dmg -1) & RA028 Desecrated Grounds on P1; KG021 Knight (2/3) on P2
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('RA016'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('RA026'), row: 'front', slotIndex: 1, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('RA028'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG021'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  // Unexhaust P2 KG021 so it can attack
  state = dispatchMatchAction(
    state,
    { type: 'TOGGLE_EXHAUST', player: 'P2', row: 'front', slotIndex: 0 },
    catalog
  );

  // Verify RA016 is immune to Fireball (KG006)
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG006'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    const hasRA016 = state.pendingPrompt.candidates.some(
      (c) => c.ref.kind === 'BOARD_CARD' && c.ref.instanceId === state.players.P1.frontSlots[0]?.instanceId
    );
    assert.equal(hasRA016, false, 'RA016 Rune-Carved Cadaver cannot be targeted by spells');
    const skeletonCand = state.pendingPrompt.candidates.find(
      (c) => c.ref.kind === 'BOARD_CARD' && c.ref.instanceId === state.players.P1.frontSlots[1]?.instanceId
    );
    assert.ok(skeletonCand);
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [skeletonCand.id] },
      catalog
    );
  }
  let guard = 0;
  while (state.pendingPrompt?.kind === 'CHOOSE_TARGETS' && guard++ < 5) {
    const pick =
      state.pendingPrompt.minTargets === 0
        ? []
        : [state.pendingPrompt.candidates[0].id];
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: pick },
      catalog
    );
    assert.equal(state.lastError, null);
  }
  // Fireball dealt 2 non-battle damage to RA026 (3 -> 1 HP)
  assert.equal(state.players.P1.frontSlots[1]?.currentHp, 1);

  // P2 attacks RA026 with KG021 (base 2 ATK -> 1 ATK due to RA028 -> 0 DMG due to RA026 -1 battle DMG!)
  const knight = state.players.P2.frontSlots[0]!;
  const skeleton = state.players.P1.frontSlots[1]!;
  state = dispatchMatchAction(
    state,
    {
      type: 'DECLARE_ATTACK',
      player: 'P2',
      attackerInstanceId: knight.instanceId,
      targetPlayer: 'P1',
      targetInstanceId: skeleton.instanceId,
    },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P1.frontSlots[1]?.currentHp, 1, 'RA028 (-1 ATK) + RA026 (-1 battle DMG) reduced 2 ATK to 0 damage');

  // RA028 player damage trigger: P1 takes 1 damage -> must Bury 1 from hand
  const dmgRes = api.dealDamageToPlayer(state, 'P1', 1, 'Test ping', 'P2');
  state = dmgRes.state;
  assert.equal(state.players.P1.hand.length, 0, 'RA028 forced P1 to Bury 1 on taking damage');

  // RA012 Empathic Wanderer self-bury from hand offers mill up to 2
  state = buryCard(state, 'P1', { ...cardById('RA012'), originalOwner: 'P1' }, 'HAND', api);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION', 'RA012 self-bury prompts to bury up to 2 from deck');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(state.players.P1.deck.length, 0, 'RA012 buried top 2 of deck');
  assert.equal(state.pendingPrompt, null);
});

test('canPlayFromHand restrictions: RA001, RA002, RA010, RA011, RA013, RA014, RA016, RA019', () => {
  const noHandIds = ['RA001', 'RA010', 'RA013', 'RA014', 'RA016', 'RA019'];
  for (const id of noHandIds) {
    let state = createInitialMatchState(
      { ...createEmptyLoyalty(), Reanimators: 4 },
      { ...createEmptyLoyalty(), Kingdom: 4 },
      'MATCH'
    );
    const card = cardById(id);
    const row = card.region === 'Back' ? 'back' : 'front';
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
          hand: [card, cardById('RA020'), cardById('RA020')],
        },
      },
    };
    const res = dispatchMatchAction(
      state,
      { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row, slotIndex: 0 },
      catalog
    );
    assert.ok(res.lastError?.includes('cannot be played while in a hand'), `${id} blocked from hand`);
  }

  // RA002 Master Animator: blocked with <= 5 cards in hand, allowed with 6 cards
  let s2 = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  s2 = {
    ...s2,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...s2.players,
      P1: {
        ...s2.players.P1,
        hand: [cardById('RA002'), cardById('RA020'), cardById('RA020'), cardById('RA020'), cardById('RA020')],
      },
    },
  };
  const s2Fail = dispatchMatchAction(
    s2,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  assert.ok(s2Fail.lastError?.includes('5 or fewer'));

  s2 = {
    ...s2,
    players: {
      ...s2.players,
      P1: {
        ...s2.players.P1,
        hand: [...s2.players.P1.hand, cardById('RA020')],
      },
    },
  };
  const s2Pass = dispatchMatchAction(
    s2,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0, buryCostIndices: [1, 2] },
    catalog
  );
  assert.equal(s2Pass.lastError, null, 'RA002 allowed with 6 cards in hand');

  // RA011 Summoning Stone: blocked with >= 10 cards in discard, allowed with 9
  let s11 = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  s11 = {
    ...s11,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...s11.players,
      P1: {
        ...s11.players.P1,
        hand: [cardById('RA011')],
        discard: Array.from({ length: 10 }, () => cardById('RA020')),
      },
    },
  };
  const s11Fail = dispatchMatchAction(
    s11,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  assert.ok(s11Fail.lastError?.includes('10 or more'));

  s11 = {
    ...s11,
    players: {
      ...s11.players,
      P1: { ...s11.players.P1, discard: s11.players.P1.discard.slice(0, 9) },
    },
  };
  const s11Pass = dispatchMatchAction(
    s11,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  assert.equal(s11Pass.lastError, null, 'RA011 allowed with 9 cards in discard');
});

test('RA018 Altar of Desire: immune to destruction & 0-DUR causes controller to lose immediately', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('RA018'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P1.backSlots[0]?.currentDur, 2);

  // Immune to destroy card effects
  state = destroyBoardCard(state, 'P1', 'back', 0, 'P2', 'Destroy spell', {
    fromCardOrFactionEffect: true,
  });
  assert.equal(state.players.P1.backSlots[0]?.card.id, 'RA018', 'RA018 immune to destroy effects');

  // Tick DUR twice -> reaches 0 -> P1 loses immediately!
  state = tickDurationForPlayer(state, 'P1', catalog);
  assert.equal(state.stage, 'ACTIVE');
  assert.equal(state.players.P1.backSlots[0]?.currentDur, 1);

  state = tickDurationForPlayer(state, 'P1', catalog);
  assert.equal(state.stage, 'GAME_OVER');
  assert.equal(state.winner, 'P2', 'Controller loses when Altar of Desire DUR hits 0');
});

test('RA025 Embalmed King: alternate Bury cost & opponent discard Reanimate with overflow damage', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 2, Kingdom: 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const kg022 = cardById('KG022'); // Mage: LV4 (avgCost = 4), LR2, Front
  const kg001 = cardById('KG001'); // Firestorm: LV9 (avgCost = 9)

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
        hand: [
          kg022,
          cardById('RA020'),
          cardById('RA020'),
          cardById('RA020'),
          cardById('RA020'),
        ],
      },
      P2: {
        ...state.players.P2,
        discard: [{ ...kg001, originalOwner: 'P2' }],
      },
    },
  };

  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('RA025'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);

  // Check alternate Bury cost for KG022 (LV4 -> Bury 4)
  const altCost = getEffectivePlayCost(state, state.players.P1, kg022, { useAlternateCost: true });
  assert.equal(altCost.reanimatorBury, computeCardAverageCost(kg022, 2));
  assert.equal(altCost.reanimatorBury, 4);

  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_FROM_HAND',
      player: 'P1',
      handIndex: 0,
      row: 'front',
      slotIndex: 1,
      useAlternateCost: true,
      buryCostIndices: [1, 2, 3, 4],
    },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.players.P1.frontSlots[1]?.card.id, 'KG022');
  assert.equal(state.players.P1.discard.length, 4, 'Paid Bury 4 alternate cost for KG022');

  // Advance to End (E) and activate Embalmed King E (Use) to Reanimate P2's KG001 (avgCost 9)
  // Embalmed King has 3 HP -> takes 9 DMG (dies), controller takes 9 - 3 = 6 excess DMG!
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // G -> C
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // C -> R
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // R -> E

  const king = state.players.P1.frontSlots[0]!;
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: king.instanceId, abilityId: 'ra025-e-steal-reanimate' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  // KG001 is the only card in P2 discard so RA_REANIMATE_FILTER / RA_EMBALMED_KING_E_USE resolves or prompts
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [state.pendingPrompt.candidates[0].id] },
      catalog
    );
  }
  while (state.replyChain.active) {
    state = passBoth(state);
  }
  // KG001 onPlay Firestorm prompt? KG001 has no onPlay, only abilities
  assert.equal(state.players.P1.backSlots[0]?.card.id, 'KG001', 'Reanimated opponent KG001 onto P1 Back');
  assert.equal(state.players.P1.backSlots[0]?.owner, 'P2', 'True owner preserved (GA #7)');
  assert.equal(state.players.P1.frontSlots[0], null, 'Embalmed King destroyed by 9 DMG');
  assert.equal(state.players.P1.life, 4, 'Controller took 6 excess damage (10 -> 4 HP)');
});

test('M0.1 Reanimators hooks: RA009 onAnyCardDestroyed, RA015 onCardDiscarded, RA029 banish-return on destroy, RA012 onDirectAttackBegins', () => {
  const api = getEngineOpsApi();

  // 1. RA009 Soul Arena onAnyCardDestroyed (first minion destroyed each turn -> top of owner deck)
  let s9 = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  s9 = {
    ...s9,
    players: {
      ...s9.players,
      P2: { ...s9.players.P2, deck: [cardById('KG027')] },
    },
  };
  s9 = dispatchMatchAction(
    s9,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('RA009'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  s9 = passBoth(s9);
  s9 = dispatchMatchAction(
    s9,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG030'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  s9 = passBoth(s9);
  s9 = dispatchMatchAction(
    s9,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG021'), row: 'front', slotIndex: 1, bypassCostChecks: true },
    catalog
  );
  s9 = passBoth(s9);

  // 1st minion destroyed (by SYSTEM) -> RA009 returns KG030 to top of P2's deck
  s9 = destroyBoardCard(s9, 'P2', 'front', 0, 'SYSTEM', 'Test kill #1');
  assert.equal(s9.players.P2.discard.length, 0, 'KG030 moved out of discard by RA009');
  assert.equal(s9.players.P2.deck[0]?.id, 'KG030', 'KG030 returned to top of owner deck');

  // 2nd minion destroyed on same turn -> stays in discard
  s9 = destroyBoardCard(s9, 'P2', 'front', 1, 'SYSTEM', 'Test kill #2');
  assert.equal(s9.players.P2.discard.length, 1, '2nd destroyed minion stays in discard');
  assert.equal(s9.players.P2.discard[0]?.id, 'KG021');

  // 2. RA015 Cursed Ritualist onCardDiscarded shares OPT with Bury-from-hand
  let s15 = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  s15 = {
    ...s15,
    players: {
      ...s15.players,
      P1: {
        ...s15.players.P1,
        deck: [cardById('RA020'), cardById('RA020')],
      },
    },
  };
  s15 = dispatchMatchAction(
    s15,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('RA015'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  s15 = passBoth(s15);
  s15 = sendCardToDiscard(s15, 'P1', cardById('RA020'), { fromHand: true });
  assert.equal(s15.players.P1.hand.length, 1, 'RA015 drew 1 when discarding from hand');
  s15 = buryCard(s15, 'P1', { ...cardById('RA020'), originalOwner: 'P1' }, 'HAND', api);
  assert.equal(s15.players.P1.hand.length, 1, 'RA015 shared OPT blocks 2nd draw on Bury-from-hand');

  // 3. RA029 Final Resting Place returns banished card to owner hand on destroy without duplicate replay
  let s29 = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  s29 = dispatchMatchAction(
    s29,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG030'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  s29 = passBoth(s29);
  s29 = dispatchMatchAction(
    s29,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('RA029'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  s29 = passBoth(s29);
  assert.equal(s29.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const targetCand = s29.pendingPrompt.candidates.find((c) => c.ref.kind === 'BOARD_CARD');
  assert.ok(targetCand);
  s29 = dispatchMatchAction(
    s29,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [targetCand.id] },
    catalog
  );
  assert.equal(s29.players.P2.frontSlots[0], null, 'KG030 banished under RA029');
  assert.equal(s29.players.P1.backSlots[0]?.banishedUnder.length, 1);

  s29 = destroyBoardCard(s29, 'P1', 'back', 0, 'P2', 'Test destroy RA029');
  assert.equal(s29.players.P2.frontSlots[0], null, 'No duplicate replay to field');
  assert.equal(s29.players.P2.orphans.length, 0, 'No duplicate orphan');
  assert.equal(s29.players.P2.hand.length, 1, 'Banished card returned to owner hand');
  assert.equal(s29.players.P2.hand[0].id, 'KG030');

  // 4. RA012 Empathic Wanderer onDirectAttackBegins buries 1 from top of both decks
  let s12 = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  s12 = {
    ...s12,
    stage: 'ACTIVE',
    turnNumber: 2,
    phase: 'C',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...s12.players,
      P1: { ...s12.players.P1, deck: [cardById('RA020'), cardById('RA020')] },
      P2: { ...s12.players.P2, deck: [cardById('KG030'), cardById('KG027')] },
    },
  };
  s12 = dispatchMatchAction(
    s12,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('RA012'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  s12 = passBoth(s12);
  s12 = dispatchMatchAction(
    s12,
    { type: 'TOGGLE_EXHAUST', player: 'P1', row: 'front', slotIndex: 0 },
    catalog
  );
  const wanderer = s12.players.P1.frontSlots[0]!;
  s12 = dispatchMatchAction(
    s12,
    {
      type: 'DECLARE_ATTACK',
      player: 'P1',
      attackerInstanceId: wanderer.instanceId,
      targetPlayer: 'P2',
      targetInstanceId: null,
    },
    catalog
  );
  s12 = passBoth(s12);
  assert.equal(s12.players.P1.deck.length, 1, 'RA012 direct attack buried 1 from P1 deck');
  assert.equal(s12.players.P2.deck.length, 1, 'RA012 direct attack buried 1 from P2 deck');
  assert.equal(s12.players.P2.life, 9, 'RA012 dealt 1 direct battle damage');
});

test('Reanimators Playtest Decks (RA L4 Flagship & Zal-Core RA2 Swarm) sim pass: randomBot & heuristicBot', () => {
  const fullRa = playtestDecks.find(
    (d) => d.id === 'playtest-ra-l4-summoning-stone-cadaver-foundation-blitz'
  )!;
  const zalRa = playtestDecks.find(
    (d) => d.id === 'playtest-zal-core-ra2-undying-living-zal-swarm'
  )!;
  const evenKg = playtestDecks.find((d) => d.id === 'playtest-even-kingdom')!;
  const kingdomStarter = starterDecks.find((d) => d.id === 'starter-kingdom-l4')!;
  assert.ok(fullRa && zalRa && evenKg && kingdomStarter);

  for (const [label, p1Deck, p2Deck] of [
    ['RA L4 Flagship vs Even Kingdom', fullRa, evenKg],
    ['Zal-Core RA2 Swarm vs Kingdom L4', zalRa, kingdomStarter],
  ] as const) {
    const fuzzReport = runBatchSimulation({
      p1Deck,
      p2Deck,
      p1Bot: randomBot,
      p2Bot: randomBot,
      cardCatalog: catalog,
      games: 16,
      baseSeed: 66100,
      maxTurns: 25,
      maxActions: 800,
      checkInvariants: true,
    });
    assert.equal(fuzzReport.terminationCounts.STUCK, 0, `${label} randomBot STUCK`);
    assert.equal(fuzzReport.terminationCounts.ENGINE_ERROR, 0, `${label} randomBot ENGINE_ERROR`);
    assert.equal(fuzzReport.terminationCounts.INVARIANT_VIOLATION, 0, `${label} randomBot INVARIANT_VIOLATION`);

    const heurReport = runBatchSimulation({
      p1Deck,
      p2Deck,
      p1Bot: heuristicBot,
      p2Bot: heuristicBot,
      cardCatalog: catalog,
      games: 16,
      baseSeed: 66200,
      maxTurns: 30,
      maxActions: 1200,
      checkInvariants: true,
    });
    assert.equal(heurReport.terminationCounts.STUCK, 0, `${label} heuristicBot STUCK`);
    assert.equal(heurReport.terminationCounts.ENGINE_ERROR, 0, `${label} heuristicBot ENGINE_ERROR`);
    assert.equal(heurReport.terminationCounts.INVARIANT_VIOLATION, 0, `${label} heuristicBot INVARIANT_VIOLATION`);
  }
});

test('Regression: RA018 Altar of Desire must be immune to banish card effects (e.g., CN051 Purge)', () => {
  const raL3 = { ...createEmptyLoyalty(), Reanimators: 3 };
  const cnL2 = { ...createEmptyLoyalty(), Chronites: 2 };
  let state = createInitialMatchState(raL3, cnL2, 'MATCH');
  const altar = makeBoardInstance('altar-reg', { ...cardById('RA018'), originalOwner: 'P1' }, 'P1', 'back', 0, false);
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        backSlots: [altar, null, null, null, null],
      },
      P2: {
        ...state.players.P2,
        hand: [
          { ...cardById('CN051'), originalOwner: 'P2' },
          { ...cardById('KG001'), originalOwner: 'P2' },
          { ...cardById('KG001'), originalOwner: 'P2' },
        ],
      },
    },
  };

  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'back', slotIndex: 0, discardCostIndices: [1, 2] },
    catalog
  );
  while (state.replyChain.active) {
    state = dispatchMatchAction(state, { type: 'PASS_PRIORITY', player: state.priorityPlayer }, catalog);
  }

  const altarTargetableByBanish =
    state.pendingPrompt?.kind === 'CHOOSE_TARGETS' &&
    state.pendingPrompt.candidates.some((c) => c.id === 'board:altar-reg');
  assert.equal(
    altarTargetableByBanish,
    false,
    'RA018 Altar of Desire states it is immune to destruction and banish card effects'
  );
});

test('RA_REANIMATE_FILTER executes trailing remainingOps exactly once when candidates.length === 1', () => {
  const raL3 = { ...createEmptyLoyalty(), Reanimators: 3 };
  const kgL4 = { ...createEmptyLoyalty(), Kingdom: 4 };
  const necronomicon = cardById('RA027');

  // Case 1: free: true single candidate -> synchronous placement, no prompt -> DRAW_CARDS(1) runs once
  let sFree = createInitialMatchState(raL3, kgL4, 'MATCH');
  sFree = {
    ...sFree,
    stage: 'ACTIVE',
    phase: 'S',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...sFree.players,
      P1: {
        ...sFree.players.P1,
        deck: [cardById('RA020'), cardById('RA020'), cardById('RA020')],
        hand: [],
        discard: [{ ...cardById('RA010'), originalOwner: 'P1' }],
      },
    },
  };
  sFree = runEffectOps(
    sFree,
    [
      {
        op: 'FACTION_CUSTOM',
        handlerId: 'RA_REANIMATE_FILTER',
        label: 'Reanimate <=3/<=1 Free',
        payload: { filter: 'MINION', maxAtk: 3, maxHp: 1, free: true },
      },
      { op: 'DRAW_CARDS', count: 1, target: 'actor' },
    ],
    { actor: 'P1', sourceCard: necronomicon, sourceInstanceId: null },
    catalog
  );
  while (sFree.replyChain.active) {
    sFree = passBoth(sFree);
  }
  assert.equal(sFree.pendingPrompt, null);
  assert.equal(sFree.players.P1.frontSlots[0]?.card.id, 'RA010');
  assert.equal(sFree.players.P1.hand.length, 1, 'Trailing DRAW_CARDS(1) must execute exactly once (free)');

  // Case 2: non-free single candidate with exact B1 cost (1 card in hand, auto-paid without prompt) -> DRAW_CARDS(1) runs once
  let sAutoPaid = createInitialMatchState(raL3, kgL4, 'MATCH');
  sAutoPaid = {
    ...sAutoPaid,
    stage: 'ACTIVE',
    phase: 'S',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...sAutoPaid.players,
      P1: {
        ...sAutoPaid.players.P1,
        deck: [cardById('RA020'), cardById('RA020'), cardById('RA020')],
        hand: [cardById('RA020')],
        discard: [{ ...cardById('RA010'), originalOwner: 'P1' }],
      },
    },
  };
  sAutoPaid = runEffectOps(
    sAutoPaid,
    [
      {
        op: 'FACTION_CUSTOM',
        handlerId: 'RA_REANIMATE_FILTER',
        label: 'Reanimate <=3/<=1',
        payload: { filter: 'MINION', maxAtk: 3, maxHp: 1 },
      },
      { op: 'DRAW_CARDS', count: 1, target: 'actor' },
    ],
    { actor: 'P1', sourceCard: necronomicon, sourceInstanceId: null },
    catalog
  );
  while (sAutoPaid.replyChain.active) {
    sAutoPaid = passBoth(sAutoPaid);
  }
  assert.equal(sAutoPaid.pendingPrompt, null);
  assert.equal(sAutoPaid.players.P1.frontSlots[0]?.card.id, 'RA010');
  assert.equal(sAutoPaid.players.P1.hand.length, 1, 'Trailing DRAW_CARDS(1) must execute exactly once (auto-paid cost)');

  // Case 3: non-free single candidate with 2 cards in hand -> opens Reply Window, then CHOOSE_COST_CARDS prompt, then runs DRAW_CARDS(1) once
  let sPrompted = createInitialMatchState(raL3, kgL4, 'MATCH');
  sPrompted = {
    ...sPrompted,
    stage: 'ACTIVE',
    phase: 'S',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...sPrompted.players,
      P1: {
        ...sPrompted.players.P1,
        deck: [cardById('RA020'), cardById('RA020'), cardById('RA020')],
        hand: [cardById('RA020'), cardById('RA020')],
        discard: [{ ...cardById('RA010'), originalOwner: 'P1' }],
      },
    },
  };
  sPrompted = runEffectOps(
    sPrompted,
    [
      {
        op: 'FACTION_CUSTOM',
        handlerId: 'RA_REANIMATE_FILTER',
        label: 'Reanimate <=3/<=1',
        payload: { filter: 'MINION', maxAtk: 3, maxHp: 1 },
      },
      { op: 'DRAW_CARDS', count: 1, target: 'actor' },
    ],
    { actor: 'P1', sourceCard: necronomicon, sourceInstanceId: null },
    catalog
  );
  while (sPrompted.replyChain.active) {
    sPrompted = passBoth(sPrompted);
  }
  assert.equal(sPrompted.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  const firstChoice = sPrompted.pendingPrompt!.candidates[0].id;
  sPrompted = dispatchMatchAction(
    sPrompted,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [firstChoice] },
    catalog
  );
  assert.equal(sPrompted.pendingPrompt, null);
  assert.equal(sPrompted.players.P1.frontSlots[0]?.card.id, 'RA010');
  assert.equal(sPrompted.players.P1.hand.length, 2, '1 remaining hand card + 1 drawn card (not 0 or 2 drawn)');
});

test('Regression: RA002 Master Animator R (Use) requires 2 OTHER cards and cannot return itself', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  state = { ...state, phase: 'R', activePlayer: 'P1', priorityPlayer: 'P1' };
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('RA002'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  if (state.pendingPrompt) {
    state = dispatchMatchAction(state, { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [] }, catalog);
  }
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('RA020'), row: 'front', slotIndex: 1, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);

  const animatorId = state.players.P1.frontSlots[0]!.instanceId;
  // With only RA002 + 1 other card on field, R (Use) must fail preValidate
  const blocked = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: animatorId, abilityId: 'ra002-r-animator' },
    catalog
  );
  assert.ok(blocked.lastError?.includes('2 other'), 'RA002 cannot count itself toward its 2-card bounce cost');

  // Add a 2nd other card on field + a discard target -> succeeds and excludes RA002 from bounce candidates
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('KG030'), row: 'front', slotIndex: 2, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        discard: [{ ...cardById('RA010'), originalOwner: 'P1' }],
      },
    },
  };

  let okState = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: animatorId, abilityId: 'ra002-r-animator' },
    catalog
  );
  assert.equal(okState.lastError, null, 'RA002 R (Use) succeeds with 2 other cards');
  okState = passBoth(okState);
  assert.equal(okState.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const candidateIds = okState.pendingPrompt!.candidates.map((c) => c.id);
  assert.ok(!candidateIds.includes(`board:${animatorId}`), 'RA002 must not appear as a bounce candidate for itself');
  assert.equal(candidateIds.length, 2, 'Only the 2 other cards are eligible bounce candidates');
});

test('Regression: RAR01 L2 Turn 1 Start prompts discard choice when hand > 1 & RA011 blocks Reanimate at >=10 discard', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        hand: [cardById('RA020'), cardById('RA008')],
        discard: Array.from({ length: 10 }, () => cardById('RA020')),
      },
    },
  };
  // RA011 Summoning Stone cannot be Reanimated when discard >= 10
  const check11 = canReanimateCard(state, 'P1', cardById('RA011'));
  assert.equal(check11.legal, false, 'RA011 cannot be Reanimated with 10+ cards in Discard');

  // RAR01 L2 GS (Auto) with 2 cards in hand prompts choice instead of silently discarding last card
  const t1 = enqueueOrRunReanimatorsGsDiscard(state, catalog);
  assert.equal(t1.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'Reanimators L2 GS (Auto) prompts player to choose which card to discard');
  assert.equal(t1.pendingPrompt?.player, 'P1');
  const afterPick = dispatchMatchAction(
    t1,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [t1.pendingPrompt!.candidates[0].id] },
    catalog
  );
  assert.equal(afterPick.players.P1.hand.length, 1);
  assert.equal(afterPick.players.P1.hand[0].id, 'RA008', 'Kept the card the player chose not to discard');
});

test('Regression: Reanimators starts with 7 cards (non-Zal) then discards 1 at Start of Turn 1; Zal+L4 draws 6 via ZLR01 then discards 1', () => {
  const fullReanim = playtestDecks.find(
    (d) => d.id === 'playtest-ra-l4-summoning-stone-cadaver-foundation-blitz'
  );
  assert.ok(fullReanim, 'RA L4 playtest deck exists');
  const ra4WithZal = {
    ...fullReanim,
    id: 'test-ra4-zal',
    name: 'Test RA4 + Zal',
    usesZal: true,
    cardIds: [...fullReanim.cardIds.slice(0, 36), 'ZL022', 'ZL022', 'ZL004', 'ZL004'],
  };
  assert.equal(fullReanim.usesZal, false, 'Pure RA L4 does not use Zal');
  assert.equal(ra4WithZal.usesZal, true, 'RA4 + Zal test deck uses Zal');

  let state = createInitialMatchState(fullReanim.loyalty, ra4WithZal.loyalty, 'MATCH');
  state = dispatchMatchAction(
    state,
    {
      type: 'START_MATCH',
      p1Deck: fullReanim,
      p2Deck: ra4WithZal,
      firstPlayer: 'P1',
      seed: 12345,
    },
    catalog
  );
  assert.equal(state.stage, 'MULLIGAN');
  assert.equal(state.players.P1.hand.length, 7, 'Pure Reanimators L4 starts with full 7-card opening hand');
  assert.equal(state.players.P2.hand.length, 6, 'Reanimators L4 + Zal starts with 6 cards due to ZLR01');

  // Both players keep opening hands -> GS (Auto) prompts RAR01 L2 discard for P1 then P2 before Turn 1 Start!
  state = dispatchMatchAction(state, { type: 'SUBMIT_MULLIGAN', player: 'P1', handIndices: [] }, catalog);
  state = dispatchMatchAction(state, { type: 'SUBMIT_MULLIGAN', player: 'P2', handIndices: [] }, catalog);
  assert.equal(state.stage, 'GS_USE');
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'P1 GS (Auto) prompts RAR01 L2 post-mulligan discard');
  assert.equal(state.pendingPrompt?.player, 'P1');
  assert.equal(state.players.P1.hand.length, 7, 'P1 still has 7 cards before resolving GS discard');

  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [state.pendingPrompt!.candidates[0].id] },
    catalog
  );
  assert.equal(state.players.P1.hand.length, 6, 'P1 discarded 1 during GS (7 -> 6) with no Living draw');
  assert.equal(state.players.P1.discard.length, 1);

  // Immediately prompts P2's GS (Auto) discard next before Turn 1 Start begins!
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'P2 GS (Auto) prompts RAR01 L2 post-mulligan discard');
  assert.equal(state.pendingPrompt?.player, 'P2');
  assert.equal(state.players.P2.hand.length, 6);
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [state.pendingPrompt!.candidates[0].id] },
    catalog
  );
  assert.equal(state.pendingPrompt, null);
  assert.equal(state.players.P2.hand.length, 5, 'P2 (Zal+L4) discarded 1 during GS (6 -> 5)');
  assert.equal(state.stage, 'ACTIVE');
  assert.equal(state.turnNumber, 1);
  assert.equal(state.activePlayer, 'P1');
  assert.equal(state.phase, 'S');

  // Advance P1 Turn 1 through End -> P2 Turn 1 Start does NOT re-discard
  while (state.activePlayer === 'P1') {
    if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
      state = dispatchMatchAction(
        state,
        { type: 'RESOLVE_EFFECT_PROMPT', player: state.pendingPrompt.player, selectedTargetIds: [state.pendingPrompt.candidates[0].id] },
        catalog
      );
    } else {
      state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
    }
  }
  assert.equal(state.activePlayer, 'P2');
  assert.equal(state.turnNumber, 1);
  assert.equal(state.phase, 'S');
  assert.equal(state.players.P2.hand.length, 5, 'P2 does not discard a second time at Turn 1 Start');

  // Advance to P1 Turn 2 Start -> RAR01 Turn 1 discard must NOT trigger again
  while (state.activePlayer === 'P2') {
    if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
      state = dispatchMatchAction(
        state,
        { type: 'RESOLVE_EFFECT_PROMPT', player: state.pendingPrompt.player, selectedTargetIds: [state.pendingPrompt.candidates[0].id] },
        catalog
      );
    } else {
      state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
    }
  }
  assert.equal(state.activePlayer, 'P1');
  assert.equal(state.turnNumber, 2);
  assert.equal(state.pendingPrompt, null, 'RAR01 L2 Turn 1 discard does not trigger again on Turn 2');
});

test('Regression: RA002 Master Animator free-Reanimating ZL001 Experiment: Mirror opens Unique conflict prompt (never silently destroys Master Animator)', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  // Hand has 6 cards so RA002 (requires >5 cards in hand) is legal; 2 cards for B2 cost, 2 for RA002 (Play) Bury 2, plus 1 leftover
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
        usesZal: true,
        hand: [
          { ...cardById('RA002'), originalOwner: 'P1' },
          { ...cardById('RA020'), originalOwner: 'P1' },
          { ...cardById('RA020'), originalOwner: 'P1' },
          { ...cardById('RA020'), originalOwner: 'P1' },
          { ...cardById('RA020'), originalOwner: 'P1' },
          { ...cardById('RA020'), originalOwner: 'P1' },
        ],
        discard: [
          { ...cardById('ZL001'), originalOwner: 'P1' }, // Experiment: Mirror (1 HP, Unique All, matchesAllNames)
          { ...cardById('RA008'), originalOwner: 'P1' }, // 1 HP non-Unique minion to verify batch queue continues
        ],
      },
    },
  };

  // Play RA002 Master Animator (B2 cost -> bury indices 1 & 2)
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_FROM_HAND',
      player: 'P1',
      handIndex: 0,
      row: 'front',
      slotIndex: 0,
      buryCostIndices: [1, 2],
    },
    catalog
  );
  assert.equal(state.lastError, null, 'Playing Master Animator succeeds');
  state = passBoth(state);

  // RA002 (Play) optional prompt: choose Option 0 (Bury 2 -> Reanimate up to 3 1-HP free)
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  // Choose 2 cards from hand to Bury (3 cards left in hand)
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  state = dispatchMatchAction(
    state,
    {
      type: 'RESOLVE_EFFECT_PROMPT',
      player: 'P1',
      selectedTargetIds: [
        state.pendingPrompt!.candidates[0].id,
        state.pendingPrompt!.candidates[1].id,
      ],
    },
    catalog
  );

  // Now pick ZL001 Experiment: Mirror AND RA008 from Discard
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const mirrorCand = state.pendingPrompt!.candidates.find((c) => c.label.includes('Experiment: Mirror'));
  const secondCand = state.pendingPrompt!.candidates.find((c) => c.label.includes(cardById('RA008').name));
  assert.ok(mirrorCand && secondCand, 'Both Experiment: Mirror and RA008 are eligible 1-HP Reanimate candidates');

  let uniquePromptState = dispatchMatchAction(
    state,
    {
      type: 'RESOLVE_EFFECT_PROMPT',
      player: 'P1',
      selectedTargetIds: [mirrorCand.id, secondCand.id],
    },
    catalog
  );
  while (uniquePromptState.replyChain.active) {
    uniquePromptState = passBoth(uniquePromptState);
  }

  // CRITICAL: Master Animator MUST still be alive on the field, and standard Unique prompt must be open!
  assert.ok(
    uniquePromptState.players.P1.frontSlots.some((s) => s?.card.id === 'RA002'),
    'Master Animator must NOT be silently destroyed when Experiment: Mirror enters via free Reanimate'
  );
  assert.equal(uniquePromptState.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Standard Unique conflict prompt opened');
  assert.match(uniquePromptState.pendingPrompt!.title, /Experiment: Mirror vs Master Animator/);
  assert.match(uniquePromptState.pendingPrompt!.description, /Master Animator/);
  assert.match(uniquePromptState.pendingPrompt!.options[0].label, /Destroy existing Master Animator/);
  assert.match(uniquePromptState.pendingPrompt!.options[1].label, /keep Master Animator/);

  // Branch A: Choose Option 1 (keep Master Animator, destroy incoming Experiment: Mirror)
  let keptMa = dispatchMatchAction(
    uniquePromptState,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );
  while (keptMa.replyChain.active) {
    keptMa = passBoth(keptMa);
  }
  assert.ok(
    keptMa.players.P1.frontSlots.some((s) => s?.card.id === 'RA002'),
    'Master Animator remained on the field'
  );
  assert.ok(
    !keptMa.players.P1.frontSlots.some((s) => s?.card.id === 'ZL001'),
    'Experiment: Mirror did not enter the field'
  );
  assert.ok(
    keptMa.players.P1.discard.some((c) => c.id === 'ZL001'),
    'Experiment: Mirror went to Discard'
  );
  assert.ok(
    keptMa.players.P1.frontSlots.some((s) => s?.card.id === 'RA008'),
    'Second queued 1-HP card (RA008) still Reanimated cleanly from resolutionQueue'
  );

  // Branch B: Choose Option 0 (destroy Master Animator, Reanimate Experiment: Mirror)
  let keptMirror = dispatchMatchAction(
    uniquePromptState,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  while (keptMirror.replyChain.active) {
    keptMirror = passBoth(keptMirror);
  }
  assert.ok(
    !keptMirror.players.P1.frontSlots.some((s) => s?.card.id === 'RA002'),
    'Master Animator was destroyed per player choice'
  );
  assert.ok(
    keptMirror.players.P1.discard.some((c) => c.id === 'RA002'),
    'Master Animator went to Discard'
  );
  assert.ok(
    keptMirror.players.P1.frontSlots.some((s) => s?.card.id === 'ZL001'),
    'Experiment: Mirror entered the field'
  );
});

test('Regression: Playing ZL001 Experiment: Mirror from hand with multiple Unique cards on field prompts and names all conflicts', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const ma = makeBoardInstance('ma-1', { ...cardById('RA002'), originalOwner: 'P1' }, 'P1', 'front', 0, false);
  const uniqBldg = makeBoardInstance('uniq-bldg-1', { ...cardById('RA028'), originalOwner: 'P1' }, 'P1', 'back', 0, false);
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
        usesZal: true,
        frontSlots: [ma, null, null, null, null],
        backSlots: [uniqBldg, null, null, null, null],
        hand: [
          { ...cardById('ZL001'), originalOwner: 'P1' },
          { ...cardById('RA020'), originalOwner: 'P1' },
          { ...cardById('RA020'), originalOwner: 'P1' },
        ],
      },
    },
  };

  // Play ZL001 (cost T+1 = 2 discards for 1 declared faction)
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_FROM_HAND',
      player: 'P1',
      handIndex: 0,
      row: 'front',
      slotIndex: 1,
      discardCostIndices: [1, 2],
    },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);

  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION');
  assert.match(state.pendingPrompt!.description, /Master Animator/);
  assert.match(state.pendingPrompt!.description, new RegExp(cardById('RA028').name));

  // Option 0 destroys BOTH Unique cards so Experiment: Mirror stays cleanly
  const afterReplace = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.ok(!afterReplace.players.P1.frontSlots.some((s) => s?.instanceId === 'ma-1'));
  assert.ok(!afterReplace.players.P1.backSlots.some((s) => s?.instanceId === 'uniq-bldg-1'));
  assert.ok(afterReplace.players.P1.frontSlots.some((s) => s?.card.id === 'ZL001'));
});
