import { isCrowdMember } from '../../engine/arena';
import { getEffectiveFactionTier, hasFactionAccess } from '../../engine/factionAccess';
import {
  cardHasFaction,
  doesInstanceIgnoreSlotLimit,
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
import type { BoardCardInstance, MatchState, PlayerId } from '../../engine/types';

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

/**
 * 1. Kingdom Economy:
 * - kingdomLv tempo (diminishing returns past LV6)
 * - playedMaxKingdomLvThisTurn progress toward End-phase auto level-up
 * - curve-matched Kingdom cards in hand
 * - activePayDiscount value (weighted higher when eligible cards are in hand)
 */
export function evaluateKingdomEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[]
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Kingdom', 0, undefined, state)) return 0;

  let score = 0;
  const lv = p.resources.kingdomLv;
  // Core tempo value of Kingdom LV (LV 1..6 highest marginal value)
  const coreLv = Math.min(lv, 6);
  const extraLv = Math.max(0, lv - 6);
  score += (coreLv - 1) * 5.2 + extraLv * 2.2;

  // Progress toward End-phase auto level-up this turn
  if (p.kingdomLeveledThisTurn) {
    score += 2.4;
  } else if (state.activePlayer === playerId && p.playedMaxKingdomLvThisTurn >= lv) {
    score += 5.4;
  }

  // Curve-matched Kingdom cards in hand
  let curveMatches = 0;
  let prevLvMatches = 0;
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard || !cardHasFaction(c, 'Kingdom')) continue;
    const cardLv = parseKingdomLevelCost(c.cost);
    if (cardLv === null) continue;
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
  // Only worth activating when genuinely bricked (no attackers, plenty of cards, no curve play)
  if (p.kingdomSkippedBattleAndDraw && state.activePlayer === playerId && state.phase !== 'E') {
    const board = controlled ?? collectControlledBoardCards(state, playerId);
    let frontAtk = 0;
    for (let i = 0; i < board.length; i++) {
      const b = board[i];
      if (b.row === 'front' && !isBoardCardInactive(b) && (b.currentAtk ?? 0) > 0) {
        frontAtk += b.currentAtk ?? 0;
      }
    }
    const lostDrawPenalty = p.hand.length <= 3 ? 7.5 : 4.8;
    const lostCombatPenalty = frontAtk * 3.5;
    const hadCurvePenalty = prevLvMatches > 0 ? 3.5 : 0;
    score -= lostDrawPenalty + lostCombatPenalty + hadCurvePenalty;
  }

  return score;
}

/**
 * 2. Sorcerers Economy:
 * - Hand MP buffer (sweet spot 3..7, penalize 0 MP when holding Sorcerers)
 * - Reserve MP (Mana Battery HP >= 2 is cheap cheat-MP)
 * - Attached MP on active Drain / MP-scaling units
 * - Oblivion fuel (cards with Oblivion abilities / non-MP count)
 */
export function evaluateSorcerersEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[]
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Sorcerers', 0, undefined, state)) return 0;

  let score = 0;
  const handMp = getHandMpCardsCount(p);
  const faceupCount = p.hand.length - handMp;
  const board = controlled ?? collectControlledBoardCards(state, playerId);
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

  // Encourage keeping at least 1-2 playable non-MP cards in hand (rewards 3MP->Draw when empty)
  if (faceupCount === 0 && handMp >= 2) {
    score -= 3.8;
  }

  // Reserve MP from Mana Battery HP >= 2 (cheap cheat-MP, valued modestly per HP so spending HP to draw/play is rewarded)
  const reserveHp = getManaBatteryReserveHp(p);
  if (reserveHp > 0) {
    const safeBatteryMp = Math.max(0, reserveHp - 1);
    score += safeBatteryMp * 1.15 + 2.0;
  }

  // Attached MP on active Drain / MP-scaling board units
  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    const attCount = inst.attachedMp.length;
    if (attCount === 0 || isBoardCardInactive(inst)) continue;
    const eff = inst.card.effects.toLowerCase();
    const usesMp =
      eff.includes('drain') ||
      eff.includes('attached mp') ||
      eff.includes('mp attached') ||
      eff.includes('each mp');
    if (usesMp) {
      score += Math.min(attCount, 6) * 3.8 + Math.max(0, attCount - 6) * 0.8;
    } else {
      score += Math.min(attCount, 3) * 0.7;
    }
  }

  // Oblivion fuel
  const oblLen = p.oblivion.length;
  if (oblLen > 0) {
    score += Math.min(oblLen, 8) * 0.35;
    let oblAbilityCount = 0;
    for (let i = 0; i < oblLen; i++) {
      if (p.oblivion[i].effects.includes('(Obl)')) {
        oblAbilityCount += 1;
      }
    }
    score += Math.min(oblAbilityCount, 3) * 1.4;
  }

  return score;
}

