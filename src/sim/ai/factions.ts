import { isCrowdMember } from '../../engine/arena';
import { getEffectiveFactionTier, hasFactionAccess } from '../../engine/factionAccess';
import {
  cardHasFaction,
  doesInstanceIgnoreSlotLimit,
  getEndPhaseHandLimit,
  getHandMpCardsCount,
  getManaBatteryReserveHp,
  getRowSlotCapacity,
  instHasFaction,
  isMinionCard,
  parseCardCost,
  parseKingdomLevelCost,
} from '../../engine/factions';
import { getAbsorbableUnitCountForInstance } from '../../engine/geneHunters';
import {
  getStoreCapacityForInstance,
  getStoredMachinePowerInState,
} from '../../engine/machines';
import { isBoardCardInactive } from '../../engine/reducer';
import { getDeclaredFactionCount } from '../../engine/zal';
import type { BoardCardInstance, CardDefinition, MatchState, PlayerId } from '../../engine/types';
import type { MatchupContext } from './archetype';
import { GUIDELINE_GENOME, lookupCardPrior, type BotGenome } from './genome';

function collectControlledBoardCards(state: MatchState, playerId: PlayerId): BoardCardInstance[] {
  const out: BoardCardInstance[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (let i = 0; i < p.frontSlots.length; i++) {
      const inst = p.frontSlots[i];
      if (inst && inst.controller === playerId) out.push(inst);
    }
    for (let i = 0; i < p.backSlots.length; i++) {
      const inst = p.backSlots[i];
      if (inst && inst.controller === playerId) out.push(inst);
    }
  }
  return out;
}

export function isCantPlayFromHandCard(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes("can't be played while in a hand") ||
    eff.includes('can’t be played while in a hand') ||
    eff.includes('cannot be played while in a hand') ||
    eff.includes('cannot be played from hand')
  );
}

function countOpenRegularSlots(
  state: MatchState,
  playerId: PlayerId,
  row: 'front' | 'back'
): number {
  const p = state.players[playerId];
  const cap = getRowSlotCapacity(state, p, row);
  const slots = row === 'front' ? p.frontSlots : p.backSlots;
  let open = 0;
  for (let i = 0; i < cap; i++) {
    if ((slots[i] ?? null) === null) open += 1;
  }
  return open;
}

/**
 * 1. Kingdom Economy:
 * - kingdomLv tempo (diminishing returns past LV6)
 * - playedMaxKingdomLvThisTurn progress toward End-phase auto level-up
 * - T1-T3 consistent leveling bonus
 * - Orphan S (Use) penalty when unable to also level up at E
 * - curve-matched Kingdom cards in hand & activePayDiscount (Quarry / Wealth)
 */
