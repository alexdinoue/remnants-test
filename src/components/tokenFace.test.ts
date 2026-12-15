import test from 'node:test';
import assert from 'node:assert/strict';
import { createSeedDataset } from '../data/tabs';
import { makeBoardInstance } from '../engine/board';
import { createEmptyLoyalty } from '../engine/factions';
import { HIDDEN_CARD_ID, projectStateForSeat } from '../engine/projection';
import { createInitialMatchState } from '../engine/reducer';
import type { CardDefinition, MatchState } from '../engine/types';
import { ZAL_GENERATOR_SPELL_CARD_ID } from '../engine/zal';
import { resolveChroniteDualFaceOptionCards } from './EffectPromptPanel';
import { diffMatchStatesForVisualFeedback } from './matchVisualFeedback';
import {
  buildPromptTargetIndex,
  findNextInstancePromptCandidateId,
  makeBoardSlotPromptKey,
  makeHandSlotPromptKey,
  makeSetAsideSlotPromptKey,
} from './promptTargetMap';
import {
  isClownTokenInstance,
  isPurityTokenInstance,
  isZalBarracksTokenInstance,
  isZalGeneratorSpellToken,
  resolveTokenFace,
} from './tokenFace';

const seedCards = createSeedDataset().cards;
const seedCatalog = new Map<string, CardDefinition>(seedCards.map((c) => [c.id, c]));

function requireSeedCard(id: string): CardDefinition {
  const found = seedCatalog.get(id);
  assert.ok(found, `Expected seed card ${id}`);
  return found;
}

test('tokenFace: AR028 Clown token displays as "Clown" (NEVER "Mimic") with placeholder face and pristine Other Side', () => {
  const underlying = requireSeedCard('AR005');

  // Form 1: Legacy engine shape using mimicOriginalCard + mutated Clown card fields
  const clownCardLegacy: CardDefinition = {
    ...underlying,
    isMpCard: false,
    faceState: 'NORMAL',
    type: 'Minion',
    region: 'Front',
    cost: '0',
    atk: 1,
    hp: 1,
    effects: '(Auto): Create a Cheer instead of a Boo when this card leaves the field',
  };
  const clownInstLegacy = makeBoardInstance('inst-clown-1', clownCardLegacy, 'P1', 'front', 0, true, {
    mimicOriginalCard: underlying,
    customFlags: {
      isClownToken: true,
      isClown: true,
      ignoreFrontCap: true,
      cheerInsteadOfBooOnLeave: true,
    },
  });

  assert.equal(isClownTokenInstance(clownCardLegacy, clownInstLegacy), true);
  const resolvedLegacy = resolveTokenFace({
    card: clownCardLegacy,
    inst: clownInstLegacy,
    cardCatalog: seedCatalog,
  });
  assert.equal(resolvedLegacy.isToken, true);
  assert.equal(resolvedLegacy.tokenKind, 'CLOWN');
  assert.equal(resolvedLegacy.isPlaceholderFace, true);
  assert.equal(resolvedLegacy.displayName, 'Clown');
  assert.notEqual(resolvedLegacy.displayName, 'Mimic');
  assert.equal(resolvedLegacy.isTrueMimic, false);
  assert.equal(resolvedLegacy.activeFaceCard.id, 'TOKEN_CLOWN');
  assert.equal(resolvedLegacy.tileArtOverrideUrl, '/cards/TOKEN_CLOWN.svg');
  assert.equal(resolvedLegacy.otherSideCard?.id, underlying.id);
  assert.equal(resolvedLegacy.otherSideCard?.name, underlying.name);
  assert.equal(resolvedLegacy.otherSideCard?.atk, underlying.atk);
  assert.equal(resolvedLegacy.otherSideCard?.hp, underlying.hp);
  assert.equal(resolvedLegacy.otherSideHeading, 'Other Side (Original Card)');

  // Form 2: Engine shape using card.originalFace without mimicOriginalCard
  const clownCardOriginalFace: CardDefinition = {
    ...clownCardLegacy,
    originalFace: underlying,
  };
  const clownInstOriginalFace = makeBoardInstance(
    'inst-clown-2',
    clownCardOriginalFace,
    'P1',
    'front',
    1,
    true,
    {
      customFlags: {
        isClownToken: true,
        isClown: true,
      },
    }
  );
  const resolvedOriginalFace = resolveTokenFace({
    card: clownCardOriginalFace,
    inst: clownInstOriginalFace,
    cardCatalog: seedCatalog,
  });
  assert.equal(resolvedOriginalFace.displayName, 'Clown');
  assert.equal(resolvedOriginalFace.isTrueMimic, false);
  assert.equal(resolvedOriginalFace.otherSideCard?.id, underlying.id);
  assert.equal(resolvedOriginalFace.otherSideCard?.effects, underlying.effects);
});

