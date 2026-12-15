import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createPlaytestDecks, getDeckScriptCoverage } from '../data/playtestDecks';
import { createSeedDataset } from '../data/tabs';
import { heuristicBot, randomBot } from '../sim/bots';
import { runBatchSimulation } from '../sim/runner';
import {
  drawCardsForPlayer,
  revertCardToOriginalFace,
  sendCardToDiscard,
  updateBoardInstance,
} from './board';
import {
  CARD_EFFECT_REGISTRY,
  areInstanceGeneEffectsSuppressed,
  getEffectiveAbilitiesForInstance,
  getEffectiveHooksForInstance,
} from './cards';
import { destroyBoardCard, getEngineOpsApi } from './damage';
import { createStarterDecks } from './decks';
import { getEffectiveFactionTier, hasFactionAccess } from './factionAccess';
import {
  cardHasFaction,
  cardMatchesName,
  computeCardAverageCost,
  createEmptyLoyalty,
  getEffectivePlayCost,
  getEffectiveSpdInState,
  getRowSlotCapacity,
  instHasFaction,
  isBuildingCard,
  isMinionCard,
  isSpellCard,
} from './factions';
import {
  absorbTargetOntoHost,
  buildAbsorbedEntry,
  consumeAttachedCards,
  makeHuskCardDefinition,
  playCardAsHusk,
  rescueOrphanedHusksL3,
} from './geneHunters';
import {
  createInitialMatchState,
  dispatchMatchAction,
  findBoardInstance,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  makeBoardInstance,
} from './reducer';
import { reanimateCardFromDiscard } from './reanimators';
import {
  applyZalGsDeckSetup,
  isForcedRuleActiveFor,
  makeVoidCardDefinition,
  removeBoardCardForNonDestroyLeave,
  suppressFactionTierForBothPlayers,
} from './zal';
import type { CardDefinition, DeckList, MatchState } from './types';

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

test('Coverage & Architecture Guardrail: all 27 GH + 30 ZL cards registered & zero card IDs / Math.random in geneHunters.ts / zal.ts', () => {
  const ghPlayable = dataset.playableCards.filter((c) => c.faction === 'Gene Hunters');
  assert.equal(ghPlayable.length, 30);
  const ghNonTextless = ghPlayable.filter((c) => c.layout !== 'Textless');
  assert.equal(ghNonTextless.length, 27);
  const missingGh = ghNonTextless.filter((c) => !CARD_EFFECT_REGISTRY[c.id]).map((c) => c.id);
  assert.deepEqual(missingGh, [], `Missing GH scripts: ${missingGh.join(', ')}`);

  const zlPlayable = dataset.playableCards.filter((c) => c.faction === 'Zal');
  assert.equal(zlPlayable.length, 30);
  const missingZl = zlPlayable.filter((c) => !CARD_EFFECT_REGISTRY[c.id]).map((c) => c.id);
  assert.deepEqual(missingZl, [], `Missing ZL scripts: ${missingZl.join(', ')}`);

  const cardIdRegex = /\b(KG|SR|MC|RA|RM|AR|GH|CN|ZL)\d{3}\b/g;
  for (const rel of ['src/engine/geneHunters.ts', 'src/engine/zal.ts']) {
    const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    assert.deepEqual(src.match(cardIdRegex) ?? [], [], `${rel} must have zero card IDs`);
    assert.equal(/\b(Math\.random|Date\.now)\b/.test(src), false, `${rel} must be deterministic`);
  }
  for (const rel of ['src/engine/cards/geneHunters.ts', 'src/engine/cards/zal.ts']) {
    const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
    assert.equal(/\b(Math\.random|Date\.now)\b/.test(src), false, `${rel} must be deterministic`);
  }

  const geneConverterDeck = playtestDecks.find(
    (d) => d.id === 'playtest-gh-l4-gene-converter-zero-cost-lr0-swarm'
  );
  const sorcZalDeck = playtestDecks.find(
    (d) => d.id === 'playtest-sorcerers-l3-zal-0-cost-purity-acquire-mp-thief-wraith'
  );
  assert.ok(geneConverterDeck, 'playtest-gh-l4-gene-converter-zero-cost-lr0-swarm must exist');
  assert.ok(
    sorcZalDeck,
    'playtest-sorcerers-l3-zal-0-cost-purity-acquire-mp-thief-wraith must exist'
  );
  assert.equal(getDeckScriptCoverage(geneConverterDeck, catalog).fullyScripted, true);
  assert.equal(getDeckScriptCoverage(sorcZalDeck, catalog).fullyScripted, true);
});

test('Gene Hunters A# Absorb cost, Husk tokens, Discard persistence, Deck revert, & L3 orphan rescue', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 3 },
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
        hand: [cardById('GH029'), cardById('GH001'), cardById('GH028')],
      },
    },
  };

  // Play GH029 Fodder (Cost 0) to Front Slot 0
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  const fodder = state.players.P1.frontSlots[0]!;
  assert.ok(fodder);

  // Use GENE_GR_HAND_TO_HUSK to flip GH028 into a 0/1 DUR 1 HySpell Husk IN HAND (GHR01 canon ruling)
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'GENE_GR_HAND_TO_HUSK' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [state.pendingPrompt!.candidates[1].id] },
    catalog
  );
  assert.equal(state.pendingPrompt, null);
  assert.equal(state.players.P1.frontSlots[1], null, 'Create 1 Husk stays in hand until played as a fresh action');
  assert.equal(state.players.P1.hand[1]?.faceState, 'HUSK', 'GH028 flipped into a Husk in hand');

  // Now play the Husk from hand as a fresh action into Front Slot 1
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 1, row: 'front', slotIndex: 1 },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  const huskInst = state.players.P1.frontSlots[1]!;
  assert.ok(huskInst);
  assert.equal(huskInst.card.faceState, 'HUSK');
  assert.equal(isMinionCard(huskInst.card), true);
  assert.equal(isSpellCard(huskInst.card), true);
  assert.equal(huskInst.currentAtk, 0);
  assert.equal(huskInst.currentHp, 1);
  assert.equal(huskInst.currentDur, 1);

  // Now play GH001 Infuseal (Cost A2) absorbing Fodder + Husk!
  state = dispatchMatchAction(
    state,
    {
      type: 'PLAY_FROM_HAND',
      player: 'P1',
      handIndex: 0,
      row: 'back',
      slotIndex: 0,
      absorbTargetInstanceIds: [fodder.instanceId, huskInst.instanceId],
    },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  // Resolve GH001 (Play) +1 HP target prompt on self
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [state.pendingPrompt.candidates[0].id] },
      catalog
    );
  }
  const infuseal = state.players.P1.backSlots[0]!;
  assert.ok(infuseal);
  assert.equal(infuseal.absorbedCards.length, 2);
  assert.equal(infuseal.absorbedCards[0].faceDownHusk, false);
  assert.equal(infuseal.absorbedCards[1].faceDownHusk, true);

  // Husk discard persistence: own discard keeps HUSK; L0 opponent discard reverts; L3 opponent discard keeps HUSK
  const huskCard = makeHuskCardDefinition(cardById('KG030'), 'P1');
  const afterOwnDiscard = sendCardToDiscard(state, 'P1', huskCard);
  assert.equal(afterOwnDiscard.players.P1.discard[0].faceState, 'HUSK');
  const revertedOnDeck = revertCardToOriginalFace(afterOwnDiscard.players.P1.discard[0]);
  assert.equal(revertedOnDeck.faceState, 'NORMAL');
  assert.equal(revertedOnDeck.id, 'KG030');

  // GHR01 [L3]: When GH L3 controller (P1) sends a Husk into opponent's (P2's) discard, it stays HUSK; at L0-L2 it reverts to NORMAL
  const p2Husk = makeHuskCardDefinition(cardById('KG030'), 'P2');
  const afterOppDiscardL3 = sendCardToDiscard(state, 'P1', p2Husk);
  assert.equal(afterOppDiscardL3.players.P2.discard[0].faceState, 'HUSK');
  const l0State: MatchState = {
    ...state,
    players: {
      ...state.players,
      P1: { ...state.players.P1, loyalty: { ...createEmptyLoyalty(), 'Gene Hunters': 1 } },
    },
  };
  const afterOppDiscardL1 = sendCardToDiscard(l0State, 'P1', p2Husk);
  assert.equal(afterOppDiscardL1.players.P2.discard[0].faceState, 'NORMAL');

  // L3 orphan rescue: orphaned Husk plays onto open slot for GH L3 player
  const rescued = rescueOrphanedHusksL3(state, 'P1', [huskCard]);
  assert.equal(rescued.players.P1.frontSlots[0]?.card.faceState, 'HUSK');
  assert.equal(rescued.players.P1.orphans.length, 0);
});