/**
 * 3. Arena Economy:
 * - Crowd Member count (sweet spot 1..4)
 * - Cheer / Boo pool alignment with hand costs (only valued when spendable in G/R/C)
 * - Sidelined opponent threats waiting to return to Front
 * - Front-cap (1 vs 3) efficiency & overflow loss avoidance
 */
export function evaluateArenaEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[]
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Arena', 0, undefined, state)) return 0;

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

  // Crowd Member ramp (strong up to 4, diminishing afterward)
  score += Math.min(crowdCount, 4) * 3.1 + Math.max(0, crowdCount - 4) * 0.7;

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
  const canSpendThisTurn =
    state.activePlayer === playerId && (state.phase === 'G' || state.phase === 'R');

  if (canSpendThisTurn) {
    const alignedCheers = Math.min(cheers, wantCheer + wantEither);
    const excessCheers = Math.max(0, cheers - alignedCheers);
    const alignedBoos = Math.min(boos, wantBoo + Math.max(0, wantEither - Math.max(0, alignedCheers - wantCheer)));
    const excessBoos = Math.max(0, boos - alignedBoos);

    score += alignedCheers * 2.5 + Math.min(excessCheers, 3) * 0.65;
    score += alignedBoos * 2.5 + Math.min(excessBoos, 3) * 0.65;
  } else if (state.activePlayer === playerId && state.phase === 'C') {
    // Only value small residual pool during Combat
    score += Math.min(cheers + boos, 4) * 0.4;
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

  return score;
}

/**
 * 4. Machines Economy:
 * - Permanent Material ramp
 * - Pool Power vs Stored Power (strongly values Stored > Unstored before End phase)
 * - Drone count & Store capacity utilization
 */
export function evaluateMachinesEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[]
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Machines', 0, undefined, state)) return 0;

  let score = 0;
  const material = Math.max(0, p.resources.machineMaterial);
  const poolPower = Math.max(0, p.resources.machinePower);
  const storedPower = getStoredMachinePowerInState(state, playerId);

  // Permanent Material ramp
  score += Math.min(material, 8) * 3.8 + Math.max(0, material - 8) * 1.4;

  // Stored Power persists across turns; unstored Pool Power clears at End phase!
  const isEndRisk =
    state.activePlayer !== playerId || state.phase === 'R' || state.phase === 'E';
  const poolWeight = isEndRisk ? 0.55 : 1.75;
  score += Math.min(storedPower, 10) * 3.0 + Math.max(0, storedPower - 10) * 0.9;
  score += Math.min(poolPower, 10) * poolWeight;

  // Drone count & Store capacity utilization
  const board = controlled ?? collectControlledBoardCards(state, playerId);
  let droneCount = 0;
  let totalStoreCap = 0;
  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    if (inst.card.faceState === 'DRONE') {
      droneCount += 1;
    }
    const cap = getStoreCapacityForInstance(inst);
    if (cap > 0) {
      totalStoreCap += cap;
    }
  }

  score += Math.min(droneCount, 5) * 1.9 + Math.max(0, droneCount - 5) * 0.6;
  score += Math.min(totalStoreCap, 8) * 1.1;
  if (totalStoreCap > 0 && storedPower > 0) {
    score += Math.min(1, storedPower / totalStoreCap) * 1.5;
  }

  return score;
}

/**
 * 5. Chronites Economy:
 * - chroniteCn pool + set-aside CN cards
 * - Past/Future board coverage & Aging/Revert DUR timing
 * - L4 protection awareness
 */
export function evaluateChronitesEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[]
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Chronites', 0, undefined, state)) return 0;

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

  // Past/Future board coverage & Aging/Revert DUR timing
  const board = controlled ?? collectControlledBoardCards(state, playerId);
  let pastCount = 0;
  let futureCount = 0;
  for (let i = 0; i < board.length; i++) {
    const inst = board[i];
    if (!instHasFaction(inst, 'Chronites') || isBoardCardInactive(inst)) continue;
    if (inst.row === 'back') {
      pastCount += 1;
      // Past card about to Age into a Future side is valuable tempo
      if (inst.card.linkedCardId && inst.currentDur !== null) {
        if (inst.currentDur === 1) score += 2.0;
        else if (inst.currentDur === 2) score += 1.0;
      }
    } else {
      futureCount += 1;
      // Future card with >=2 DUR stays threatening; 1 DUR is about to Revert
      if (inst.card.linkedCardId && inst.currentDur !== null) {
        if (inst.currentDur >= 2) score += 1.1;
        else if (inst.currentDur === 1) score -= 0.7;
      }
    }
  }

  if (pastCount > 0 && futureCount > 0) {
    score += 2.2;
  }

  return score;
}