test('tokenFace: established cardbacks (MP, Crowd Member, Drone, Husk, Void Card) expose public active face + pristine Other Side', () => {
  const underlying = requireSeedCard('KG001');

  // 1. Sorcerers MP Card
  const mpCard: CardDefinition = { ...underlying, isMpCard: true, faceState: 'MP', originalFace: underlying };
  const mpInfo = resolveTokenFace({ card: mpCard, cardCatalog: seedCatalog });
  assert.equal(mpInfo.isToken, true);
  assert.equal(mpInfo.tokenKind, 'MP');
  assert.equal(mpInfo.displayName, 'MP Card');
  assert.equal(mpInfo.activeFaceCard.id, 'SRB01');
  assert.equal(mpInfo.otherSideCard?.id, underlying.id);
  assert.equal(mpInfo.otherSideCard?.isMpCard, false);

  // 2. Arena Crowd Member
  const crowdCard: CardDefinition = { ...underlying, faceState: 'CROWD_MEMBER', originalFace: underlying };
  const crowdInfo = resolveTokenFace({ card: crowdCard, cardCatalog: seedCatalog });
  assert.equal(crowdInfo.isToken, true);
  assert.equal(crowdInfo.tokenKind, 'CROWD_MEMBER');
  assert.equal(crowdInfo.displayName, 'Crowd Member');
  assert.equal(crowdInfo.activeFaceCard.id, 'ARB01');
  assert.equal(crowdInfo.otherSideCard?.id, underlying.id);

  // 3. Machines Drone
  const droneCard: CardDefinition = { ...underlying, faceState: 'DRONE', atk: 1, hp: 1, originalFace: underlying };
  const droneInfo = resolveTokenFace({ card: droneCard, cardCatalog: seedCatalog });
  assert.equal(droneInfo.isToken, true);
  assert.equal(droneInfo.tokenKind, 'DRONE');
  assert.equal(droneInfo.displayName, 'Drone');
  assert.equal(droneInfo.activeFaceCard.id, 'MCB01');
  assert.equal(droneInfo.otherSideCard?.atk, underlying.atk);

  // 4. Gene Hunters Husk
  const huskCard: CardDefinition = {
    ...underlying,
    faceState: 'HUSK',
    atk: 0,
    hp: 1,
    dur: 1,
    originalFace: underlying,
  };
  const huskInfo = resolveTokenFace({ card: huskCard, cardCatalog: seedCatalog });
  assert.equal(huskInfo.isToken, true);
  assert.equal(huskInfo.tokenKind, 'HUSK');
  assert.equal(huskInfo.displayName, 'Husk');
  assert.equal(huskInfo.activeFaceCard.id, 'GHB01');
  assert.equal(huskInfo.otherSideCard?.id, underlying.id);

  // 5. Zal Void Card (including unrestored Void Cards — public Other Side per GA #10 & Alex A2)
  const voidCard: CardDefinition = {
    ...underlying,
    faceState: 'VOID',
    effects: '',
    atk: null,
    hp: null,
    originalFace: underlying,
  };
  const voidInfo = resolveTokenFace({ card: voidCard, cardCatalog: seedCatalog });
  assert.equal(voidInfo.isToken, true);
  assert.equal(voidInfo.tokenKind, 'VOID');
  assert.equal(voidInfo.displayName, 'Void Card');
  assert.equal(voidInfo.activeFaceCard.id, 'ZLB01');
  assert.equal(voidInfo.tileArtOverrideUrl, '/cards/ZLB01.svg');
  assert.equal(voidInfo.otherSideCard?.id, underlying.id);
  assert.equal(voidInfo.otherSideCard?.effects, underlying.effects);
});

