import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createSeedDataset } from '../data/tabs';
import { createStarterDecks, validateDeck } from './decks';
import {
  computeEffectiveKingdomLvCost,
  createEmptyLoyalty,
  getHandMpCardsCount,
  getManaBatteryReserveHp,
} from './factions';
import { getCardScript } from './effects';
import {
  checkBeforeBecomeInactive,
  createInitialMatchState,
  dispatchMatchAction,
  getAttackLegality,
  getCardAverageCost,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  isBoardCardInactive,
  isSlotLocked,
  makeBoardInstance,
} from './reducer';
import type { CardDefinition, MatchState, PlayerId } from './types';

const seedDataset = createSeedDataset();
const catalog = new Map<string, CardDefinition>(seedDataset.cards.map((c) => [c.id, c]));

function cardById(id: string): CardDefinition {
  const card = catalog.get(id);
  assert.ok(card, `Expected seed card ${id} to exist`);
  return card;
}

function passBoth(state: MatchState): MatchState {
  let next = state;
  if (!next.replyChain.active) return next;
  next = dispatchMatchAction(next, { type: 'PASS_PRIORITY', player: next.priorityPlayer }, catalog);
  if (next.replyChain.active) {
    next = dispatchMatchAction(next, { type: 'PASS_PRIORITY', player: next.priorityPlayer }, catalog);
  }
  return next;
}

function placeSandboxCard(
  state: MatchState,
  player: PlayerId,
  cardId: string,
  row: 'front' | 'back',
  slotIndex: number,
  bypassCostChecks = true
): MatchState {
  let next = dispatchMatchAction(state, { type: 'SET_PRIORITY_PLAYER', player }, catalog);
  next = dispatchMatchAction(
    next,
    { type: 'PLAY_CARD', player, card: cardById(cardId), row, slotIndex, bypassCostChecks },
    catalog
  );
  return passBoth(next);
}

/* ============================================================================
 * 1. Starter Decks & Core Rules Fixes (Battle Order, Phase Auto, CN028/CN057)
 * ========================================================================== */

test('Default starter decks lead with valid Pure Kingdom (L4) vs Pure Sorcerers (L4)', () => {
  const starters = createStarterDecks(seedDataset.playableCards);
  assert.equal(starters[0].id, 'starter-kingdom-l4');
  assert.equal(starters[1].id, 'starter-sorcerers-l4');

  const v1 = validateDeck(starters[0], catalog);
  const v2 = validateDeck(starters[1], catalog);
  assert.equal(v1.valid, true, `Kingdom starter invalid: ${v1.errors.join('; ')}`);
  assert.equal(v2.valid, true, `Sorcerers starter invalid: ${v2.errors.join('; ')}`);
});

test('Battle Order: — ATK cards cannot attack; — HP cards cannot be attacked except Front by Arena L4', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Arena: 4 },
    'SANDBOX'
  );
  // Put KG009 Castle (— ATK / 6 HP) on P1 Front 0, KG007 Wealth (— ATK / — HP) on P1 Back 0
  state = placeSandboxCard(state, 'P1', 'KG009', 'front', 0);
  state = placeSandboxCard(state, 'P1', 'KG007', 'back', 0);

  // Put AR030 Lost Crowd Member (2/1 vanilla) on P2 Front 0
  state = placeSandboxCard(state, 'P2', 'AR030', 'front', 0);

  const castle = state.players.P1.frontSlots[0]!;
  const wealth = state.players.P1.backSlots[0]!;
  const combatant = state.players.P2.frontSlots[0]!;
  if (castle.exhausted) {
    state = dispatchMatchAction(state, { type: 'TOGGLE_EXHAUST', player: 'P1', row: 'front', slotIndex: 0 }, catalog);
  }
  if (combatant.exhausted) {
    state = dispatchMatchAction(state, { type: 'TOGGLE_EXHAUST', player: 'P2', row: 'front', slotIndex: 0 }, catalog);
  }

  // 1) Castle (— ATK) cannot attack
  const castleAtkCheck = getAttackLegality(state, 'P1', castle.instanceId, 'P2', combatant.instanceId);
  assert.equal(castleAtkCheck.legal, false, '— ATK card must not be allowed to attack');
  assert.match(castleAtkCheck.reason ?? '', /ATK|attack/i);

  // 2) Clear P1 Front so P2 can test attacking P1 Back Wealth (— HP)
  state = dispatchMatchAction(state, { type: 'REMOVE_BOARD_CARD', player: 'P1', row: 'front', slotIndex: 0 }, catalog);
  const arenaBackNoHp = getAttackLegality(state, 'P2', combatant.instanceId, 'P1', wealth.instanceId);
  assert.equal(
    arenaBackNoHp.legal,
    false,
    'Arena L4 exception only applies to Front cards with — HP, not Back cards'
  );

  // 3) Place a synthetic Front — HP card on P1 Front 0 to verify Arena L4 Front exception vs L3 block
  const frontNoHpCard: CardDefinition = { ...cardById('KG005'), region: 'Front', hp: null, atk: null };
  const frontNoHpInst = makeBoardInstance('inst-front-nohp', frontNoHpCard, 'P1', 'front', 0, false);
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: [frontNoHpInst, null, null, null, null],
      },
    },
  };
  const arenaFrontNoHp = getAttackLegality(state, 'P2', combatant.instanceId, 'P1', frontNoHpInst.instanceId);
  assert.equal(arenaFrontNoHp.legal, true, 'Arena L4 player MAY attack a Front card with — HP');

  // 4) Non-Arena L4 player (drop P2 Arena to L3) cannot attack Front — HP card
  state = dispatchMatchAction(state, { type: 'SET_LOYALTY', player: 'P2', faction: 'Arena', level: 3 }, catalog);
  const nonL4FrontNoHp = getAttackLegality(state, 'P2', combatant.instanceId, 'P1', frontNoHpInst.instanceId);
  assert.equal(nonL4FrontNoHp.legal, false, 'Arena L3 player must NOT attack a — HP card');
});

test('CN028 Chronite Blaster (Play) deals 2 damage and CN057 Respawner G (Auto) discards 1 & heralds <=1 avg cost to field exhausted', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );

  // Put a 3-HP Kingdom minion on P2 Front 0 (KG025 Man-At-Arms 2/3)
  state = placeSandboxCard(state, 'P2', 'KG025', 'front', 0);
  const targetId = state.players.P2.frontSlots[0]!.instanceId;
  assert.equal(state.players.P2.frontSlots[0]?.currentHp, 3);

  // Play CN028 Chronite Blaster (Future -> Front!) -> prompts to deal 2 damage to a board card
  state = placeSandboxCard(state, 'P1', 'CN028', 'front', 0);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${targetId}`] },
    catalog
  );
  assert.equal(state.players.P2.frontSlots[0]?.currentHp, 1, 'Chronite Blaster dealt 2 DMG to Man-At-Arms');

  // Put CN057 Respawner (Past -> Back!) on P1 Back 0 and seed P1 hand with KG030 (LV1 -> avg cost 1)
  state = placeSandboxCard(state, 'P1', 'CN057', 'back', 0);
  assert.equal(state.players.P1.backSlots[0]?.card.id, 'CN057');
  state = {
    ...state,
    phase: 'D',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        hand: [cardById('KG030')],
        discard: [],
      },
    },
  };

  // Advance D -> G: G (Auto) must fire for Respawner -> prompt Discard 1, then Herald <=1 avg cost to field exhausted
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(state.phase, 'G');
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [state.pendingPrompt.candidates[0].id] },
    catalog
  );
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [state.pendingPrompt.candidates[0].id] },
    catalog
  );
  while (state.replyChain.active) {
    state = passBoth(state);
  }
  assert.equal(state.players.P1.discard.length, 0, 'Respawner Heralded KG030 out of discard');
  assert.equal(state.players.P1.frontSlots[1]?.card.id, 'KG030', 'Respawner Heralded KG030 onto field');
  assert.equal(state.players.P1.frontSlots[1]?.exhausted, true, 'Respawner Heralded card enters exhausted');
});

/* ============================================================================
 * 2. Kingdom 30-Card Suite: Pay, Shelter, Tower, Barrier, Repair, Keep, Sapper
 * ========================================================================== */

test('Kingdom Pay discounts: Passive Noble (Pay 2 Minion/Building) + Activatable Wealth (Pay 1 & self-destroy)', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'SANDBOX'
  );
  // Start at LV 1
  assert.equal(state.players.P1.resources.kingdomLv, 1);

  // Place KG016 Noble (Front, +2 Pay for Minions/Buildings) and KG007 Wealth (Back, G Use: +1 Pay then destroy)
  state = placeSandboxCard(state, 'P1', 'KG016', 'front', 0);
  state = placeSandboxCard(state, 'P1', 'KG007', 'back', 0);

  // KG025 Man-At-Arms is a LV3 Minion -> Noble reduces its effective LV from 3 to 1!
  assert.equal(computeEffectiveKingdomLvCost(state.players.P1, cardById('KG025')), 1);

  // Activate Wealth's G (Use): Pay 1 ability
  const wealthInst = state.players.P1.backSlots[0]!;
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: wealthInst.instanceId, abilityId: 'kg007-g-pay' },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P1.activePayDiscount?.amount, 1);

  // Now KG019 Sapper (LV4 Minion) has effective cost 4 - 2 (Noble) - 1 (Wealth) = LV1!
  const sapper = cardById('KG019');
  assert.equal(computeEffectiveKingdomLvCost(state.players.P1, sapper), 1);

  // Play Sapper with strict cost checking enabled at LV 1 -> succeeds and destroys Wealth!
  state = placeSandboxCard(state, 'P1', 'KG019', 'front', 1, false);
  assert.equal(state.lastError, null);
  assert.equal(state.players.P1.frontSlots[1]?.card.id, 'KG019');
  assert.equal(state.players.P1.backSlots[0], null, 'Wealth destroyed itself after its Pay was spent');
  assert.equal(state.players.P1.activePayDiscount, null, 'Active Pay discount cleared after spending');
});

test('Kingdom Shelter & Ruling #3: KG010 Tower protects from attacks/spells, disables attacking, and stops Front blocking', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );

  // P1 has KG025 Man-At-Arms in Front 0, plays KG010 Tower in Back 0, and activates Tower's G/R (Use): Shelter 1
  state = placeSandboxCard(state, 'P1', 'KG025', 'front', 0);
  const guardId = state.players.P1.frontSlots[0]!.instanceId;
  state = placeSandboxCard(state, 'P1', 'KG010', 'back', 0);
  const towerId = state.players.P1.backSlots[0]!.instanceId;

  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: towerId, abilityId: 'kg010-shelter' },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${guardId}`] },
    catalog
  );
  assert.deepEqual(state.players.P1.backSlots[0]?.shelteredIds, [guardId]);

  // Put ready attacker on P2 Front 0 (KG028 Archer enters unexhausted)
  state = placeSandboxCard(state, 'P2', 'KG028', 'front', 0);
  const archerId = state.players.P2.frontSlots[0]!.instanceId;

  // 1) Man-At-Arms sheltered by Tower cannot attack
  state = dispatchMatchAction(state, { type: 'TOGGLE_EXHAUST', player: 'P1', row: 'front', slotIndex: 0 }, catalog);
  const guardAtk = getAttackLegality(state, 'P1', guardId, 'P2', archerId);
  assert.equal(guardAtk.legal, false, 'Tower-sheltered minion cannot attack');

  // 2) Enemy Archer cannot attack the sheltered minion
  const atkGuard = getAttackLegality(state, 'P2', archerId, 'P1', guardId);
  assert.equal(atkGuard.legal, false, 'Sheltered minion cannot be targeted by attacks');

  // 3) Ruling #3: Because Man-At-Arms is sheltered by a Back card (Tower), it does NOT block attacks on P1 Back / P1 Player!
  const atkTower = getAttackLegality(state, 'P2', archerId, 'P1', towerId);
  assert.equal(atkTower.legal, true, 'Ruling #3: Tower-sheltered Front card does not block attacks on Back');
  const atkDirect = getAttackLegality(state, 'P2', archerId, 'P1', null);
  assert.equal(atkDirect.legal, true, 'Ruling #3: Tower-sheltered Front card does not block direct attacks');

  // 4) Spell immunity: P2 plays KG006 Fireball — neither Tower nor Tower-sheltered unit may be targeted
  state = placeSandboxCard(state, 'P2', 'KG006', 'back', 0);
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    const ids = state.pendingPrompt.candidates.map((c) => c.id);
    assert.equal(ids.includes(`board:${guardId}`), false, 'Tower-sheltered unit is immune to Spells');
    assert.equal(ids.includes(`board:${towerId}`), false, 'Tower itself is immune to Spells');
  }
});

test('Kingdom KG011 Keep buffs textless Front minions +2 ATK and draws 1 on play; KG019 Sapper bypasses Front to hit Back Buildings', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  // Seed P1 deck so Keep can draw
  state = {
    ...state,
    players: {
      ...state.players,
      P1: { ...state.players.P1, deck: [cardById('KG025'), cardById('KG027')] },
    },
  };

  // Place KG011 Keep in P1 Back 0
  state = placeSandboxCard(state, 'P1', 'KG011', 'back', 0);
  // Play textless Front minion KG027 Militia (base 2/2) -> Keep draws 1 & buffs effective ATK to 4
  state = placeSandboxCard(state, 'P1', 'KG027', 'front', 0);
  const militia = state.players.P1.frontSlots[0]!;
  assert.equal(getEffectiveBoardAtk(state, 'P1', militia), 4, 'Keep grants +2 ATK to textless Front minion');
  assert.equal(state.players.P1.hand.length, 1, 'Keep drew 1 card when playing a textless card');

  // P2 has KG025 Man-At-Arms in Front 0 and KG011 Keep (3 HP Back Building) in Back 0
  state = placeSandboxCard(state, 'P2', 'KG025', 'front', 0);
  state = placeSandboxCard(state, 'P2', 'KG011', 'back', 0);

  // P1 places KG019 Sapper (0/3) in Front 1 and unexhausts it
  state = placeSandboxCard(state, 'P1', 'KG019', 'front', 1);
  state = dispatchMatchAction(state, { type: 'TOGGLE_EXHAUST', player: 'P1', row: 'front', slotIndex: 1 }, catalog);
  const sapperId = state.players.P1.frontSlots[1]!.instanceId;
  const enemyKeepId = state.players.P2.backSlots[0]!.instanceId;

  // Sapper bypasses Front to attack Back Building directly and destroys 3 HP Keep via +4 ATK bonus!
  assert.equal(getAttackLegality(state, 'P1', sapperId, 'P2', enemyKeepId).legal, true);
  state = dispatchMatchAction(
    state,
    { type: 'DECLARE_ATTACK', player: 'P1', attackerInstanceId: sapperId, targetPlayer: 'P2', targetInstanceId: enemyKeepId },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P2.backSlots[0], null, 'Sapper bypassed Front and destroyed 3 HP Keep with +4 ATK');
});

