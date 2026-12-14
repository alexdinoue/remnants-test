import test from 'node:test';
import assert from 'node:assert/strict';
import { makeBoardInstance } from '../engine/board';
import { createEmptyLoyalty } from '../engine/factions';
import { createInitialMatchState } from '../engine/reducer';
import type { BoardCardInstance, CardDefinition, MatchState } from '../engine/types';
import { computeBoardCardStatDiff, getPrintedStatBaseline } from './statDiff';

function makeTestCard(overrides: Partial<CardDefinition> = {}): CardDefinition {
  return {
    num: '1',
    id: 'TEST001',
    linkedCardId: null,
    layout: 'Text',
    name: 'Test Vanguard',
    faction: 'Kingdom',
    region: 'Front',
    type: 'Minion',
    loyaltyLevel: 1,
    cost: 'LV1',
    atk: 2,
    hp: 3,
    spd: 1,
    dur: null,
    effects: '',
    source: 'seed',
    originalOwner: 'P1',
    ...overrides,
  };
}

function makeActiveState(inst?: BoardCardInstance): MatchState {
  const base = createInitialMatchState(
    { ...createEmptyLoyalty(), Kingdom: 4 },
    { ...createEmptyLoyalty(), Kingdom: 4 },
    'MATCH'
  );
  const frontSlots = [...base.players.P1.frontSlots];
  const backSlots = [...base.players.P1.backSlots];
  if (inst) {
    if (inst.row === 'front') {
      frontSlots[inst.slotIndex] = inst;
    } else {
      backSlots[inst.slotIndex] = inst;
    }
  }
  return {
    ...base,
    stage: 'ACTIVE',
    phase: 'G',
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    players: {
      ...base.players,
      P1: {
        ...base.players.P1,
        frontSlots,
        backSlots,
      },
    },
  };
}

test('statDiff: unmodified minion reports neutral tone, zero deltas, and no tooltip clutter', () => {
  const card = makeTestCard({ atk: 2, hp: 3, spd: 1, dur: null });
  const inst = makeBoardInstance('inst-1', card, 'P1', 'front', 0, false);
  const state = makeActiveState(inst);

  const diff = computeBoardCardStatDiff(state, 'P1', inst);

  assert.equal(diff.hasAnyChange, false);
  assert.equal(diff.tooltipSummary, null);

  assert.equal(diff.atk.current, 2);
  assert.equal(diff.atk.printed, 2);
  assert.equal(diff.atk.delta, 0);
  assert.equal(diff.atk.tone, 'neutral');
  assert.equal(diff.atk.compactDelta, '');
  assert.equal(diff.atk.detailText, null);

  assert.equal(diff.hp.current, 3);
  assert.equal(diff.hp.maxHp, 3);
  assert.equal(diff.hp.printed, 3);
  assert.equal(diff.hp.delta, 0);
  assert.equal(diff.hp.maxDelta, 0);
  assert.equal(diff.hp.damage, 0);
  assert.equal(diff.hp.tone, 'neutral');
  assert.equal(diff.hp.visualTone, 'neutral');
  assert.equal(diff.hp.inspectorBreakdown, null);

  assert.equal(diff.spd.current, 1);
  assert.equal(diff.spd.delta, 0);
  assert.equal(diff.spd.tone, 'neutral');

  assert.equal(diff.dur.current, null);
  assert.equal(diff.dur.delta, 0);
  assert.equal(diff.dur.tone, 'neutral');
});

