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
import {
  checkBeforeBecomeInactive,
  createInitialMatchState,
  dispatchMatchAction,
  getAttackLegality,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  isBoardCardInactive,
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

  // Put AR025 Opening Combatant (1/1) on P2 Front 0
  state = placeSandboxCard(state, 'P2', 'AR025', 'front', 0);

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

test('CN028 Chronite Blaster (Play) deals 2 damage and CN057 Respawner G (Auto) returns bottom discard', () => {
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

  // Put CN057 Respawner (Past -> Back!) on P1 Back 0 and seed P1 discard with a card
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
        discard: [cardById('KG025')],
      },
    },
  };

  // Advance D -> G: G (Auto) must fire automatically for Respawner!
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
  assert.equal(state.phase, 'G');
  assert.equal(state.players.P1.discard.length, 0, 'Respawner G (Auto) removed bottom card from discard');
  assert.equal(state.players.P1.hand.some((c) => c.id === 'KG025'), true, 'Respawner returned card to hand');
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
  assert.equal(isBoardCardInactive(siphon), true, 'Sorcerer Spell with 0 attached MP starts Inactive');
  assert.equal(getHandMpCardsCount(state.players.P1), 2);

  // Attach 1 MP card from hand directly onto Siphon -> becomes Active!
  const mpIdx = state.players.P1.hand.findIndex((c) => Boolean(c.isMpCard));
  assert.ok(mpIdx >= 0);
  state = dispatchMatchAction(
    state,
    { type: 'ATTACH_MP_TO_BOARD_CARD', player: 'P1', handIndex: mpIdx, targetInstanceId: siphon.instanceId },
    catalog
  );
  assert.equal(state.players.P1.backSlots[0]?.attachedMp.length, 1);
  assert.equal(isBoardCardInactive(state.players.P1.backSlots[0]!), false, 'Attaching MP activates Siphon');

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

  // Place SR007 Immortal Construct in P1 Front 0 -> starts at 0 MP (Inactive, null/null)
  state = placeSandboxCard(state, 'P1', 'SR007', 'front', 0);
  const constructId = state.players.P1.frontSlots[0]!.instanceId;
  assert.equal(isBoardCardInactive(state.players.P1.frontSlots[0]!), true);
  assert.equal(getEffectiveBoardAtk(state, 'P1', state.players.P1.frontSlots[0]!), null);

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
  // Put SR009 Dispel on P2 Back 0 with 5 attached MP (Drain 5 -> Destroy a card) and target P1's Back Spell!
  const p2Dispel = makeBoardInstance('p2-dispel-1', cardById('SR009'), 'P2', 'back', 0, false, {
    attachedMp: Array.from({ length: 5 }, () => ({ ...cardById('SR001'), isMpCard: true })),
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