/**
 * 6. Reanimators Economy:
 * - Discard pile depth toward 8-card threshold (floor(discard / 8))
 * - Living cards in hand / board
 * - Reanimate-eligible targets in Discard
 */
export function evaluateReanimatorsEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[]
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Reanimators', 0, undefined, state)) return 0;

  let score = 0;
  const discLen = p.discard.length;
  // Damp discard depth bonus if deck is critically low to prevent self-deck-out
  const deckSafetyMult = p.deck.length <= 4 ? 0.25 : p.deck.length <= 8 ? 0.65 : 1.0;
  const fullThresholds = Math.min(Math.floor(discLen / 8), 3);
  const partialProgress = discLen < 24 ? discLen % 8 : 0;
  score += (fullThresholds * 4.8 + partialProgress * 0.5) * deckSafetyMult;

  // Living cards in hand (free draw when buried on own turn)
  for (let i = 0; i < p.hand.length; i++) {
    if (p.hand[i].hasLiving) score += 1.9;
  }

  const board = controlled ?? collectControlledBoardCards(state, playerId);
  for (let i = 0; i < board.length; i++) {
    if (board[i].card.hasLiving) score += 1.0;
  }

  // Reanimate-eligible high-value targets in Discard (fast scan, top 5)
  const tier = getEffectiveFactionTier(p, 'Reanimators', state) ?? 0;
  if (discLen > 0) {
    const targetMult = tier >= 1 ? 1.0 : 0.45;
    let bestTargetsSum = 0;
    let counted = 0;
    for (let i = discLen - 1; i >= 0 && counted < 5; i--) {
      const c = p.discard[i];
      if (c.isMpCard || !isMinionCard(c)) continue;
      if ((c.hp ?? 0) <= 0 && (c.atk ?? 0) <= 0) continue;
      bestTargetsSum += 1.0 + (c.atk ?? 0) * 0.4 + (c.hp ?? 0) * 0.3;
      counted += 1;
    }
    score += bestTargetsSum * 0.55 * targetMult;
  }

  return score;
}

/**
 * 7. Gene Hunters Economy:
 * - Controlled Absorbable units
 * - Husk readiness in hand / board (only valued when player actually has Gene Absorb payoffs)
 * - Absorbed Gene count on active hosts
 */
export function evaluateGeneHuntersEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[]
): number {
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Gene Hunters', 0, undefined, state)) return 0;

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
    totalAbsorbUnits += getAbsorbableUnitCountForInstance(inst);
    if (inst.card.faceState === 'HUSK') {
      boardHusks += 1;
    }
    if (inst.absorbedCards.length > 0 && !isBoardCardInactive(inst)) {
      for (let j = 0; j < inst.absorbedCards.length; j++) {
        const entry = inst.absorbedCards[j];
        score += entry.faceDownHusk ? 1.35 : 3.2;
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

  return score;
}

/**
 * 8. Zal Economy:
 * - Purity / Void readiness (Void cards valuable with Purity granter, penalized without)
 * - pendingCostReduction & buildingCostReductionUntilStartOf
 * - allFactionsL0 & Tax efficiency
 */
export function evaluateZalEconomy(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[]
): number {
  const p = state.players[playerId];
  const hasZalPresence =
    p.usesZal ||
    p.allFactionsL0 ||
    p.pendingCostReduction !== null ||
    p.buildingCostReductionUntilStartOf !== null ||
    p.hand.some((c) => c.faction === 'Zal' || c.faceState === 'VOID' || c.l0Override);
  if (!hasZalPresence) return 0;

  let score = 0;
  const board = controlled ?? collectControlledBoardCards(state, playerId);

  const hasPurityGranter = board.some(
    (inst) =>
      !inst.effectsDisabled &&
      !isBoardCardInactive(inst) &&
      Boolean(inst.customFlags?.grantsPurityTokenPlay)
  );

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

  return score;
}

/**
 * Combined fast faction economy evaluator for a single player.
 */
export function evaluatePlayerFactionEconomies(
  state: MatchState,
  playerId: PlayerId,
  controlled?: BoardCardInstance[]
): number {
  const board = controlled ?? collectControlledBoardCards(state, playerId);
  return (
    evaluateKingdomEconomy(state, playerId, board) +
    evaluateSorcerersEconomy(state, playerId, board) +
    evaluateArenaEconomy(state, playerId, board) +
    evaluateMachinesEconomy(state, playerId, board) +
    evaluateChronitesEconomy(state, playerId, board) +
    evaluateReanimatorsEconomy(state, playerId, board) +
    evaluateGeneHuntersEconomy(state, playerId, board) +
    evaluateZalEconomy(state, playerId, board)
  );
}