export function evaluateKingdomEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  _matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Kingdom', 0, undefined, state)) return 0;

  const w = genome.weights;
  let score = 0;
  const lv = p.resources.kingdomLv;
  // Core tempo value of Kingdom LV (LV 1..6 highest marginal value)
  const coreLv = Math.min(lv, 6);
  const extraLv = Math.max(0, lv - 6);
  score += (coreLv - 1) * 5.2 + extraLv * 2.2;

  // Progress toward End-phase auto level-up this turn
  const hasLeveledOrWillAutoLevel =
    p.kingdomLeveledThisTurn ||
    (state.activePlayer === playerId && p.playedMaxKingdomLvThisTurn >= lv);

  if (p.kingdomLeveledThisTurn) {
    score += 2.4;
  } else if (state.activePlayer === playerId && p.playedMaxKingdomLvThisTurn >= lv) {
    score += 5.4;
  }

  // Designer guideline: Turn 1-3 consistent natural curve leveling is critical
  // (do not double-count S (Use) draw/combat skips here so Even Kingdom doesn't starve itself of cards)
  if (
    state.turnNumber <= 3 &&
    hasLeveledOrWillAutoLevel &&
    !p.kingdomSkippedBattleAndDraw &&
    w.kingdomEarlyLevelBonus > 0
  ) {
    score += w.kingdomEarlyLevelBonus;
  }

  // Curve-matched Kingdom cards in hand
  let curveMatches = 0;
  let prevLvMatches = 0;
  let hasNextOrCurrentLvKingdomInHand = false;
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard || !cardHasFaction(c, 'Kingdom')) continue;
    const cardLv = parseKingdomLevelCost(c.cost);
    if (cardLv === null) continue;
    if (cardLv >= lv) {
      hasNextOrCurrentLvKingdomInHand = true;
    }
    if (cardLv <= lv) {
      score += 1.4;
      curveMatches += 1;
      if (cardLv === lv - 1) prevLvMatches += 1;
    } else if (cardLv === lv + 1) {
      score += 0.9;
    } else if (cardLv > lv + 2) {
      score -= 0.7;
    }
  }

  // Active Pay discount (e.g., Quarry / Wealth)
  if (p.activePayDiscount && p.activePayDiscount.amount > 0) {
    const usableMult = curveMatches > 0 || p.hand.some((c) => !c.isMpCard) ? 2.4 : 0.8;
    score += p.activePayDiscount.amount * usableMult;
  }

  // Kingdom L2 S (Use) skips BOTH Draw phase AND Combat phase this turn!
  // Designer guideline: NEVER trigger S (Use) unless you can ALSO level up at E this turn
  // ("Even Kingdom" double-leveling).
  if (p.kingdomSkippedBattleAndDraw && state.activePlayer === playerId && state.phase !== 'E') {
    const board = controlled ?? collectControlledBoardCards(state, playerId);
    let frontAtk = 0;
    for (let i = 0; i < board.length; i++) {
      const b = board[i];
      if (b.row === 'front' && !isBoardCardInactive(b) && (b.currentAtk ?? 0) > 0) {
        frontAtk += b.currentAtk ?? 0;
      }
    }

    // After S (Use), lv has already incremented by 1. To ALSO level at E (either via Auto play
    // or E Discard Level), we need playedMaxKingdomLvThisTurn >= lv OR a Kingdom card in hand
    // with LV >= lv.
    const canAlsoLevelAtE =
      p.playedMaxKingdomLvThisTurn >= lv || hasNextOrCurrentLvKingdomInHand;

    const lostCombatPenalty = frontAtk * 3.5;

    if (!canAlsoLevelAtE && w.kingdomOrphanSUsePenalty > 0) {
      // Orphan S (Use): skipped Draw + Combat and CANNOT even double-level at E!
      score -= w.kingdomOrphanSUsePenalty + lostCombatPenalty + (p.hand.length <= 3 ? 6.0 : 3.5);
    } else if (canAlsoLevelAtE && w.kingdomOrphanSUsePenalty > 0) {
      // Valid Even Kingdom double-level line: only worthwhile when lacking a current-LV play,
      // holding enough cards to skip Draw, and not giving up Combat damage!
      const lostDrawPenalty = p.hand.length <= 3 ? 7.2 : 4.6;
      const hadCurvePenalty = prevLvMatches > 0 ? 3.8 : 0;
      const doubleLevelCredit = prevLvMatches === 0 && lv <= 4 && p.hand.length >= 4 ? 1.8 : 0.0;
      score += doubleLevelCredit - lostDrawPenalty - lostCombatPenalty - hadCurvePenalty;
    } else {
      // Baseline behavior (gen-000)
      const lostDrawPenalty = p.hand.length <= 3 ? 7.5 : 4.8;
      const hadCurvePenalty = prevLvMatches > 0 ? 3.5 : 0;
      score -= lostDrawPenalty + lostCombatPenalty + hadCurvePenalty;
    }
  }

  return score * w.kingdomWeight;
}

/**
 * 2. Sorcerers Economy:
 * - Hand MP buffer (sweet spot 3..7, penalize 0 MP when holding Sorcerers)
 * - Early draw greed (T1-T4) & Mana Battery reserve MP
 * - Attached MP on active Drain / MP-scaling units
 * - Unproductive recursion cycle penalty & Oblivion fuel
 */