test('statDiff: buffed (+2) and debuffed (-1) ATK report accurate deltas and labels', () => {
  const card = makeTestCard({ atk: 2, hp: 3, spd: 1 });

  const buffedInst = makeBoardInstance('inst-buff', card, 'P1', 'front', 0, false, {
    tempAtkDeltaUntilEot: 2,
  });
  const buffedDiff = computeBoardCardStatDiff(makeActiveState(buffedInst), 'P1', buffedInst);
  assert.equal(buffedDiff.hasAnyChange, true);
  assert.equal(buffedDiff.atk.current, 4);
  assert.equal(buffedDiff.atk.printed, 2);
  assert.equal(buffedDiff.atk.delta, 2);
  assert.equal(buffedDiff.atk.tone, 'buff');
  assert.equal(buffedDiff.atk.compactDelta, '+2');
  assert.equal(buffedDiff.atk.detailText, '+2 from 2');
  assert.equal(buffedDiff.tooltipSummary, 'ATK 4 (base 2, +2)');

  const debuffedInst = makeBoardInstance('inst-debuff', card, 'P1', 'front', 0, false, {
    currentAtk: 1,
  });
  const debuffedDiff = computeBoardCardStatDiff(makeActiveState(debuffedInst), 'P1', debuffedInst);
  assert.equal(debuffedDiff.hasAnyChange, true);
  assert.equal(debuffedDiff.atk.current, 1);
  assert.equal(debuffedDiff.atk.printed, 2);
  assert.equal(debuffedDiff.atk.delta, -1);
  assert.equal(debuffedDiff.atk.tone, 'debuff');
  assert.equal(debuffedDiff.atk.compactDelta, '-1');
  assert.equal(debuffedDiff.atk.detailText, '-1 from 2');
  assert.equal(debuffedDiff.tooltipSummary, 'ATK 1 (base 2, -1)');
});

test('statDiff: distinguishes damaged HP, buffed Max HP, and simultaneously buffed + damaged HP', () => {
  const card = makeTestCard({ atk: 2, hp: 3, spd: 1 });

  // 1. Damaged only: current 1 < max 3 === printed 3
  const damaged = makeBoardInstance('hp-dmg', card, 'P1', 'front', 0, false, {
    currentHp: 1,
    maxHp: 3,
  });
  const dmgDiff = computeBoardCardStatDiff(makeActiveState(damaged), 'P1', damaged);
  assert.equal(dmgDiff.hp.current, 1);
  assert.equal(dmgDiff.hp.maxHp, 3);
  assert.equal(dmgDiff.hp.printed, 3);
  assert.equal(dmgDiff.hp.delta, -2);
  assert.equal(dmgDiff.hp.maxDelta, 0);
  assert.equal(dmgDiff.hp.damage, 2);
  assert.equal(dmgDiff.hp.isDamaged, true);
  assert.equal(dmgDiff.hp.isMaxModified, false);
  assert.equal(dmgDiff.hp.tone, 'debuff');
  assert.equal(dmgDiff.hp.visualTone, 'debuff');
  assert.equal(dmgDiff.hp.compactDelta, '-2');
  assert.equal(dmgDiff.hp.inspectorBreakdown, 'base 3 · -2 dmg');
  assert.equal(dmgDiff.tooltipSummary, 'HP 1/3 (base 3, -2 dmg)');

  // 2. Buffed Max HP (full): current 5 === max 5 > printed 3
  const buffed = makeBoardInstance('hp-buff', card, 'P1', 'front', 0, false, {
    currentHp: 5,
    maxHp: 5,
  });
  const buffDiff = computeBoardCardStatDiff(makeActiveState(buffed), 'P1', buffed);
  assert.equal(buffDiff.hp.current, 5);
  assert.equal(buffDiff.hp.maxHp, 5);
  assert.equal(buffDiff.hp.delta, 2);
  assert.equal(buffDiff.hp.maxDelta, 2);
  assert.equal(buffDiff.hp.damage, 0);
  assert.equal(buffDiff.hp.isDamaged, false);
  assert.equal(buffDiff.hp.isMaxModified, true);
  assert.equal(buffDiff.hp.tone, 'buff');
  assert.equal(buffDiff.hp.visualTone, 'buff');
  assert.equal(buffDiff.hp.compactDelta, '+2');
  assert.equal(buffDiff.hp.inspectorBreakdown, 'base 3 · +2');
  assert.equal(buffDiff.tooltipSummary, 'HP 5/5 (base 3, +2)');

  // 3. Simultaneously buffed + damaged above printed: base 3, max 5, current 4
  const buffedDamaged = makeBoardInstance('hp-mix-4', card, 'P1', 'front', 0, false, {
    currentHp: 4,
    maxHp: 5,
  });
  const mix4Diff = computeBoardCardStatDiff(makeActiveState(buffedDamaged), 'P1', buffedDamaged);
  assert.equal(mix4Diff.hp.current, 4);
  assert.equal(mix4Diff.hp.maxHp, 5);
  assert.equal(mix4Diff.hp.delta, 1);
  assert.equal(mix4Diff.hp.maxDelta, 2);
  assert.equal(mix4Diff.hp.damage, 1);
  assert.equal(mix4Diff.hp.isDamaged, true);
  assert.equal(mix4Diff.hp.isMaxModified, true);
  assert.equal(mix4Diff.hp.tone, 'buff');
  assert.equal(mix4Diff.hp.visualTone, 'damaged-buffed');
  assert.equal(mix4Diff.hp.compactDelta, '+1');
  assert.equal(mix4Diff.hp.inspectorBreakdown, 'base 3 · +2 max · -1 dmg');
  assert.equal(mix4Diff.tooltipSummary, 'HP 4/5 (base 3, +2 max, -1 dmg)');

  // 4. Buffed + damaged back to printed: base 3, max 5, current 3
  const buffedDamagedEven = makeBoardInstance('hp-mix-3', card, 'P1', 'front', 0, false, {
    currentHp: 3,
    maxHp: 5,
  });
  const mix3Diff = computeBoardCardStatDiff(
    makeActiveState(buffedDamagedEven),
    'P1',
    buffedDamagedEven
  );
  assert.equal(mix3Diff.hp.delta, 0);
  assert.equal(mix3Diff.hp.maxDelta, 2);
  assert.equal(mix3Diff.hp.damage, 2);
  assert.equal(mix3Diff.hp.isModified, true);
  assert.equal(mix3Diff.hp.visualTone, 'damaged-buffed');
  assert.equal(mix3Diff.hp.inspectorBreakdown, 'base 3 · +2 max · -2 dmg');
  assert.equal(mix3Diff.tooltipSummary, 'HP 3/5 (base 3, +2 max, -2 dmg)');
});