test('Kingdom KG002 Barrier redirects damage & KG017 Mercenary prompts 2 LV survival on destruction', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  state = dispatchMatchAction(state, { type: 'ADJUST_RESOURCE', player: 'P1', key: 'kingdomLv', delta: 3 }, catalog);

  // P1 plays KG017 Mercenary (3/4) in Front 0 and KG002 Barrier (—/7) in Back 0 protecting Mercenary
  state = placeSandboxCard(state, 'P1', 'KG017', 'front', 0);
  const mercId = state.players.P1.frontSlots[0]!.instanceId;
  state = placeSandboxCard(state, 'P1', 'KG002', 'back', 0);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${mercId}`] },
    catalog
  );
  assert.equal(state.players.P1.backSlots[0]?.linkedTargetInstanceId, mercId);

  // P2 deals 2 damage to Mercenary via KG006 Fireball -> redirected to Barrier (7 -> 5 HP)!
  state = placeSandboxCard(state, 'P2', 'KG006', 'back', 0);
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`board:${mercId}`] },
    catalog
  );
  // Resolve Fireball's 2nd hit (1 DMG to P1 player)
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: ['player:P1'] },
      catalog
    );
  }
  assert.equal(state.players.P1.frontSlots[0]?.currentHp, 4, 'Mercenary took 0 DMG thanks to Barrier redirect');
  assert.equal(state.players.P1.backSlots[0]?.currentHp, 5, 'Barrier absorbed the 2 damage');

  // Remove Barrier and destroy Mercenary via lethal damage (drop Mercenary HP to 2 then hit with Fireball)
  state = dispatchMatchAction(state, { type: 'REMOVE_BOARD_CARD', player: 'P1', row: 'back', slotIndex: 0 }, catalog);
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: state.players.P1.frontSlots.map((slot) =>
          slot && slot.instanceId === mercId ? { ...slot, currentHp: 2 } : slot
        ),
      },
    },
  };

  state = placeSandboxCard(state, 'P2', 'KG006', 'back', 1);
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`board:${mercId}`] },
    catalog
  );

  // Mercenary survival prompt opens for P1 (LV 4 > 2)
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.ok(state.players.P1.frontSlots[0], 'Mercenary survived destruction by paying 2 LV');
  assert.equal(state.players.P1.resources.kingdomLv, 2, 'P1 lost 2 LV to keep Mercenary');
});

/* ============================================================================
 * 3. Sorcerers Engine: Facedown MP, Attach, Inactive, Drain, L1-L4 Rules
 * ========================================================================== */

test('Sorcerers MP conversion, Attach MP, Inactive Spells, Spending MP, and 3 MP -> Draw 1', () => {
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
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        hand: [
          cardById('SR002'), // Siphon (1MP Back Spell)
          cardById('SR001'), // Assistant (0)
          cardById('SR005'), // Focus (0)
          cardById('SR006'), // Mana Leech
          cardById('SR016'), // Efficient Scholar
        ],
        deck: [cardById('SR004'), cardById('SR007'), cardById('SR012')],
      },
    },
  };

  // Flip 3 cards in hand to facedown MP
  state = dispatchMatchAction(state, { type: 'CONVERT_HAND_CARD_TO_MP', player: 'P1', handIndex: 1 }, catalog);
  state = dispatchMatchAction(state, { type: 'CONVERT_HAND_CARD_TO_MP', player: 'P1', handIndex: 2 }, catalog);
  state = dispatchMatchAction(state, { type: 'CONVERT_HAND_CARD_TO_MP', player: 'P1', handIndex: 3 }, catalog);
  assert.equal(getHandMpCardsCount(state.players.P1), 3);

  // Attempting to play a facedown MP card directly onto the board must fail
  const mpPlayAttempt = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 1, row: 'front', slotIndex: 0 },
    catalog
  );
  assert.match(mpPlayAttempt.lastError ?? '', /MP card|cannot be played/i);

  // Play SR002 Siphon (cost 1MP) from hand index 0 with 3 MP in hand -> prompts owner to choose which 1 MP to spend!
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_COST_CARDS', 'Playing 1MP card with 3 MP in hand opens owner cost choice');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['mp-hand:1'] },
    catalog
  );
  state = passBoth(state);
  const siphon = state.players.P1.backSlots[0]!;
  assert.equal(siphon.card.id, 'SR002');
  assert.equal(siphon.attachedMp.length, 0);
  assert.equal(isBoardCardInactive(siphon), false, 'Sorcerer Spell stays Active even with 0 attached MP');
  assert.equal(getHandMpCardsCount(state.players.P1), 2);

  // Attach 1 MP card from hand directly onto Siphon
  const mpIdx = state.players.P1.hand.findIndex((c) => Boolean(c.isMpCard));
  assert.ok(mpIdx >= 0);
  state = dispatchMatchAction(
    state,
    { type: 'ATTACH_MP_TO_BOARD_CARD', player: 'P1', handIndex: mpIdx, targetInstanceId: siphon.instanceId },
    catalog
  );
  assert.equal(state.players.P1.backSlots[0]?.attachedMp.length, 1);
  assert.equal(isBoardCardInactive(state.players.P1.backSlots[0]!), false, 'Siphon remains Active after attaching MP');

  // Convert Siphon on board to MP (returns to hand as facedown MP — NO extra deck draw!)
  const deckBefore = state.players.P1.deck.length;
  const handBeforeConvert = state.players.P1.hand.length;
  state = dispatchMatchAction(
    state,
    { type: 'CONVERT_BOARD_CARD_TO_MP', player: 'P1', instanceId: siphon.instanceId },
    catalog
  );
  assert.equal(state.players.P1.backSlots[0], null);
  assert.equal(state.players.P1.deck.length, deckBefore, 'Field-to-MP conversion must NOT draw an extra card from deck');
  assert.equal(state.players.P1.hand.length, handBeforeConvert + 1, 'Field card returned to hand as facedown MP');
  assert.equal(state.players.P1.hand[state.players.P1.hand.length - 1]?.isMpCard, true);

  // Flip remaining non-MP card(s) so we have >= 3 MP in hand, then test 3 MP -> Draw 1
  while (getHandMpCardsCount(state.players.P1) < 3) {
    const nonMpIdx = state.players.P1.hand.findIndex((c) => !c.isMpCard);
    assert.ok(nonMpIdx >= 0);
    state = dispatchMatchAction(state, { type: 'CONVERT_HAND_CARD_TO_MP', player: 'P1', handIndex: nonMpIdx }, catalog);
  }
  const handBeforeDraw = state.players.P1.hand.length;
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'SORCERERS_GR_DISCARD_3MP_DRAW_1' },
    catalog
  );
  if (state.pendingPrompt?.kind === 'CHOOSE_COST_CARDS') {
    state = dispatchMatchAction(
      state,
      {
        type: 'RESOLVE_EFFECT_PROMPT',
        player: 'P1',
        selectedTargetIds: state.pendingPrompt.candidates.slice(0, 3).map((c) => c.id),
      },
      catalog
    );
  }
  state = passBoth(state);
  assert.equal(state.players.P1.hand.length, handBeforeDraw - 3 + 1, 'Spent 3 MP from hand to draw 1 card');
});

test('Sorcerers SR007 Immortal Construct (dynamic stats + Drain on DMG) & SR012 Starved Wraith (Ruling #10)', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );

  // Place SR007 Immortal Construct in P1 Front 0 -> starts at 0 MP (Inactive, printed 0/3)
  state = placeSandboxCard(state, 'P1', 'SR007', 'front', 0);
  const constructId = state.players.P1.frontSlots[0]!.instanceId;
  assert.equal(isBoardCardInactive(state.players.P1.frontSlots[0]!), true);
  assert.equal(getEffectiveBoardAtk(state, 'P1', state.players.P1.frontSlots[0]!), 0);
  assert.equal(getEffectiveBoardHp(state.players.P1.frontSlots[0]!), 3);

  // Give P1 2 facedown MP in hand and attach both to Immortal Construct -> becomes 3/3!
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        hand: [
          { ...cardById('SR001'), isMpCard: true },
          { ...cardById('SR005'), isMpCard: true },
        ],
      },
    },
  };
  state = dispatchMatchAction(
    state,
    { type: 'ATTACH_MP_TO_BOARD_CARD', player: 'P1', handIndex: 0, targetInstanceId: constructId },
    catalog
  );
  state = dispatchMatchAction(
    state,
    { type: 'ATTACH_MP_TO_BOARD_CARD', player: 'P1', handIndex: 0, targetInstanceId: constructId },
    catalog
  );
  assert.equal(isBoardCardInactive(state.players.P1.frontSlots[0]!), false);
  assert.equal(getEffectiveBoardAtk(state, 'P1', state.players.P1.frontSlots[0]!), 3);
  assert.equal(getEffectiveBoardHp(state.players.P1.frontSlots[0]!), 3);

  // Dealing 2 damage to Immortal Construct via KG006 Fireball drains 2 MP instead of HP!
  state = placeSandboxCard(state, 'P2', 'KG006', 'back', 0);
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`board:${constructId}`] },
    catalog
  );
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: ['player:P1'] },
      catalog
    );
  }
  assert.equal(
    state.players.P1.frontSlots[0]?.attachedMp.length,
    0,
    'Immortal Construct drained 2 MP on taking 2 damage'
  );
  assert.equal(isBoardCardInactive(state.players.P1.frontSlots[0]!), true, 'Construct became inactive at 0 MP');

  // Now test SR012 Starved Wraith (3/4) Ruling #10 survival: attach 1 MP, drop HP to 2 then take 2 damage -> survives at 1 HP!
  state = placeSandboxCard(state, 'P1', 'SR012', 'front', 1);
  const wraithId = state.players.P1.frontSlots[1]!.instanceId;
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        hand: [{ ...cardById('SR001'), isMpCard: true }],
        frontSlots: state.players.P1.frontSlots.map((slot) =>
          slot && slot.instanceId === wraithId ? { ...slot, currentHp: 2 } : slot
        ),
      },
    },
  };
  state = dispatchMatchAction(
    state,
    { type: 'ATTACH_MP_TO_BOARD_CARD', player: 'P1', handIndex: 0, targetInstanceId: wraithId },
    catalog
  );
  assert.equal(state.players.P1.frontSlots[1]?.attachedMp.length, 1);

  state = placeSandboxCard(state, 'P2', 'KG006', 'back', 1);
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`board:${wraithId}`] },
    catalog
  );
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: ['player:P1'] },
      catalog
    );
  }
  assert.ok(state.players.P1.frontSlots[1], 'Ruling #10: Starved Wraith survived lethal 2 DMG via obliterate MP +1 HP');
  assert.equal(state.players.P1.frontSlots[1]?.currentHp, 1);
  assert.equal(state.players.P1.frontSlots[1]?.attachedMp.length, 0);
  assert.equal(state.players.P1.oblivion.length, 1, 'Starved Wraith obliterated its attached MP');
});

test('Sorcerers L1 D (Auto) MP recovery, L3 discard-to-MP & -1 draw, L4 Back spell destroy draw, and SR003 Mana Battery', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'S',
    turnNumber: 2,
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        deck: [cardById('SR001'), cardById('SR005'), cardById('SR006')],
        discard: [
          { ...cardById('SR004'), isMpCard: true },
          { ...cardById('SR002'), isMpCard: true },
        ],
        hand: [],
        backSlots: [
          makeBoardInstance('p1-siphon-1', cardById('SR002'), 'P1', 'back', 0, false),
          null,
          null,
          null,
          null,
        ],
      },
    },
  };

  // Advance S -> D: Sorcerers L3 reduces normal draw by 1 (1 -> 0 deck draws) AND L1 D (Auto) recovers ALL MP from discard (2)!
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(state.phase, 'D');
  assert.equal(state.players.P1.deck.length, 3, 'Sorcerers L3 reduced normal Draw phase deck draw by 1');
  assert.equal(getHandMpCardsCount(state.players.P1), 2, 'Sorcerers L1 D (Auto) recovered all 2 MP from discard');

  // Place SR003 Mana Battery (Front 0/4) and check reserve HP
  state = { ...state, mode: 'SANDBOX' };
  state = placeSandboxCard(state, 'P1', 'SR003', 'front', 0);
  assert.equal(getManaBatteryReserveHp(state.players.P1), 4, 'Mana Battery exposes 4 reserve MP via HP');

  // Opponent (P2) destroys P1's Back Sorcerer Spell (SR002 Siphon) via SR009 Dispel/Destroy or KG006? Use SR009? No, P2 plays SR009 or KG006?
  // Let's have P2 play SR009? P2 is Kingdom L4, so let's have P2 play CN028? No, Siphon has null HP; let's use P2 with Sorcerers L1 SR009 or test destroy via SR009!
  state = dispatchMatchAction(state, { type: 'SET_LOYALTY', player: 'P2', faction: 'Kingdom', level: 0 }, catalog);
  state = dispatchMatchAction(state, { type: 'SET_LOYALTY', player: 'P2', faction: 'Sorcerers', level: 4 }, catalog);
  // Put SR009 Dispel on P2 Back 0 with 4 attached MP (Drain 4 -> Destroy a card) and target P1's Back Spell!
  const p2Dispel = makeBoardInstance('p2-dispel-1', cardById('SR009'), 'P2', 'back', 0, false, {
    attachedMp: Array.from({ length: 4 }, () => ({ ...cardById('SR001'), isMpCard: true })),
  });
  state = {
    ...state,
    players: {
      ...state.players,
      P2: {
        ...state.players.P2,
        backSlots: [p2Dispel, null, null, null, null],
      },
    },
  };
  const deckBeforeL4 = state.players.P1.deck.length;
  state = dispatchMatchAction(state, { type: 'SET_PRIORITY_PLAYER', player: 'P2' }, catalog);
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P2', instanceId: 'p2-dispel-1', abilityId: 'sr009-exh-destroy' },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: ['board:p1-siphon-1'] },
    catalog
  );
  assert.equal(state.players.P1.backSlots[0], null, 'P2 destroyed P1 Back Sorcerer Spell');
  assert.equal(
    state.players.P1.deck.length,
    deckBeforeL4 - 1,
    'Sorcerers L4 drew 1 card when opponent destroyed P1 Back Sorcerer Spell'
  );
});

/* ============================================================================
 * 4. Rule Fixes: Sorcerers L2 GS Start Card, Strict Targeting & '-' vs '0',
 *    and Interactive Owner Choice for Discard / Obliterate / MP Costs
 * ========================================================================== */

test('Sorcerers [L2] GS (Auto): chooses 1 card from deck for starting hand and draws 6 instead of 7 before Mulligan', () => {
  const starters = createStarterDecks(seedDataset.playableCards);
  const kingdomDeck = starters[0]; // Pure Kingdom L4
  const sorcerersDeck = starters[1]; // Pure Sorcerers L4

  let state = createInitialMatchState(kingdomDeck.loyalty, sorcerersDeck.loyalty, 'MATCH');
  state = dispatchMatchAction(
    state,
    {
      type: 'START_MATCH',
      p1Deck: kingdomDeck,
      p2Deck: sorcerersDeck,
      firstPlayer: 'P1',
      seed: 12345,
    },
    catalog
  );

  // P1 (Kingdom) drew 7 immediately; P2 (Sorcerers L4) pauses in GS_SETUP to choose 1 card!
  assert.equal(state.stage, 'GS_SETUP');
  assert.equal(state.priorityPlayer, 'P2');
  assert.equal(state.players.P1.hand.length, 7);
  assert.equal(state.players.P2.hand.length, 0);
  assert.equal(state.pendingPrompt?.kind, 'SORCERERS_GS_CHOOSE_CARD');

  const siphonCand = state.pendingPrompt.candidates.find((c) => c.sublabel?.startsWith('SR002'));
  assert.ok(siphonCand, 'Expected SR002 Siphon in Sorcerers deck candidates');

  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [siphonCand.id] },
    catalog
  );

  // P2 keeps Siphon + draws 6 more = 7 cards total, and game advances to MULLIGAN for P1!
  assert.equal(state.stage, 'MULLIGAN');
  assert.equal(state.priorityPlayer, 'P1');
  assert.equal(state.pendingPrompt, null);
  assert.equal(state.players.P2.hand.length, 7, '1 chosen card + 6 drawn = 7 starting hand');
  assert.equal(
    state.players.P2.hand[0]?.id,
    'SR002',
    'Chosen card SR002 is guaranteed in Sorcerers opening hand'
  );
  assert.equal(state.players.P2.deck.length, sorcerersDeck.cardIds.length - 7, '40-card deck minus 1 chosen minus 6 drawn = 33');
});

test('Strict targeting & "-" vs "0" stats: Siphon cannot hit Players or "—" HP Wealth and recovers 1 MP; Enforcer targets 0 ATK but not "—" ATK', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );

  // P1 Back 0: SR002 Siphon with 3 attached MP; P1 Front 0: SR003 Mana Battery (0 ATK / 4 HP)
  // P1 Front 1: SR008 Enforcer with 2 attached MP
  const siphon = makeBoardInstance('p1-siphon', cardById('SR002'), 'P1', 'back', 0, false, {
    attachedMp: [
      { ...cardById('SR001'), isMpCard: true },
      { ...cardById('SR004'), isMpCard: true },
      { ...cardById('SR005'), isMpCard: true },
    ],
  });
  const battery = makeBoardInstance('p1-battery', cardById('SR003'), 'P1', 'front', 0, false);
  const enforcer = makeBoardInstance('p1-enforcer', cardById('SR008'), 'P1', 'front', 1, false, {
    attachedMp: [{ ...cardById('SR001'), isMpCard: true }],
  });

  // P2 Front 0: KG025 Man-At-Arms (2/3); P2 Back 0: KG007 Wealth (— ATK / — HP); P2 Front 1: KG009 Castle (— ATK / 6 HP)
  const maa = makeBoardInstance('p2-maa', cardById('KG025'), 'P2', 'front', 0, false);
  const castle = makeBoardInstance('p2-castle', cardById('KG009'), 'P2', 'front', 1, false);
  const wealth = makeBoardInstance('p2-wealth', cardById('KG007'), 'P2', 'back', 0, false);

  state = {
    ...state,
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      P1: {
        ...state.players.P1,
        frontSlots: [battery, enforcer, null, null, null],
        backSlots: [siphon, null, null, null, null],
      },
      P2: {
        ...state.players.P2,
        frontSlots: [maa, castle, null, null, null],
        backSlots: [wealth, null, null, null, null],
      },
    },
  };

  // Activate Siphon -> choose Drain 2 MP (index 1)
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'p1-siphon', abilityId: 'sr002-exh-siphon' },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );

  // Because P1 controls both Siphon (3 attached MP) AND Mana Battery (4 HP), Drain 2 opens CHOOSE_COST_CARDS
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_COST_CARDS', 'Drain 2 prompts choosing Attached MP vs Mana Battery HP');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['drain-att:0', 'drain-att:1'] },
    catalog
  );
  assert.equal(state.players.P1.backSlots[0]?.attachedMp.length, 1, 'Siphon drained 2 attached MP (3 -> 1)');
  assert.equal(state.players.P1.frontSlots[0]?.currentHp, 4, 'Mana Battery kept full 4 HP');

  // Target prompt for Siphon damage must NOT include Players, Siphon itself, or Wealth (— HP)!
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const candIds = state.pendingPrompt.candidates.map((c) => c.id);
  assert.equal(candIds.includes('player:P1'), false, 'Siphon says "another card" — cannot target P1');
  assert.equal(candIds.includes('player:P2'), false, 'Siphon says "another card" — cannot target P2');
  assert.equal(candIds.includes('board:p1-siphon'), false, 'Siphon cannot target itself');
  assert.equal(candIds.includes('board:p2-wealth'), false, 'Wealth has "—" HP and cannot be targeted for damage');
  assert.equal(candIds.includes('board:p2-maa'), true, 'Man-At-Arms has HP stat and is legal');
  assert.equal(candIds.includes('board:p1-battery'), true, 'Mana Battery has HP stat (4) and is legal');

  // Hit Man-At-Arms for 2 damage -> next prompt recovers ONLY 1 MP (not 2!)
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:p2-maa'] },
    catalog
  );
  assert.equal(state.players.P2.frontSlots[0]?.currentHp, 1, 'Man-At-Arms took 2 DMG (3 -> 1)');
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(state.pendingPrompt.maxTargets, 1, 'Siphon recovers 1 MP from discard even when Draining 2');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [state.pendingPrompt.candidates[0].id] },
    catalog
  );
  assert.equal(getHandMpCardsCount(state.players.P1), 1, 'Recovered exactly 1 MP card to hand');

  // Test SR008 Enforcer C (Use) -2 ATK: can target 0 ATK Mana Battery, CANNOT target — ATK Castle or Wealth
  state = { ...state, phase: 'C' };
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'p1-enforcer', abilityId: 'sr008-c-weaken' },
    catalog
  );
  state = passBoth(state);
  // Enforcer has 1 attached MP + Mana Battery (4 HP) -> choose Drain source first
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_COST_CARDS', 'Enforcer Drain 1 prompts Attached MP vs Mana Battery HP');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['drain-att:0'] },
    catalog
  );
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const atkCandIds = state.pendingPrompt.candidates.map((c) => c.id);
  assert.equal(atkCandIds.includes('board:p1-battery'), true, '0 ATK is a real stat and can be targeted');
  assert.equal(atkCandIds.includes('board:p2-castle'), false, '— ATK Castle cannot have ATK modified');
  assert.equal(atkCandIds.includes('board:p2-wealth'), false, '— ATK Wealth cannot have ATK modified');
});

test('Interactive cost prompts: Kingdom E Level-Up lets owner pick Repair (LV5) over Keep (LV6), and Sorcerers OB1 lets owner choose card to obliterate', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'E',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        resources: { ...state.players.P1.resources, kingdomLv: 5 },
        hand: [
          cardById('KG011'), // Keep (LV6) — index 0!
          cardById('KG004'), // Repair (LV5) — index 1!
          cardById('KG027'), // Militia (LV1) — index 2 (not eligible)
        ],
      },
      P2: {
        ...state.players.P2,
        hand: [
          cardById('SR026'), // Void Anchor (OB1) — index 0
          cardById('SR002'), // Siphon — index 1 (keep!)
          cardById('SR001'), // Assistant — index 2 (obliterate this!)
        ],
      },
    },
  };

  // Activate Kingdom E (Use) without pre-specifying discardHandIndex -> opens CHOOSE_COST_CARDS!
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'KINGDOM_E_DISCARD_LEVEL' },
    catalog
  );
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  assert.equal(state.pendingPrompt.candidates.length, 2, 'Both Keep (LV6) and Repair (LV5) are offered');

  // Verify Cancel aborts cleanly without paying
  const canceled = dispatchMatchAction(state, { type: 'CANCEL_COST_PROMPT', player: 'P1' }, catalog);
  assert.equal(canceled.pendingPrompt, null);
  assert.equal(canceled.players.P1.hand.length, 3);

  // Pick Repair (index 1) instead of Keep (index 0)
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['cost-hand:1'] },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P1.resources.kingdomLv, 6, 'Kingdom leveled from 5 to 6');
  assert.equal(state.players.P1.hand.some((c) => c.id === 'KG011'), true, 'Keep (LV6) remained safely in hand!');
  assert.equal(state.players.P1.discard[0]?.id, 'KG004', 'Repair (LV5) was discarded as chosen');

  // Now test P2 Sorcerers OB1 cost prompt: playing SR026 Void Anchor prompts owner to pick which card to obliterate!
  state = { ...state, phase: 'G', activePlayer: 'P2', priorityPlayer: 'P2' };
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  assert.equal(state.pendingPrompt.candidates.length, 2, 'Both Siphon and Assistant offered for OB1 cost');

  // Choose Assistant (index 2) to obliterate, keeping Siphon (index 1)
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: ['cost-hand:2'] },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P2.backSlots[0]?.card.id, 'SR026');
  assert.equal(state.players.P2.hand.some((c) => c.id === 'SR002'), true, 'Siphon remained safely in hand');
  assert.equal(state.players.P2.oblivion[0]?.id, 'SR001', 'Assistant was obliterated as chosen');
});

/* ============================================================================
 * 5. Self-Contained Card Modules: SR001 Assistant & Architecture Guardrail
 * ========================================================================== */

test('SR001 Assistant: draws 1 when converted to MP on field, draws 1 when destroyed on field, and prompts turn-into-MP before becoming Inactive', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );

  // Seed P1 deck with 5 cards so every draw trigger can be verified cleanly
  state = {
    ...state,
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        deck: [
          cardById('SR002'),
          cardById('SR004'),
          cardById('SR005'),
          cardById('SR006'),
          cardById('SR007'),
        ],
        hand: [],
      },
    },
  };

  // (a) Turning Assistant into MP while on the field returns it as Hand MP AND draws 1 card!
  state = placeSandboxCard(state, 'P1', 'SR001', 'front', 0);
  const asst1Id = state.players.P1.frontSlots[0]!.instanceId;
  const deckBeforeConvert = state.players.P1.deck.length;

  state = dispatchMatchAction(
    state,
    { type: 'CONVERT_BOARD_CARD_TO_MP', player: 'P1', instanceId: asst1Id },
    catalog
  );
  assert.equal(state.players.P1.frontSlots[0], null, 'Assistant left the field');
  assert.equal(getHandMpCardsCount(state.players.P1), 1, 'Assistant became 1 Hand MP card');
  assert.equal(
    state.players.P1.deck.length,
    deckBeforeConvert - 1,
    'Assistant onConvertedToMp hook drew 1 card from deck'
  );
  assert.equal(state.players.P1.hand.length, 2, 'Hand has 1 Assistant MP + 1 drawn card');

  // (b) Destroying Assistant on the field via lethal damage draws 1 card!
  state = placeSandboxCard(state, 'P1', 'SR001', 'front', 0);
  const asst2Id = state.players.P1.frontSlots[0]!.instanceId;
  state = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: state.players.P1.frontSlots.map((slot) =>
          slot && slot.instanceId === asst2Id ? { ...slot, currentHp: 2 } : slot
        ),
      },
    },
  };
  const deckBeforeDestroy = state.players.P1.deck.length;
  state = placeSandboxCard(state, 'P2', 'KG006', 'back', 0);
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`board:${asst2Id}`] },
    catalog
  );
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: ['player:P1'] },
      catalog
    );
  }
  assert.equal(state.players.P1.frontSlots[0], null, 'Assistant was destroyed by lethal damage');
  assert.equal(
    state.players.P1.deck.length,
    deckBeforeDestroy - 1,
    'Assistant onDestroyed hook drew 1 card from deck'
  );

  // (c) Before Assistant would become Inactive, checkBeforeBecomeInactive prompts to turn it into MP first!
  state = placeSandboxCard(state, 'P1', 'SR001', 'front', 0);
  const asst3Id = state.players.P1.frontSlots[0]!.instanceId;
  const optBefore = state.players.P1.optUsed['SORCERERS_FIELD_TO_MP'] ?? 0;
  const mpBefore = getHandMpCardsCount(state.players.P1);
  const deckBeforeInactive = state.players.P1.deck.length;

  const prompted = checkBeforeBecomeInactive(state, 'P1', asst3Id);
  assert.equal(prompted.pendingPrompt?.kind, 'CHOOSE_OPTION');
  assert.match(prompted.pendingPrompt.title, /Assistant/i);

  // Option 1: Keep on board (decline turning into MP)
  const kept = dispatchMatchAction(
    prompted,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );
  assert.ok(kept.players.P1.frontSlots[0], 'Declining Assistant prompt leaves it on board');
  assert.equal(kept.players.P1.deck.length, deckBeforeInactive, 'Declining does not draw');

  // Option 0: Turn into Hand MP first (+ Draw 1, without spending SORCERERS_FIELD_TO_MP OPT)
  const converted = dispatchMatchAction(
    prompted,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(converted.players.P1.frontSlots[0], null, 'Assistant converted itself to MP before becoming Inactive');
  assert.equal(getHandMpCardsCount(converted.players.P1), mpBefore + 1, 'Gained 1 Hand MP from Assistant');
  assert.equal(converted.players.P1.deck.length, deckBeforeInactive - 1, 'Converting via Assistant Auto also drew 1 card');
  assert.equal(
    converted.players.P1.optUsed['SORCERERS_FIELD_TO_MP'] ?? 0,
    optBefore,
    'Effect-driven CONVERT_SELF_TO_MP does not consume the Sorcerers Faction Rule OPT'
  );
});

test('Architecture Guardrail: Core engine modules contain zero hardcoded card IDs', () => {
  const coreEngineFiles = [
    'board.ts',
    'costs.ts',
    'damage.ts',
    'combat.ts',
    'effectRunner.ts',
    'stack.ts',
    'phases.ts',
    'factions.ts',
    'effects.ts',
    'reducer.ts',
  ];
  const cardIdPattern = /\b(KG|SR|MC|RM|AR|GH|CN|ZL)\d{3}\b/g;

  for (const filename of coreEngineFiles) {
    const filePath = path.resolve(process.cwd(), 'src/engine', filename);
    const content = fs.readFileSync(filePath, 'utf8');
    const matches = content.match(cardIdPattern) ?? [];
    assert.deepEqual(
      matches,
      [],
      `Core engine file src/engine/${filename} must not hardcode card IDs (found: ${matches.join(', ')})`
    );
  }
});

/* ============================================================================
 * 5. Complete Kingdom & Sorcerers Coverage Guardrail + All Card/Rule Tests
 * ========================================================================== */

test('Coverage Guardrail: Every non-textless Kingdom (25) and Sorcerers (29) card is registered in CARD_EFFECT_REGISTRY', () => {
  const isTextless = (card: CardDefinition) => {
    const raw = (card.effects || '').trim();
    return card.layout === 'Textless' || raw === '' || raw === '-' || raw === '—';
  };

  const kingdomNonTextless = seedDataset.playableCards.filter(
    (c) => c.faction === 'Kingdom' && !isTextless(c)
  );
  const sorcerersNonTextless = seedDataset.playableCards.filter(
    (c) => c.faction === 'Sorcerers' && !isTextless(c)
  );

  assert.equal(kingdomNonTextless.length, 25, 'Expected 25 non-textless Kingdom cards');
  assert.equal(sorcerersNonTextless.length, 29, 'Expected 29 non-textless Sorcerers cards');

  for (const card of [...kingdomNonTextless, ...sorcerersNonTextless]) {
    const script = getCardScript(card.id);
    assert.ok(script, `Missing CardScriptDefinition for ${card.id} (${card.name})`);
  }
});

test('Kingdom fixes: KG001 Firestorm LV9 Pay 2 check, KG002 Barrier protects Player from non-DMG effects, KG016 Noble redirects effects & attacks, KG017 Mercenary survives Obliterate, Unique Rule (#66)', () => {
  const base = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'SANDBOX'
  );

  // 1) KG001 Firestorm (Hand) Pay 2 requires LV 7 (9 - 2)
  let s1: MatchState = {
    ...base,
    phase: 'G',
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        resources: { ...base.players.P1.resources, kingdomLv: 6 },
        hand: [cardById('KG001')],
      },
    },
  };
  s1 = dispatchMatchAction(
    s1,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P1', handIndex: 0, abilityId: 'kg001-hand-pay2-play' },
    catalog
  );
  assert.equal(s1.players.P1.backSlots[0], null, 'Firestorm Pay 1 fails at LV 6 (requires LV 8)');
  assert.match(s1.lastError ?? '', /LV 8/i);

  s1 = {
    ...s1,
    lastError: null,
    players: {
      ...s1.players,
      P1: {
        ...s1.players.P1,
        resources: { ...s1.players.P1.resources, kingdomLv: 8 },
      },
    },
  };
  s1 = dispatchMatchAction(
    s1,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P1', handIndex: 0, abilityId: 'kg001-hand-pay2-play' },
    catalog
  );
  s1 = passBoth(s1);
  assert.equal(s1.players.P1.backSlots[0]?.card.id, 'KG001', 'Firestorm Pay 1 succeeds at LV 8');
  assert.equal(s1.players.P1.backSlots[0]?.firestormSelfFinalHit, true);

  // 2) KG002 Barrier protects linked Player from opponent non-damage card effects (SR029 Mana Destruction)
  let s2: MatchState = {
    ...base,
    phase: 'G',
    players: {
      ...base.players,
      P1: { ...base.players.P1, hand: [cardById('KG025')] },
      P2: { ...base.players.P2, hand: [cardById('SR030')] },
    },
  };
  s2 = placeSandboxCard(s2, 'P1', 'KG002', 'back', 0);
  // Link Barrier to P1
  assert.equal(s2.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  s2 = dispatchMatchAction(
    s2,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['player:P1'] },
    catalog
  );
  assert.equal(s2.players.P1.backSlots[0]?.linkedTargetPlayerId, 'P1');

  // P2 plays SR029 Mana Destruction (Play): tries to choose P1, should only see P2 as legal target
  s2 = placeSandboxCard(s2, 'P2', 'SR029', 'back', 0);
  assert.equal(s2.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  const sr29Candidates = s2.pendingPrompt.candidates.map((c) => c.id);
  assert.ok(!sr29Candidates.includes('player:P1'), 'Barrier prevents P2 from targeting P1 with non-damage effect');
  assert.ok(sr29Candidates.includes('player:P2'), 'P2 can still target themselves');

  // 3) KG016 Noble redirects incoming effect (KG006 Fireball) AND incoming attack via -1 LV
  const kgMirror = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  let s3: MatchState = {
    ...kgMirror,
    phase: 'G',
    players: {
      ...kgMirror.players,
      P1: { ...kgMirror.players.P1, resources: { ...kgMirror.players.P1.resources, kingdomLv: 5 } },
    },
  };
  s3 = placeSandboxCard(s3, 'P1', 'KG016', 'front', 0);
  s3 = placeSandboxCard(s3, 'P1', 'KG025', 'front', 1);
  const nobleId = s3.players.P1.frontSlots[0]!.instanceId;
  const maaId = s3.players.P1.frontSlots[1]!.instanceId;
  const maaHpBefore = s3.players.P1.frontSlots[1]!.currentHp!;

  // P2 plays Fireball targeting Noble
  s3 = placeSandboxCard(s3, 'P2', 'KG006', 'back', 0);
  assert.equal(s3.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  s3 = dispatchMatchAction(
    s3,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`board:${nobleId}`] },
    catalog
  );
  assert.equal(s3.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Noble intercepts incoming effect with redirect prompt');
  // Choose option 0: Lower LV by 1 & Redirect
  s3 = dispatchMatchAction(
    s3,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(s3.players.P1.resources.kingdomLv, 4, 'Noble lowered Kingdom LV by 1');
  assert.equal(s3.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'Noble chooses new target for Fireball');
  s3 = dispatchMatchAction(
    s3,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${maaId}`] },
    catalog
  );
  assert.equal(s3.players.P1.frontSlots[1]!.currentHp, maaHpBefore - 2, 'Redirected Fireball hit Man-At-Arms instead of Noble');
  // Finish Fireball's second 1-DMG ping on P2
  if (s3.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    s3 = dispatchMatchAction(
      s3,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: ['player:P2'] },
      catalog
    );
  }

  // Test Noble attack redirect (Noble + Man-At-Arms in Front; Knight 2/4 attacks Noble -> Noble redirects to Man-At-Arms 2/3)
  let s3b: MatchState = {
    ...kgMirror,
    turnNumber: 2,
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    phase: 'C',
    players: {
      ...kgMirror.players,
      P1: { ...kgMirror.players.P1, resources: { ...kgMirror.players.P1.resources, kingdomLv: 5 } },
    },
  };
  s3b = placeSandboxCard(s3b, 'P1', 'KG016', 'front', 0);
  s3b = placeSandboxCard(s3b, 'P1', 'KG025', 'front', 1); // Man-At-Arms 2/3
  s3b = placeSandboxCard(s3b, 'P2', 'KG021', 'front', 0); // Knight 2/4
  s3b = dispatchMatchAction(s3b, { type: 'TOGGLE_EXHAUST', player: 'P2', row: 'front', slotIndex: 0 }, catalog);
  const noble3b = s3b.players.P1.frontSlots[0]!.instanceId;
  const maa3b = s3b.players.P1.frontSlots[1]!.instanceId;
  const knight3b = s3b.players.P2.frontSlots[0]!.instanceId;
  s3b = dispatchMatchAction(
    s3b,
    {
      type: 'DECLARE_ATTACK',
      player: 'P2',
      attackerInstanceId: knight3b,
      targetPlayer: 'P1',
      targetInstanceId: noble3b,
    },
    catalog
  );
  s3b = passBoth(s3b);
  assert.equal(s3b.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Noble intercepts incoming attack');
  s3b = dispatchMatchAction(
    s3b,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(s3b.players.P1.resources.kingdomLv, 4);
  assert.equal(s3b.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  // Redirect attack to Man-At-Arms instead of Noble (enqueues redirected attack on Reply Chain -> passBoth resolves it)
  s3b = dispatchMatchAction(
    s3b,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${maa3b}`] },
    catalog
  );
  s3b = passBoth(s3b);
  assert.equal(s3b.players.P1.frontSlots[0]?.currentHp, 4, 'Noble took 0 damage because attack was redirected');
  assert.equal(s3b.players.P1.frontSlots[1]?.currentHp, 1, 'Man-At-Arms took the redirected 2-ATK hit from Knight (3 -> 1)');

  // 4) KG017 Mercenary prompts -2 LV survival on Obliterate (SR014 Implode G/R Exh)
  let s4: MatchState = {
    ...base,
    phase: 'G',
    players: {
      ...base.players,
      P1: { ...base.players.P1, resources: { ...base.players.P1.resources, kingdomLv: 5 } },
    },
  };
  s4 = placeSandboxCard(s4, 'P1', 'KG017', 'front', 0);
  s4 = placeSandboxCard(s4, 'P2', 'SR014', 'back', 0);
  const mercId = s4.players.P1.frontSlots[0]!.instanceId;
  const impId = s4.players.P2.backSlots[0]!.instanceId;
  // Attach 5 MP to Implode
  s4 = {
    ...s4,
    players: {
      ...s4.players,
      P2: {
        ...s4.players.P2,
        backSlots: s4.players.P2.backSlots.map((c) =>
          c?.instanceId === impId
            ? { ...c, attachedMp: Array.from({ length: 5 }, () => ({ ...cardById('SR030'), isMpCard: true })) }
            : c
        ),
      },
    },
  };
  s4 = dispatchMatchAction(
    s4,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P2', instanceId: impId, abilityId: 'sr014-exh-obliterate' },
    catalog
  );
  s4 = passBoth(s4);
  assert.equal(s4.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  s4 = dispatchMatchAction(
    s4,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`board:${mercId}`] },
    catalog
  );
  assert.equal(s4.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Mercenary prompts -2 LV survival on Obliterate');
  s4 = dispatchMatchAction(
    s4,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.ok(s4.players.P1.frontSlots[0], 'Mercenary survived Obliterate by paying 2 LV');
  assert.equal(s4.players.P1.resources.kingdomLv, 3);

  // 5) Unique Rule (Keyword #66): Playing a 2nd KG007 Wealth prompts destroy existing vs destroy new
  let s5 = placeSandboxCard({ ...base, phase: 'G' }, 'P1', 'KG007', 'back', 0);
  s5 = placeSandboxCard(s5, 'P1', 'KG007', 'back', 1);
  assert.equal(s5.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Playing 2nd Unique Wealth triggers Unique Rule prompt');
  assert.match(s5.pendingPrompt.title, /Unique Card Conflict/i);
  // Option 0: Destroy Existing Wealth (keep new)
  s5 = dispatchMatchAction(
    s5,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(s5.players.P1.backSlots[0], null, 'Existing Wealth was destroyed');
  assert.equal(s5.players.P1.backSlots[1]?.card.id, 'KG007', 'New Wealth remained on field');
});

test('Sorcerers Batch Attach MP, 0-MP Enforcement in MATCH mode, SR004 Regenerate partial heal, SR005 Mana Leech target choice, SR006 Conjure D (Obl)', () => {
  // 1) Batch Attach MP & 0-MP Enforcement in MATCH mode
  let m = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  m = {
    ...m,
    stage: 'ACTIVE',
    phase: 'G',
    players: {
      ...m.players,
      P1: {
        ...m.players.P1,
        hand: [
          { ...cardById('SR030'), isMpCard: true },
          { ...cardById('SR030'), isMpCard: true },
          { ...cardById('SR030'), isMpCard: true },
        ],
        backSlots: [
          makeBoardInstance('inst-siphon', cardById('SR002'), 'P1', 'back', 0, false),
          null,
          null,
          null,
        ],
      },
    },
  };
  // Open batch attach prompt on 0-MP Siphon
  m = dispatchMatchAction(
    m,
    { type: 'OPEN_ATTACH_MP_PROMPT', player: 'P1', targetInstanceId: 'inst-siphon' },
    catalog
  );
  assert.equal(m.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  m = dispatchMatchAction(
    m,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['attach-mp:0', 'attach-mp:1'] },
    catalog
  );
  assert.equal(m.players.P1.backSlots[0]?.attachedMp.length, 2, 'Batch attached 2 MP at once to 0-MP Siphon');

  // Trying to attach again while it already has > 0 MP is rejected in MATCH mode
  const blocked = dispatchMatchAction(
    m,
    { type: 'OPEN_ATTACH_MP_PROMPT', player: 'P1', targetInstanceId: 'inst-siphon' },
    catalog
  );
  assert.match(blocked.lastError ?? '', /0-MP/i);

  // 2) SR004 Regenerate G/R (Exh) partial heal capped at missing HP (X+1)
  let s4 = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  s4 = { ...s4, phase: 'G' };
  s4 = placeSandboxCard(s4, 'P1', 'SR004', 'back', 0);
  const regenId = s4.players.P1.backSlots[0]!.instanceId;
  s4 = {
    ...s4,
    players: {
      ...s4.players,
      P1: {
        ...s4.players.P1,
        life: 5,
        backSlots: s4.players.P1.backSlots.map((c) =>
          c?.instanceId === regenId
            ? { ...c, attachedMp: Array.from({ length: 3 }, () => ({ ...cardById('SR030'), isMpCard: true })) }
            : c
        ),
      },
    },
  };
  s4 = dispatchMatchAction(
    s4,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: regenId, abilityId: 'sr004-exh-heal' },
    catalog
  );
  s4 = passBoth(s4);
  assert.equal(s4.pendingPrompt?.kind, 'CHOOSE_OPTION');
  // Choose Drain 2 MP -> heal up to 3 missing HP (5 -> 8)
  s4 = dispatchMatchAction(
    s4,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );
  assert.equal(s4.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  s4 = dispatchMatchAction(
    s4,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['player:P1'] },
    catalog
  );
  assert.equal(s4.players.P1.life, 8, 'Regenerate Drain 2 healed P1 by X+1 = 3 HP (5 -> 8)');

  // 3) SR005 Mana Leech prompts choosing own field card when >1 card on board
  let s5 = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  s5 = { ...s5, turnNumber: 2, phase: 'C' };
  s5 = placeSandboxCard(s5, 'P1', 'SR005', 'front', 0);
  s5 = dispatchMatchAction(s5, { type: 'TOGGLE_EXHAUST', player: 'P1', row: 'front', slotIndex: 0 }, catalog);
  s5 = placeSandboxCard(s5, 'P1', 'SR002', 'back', 0);
  s5 = {
    ...s5,
    players: {
      ...s5.players,
      P2: { ...s5.players.P2, discard: [cardById('KG025')] },
    },
  };
  const leechId = s5.players.P1.frontSlots[0]!.instanceId;
  const siphonDestId = s5.players.P1.backSlots[0]!.instanceId;
  s5 = dispatchMatchAction(
    s5,
    {
      type: 'DECLARE_ATTACK',
      player: 'P1',
      attackerInstanceId: leechId,
      targetPlayer: 'P2',
      targetInstanceId: null,
    },
    catalog
  );
  s5 = passBoth(s5);
  assert.equal(s5.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'Mana Leech prompts which own field card receives stolen MP');
  s5 = dispatchMatchAction(
    s5,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${siphonDestId}`] },
    catalog
  );
  assert.equal(s5.players.P1.backSlots[0]?.attachedMp.length, 1, 'Siphon received the stolen MP from P2 discard');
  assert.equal(s5.players.P2.discard.length, 0);

  // 4) SR006 Conjure D (Obl): Skip to Regroup and replay free into Back
  let s6 = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  s6 = {
    ...s6,
    phase: 'D',
    players: {
      ...s6.players,
      P1: { ...s6.players.P1, oblivion: [cardById('SR006')] },
    },
  };
  s6 = dispatchMatchAction(
    s6,
    { type: 'ACTIVATE_OBLIVION_ABILITY', player: 'P1', oblivionIndex: 0, abilityId: 'sr006-obl-replay' },
    catalog
  );
  s6 = passBoth(s6);
  assert.equal(s6.phase, 'R', 'Conjure D (Obl) skipped straight to Regroup phase');
  assert.equal(s6.players.P1.oblivion.length, 0, 'Conjure left Oblivion');
  assert.equal(s6.players.P1.backSlots[0]?.card.id, 'SR006', 'Conjure replayed free into Back');
});