export function evaluateSorcerersEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  _matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Sorcerers', 0, undefined, state)) return 0;

  const w = genome.weights;
  let score = 0;
  const handMp = getHandMpCardsCount(p);
  const discardMp = p.discard.filter((c) => c.isMpCard).length;
  const faceupCount = p.hand.length - handMp;
  const board = controlled ?? collectControlledBoardCards(state, playerId);
  const hasSorcL1 = hasFactionAccess(p, 'Sorcerers', 1, undefined, state);
  const hasSorcNeed =
    p.hand.some((c) => !c.isMpCard && cardHasFaction(c, 'Sorcerers')) ||
    board.some((b) => instHasFaction(b, 'Sorcerers'));

  // Hand MP buffer: builds cleanly up to 5 MP while preserving playable non-MP cards in hand
  if (handMp === 0 && hasSorcNeed) {
    score -= 3.5;
  } else if (handMp <= 4) {
    score += handMp * 3.55;
  } else if (handMp === 5) {
    score += 14.2 + (faceupCount >= 2 ? 3.35 : 1.2);
  } else if (handMp <= 7) {
    const midRate = faceupCount >= 2 ? 1.8 : 0.9;
    score += 17.55 + (handMp - 5) * midRate;
  } else {
    score += 21.15 + (handMp - 7) * 0.25;
  }

  // Sorcerers L1 D (Auto) returns ALL MP cards in Discard to Hand every Draw phase:
  // value Discard MP as next-turn recoverable MP (slightly below live Hand MP so MP isn't wasted,
  // without penalizing actually casting Sorcerers spells!).
  if (hasSorcL1 && discardMp > 0) {
    score += Math.min(discardMp, 6) * 2.45 + Math.max(0, discardMp - 6) * 0.4;
  }

  // Encourage keeping at least 1-2 playable non-MP cards in hand (rewards 3MP->Draw when empty)
  if (faceupCount === 0 && handMp >= 2) {
    score -= 3.8;
  }

  // Designer guideline: T1-T4 Sorcerers greed for draw & card flow while growing MP.
  // Count live board deployments + recoverable Discard MP alongside Hand so playing cards on T1-T4 isn't penalized!
  if (w.sorcerersEarlyDrawGreed > 0 && state.turnNumber <= 4) {
    const activeFlow = Math.min(p.hand.length + (hasSorcL1 ? discardMp : 0) + board.length, 8);
    score += activeFlow * (w.sorcerersEarlyDrawGreed * 0.4);
    if (handMp + (hasSorcL1 ? discardMp : 0) >= 3 && p.deck.length >= 6) {
      score += w.sorcerersEarlyDrawGreed * 0.35;
    }
  }

  // Reserve MP from Mana Battery HP >= 2
  const reserveHp = getManaBatteryReserveHp(p);
  const safeBatteryMp = reserveHp > 0 ? Math.max(0, reserveHp - 1) : 0;
  if (reserveHp > 0) {
    score += safeBatteryMp * 1.15 + 2.0;
  }

  // Sorcerers L3+ skips the normal Draw-phase 1-card draw (phases.ts: Sorcerers L3 -1 draw),
  // relying on `3 MP -> Draw 1` + `Sorcerers L1 D (Auto)` Discard-MP recovery as its permanent draw engine!
  // Never strand ourselves at 0 playable non-MP hand cards AND < 3 recoverable MP (Hand MP + Discard MP + safe Battery)!
  if (hasFactionAccess(p, 'Sorcerers', 3, undefined, state)) {
    const recoverableMp = handMp + discardMp + safeBatteryMp;
    const hasActiveOverloadOrDraw = board.some(
      (b) => !isBoardCardInactive(b) && b.card.effects.toLowerCase().includes('draw ')
    );
    if (faceupCount === 0 && !hasActiveOverloadOrDraw && recoverableMp < 3 && p.deck.length > 0) {
      score -= (3 - recoverableMp) * 7.5;
    }
  }

  // Attached MP on active Drain / MP-scaling board units + recursion loop check
  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    if (isBoardCardInactive(inst)) continue;

    const attCount = inst.attachedMp.length;
    if (attCount > 0) {
      const eff = inst.card.effects.toLowerCase();
      const scalesWithMp =
        eff.includes('attached mp') || eff.includes('mp attached') || eff.includes('each mp');
      const drainMatches = Array.from(eff.matchAll(/drain\s+(?:up\s+to\s+)?(\d+)/gi)).map((m) =>
        parseInt(m[1], 10)
      );
      if (scalesWithMp) {
        score += Math.min(attCount, 6) * 3.8 + Math.max(0, attCount - 6) * 0.8;
      } else if (drainMatches.length > 0) {
        const maxDrain = Math.max(...drainMatches);
        const usefulCap = eff.includes('(use)') ? Math.min(maxDrain + 1, 5) : maxDrain;
        score += Math.min(attCount, usefulCap) * 3.8 + Math.max(0, attCount - usefulCap) * 1.1;
      } else {
        score += Math.min(attCount, 3) * 0.7;
      }
    }

    // Penalize sitting on negative-engine recursion spells (e.g. Reconstitute) while deck is healthy
    if (w.sorcerersCycleLoopPenalty > 0) {
      const prior = lookupCardPrior(genome, inst.card);
      if (prior && (prior.boardEngineBonus ?? 0) < 0 && p.deck.length > 10) {
        score -= w.sorcerersCycleLoopPenalty * 0.35;
      }
    }
  }

  // Oblivion fuel (value actual `(Obl)` ability cards strongly, tiny tie-break on raw Oblivion count
  // so Sorcerers never self-mill their own deck just to pad non-(Obl) Oblivion count!)
  const oblLen = p.oblivion.length;
  if (oblLen > 0) {
    score += Math.min(oblLen, 8) * 0.1;
    let oblAbilityCount = 0;
    for (let i = 0; i < oblLen; i++) {
      if (p.oblivion[i].effects.includes('(Obl)')) {
        oblAbilityCount += 1;
      }
    }
    score += Math.min(oblAbilityCount, 3) * 1.6;
  }

  return score * w.sorcerersWeight;
}