test('statDiff: modified DUR and SPD report buffs and debuffs accurately', () => {
  const spellCard = makeTestCard({
    type: 'Spell',
    region: 'Back',
    atk: null,
    hp: null,
    spd: 1,
    dur: 3,
  });

  const boosted = makeBoardInstance('dur-spd-up', spellCard, 'P1', 'back', 0, false, {
    currentDur: 5,
    customCounters: { statSpdDelta: 2 },
  });
  const boostedDiff = computeBoardCardStatDiff(makeActiveState(boosted), 'P1', boosted);
  assert.equal(boostedDiff.hasAnyChange, true);
  assert.equal(boostedDiff.spd.current, 3);
  assert.equal(boostedDiff.spd.printed, 1);
  assert.equal(boostedDiff.spd.delta, 2);
  assert.equal(boostedDiff.spd.tone, 'buff');
  assert.equal(boostedDiff.spd.detailText, '+2 from 1');
  assert.equal(boostedDiff.dur.current, 5);
  assert.equal(boostedDiff.dur.printed, 3);
  assert.equal(boostedDiff.dur.delta, 2);
  assert.equal(boostedDiff.dur.tone, 'buff');
  assert.equal(boostedDiff.dur.detailText, '+2 from 3');

  const lowered = makeBoardInstance('dur-spd-down', spellCard, 'P1', 'back', 0, false, {
    currentDur: 1,
    customCounters: { forcedSpdZero: 1 },
  });
  const loweredDiff = computeBoardCardStatDiff(makeActiveState(lowered), 'P1', lowered);
  assert.equal(loweredDiff.spd.current, 0);
  assert.equal(loweredDiff.spd.delta, -1);
  assert.equal(loweredDiff.spd.tone, 'debuff');
  assert.equal(loweredDiff.spd.detailText, '-1 from 1');
  assert.equal(loweredDiff.dur.current, 1);
  assert.equal(loweredDiff.dur.delta, -2);
  assert.equal(loweredDiff.dur.tone, 'debuff');
  assert.equal(loweredDiff.dur.detailText, '-2 from 3');
});