test('tokenFace: Zal placeholder tokens (Purity 1/1 & 2/2, Void->Purity nested unwrap, Barracks Recruit 1/2, Generator Spell 3-SPD)', () => {
  const underlyingSpell = requireSeedCard('SR002');

  // 1. Live stack.ts Purity Token (no customFlags.isPurityToken, nested Void->Printed originalFace)
  const voidWrapper: CardDefinition = {
    ...underlyingSpell,
    faceState: 'VOID',
    effects: '',
    originalFace: underlyingSpell,
  };
  const stackPurity2x2: CardDefinition = {
    ...voidWrapper,
    isMpCard: false,
    faceState: 'NORMAL',
    type: 'Minion',
    region: 'Front',
    cost: '0',
    atk: 2,
    hp: 2,
    spd: null,
    dur: null,
    effects: '',
    originalFace: voidWrapper,
  };
  const stackPurityInst = makeBoardInstance('inst-purity-2', stackPurity2x2, 'P1', 'front', 0, true, {
    effectsDisabled: true,
  });
  assert.equal(isPurityTokenInstance(stackPurity2x2, stackPurityInst), true);

  const purityInfo = resolveTokenFace({
    card: stackPurity2x2,
    inst: stackPurityInst,
    cardCatalog: seedCatalog,
  });
  assert.equal(purityInfo.isToken, true);
  assert.equal(purityInfo.tokenKind, 'PURITY_TOKEN');
  assert.equal(purityInfo.isPlaceholderFace, true);
  assert.equal(purityInfo.displayName, 'Purity Token');
  assert.equal(purityInfo.activeFaceCard.id, 'TOKEN_PURITY');
  assert.equal(purityInfo.activeFaceCard.atk, 2);
  assert.equal(purityInfo.activeFaceCard.hp, 2);
  assert.equal(purityInfo.tileArtOverrideUrl, '/cards/TOKEN_ZAL.svg');
  assert.equal(purityInfo.otherSideCard?.id, underlyingSpell.id);
  assert.equal(purityInfo.otherSideCard?.type, underlyingSpell.type);
  assert.equal(purityInfo.otherSideCard?.faceState, 'NORMAL');

  // 2. ZL013 Barracks Recruit (1/2 effectless Front Minion with originalFace)
  const recruitCard: CardDefinition = {
    ...underlyingSpell,
    isMpCard: false,
    faceState: 'NORMAL',
    type: 'Minion',
    region: 'Front',
    cost: '0',
    atk: 1,
    hp: 2,
    spd: null,
    dur: null,
    effects: '',
    originalFace: underlyingSpell,
  };
  const recruitInst = makeBoardInstance('inst-recruit', recruitCard, 'P1', 'front', 1, true, {
    effectsDisabled: true,
  });
  assert.equal(isZalBarracksTokenInstance(recruitCard, recruitInst), true);
  const recruitInfo = resolveTokenFace({
    card: recruitCard,
    inst: recruitInst,
    cardCatalog: seedCatalog,
  });
  assert.equal(recruitInfo.isToken, true);
  assert.equal(recruitInfo.tokenKind, 'ZAL_BARRACKS_RECRUIT');
  assert.equal(recruitInfo.isPlaceholderFace, true);
  assert.equal(recruitInfo.displayName, 'Barracks Recruit');
  assert.equal(recruitInfo.activeFaceCard.atk, 1);
  assert.equal(recruitInfo.activeFaceCard.hp, 2);
  assert.equal(recruitInfo.otherSideCard?.id, underlyingSpell.id);

  // 3. ZL018 Generator Spell token (synthetic token without an underlying physical card)
  const genSpellCard: CardDefinition = {
    num: 'TOKEN_ZAL_GENERATOR',
    id: ZAL_GENERATOR_SPELL_CARD_ID,
    linkedCardId: null,
    layout: 'Text',
    name: 'Generator Spell',
    faction: 'Zal',
    region: 'Back',
    type: 'Spell',
    loyaltyLevel: null,
    cost: '0',
    atk: null,
    hp: null,
    spd: 3,
    dur: null,
    effects: '(Auto): Does not count toward slot limit.',
    source: 'seed',
  };
  const genInst = makeBoardInstance('inst-gen', genSpellCard, 'P1', 'back', 5, false, {
    customFlags: { isGeneratorSpellToken: true },
  });
  assert.equal(isZalGeneratorSpellToken(genSpellCard, genInst), true);
  const genInfo = resolveTokenFace({ card: genSpellCard, inst: genInst, cardCatalog: seedCatalog });
  assert.equal(genInfo.isToken, true);
  assert.equal(genInfo.tokenKind, 'ZAL_GENERATOR_SPELL');
  assert.equal(genInfo.isPlaceholderFace, true);
  assert.equal(genInfo.displayName, 'Generator Spell');
  assert.equal(genInfo.otherSideCard, null);
});