/**
 * 3. Arena Economy:
 * - Crowd Member count (capped at 1-3 for BLITZ_LOW decks, 4 for COMBO_HIGH)
 * - Cheer / Boo pool alignment with hand costs on own turn AND opponent-turn banking!
 * - Sidelined opponent threats waiting to return to Front
 * - Front-cap (1 vs 3) efficiency & overflow loss avoidance
 */
export function evaluateArenaEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Arena', 0, undefined, state)) return 0;

  const w = genome.weights;
  let score = 0;
  const board = controlled ?? collectControlledBoardCards(state, playerId);

  let crowdCount = 0;
  let sidelinedThreats = 0;
  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    if (isCrowdMember(inst)) {
      crowdCount += 1;
    } else if (inst.customFlags?.sidelinedOpponentCard) {
      sidelinedThreats += 1;
      score += 3.0 + (inst.card.atk ?? 0) * 0.6 + (inst.card.hp ?? 0) * 0.4;
    }
  }

  // Designer guideline: Blitz Agro wants only 1-3 Crowd Members; Combo/Ramp wants up to 4
  const isSelfPerspective = matchup !== undefined && state.activePlayer === playerId;
  const isBlitzCrowd =
    (isSelfPerspective && matchup.selfProfile.crowdBuildStyle === 'BLITZ_LOW') ||
    (!isSelfPerspective && matchup?.oppProfile.crowdBuildStyle === 'BLITZ_LOW');
  const crowdCap = isBlitzCrowd
    ? Math.max(2, Math.min(4, Math.round(w.arenaBlitzCrowdCap) + 1))
    : 4;

  score +=
    (Math.min(crowdCount, crowdCap) * 3.1 + Math.max(0, crowdCount - crowdCap) * 0.55) *
    w.arenaCrowdWeight;

  // Cheer / Boo demand from hand
  const declaredCount = getDeclaredFactionCount(p);
  let wantCheer = 0;
  let wantBoo = 0;
  let wantEither = 0;
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard) continue;
    const parsed = parseCardCost(c, declaredCount);
    wantCheer += parsed.arenaCheers;
    wantBoo += parsed.arenaBoos;
    wantEither += parsed.arenaEitherCheerOrBoo;
  }

  const cheers = Math.max(0, p.resources.arenaCheers);
  const boos = Math.max(0, p.resources.arenaBoos);
  // Active player in G, C, or R can spend Cheers/Boos THIS turn (C flows straight into R)!
  const canSpendThisTurn =
    state.activePlayer === playerId &&
    (state.phase === 'G' || state.phase === 'C' || state.phase === 'R');

  const alignedCheers = Math.min(cheers, wantCheer + wantEither);
  const excessCheers = Math.max(0, cheers - alignedCheers);
  const alignedBoos = Math.min(
    boos,
    wantBoo + Math.max(0, wantEither - Math.max(0, alignedCheers - wantCheer))
  );
  const excessBoos = Math.max(0, boos - alignedBoos);

  if (canSpendThisTurn) {
    score += alignedCheers * 2.5 + Math.min(excessCheers, 3) * 0.65;
    score += alignedBoos * 2.5 + Math.min(excessBoos, 3) * 0.65;
  } else if (state.activePlayer !== playerId && w.arenaOpponentTurnBankBonus > 0) {
    // Designer guideline: Ebb-and-flow combo rhythm — tapping Crowd Members on opponent's turn
    // banks Cheers/Boos that persist into YOUR upcoming turn while Crowd Members unexhaust at S!
    // Discounted strictly below active-turn value (0.55x) so Combat kills never punish the attacker.
    const bankRate = w.arenaOpponentTurnBankBonus * 0.55;
    score +=
      (alignedCheers + alignedBoos) * bankRate +
      Math.min(excessCheers + excessBoos, 3) * (bankRate * 0.45);
  }

  // Front-cap efficiency: avoid End-phase overflow destruction
  const frontCap = getRowSlotCapacity(state, p, 'front');
  let nonIgnoredFront = 0;
  for (let i = 0; i < p.frontSlots.length; i++) {
    const inst = p.frontSlots[i];
    if (inst && !doesInstanceIgnoreSlotLimit(inst, 'front')) {
      nonIgnoredFront += 1;
    }
  }
  if (nonIgnoredFront > frontCap) {
    score -= (nonIgnoredFront - frontCap) * 7.5;
  } else if (frontCap === 1 && nonIgnoredFront === 1 && sidelinedThreats === 0) {
    score += 0.6;
  }

  return score * w.arenaWeight;
}

/**
 * 4. Machines Economy:
 * - Permanent Material ramp (with anti-hoard penalty when board is empty/thin!)
 * - Pool Power vs Stored Power (strongly values Stored > Unstored before End phase)
 * - Drone swarm momentum & Store capacity utilization
 */