test('statDiff: facedown tokens (DRONE, HUSK, CROWD_MEMBER, VOID) and Purity use token baseline without leaking hidden stats', () => {
  // Underlying hidden card has big printed stats (5/6, SPD 2, DUR 4) that must NOT leak
  const hiddenBigCard = makeTestCard({
    atk: 5,
    hp: 6,
    spd: 2,
    dur: 4,
    faction: 'Chronites',
  });

  // DRONE: canonical 1/1, DUR null, SPD 0
  const drone = makeBoardInstance(
    'tok-drone',
    { ...hiddenBigCard, faceState: 'DRONE' },
    'P1',
    'front',
    0,
    false,
    { currentAtk: 1, currentHp: 1, maxHp: 1, currentDur: null }
  );
  const droneDiff = computeBoardCardStatDiff(makeActiveState(drone), 'P1', drone);
  assert.equal(droneDiff.isTokenFace, true);
  assert.equal(droneDiff.hasAnyChange, false);
  assert.equal(droneDiff.atk.printed, 1);
  assert.equal(droneDiff.hp.printed, 1);
  assert.equal(droneDiff.dur.printed, null);
  assert.equal(droneDiff.spd.printed, 0);

  // Buffed DRONE (+2 ATK -> 3/1) compares against 1/1 baseline, not hidden 5/6
  const buffedDrone = makeBoardInstance(
    'tok-drone-buff',
    { ...hiddenBigCard, faceState: 'DRONE' },
    'P1',
    'front',
    0,
    false,
    { currentAtk: 3, currentHp: 1, maxHp: 1, currentDur: null }
  );
  const buffedDroneDiff = computeBoardCardStatDiff(
    makeActiveState(buffedDrone),
    'P1',
    buffedDrone
  );
  assert.equal(buffedDroneDiff.atk.delta, 2);
  assert.equal(buffedDroneDiff.atk.tone, 'buff');
  assert.equal(buffedDroneDiff.atk.detailText, '+2 from 1');
  assert.equal(buffedDroneDiff.hp.delta, 0);

  // HUSK: canonical 0/1 DUR 1, SPD 0
  const husk = makeBoardInstance(
    'tok-husk',
    { ...hiddenBigCard, faceState: 'HUSK' },
    'P1',
    'front',
    0,
    false,
    { currentAtk: 0, currentHp: 1, maxHp: 1, currentDur: 1 }
  );
  const huskDiff = computeBoardCardStatDiff(makeActiveState(husk), 'P1', husk);
  assert.equal(huskDiff.isTokenFace, true);
  assert.equal(huskDiff.hasAnyChange, false);
  assert.equal(huskDiff.atk.printed, 0);
  assert.equal(huskDiff.hp.printed, 1);
  assert.equal(huskDiff.dur.printed, 1);
  assert.equal(huskDiff.spd.printed, 0);

  // CROWD_MEMBER: canonical —/—, DUR null, SPD 0
  const crowd = makeBoardInstance(
    'tok-crowd',
    { ...hiddenBigCard, faceState: 'CROWD_MEMBER' },
    'P1',
    'back',
    0,
    false,
    { currentAtk: null, currentHp: null, maxHp: null, currentDur: null }
  );
  const crowdDiff = computeBoardCardStatDiff(makeActiveState(crowd), 'P1', crowd);
  assert.equal(crowdDiff.isTokenFace, true);
  assert.equal(crowdDiff.hasAnyChange, false);
  assert.equal(crowdDiff.atk.printed, null);
  assert.equal(crowdDiff.hp.printed, null);
  assert.equal(crowdDiff.dur.printed, null);
  assert.equal(crowdDiff.spd.current, 0);
  assert.equal(crowdDiff.spd.printed, 0);

  // VOID & Purity baseline checks
  const voidInst = makeBoardInstance(
    'tok-void',
    { ...hiddenBigCard, faceState: 'VOID' },
    'P1',
    'front',
    0,
    false,
    { currentAtk: null, currentHp: null, maxHp: null, currentDur: null }
  );
  const voidBaseline = getPrintedStatBaseline(voidInst);
  assert.deepEqual(
    { atk: voidBaseline.atk, hp: voidBaseline.hp, dur: voidBaseline.dur, spd: voidBaseline.spd },
    { atk: null, hp: null, dur: null, spd: 0 }
  );

  const purityInst = makeBoardInstance('tok-purity', hiddenBigCard, 'P1', 'front', 0, false, {
    currentAtk: 1,
    currentHp: 1,
    maxHp: 1,
    currentDur: null,
    customFlags: { isPurityToken: true },
  });
  const purityDiff = computeBoardCardStatDiff(makeActiveState(purityInst), 'P1', purityInst);
  assert.equal(purityDiff.isTokenFace, true);
  assert.equal(purityDiff.hasAnyChange, false);
  assert.equal(purityDiff.atk.printed, 1);
  assert.equal(purityDiff.hp.printed, 1);

  // 0-declared-factions Purity Token uses 2/2 baseline without falsely reporting +1/+1 buff
  const purity2x2Card = {
    ...hiddenBigCard,
    type: 'Minion' as const,
    region: 'Front' as const,
    cost: '0',
    atk: 2,
    hp: 2,
    dur: null,
    effects: '',
  };
  const purity2x2Inst = makeBoardInstance('tok-purity-2', purity2x2Card, 'P1', 'front', 0, false, {
    currentAtk: 2,
    currentHp: 2,
    maxHp: 2,
    currentDur: null,
    customFlags: { isPurityToken: true },
  });
  const purity2x2Diff = computeBoardCardStatDiff(
    makeActiveState(purity2x2Inst),
    'P1',
    purity2x2Inst
  );
  assert.equal(purity2x2Diff.isTokenFace, true);
  assert.equal(purity2x2Diff.hasAnyChange, false);
  assert.equal(purity2x2Diff.atk.printed, 2);
  assert.equal(purity2x2Diff.hp.printed, 2);
});