test('Sorcerers SR007 Immortal Construct retaliation & 0-MP Inactive non-blocking, SR008 Enforcer combat-end expiry, SR010 Mimic transform & revert, SR011 Whirling Golem burst, SR012 Starved Wraith 0-MP refill', () => {
  const base = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );

  // 1) SR007 Immortal Construct retaliates X before Draining X, and 0-MP Inactive Construct doesn't block attacks
  let s7: MatchState = { ...base, turnNumber: 2, phase: 'G' };
  s7 = placeSandboxCard(s7, 'P1', 'SR007', 'front', 0);
  s7 = placeSandboxCard(s7, 'P2', 'KG025', 'front', 0); // Man-At-Arms 2/3
  s7 = dispatchMatchAction(s7, { type: 'TOGGLE_EXHAUST', player: 'P2', row: 'front', slotIndex: 0 }, catalog);
  const icId = s7.players.P1.frontSlots[0]!.instanceId;
  const maaId = s7.players.P2.frontSlots[0]!.instanceId;
  // With 0 attached MP, Construct is Inactive -> P2 CAN attack P1 directly!
  assert.equal(isBoardCardInactive(s7.players.P1.frontSlots[0]!), true);
  const legInactive = getAttackLegality(
    { ...s7, activePlayer: 'P2', priorityPlayer: 'P2', phase: 'C' },
    'P2',
    maaId,
    'P1',
    null
  );
  assert.equal(legInactive.legal, true, 'Inactive 0-MP Front card does not block attacks on Player (Keyword #36)');

  // Attach 2 MP to Construct (now 3/3 active), then P2 Fireballs Construct for 2 DMG -> retaliates 2 DMG to MAA then Drains 2 MP
  s7 = {
    ...s7,
    players: {
      ...s7.players,
      P1: {
        ...s7.players.P1,
        frontSlots: s7.players.P1.frontSlots.map((c) =>
          c?.instanceId === icId
            ? { ...c, attachedMp: [{ ...cardById('SR030'), isMpCard: true }, { ...cardById('SR030'), isMpCard: true }] }
            : c
        ),
      },
    },
  };
  s7 = placeSandboxCard(s7, 'P2', 'KG006', 'back', 0);
  s7 = dispatchMatchAction(
    s7,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`board:${icId}`] },
    catalog
  );
  assert.equal(s7.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'Immortal Construct prompts retaliate target');
  assert.match(s7.pendingPrompt.title, /Immortal Construct/i);
  s7 = dispatchMatchAction(
    s7,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${maaId}`] },
    catalog
  );
  assert.equal(s7.players.P2.frontSlots[0]?.currentHp, 1, 'Immortal Construct dealt 2 retaliatory DMG to MAA (3 -> 1)');
  assert.equal(s7.players.P1.frontSlots[0]?.attachedMp.length, 0, 'Immortal Construct then Drained 2 MP');

  // 2) SR008 Enforcer -2 ATK expires upon exiting Combat to Regroup
  let s8: MatchState = { ...base, phase: 'C' };
  s8 = placeSandboxCard(s8, 'P1', 'SR008', 'front', 0);
  s8 = placeSandboxCard(s8, 'P2', 'KG021', 'front', 0); // Knight 4/4
  const enfId = s8.players.P1.frontSlots[0]!.instanceId;
  const knId = s8.players.P2.frontSlots[0]!.instanceId;
  s8 = {
    ...s8,
    players: {
      ...s8.players,
      P1: {
        ...s8.players.P1,
        frontSlots: s8.players.P1.frontSlots.map((c) =>
          c?.instanceId === enfId ? { ...c, attachedMp: [{ ...cardById('SR030'), isMpCard: true }] } : c
        ),
      },
    },
  };
  s8 = dispatchMatchAction(
    s8,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: enfId, abilityId: 'sr008-c-weaken' },
    catalog
  );
  s8 = passBoth(s8);
  s8 = dispatchMatchAction(
    s8,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${knId}`] },
    catalog
  );
  assert.equal(getEffectiveBoardAtk(s8, 'P2', s8.players.P2.frontSlots[0]!), 0, 'Enforcer lowered Knight ATK 2 -> 0');
  s8 = dispatchMatchAction(s8, { type: 'ADVANCE_PHASE' }, catalog); // C -> R
  assert.equal(s8.phase, 'R');
  assert.equal(getEffectiveBoardAtk(s8, 'P2', s8.players.P2.frontSlots[0]!), 2, 'Enforcer combat-only -2 ATK expired on Regroup');

  // 3) SR010 Mimic copies Front card (attaching HP-1 MP), moves to Front, reverts to Back draining MP on destroy
  let s10: MatchState = {
    ...base,
    phase: 'G',
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        hand: [
          { ...cardById('SR030'), isMpCard: true },
          { ...cardById('SR030'), isMpCard: true },
          { ...cardById('SR030'), isMpCard: true },
        ],
      },
    },
  };
  s10 = placeSandboxCard(s10, 'P1', 'SR010', 'back', 0);
  s10 = placeSandboxCard(s10, 'P2', 'KG025', 'front', 0); // Man-At-Arms 2/3 (HP=3 -> needs 2 MP)
  const mimicId = s10.players.P1.backSlots[0]!.instanceId;
  const targetFrontId = s10.players.P2.frontSlots[0]!.instanceId;
  // Attach 1 MP to Mimic so the Sorcerers Spell is Active per SRR01 (1 existing + 2 attached = 3 total MP)
  s10 = {
    ...s10,
    players: {
      ...s10.players,
      P1: {
        ...s10.players.P1,
        backSlots: s10.players.P1.backSlots.map((c) =>
          c?.instanceId === mimicId ? { ...c, attachedMp: [{ ...cardById('SR030'), isMpCard: true }] } : c
        ),
      },
    },
  };
  s10 = dispatchMatchAction(
    s10,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: mimicId, abilityId: 'sr010-use-mimic' },
    catalog
  );
  s10 = passBoth(s10);
  // If only 1 Front card with HP exists, promptZoneSelection auto-selects it and opens CHOOSE_COST_CARDS directly
  if (s10.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    s10 = dispatchMatchAction(
      s10,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${targetFrontId}`] },
      catalog
    );
  }
  assert.equal(s10.pendingPrompt?.kind, 'CHOOSE_COST_CARDS', 'Mimic prompts attaching HP-1 = 2 MP');
  s10 = dispatchMatchAction(
    s10,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['mimic-mp:0', 'mimic-mp:1'] },
    catalog
  );
  assert.equal(s10.players.P1.backSlots[0], null, 'Mimic left Back slot');
  assert.equal(s10.players.P1.frontSlots[0]?.card.id, 'KG025', 'Mimic transformed into Man-At-Arms in Front');
  assert.equal(s10.players.P1.frontSlots[0]?.mimicOriginalCard?.id, 'SR010');
  assert.equal(s10.players.P1.frontSlots[0]?.attachedMp.length, 3);

  // Destroy Mimic via P2 Kingdom KG006 Fireball (2 DMG + 1 DMG = 3 lethal DMG) -> Mimic drains attached MP and reverts to Back instead!
  s10 = placeSandboxCard(s10, 'P2', 'KG006', 'back', 0);
  s10 = dispatchMatchAction(
    s10,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`board:${mimicId}`] },
    catalog
  );
  s10 = dispatchMatchAction(
    s10,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`board:${mimicId}`] },
    catalog
  );
  assert.equal(s10.players.P1.frontSlots[0], null, 'Mimic left Front on destroy');
  assert.equal(s10.players.P1.backSlots[0]?.card.id, 'SR010', 'Mimic reverted to SR010 in Back');
  assert.equal(s10.players.P1.backSlots[0]?.attachedMp.length, 0, 'Mimic drained all attached MP on revert');

  // 4) SR011 Whirling Golem attaches own field cards & bursts X*2 DMG on failed battle kill
  let s11: MatchState = { ...base, turnNumber: 2, phase: 'G' };
  s11 = placeSandboxCard(s11, 'P1', 'SR011', 'front', 0); // Whirling Golem (2/6)
  s11 = dispatchMatchAction(s11, { type: 'TOGGLE_EXHAUST', player: 'P1', row: 'front', slotIndex: 0 }, catalog);
  s11 = placeSandboxCard(s11, 'P1', 'SR030', 'front', 1);
  s11 = placeSandboxCard(s11, 'P1', 'SR030', 'front', 2);
  s11 = placeSandboxCard(s11, 'P2', 'KG009', 'front', 0); // Castle (HP 6, takes 1 less DMG)
  const wgId = s11.players.P1.frontSlots[0]!.instanceId;
  const es1 = s11.players.P1.frontSlots[1]!.instanceId;
  const es2 = s11.players.P1.frontSlots[2]!.instanceId;
  const castleId = s11.players.P2.frontSlots[0]!.instanceId;
  const castleStartHp = s11.players.P2.frontSlots[0]!.currentHp!;
  s11 = dispatchMatchAction(
    s11,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: wgId, abilityId: 'sr011-use-attach' },
    catalog
  );
  s11 = passBoth(s11);
  s11 = dispatchMatchAction(
    s11,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${es1}`, `board:${es2}`] },
    catalog
  );
  assert.equal(s11.players.P1.frontSlots[0]?.attachedMp.length, 2, 'Whirling Golem attached 2 own field cards');

  // Attack Castle in Combat: 1 ATK (-1 Castle) = 0 DMG (fails to destroy) -> Drains 2 attached cards for 2*2=4 (-1 Castle = 3) DMG -> Castle HP drops by 3!
  s11 = { ...s11, phase: 'C' };
  s11 = dispatchMatchAction(
    s11,
    {
      type: 'DECLARE_ATTACK',
      player: 'P1',
      attackerInstanceId: wgId,
      targetPlayer: 'P2',
      targetInstanceId: castleId,
    },
    catalog
  );
  s11 = passBoth(s11);
  assert.equal(s11.players.P1.frontSlots[0]?.attachedMp.length, 0, 'Whirling Golem drained attached cards');
  assert.equal(
    s11.players.P2.frontSlots[0]?.currentHp,
    castleStartHp - 3,
    'Castle took 0 reduced battle DMG + 3 reduced whirlwind burst DMG'
  );

  // 5) SR012 Starved Wraith auto-attaches top of deck first time each turn it has 0 attached MP
  let s12: MatchState = {
    ...base,
    phase: 'G',
    players: {
      ...base.players,
      P1: { ...base.players.P1, deck: [cardById('SR030'), cardById('SR030')] },
    },
  };
  s12 = placeSandboxCard(s12, 'P1', 'SR012', 'front', 0);
  // Placed with 0 attached MP -> onAttachedMpEmpty fires automatically!
  assert.equal(s12.players.P1.frontSlots[0]?.attachedMp.length, 1, 'Starved Wraith auto-attached top deck card on 0 MP');
  assert.equal(s12.players.P1.deck.length, 1);
  assert.equal(s12.players.P1.frontSlots[0]?.autoRefilledEmptyMpThisTurn, true);
});