export function evaluateMachinesEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  _matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Machines', 0, undefined, state)) return 0;

  const w = genome.weights;
  let score = 0;
  const material = Math.max(0, p.resources.machineMaterial);
  const poolPower = Math.max(0, p.resources.machinePower);
  const storedPower = getStoredMachinePowerInState(state, playerId);

  const board = controlled ?? collectControlledBoardCards(state, playerId);
  let droneCount = 0;
  let activeFrontCount = 0;
  let totalStoreCap = 0;
  let initializeEngineCount = 0;

  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    const inactive = isBoardCardInactive(inst);
    if (inst.card.faceState === 'DRONE') {
      droneCount += 1;
    }
    if (inst.row === 'front' && !inactive) {
      activeFrontCount += 1;
    }
    const cap = getStoreCapacityForInstance(inst);
    if (cap > 0) {
      totalStoreCap += cap;
    }
    if (!inactive && inst.card.effects.toLowerCase().includes('initialize')) {
      initializeEngineCount += 1;
    }
  }

  // Permanent Material ramp (diminishing sharply above 5 so Drones beat excess hoarding)
  score += Math.min(material, 5) * 2.8 + Math.max(0, material - 5) * 0.6;

  // Designer guideline: penalize Material Hoard / Hand-Cap Bleed anti-pattern!
  const isEndRisk =
    state.activePlayer !== playerId || state.phase === 'R' || state.phase === 'E';
  if (w.machinesMaterialHoardPenalty > 0 && material >= 5) {
    const boardThin = activeFrontCount + droneCount <= 1;
    if (boardThin) {
      score -= (material - 4) * w.machinesMaterialHoardPenalty;
    }
    const nonMpHand = p.hand.filter((c) => !c.isMpCard).length;
    const handLimit = getEndPhaseHandLimit(p, state);
    if (isEndRisk && nonMpHand > handLimit) {
      score -= (nonMpHand - handLimit) * (w.machinesMaterialHoardPenalty * 1.15);
    }
  }

  // Stored Power persists across turns while Pool Power clears at End phase.
  // Keep marginal Power value realistic (1.35/P up to 6, 0.65/P for 7..10) so storing unused
  // Power before End phase is still strongly rewarded (+1.10/P vs pool), without pricing out
  // 6P-10P payoff spells & minions (e.g. removal, global ATK boosters, heavy bodies)!
  const poolWeight = isEndRisk ? 0.25 : 0.95;
  const storedCore = Math.min(storedPower, 6);
  const storedMid = Math.min(Math.max(0, storedPower - 6), 4);
  const storedHigh = Math.max(0, storedPower - 10);
  score += storedCore * 1.35 + storedMid * 0.65 + storedHigh * 0.2;
  score += Math.min(poolPower, 10) * poolWeight;

  // Drone army & Store capacity utilization
  score +=
    (Math.min(droneCount, 5) * 1.9 + Math.max(0, droneCount - 5) * 0.6) *
    w.machinesDroneWeight;
  score += Math.min(totalStoreCap, 8) * 1.1;
  if (totalStoreCap > 0 && storedPower > 0) {
    score += Math.min(1, storedPower / totalStoreCap) * 1.5;
  }

  // Early Initialize acceleration bonus
  if (w.machinesInitAccelBonus > 0 && state.turnNumber <= 4 && initializeEngineCount > 0) {
    score += Math.min(initializeEngineCount, 2) * (w.machinesInitAccelBonus * 0.7);
  }

  return score * w.machinesWeight;
}

/**
 * 5. Chronites Economy:
 * - chroniteCn pool + set-aside CN cards
 * - Past/Future board coverage & Aging/Revert DUR timing
 * - Avoidable full-row Age/Revert collision penalty
 * - Early draw/engine setup bonus & L4 protection awareness
 */