test('statDiff: temporary Headline HP and Mimic face compare cleanly', () => {
  // Temporary Headline HP (0 -> 1, +1 temp) on a Back spell Headlined into Front
  const headlinedSpell = makeTestCard({
    type: 'Spell',
    region: 'Back',
    atk: null,
    hp: null,
    spd: 1,
    dur: 2,
  });
  const headlineInst = makeBoardInstance('hl-1', headlinedSpell, 'P1', 'front', 0, false, {
    currentHp: 1,
    maxHp: 1,
    customFlags: { tempHeadlineHp: true },
  });
  const hlDiff = computeBoardCardStatDiff(makeActiveState(headlineInst), 'P1', headlineInst);
  assert.equal(hlDiff.hasAnyChange, true);
  assert.equal(hlDiff.hp.isTempHeadlineHp, true);
  assert.equal(hlDiff.hp.printed, 0);
  assert.equal(hlDiff.hp.current, 1);
  assert.equal(hlDiff.hp.delta, 1);
  assert.equal(hlDiff.hp.tone, 'buff');
  assert.equal(hlDiff.hp.inspectorBreakdown, '0 → 1 · +1 temp');

  // Mimic compares against the currently mimicked face (`inst.card`)
  const originalMimic = makeTestCard({ name: 'Mimic', atk: 1, hp: 1, spd: 0 });
  const mimickedFace = makeTestCard({ name: 'Giant', atk: 4, hp: 5, spd: 1 });
  const mimicInst = makeBoardInstance('mimic-1', mimickedFace, 'P1', 'front', 0, false, {
    mimicOriginalCard: originalMimic,
    currentAtk: 4,
    currentHp: 5,
    maxHp: 5,
  });
  const mimicDiff = computeBoardCardStatDiff(makeActiveState(mimicInst), 'P1', mimicInst);
  assert.equal(mimicDiff.hasAnyChange, false);
  assert.equal(mimicDiff.atk.printed, 4);
  assert.equal(mimicDiff.hp.printed, 5);
});