test('tokenFace: true SR010 Mimic sets isTrueMimic=true while redacted hidden opponent cards leak nothing', () => {
  const mimicPrinted = requireSeedCard('SR010');
  const copiedTarget = requireSeedCard('KG012');
  const mimicInst = makeBoardInstance('inst-mimic', copiedTarget, 'P1', 'front', 0, false, {
    mimicOriginalCard: mimicPrinted,
  });

  const mimicInfo = resolveTokenFace({
    card: copiedTarget,
    inst: mimicInst,
    cardCatalog: seedCatalog,
  });
  assert.equal(mimicInfo.isToken, false);
  assert.equal(mimicInfo.isTrueMimic, true);
  assert.equal(mimicInfo.displayName, copiedTarget.name);
  assert.equal(mimicInfo.otherSideCard?.id, 'SR010');
  assert.equal(mimicInfo.otherSideHeading, 'Original Card (Mimic)');

  // Redacted opponent hand/deck card must NEVER expose an active or otherSide card
  const baseForRedaction = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'MATCH'
  );
  const stateWithOppHand: MatchState = {
    ...baseForRedaction,
    players: {
      ...baseForRedaction.players,
      P2: {
        ...baseForRedaction.players.P2,
        hand: [{ ...copiedTarget, originalOwner: 'P2' }],
      },
    },
  };
  const projectedForP1 = projectStateForSeat(stateWithOppHand, 'P1');
  const hidden = projectedForP1.players.P2.hand[0];
  assert.equal(hidden.id, HIDDEN_CARD_ID);
  const hiddenInfo = resolveTokenFace({ card: hidden, cardCatalog: seedCatalog });
  assert.equal(hiddenInfo.isToken, false);
  assert.equal(hiddenInfo.displayName, 'Hidden Card');
  assert.equal(hiddenInfo.otherSideCard, null);
});