export function evaluateChronitesEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  _matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Chronites', 0, undefined, state)) return 0;

  const w = genome.weights;
  let score = 0;
  const cnPool = Math.max(0, p.resources.chroniteCn);
  const setAsideCount = p.chroniteSetAsideCards.length;

  score += Math.min(cnPool, 6) * 2.4 + Math.max(0, cnPool - 6) * 0.8;
  score += Math.min(setAsideCount, 5) * 3.1;

  // L4 protection awareness: keeping set-aside cards fuels L4
  const tier = getEffectiveFactionTier(p, 'Chronites', state) ?? 0;
  if (tier >= 4 && setAsideCount > 0) {
    score += 1.6;
  }

  // Past/Future board coverage & Aging/Revert DUR collision check
  const board = controlled ?? collectControlledBoardCards(state, playerId);
  const openFront = countOpenRegularSlots(state, playerId, 'front');
  const openBack = countOpenRegularSlots(state, playerId, 'back');

  let pastCount = 0;
  let futureCount = 0;
  let agingIntoFrontSoon = 0;
  let agingHeraldOnDestroySoon = 0;
  let revertingIntoBackSoon = 0;
  let chronEngineCount = 0;

  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    if (!instHasFaction(inst, 'Chronites') || isBoardCardInactive(inst)) continue;

    const eff = inst.card.effects.toLowerCase();
    if (eff.includes('draw ') || eff.includes('herald')) {
      chronEngineCount += 1;
    }

    if (inst.row === 'back') {
      pastCount += 1;
      if (inst.card.linkedCardId && inst.currentDur !== null) {
        if (inst.currentDur === 1) {
          agingIntoFrontSoon += 1;
          if (eff.includes('destroyed') && eff.includes('herald')) {
            agingHeraldOnDestroySoon += 1;
          }
          if (openFront > 0 || w.chronitesFullRowAgePenalty === 0) {
            score += 2.0;
          }
        } else if (inst.currentDur === 2) {
          score += 1.0;
        }
      }
    } else {
      futureCount += 1;
      if (inst.card.linkedCardId && inst.currentDur !== null) {
        if (inst.currentDur >= 2) {
          score += 1.1;
        } else if (inst.currentDur === 1) {
          revertingIntoBackSoon += 1;
          score -= 0.7;
        }
      }
    }
  }

  // Designer guideline: penalize heading into a full-row 1-DUR Age/Revert self-destruction!
  // Soften penalty for Past units with on-destroy Herald payoffs (which still cycle value even if Front is full).
  if (w.chronitesFullRowAgePenalty > 0) {
    const ageOverflow = Math.max(0, agingIntoFrontSoon - openFront);
    const revertOverflow = Math.max(0, revertingIntoBackSoon - openBack);
    if (ageOverflow > 0) {
      const softCount = Math.min(ageOverflow, agingHeraldOnDestroySoon);
      const hardCount = ageOverflow - softCount;
      score -=
        hardCount * w.chronitesFullRowAgePenalty +
        softCount * (w.chronitesFullRowAgePenalty * 0.35);
    }
    if (revertOverflow > 0) {
      score -= revertOverflow * (w.chronitesFullRowAgePenalty * 0.85);
    }
  }

  // Early draw/Herald engine priority
  if (w.chronitesEarlyDrawBonus > 0 && state.turnNumber <= 4) {
    if (chronEngineCount > 0) {
      score += Math.min(chronEngineCount, 2) * (w.chronitesEarlyDrawBonus * 0.65);
    }
    const nonMpHand = p.hand.filter((c) => !c.isMpCard).length;
    if (nonMpHand === 0) {
      score -= w.chronitesEarlyDrawBonus * 1.2;
    }
  }

  if (pastCount > 0 && futureCount > 0) {
    score += 2.2;
  }

  return score * w.chronitesWeight;
}

/**
 * 6. Reanimators Economy:
 * - Discard pile depth toward 8-card threshold (floor(discard / 8))
 * - Living Bury draw procs on own turn
 * - Burying "can't be played from hand" cards into Discard
 * - Deck-out reshuffle wipe guard when holding a large Discard pile
 */
