import { isCrowdMember } from '../../engine/arena';
import { getCardScript, getEffectiveHooksForInstance } from '../../engine/cards';
import { hasFactionAccess } from '../../engine/factionAccess';
import {
  getEndPhaseHandLimit,
  instHasFaction,
  isBuildingCard,
  isMinionCard,
  isSpellCard,
  parseCardCost,
} from '../../engine/factions';
import {
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  isBoardCardInactive,
  otherPlayer,
} from '../../engine/reducer';
import { getDeclaredFactionCount } from '../../engine/zal';
import type {
  BoardCardInstance,
  CardDefinition,
  MatchState,
  PlayerId,
} from '../../engine/types';
import { evaluatePlayerFactionEconomies } from './factions';

/**
 * Parses a card's multi-resource cost (LV / M / P / MP / C / B / CN / Bury / A / T)
 * into a single comparable numeric cost estimate.
 */
export function estimateMultiResourceCost(
  card: CardDefinition,
  declaredFactionCount = 1
): number {
  const parsed = parseCardCost(card, declaredFactionCount);
  let total = 0;
  if (parsed.kingdomLv !== null) total += parsed.kingdomLv;
  total += parsed.machineMaterial * 0.6 + parsed.machinePower * 0.9;
  total += parsed.sorcererMp * 0.85;
  total += parsed.arenaCheers + parsed.arenaBoos + parsed.arenaEitherCheerOrBoo;
  total += parsed.chroniteCn * 1.1;
  total += parsed.reanimatorBury * 1.15;
  total += parsed.geneAbsorb * 1.35;
  if (parsed.zalTax !== null) total += parsed.zalTax * 1.1;
  return total;
}

/**
 * Lightweight value of a single card sitting in `actor`'s hand.
 * Used both in hand-quality evaluation and in discard/cost/mulligan decisions.
 */
export function computeHandCardValue(
  card: CardDefinition,
  state: MatchState,
  actor: PlayerId
): number {
  if (card.isMpCard) return 1.1;
  if (card.faceState === 'VOID') return 0.6;
  if (card.faceState === 'HUSK') return 1.0;

  const p = state.players[actor];
  const declaredCount = getDeclaredFactionCount(p);
  const parsed = parseCardCost(card, declaredCount);

  let val = 2.0;
  val += (card.atk ?? 0) * 0.45 + (card.hp ?? 0) * 0.35;
  if (card.effects && card.effects.trim().length > 0) {
    val += 0.85;
    const eff = card.effects.toLowerCase();
    // Protect high-value generic engine cards (MP generators, scaling constructs, draw/ramp engines)
    if (eff.includes('attached mp') || eff.includes('mp attached') || eff.includes('each mp')) {
      val += 1.5;
    }
    if (
      eff.includes('draw ') ||
      eff.includes('as mp') ||
      eff.includes('create mp') ||
      eff.includes('material') ||
      eff.includes('pay mp costs with')
    ) {
      val += 1.8;
    }
    if (eff.includes('drain ')) {
      val += 0.6;
    }
  }
  if (getCardScript(card)?.phaseAuto) {
    val += 1.5;
  }
  if (card.hasLiving) val += 0.6;

  // Reward currently playable curve cards, slightly penalize stranded high-cost cards
  if (parsed.kingdomLv !== null) {
    if (parsed.kingdomLv <= p.resources.kingdomLv) val += 1.0;
    else if (parsed.kingdomLv === p.resources.kingdomLv + 1) val += 0.5;
    else if (parsed.kingdomLv > p.resources.kingdomLv + 2) val -= 0.7;
  }

  return val;
}

/**
 * Non-linear HP curve: each HP near lethal (<= 4, <= 2) carries steeper marginal weight.
 */
function nonLinearLifeScore(life: number): number {
  if (life <= 0) return -60;
  let score = 0;
  const band1 = Math.min(life, 2); // 1..2 HP: 9.0 each
  const band2 = Math.min(Math.max(0, life - 2), 2); // 3..4 HP: 6.5 each
  const band3 = Math.min(Math.max(0, life - 4), 6); // 5..10 HP: 4.5 each
  const band4 = Math.max(0, life - 10); // >10 HP: 2.4 each
  score = band1 * 9.0 + band2 * 6.5 + band3 * 4.5 + band4 * 2.4;
  return score;
}