test('statDiff: Clown (1/1), live stack Purity Token (1/1 & 2/2 without customFlags), Barracks Recruit (1/2), and Generator Spell (3 SPD) report token baselines cleanly', () => {
  const bigUnderlying = makeTestCard({ atk: 6, hp: 7, spd: 2, dur: null });

  // Clown token
  const clownCard: CardDefinition = {
    ...bigUnderlying,
    type: 'Minion',
    region: 'Front',
    cost: '0',
    atk: 1,
    hp: 1,
    effects: '(Auto): Create a Cheer instead of a Boo when this card leaves the field',
  };
  const clownInst = makeBoardInstance('clown-1', clownCard, 'P1', 'front', 0, false, {
    currentAtk: 1,
    currentHp: 1,
    maxHp: 1,
    mimicOriginalCard: bigUnderlying,
    customFlags: { isClownToken: true, isClown: true },
  });
  const clownDiff = computeBoardCardStatDiff(makeActiveState(clownInst), 'P1', clownInst);
  assert.equal(clownDiff.isTokenFace, true);
  assert.equal(clownDiff.hasAnyChange, false);
  assert.equal(clownDiff.atk.printed, 1);
  assert.equal(clownDiff.hp.printed, 1);

  // Live stack.ts Purity Token (detected via card.originalFace + 2/2 effectless Minion)
  const stackPurityCard: CardDefinition = {
    ...bigUnderlying,
    type: 'Minion',
    region: 'Front',
    cost: '0',
    atk: 2,
    hp: 2,
    spd: null,
    dur: null,
    effects: '',
    originalFace: bigUnderlying,
  };
  const stackPurityInst = makeBoardInstance('purity-stack', stackPurityCard, 'P1', 'front', 1, false, {
    currentAtk: 2,
    currentHp: 2,
    maxHp: 2,
  });
  const stackPurityDiff = computeBoardCardStatDiff(
    makeActiveState(stackPurityInst),
    'P1',
    stackPurityInst
  );
  assert.equal(stackPurityDiff.isTokenFace, true);
  assert.equal(stackPurityDiff.hasAnyChange, false);
  assert.equal(stackPurityDiff.atk.printed, 2);
  assert.equal(stackPurityDiff.hp.printed, 2);

  // ZL013 Barracks Recruit (1/2 effectless Front Minion with originalFace)
  const recruitCard: CardDefinition = {
    ...bigUnderlying,
    type: 'Minion',
    region: 'Front',
    cost: '0',
    atk: 1,
    hp: 2,
    spd: null,
    dur: null,
    effects: '',
    originalFace: bigUnderlying,
  };
  const recruitInst = makeBoardInstance('recruit-1', recruitCard, 'P1', 'front', 2, false, {
    currentAtk: 1,
    currentHp: 2,
    maxHp: 2,
  });
  const recruitDiff = computeBoardCardStatDiff(makeActiveState(recruitInst), 'P1', recruitInst);
  assert.equal(recruitDiff.isTokenFace, true);
  assert.equal(recruitDiff.hasAnyChange, false);
  assert.equal(recruitDiff.atk.printed, 1);
  assert.equal(recruitDiff.hp.printed, 2);

  // ZL018 Generator Spell (3 SPD Back Spell)
  const genCard: CardDefinition = {
    ...bigUnderlying,
    id: 'ZAL_GENERATOR_SPELL',
    type: 'Spell',
    region: 'Back',
    cost: '0',
    atk: null,
    hp: null,
    spd: 3,
    dur: null,
  };
  const genInst = makeBoardInstance('gen-1', genCard, 'P1', 'back', 0, false, {
    currentAtk: null,
    currentHp: null,
    maxHp: null,
    customFlags: { isGeneratorSpellToken: true },
  });
  const genDiff = computeBoardCardStatDiff(makeActiveState(genInst), 'P1', genInst);
  assert.equal(genDiff.isTokenFace, true);
  assert.equal(genDiff.hasAnyChange, false);
  assert.equal(genDiff.spd.printed, 3);
  assert.equal(genDiff.spd.current, 3);
});