export function evaluateReanimatorsEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  _matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Reanimators', 0, undefined, state)) return 0;

  const w = genome.weights;
  let score = 0;
  const discLen = p.discard.length;
  // Preserve FULL value of a stacked Discard even when deck is low so triggering a self-reshuffle
  // (which empties Discard back to 0) is NEVER rewarded by a vanishing cliff penalty!
  const fullThresholds = Math.min(Math.floor(discLen / 8), 3);
  const partialProgress = discLen < 24 ? discLen % 8 : 0;
  score += fullThresholds * 5.2 + partialProgress * 0.55;

  // Modest cushion nudge when deck is tiny (strictly smaller than one Discard threshold!)
  // so the bot avoids gratuitous self-mill without ever preferring a reshuffle wipe.
  if (w.reanimatorsReshuffleRiskPenalty > 0 && discLen >= 8 && p.deck.length <= 3) {
    const cushionPenalty = Math.min(
      2.6,
      (4 - p.deck.length) * Math.min(w.reanimatorsReshuffleRiskPenalty * 0.055, 0.85)
    );
    score -= cushionPenalty;
  }

  // Designer guideline: reward farming Living Bury draw procs on own turn
  if (
    w.reanimatorsLivingBuryBonus > 0 &&
    state.activePlayer === playerId &&
    p.livingBuryDrawsThisTurn > 0
  ) {
    score += Math.min(p.livingBuryDrawsThisTurn, 2) * w.reanimatorsLivingBuryBonus;
  }

  // Living cards in hand (free draw when buried on own turn) & unplayable-from-hand cards
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.hasLiving) score += 1.9;
    if (w.reanimatorsDiscardPlayableFodderBonus > 0 && isCantPlayFromHandCard(c)) {
      // Stranded in hand: slight penalty so Burying it into Discard is rewarded
      score -= w.reanimatorsDiscardPlayableFodderBonus * 0.55;
    }
  }

  const board = controlled ?? collectControlledBoardCards(state, playerId);
  for (let i = 0; i < board.length; i++) {
    if (board[i].card.hasLiving) score += 1.0;
  }

  // Reanimate-eligible high-value targets in Discard (fast scan, top 6)
  const tier = getEffectiveFactionTier(p, 'Reanimators', state) ?? 0;
  if (discLen > 0) {
    const targetMult = tier >= 1 ? 1.0 : 0.45;
    let bestTargetsSum = 0;
    let unplayableInDiscardCount = 0;
    let counted = 0;
    for (let i = discLen - 1; i >= 0 && counted < 6; i--) {
      const c = p.discard[i];
      if (c.isMpCard) continue;
      if (isCantPlayFromHandCard(c)) {
        unplayableInDiscardCount += 1;
      }
      if (!isMinionCard(c)) continue;
      if ((c.hp ?? 0) <= 0 && (c.atk ?? 0) <= 0) continue;
      bestTargetsSum += 1.0 + (c.atk ?? 0) * 0.4 + (c.hp ?? 0) * 0.3;
      counted += 1;
    }
    score += bestTargetsSum * 0.55 * targetMult;
    if (w.reanimatorsDiscardPlayableFodderBonus > 0 && unplayableInDiscardCount > 0) {
      score += Math.min(unplayableInDiscardCount, 3) * (w.reanimatorsDiscardPlayableFodderBonus * 0.5);
    }
  }

  return score * w.reanimatorsWeight;
}

/**
 * 7. Gene Hunters Economy:
 * - Controlled Absorbable units & Husk readiness
 * - Row placement discipline: fragile Back engines in Back, Husks/tanks in Front
 * - Husk pop-out insurance on big minions & absorbed Gene count
 */
export function evaluateGeneHuntersEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  _matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Gene Hunters', 0, undefined, state)) return 0;

  const w = genome.weights;
  let score = 0;
  const board = controlled ?? collectControlledBoardCards(state, playerId);
  const tier = getEffectiveFactionTier(p, 'Gene Hunters', state) ?? 0;
  const declaredCount = getDeclaredFactionCount(p);

  let hasAbsorbPayoffInHand = false;
  let handHusks = 0;
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.faceState === 'HUSK') {
      handHusks += 1;
    } else if (!c.isMpCard && parseCardCost(c, declaredCount).geneAbsorb > 0) {
      hasAbsorbPayoffInHand = true;
    }
  }

  const wantsAbsorbFuel = tier >= 1 || hasAbsorbPayoffInHand;

  let totalAbsorbUnits = 0;
  let boardHusks = 0;
  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    const inactive = isBoardCardInactive(inst);
    totalAbsorbUnits += getAbsorbableUnitCountForInstance(inst);

    if (inst.card.faceState === 'HUSK') {
      boardHusks += 1;
      // Designer guideline: chump Husks belong in Front to block
      if (w.geneBackEnginePlacementBonus > 0 && inst.row === 'front' && !inactive) {
        score += 0.7;
      }
    } else if (!inactive) {
      // Designer guideline: put fragile Any-row utility/draw engines in Back when Front has cover
      // (avoid starving Front of all blockers in fast/mirror races!)
      if (w.geneBackEnginePlacementBonus > 0) {
        const prior = lookupCardPrior(genome, inst.card);
        const eff = inst.card.effects.toLowerCase();
        const isFragileBackEngine =
          Boolean(prior?.fragileBackEngine) ||
          (inst.card.region === 'Any' &&
            (inst.card.atk ?? 0) <= 1 &&
            (eff.includes('draw ') || eff.includes('convert') || eff.includes('search your deck')));
        if (isFragileBackEngine) {
          const hasFrontCover = p.frontSlots.some((s) => s !== null && !isBoardCardInactive(s));
          score +=
            inst.row === 'back'
              ? hasFrontCover
                ? w.geneBackEnginePlacementBonus * 0.6
                : w.geneBackEnginePlacementBonus * 0.25
              : hasFrontCover
                ? -w.geneBackEnginePlacementBonus * 0.35
                : 0;
        }
      }

      if (inst.absorbedCards.length > 0) {
        let huskUnderCount = 0;
        for (let j = 0; j < inst.absorbedCards.length; j++) {
          const entry = inst.absorbedCards[j];
          score += entry.faceDownHusk ? 1.35 : 3.2;
          if (entry.faceDownHusk) huskUnderCount += 1;
        }
        // Designer guideline: value Husk pop-out insurance on tall minions
        if (
          w.geneHuskPopoutInsurance > 0 &&
          huskUnderCount > 0 &&
          ((inst.currentAtk ?? 0) >= 3 || (inst.currentHp ?? 0) >= 3)
        ) {
          score += w.geneHuskPopoutInsurance;
        }
      }
    }
  }

  if (wantsAbsorbFuel) {
    score += Math.min(totalAbsorbUnits, 8) * 1.35;
    score += Math.min(handHusks, 2) * 1.1;
    score += Math.min(boardHusks, 3) * 1.9;
  } else {
    // Non-Gene decks with incidental LR0 access shouldn't turn good cards into Husks
    score -= handHusks * 1.8;
  }

  return score * w.geneHuntersWeight;
}

