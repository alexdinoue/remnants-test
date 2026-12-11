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
import type { MatchupContext } from './archetype';
import { evaluatePlayerFactionEconomies, isCantPlayFromHandCard } from './factions';
import { GUIDELINE_GENOME, lookupCardPrior, type BotGenome } from './genome';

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

export function cardHasInstantSelfLossRisk(
  card: CardDefinition,
  genome: BotGenome = GUIDELINE_GENOME
): boolean {
  const prior = lookupCardPrior(genome, card);
  if (prior?.avoidSelfLossRisk) return true;
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('lose the game when this card') && eff.includes('dur reaches 0');
}

/**
 * Lightweight value of a single card sitting in `actor`'s hand.
 * Used both in hand-quality evaluation and in discard/cost/mulligan decisions.
 */
export function computeHandCardValue(
  card: CardDefinition,
  state: MatchState,
  actor: PlayerId,
  genome: BotGenome = GUIDELINE_GENOME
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

  // Data-driven genome card priors (no hardcoded card-ID switch tables!)
  const prior = lookupCardPrior(genome, card);
  if (prior) {
    if (prior.handKeepBonus) val += prior.handKeepBonus;
    if (prior.buryFodderBonus) val -= prior.buryFodderBonus * 0.45;
  }

  // Cards that can't be played from hand are top Bury/discard fodder for Reanimators
  if (
    genome.weights.reanimatorsDiscardPlayableFodderBonus > 0 &&
    isCantPlayFromHandCard(card)
  ) {
    val -= genome.weights.reanimatorsDiscardPlayableFodderBonus * 0.7;
  }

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
 * When `dangerUrgency > 0`, ramps urgency dynamically below `dangerThreshold`
 * and allows slower non-Ping decks to spend excess HP as a resource above it.
 */
function nonLinearLifeScore(
  life: number,
  dangerThreshold = 4,
  dangerUrgency = 0,
  willingToSpendExcessHp = false
): number {
  if (life <= 0) return -60;
  const band1 = Math.min(life, 2); // 1..2 HP: 9.0 each
  const band2 = Math.min(Math.max(0, life - 2), 2); // 3..4 HP: 6.5 each
  const band3 = Math.min(Math.max(0, life - 4), 6); // 5..10 HP: 4.5 each
  const band4 = Math.max(0, life - 10); // >10 HP: 2.4 each
  let score = band1 * 9.0 + band2 * 6.5 + band3 * 4.5 + band4 * 2.4;

  if (dangerUrgency > 0) {
    if (life <= dangerThreshold) {
      // Steeper survival urgency as HP drops below matchup danger threshold
      const deficit = dangerThreshold - life + 1;
      score -= deficit * 2.1 * dangerUrgency;
    } else if (willingToSpendExcessHp && life > dangerThreshold + 2) {
      // Slower deck with safe HP & no Ping threat can trade top-end HP for cards/ramp
      const excess = life - (dangerThreshold + 2);
      score -= Math.min(excess, 5) * 0.55 * dangerUrgency;
    }
  }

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
  minSelfLossDur: number | null;
}

function evaluateBoardPresenceForPlayer(
  state: MatchState,
  playerId: PlayerId,
  genome: BotGenome
): BoardSummary {
  const controlled: BoardCardInstance[] = [];
  let presenceScore = 0;
  let readyFrontAtkSum = 0;
  let readyFrontMaxAtk = 0;
  let readyFrontCount = 0;
  let blockingFrontHpSum = 0;
  let blockingFrontCount = 0;
  let minBlockingFrontHp = Infinity;
  let minSelfLossDur: number | null = null;

  const p = state.players[playerId];
  const playerAttackLocked =
    p.cannotAttackUntilStartOf !== null || p.kingdomSkippedBattleAndDraw;
  const preserveMult = 1 + genome.weights.selfBoardPreservation * 0.25;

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

        // Track Altar of Desire / instant self-loss DUR countdown
        if (!inactive && !disabled && cardHasInstantSelfLossRisk(inst.card, genome)) {
          const dur = inst.currentDur ?? 99;
          if (minSelfLossDur === null || dur < minSelfLossDur) {
            minSelfLossDur = dur;
          }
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
          // Data-driven genome board engine prior (protects Immortal Mausoleum, Collector, Repair Spire, etc.)
          const prior = lookupCardPrior(genome, inst.card);
          if (prior?.boardEngineBonus) {
            cardScore += prior.boardEngineBonus * preserveMult;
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
    minSelfLossDur,
  };
}

function evaluateHandAndDeck(
  state: MatchState,
  playerId: PlayerId,
  genome: BotGenome
): number {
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
    handQuality += computeHandCardValue(c, state, playerId, genome);
  }

  const withinLimit = Math.min(nonMpCount, handLimit);
  const overLimit = Math.max(0, nonMpCount - handLimit);
  // Base card advantage + modest card quality & unique-card diversity tie-breaker
  score += withinLimit * 2.1 + overLimit * 0.5 + handQuality * 0.28 + seenIds.size * 0.3;

  // Deck-out safety penalty (especially lethal at Sorcerers L3 where discard doesn't reshuffle!).
  // Reanimators with a stacked Discard (>= 8) and reshuffle enabled should NOT be penalized for a
  // low deck, otherwise triggering a self-reshuffle looks like an artificial score gain!
  const deckLen = p.deck.length;
  const noReshuffle =
    hasFactionAccess(p, 'Sorcerers', 3, undefined, state) || p.discard.length === 0;
  const isStackedReanimatorDeck =
    !noReshuffle &&
    p.discard.length >= 8 &&
    hasFactionAccess(p, 'Reanimators', 0, undefined, state);

  if (!isStackedReanimatorDeck) {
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
  }

  return score;
}

/**
 * Pure, fast (<0.05ms) global state evaluator from `actor`'s perspective,
 * parameterized by `genome` and optional matchup context.
 */
export function evaluateState(
  state: MatchState,
  actor: PlayerId,
  genome: BotGenome = GUIDELINE_GENOME,
  matchup?: MatchupContext
): number {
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

  const w = genome.weights;

  // 2. Board Presence first (so blocking Front count informs dangerHpThreshold dynamically!)
  const ownBoard = evaluateBoardPresenceForPlayer(state, actor, genome);
  const oppBoard = evaluateBoardPresenceForPlayer(state, opp, genome);

  // Dynamic matchup-aware danger HP threshold
  let ownDangerHp = 4;
  let willingToSpendExcessHp = false;
  if (w.dangerHpUrgency > 0) {
    ownDangerHp = ownBoard.blockingFrontCount === 0 ? 6 : ownBoard.blockingFrontCount === 1 ? 4 : 2;
    if (matchup) {
      if (matchup.oppProfile.hasPingThreat) ownDangerHp += 2;
      if (matchup.selfProfile.hasPlayerHealing) ownDangerHp -= 1;
      ownDangerHp = Math.max(2, Math.min(9, ownDangerHp));
      willingToSpendExcessHp =
        (matchup.posture === 'SLOW_VS_SLOW' || matchup.posture === 'SLOW_VS_FAST') &&
        (!matchup.oppProfile.hasPingThreat || matchup.selfProfile.hasPlayerHealing);
    }
  }

  // Non-linear Life Differential
  let score =
    (nonLinearLifeScore(p.life, ownDangerHp, w.dangerHpUrgency, willingToSpendExcessHp) -
      nonLinearLifeScore(oppP.life, 4, 0, false) * w.oppLifeThreatMult) *
    w.lifeWeight;

  // Board Presence Differential
  score += (ownBoard.presenceScore - oppBoard.presenceScore * w.oppBoardThreatMult) * w.boardWeight;

  // 3. Matchup-aware Face vs. Board Pressure
  if (w.faceVsBoardAggroBonus > 0 && matchup) {
    const isPingDeck = matchup.selfProfile.archetype === 'PING';
    const oppOutHealsPing = matchup.oppProfile.hasPlayerHealing && oppP.life >= 10;
    if (isPingDeck && !oppOutHealsPing) {
      // Ping deck pushes opponent face damage aggressively
      score += (10 - Math.min(oppP.life, 10)) * 1.15 * w.faceVsBoardAggroBonus;
    } else if (
      matchup.isFaster &&
      (oppBoard.blockingFrontCount <= 1 || oppP.life <= 6)
    ) {
      // Faster non-Ping deck pushes face when opponent has few blockers or low HP
      score += (10 - Math.min(oppP.life, 10)) * 0.7 * w.faceVsBoardAggroBonus;
    } else if (matchup.posture === 'SLOW_VS_FAST') {
      // Slower deck prioritizes neutralizing fast opponent Front attackers
      score -= oppBoard.readyFrontAtkSum * 0.45 * w.faceVsBoardAggroBonus;
    }
  }

  // 4. Immediate Lethal Pressure & Combat Threat
  const actorCanFightSoon =
    state.activePlayer === actor &&
    (state.phase === 'S' || state.phase === 'D' || state.phase === 'G' || state.phase === 'C');

  let actorHasImmediateLethal = false;
  if (!oppP.preventBattleDamageUntilStart && ownBoard.readyFrontAtkSum > 0) {
    if (oppBoard.blockingFrontCount === 0) {
      if (ownBoard.readyFrontAtkSum >= oppP.life) {
        actorHasImmediateLethal = actorCanFightSoon;
        score += (actorCanFightSoon ? 48 : 22) * w.lethalUrgency;
      } else if (ownBoard.readyFrontAtkSum >= oppP.life - 2) {
        score += (actorCanFightSoon ? 12 : 6) * w.lethalUrgency;
      }
    } else if (
      ownBoard.readyFrontCount > oppBoard.blockingFrontCount &&
      ownBoard.readyFrontAtkSum >= oppBoard.blockingFrontHpSum + oppP.life
    ) {
      actorHasImmediateLethal = actorCanFightSoon;
      score += (actorCanFightSoon ? 32 : 14) * w.lethalUrgency;
    } else if (
      state.activePlayer === actor &&
      state.phase === 'C' &&
      oppBoard.minBlockingFrontHp > 0 &&
      ownBoard.readyFrontMaxAtk >= oppBoard.minBlockingFrontHp
    ) {
      score += 2.2 * w.lethalUrgency;
    }
  }

  // Opponent's immediate lethal threat against us
  if (!p.preventBattleDamageUntilStart && oppBoard.readyFrontAtkSum > 0) {
    const oppThreatMult = state.activePlayer === opp ? 1.0 : 0.7;
    if (ownBoard.blockingFrontCount === 0) {
      if (oppBoard.readyFrontAtkSum >= p.life) {
        score -= 42 * oppThreatMult * w.lethalUrgency;
      } else if (oppBoard.readyFrontAtkSum >= p.life - 2) {
        score -= 10 * oppThreatMult * w.lethalUrgency;
      }
    } else if (
      oppBoard.readyFrontCount > ownBoard.blockingFrontCount &&
      oppBoard.readyFrontAtkSum >= ownBoard.blockingFrontHpSum + p.life
    ) {
      score -= 26 * oppThreatMult * w.lethalUrgency;
    }
  }

  // 4b. Hard Priority: Altar of Desire instant-loss countdown avoidance
  if (w.altarLossAvoidance > 0) {
    if (ownBoard.minSelfLossDur !== null && !actorHasImmediateLethal) {
      if (ownBoard.minSelfLossDur <= 1) {
        score -= 140 * w.altarLossAvoidance;
      } else if (ownBoard.minSelfLossDur === 2) {
        score -= 38 * w.altarLossAvoidance;
      } else if (ownBoard.minSelfLossDur === 3) {
        score -= 10 * w.altarLossAvoidance;
      }
    }
    if (oppBoard.minSelfLossDur !== null) {
      if (oppBoard.minSelfLossDur <= 1) {
        score += 95 * w.altarLossAvoidance;
      } else if (oppBoard.minSelfLossDur === 2) {
        score += 26 * w.altarLossAvoidance;
      }
    }
  }

  // 5. Hand & Deck Advantage
  score +=
    (evaluateHandAndDeck(state, actor, genome) - evaluateHandAndDeck(state, opp, genome)) *
    w.handWeight;

  // 6. 8 Compact Faction Economy Modules
  score +=
    evaluatePlayerFactionEconomies(state, actor, ownBoard.controlled, genome, matchup) -
    evaluatePlayerFactionEconomies(state, opp, oppBoard.controlled, genome, matchup);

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