test('promptTargetMap: indexes board cards, empty slots, player HP pills, hand cards, and multi-charge instances', () => {
  const base = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'MATCH'
  );
  const cands = [
    { id: 'c-board-1a', label: 'Battery (1st)', ref: { kind: 'BOARD_CARD' as const, instanceId: 'inst-bat' } },
    { id: 'c-board-1b', label: 'Battery (2nd)', ref: { kind: 'BOARD_CARD' as const, instanceId: 'inst-bat' } },
    { id: 'c-slot', label: 'Front 2', ref: { kind: 'BOARD_SLOT' as const, owner: 'P1' as const, row: 'front' as const, slotIndex: 1 } },
    { id: 'c-player', label: 'Opponent P2', ref: { kind: 'PLAYER' as const, playerId: 'P2' as const } },
    { id: 'c-hand', label: 'Hand #0', ref: { kind: 'HAND_INDEX' as const, owner: 'P1' as const, index: 0 } },
  ];
  const stateWithPrompt: MatchState = {
    ...base,
    stage: 'ACTIVE',
    pendingPrompt: {
      kind: 'CHOOSE_COST_CARDS',
      player: 'P1',
      title: 'Choose up to 2 targets',
      description: 'Select targets directly on the board or hand.',
      minTargets: 1,
      maxTargets: 2,
      candidates: cands,
      continuation: { kind: 'KINGDOM_E_DISCARD_LEVEL' },
    },
  };

  assert.equal(buildPromptTargetIndex(stateWithPrompt, 'P1', true), null);
  assert.equal(buildPromptTargetIndex(stateWithPrompt, 'P2', false), null);

  const indexed = buildPromptTargetIndex(stateWithPrompt, 'P1', false);
  assert.ok(indexed);
  assert.equal(indexed.isSingleImmediate, false);
  assert.equal(indexed.byBoardInstanceId.get('inst-bat')?.id, 'c-board-1a');
  assert.equal(indexed.byBoardSlotKey.get(makeBoardSlotPromptKey('P1', 'front', 1))?.id, 'c-slot');
  assert.equal(indexed.byPlayerId.get('P2')?.id, 'c-player');
  assert.equal(indexed.byHandSlotKey.get(makeHandSlotPromptKey('P1', 0))?.id, 'c-hand');

  // Multi-charge click cycling on same instanceId
  assert.equal(findNextInstancePromptCandidateId(cands, 'inst-bat', []), 'c-board-1a');
  assert.equal(findNextInstancePromptCandidateId(cands, 'inst-bat', ['c-board-1a']), 'c-board-1b');
  assert.equal(
    findNextInstancePromptCandidateId(cands, 'inst-bat', ['c-board-1a', 'c-board-1b']),
    'c-board-1b'
  );
});

test('tokenFace: non-token Chronites Past <-> Future pairs resolve linked otherSideCard without marking isToken', () => {
  const cnPast = requireSeedCard('CN001');
  const cnFuture = requireSeedCard('CN002');

  const pastInfo = resolveTokenFace({ card: cnPast, cardCatalog: seedCatalog });
  assert.equal(pastInfo.isToken, false);
  assert.equal(pastInfo.isTrueMimic, false);
  assert.equal(pastInfo.otherSideCard?.id, 'CN002');
  assert.equal(pastInfo.otherSideHeading, 'Other Side (Future Face)');
  assert.equal(pastInfo.activeSideLabel, 'Active Face (Past)');

  const futureInfo = resolveTokenFace({ card: cnFuture, cardCatalog: seedCatalog });
  assert.equal(futureInfo.isToken, false);
  assert.equal(futureInfo.isTrueMimic, false);
  assert.equal(futureInfo.otherSideCard?.id, 'CN001');
  assert.equal(futureInfo.otherSideHeading, 'Other Side (Past Face)');
  assert.equal(futureInfo.activeSideLabel, 'Active Face (Future)');

  // Token back created FROM a Chronites card still treats the token back as active and CN001 as Original Card
  const mpFromCn: CardDefinition = {
    ...cnPast,
    isMpCard: true,
    faceState: 'MP',
    originalFace: cnPast,
  };
  const mpInfo = resolveTokenFace({ card: mpFromCn, cardCatalog: seedCatalog });
  assert.equal(mpInfo.isToken, true);
  assert.equal(mpInfo.otherSideCard?.id, 'CN001');
  assert.equal(mpInfo.otherSideHeading, 'Other Side (Original Card)');
});