interface BoardSummary {
  controlled: BoardCardInstance[];
  presenceScore: number;
  readyFrontAtkSum: number;
  readyFrontMaxAtk: number;
  readyFrontCount: number;
  blockingFrontHpSum: number;
  blockingFrontCount: number;
  minBlockingFrontHp: number;
}

function evaluateBoardPresenceForPlayer(
  state: MatchState,
  playerId: PlayerId
): BoardSummary {
  const controlled: BoardCardInstance[] = [];
  let presenceScore = 0;
  let readyFrontAtkSum = 0;
  let readyFrontMaxAtk = 0;
  let readyFrontCount = 0;
  let blockingFrontHpSum = 0;
  let blockingFrontCount = 0;
  let minBlockingFrontHp = Infinity;

  const p = state.players[playerId];
  const playerAttackLocked =
    p.cannotAttackUntilStartOf !== null || p.kingdomSkippedBattleAndDraw;

  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    for (let rowIdx = 0; rowIdx < 2; rowIdx++) {
      const slots = rowIdx === 0 ? bp.frontSlots : bp.backSlots;
      for (let i = 0; i < slots.length; i++) {
        const inst = slots[i];
        if (!inst || inst.controller !== playerId) continue;
        controlled.push(inst);

        const inactive = isBoardCardInactive(inst);
        const disabled = Boolean(inst.effectsDisabled);
        const isCrowd = isCrowdMember(inst);
        const isHusk = inst.card.faceState === 'HUSK';
        const isDrone = inst.card.faceState === 'DRONE';

        // Special utility tokens have compact evaluation (faction modules also score their synergy)
        if (isCrowd) {
          presenceScore += inst.exhausted ? 0.5 : 0.9;
          continue;
        }
        if (isHusk) {
          presenceScore += inactive ? 0.4 : 1.5;
          continue;
        }

        const effAtk = getEffectiveBoardAtk(state, playerId, inst) ?? 0;
        const effHp = getEffectiveBoardHp(inst) ?? 0;

        // Base body value
        let cardScore = isDrone ? 1.8 : 4.2;

        // Stats (ATK & HP)
        cardScore += effAtk * 2.55 + effHp * 1.65;

        // Remaining DUR value (Chronites / Spells / finite Buildings)
        if (inst.currentDur !== null) {
          if (instHasFaction(inst, 'Chronites')) {
            cardScore += Math.min(inst.currentDur, 4) * 0.65;
          } else if (isSpellCard(inst.card) || isBuildingCard(inst.card)) {
            cardScore += Math.min(inst.currentDur, 4) * 0.55;
          }
        }

        // Front vs Back role value
        if (inst.row === 'front') {
          if (effAtk > 0) cardScore += 1.0;
          if (effHp > 0 && !inactive) cardScore += 0.6; // Front blocking value
        } else {
          // Back row engines / spells / buildings
          if (!isMinionCard(inst.card) && !disabled && !inactive) {
            cardScore += 0.8;
          }
        }

        // Active vs Inactive & Effects Disabled penalties
        if (inactive) {
          cardScore *= 0.45;
          cardScore -= 1.8;
        } else if (disabled) {
          cardScore -= 1.4;
        } else {
          // Scripted ability / phaseAuto value when active and not disabled
          const script = getCardScript(inst.card);
          if (script) {
            const abilityCount = script.abilities?.length ?? 0;
            if (abilityCount > 0) cardScore += Math.min(abilityCount, 2) * 1.45;
            if (script.phaseAuto) cardScore += 2.6;
          }
        }

        // Ready vs Exhausted bonus
        if (!inactive) {
          if (!inst.exhausted) {
            cardScore += inst.row === 'front' && effAtk > 0 ? 1.15 : 0.45;
          } else if (inst.lockedUntilStartOfPlayer !== null || inst.lockedUntilEndOfPlayer != null) {
            cardScore -= 0.7;
          }
        }

        // Shelter protection bonus
        if (inst.shelteredIds.length > 0 && !inactive) {
          cardScore += 2.2 + Math.min(inst.shelteredIds.length - 1, 2) * 0.9;
        }

        // Protection / Damage prevention / Deathtouch / Links
        if (inst.preventDamageCharges > 0) {
          cardScore += Math.min(inst.preventDamageCharges, 3) * 1.5;
        }
        if (inst.deathtouchUntilEot) {
          cardScore += 2.0;
        }
        if (inst.linkedTargetInstanceId || inst.linkedTargetPlayerId) {
          cardScore += 1.2;
        }

        // Absorb stack & Merged & Attached active cards
        if (inst.absorbedCards.length > 0 && !inactive) {
          cardScore += Math.min(inst.absorbedCards.length, 4) * 0.75;
        }
        if (inst.mergedCards.length > 0 && !inactive) {
          cardScore += Math.min(inst.mergedCards.length, 3) * 2.2;
        }
        if (inst.attachedActiveCards.length > 0) {
          cardScore += inst.attachedActiveCards.length * 1.5;
        }

        // Attached MP general presence (Drain/scaling synergy also scored in Sorcerers economy)
        if (inst.attachedMp.length > 0 && !inactive) {
          cardScore += Math.min(inst.attachedMp.length, 6) * 0.35;
        }

        presenceScore += cardScore;

        // Track ready Front attackers & blocking Front units for lethal-pressure calculation
        if (inst.row === 'front' && !inactive) {
          const hooks = getEffectiveHooksForInstance(inst);
          const blocksFront = !hooks.some((h) => h.doesNotBlockFront);
          if (blocksFront && pid === playerId) {
            blockingFrontCount += 1;
            blockingFrontHpSum += Math.max(0, effHp);
            if (effHp > 0 && effHp < minBlockingFrontHp) {
              minBlockingFrontHp = effHp;
            }
          }

          const canAttack =
            !playerAttackLocked &&
            !inst.exhausted &&
            !inst.customFlags?.lockedAttackThisTurn &&
            effAtk > 0 &&
            !hooks.some((h) => h.cannotAttackNaturally);
          if (canAttack) {
            readyFrontCount += 1;
            readyFrontAtkSum += effAtk;
            if (effAtk > readyFrontMaxAtk) readyFrontMaxAtk = effAtk;
          }
        }
      }
    }
  }

  return {
    controlled,
    presenceScore,
    readyFrontAtkSum,
    readyFrontMaxAtk,
    readyFrontCount,
    blockingFrontHpSum,
    blockingFrontCount,
    minBlockingFrontHp: minBlockingFrontHp === Infinity ? 0 : minBlockingFrontHp,
  };
}