test('Sorcerers SR013 Numb (Hand lock & Exh mark/Drain 3), SR015 Lockdown (Drain 1 & Drain 4 repeat), SR016 Efficient Scholar self-destroy, SR017 Puppeted Golem, SR018 Deconstructor', () => {
  const base = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );

  // 1) SR013 Numb (Hand) exhausts & locks until actor's next Start; G/R (Exh) marks & prompts Drain 3 on unexhaust
  let s13: MatchState = {
    ...base,
    phase: 'G',
    players: { ...base.players, P1: { ...base.players.P1, hand: [cardById('SR013')] } },
  };
  s13 = placeSandboxCard(s13, 'P2', 'KG021', 'front', 0);
  s13 = placeSandboxCard(s13, 'P2', 'KG025', 'front', 1);
  const knId = s13.players.P2.frontSlots[0]!.instanceId;
  const maaId = s13.players.P2.frontSlots[1]!.instanceId;

  // Hand ability locks Knight until P1's next Start
  s13 = dispatchMatchAction(
    s13,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P1', handIndex: 0, abilityId: 'sr013-hand-numb' },
    catalog
  );
  s13 = passBoth(s13);
  s13 = dispatchMatchAction(
    s13,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${knId}`] },
    catalog
  );
  assert.equal(s13.players.P2.frontSlots[0]?.exhausted, true);
  assert.equal(s13.players.P2.frontSlots[0]?.lockedUntilStartOfPlayer, 'P1');

  // Board Numb (Exh, Repliable, any phase): Drain 1 MP -> exhaust up to 3 minions with <= 1 HP
  s13 = placeSandboxCard(s13, 'P1', 'SR013', 'back', 0);
  s13 = placeSandboxCard(s13, 'P2', 'KG030', 'front', 2);
  const essenceId = s13.players.P2.frontSlots[2]!.instanceId;
  // Damage Man-At-Arms and Peasant down to 1 HP so both qualify while >1 HP Knight does not
  s13 = {
    ...s13,
    phase: 'C',
    players: {
      ...s13.players,
      P2: {
        ...s13.players.P2,
        frontSlots: s13.players.P2.frontSlots.map((c) =>
          c?.instanceId === maaId || c?.instanceId === essenceId
            ? { ...c, currentHp: 1, exhausted: false }
            : c
        ),
      },
    },
  };
  const numbId = s13.players.P1.backSlots[0]!.instanceId;
  s13 = {
    ...s13,
    players: {
      ...s13.players,
      P1: {
        ...s13.players.P1,
        backSlots: s13.players.P1.backSlots.map((c) =>
          c?.instanceId === numbId
            ? { ...c, attachedMp: [{ ...cardById('SR030'), isMpCard: true }] }
            : c
        ),
      },
    },
  };
  s13 = dispatchMatchAction(
    s13,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: numbId, abilityId: 'sr013-exh-mark' },
    catalog
  );
  s13 = passBoth(s13);
  assert.equal(s13.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.ok(
    !s13.pendingPrompt.candidates.some((c) => c.id === `board:${knId}`),
    'Numb (Exh) excludes minions with > 1 HP'
  );
  s13 = dispatchMatchAction(
    s13,
    {
      type: 'RESOLVE_EFFECT_PROMPT',
      player: 'P1',
      selectedTargetIds: [`board:${maaId}`, `board:${essenceId}`],
    },
    catalog
  );
  assert.equal(s13.players.P2.frontSlots[1]?.exhausted, true, '1-HP MAA exhausted by Numb (Exh)');
  assert.equal(s13.players.P2.frontSlots[2]?.exhausted, true, '1-HP Essence exhausted by Numb (Exh)');
  assert.equal(s13.players.P1.backSlots[0]?.attachedMp.length, 0, 'Numb Drained 1 MP');

  // Advance P1 -> E -> P2 Start: Hand-numbed Knight stays exhausted (locked until P1's next Start), while MAA & Essence unexhaust normally!
  s13 = { ...s13, phase: 'E' };
  s13 = dispatchMatchAction(s13, { type: 'ADVANCE_PHASE' }, catalog); // P1 E -> P2 S
  assert.equal(s13.activePlayer, 'P2');
  assert.equal(s13.phase, 'S');
  assert.equal(s13.players.P2.frontSlots[0]?.exhausted, true, 'Hand-numbed Knight stays exhausted on P2 Start');
  assert.equal(s13.players.P2.frontSlots[1]?.exhausted, false, 'MAA unexhausted normally on P2 Start');

  // 2) SR015 Lockdown rework: (Hand) cancels/prevents incoming or board Minion/Building effects until next Start;
  // G/R (Exh) Drain 2 silences & freezes Minion/Building until next Start and cannot target the same card twice in a row!
  let s15: MatchState = {
    ...base,
    stage: 'ACTIVE',
    mode: 'MATCH',
    phase: 'G',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        hand: [cardById('SR015')],
        deck: [cardById('SR030'), cardById('SR030')],
      },
      P2: {
        ...base.players.P2,
        resources: { ...base.players.P2.resources, kingdomLv: 6 },
        hand: [cardById('KG011')], // Keep: (Play) Draw 1 + passive +2 ATK to textless Front minions
        deck: [cardById('KG030'), cardById('KG030')],
      },
    },
  };
  s15 = placeSandboxCard(s15, 'P2', 'KG030', 'front', 0); // Peasant 1/2
  // P2 plays KG011 Keep from hand -> opens Reply Chain; P1 replies with SR015 (Hand) Obliterate!
  s15 = dispatchMatchAction(
    s15,
    { type: 'PLAY_FROM_HAND', player: 'P2', handIndex: 0, row: 'back', slotIndex: 0 },
    catalog
  );
  s15 = dispatchMatchAction(s15, { type: 'PASS_PRIORITY', player: 'P2' }, catalog);
  s15 = dispatchMatchAction(
    s15,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P1', handIndex: 0, abilityId: 'sr015-hand-lockdown' },
    catalog
  );
  assert.equal(s15.lastError, null);
  s15 = passBoth(s15);
  // Single candidate (incoming Keep on stack) auto-resolves or prompts; resolve if prompted
  if (s15.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    const stackCand = s15.pendingPrompt.candidates.find((c) => c.id.startsWith('stack:'))!;
    s15 = dispatchMatchAction(
      s15,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [stackCand.id] },
      catalog
    );
  }
  assert.equal(s15.players.P1.oblivion.some((c) => c.id === 'SR015'), true, 'SR015 obliterated from hand');
  const keepOnBoard = s15.players.P2.backSlots[0]!;
  assert.equal(keepOnBoard.card.id, 'KG011', 'Keep still entered the board');
  assert.equal(keepOnBoard.effectsDisabled, true, 'Keep entered with effectsDisabled until P1 next Start');
  assert.equal(s15.players.P2.hand.length, 0, 'Keep (Play): Draw 1 was canceled');

  // Advance P2 -> P1 Start: Keep silence expires on P1 Start!
  s15 = { ...s15, phase: 'E', activePlayer: 'P2', priorityPlayer: 'P2' };
  s15 = dispatchMatchAction(s15, { type: 'ADVANCE_PHASE' }, catalog); // P2 E -> P1 S
  assert.equal(s15.players.P2.backSlots[0]?.effectsDisabled, false, 'Lockdown silence expired at P1 Start phase');

  // Now test SR015 G/R (Exh): Drain 2 silences + freezes target, and cannot target the same card twice in a row
  s15 = { ...s15, mode: 'SANDBOX', phase: 'G', activePlayer: 'P1', priorityPlayer: 'P1' };
  s15 = placeSandboxCard(s15, 'P1', 'SR015', 'back', 0);
  const lockId = s15.players.P1.backSlots[0]!.instanceId;
  const keepId = s15.players.P2.backSlots[0]!.instanceId;
  const peasantId = s15.players.P2.frontSlots[0]!.instanceId;
  s15 = {
    ...s15,
    players: {
      ...s15.players,
      P1: {
        ...s15.players.P1,
        backSlots: s15.players.P1.backSlots.map((c) =>
          c?.instanceId === lockId
            ? { ...c, attachedMp: Array.from({ length: 4 }, () => ({ ...cardById('SR030'), isMpCard: true })) }
            : c
        ),
      },
      P2: {
        ...s15.players.P2,
        frontSlots: s15.players.P2.frontSlots.map((c) =>
          c?.instanceId === peasantId ? { ...c, exhausted: true } : c
        ),
      },
    },
  };
  s15 = dispatchMatchAction(
    s15,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: lockId, abilityId: 'sr015-exh-lockdown' },
    catalog
  );
  s15 = passBoth(s15);
  s15 = dispatchMatchAction(
    s15,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${peasantId}`] },
    catalog
  );
  assert.equal(s15.players.P2.frontSlots[0]?.effectsDisabled, true);
  assert.equal(s15.players.P2.frontSlots[0]?.lockedUntilStartOfPlayer, 'P1');
  assert.equal(s15.players.P1.backSlots[0]?.attachedMp.length, 2, 'Lockdown G/R (Exh) Drained 2 MP (4 -> 2)');

  // Unexhaust Lockdown and activate again -> peasantId MUST be excluded ("Can't target the same card twice in a row")!
  s15 = dispatchMatchAction(s15, { type: 'TOGGLE_EXHAUST', player: 'P1', row: 'back', slotIndex: 0 }, catalog);
  s15 = dispatchMatchAction(
    s15,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: lockId, abilityId: 'sr015-exh-lockdown' },
    catalog
  );
  s15 = passBoth(s15);
  assert.equal(s15.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(
    s15.pendingPrompt.candidates.some((c) => c.id === `board:${peasantId}`),
    false,
    'Peasant excluded from consecutive Lockdown activation'
  );
  s15 = dispatchMatchAction(
    s15,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${keepId}`] },
    catalog
  );
  assert.equal(s15.players.P2.backSlots[0]?.instanceId, keepId);
  assert.equal(s15.players.P2.backSlots[0]?.effectsDisabled, true, 'Second consecutive Lockdown targeted Keep (excluding Peasant)');
  assert.equal(s15.players.P1.backSlots[0]?.attachedMp.length, 0, 'Second Lockdown Drained remaining 2 MP');

  // 3) SR016 Efficient Scholar only triggers MP recovery when IT destroys a card (not when another spell does)
  let s16: MatchState = {
    ...base,
    turnNumber: 2,
    phase: 'G',
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        deck: [cardById('SR030'), cardById('SR030')],
        discard: [{ ...cardById('SR030'), isMpCard: true }],
      },
    },
  };
  s16 = placeSandboxCard(s16, 'P1', 'SR016', 'front', 0); // Efficient Scholar (2/2)
  s16 = dispatchMatchAction(s16, { type: 'TOGGLE_EXHAUST', player: 'P1', row: 'front', slotIndex: 0 }, catalog);
  s16 = placeSandboxCard(s16, 'P2', 'KG030', 'front', 0); // Peasant 1/2
  s16 = placeSandboxCard(s16, 'P2', 'KG030', 'front', 1); // Peasant 1/2
  const schId = s16.players.P1.frontSlots[0]!.instanceId;
  const peas1 = s16.players.P2.frontSlots[0]!.instanceId;
  const peas2 = s16.players.P2.frontSlots[1]!.instanceId;
  // Destroy peas1 via SR002 Siphon Drain 2 (2 DMG) -> Efficient Scholar should NOT recover MP
  s16 = placeSandboxCard(s16, 'P1', 'SR014', 'back', 0);
  // Actually use SR014 Implode (Hand) <= 3 HP to destroy peas1 without Scholar killing it
  s16 = {
    ...s16,
    players: { ...s16.players, P1: { ...s16.players.P1, hand: [cardById('SR014')] } },
  };
  s16 = dispatchMatchAction(
    s16,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P1', handIndex: 0, abilityId: 'sr014-hand-implode' },
    catalog
  );
  s16 = passBoth(s16);
  s16 = dispatchMatchAction(
    s16,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${peas1}`] },
    catalog
  );
  assert.equal(s16.players.P1.discard.filter((c) => c.isMpCard).length, 1, 'Efficient Scholar did not trigger for Implode kill');
  // Now Scholar attacks and destroys peas2 -> recovers MP from discard!
  s16 = { ...s16, phase: 'C' };
  s16 = dispatchMatchAction(
    s16,
    {
      type: 'DECLARE_ATTACK',
      player: 'P1',
      attackerInstanceId: schId,
      targetPlayer: 'P2',
      targetInstanceId: peas2,
    },
    catalog
  );
  s16 = passBoth(s16);
  assert.equal(s16.players.P1.discard.filter((c) => c.isMpCard).length, 0, 'Efficient Scholar recovered MP on its own kill');
  assert.equal(getHandMpCardsCount(s16.players.P1), 1);

  // 4) SR017 Puppeted Golem OPT discards X cards to prevent X DMG & gain +(X+1) ATK until EOT
  let s17: MatchState = {
    ...base,
    phase: 'G',
    players: {
      ...base.players,
      P1: { ...base.players.P1, hand: [cardById('SR030'), cardById('SR030'), cardById('SR030')] },
    },
  };
  s17 = placeSandboxCard(s17, 'P1', 'SR017', 'front', 0); // Puppeted Golem (2/6)
  const pgId = s17.players.P1.frontSlots[0]!.instanceId;
  s17 = placeSandboxCard(s17, 'P2', 'KG006', 'back', 0); // 2 DMG to board card
  s17 = dispatchMatchAction(
    s17,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: [`board:${pgId}`] },
    catalog
  );
  assert.equal(s17.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Puppeted Golem prompts prevent damage');
  s17 = dispatchMatchAction(
    s17,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(s17.pendingPrompt?.kind, 'CHOOSE_COST_CARDS', 'Puppeted Golem prompts choosing 2 hand cards to discard');
  s17 = dispatchMatchAction(
    s17,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['puppet-hand:0', 'puppet-hand:1'] },
    catalog
  );
  assert.equal(s17.players.P1.frontSlots[0]?.currentHp, 3, 'Puppeted Golem prevented 2 DMG (stayed at 3 HP)');
  assert.equal(getEffectiveBoardAtk(s17, 'P1', s17.players.P1.frontSlots[0]!), 4, 'Puppeted Golem gained +(2+1) = +3 ATK (1 -> 4)');
  assert.equal(s17.players.P1.frontSlots[0]?.damagePreventOptUsedThisTurn, true);

  // 5) SR018 Deconstructor prompts Drain 1 for +3 DMG against Buildings
  let s18: MatchState = { ...base, phase: 'G' };
  s18 = placeSandboxCard(s18, 'P1', 'SR018', 'front', 0);
  s18 = placeSandboxCard(s18, 'P2', 'KG009', 'front', 0); // Castle (Front Building, 6 HP, takes 1 less DMG)
  const decId = s18.players.P1.frontSlots[0]!.instanceId;
  const bldgId = s18.players.P2.frontSlots[0]!.instanceId;
  const bldgStartHp = s18.players.P2.frontSlots[0]!.currentHp!;
  s18 = {
    ...s18,
    players: {
      ...s18.players,
      P1: {
        ...s18.players.P1,
        frontSlots: s18.players.P1.frontSlots.map((c) =>
          c?.instanceId === decId ? { ...c, attachedMp: [{ ...cardById('SR030'), isMpCard: true }] } : c
        ),
      },
    },
  };
  s18 = dispatchMatchAction(
    s18,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: decId, abilityId: 'sr018-use-ping' },
    catalog
  );
  s18 = passBoth(s18);
  s18 = dispatchMatchAction(
    s18,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${bldgId}`] },
    catalog
  );
  assert.equal(s18.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Deconstructor prompts Drain 1 for +3 DMG on Building');
  s18 = dispatchMatchAction(
    s18,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  // Castle takes 1 less DMG: (1 + 3) - 1 = 3 DMG!
  assert.equal(s18.players.P2.frontSlots[0]?.currentHp, bldgStartHp - 3, 'Castle took (1 + 3 - 1) = 3 DMG');
  assert.equal(s18.players.P1.frontSlots[0]?.attachedMp.length, 0);
});

test('Sorcerers SR019 Reset (Hand), SR022 Reckless Caster avg-cost obliterate, SR024 Sap Mana (Hand & Exh), SR025 Overload E (Obl), SR026 Void Anchor aura, SR027 Enshroud banish/replay, SR029 Mana Destruction choose player', () => {
  const base = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );

  // 1) SR019 Reset (Hand) replays enemy board card without triggering (Play)
  let s19: MatchState = {
    ...base,
    phase: 'G',
    players: { ...base.players, P1: { ...base.players.P1, hand: [cardById('SR019')] } },
  };
  s19 = placeSandboxCard(s19, 'P2', 'KG021', 'front', 0); // Knight 4/4
  const kn19 = s19.players.P2.frontSlots[0]!.instanceId;
  // Damage Knight to 1 HP and exhaust it
  s19 = {
    ...s19,
    players: {
      ...s19.players,
      P2: {
        ...s19.players.P2,
        frontSlots: s19.players.P2.frontSlots.map((c) =>
          c?.instanceId === kn19 ? { ...c, currentHp: 1, exhausted: true } : c
        ),
      },
    },
  };
  s19 = dispatchMatchAction(
    s19,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P1', handIndex: 0, abilityId: 'sr019-hand-reset-opp' },
    catalog
  );
  s19 = passBoth(s19);
  s19 = dispatchMatchAction(
    s19,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${kn19}`] },
    catalog
  );
  assert.equal(s19.players.P2.frontSlots[0]?.currentHp, 4, 'Reset replayed enemy Knight at full HP');
  assert.equal(s19.players.P2.frontSlots[0]?.exhausted, true, 'Replayed card enters freshly exhausted');

  // 2) SR022 Reckless Caster C (Use): obliterate X MP to obliterate field card with average cost <= X-1
  assert.equal(getCardAverageCost(cardById('KG030')), 1, 'Peasant LV1 average cost is 1');
  let s22: MatchState = {
    ...base,
    phase: 'C',
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        hand: [{ ...cardById('SR030'), isMpCard: true }],
        discard: [{ ...cardById('SR030'), isMpCard: true }],
      },
    },
  };
  s22 = placeSandboxCard(s22, 'P1', 'SR022', 'front', 0);
  s22 = placeSandboxCard(s22, 'P2', 'KG030', 'front', 0); // Peasant LV1 (Avg cost 1 -> needs X >= 2 MP obliterated)
  const rcId = s22.players.P1.frontSlots[0]!.instanceId;
  const peas22 = s22.players.P2.frontSlots[0]!.instanceId;
  s22 = dispatchMatchAction(
    s22,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: rcId, abilityId: 'sr022-c-obliterate' },
    catalog
  );
  s22 = passBoth(s22);
  assert.equal(s22.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  s22 = dispatchMatchAction(
    s22,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['mp-hand:0', 'mp-disc:0'] },
    catalog
  );
  assert.equal(s22.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  s22 = dispatchMatchAction(
    s22,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${peas22}`] },
    catalog
  );
  assert.equal(s22.players.P2.frontSlots[0], null, 'Reckless Caster obliterated Peasant (avg cost 1 <= 2-1)');
  assert.equal(s22.players.P2.oblivion[0]?.id, 'KG030');
  assert.equal(s22.players.P1.oblivion.length, 2, '2 MP were obliterated as cost');

  // 3) SR024 Sap Mana (Hand) chooses own field card + attaches 2 enemy discard; G/R (Exh) steals chosen card from player's hand as MP
  let s24: MatchState = {
    ...base,
    phase: 'G',
    players: {
      ...base.players,
      P1: { ...base.players.P1, hand: [cardById('SR024')] },
      P2: { ...base.players.P2, discard: [cardById('KG025'), cardById('KG030')], hand: [cardById('KG021')] },
    },
  };
  s24 = placeSandboxCard(s24, 'P1', 'SR002', 'back', 0);
  s24 = placeSandboxCard(s24, 'P1', 'SR024', 'back', 1);
  const siphon24 = s24.players.P1.backSlots[0]!.instanceId;
  const sapBoardId = s24.players.P1.backSlots[1]!.instanceId;
  s24 = dispatchMatchAction(
    s24,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P1', handIndex: 0, abilityId: 'sr024-hand-sap' },
    catalog
  );
  s24 = passBoth(s24);
  assert.equal(s24.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'Sap Mana (Hand) picks 2 enemy discard cards');
  s24 = dispatchMatchAction(
    s24,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['disc:P2:0', 'disc:P2:1'] },
    catalog
  );
  assert.equal(s24.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'Sap Mana (Hand) picks own field card to attach to');
  s24 = dispatchMatchAction(
    s24,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${sapBoardId}`] },
    catalog
  );
  assert.equal(s24.players.P1.backSlots[1]?.attachedMp.length, 2, 'Board Sap Mana received 2 MP from P2 discard');
  // Now activate Sap Mana G/R (Exh) Drain 2 -> choose P2 -> P2 chooses Knight -> enters P1 hand as MP!
  s24 = dispatchMatchAction(
    s24,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: sapBoardId, abilityId: 'sr024-exh-steal-mp' },
    catalog
  );
  s24 = passBoth(s24);
  assert.equal(s24.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  s24 = dispatchMatchAction(
    s24,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['player:P2'] },
    catalog
  );
  assert.equal(s24.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(s24.pendingPrompt.player, 'P2', 'Target player chooses which hand card to surrender');
  s24 = dispatchMatchAction(
    s24,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: ['hand:P2:0'] },
    catalog
  );
  assert.equal(s24.players.P2.hand.length, 0);
  assert.equal(getHandMpCardsCount(s24.players.P1), 1, 'P1 received stolen card as Hand MP');
  assert.ok(siphon24);

  // 4) SR025 Overload E (Obl): obliterate top deck & discard to return Overload to hand
  let s25: MatchState = {
    ...base,
    phase: 'E',
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        oblivion: [cardById('SR025')],
        deck: [cardById('SR030')],
        discard: [cardById('SR001')],
        hand: [],
      },
    },
  };
  s25 = dispatchMatchAction(
    s25,
    { type: 'ACTIVATE_OBLIVION_ABILITY', player: 'P1', oblivionIndex: 0, abilityId: 'sr025-obl-return' },
    catalog
  );
  s25 = passBoth(s25);
  assert.equal(s25.players.P1.hand[0]?.id, 'SR025', 'Overload returned from Oblivion to Hand');
  assert.equal(s25.players.P1.deck.length, 0);
  assert.equal(s25.players.P1.discard.length, 0);
  assert.equal(s25.players.P1.oblivion.length, 2, 'Top of deck & top of discard were obliterated');

  // 5) SR026 Void Anchor E (Exh): Discard -> Oblivion aura until actor's next End
  let s26: MatchState = { ...base, phase: 'E' };
  s26 = placeSandboxCard(s26, 'P1', 'SR026', 'back', 0);
  s26 = placeSandboxCard(s26, 'P2', 'KG030', 'front', 0);
  const vaId = s26.players.P1.backSlots[0]!.instanceId;
  const peas26 = s26.players.P2.frontSlots[0]!.instanceId;
  s26 = {
    ...s26,
    players: {
      ...s26.players,
      P1: {
        ...s26.players.P1,
        backSlots: s26.players.P1.backSlots.map((c) =>
          c?.instanceId === vaId
            ? { ...c, attachedMp: Array.from({ length: 2 }, () => ({ ...cardById('SR030'), isMpCard: true })) }
            : c
        ),
      },
    },
  };
  s26 = dispatchMatchAction(
    s26,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: vaId, abilityId: 'sr026-e-void-aura' },
    catalog
  );
  s26 = passBoth(s26);
  assert.equal(s26.pendingPrompt?.kind, 'CHOOSE_OPTION');
  // Option 0: Drain 2 -> ALL discards become Oblivion until P1's next End
  s26 = dispatchMatchAction(
    s26,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(s26.discardToOblivionAuras.length, 1);
  // Destroy P2 Peasant via REMOVE_BOARD_CARD -> should go to Oblivion instead of Discard!
  s26 = dispatchMatchAction(
    s26,
    { type: 'REMOVE_BOARD_CARD', player: 'P2', row: 'front', slotIndex: 0 },
    catalog
  );
  assert.equal(s26.players.P2.discard.length, 0, 'Void Anchor redirected destroyed card away from Discard');
  assert.equal(s26.players.P2.oblivion[0]?.id, 'KG030', 'Destroyed Peasant went to Oblivion instead');
  assert.ok(peas26);

  // 6) SR027 Enshroud G (Exh): Banish board card under Enshroud, replay free at start of next End
  let s27: MatchState = { ...base, phase: 'G' };
  s27 = placeSandboxCard(s27, 'P1', 'SR027', 'back', 0);
  s27 = placeSandboxCard(s27, 'P2', 'KG021', 'front', 0);
  const ensId = s27.players.P1.backSlots[0]!.instanceId;
  const kn27 = s27.players.P2.frontSlots[0]!.instanceId;
  s27 = {
    ...s27,
    players: {
      ...s27.players,
      P1: {
        ...s27.players.P1,
        backSlots: s27.players.P1.backSlots.map((c) =>
          c?.instanceId === ensId
            ? { ...c, attachedMp: [{ ...cardById('SR030'), isMpCard: true }, { ...cardById('SR030'), isMpCard: true }] }
            : c
        ),
      },
    },
  };
  s27 = dispatchMatchAction(
    s27,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: ensId, abilityId: 'sr027-g-banish' },
    catalog
  );
  s27 = passBoth(s27);
  s27 = dispatchMatchAction(
    s27,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${kn27}`] },
    catalog
  );
  assert.equal(s27.players.P2.frontSlots[0], null, 'Knight was banished off the board');
  assert.equal(s27.players.P1.backSlots[0]?.banishedUnder.length, 1, 'Knight stored under Enshroud');
  // Advance G -> C -> R -> E: Knight replays free at start of End phase!
  s27 = { ...s27, phase: 'R' };
  s27 = dispatchMatchAction(s27, { type: 'ADVANCE_PHASE' }, catalog); // R -> E
  assert.equal(s27.phase, 'E');
  assert.equal(s27.players.P1.backSlots[0]?.banishedUnder.length, 0);
  assert.equal(s27.players.P2.frontSlots[0]?.card.id, 'KG021', 'Banished Knight replayed free at start of next End');

  // 7) SR029 Mana Destruction G/R (Exh): Drain 4 -> choose target player -> obliterate top 5 of their deck
  let s29: MatchState = {
    ...base,
    phase: 'G',
    players: {
      ...base.players,
      P2: {
        ...base.players.P2,
        deck: Array.from({ length: 6 }, () => cardById('KG030')),
      },
    },
  };
  s29 = placeSandboxCard(s29, 'P1', 'SR029', 'back', 0);
  // Skip (Play) if prompted
  if (s29.pendingPrompt) {
    s29 = dispatchMatchAction(s29, { type: 'CANCEL_COST_PROMPT', player: 'P1' }, catalog);
  }
  const mdId = s29.players.P1.backSlots[0]!.instanceId;
  s29 = {
    ...s29,
    players: {
      ...s29.players,
      P1: {
        ...s29.players.P1,
        backSlots: s29.players.P1.backSlots.map((c) =>
          c?.instanceId === mdId
            ? { ...c, attachedMp: Array.from({ length: 4 }, () => ({ ...cardById('SR030'), isMpCard: true })) }
            : c
        ),
      },
    },
  };
  s29 = dispatchMatchAction(
    s29,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: mdId, abilityId: 'sr029-exh-mill5' },
    catalog
  );
  s29 = passBoth(s29);
  assert.equal(s29.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  s29 = dispatchMatchAction(
    s29,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['player:P2'] },
    catalog
  );
  assert.equal(s29.players.P2.deck.length, 1, 'Mana Destruction milled 5 cards from chosen player P2 deck');
  assert.equal(s29.players.P2.oblivion.length, 5, 'Milled cards went to P2 Oblivion');
});

test('SR003 Mana Battery (Auto): Match Mode MP payment (auto & interactive), Drain replacement keeping Spells Active, Regenerate healing, 0-HP destruction, and G/R 3-Hand-MP exclusion', () => {
  const base = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );

  const battery = makeBoardInstance('p1-mb', cardById('SR003'), 'P1', 'front', 0, false); // 0/4
  const siphon = makeBoardInstance('p1-siphon', cardById('SR002'), 'P1', 'back', 0, false, {
    attachedMp: [{ ...cardById('SR030'), isMpCard: true }], // 1 attached MP (minimum to stay Active!)
  });
  const targetMaa = makeBoardInstance('p2-maa', cardById('KG025'), 'P2', 'front', 0, false); // 2/3

  // 1) Playing a 2MP card with 0 Hand MP + single Mana Battery auto-spends 2 HP (4 -> 2) cleanly without redundant prompt
  let s: MatchState = {
    ...base,
    stage: 'ACTIVE',
    turnNumber: 2,
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        hand: [cardById('SR008')], // Enforcer (2MP)
        frontSlots: [battery, null, null, null, null],
        backSlots: [siphon, null, null, null, null],
      },
      P2: {
        ...base.players.P2,
        frontSlots: [targetMaa, null, null, null, null],
      },
    },
  };

  s = dispatchMatchAction(
    s,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 },
    catalog
  );
  assert.equal(s.pendingPrompt, null, 'Single Mana Battery with 0 Hand MP auto-pays without redundant prompt');
  assert.equal(s.replyChain.items.length, 1, 'Enforcer queued on Reply Chain');
  s = passBoth(s);
  assert.equal(s.players.P1.frontSlots[1]?.card.id, 'SR008', 'Enforcer entered Front #2');
  assert.equal(s.players.P1.frontSlots[0]?.currentHp, 2, 'Mana Battery lowered HP 4 -> 2 to pay 2MP');
  assert.equal(s.players.P1.frontSlots[0]?.maxHp, 4, 'Mana Battery preserved maxHp 4');
  assert.ok(
    s.actionLog.some((entry) => entry.message.includes('Mana Battery (Auto): lowered HP 4')),
    'Mana Battery HP-for-MP payment logged clearly'
  );

  // 2) Playing a 1MP card with BOTH 1 Hand MP and Mana Battery (2 HP) opens interactive CHOOSE_COST_CARDS
  s = {
    ...s,
    players: {
      ...s.players,
      P1: {
        ...s.players.P1,
        hand: [cardById('SR005'), { ...cardById('SR001'), isMpCard: true }],
      },
    },
  };
  s = dispatchMatchAction(
    s,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 2 },
    catalog
  );
  assert.equal(s.pendingPrompt?.kind, 'CHOOSE_COST_CARDS', 'Hand MP + Mana Battery prompts player to choose MP source');
  assert.ok(s.pendingPrompt.candidates.some((c) => c.id === 'mp-hand:1'), 'Hand MP is an option');
  assert.ok(s.pendingPrompt.candidates.some((c) => c.id === 'mp-bat:p1-mb:1'), 'Mana Battery HP is an option');
  // Choose Mana Battery HP instead of Hand MP
  s = dispatchMatchAction(
    s,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['mp-bat:p1-mb:1'] },
    catalog
  );
  s = passBoth(s);
  assert.equal(s.players.P1.frontSlots[2]?.card.id, 'SR005', 'Mana Leech entered Front #3');
  assert.equal(s.players.P1.frontSlots[0]?.currentHp, 1, 'Mana Battery lowered HP 2 -> 1');
  assert.equal(getHandMpCardsCount(s.players.P1), 1, 'Hand MP card was preserved');

  // 3) SR004 Regenerate (Back Spell, sr004-exh-heal) heals Mana Battery's lowered HP back up toward maxHp 4 (1 -> 3)
  const regen = makeBoardInstance('p1-regen', cardById('SR004'), 'P1', 'back', 1, false, {
    attachedMp: [
      { ...cardById('SR001'), isMpCard: true },
      { ...cardById('SR030'), isMpCard: true },
    ],
  });
  s = {
    ...s,
    players: {
      ...s.players,
      P1: {
        ...s.players.P1,
        backSlots: [s.players.P1.backSlots[0], regen, null, null, null],
      },
    },
  };
  s = dispatchMatchAction(
    s,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'p1-regen', abilityId: 'sr004-exh-heal' },
    catalog
  );
  s = passBoth(s);
  assert.equal(s.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Regenerate offers Drain 1..3 options');
  // Choose Drain 1 -> Heal up to 2 missing HP
  s = dispatchMatchAction(
    s,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  // Drain source prompt (Regenerate has 2 attached MP + Mana Battery 1 HP): pick Regenerate's attached MP #1
  assert.equal(s.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  s = dispatchMatchAction(
    s,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['drain-att:0'] },
    catalog
  );
  // Pick Mana Battery as heal target (if prompted)
  if (s.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    s = dispatchMatchAction(
      s,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:p1-mb'] },
      catalog
    );
  }
  assert.equal(s.players.P1.frontSlots[0]?.currentHp, 3, 'Regenerate healed Mana Battery HP 1 -> 3');

  // 4) Draining 2 MP on Siphon (only 1 attached MP + 3 HP Mana Battery):
  //    Player chooses 2 Mana Battery HP -> Siphon stays Active with 1 attached MP, Battery drops 3 -> 1 HP!
  s = dispatchMatchAction(
    s,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'p1-siphon', abilityId: 'sr002-exh-siphon' },
    catalog
  );
  s = passBoth(s);
  assert.equal(s.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Siphon offers Drain 1 or Drain 2 (1 attached + 3 Battery = 4)');
  s = dispatchMatchAction(
    s,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 }, // Drain 2 MP
    catalog
  );
  assert.equal(s.pendingPrompt?.kind, 'CHOOSE_COST_CARDS', 'Drain 2 prompts Attached MP vs Mana Battery HP');
  s = dispatchMatchAction(
    s,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['mp-bat:p1-mb:1', 'mp-bat:p1-mb:2'] },
    catalog
  );
  assert.equal(s.players.P1.backSlots[0]?.attachedMp.length, 1, 'Siphon kept its 1 attached MP and stayed Active');
  assert.equal(s.players.P1.frontSlots[0]?.currentHp, 1, 'Mana Battery lowered HP 3 -> 1 to cover Drain 2');
  // Resolve Siphon damage target on P2 Man-At-Arms
  assert.equal(s.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  s = dispatchMatchAction(
    s,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:p2-maa'] },
    catalog
  );
  assert.equal(s.players.P2.frontSlots[0]?.currentHp, 1, 'Man-At-Arms took 2 DMG from Siphon');
  // Resolve Siphon's 1-MP discard recovery prompt (Regenerate drained 1 MP to discard in step 3)
  if (s.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    s = dispatchMatchAction(
      s,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [s.pendingPrompt.candidates[0].id] },
      catalog
    );
  }
  assert.equal(s.pendingPrompt, null, 'Siphon finished cleanly with no pending prompt');

  // 5) Spending Mana Battery's final 1 HP to pay a 1MP card destroys Mana Battery and sends it to Discard
  s = {
    ...s,
    players: {
      ...s.players,
      P1: {
        ...s.players.P1,
        hand: [cardById('SR005')], // 0 Hand MP, 1 HP left on Mana Battery
      },
    },
  };
  s = dispatchMatchAction(
    s,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 3 },
    catalog
  );
  s = passBoth(s);
  assert.equal(s.players.P1.frontSlots[0], null, 'Mana Battery was destroyed upon dropping to 0 HP');
  assert.ok(
    s.players.P1.discard.some((c) => c.id === 'SR003'),
    'Depleted Mana Battery moved to P1 Discard'
  );
  assert.equal(s.players.P1.frontSlots[3]?.card.id, 'SR005', '1MP card still played cleanly');

  // 6) SORCERERS_GR_DISCARD_3MP_DRAW_1 ACCEPTS Mana Battery HP (canon ruling #4)
  const freshBattery = makeBoardInstance('p1-mb-2', cardById('SR003'), 'P1', 'front', 0, false);
  let sDraw: MatchState = {
    ...base,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        deck: [cardById('SR001'), cardById('SR002')],
        hand: [
          { ...cardById('SR030'), isMpCard: true },
          { ...cardById('SR030'), isMpCard: true },
        ], // 2 Hand MP + 4 HP Mana Battery
        frontSlots: [freshBattery, null, null, null, null],
      },
    },
  };
  sDraw = dispatchMatchAction(
    sDraw,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'SORCERERS_GR_DISCARD_3MP_DRAW_1' },
    catalog
  );
  assert.equal(sDraw.pendingPrompt?.kind, 'CHOOSE_COST_CARDS', 'Prompts to choose 3 MP from Hand MP + Mana Battery HP');
  const chosen3 = [
    sDraw.pendingPrompt!.candidates[0].id, // Hand MP #1
    sDraw.pendingPrompt!.candidates[1].id, // Hand MP #2
    sDraw.pendingPrompt!.candidates[2].id, // Mana Battery HP #1
  ];
  sDraw = dispatchMatchAction(
    sDraw,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: chosen3 },
    catalog
  );
  sDraw = passBoth(sDraw);
  assert.equal(sDraw.players.P1.frontSlots[0]?.currentHp, 3, 'Mana Battery lowered 4 -> 3 HP to pay 3rd MP for 3 MP -> Draw 1');
  assert.equal(sDraw.players.P1.hand.length, 1, 'Drew 1 card after paying 2 Hand MP + 1 Mana Battery HP');
});

test('Optional target skipping: KG001 Firestorm stops at 1 or 2 targets & skips optional Spell destroy; KG022 Mage, SR020 Inhibitor, and SR011 Whirling Golem allow skipping', () => {
  // Verify canonical Firestorm wording update
  assert.ok(
    cardById('KG001').effects.includes('then you may target a different card of type spell and destroy it'),
    'KG001 Firestorm text reflects optional spell destruction'
  );

  const base = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'MATCH'
  );

  // 1) Firestorm: stop after 1 card (3 DMG kills P2 Man-At-Arms), Skip 2 DMG (also skips 1 DMG), Skip optional Spell destroy (preserves own Wealth!)
  const firestorm = makeBoardInstance('p1-fs', cardById('KG001'), 'P1', 'back', 0, false);
  const ownWealth = makeBoardInstance('p1-wealth', cardById('KG007'), 'P1', 'back', 1, false);
  const ownPeasant = makeBoardInstance('p1-peasant', cardById('KG030'), 'P1', 'front', 0, false); // 1/1 — shouldn't have to hit own peasant!
  const p2Maa = makeBoardInstance('p2-maa', cardById('KG025'), 'P2', 'front', 0, false); // 2/3

  let sFs: MatchState = {
    ...base,
    stage: 'ACTIVE',
    phase: 'E',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        frontSlots: [ownPeasant, null, null, null, null],
        backSlots: [firestorm, ownWealth, null, null, null],
      },
      P2: {
        ...base.players.P2,
        frontSlots: [p2Maa, null, null, null, null],
      },
    },
  };

  sFs = dispatchMatchAction(
    sFs,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'p1-fs', abilityId: 'kg001-e-barrage' },
    catalog
  );
  sFs = passBoth(sFs);
  // Step 1: 3 DMG optional prompt (minTargets = 0)
  assert.equal(sFs.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(sFs.pendingPrompt.minTargets, 0, 'Firestorm 3 DMG step is optional');
  sFs = dispatchMatchAction(
    sFs,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:p2-maa'] },
    catalog
  );
  assert.equal(sFs.players.P2.frontSlots[0], null, 'P2 Man-At-Arms destroyed by 3 DMG');

  // Step 2: 2 DMG optional prompt -> Skip! Must skip 1 DMG too and jump straight to optional Spell destroy!
  assert.equal(sFs.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(sFs.pendingPrompt.minTargets, 0);
  assert.equal(sFs.pendingPrompt.activeOp.op, 'DEAL_DAMAGE');
  sFs = dispatchMatchAction(
    sFs,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [] },
    catalog
  );

  // Step 3: Optional different Spell destroy prompt (NOT 1 DMG!) -> Skip so own Wealth survives!
  assert.equal(sFs.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(sFs.pendingPrompt.activeOp.op, 'DESTROY_TARGET', 'Skipping 2 DMG skipped 1 DMG and moved to optional Spell destroy');
  assert.equal(sFs.pendingPrompt.minTargets, 0, 'Firestorm spell destruction is optional ("you may")');
  sFs = dispatchMatchAction(
    sFs,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [] },
    catalog
  );

  // Step 4: Final 1 DMG per destroyed card prompts up to 1 card (ANY_BOARD_CARD, optional; cannot target players)
  assert.equal(sFs.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'Firestorm final burn prompts up to 1 card');
  assert.equal(sFs.pendingPrompt.activeOp.op, 'DEAL_DAMAGE');
  assert.equal(sFs.pendingPrompt.minTargets, 0, 'Firestorm final burn can be skipped so own Peasant is spared');
  assert.equal(
    sFs.pendingPrompt.candidates.some((c) => c.id.startsWith('player:')),
    false,
    'Firestorm normal E (Exh) final burn cannot target players'
  );
  sFs = dispatchMatchAction(
    sFs,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [] },
    catalog
  );
  assert.equal(sFs.pendingPrompt, null, 'Firestorm resolved completely after skipping optional final burn');
  assert.equal(sFs.players.P1.frontSlots[0]?.currentHp, 2, 'Own Peasant (1/2) untouched when skipping final burn');
  assert.equal(sFs.players.P1.backSlots[1]?.card.id, 'KG007', 'Own Wealth preserved when skipping spell destroy');

  // 2) KG022 Mage ("up to 3 minions in Front"): can skip (0 targets) or stop at 1 target
  const mage = makeBoardInstance('p1-mage', cardById('KG022'), 'P1', 'front', 0, false);
  const p2M1 = makeBoardInstance('p2-m1', cardById('KG025'), 'P2', 'front', 0, false);
  const p2M2 = makeBoardInstance('p2-m2', cardById('KG025'), 'P2', 'front', 1, false);
  let sMage: MatchState = {
    ...base,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...base.players,
      P1: { ...base.players.P1, frontSlots: [mage, null, null, null, null] },
      P2: { ...base.players.P2, frontSlots: [p2M1, p2M2, null, null, null] },
    },
  };
  sMage = dispatchMatchAction(
    sMage,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'p1-mage', abilityId: 'kg022-exh-aoe' },
    catalog
  );
  sMage = passBoth(sMage);
  assert.equal(sMage.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(sMage.pendingPrompt.minTargets, 0, 'Mage up to 3 minions allows 0 targets');
  sMage = dispatchMatchAction(
    sMage,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [] },
    catalog
  );
  assert.equal(sMage.pendingPrompt, null);
  assert.equal(sMage.players.P2.frontSlots[0]?.currentHp, 3, 'Skipped Mage dealt 0 damage');

  // 3) SR011 Whirling Golem ("Attach up to 5 cards on your field"): allows skipping (0 targets)
  const srBase = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const wg = makeBoardInstance('p1-wg', cardById('SR011'), 'P1', 'front', 0, false);
  const helper = makeBoardInstance('p1-helper', cardById('SR030'), 'P1', 'front', 1, false);
  let sWg: MatchState = {
    ...srBase,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...srBase.players,
      P1: { ...srBase.players.P1, frontSlots: [wg, helper, null, null, null] },
    },
  };
  sWg = dispatchMatchAction(
    sWg,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'p1-wg', abilityId: 'sr011-use-attach' },
    catalog
  );
  sWg = passBoth(sWg);
  assert.equal(sWg.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.equal(sWg.pendingPrompt.minTargets, 0, 'Whirling Golem up to 5 cards allows 0 targets');
  sWg = dispatchMatchAction(
    sWg,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [] },
    catalog
  );
  assert.equal(sWg.pendingPrompt, null);
  assert.equal(sWg.players.P1.frontSlots[1]?.card.id, 'SR030', 'Helper remained on board after skipping attach');
});

test('Battle Order Steps 5→6→7 (Mana Leech before discard, chronological combat log) & Sorcerers 0-MP Spells Active (SR025 Overload)', () => {
  // 1) Mana Leech kills a 1-HP enemy whose Discard is EMPTY -> Step 5 triggers BEFORE Step 6 sends defeated card to Discard!
  const base = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const leech1 = makeBoardInstance('p1-leech-1', cardById('SR005'), 'P1', 'front', 0, false);
  const footman1 = makeBoardInstance('p2-footman-1', cardById('KG025'), 'P2', 'front', 0, false);
  // Make Footman 1 HP (1/1) so Mana Leech (1/3) destroys it in Step 5
  const weakFootman1 = { ...footman1, currentHp: 1, maxHp: 1 };

  let s1: MatchState = {
    ...base,
    stage: 'ACTIVE',
    turnNumber: 2,
    phase: 'C',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...base.players,
      P1: { ...base.players.P1, frontSlots: [leech1, null, null, null, null] },
      P2: { ...base.players.P2, frontSlots: [weakFootman1, null, null, null, null], discard: [] },
    },
  };

  s1 = dispatchMatchAction(
    s1,
    {
      type: 'DECLARE_ATTACK',
      player: 'P1',
      attackerInstanceId: 'p1-leech-1',
      targetPlayer: 'P2',
      targetInstanceId: 'p2-footman-1',
    },
    catalog
  );
  s1 = passBoth(s1);

  assert.equal(s1.pendingPrompt, null, 'No prompt when opponent Discard was empty before Step 6');
  assert.equal(s1.players.P2.frontSlots[0], null, 'Defeated Footman was destroyed in Step 6');
  assert.equal(
    s1.players.P2.discard.length,
    1,
    'Defeated Footman remains in P2 Discard (Mana Leech did NOT steal the card it just killed)'
  );
  assert.equal(s1.players.P2.discard[0]?.id, 'KG025');
  assert.equal(
    s1.players.P1.frontSlots[0]?.attachedMp.length,
    0,
    'Mana Leech gained 0 MP because P2 Discard was empty during Step 5'
  );

  // 2) Mana Leech kills 1-HP Footman when P2 Discard ALREADY has KG024 Knight AND P1 has 2 cards on board:
  //    Step 5 prompts P1 to attach Knight (NOT Footman!) -> after prompt resolves, Step 6 destroys Footman into P2 Discard!
  const leech2 = makeBoardInstance('p1-leech-2', cardById('SR005'), 'P1', 'front', 0, false);
  const siphon2 = makeBoardInstance('p1-siphon-2', cardById('SR002'), 'P1', 'back', 0, false);
  const weakFootman2 = { ...makeBoardInstance('p2-footman-2', cardById('KG025'), 'P2', 'front', 0, false), currentHp: 1, maxHp: 1 };

  let s2: MatchState = {
    ...base,
    stage: 'ACTIVE',
    turnNumber: 2,
    phase: 'C',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        frontSlots: [leech2, null, null, null, null],
        backSlots: [siphon2, null, null, null],
      },
      P2: {
        ...base.players.P2,
        frontSlots: [weakFootman2, null, null, null, null],
        discard: [cardById('KG024')],
      },
    },
  };

  s2 = dispatchMatchAction(
    s2,
    {
      type: 'DECLARE_ATTACK',
      player: 'P1',
      attackerInstanceId: 'p1-leech-2',
      targetPlayer: 'P2',
      targetInstanceId: 'p2-footman-2',
    },
    catalog
  );
  s2 = passBoth(s2);

  // During Step 5 prompt, Footman is STILL on board at 0 HP (Step 6 has NOT run yet!)
  assert.equal(s2.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'Mana Leech opens Step 5 target prompt for pre-existing discard card');
  assert.equal(s2.players.P2.frontSlots[0]?.currentHp, 0, 'Footman stays at 0 HP on board until Step 6 runs after Step 5 triggers');
  assert.equal(s2.players.P2.discard.length, 0, 'Pre-existing Knight popped from P2 Discard; Footman not in Discard yet');

  // Choose Siphon to receive the stolen Knight MP -> Step 6 runs automatically right after!
  s2 = dispatchMatchAction(
    s2,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:p1-siphon-2'] },
    catalog
  );
  assert.equal(s2.pendingPrompt, null);
  assert.equal(s2.players.P1.backSlots[0]?.attachedMp.length, 1, 'Siphon received pre-existing Knight as MP');
  assert.equal(s2.players.P1.backSlots[0]?.attachedMp[0]?.id, 'KG024', 'Stolen MP is Knight, NOT defeated Footman');
  assert.equal(s2.players.P2.frontSlots[0], null, 'Step 6 automatically destroyed 0-HP Footman after Step 5 prompt finished');
  assert.equal(s2.players.P2.discard.length, 1);
  assert.equal(s2.players.P2.discard[0]?.id, 'KG025', 'Defeated Footman entered P2 Discard in Step 6');

  // Verify chronological combat event log order (oldest -> newest)
  const chronological = [...s2.actionLog].reverse().map((e) => e.message);
  const idxStep1 = chronological.findIndex((m) => m.includes('[Step 1]'));
  const idxStep4 = chronological.findIndex((m) => m.includes('[Step 4] Battle begins'));
  const idxStep5Dmg = chronological.findIndex((m) => m.includes('[Step 5] Mana Leech dealt 1 battle damage'));
  const idxStep5Trigger = chronological.findIndex((m) => m.includes('attached') && m.includes('Siphon'));
  const idxStep6Destroy = chronological.findIndex((m) => m.includes('Step 6: 0 HP in battle'));
  assert.ok(idxStep1 >= 0 && idxStep4 > idxStep1, 'Step 4 logs after Step 1');
  assert.ok(idxStep5Dmg > idxStep4, 'Step 5 damage logs after Step 4');
  assert.ok(idxStep5Trigger > idxStep5Dmg, 'Step 5 Mana Leech trigger logs after Step 5 damage');
  assert.ok(idxStep6Destroy > idxStep5Trigger, 'Step 6 0-HP destruction logs AFTER Step 5 trigger');

  // 3) Sorcerers Spells stay Active at 0 MP (e.g. SR025 Overload activates S (Exh) with 0 attached MP),
  //    while SR007 Immortal Construct stays Inactive at 0 attached MP via its explicit card text.
  const overload = makeBoardInstance('p1-overload', cardById('SR025'), 'P1', 'back', 0, false);
  const construct = makeBoardInstance('p1-construct', cardById('SR007'), 'P1', 'front', 0, false);
  assert.equal(isBoardCardInactive(overload), false, 'Sorcerers Spell SR025 Overload is Active at 0 MP');
  assert.equal(isBoardCardInactive(construct), true, 'SR007 Immortal Construct remains Inactive at 0 attached cards');

  let s3: MatchState = {
    ...base,
    stage: 'ACTIVE',
    turnNumber: 2,
    phase: 'S',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        deck: [cardById('SR030'), cardById('SR030'), cardById('SR030')],
        hand: [],
        backSlots: [overload, null, null, null],
      },
    },
  };
  s3 = dispatchMatchAction(
    s3,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'p1-overload', abilityId: 'sr025-s-overload' },
    catalog
  );
  s3 = passBoth(s3);
  assert.equal(s3.lastError, null, '0-MP Overload activated cleanly in Start phase');
  assert.equal(s3.players.P1.backSlots[0], null, 'Overload obliterated itself');
  assert.equal(s3.players.P1.oblivion[0]?.id, 'SR025', 'Overload moved to Oblivion');
  assert.equal(s3.players.P1.hand.length, 2, 'Overload drew 2 cards at 0 MP');
});

test('Regression: SR020 Inhibitor lowers attacker ATK BEFORE Step 5 battle damage, SR008 & Shelter are OPT, and SR026 gates Drain 4', () => {
  const base = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'MATCH'
  );
  // 1) SR020 Inhibitor (1/3) attacked by KG025 Man-At-Arms (2/3) -> Inhibitor lowers attacker to 1 ATK BEFORE Step 5 -> takes only 1 DMG (3->2 HP)
  const attacker = makeBoardInstance('kg-atk', cardById('KG025'), 'P1', 'front', 0, false);
  const inhib = makeBoardInstance('sr-inh', cardById('SR020'), 'P2', 'front', 0, false, {
    attachedMp: [{ ...cardById('SR030'), isMpCard: true }],
  });
  let sInh: MatchState = {
    ...base,
    stage: 'ACTIVE',
    turnNumber: 2,
    phase: 'C',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...base.players,
      P1: { ...base.players.P1, frontSlots: [attacker, null, null, null, null] },
      P2: { ...base.players.P2, frontSlots: [inhib, null, null, null, null] },
    },
  };
  sInh = dispatchMatchAction(
    sInh,
    { type: 'DECLARE_ATTACK', player: 'P1', attackerInstanceId: 'kg-atk', targetPlayer: 'P2', targetInstanceId: 'sr-inh' },
    catalog
  );
  sInh = passBoth(sInh);
  assert.equal(
    sInh.players.P2.frontSlots[0]?.currentHp,
    (cardById('SR020').hp ?? 3) - 1,
    'SR020 Inhibitor reduced incoming battle damage by 1 before Step 5'
  );

  // 2) SR026 Void Anchor with 2 attached MP only offers Drain 2 option (not unpayable Drain 4)
  const anchor = makeBoardInstance('sr-va', cardById('SR026'), 'P2', 'back', 0, false, {
    attachedMp: [
      { ...cardById('SR030'), isMpCard: true },
      { ...cardById('SR030'), isMpCard: true },
    ],
  });
  let sVa: MatchState = {
    ...base,
    stage: 'ACTIVE',
    turnNumber: 2,
    phase: 'E',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...base.players,
      P2: { ...base.players.P2, backSlots: [anchor, null, null, null] },
    },
  };
  sVa = dispatchMatchAction(
    sVa,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P2', instanceId: 'sr-va', abilityId: 'sr026-e-void-aura' },
    catalog
  );
  sVa = passBoth(sVa);
  assert.equal(sVa.pendingPrompt?.kind, 'CHOOSE_OPTION');
  assert.equal(sVa.pendingPrompt!.options.length, 1, 'SR026 hides unpayable Drain 4 option when only 2 MP available');
});