test('promptTargetMap: indexes Chronites cn-hand:<idx> and cn-setaside:<idx> cost candidates', () => {
  const base = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const cnPromptState: MatchState = {
    ...base,
    stage: 'ACTIVE',
    pendingPrompt: {
      kind: 'CHOOSE_COST_CARDS',
      player: 'P1',
      title: 'Pay 2 CN',
      description: 'Choose Hand cards to discard or Set-Aside CN to remove from game.',
      minTargets: 2,
      maxTargets: 2,
      candidates: [
        {
          id: 'cn-hand:0',
          label: 'Hand: Chrono Scout',
          ref: { kind: 'HAND_INDEX', owner: 'P1', index: 0 },
        },
        {
          id: 'cn-setaside:1',
          label: 'Set-Aside CN #2',
          ref: { kind: 'PLAYER', playerId: 'P1' },
        },
      ],
      continuation: { kind: 'KINGDOM_E_DISCARD_LEVEL' },
    },
  };

  const indexed = buildPromptTargetIndex(cnPromptState, 'P1', false);
  assert.ok(indexed);
  assert.equal(indexed.byHandSlotKey.get(makeHandSlotPromptKey('P1', 0))?.id, 'cn-hand:0');
  assert.equal(
    indexed.bySetAsideSlotKey.get(makeSetAsideSlotPromptKey('P1', 1))?.id,
    'cn-setaside:1'
  );
});

test('matchVisualFeedback: highlights triggering board cards via sourceInstanceId or actor+name fallback', () => {
  const base = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Sorcerers: 4 },
    'MATCH'
  );
  const srcCard = requireSeedCard('KG001');
  const tgtCard = requireSeedCard('SR001');
  const srcInst = makeBoardInstance('inst-src-kg', srcCard, 'P1', 'front', 0, false);
  const tgtInstBefore = makeBoardInstance('inst-tgt-sr', tgtCard, 'P2', 'front', 0, false);
  const tgtInstAfter = { ...tgtInstBefore, currentHp: (tgtInstBefore.currentHp ?? 2) - 1 };

  const prev: MatchState = {
    ...base,
    stage: 'ACTIVE',
    nextEventSeq: 10,
    players: {
      ...base.players,
      P1: { ...base.players.P1, frontSlots: [srcInst, null, null, null, null] },
      P2: { ...base.players.P2, frontSlots: [tgtInstBefore, null, null, null, null] },
    },
  };

  // Case 1: Explicit sourceInstanceId + targetInstanceIds on EngineEvent
  const nextExplicit: MatchState = {
    ...prev,
    nextEventSeq: 11,
    players: {
      ...prev.players,
      P2: { ...prev.players.P2, frontSlots: [tgtInstAfter, null, null, null, null] },
    },
    actionLog: [
      {
        id: 10,
        turn: 2,
        phase: 'G',
        actor: 'P1',
        kind: 'EFFECT',
        message: `${srcCard.name} (Auto): Dealt 1 damage.`,
        sourceInstanceId: 'inst-src-kg',
        targetInstanceIds: ['inst-tgt-sr'],
      },
      ...prev.actionLog,
    ],
  };

  const diff1 = diffMatchStatesForVisualFeedback(prev, nextExplicit, 1000);
  assert.ok(diff1);
  assert.equal(diff1.triggeredInstances['inst-src-kg']?.label, '⚡ (Auto)');
  assert.deepEqual(diff1.triggeredInstances['inst-src-kg']?.targetInstanceIds, ['inst-tgt-sr']);

  // Case 2: Fallback actor + card name matching when sourceInstanceId is omitted
  const nextFallback: MatchState = {
    ...prev,
    nextEventSeq: 11,
    players: {
      ...prev.players,
      P2: { ...prev.players.P2, frontSlots: [tgtInstAfter, null, null, null, null] },
    },
    actionLog: [
      {
        id: 10,
        turn: 2,
        phase: 'G',
        actor: 'P1',
        kind: 'EFFECT',
        message: `P1's ${srcCard.name} (Play): Dealt 1 damage to ${tgtCard.name}.`,
      },
      ...prev.actionLog,
    ],
  };

  const diff2 = diffMatchStatesForVisualFeedback(prev, nextFallback, 1000);
  assert.ok(diff2);
  assert.equal(diff2.triggeredInstances['inst-src-kg']?.label, '⚡ (Play)');
  assert.deepEqual(diff2.triggeredInstances['inst-src-kg']?.targetInstanceIds, ['inst-tgt-sr']);
});