function evaluateHandAndDeck(state: MatchState, playerId: PlayerId): number {
  const p = state.players[playerId];
  let score = 0;

  // Hand count (non-MP) with diminishing returns above end-phase hand limit
  const handLimit = getEndPhaseHandLimit(p, state);
  let nonMpCount = 0;
  let handQuality = 0;
  const seenIds = new Set<string>();
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard) continue;
    nonMpCount += 1;
    seenIds.add(c.id);
    handQuality += computeHandCardValue(c, state, playerId);
  }

  const withinLimit = Math.min(nonMpCount, handLimit);
  const overLimit = Math.max(0, nonMpCount - handLimit);
  // Base card advantage + modest card quality & unique-card diversity tie-breaker
  score += withinLimit * 2.1 + overLimit * 0.5 + handQuality * 0.28 + seenIds.size * 0.3;

  // Deck-out safety penalty (especially lethal at Sorcerers L3 where discard doesn't reshuffle!)
  const deckLen = p.deck.length;
  const noReshuffle =
    hasFactionAccess(p, 'Sorcerers', 3, undefined, state) || p.discard.length === 0;
  if (deckLen === 0) {
    score -= noReshuffle ? 28 : 8;
  } else if (deckLen === 1) {
    score -= noReshuffle ? 18 : 4;
  } else if (deckLen === 2) {
    score -= noReshuffle ? 10 : 1.5;
  } else if (deckLen === 3 && noReshuffle) {
    score -= 4.5;
  } else if (deckLen === 4 && noReshuffle) {
    score -= 1.8;
  }

  return score;
}

/**
 * Pure, fast (<0.05ms) global state evaluator from `actor`'s perspective.
 */