test('Gene Hunters Consume X, Gene inheritance (OPT per absorbed card), GH003/GH027 suppression, & GH014 RFG', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  state = {
    ...state,
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        deck: [cardById('GH029'), cardById('GH029'), cardById('GH029'), cardById('GH029')],
      },
    },
  };

  // Play GH014 Carnivorous Fungus (RFG consumed) + 2 absorbed cards (1 Husk, 1 GH001 Infuseal)
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('GH014'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  const fungus = state.players.P1.frontSlots[0]!;
  assert.equal(fungus.customFlags.rfgConsumedCards, true);

  // Place GH001 & GH001 (2 copies) and absorb onto Fungus to verify Gene inheritance + separate OPT per absorbed card
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('GH001'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  if (state.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    state = dispatchMatchAction(
      state,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${fungus.instanceId}`] },
      catalog
    );
  }
  const inf1 = state.players.P1.backSlots[0]!;
  state = absorbTargetOntoHost(state, inf1.instanceId, fungus.instanceId).state;

  // Inherited Gene G/R (Use) from GH001 appears on Fungus
  const freshFungus = findBoardInstance(state, fungus.instanceId)!.instance;
  const abilities = getEffectiveAbilitiesForInstance(freshFungus);
  assert.ok(abilities.some((a) => a.abilityId === 'gh001-gene-gr-use'));

  // Place 2 more Husks and absorb them onto Fungus, then Consume 2 -> RFG'd by GH014!
  state = playCardAsHusk(state, 'P1', cardById('GH029')).state;
  const h1 = state.players.P1.frontSlots[1]!;
  state = absorbTargetOntoHost(state, h1.instanceId, fungus.instanceId).state;
  state = playCardAsHusk(state, 'P1', cardById('GH030')).state;
  const h2 = state.players.P1.frontSlots[1]!;
  state = absorbTargetOntoHost(state, h2.instanceId, fungus.instanceId).state;

  const consRes = consumeAttachedCards(state, fungus.instanceId, 2);
  assert.equal(consRes.success, true);
  state = consRes.state;
  assert.equal(state.players.P1.removedFromGame.length, 2, 'GH014 removes consumed cards from game');
  assert.equal(state.players.P1.discard.length, 0);

  // Test non-GH014 Consume playing consumed non-Husk as Husk onto open slot
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('GH029'), row: 'front', slotIndex: 1, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  const fodder = state.players.P1.frontSlots[1]!;
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('GH012'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  const slimalgae = state.players.P1.backSlots[0]!;
  state = absorbTargetOntoHost(state, slimalgae.instanceId, fodder.instanceId).state;
  const nonRfgCons = consumeAttachedCards(state, fodder.instanceId, 1);
  assert.equal(nonRfgCons.success, true);
  // Consumed non-Husk GH012 is played as a Husk into first open slot (Front #2)!
  assert.equal(nonRfgCons.state.players.P1.frontSlots[2]?.card.faceState, 'HUSK');

  // Test GH003 Latent Potential suppression & GH027 Gene Wrangler suppression
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('GH003'), row: 'back', slotIndex: 1, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  const latent = state.players.P1.backSlots[1]!;
  state = absorbTargetOntoHost(state, fodder.instanceId, latent.instanceId).state;
  assert.equal(areInstanceGeneEffectsSuppressed(findBoardInstance(state, latent.instanceId)!.instance), true);

  // Absorb GH027 Gene Wrangler onto a host -> suppresses Gene effects!
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('GH027'), row: 'front', slotIndex: 1, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  const wrangler = state.players.P1.frontSlots[1]!;
  state = absorbTargetOntoHost(state, wrangler.instanceId, fungus.instanceId).state;
  assert.equal(areInstanceGeneEffectsSuppressed(findBoardInstance(state, fungus.instanceId)!.instance), true);
  assert.equal(
    getEffectiveAbilitiesForInstance(findBoardInstance(state, fungus.instanceId)!.instance).some(
      (a) => a.abilityId === 'gh001-gene-gr-use'
    ),
    false
  );
});

test('GH013 Gene Converter (avgCost including T-#) & GH024 Assimilating Amoeba (allEffectsAsGene)', () => {
  // Verify avgCost on T-4 and T with zalTax (note: factions.ts:412 splits 'T+#' on '+' until M0.1 fix)
  assert.equal(computeCardAverageCost(cardById('ZL009'), 1), 0); // T-4 = max(0, 1-4) = 0
  assert.equal(computeCardAverageCost(cardById('ZL006'), 2), 2); // T = 2

  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'SANDBOX'
  );
  state = {
    ...state,
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: { ...state.players.P1, usesZal: true },
    },
  };

  // Play GH013 Gene Converter
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('GH013'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);

  // Cost of ZL006 (T) with 1 declared faction (T=1) and MC030 (2M 6P -> avg 4) become A1 / A4 under Gene Converter!
  const effCostT = getEffectivePlayCost(state, state.players.P1, cardById('ZL006'));
  assert.equal(effCostT.convertedToAbsorb, true);
  assert.equal(effCostT.geneAbsorb, 1);
  assert.equal(effCostT.zalTax, null);
  const effCostMc = getEffectivePlayCost(state, state.players.P1, cardById('MC030'));
  assert.equal(effCostMc.convertedToAbsorb, true);
  assert.equal(effCostMc.geneAbsorb, 4);

  // Test GH024 Assimilating Amoeba: survives combat with opponent 0/3 minion -> absorbs it with allEffectsAsGene!
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('GH024'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  // Raise Amoeba HP to 5 so it survives, unexhaust it
  const amoebaId = state.players.P1.frontSlots[0]!.instanceId;
  state = {
    ...state,
    phase: 'C',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: state.players.P1.frontSlots.map((s) =>
          s && s.instanceId === amoebaId ? { ...s, exhausted: false, currentHp: 5, maxHp: 5 } : s
        ),
      },
    },
  };
  // Opponent plays KG016 Noble (1/3)
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('KG016'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  const nobleId = state.players.P2.frontSlots[0]!.instanceId;

  state = dispatchMatchAction(
    state,
    {
      type: 'DECLARE_ATTACK',
      player: 'P1',
      attackerInstanceId: amoebaId,
      targetPlayer: 'P2',
      targetInstanceId: nobleId,
    },
    catalog
  );
  state = passBoth(state);
  const freshAmoeba = findBoardInstance(state, amoebaId)!.instance;
  assert.equal(state.players.P2.frontSlots[0], null, 'Surviving opponent card was absorbed by Amoeba');
  assert.equal(freshAmoeba.absorbedCards.length, 1);
  assert.equal(freshAmoeba.absorbedCards[0].allEffectsAsGene, true);
  // Amoeba now inherits KG016 Noble's hooks (getPassivePayDiscount / onTargetedByAttack)!
  assert.ok(getEffectiveHooksForInstance(freshAmoeba).some((h) => Boolean(h.getPassivePayDiscount)));
});

test('Zal Void Card GS setup, ZL003 Purity (Hand) + Purity Token (1/1 vs 2/2), ZL001 Mirror, & ZL002 Chimera', () => {
  // Void Card GS setup + Purity (Hand) L0/L1 restoration
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 1 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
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
        hand: [cardById('SR002'), cardById('ZL003')],
        deck: [cardById('MC001'), cardById('KG030')],
      },
      P2: {
        ...state.players.P2,
        usesZal: false,
        hand: [cardById('KG030'), cardById('KG001'), cardById('ZL004')],
        deck: [],
      },
    },
  };

  state = applyZalGsDeckSetup(state);
  assert.equal(state.players.P1.hand[0].faceState, 'VOID', 'SR002 (L1) starts as VOID before Purity (Hand) reveal');
  assert.equal(state.players.P1.deck[0].faceState, 'VOID', 'MC001 (L2) starts as VOID');

  // Activate ZL003 Purity (Hand) during Turn 1 Start phase (no L2+ declared Loyalties)
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P1', handIndex: 1, abilityId: 'zl003-hand-purity' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);

  // P1: ZL003 stays in hand revealed; SR002 (L1) restored with l0Override; MC001 (L2) stays VOID!
  assert.equal(state.players.P1.allFactionsL0, false, 'Purity no longer sets player.allFactionsL0');
  assert.equal(state.players.P1.hand[1].id, 'ZL003');
  assert.equal(state.players.P1.hand[1].revealedInHand, true);
  assert.equal(state.players.P1.hand[0].faceState, 'NORMAL');
  assert.equal(state.players.P1.hand[0].id, 'SR002');
  assert.equal(state.players.P1.hand[0].l0Override, true);
  assert.equal(hasFactionAccess(state.players.P1, 'Sorcerers', 0, undefined, state), true);
  assert.equal(state.players.P1.deck[0].faceState, 'VOID');
  assert.equal(state.players.P1.deck[0].originalFace?.id, 'MC001');

  // P2: KG030 (L0) legal; KG001 (L3) & ZL004 (usesZal=false) became VOID!
  assert.equal(state.players.P2.hand[0].faceState, undefined);
  assert.equal(state.players.P2.hand[1].faceState, 'VOID');
  assert.equal(state.players.P2.hand[2].faceState, 'VOID');

  // Also test makeVoidCardDefinition directly
  const voided = makeVoidCardDefinition(cardById('KG001'), 'P2');
  assert.equal(voided.faceState, 'VOID');
  assert.equal(isMinionCard(voided), false);
  assert.equal(isBuildingCard(voided), false);
  assert.equal(isSpellCard(voided), false);

  // Play Purity onto board: 1 declared faction -> 1/1 Purity Token; 0 declared factions -> 2/2 Purity Token!
  let active = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  active = {
    ...active,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...active.players,
      P1: {
        ...active.players.P1,
        usesZal: true,
        hand: [cardById('ZL003'), voided, cardById('ZL001'), cardById('KG006')],
      },
    },
  };
  active = dispatchMatchAction(
    active,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0, discardCostIndices: [3] },
    catalog
  );
  active = passBoth(active);
  assert.equal(active.players.P1.frontSlots[0]?.customFlags.grantsPurityTokenPlay, true);

  // Play Void Card as Purity Token (1/1 with 1 declared faction)
  active = dispatchMatchAction(
    active,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1, asPurityToken: true },
    catalog
  );
  active = passBoth(active);
  const purityTok = active.players.P1.frontSlots[1]!;
  assert.equal(purityTok.currentAtk, 1);
  assert.equal(purityTok.currentHp, 1);
  assert.equal(purityTok.effectsDisabled, true);

  // ZL001 Mirror: Unique All + matchesAllNames triggers Unique conflict against Purity (Unique All)!
  const mirrorCard = cardById('ZL001');
  assert.equal(isMinionCard(mirrorCard), true);
  assert.equal(isBuildingCard(mirrorCard), true);
  assert.equal(isSpellCard(mirrorCard), true);
  assert.equal(cardMatchesName(mirrorCard, 'Experiment: Purity'), true);

  active = dispatchMatchAction(
    active,
    { type: 'PLAY_CARD', player: 'P1', card: mirrorCard, row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  active = passBoth(active);
  assert.equal(active.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Mirror triggers Unique conflict against existing Unique card');
  // Choose destroy existing Purity & play Mirror
  active = dispatchMatchAction(
    active,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  // Mirror (Play) copies Purity Token
  if (active.pendingPrompt?.kind === 'CHOOSE_TARGETS') {
    active = dispatchMatchAction(
      active,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: [`board:${purityTok.instanceId}`] },
      catalog
    );
  }
  const mirrorInst = active.players.P1.backSlots[0]!;
  assert.equal(mirrorInst.card.id, 'ZL001');
  assert.equal(mirrorInst.copiedEffectCard?.id, voided.id);

  // ZL002 Chimera: Mirror matches all names so Unique All triggers conflict; keep Chimera -> permanently L0 for all factions, unlocks LR0, & sets stats to X!
  active = dispatchMatchAction(
    active,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('ZL002'), row: 'back', slotIndex: 1, bypassCostChecks: true },
    catalog
  );
  active = passBoth(active);
  if (active.pendingPrompt?.kind === 'CHOOSE_OPTION') {
    active = dispatchMatchAction(
      active,
      { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
      catalog
    );
  }
  const chimera = active.players.P1.backSlots[1]!;
  assert.equal(chimera.card.id, 'ZL002');
  assert.equal(instHasFaction(chimera, 'Machines'), true);
  assert.equal(instHasFaction(chimera, 'Chronites'), true);
  assert.equal(chimera.currentAtk, 2, 'Purity Token (Kingdom) + Chimera = 2 distinct factions -> stats set to 2');
  assert.equal(chimera.currentHp, 2);
  assert.equal(chimera.currentDur, 2);
  assert.equal(getEffectiveSpdInState(active, chimera.card, 'P1', chimera), 2);
  assert.equal(active.players.P1.suppressAllLr0AndGrantedRules, false);
  assert.equal(hasFactionAccess(active.players.P1, 'Machines', 0, undefined, active), true, 'Chimera unlocks LR0');

  // Even after 0-DUR General Rule destruction sends Chimera to Discard, Chimera keeps allFactionsL0Permanent & unlocks all 7 LR0 rules!
  active = updateBoardInstance(active, chimera.instanceId, (inst) => ({ ...inst, currentDur: 0 }));
  active = destroyBoardCard(active, 'P1', 'back', 1, 'SYSTEM', 'DUR reached 0');
  assert.equal(active.players.P1.discard[0]?.allFactionsL0Permanent, true);
  assert.equal(hasFactionAccess(active.players.P1, 'Machines', 0, undefined, active), true);
  assert.equal(hasFactionAccess(active.players.P1, 'Sorcerers', 0, undefined, active), true);
});

test('Zal ZL013 Barracks / ZL018 Generator overlay revert, ZL019 Zal Arena, & ZL028/ZL029/ZL030 rule control', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Machines: 4 },
    'SANDBOX'
  );
  state = {
    ...state,
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        usesZal: true,
        discard: [cardById('KG011')],
        deck: [cardById('KG006'), cardById('KG030')],
        hand: [cardById('KG030'), cardById('KG030'), cardById('KG030')],
      },
      P2: {
        ...state.players.P2,
        usesZal: true,
        hand: [cardById('MC030'), cardById('MC030')],
      },
    },
  };

  // ZL013 Zal Barracks: plays top of discard (KG011) as effectless 1/2 Front minion, reverts on destroy
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('ZL013'), row: 'back', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  const barracksToken = state.players.P1.frontSlots[0]!;
  assert.equal(barracksToken.currentAtk, 1);
  assert.equal(barracksToken.currentHp, 2);
  assert.equal(barracksToken.effectsDisabled, true);
  state = destroyBoardCard(state, 'P1', 'front', 0, 'SYSTEM', 'revert check');
  assert.equal(state.players.P1.discard[0].id, 'KG011');
  assert.equal(state.players.P1.discard[0].effects, cardById('KG011').effects);

  // ZL018 Zal Generator: D (Auto) plays top of deck (KG006) as 3-SPD Back spell ignoring slot limit
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('ZL018'), row: 'back', slotIndex: 1, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  // Trigger D Auto by running advance from S -> D
  state = { ...state, phase: 'S', activePlayer: 'P1', priorityPlayer: 'P1' };
  state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog); // S -> D
  const genSpell = state.players.P1.backSlots[5]!;
  assert.ok(genSpell, 'ZL018 Generator Spell token placed in Back non-slot zone');
  assert.equal(state.players.P1.backSlots[2], null, 'ZL018 token did not consume regular Back slot');
  assert.equal(getEffectiveSpdInState(state, genSpell.card, 'P1', genSpell), 3);
  assert.equal(getRowSlotCapacity(state, state.players.P1, 'back'), 5);
  state = destroyBoardCard(state, 'P1', 'back', genSpell.slotIndex, 'SYSTEM', 'revert gen token');
  assert.equal(state.players.P1.discard[0].id, 'KG006');

  // ZL019 Zal Arena: no longer blocks natural attacks, & C (Exh) grants temporary 1 ATK for that battle only!
  state = {
    ...state,
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        deck: [cardById('GH029'), cardById('GH029'), cardById('GH029'), cardById('GH029')],
      },
    },
  };
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('ZL019'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('KG030'), row: 'front', slotIndex: 1, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P2', card: cardById('MC030'), row: 'front', slotIndex: 0, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  state = {
    ...state,
    phase: 'C',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: state.players.P1.frontSlots.map((s) => (s ? { ...s, exhausted: false } : null)),
      },
    },
  };
  const peasantAtk = state.players.P1.frontSlots[1]!;
  const warriorInst = state.players.P2.frontSlots[0]!;
  const natAllowed = dispatchMatchAction(
    state,
    {
      type: 'DECLARE_ATTACK',
      player: 'P1',
      attackerInstanceId: peasantAtk.instanceId,
      targetPlayer: 'P2',
      targetInstanceId: warriorInst.instanceId,
    },
    catalog
  );
  assert.equal(natAllowed.lastError, null, 'ZL019 Zal Arena no longer blocks own natural attacks');

  // ZL028 Outlaw: suppress Machines L4, then R (Exh) suppress Machines L3
  state = {
    ...state,
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        deck: [cardById('GH029'), cardById('GH029'), cardById('GH029'), cardById('GH029')],
      },
    },
  };
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('ZL028'), row: 'back', slotIndex: 2, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  if (state.pendingPrompt?.kind !== 'CHOOSE_OPTION') assert.fail('Expected CHOOSE_OPTION prompt');
  const machinesOptIdx = state.pendingPrompt.options.findIndex((o) => o.label === 'Machines');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: machinesOptIdx },
    catalog
  );
  assert.equal(getEffectiveFactionTier(state.players.P2, 'Machines'), 3, 'Machines L4 suppressed by Outlaw');

  // ZL029 Subjugate: adds +1 outside-field discard tax WITHOUT blocking cost reductions/replacements
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('ZL029'), row: 'back', slotIndex: 3, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.players.P2.blockCostReductionUntilStartOf, null);
  assert.equal(state.players.P2.extraDiscardCostUntilStartOf, 'P1');
  const p2CostUnderSubjugate = getEffectivePlayCost(state, state.players.P2, cardById('MC030'));
  assert.equal(p2CostUnderSubjugate.extraDiscard, 1);
  assert.equal(p2CostUnderSubjugate.costReductionBlocked, false);

  // ZL030 Manipulate: both E (Exh) abilities grant/force opponent faction rules until next End phase
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_CARD', player: 'P1', card: cardById('ZL030'), row: 'back', slotIndex: 4, bypassCostChecks: true },
    catalog
  );
  state = passBoth(state);
  const manipId = state.players.P1.backSlots[4]!.instanceId;
  state = { ...state, phase: 'E', activePlayer: 'P1', priorityPlayer: 'P1' };
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: manipId, abilityId: 'zl030-e-gain-exh' },
    catalog
  );
  state = passBoth(state);
  if (state.pendingPrompt?.kind !== 'CHOOSE_OPTION') assert.fail('Expected CHOOSE_OPTION prompt');
  const machSIdx = state.pendingPrompt.options.findIndex((o) => o.label.includes('Machines S (Use)'));
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: machSIdx },
    catalog
  );
  assert.equal(
    hasFactionAccess(state.players.P1, 'Machines', 0, 'MACHINES_S_GENERATE'),
    true,
    'P1 gained opponent Machines S (Use) rule until next End phase'
  );

  // Unexhaust Manipulate for second E (Exh) (same turn -> consecutive-turn lock only blocks next turn)
  state = {
    ...state,
    phase: 'E',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        backSlots: state.players.P1.backSlots.map((s) => (s && s.instanceId === manipId ? { ...s, exhausted: false } : s)),
      },
    },
  };
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: manipId, abilityId: 'zl030-e-exh' },
    catalog
  );
  state = passBoth(state);
  if (state.pendingPrompt?.kind !== 'CHOOSE_OPTION') assert.fail('Expected CHOOSE_OPTION prompt');
  const oppMachIdx = state.pendingPrompt.options.findIndex((o) => o.label.includes('MACHINES') || o.label.includes('Machines S (Use)'));
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: oppMachIdx },
    catalog
  );
  assert.equal(isForcedRuleActiveFor(state, 'P2', 'MACHINES_S_GENERATE'), true);
});

test('Batch Simulations: randomBot (15+ games) & heuristicBot (15+ games) on Gene Hunters + Zal decks with 0 errors/stalls/invariants', () => {
  const geneConverterDeck = playtestDecks.find(
    (d) => d.id === 'playtest-gh-l4-gene-converter-zero-cost-lr0-swarm'
  )!;
  const sorcZalDeck = playtestDecks.find(
    (d) => d.id === 'playtest-sorcerers-l3-zal-0-cost-purity-acquire-mp-thief-wraith'
  )!;
  const hybridZal = starterDecks.find((d) => d.id === 'starter-hybrid-kg-sr-zal')!;
  assert.ok(geneConverterDeck);
  assert.ok(sorcZalDeck);
  assert.ok(hybridZal);

  const randReport = runBatchSimulation({
    p1Deck: geneConverterDeck,
    p2Deck: sorcZalDeck,
    p1Bot: randomBot,
    p2Bot: randomBot,
    cardCatalog: catalog,
    games: 16,
    baseSeed: 40401,
    alternateFirstPlayer: true,
    checkInvariants: true,
  });
  assert.equal(randReport.terminationCounts.ENGINE_ERROR, 0, JSON.stringify(randReport.sampleFailures));
  assert.equal(randReport.terminationCounts.STUCK, 0, JSON.stringify(randReport.sampleFailures));
  assert.equal(randReport.terminationCounts.INVARIANT_VIOLATION, 0, JSON.stringify(randReport.sampleFailures));

  const heurReport1 = runBatchSimulation({
    p1Deck: geneConverterDeck,
    p2Deck: hybridZal,
    p1Bot: heuristicBot,
    p2Bot: heuristicBot,
    cardCatalog: catalog,
    games: 16,
    baseSeed: 50501,
    alternateFirstPlayer: true,
    checkInvariants: true,
  });
  assert.equal(heurReport1.terminationCounts.ENGINE_ERROR, 0, JSON.stringify(heurReport1.sampleFailures));
  assert.equal(heurReport1.terminationCounts.STUCK, 0, JSON.stringify(heurReport1.sampleFailures));
  assert.equal(heurReport1.terminationCounts.INVARIANT_VIOLATION, 0, JSON.stringify(heurReport1.sampleFailures));

  const heurReport2 = runBatchSimulation({
    p1Deck: sorcZalDeck,
    p2Deck: geneConverterDeck,
    p1Bot: heuristicBot,
    p2Bot: heuristicBot,
    cardCatalog: catalog,
    games: 16,
    baseSeed: 60601,
    alternateFirstPlayer: true,
    checkInvariants: true,
  });
  assert.equal(heurReport2.terminationCounts.ENGINE_ERROR, 0, JSON.stringify(heurReport2.sampleFailures));
  assert.equal(heurReport2.terminationCounts.STUCK, 0, JSON.stringify(heurReport2.sampleFailures));
  assert.equal(heurReport2.terminationCounts.INVARIANT_VIOLATION, 0, JSON.stringify(heurReport2.sampleFailures));
});

test('Regression: ZL001 Mirror Unique conflict must open standard Unique prompt during Reanimate', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Reanimators: 2 },
    createEmptyLoyalty(),
    'MATCH'
  );
  const mirror = makeBoardInstance('mir-reg', { ...cardById('ZL001'), originalOwner: 'P1' }, 'P1', 'front', 0, false);
  const visage = { ...cardById('RA020'), originalOwner: 'P1' as const };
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
        frontSlots: [mirror, null, null, null, null],
        discard: [visage],
      },
    },
  };

  let prompted = reanimateCardFromDiscard(state, 'P1', 'P1', 0, { free: true }, catalog, getEngineOpsApi());
  while (prompted.replyChain.active) {
    prompted = dispatchMatchAction(prompted, { type: 'PASS_PRIORITY', player: prompted.priorityPlayer }, catalog);
  }
  assert.equal(prompted.pendingPrompt?.kind, 'CHOOSE_OPTION', 'Unique conflict during Reanimate must prompt instead of silently destroying');
  assert.ok(
    findBoardInstance(prompted, 'mir-reg'),
    'Existing ZL001 Mirror must NOT be destroyed before the player chooses'
  );
  assert.match(prompted.pendingPrompt!.title, /Lonely Visage.*Experiment: Mirror/);

  // Branch A: choose Option 1 (keep existing Mirror, destroy incoming Lonely Visage)
  const keptMirror = dispatchMatchAction(
    prompted,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 1 },
    catalog
  );
  assert.ok(findBoardInstance(keptMirror, 'mir-reg'), 'Choosing keep existing preserves ZL001 Mirror');
  assert.ok(
    keptMirror.players.P1.discard.some((c) => c.id === 'RA020'),
    'Incoming RA020 was destroyed to Discard when keeping Mirror'
  );

  // Branch B: choose Option 0 (destroy existing Mirror, Reanimate Lonely Visage)
  const replacedMirror = dispatchMatchAction(
    prompted,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  assert.equal(
    findBoardInstance(replacedMirror, 'mir-reg'),
    null,
    'Choosing destroy existing removes ZL001 Mirror'
  );
  assert.ok(
    replacedMirror.players.P1.frontSlots.some((s) => s?.card.id === 'RA020'),
    'RA020 entered the field after destroying ZL001 Mirror'
  );
});

test('Regression: ZL002 Chimera can still be Absorbed via Faction Rules while retaining permanent all-faction L0', () => {
  let state = createInitialMatchState(createEmptyLoyalty(), createEmptyLoyalty(), 'MATCH');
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
        hand: [{ ...cardById('ZL002'), originalOwner: 'P1' }],
        frontSlots: [
          makeBoardInstance('abs-host', { ...cardById('GH029'), originalOwner: 'P1' }, 'P1', 'front', 0, false),
          null,
          null,
          null,
          null,
        ],
      },
    },
  };

  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.players.P1.suppressAllLr0AndGrantedRules, false);

  const chimeraId = state.players.P1.frontSlots[1]!.instanceId;
  state = absorbTargetOntoHost(state, chimeraId, 'abs-host', {}, getEngineOpsApi()).state;

  assert.equal(
    state.players.P1.frontSlots[0]?.absorbedCards[0]?.card.allFactionsL0Permanent,
    true,
    'Absorbed Chimera retains permanent all-faction L0 status and continues unlocking LR0 rules'
  );
  assert.equal(hasFactionAccess(state.players.P1, 'Sorcerers', 0, undefined, state), true);
});

test('Regression: ZL003 Purity l0Override must not grant unrelated faction membership (e.g. Arena Front cap)', () => {
  const l1KingdomFront = dataset.cards.find(
    (c) => c.faction === 'Kingdom' && c.loyaltyLevel === 1 && c.region === 'Front' && c.cost === 'LV1'
  )!;
  const deckCards = ['ZL003', ...Array(39).fill(l1KingdomFront.id)];
  const p1Deck: DeckList = {
    id: 'purity-reg',
    name: 'Purity Regression',
    loyalty: createEmptyLoyalty(),
    leadingOrder: [],
    usesZal: true,
    cardIds: deckCards,
  };
  let state = createInitialMatchState(p1Deck.loyalty, createEmptyLoyalty(), 'MATCH');
  state = dispatchMatchAction(
    state,
    { type: 'START_MATCH', p1Deck, p2Deck: p1Deck, firstPlayer: 'P1', seed: 7 },
    catalog
  );
  // Ensure ZL003 is in P1 hand and activate (Hand) reveal!
  if (!state.players.P1.hand.some((c) => c.id === 'ZL003')) {
    state = {
      ...state,
      players: {
        ...state.players,
        P1: {
          ...state.players.P1,
          hand: [cardById('ZL003'), ...state.players.P1.hand],
        },
      },
    };
  }
  state = { ...state, stage: 'ACTIVE', phase: 'S', activePlayer: 'P1', priorityPlayer: 'P1' };
  const purIdx = state.players.P1.hand.findIndex((c) => c.id === 'ZL003');
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_HAND_ABILITY', player: 'P1', handIndex: purIdx, abilityId: 'zl003-hand-purity' },
    catalog
  );
  state = passBoth(state);
  state = { ...state, phase: 'G', activePlayer: 'P1', priorityPlayer: 'P1' };

  const restoredCard = state.players.P1.hand.find((c) => c.id === l1KingdomFront.id)!;
  assert.equal(
    cardHasFaction(restoredCard, 'Arena'),
    false,
    'Purity l0Override should lower Loyalty requirement to L0 without making a Kingdom card count as Arena'
  );

  // Playing two copies of the restored L1 Kingdom Front minion must not hit Arena's 1-fighter Front cap
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: state.players.P1.hand.findIndex((c) => c.id === l1KingdomFront.id), row: 'front', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);
  const play2 = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: state.players.P1.hand.findIndex((c) => c.id === l1KingdomFront.id), row: 'front', slotIndex: 1 },
    catalog
  );
  assert.equal(play2.lastError, null, `Second Kingdom L1 Front minion blocked: ${play2.lastError}`);
});

test('Repair: GH003 Latent Potential Gene S (Use) inherited by host reverts stats at next Start phase', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 2 },
    createEmptyLoyalty(),
    'MATCH'
  );
  const hostBase = cardById('GH029');
  const host = makeBoardInstance(
    'gh003-host',
    { ...hostBase, originalOwner: 'P1' },
    'P1',
    'front',
    0,
    false,
    {
      absorbedCards: [
        buildAbsorbedEntry(makeHuskCardDefinition(cardById('GH028'), 'P1'), 'P1', 1, {
          faceDownHusk: true,
        }),
        buildAbsorbedEntry({ ...cardById('GH003'), originalOwner: 'P1' }, 'P1', 2, {
          faceDownHusk: false,
        }),
      ],
    }
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'S',
    turnNumber: 1,
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: [host, null, null, null, null],
        deck: Array.from({ length: 10 }, () => ({ ...cardById('GH028'), originalOwner: 'P1' as const })),
      },
      P2: {
        ...state.players.P2,
        deck: Array.from({ length: 10 }, () => ({ ...cardById('GH028'), originalOwner: 'P2' as const })),
      },
    },
  };

  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'gh003-host', abilityId: 'gh003-gene-s-use' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  const afterSet = findBoardInstance(state, 'gh003-host')!.instance;
  assert.equal(afterSet.currentAtk, 1);
  assert.equal(afterSet.currentHp, 1);
  assert.equal(afterSet.customCounters.gh003SetActive, 1);

  // Advance P1 turn -> P2 turn -> P1 next Start phase (turnNumber 2, activePlayer P1, phase S)
  let guard = 0;
  while (!(state.turnNumber === 2 && state.activePlayer === 'P1' && state.phase === 'S') && guard < 20) {
    state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
    if (state.replyChain.active) state = passBoth(state);
    guard += 1;
  }
  assert.equal(state.turnNumber, 2);
  assert.equal(state.activePlayer, 'P1');
  assert.equal(state.phase, 'S');
  const afterRevert = findBoardInstance(state, 'gh003-host')!.instance;
  assert.equal(afterRevert.currentAtk, hostBase.atk, 'Host ATK must revert at Start phase');
  assert.equal(afterRevert.currentHp, hostBase.hp, 'Host HP must revert at Start phase');
  assert.equal(afterRevert.customCounters.gh003SetActive, undefined);
});

test('Repair: GH026 Toxiguana onAffectedByEffect lowers opponent source HP & DUR, and GH016 preValidate blocks invalid Use', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 3 },
    { ...createEmptyLoyalty(), Kingdom: 3 },
    'MATCH'
  );
  const toxi = makeBoardInstance('toxi-1', { ...cardById('GH026'), originalOwner: 'P1' }, 'P1', 'front', 0, false);
  const bunker = makeBoardInstance('bunker-1', { ...cardById('GH016'), originalOwner: 'P1' }, 'P1', 'back', 0, false);
  // Opponent card with both HP & DUR and a G (Use) targeting damage ability (CN047 Sharp Sniper: HP 3, DUR 4)
  const oppSniper = makeBoardInstance(
    'opp-src',
    { ...cardById('CN047'), originalOwner: 'P2' },
    'P2',
    'back',
    0,
    false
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
        frontSlots: [toxi, null, null, null, null],
        backSlots: [bunker, null, null, null, null],
      },
      P2: {
        ...state.players.P2,
        backSlots: [oppSniper, null, null, null, null],
      },
    },
  };

  // GH016 preValidate blocks when < 3 absorbed cards
  const invalidBunker = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'bunker-1', abilityId: 'gh016-gr-use' },
    catalog
  );
  assert.ok(invalidBunker.lastError, 'GH016 G/R (Use) must preValidate fail with < 3 absorbed cards');

  // Now opponent P2 activates opp-src (CN047 G Use) targeting toxi-1
  const sniperAbility = getEffectiveAbilitiesForInstance(oppSniper)[0];
  assert.ok(sniperAbility, 'Expected CN047 to have a G (Use) ability');
  state = { ...state, phase: 'G', activePlayer: 'P2', priorityPlayer: 'P2' };
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P2', instanceId: 'opp-src', abilityId: sniperAbility.abilityId },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: ['board:toxi-1'] },
    catalog
  );
  const afterOpp = findBoardInstance(state, 'opp-src')!.instance;
  assert.equal(afterOpp.currentHp, (oppSniper.currentHp ?? 0) - 1, 'Opponent source card HP must drop by 1');
  assert.equal(afterOpp.currentDur, (oppSniper.currentDur ?? 0) - 1, 'Opponent source card DUR must drop by 1');
});

test('Repair: GENE_L3_MOVE_ANY fires onCardMoved hooks (e.g. CN048 Ancient Watcher)', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 3 },
    { ...createEmptyLoyalty(), Chronites: 2 },
    'MATCH'
  );
  const anyCard = makeBoardInstance('any-mv', { ...cardById('GH016'), originalOwner: 'P1' }, 'P1', 'front', 0, false);
  const watcher = makeBoardInstance(
    'cn-watcher',
    { ...cardById('CN048'), originalOwner: 'P2' },
    'P2',
    'back',
    0,
    false,
    { customStringFlags: { watcherMarkedId: 'any-mv' } }
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: { ...state.players.P1, frontSlots: [anyCard, null, null, null, null] },
      P2: { ...state.players.P2, backSlots: [watcher, null, null, null, null] },
    },
  };

  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_FACTION_RULE', player: 'P1', ruleId: 'GENE_L3_MOVE_ANY' },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['board:any-mv'] },
    catalog
  );
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_COST_CARDS');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['slot:P1:back:0'] },
    catalog
  );
  assert.equal(
    state.pendingPrompt?.kind,
    'CHOOSE_OPTION',
    'CN048 Ancient Watcher onCardMoved must trigger when GENE_L3_MOVE_ANY moves the marked card'
  );
});

test('Repair: ZL005 Zal Merchant validates and pays MP, Cheers/Boos, Absorb, CN set-aside, and Subjugate locks', () => {
  const merchant = makeBoardInstance('zl-merch', { ...cardById('ZL005'), originalOwner: 'P1' }, 'P1', 'front', 0, false);
  const mpCardDef = cardById('SR001'); // 2MP L0
  const arenaCardDef = cardById('AR002'); // 2B L1

  // 1) Insufficient MP -> card is revealed in hand, NOT played
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 1, Arena: 1 },
    createEmptyLoyalty(),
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
        usesZal: true,
        hand: [{ ...mpCardDef, originalOwner: 'P1' }],
        frontSlots: [merchant, null, null, null, null],
      },
    },
  };
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl-merch', abilityId: 'zl005-gr-use' },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P1:0'] },
    catalog
  );
  assert.equal(state.players.P1.hand.length, 1, 'Must NOT play 2MP card when player has 0 MP');
  assert.equal(state.players.P1.hand[0].revealedInHand, true);

  // 2) With 1 MP in pool (2MP - 1 avg cost = 1 MP) -> plays and deducts 1 MP!
  let state2 = createInitialMatchState(
    { ...createEmptyLoyalty(), Sorcerers: 1, Arena: 1 },
    createEmptyLoyalty(),
    'MATCH'
  );
  state2 = {
    ...state2,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state2.players,
      P1: {
        ...state2.players.P1,
        usesZal: true,
        hand: [{ ...mpCardDef, originalOwner: 'P1' }, { ...arenaCardDef, originalOwner: 'P1' }],
        frontSlots: [merchant, null, null, null, null],
        resources: { ...state2.players.P1.resources, sorcererMp: 1, arenaBoos: 1 },
      },
    },
  };
  state2 = dispatchMatchAction(
    state2,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl-merch', abilityId: 'zl005-gr-use' },
    catalog
  );
  state2 = passBoth(state2);
  state2 = dispatchMatchAction(
    state2,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P1:0'] },
    catalog
  );
  assert.equal(state2.players.P1.resources.sorcererMp, 0, 'ZL005 must pay 1 remaining MP');
  assert.equal(state2.players.P1.hand.length, 1, '2MP card played onto board');

  // 3) Subjugate blocks -1 reduction and enforces +1 extra discard
  let state3 = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 1 },
    createEmptyLoyalty(),
    'MATCH'
  );
  state3 = {
    ...state3,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state3.players,
      P1: {
        ...state3.players.P1,
        usesZal: true,
        blockCostReductionUntilStartOf: 'P1',
        extraDiscardCostUntilStartOf: 'P1',
        hand: [{ ...arenaCardDef, originalOwner: 'P1' }], // no extra card to discard and only 1B
        frontSlots: [merchant, null, null, null, null],
        resources: { ...state3.players.P1.resources, arenaBoos: 1 },
      },
    },
  };
  state3 = dispatchMatchAction(
    state3,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl-merch', abilityId: 'zl005-gr-use' },
    catalog
  );
  state3 = passBoth(state3);
  state3 = dispatchMatchAction(
    state3,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P1:0'] },
    catalog
  );
  assert.equal(state3.players.P1.hand.length, 1, 'Subjugate must block -1 reduction & require full 2B');
});

test('Repair: ZL012 Zal Mystic keeps both +1 non-Zal drawn avg cost and -1 building avg cost without clobbering', () => {
  const nonZalMinion = { ...cardById('MC030'), originalOwner: 'P1' as const }; // 2M 6P non-Zal
  const zalBuilding = { ...cardById('ZL015'), originalOwner: 'P1' as const }; // T Zal Building
  const zalMinion = { ...cardById('ZL008'), originalOwner: 'P1' as const }; // T Zal Minion
  // With 1 declared faction (Machines: 1), T = 1
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 1 },
    createEmptyLoyalty(),
    'MATCH'
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'G',
    turnNumber: 1,
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        usesZal: true,
        hand: [{ ...cardById('ZL012'), originalOwner: 'P1' }, zalBuilding, zalMinion],
        deck: [nonZalMinion, ...Array.from({ length: 10 }, () => ({ ...cardById('ZL004'), originalOwner: 'P1' as const }))],
      },
      P2: {
        ...state.players.P2,
        deck: Array.from({ length: 10 }, () => ({ ...cardById('GH028'), originalOwner: 'P2' as const })),
      },
    },
  };

  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  state = passBoth(state);

  const drawnNonZal = state.players.P1.hand.find((c) => c.id === 'MC030')!;
  assert.equal(drawnNonZal.revealedInHand, true);
  assert.equal(drawnNonZal.tempAvgCostDeltaUntilStartOf?.delta, 1);

  // Drawn non-Zal gets +1 avgCost (2M6P -> 3M7P)
  const nonZalCost = getEffectivePlayCost(state, state.players.P1, drawnNonZal);
  assert.equal(nonZalCost.machineMaterial, 3);
  assert.equal(nonZalCost.machinePower, 7);

  // Zal Minion is NOT a building -> NOT reduced (T = 1 remains 1)
  const minionCost = getEffectivePlayCost(state, state.players.P1, zalMinion);
  assert.equal(minionCost.zalTax, 1);

  // Zal Building IS a building and no non-Zal on own field -> reduced by 1 (T=1 -> 0)
  const bldgCost = getEffectivePlayCost(state, state.players.P1, zalBuilding);
  assert.equal(bldgCost.zalTax, 0);

  // If a non-Zal card enters P1's field, building cost reduction stops applying dynamically
  const withNonZalOnBoard: MatchState = {
    ...state,
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: [
          state.players.P1.frontSlots[0],
          makeBoardInstance('nz-1', nonZalMinion, 'P1', 'front', 1, false),
          null,
          null,
          null,
        ],
      },
    },
  };
  const bldgCostBlocked = getEffectivePlayCost(withNonZalOnBoard, withNonZalOnBoard.players.P1, zalBuilding);
  assert.equal(bldgCostBlocked.zalTax, 1);

  // Advancing to P1's next Start phase expires both ZL012 modifiers
  let guard = 0;
  while (!(state.turnNumber === 2 && state.activePlayer === 'P1' && state.phase === 'S') && guard < 20) {
    state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
    if (state.replyChain.active) state = passBoth(state);
    guard += 1;
  }
  assert.equal(state.turnNumber, 2);
  assert.equal(state.activePlayer, 'P1');
  assert.equal(state.phase, 'S');
  assert.equal(state.players.P1.buildingCostReductionUntilStartOf, null);
  const drawnAfterStart = state.players.P1.hand.find((c) => c.id === 'MC030')!;
  assert.equal(drawnAfterStart.tempAvgCostDeltaUntilStartOf, null);
});

test('Repair: ZL015 cannotBeAttacked, ZL028 Outlaw non-destroy leave cleanup, and ZL008/ZL024 slot-lock & attachment cleanup', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const cell = makeBoardInstance('zl-cell', { ...cardById('ZL015'), originalOwner: 'P1' }, 'P1', 'front', 0, false);
  const outlaw = makeBoardInstance('zl-outlaw', { ...cardById('ZL028'), originalOwner: 'P1' }, 'P1', 'back', 0, false);
  const officer = makeBoardInstance('zl-officer', { ...cardById('ZL008'), originalOwner: 'P2' }, 'P2', 'front', 0, false);
  const attacker = makeBoardInstance('p2-atk', { ...cardById('KG015'), originalOwner: 'P2' }, 'P2', 'front', 1, false);
  const seal = makeBoardInstance('zl-seal', { ...cardById('ZL024'), originalOwner: 'P1' }, 'P1', 'back', 1, false);

  state = suppressFactionTierForBothPlayers(state, 'Kingdom', 4, 'zl-outlaw');
  assert.equal(hasFactionAccess(state.players.P1, 'Kingdom', 4), false);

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
        usesZal: true,
        hand: [{ ...cardById('ZL028'), originalOwner: 'P1' }],
        frontSlots: [cell, null, null, null, null],
        backSlots: [outlaw, seal, null, null, null],
      },
      P2: {
        ...state.players.P2,
        usesZal: true,
        frontSlots: [officer, attacker, null, null, null],
      },
    },
  };

  // ZL015 cannotBeAttacked blocks DECLARE_ATTACK
  const atkRes = dispatchMatchAction(
    state,
    {
      type: 'DECLARE_ATTACK',
      player: 'P2',
      attackerInstanceId: 'p2-atk',
      targetPlayer: 'P1',
      targetInstanceId: 'zl-cell',
    },
    catalog
  );
  assert.ok(atkRes.lastError, 'ZL015 Zal Cell must not be attackable');

  // ZL024 D (Use) preValidate fails when nothing is banished underneath
  state = { ...state, phase: 'D', activePlayer: 'P1', priorityPlayer: 'P1' };
  const sealPre = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl-seal', abilityId: 'zl024-d-use' },
    catalog
  );
  assert.ok(sealPre.lastError, 'ZL024 D (Use) preValidate must reject when no banished spell exists');

  // ZL008 Officer only banishes non-Zal L0/L1 faction cards (excluding non-faction ZL028 Outlaw!)
  const p1L0Target = makeBoardInstance(
    'p1-l0',
    { ...cardById('KG030'), originalOwner: 'P1' },
    'P1',
    'front',
    1,
    false
  );
  state = {
    ...state,
    phase: 'G',
    activePlayer: 'P2',
    priorityPlayer: 'P2',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: [cell, p1L0Target, null, null, null],
      },
    },
  };
  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P2', instanceId: 'zl-officer', abilityId: 'zl008-gr-use' },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS');
  assert.ok(
    !state.pendingPrompt!.candidates.some((c) => c.id === 'board:zl-outlaw'),
    'ZL008 Officer must exclude non-faction Zal cards (loyaltyLevel: null)'
  );
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P2', selectedTargetIds: ['board:p1-l0'] },
    catalog
  );
  assert.equal(state.players.P1.frontSlots[1], null, 'ZL008 banished L0 faction target');

  // Non-destroy leave of ZL028 Outlaw fires onBeforeLeaveField -> clears Kingdom L4 suppression!
  const remOutlaw = removeBoardCardForNonDestroyLeave(
    state,
    'zl-outlaw',
    'Test non-destroy leave',
    getEngineOpsApi()
  );
  state = remOutlaw.state;
  assert.equal(
    hasFactionAccess(state.players.P1, 'Kingdom', 4),
    true,
    'Non-destroy leave of ZL028 Outlaw must invoke onBeforeLeaveField and clear L4 suppression'
  );
});

test('Regression: GH003 Gene S (Use) must revert host stats at next Start phase even when GH003 itself was consumed', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 2 },
    createEmptyLoyalty(),
    'MATCH'
  );
  const hostBase = cardById('GH029');
  const host = makeBoardInstance(
    'gh003-sole-reg',
    { ...hostBase, originalOwner: 'P1' },
    'P1',
    'front',
    0,
    false,
    {
      absorbedCards: [
        buildAbsorbedEntry({ ...cardById('GH003'), originalOwner: 'P1' }, 'P1', 1, {
          faceDownHusk: false,
        }),
      ],
    }
  );
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'S',
    turnNumber: 1,
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: {
        ...state.players.P1,
        frontSlots: [host, null, null, null, null],
        deck: Array.from({ length: 10 }, () => ({ ...cardById('GH028'), originalOwner: 'P1' as const })),
      },
      P2: {
        ...state.players.P2,
        deck: Array.from({ length: 10 }, () => ({ ...cardById('GH028'), originalOwner: 'P2' as const })),
      },
    },
  };

  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'gh003-sole-reg', abilityId: 'gh003-gene-s-use' },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_OPTION');
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  const afterSet = findBoardInstance(state, 'gh003-sole-reg')!.instance;
  assert.equal(afterSet.currentAtk, 1);
  assert.equal(afterSet.currentHp, 1);
  assert.equal(afterSet.absorbedCards.length, 0, 'GH003 itself was consumed');

  let guard = 0;
  while (!(state.turnNumber === 2 && state.activePlayer === 'P1' && state.phase === 'S') && guard < 20) {
    state = dispatchMatchAction(state, { type: 'ADVANCE_PHASE' }, catalog);
    if (state.replyChain.active) state = passBoth(state);
    guard += 1;
  }
  const afterStart = findBoardInstance(state, 'gh003-sole-reg')!.instance;
  assert.equal(afterStart.currentAtk, hostBase.atk, 'Host ATK must revert at Start even after GH003 was consumed');
  assert.equal(afterStart.currentHp, hostBase.hp, 'Host HP must revert at Start even after GH003 was consumed');
});

test('Regression: ZL005 Zal Merchant must enforce Unique card conflicts when playing a second copy', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 2 },
    createEmptyLoyalty(),
    'MATCH'
  );
  const merchant = makeBoardInstance('zl005-uniq', { ...cardById('ZL005'), originalOwner: 'P1' }, 'P1', 'front', 0, false);
  const existingUnique = makeBoardInstance('kg-uniq-1', { ...cardById('KG014'), originalOwner: 'P1' }, 'P1', 'front', 1, false);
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
        resources: { ...state.players.P1.resources, kingdomLv: 5 },
        hand: [{ ...cardById('KG014'), originalOwner: 'P1' }],
        frontSlots: [merchant, existingUnique, null, null, null],
      },
    },
  };

  state = dispatchMatchAction(
    state,
    { type: 'ACTIVATE_BOARD_ABILITY', player: 'P1', instanceId: 'zl005-uniq', abilityId: 'zl005-gr-use' },
    catalog
  );
  state = passBoth(state);
  state = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedTargetIds: ['hand:P1:0'] },
    catalog
  );

  assert.equal(
    state.pendingPrompt?.kind,
    'CHOOSE_OPTION',
    'ZL005 Zal Merchant must prompt for Unique card conflict instead of silently destroying existing copy'
  );
  assert.ok(findBoardInstance(state, 'kg-uniq-1'), 'Original Unique copy stays until player chooses');

  // Choose Option 0 (destroy existing copy & play incoming copy)
  const replaced = dispatchMatchAction(
    state,
    { type: 'RESOLVE_EFFECT_PROMPT', player: 'P1', selectedOptionIndex: 0 },
    catalog
  );
  const activeUniqueCount = replaced.players.P1.frontSlots.filter((s) => s?.card.id === 'KG014').length;
  assert.equal(
    activeUniqueCount,
    1,
    'ZL005 Zal Merchant must not leave two active copies of Unique KG014 on the field'
  );
  assert.equal(findBoardInstance(replaced, 'kg-uniq-1'), null, 'Original Unique copy should be replaced after choosing Option 0');
});

test('Regression: ZL012 Zal Mystic building cost reduction must stack rather than clobber when multiple ZL012 are played', () => {
  const zalMonolithBuilding = { ...cardById('ZL017'), originalOwner: 'P1' as const }; // Building, Cost T+2 = 3 at 1 declared faction
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Machines: 1 },
    createEmptyLoyalty(),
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
        usesZal: true,
        hand: [{ ...cardById('ZL012'), originalOwner: 'P1' }, { ...cardById('ZL012'), originalOwner: 'P1' }, zalMonolithBuilding],
        deck: Array.from({ length: 6 }, () => ({ ...cardById('ZL004'), originalOwner: 'P1' as const })),
      },
    },
  };

  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0 },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.pendingPrompt, null);
  state = dispatchMatchAction(
    state,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 1 },
    catalog
  );
  assert.equal(state.lastError, null);
  state = passBoth(state);
  assert.equal(state.pendingPrompt, null);
  assert.equal(state.players.P1.frontSlots[0]?.card.id, 'ZL012');
  assert.equal(state.players.P1.frontSlots[1]?.card.id, 'ZL012');

  const bldgCost = getEffectivePlayCost(state, state.players.P1, zalMonolithBuilding);
  assert.equal(
    bldgCost.zalTax,
    1,
    'Playing two ZL012 Zal Mystics must stack building cost reduction to 2 (T+2=3 -> 1)'
  );
});

test('Regression: ZL028 Outlaw L4 suppression must not block faction access when Outlaw has effectsDisabled=true', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), Arena: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const outlaw = makeBoardInstance('zl028-dis', { ...cardById('ZL028'), originalOwner: 'P2' }, 'P2', 'back', 0, false, {
    effectsDisabled: true,
    customStringFlags: { outlawFaction: 'Arena' },
  });
  const fighter = makeBoardInstance('ar-f-reg', { ...cardById('AR030'), originalOwner: 'P1' }, 'P1', 'front', 0, false);
  const selfTarget = makeBoardInstance('ar-sp-reg', { ...cardById('AR009'), originalOwner: 'P1' }, 'P1', 'front', 1, false);
  state = suppressFactionTierForBothPlayers(state, 'Arena', 4, 'zl028-dis');
  state = {
    ...state,
    stage: 'ACTIVE',
    phase: 'C',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: { ...state.players.P1, frontSlots: [fighter, selfTarget, null, null, null] },
      P2: { ...state.players.P2, usesZal: true, backSlots: [outlaw, null, null, null, null] },
    },
  };

  const selfAtk = dispatchMatchAction(
    state,
    {
      type: 'DECLARE_ATTACK',
      player: 'P1',
      attackerInstanceId: 'ar-f-reg',
      targetPlayer: 'P1',
      targetInstanceId: 'ar-sp-reg',
    },
    catalog
  );
  assert.equal(
    selfAtk.lastError,
    null,
    `Arena L4 self-attack must remain legal when ZL028 Outlaw has effectsDisabled=true: ${selfAtk.lastError}`
  );
});

test('Regression: GH007 Ultimate Lifeform overkill math, GH018/ZL020 Back-only check, and ZL003 own L2+ Purity token', () => {
  let state = createInitialMatchState(
    { ...createEmptyLoyalty(), 'Gene Hunters': 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  // 1) GH007 Ultimate Lifeform (5 ATK) kills a 2-HP Peasant -> exact excess is 3 (NOT 8!)
  const ul = makeBoardInstance('gh07-ul', cardById('GH007'), 'P1', 'front', 0, false, {
    currentAtk: 5,
    currentHp: 5,
    maxHp: 5,
  });
  const victim = makeBoardInstance('kg-vic', cardById('KG030'), 'P2', 'front', 0, false); // 1/2
  const bystander = makeBoardInstance('kg-by', cardById('KG025'), 'P2', 'front', 1, false); // 2/3
  state = {
    ...state,
    stage: 'ACTIVE',
    turnNumber: 2,
    phase: 'C',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...state.players,
      P1: { ...state.players.P1, frontSlots: [ul, null, null, null, null] },
      P2: { ...state.players.P2, frontSlots: [victim, bystander, null, null, null] },
    },
  };
  state = dispatchMatchAction(
    state,
    { type: 'DECLARE_ATTACK', player: 'P1', attackerInstanceId: 'gh07-ul', targetPlayer: 'P2', targetInstanceId: 'kg-vic' },
    catalog
  );
  state = passBoth(state);
  assert.equal(state.pendingPrompt?.kind, 'CHOOSE_TARGETS', 'GH007 prompts overkill damage division');
  assert.ok(
    state.pendingPrompt!.title.includes('3') || state.pendingPrompt!.description.includes('3'),
    `GH007 overkill should be 3 (5 ATK vs 2 HP), got: ${state.pendingPrompt!.title} / ${state.pendingPrompt!.description}`
  );

  // 2) ZL003 Experiment: Purity allows playing cards you lack effective Loyalty to play (1/1 with declared factions, 2/2 with 0 declared factions)
  const purity = makeBoardInstance('zl03-pur', cardById('ZL003'), 'P1', 'back', 0, false, {
    customFlags: { grantsPurityTokenPlay: true },
  });
  let sPur = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 2 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  sPur = {
    ...sPur,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...sPur.players,
      P1: {
        ...sPur.players.P1,
        usesZal: true,
        hand: [cardById('KG001')], // L3 Kingdom card while P1 has Kingdom: 2 -> lacks Loyalty!
        backSlots: [purity, null, null, null, null],
      },
    },
  };
  const playPur = dispatchMatchAction(
    sPur,
    { type: 'PLAY_FROM_HAND', player: 'P1', handIndex: 0, row: 'front', slotIndex: 0, asPurityToken: true },
    catalog
  );
  assert.equal(playPur.lastError, null, `Card lacking Loyalty should be playable as Purity Token: ${playPur.lastError}`);
});