test('EffectPromptPanel: resolveChroniteDualFaceOptionCards prioritizes Heralded faceCard & label over Chronites sourceCard', () => {
  const base = createInitialMatchState(
    { ...createEmptyLoyalty(), Chronites: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  // Dimension Weaver (CN025) Heralding Etinoyhcat / Tachyonite (CN001 / CN002)
  const dimensionWeaver = requireSeedCard('CN025');
  const heraldedPast = requireSeedCard('CN001');
  const heraldedFuture = requireSeedCard('CN002');

  // 1. Canonical CN_COMMIT_HERALD_FACE_CHOICE payload from chronites.ts
  const heraldPrompt = {
    kind: 'CHOOSE_OPTION' as const,
    player: 'P1' as const,
    title: `${dimensionWeaver.name} — Herald Past or Future Face`,
    description: `Choose Past or Future face of ${heraldedPast.name} / ${heraldedFuture.name}.`,
    options: [
      {
        label: `Past: ${heraldedPast.name} (Cost ${heraldedPast.cost || '0'})`,
        ops: [
          {
            op: 'FACTION_CUSTOM' as const,
            handlerId: 'CN_COMMIT_HERALD_FACE_CHOICE',
            payload: { fieldOwner: 'P1', faceCard: heraldedPast },
          },
        ],
      },
      {
        label: `Future: ${heraldedFuture.name} (Cost ${heraldedFuture.cost || '0'})`,
        ops: [
          {
            op: 'FACTION_CUSTOM' as const,
            handlerId: 'CN_COMMIT_HERALD_FACE_CHOICE',
            payload: { fieldOwner: 'P1', faceCard: heraldedFuture },
          },
        ],
      },
    ],
    remainingOps: [],
    context: {
      actor: 'P1' as const,
      sourceCard: dimensionWeaver,
      sourceInstanceId: 'inst-weaver',
    },
    canCancel: false,
  };

  const resolved1 = resolveChroniteDualFaceOptionCards(heraldPrompt, base, seedCatalog);
  assert.ok(resolved1);
  assert.equal(resolved1[0].faceCard.id, 'CN001');
  assert.equal(resolved1[0].isFuture, false);
  assert.equal(resolved1[1].faceCard.id, 'CN002');
  assert.equal(resolved1[1].isFuture, true);

  // 2. ZL005 Zal Merchant hand-reference / label prompt where sourceCard is ZL005 (or even a Chronite copier)
  const merchantState: MatchState = {
    ...base,
    players: {
      ...base.players,
      P2: { ...base.players.P2, hand: [heraldedPast] },
    },
  };
  const merchantPrompt = {
    ...heraldPrompt,
    options: [
      {
        label: `Play Past side: ${heraldedPast.name} (Back · Cost ${heraldedPast.cost || '0'})`,
        ops: [
          {
            op: 'FACTION_CUSTOM' as const,
            handlerId: 'ZL005_MERCHANT_CHOOSE_FACE',
            payload: { handOwner: 'P2', handIndex: 0, chosenSide: 'PAST' },
          },
        ],
      },
      {
        label: `Play Future side: ${heraldedFuture.name} (Front · Cost ${heraldedFuture.cost || '0'})`,
        ops: [
          {
            op: 'FACTION_CUSTOM' as const,
            handlerId: 'ZL005_MERCHANT_CHOOSE_FACE',
            payload: { handOwner: 'P2', handIndex: 0, chosenSide: 'FUTURE' },
          },
        ],
      },
    ],
  };

  const resolved2 = resolveChroniteDualFaceOptionCards(merchantPrompt, merchantState, seedCatalog);
  assert.ok(resolved2);
  assert.equal(resolved2[0].faceCard.id, 'CN001');
  assert.equal(resolved2[1].faceCard.id, 'CN002');
});