export function evaluateState(state: MatchState, actor: PlayerId): number {
  const opp = otherPlayer(actor);

  // 1. Terminal Win / Loss (prefer faster wins, delay losses)
  if (state.stage === 'GAME_OVER') {
    if (state.winner === actor) return 10000 - state.turnNumber * 5;
    if (state.winner === opp) return -10000 + state.turnNumber * 5;
    return 0;
  }

  const p = state.players[actor];
  const oppP = state.players[opp];

  if (oppP.life <= 0 && p.life > 0) return 10000 - state.turnNumber * 5;
  if (p.life <= 0 && oppP.life > 0) return -10000 + state.turnNumber * 5;

  // 2. Non-linear Life Differential
  let score = nonLinearLifeScore(p.life) - nonLinearLifeScore(oppP.life) * 1.05;

  // 3. Board Presence (own minus opponent, with slight 1.05x threat weight on enemy threats)
  const ownBoard = evaluateBoardPresenceForPlayer(state, actor);
  const oppBoard = evaluateBoardPresenceForPlayer(state, opp);
  score += ownBoard.presenceScore - oppBoard.presenceScore * 1.05;

  // 4. Immediate Lethal Pressure & Combat Threat
  const actorCanFightSoon =
    state.activePlayer === actor && (state.phase === 'S' || state.phase === 'D' || state.phase === 'G' || state.phase === 'C');

  if (!oppP.preventBattleDamageUntilStart && ownBoard.readyFrontAtkSum > 0) {
    if (oppBoard.blockingFrontCount === 0) {
      if (ownBoard.readyFrontAtkSum >= oppP.life) {
        score += actorCanFightSoon ? 48 : 22;
      } else if (ownBoard.readyFrontAtkSum >= oppP.life - 2) {
        score += actorCanFightSoon ? 12 : 6;
      }
    } else if (
      ownBoard.readyFrontCount > oppBoard.blockingFrontCount &&
      ownBoard.readyFrontAtkSum >= oppBoard.blockingFrontHpSum + oppP.life
    ) {
      score += actorCanFightSoon ? 32 : 14;
    } else if (
      state.activePlayer === actor &&
      state.phase === 'C' &&
      oppBoard.minBlockingFrontHp > 0 &&
      ownBoard.readyFrontMaxAtk >= oppBoard.minBlockingFrontHp
    ) {
      // Bonus for bringing an enemy Front blocker into finishable range of remaining ready attackers
      score += 2.2;
    }
  }

  // Opponent's immediate lethal threat against us
  if (!p.preventBattleDamageUntilStart && oppBoard.readyFrontAtkSum > 0) {
    const oppThreatMult = state.activePlayer === opp ? 1.0 : 0.7;
    if (ownBoard.blockingFrontCount === 0) {
      if (oppBoard.readyFrontAtkSum >= p.life) {
        score -= 42 * oppThreatMult;
      } else if (oppBoard.readyFrontAtkSum >= p.life - 2) {
        score -= 10 * oppThreatMult;
      }
    } else if (
      oppBoard.readyFrontCount > ownBoard.blockingFrontCount &&
      oppBoard.readyFrontAtkSum >= ownBoard.blockingFrontHpSum + p.life
    ) {
      score -= 26 * oppThreatMult;
    }
  }

  // 5. Hand & Deck Advantage
  score += evaluateHandAndDeck(state, actor) - evaluateHandAndDeck(state, opp);

  // 6. 8 Compact Faction Economy Modules
  score +=
    evaluatePlayerFactionEconomies(state, actor, ownBoard.controlled) -
    evaluatePlayerFactionEconomies(state, opp, oppBoard.controlled);

  // 7. Global Tactical Flags
  if (p.preventBattleDamageUntilStart && oppBoard.readyFrontAtkSum > 0) {
    score += Math.min(oppBoard.readyFrontAtkSum * 2.5, 14);
  }
  if (oppP.preventBattleDamageUntilStart && ownBoard.readyFrontAtkSum > 0) {
    score -= Math.min(ownBoard.readyFrontAtkSum * 2.0, 12);
  }
  if (p.extraCombatPhasesQueued > 0 && ownBoard.readyFrontAtkSum > 0) {
    score += p.extraCombatPhasesQueued * 5.0;
  }
  if (p.cannotAttackUntilStartOf !== null && ownBoard.readyFrontAtkSum > 0) {
    score -= 4.5;
  }

  return score;
}