/**
 * 8. Zal Economy:
 * - Purity / Void readiness (Void cards valuable with Purity granter, penalized without)
 * - pendingCostReduction & buildingCostReductionUntilStartOf
 * - allFactionsL0, Tax efficiency, & early draw/control engine setup
 */
export function evaluateZalEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  _matchup?: MatchupContext
): number {
  const p = state.players[playerId];
  const hasZalPresence =
    p.usesZal ||
    p.allFactionsL0 ||
    p.pendingCostReduction !== null ||
    p.buildingCostReductionUntilStartOf !== null ||
    p.hand.some((c) => c.faction === 'Zal' || c.faceState === 'VOID' || c.l0Override);
  if (!hasZalPresence) return 0;

  const w = genome.weights;
  let score = 0;
  const board = controlled ?? collectControlledBoardCards(state, playerId);

  let hasPurityGranter = false;
  let activeZalEngines = 0;
  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    if (inst.effectsDisabled || isBoardCardInactive(inst)) continue;
    if (inst.customFlags?.grantsPurityTokenPlay) {
      hasPurityGranter = true;
    }
    if (inst.card.faction === 'Zal') {
      const eff = inst.card.effects.toLowerCase();
      if (eff.includes('draw ') || eff.includes('cost') || eff.includes('purity')) {
        activeZalEngines += 1;
      }
    }
  }

  let voidInHand = 0;
  let l0Overrides = 0;
  let zalHandCards = 0;
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.faceState === 'VOID') voidInHand += 1;
    if (c.l0Override) l0Overrides += 1;
    if (c.faction === 'Zal' && !c.isMpCard) zalHandCards += 1;
  }

  if (hasPurityGranter) {
    score += 2.5 + Math.min(voidInHand, 4) * 2.0;
  } else if (voidInHand > 0) {
    score -= voidInHand * 1.5;
  }

  if (p.pendingCostReduction && p.pendingCostReduction.amount > 0) {
    score += p.pendingCostReduction.amount * 2.8;
  }
  if (p.buildingCostReductionUntilStartOf && p.buildingCostReductionUntilStartOf.amount > 0) {
    score += p.buildingCostReductionUntilStartOf.amount * 2.0;
  }

  if (p.allFactionsL0) {
    score += 3.5;
  }
  score += Math.min(l0Overrides, 4) * 1.1;

  // Tax efficiency: fewer declared factions reduces Zal T costs
  if (zalHandCards > 0) {
    const declared = getDeclaredFactionCount(p);
    if (declared <= 2) score += 1.4;
  }

  // Designer guideline: reward early Zal draw/control engine setup
  if (w.zalEngineSetupBonus > 0 && activeZalEngines > 0) {
    score += Math.min(activeZalEngines, 2) * (w.zalEngineSetupBonus * 0.65);
  }

  return score * w.zalWeight;
}

/**
 * Combined fast faction economy evaluator for a single player.
 */
export function evaluatePlayerFactionEconomies(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[],
  genome: BotGenome = GUIDELINE_GENOME,
  matchup?: MatchupContext
): number {
  const board = controlled ?? collectControlledBoardCards(state, playerId);
  return (
    evaluateKingdomEconomy(state, playerId, board, genome, matchup) +
    evaluateSorcerersEconomy(state, playerId, board, genome, matchup) +
    evaluateArenaEconomy(state, playerId, board, genome, matchup) +
    evaluateMachinesEconomy(state, playerId, board, genome, matchup) +
    evaluateChronitesEconomy(state, playerId, board, genome, matchup) +
    evaluateReanimatorsEconomy(state, playerId, board, genome, matchup) +
    evaluateGeneHuntersEconomy(state, playerId, board, genome, matchup) +
    evaluateZalEconomy(state, playerId, board, genome, matchup)
  );
}
