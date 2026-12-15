import { isCrowdMember } from '../../engine/arena';
import {
  areInstanceGeneEffectsSuppressed,
  getCardScript,
  getEffectiveHooksForInstance,
} from '../../engine/cards';
import { hasFactionAccess } from '../../engine/factionAccess';
import {
  getEndPhaseHandLimit,
  cardHasFaction,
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
import type { DeckWinPlan, MatchupContext } from './archetype';
import {
  canTempAbsorbUnitSwingBeforeRevert,
  computeFieldDistinctFactionMatchCount,
  evaluatePlayerFactionEconomies,
  hasCardGeneEffects,
  isActivePurityTokenGranter,
  isCantPlayFromHandCard,
  isDedicatedTuckGeneCard,
  isDroneDependentPassiveCannon,
  isExpendableEmptyStarterUnit,
  isHighPriorityInitializeEngine,
  isMerchantCheatPayoffCard,
  isOneShotCostDiscountTokenSpell,
  isOneShotSelfObliterateDrawSpell,
  isPrimaryOnFieldEngine,
  isUnplayableOffFactionCard,
  isZalArenaCard,
  isZalCellCard,
  isZalChimeraCard,
  isZalManipulateCard,
  isZalMerchantCard,
  isZalMirrorCard,
  isZalMonolithCard,
  isZalPurityCard,
  playerWantsArenaCrowds,
} from './factions';
import {
  computeOpponentProjectedNextTurnLethal,
  hasAffordableReplyLethalBreaker,
} from './gameplan';
import {
  GUIDELINE_GENOME,
  lookupCardPrior,
  resolveEffectiveGenome,
  type BotGenome,
} from './genome';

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
  genome: BotGenome = GUIDELINE_GENOME,
  winPlan?: DeckWinPlan
): number {
  if (card.isMpCard) return 1.1;
  if (card.faceState === 'VOID') return 0.6;
  if (card.faceState === 'HUSK') return 1.0;

  const p = state.players[actor];
  const declaredCount = getDeclaredFactionCount(p);
  if (isUnplayableOffFactionCard(state, p, card)) {
    const hasPurityOnBoard = [...p.frontSlots, ...p.backSlots].some((b) =>
      isActivePurityTokenGranter(b)
    );
    return hasPurityOnBoard ? (declaredCount === 0 ? 1.8 : 1.2) : 0.65;
  }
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

  // Runtime 40-card decklist win-con / engine / fodder role awareness
  if (winPlan) {
    const baseId = (card.originalFace ?? card).id;
    if (winPlan.fodderCardIds.has(baseId)) {
      val -= 0.85;
    } else {
      let copiesInHand = 0;
      for (let i = 0; i < p.hand.length; i++) {
        const hc = p.hand[i];
        if (!hc.isMpCard && (hc.originalFace ?? hc).id === baseId) {
          copiesInHand += 1;
        }
      }
      const isLastInHand = copiesInHand <= 1;
      if (winPlan.winConCardIds.has(baseId)) {
        val += isLastInHand ? 1.85 : 0.75;
      } else if (winPlan.engineCardIds.has(baseId) && !prior?.handKeepBonus) {
        val += isLastInHand ? 1.35 : 0.5;
      }
    }
  }

  // Cards that can't be played from hand are top Bury/discard fodder for Reanimators
  if (
    genome.weights.reanimatorsDiscardPlayableFodderBonus > 0 &&
    isCantPlayFromHandCard(card)
  ) {
    val -= genome.weights.reanimatorsDiscardPlayableFodderBonus * 0.7;
  }

  // Experiment: Chimera in hand gains poised value as distinct-faction allies hit our board (`X = 1 + matched`),
  // so 2-ply turn sequencing sees `Play Ally 1 -> Play Ally 2` directly ramping an unplayed Chimera toward 3/3 or 4/4!
  if (isZalChimeraCard(card)) {
    const alreadyHasActiveChimera = [...p.frontSlots, ...p.backSlots].some(
      (b) => b !== null && b.controller === actor && !isBoardCardInactive(b) && isZalChimeraCard(b.card)
    );
    if (!alreadyHasActiveChimera) {
      const matchedBoardFactions = Math.min(3, computeFieldDistinctFactionMatchCount(state, actor));
      val += matchedBoardFactions * 3.4;
    }
  }

  // Zal Merchant anti-pitch hand value: protect the 1st in-hand copy of Zal Merchant so T/discard costs
  // never pitch our primary cost-cheat engine on Turn 1 before it deploys!
  if (isZalMerchantCard(card)) {
    const boardMerchants = [...p.frontSlots, ...p.backSlots].filter(
      (b) => b !== null && b.controller === actor && !isBoardCardInactive(b) && isZalMerchantCard(b.card)
    ).length;
    const handMerchants = p.hand.filter((hc) => !hc.isMpCard && isZalMerchantCard(hc)).length;
    const hasHandCheatPayoff = p.hand.some((hc) => hc !== card && isMerchantCheatPayoffCard(hc));
    if (boardMerchants === 0 && handMerchants <= 1) {
      val += hasHandCheatPayoff ? 2.6 : 1.8;
    } else if (boardMerchants <= 1 && hasHandCheatPayoff) {
      val += 1.4;
    }
  }

  // Reward currently playable curve cards; protect the sole in-hand copy of high-LV Kingdom payoffs
  // (Keep LV6, Noble LV6, Castle, Firestorm) in declared Kingdom L2+ shells from early Zal discard taxes!
  if (parsed.kingdomLv !== null) {
    if (parsed.kingdomLv <= p.resources.kingdomLv) {
      val += 1.0;
    } else if (parsed.kingdomLv === p.resources.kingdomLv + 1) {
      val += 0.5;
    } else if (parsed.kingdomLv > p.resources.kingdomLv + 2) {
      const isDeclaredKingdomCore = (p.loyalty.Kingdom ?? 0) >= 2;
      const baseId = (card.originalFace ?? card).id;
      const sameInHand = p.hand.filter(
        (hc) => !hc.isMpCard && (hc.originalFace ?? hc).id === baseId
      ).length;
      const sameOnBoard = [...p.frontSlots, ...p.backSlots].some(
        (b) => b !== null && b.controller === actor && (b.card.originalFace ?? b.card).id === baseId
      );
      const isHighKingdomPayoffOrEngine =
        parsed.kingdomLv >= 5 || (parsed.kingdomLv >= 4 && (prior?.boardEngineBonus ?? 0) >= 3.5);
      if (isDeclaredKingdomCore && isHighKingdomPayoffOrEngine && sameInHand <= 1 && !sameOnBoard) {
        val = Math.max(val, 5.4);
      } else {
        val -= 0.7;
      }
    }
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
  readyFrontAtks: number[];
  blockingFrontHpSum: number;
  blockingFrontCount: number;
  blockingFrontHps: number[];
  minBlockingFrontHp: number;
  minSelfLossDur: number | null;
}

/**
 * Exact no-trample Combat breakthrough calculator:
 * Assigns the smallest sufficient single attacker (or minimum gang-up subset when no single
 * attacker can 1-shot a blocker) to each Front blocker (highest HP first), then sums the
 * remaining unexhausted Front attackers' ATK that will reach the defending player's face!
 */
export function computePostBlockerCombatFaceReach(
  readyFrontAtks: readonly number[],
  blockingFrontHps: readonly number[]
): { canClearAllBlockers: boolean; postBlockerFaceDmg: number } {
  if (blockingFrontHps.length === 0) {
    let sum = 0;
    for (let i = 0; i < readyFrontAtks.length; i++) sum += readyFrontAtks[i];
    return { canClearAllBlockers: true, postBlockerFaceDmg: sum };
  }
  if (readyFrontAtks.length === 0) {
    return { canClearAllBlockers: false, postBlockerFaceDmg: 0 };
  }

  const avail = [...readyFrontAtks].filter((a) => a > 0).sort((a, b) => a - b);
  const blockers = [...blockingFrontHps].filter((h) => h > 0).sort((a, b) => b - a);

  for (let bIdx = 0; bIdx < blockers.length; bIdx++) {
    const needHp = blockers[bIdx];
    if (avail.length === 0) {
      return { canClearAllBlockers: false, postBlockerFaceDmg: 0 };
    }
    let singleIdx = -1;
    for (let i = 0; i < avail.length; i++) {
      if (avail[i] >= needHp) {
        singleIdx = i;
        break;
      }
    }
    if (singleIdx !== -1) {
      avail.splice(singleIdx, 1);
      continue;
    }
    // Gang-up fallback: consume largest remaining attackers until cumulative ATK >= needHp
    let acc = 0;
    while (avail.length > 0 && acc < needHp) {
      acc += avail.pop()!;
    }
    if (acc < needHp) {
      return { canClearAllBlockers: false, postBlockerFaceDmg: 0 };
    }
  }

  let postBlockerFaceDmg = 0;
  for (let i = 0; i < avail.length; i++) {
    postBlockerFaceDmg += avail[i];
  }
  return { canClearAllBlockers: true, postBlockerFaceDmg };
}

function evaluateBoardPresenceForPlayer(
  state: MatchState,
  playerId: PlayerId,
  genome: BotGenome,
  winPlan?: DeckWinPlan
): BoardSummary {
  const controlled: BoardCardInstance[] = [];
  let presenceScore = 0;
  let readyFrontAtkSum = 0;
  let readyFrontMaxAtk = 0;
  let readyFrontCount = 0;
  const readyFrontAtks: number[] = [];
  let blockingFrontHpSum = 0;
  let blockingFrontCount = 0;
  const blockingFrontHps: number[] = [];
  let minBlockingFrontHp = Infinity;
  let minSelfLossDur: number | null = null;

  const p = state.players[playerId];
  const playerAttackLocked =
    p.cannotAttackUntilStartOf !== null || p.kingdomSkippedBattleAndDraw;
  const preserveMult = 1 + genome.weights.selfBoardPreservation * 0.25;
  let activeDroneCount = 0;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    for (const s of [...bp.frontSlots, ...bp.backSlots]) {
      if (s && s.controller === playerId && s.card.faceState === 'DRONE' && !isBoardCardInactive(s)) {
        activeDroneCount += 1;
      }
    }
  }

  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    for (let rowIdx = 0; rowIdx < 2; rowIdx++) {
      const slots = rowIdx === 0 ? bp.frontSlots : bp.backSlots;
      for (let i = 0; i < slots.length; i++) {
        const inst = slots[i];
        if (!inst || inst.controller !== playerId) continue;
        controlled.push(inst);

        // Staged sacrificial Pay (destroySourceOnPay: true) commits this card to be destroyed at Cost Paid;
        // calibrate below its standing body value so 1-ply rollouts do not double-count full presence + activePayDiscount!
        if (
          p.activePayDiscount?.lockedIn &&
          p.activePayDiscount.destroySourceOnPay &&
          p.activePayDiscount.sourceInstanceId === inst.instanceId
        ) {
          presenceScore += 3.2;
          continue;
        }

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
        const rawHp = getEffectiveBoardHp(inst);
        const effHp = rawHp ?? 0;

        // Empty 0-cost 0-ATK textless <=3-HP starter shells (e.g., Bio Gel before any Gene card is tucked underneath):
        // Has 0 active text until it hosts an absorbed card (unlike A1 0/6 Rotting Refuse, which is excluded!).
        // Scoring it symmetrically across Back (3.2) and Front (4.4) prevents fake L3 Move loops while allowing
        // `Rotting Refuse (A1)` / `Carnivorous Fungus (A1)` / `Roaming Researcher (A2)` to absorb empty Bio Gel!
        if (!inactive && !disabled && effAtk === 0 && isExpendableEmptyStarterUnit(inst)) {
          presenceScore += inst.row === 'front' ? 4.4 : 3.2;
          if (inst.row === 'front' && rawHp !== null && effHp > 0 && pid === playerId) {
            const hooks = getEffectiveHooksForInstance(inst);
            if (!hooks.some((h) => h.doesNotBlockFront)) {
              blockingFrontCount += 1;
              blockingFrontHpSum += effHp;
              blockingFrontHps.push(effHp);
              if (effHp < minBlockingFrontHp) minBlockingFrontHp = effHp;
            }
          }
          continue;
        }

        // One-shot self-obliterating draw spells (e.g., Overload `S (Exh): Obliterate this card to draw 2 cards`):
        // Calibrate on-board holding value strictly above its hand+1MP play cost (~6.5) so it is eagerly played in G/R,
        // and strictly below 2 drawn cards (~10.5+) so it ALWAYS activates in Start phase instead of sitting unactivated!
        if (!inactive && !disabled && isOneShotSelfObliterateDrawSpell(inst.card)) {
          presenceScore += 7.3;
          continue;
        }

        // One-shot self-destroying `-1` avg-cost token spells (`Generator Spell`):
        // Calibrate below `pendingCostReduction` (+2.8) so bots eagerly crack them BEFORE `T+1`/`T+2` plays!
        if (!inactive && !disabled && isOneShotCostDiscountTokenSpell(inst.card)) {
          presenceScore += 1.6;
          continue;
        }

        // Spent 0-DUR `(Play)`-only spells sitting on board awaiting End-phase cleanup have zero live presence!
        if (isSpellCard(inst.card) && inst.currentDur !== null && inst.currentDur <= 0) {
          const spScript = getCardScript(inst.card);
          const hasLiveSpellBody =
            !disabled &&
            (Boolean(spScript?.abilities?.length) ||
              Boolean(spScript?.phaseAuto) ||
              Object.keys(spScript?.hooks ?? {}).length > 0);
          if (!hasLiveSpellBody) {
            presenceScore += 0.05;
            continue;
          }
        }

        // Discount temporary until-next-Start absorb stats (`ulTempAtk` / `ulTempHp`) and EOT / Combat-end
        // temporary ATK buffs (`tempAtkDeltaUntilEot` / `tempAtkDeltaUntilCombatEnd`) when the unit
        // is exhausted, in Regroup/End phase, or in Back row and CANNOT swing before reverting!
        const tempAbsAtk = inst.customCounters?.ulTempAtk ?? 0;
        const tempAbsHp = inst.customCounters?.ulTempHp ?? 0;
        const tempEotAtk =
          Math.max(0, inst.tempAtkDeltaUntilEot ?? 0) +
          Math.max(0, inst.tempAtkDeltaUntilCombatEnd ?? 0);
        const canSwingTempNow =
          (tempAbsAtk > 0 || tempAbsHp > 0 || tempEotAtk > 0) &&
          canTempAbsorbUnitSwingBeforeRevert(state, inst);
        const totalRevertableAtk = tempAbsAtk + tempEotAtk;
        const rawScoredAtk =
          totalRevertableAtk > 0 && !canSwingTempNow
            ? Math.max(0, effAtk - totalRevertableAtk) + totalRevertableAtk * 0.1
            : effAtk;
        // A Front-only minion stranded in Back row (e.g. via Zal Teleporter) without Chronites L2 Past Attack,
        // Gene Hunters L3 Move, or Arena L2 Headline cannot attack!
        const isStrandedFrontAttackerInBack =
          inst.row === 'back' &&
          (inst.card.region === 'Front' || inst.card.region === 'Future') &&
          rawScoredAtk > 0 &&
          !hasFactionAccess(p, 'Chronites', 2, undefined, state) &&
          !hasFactionAccess(p, 'Gene Hunters', 3, undefined, state) &&
          !hasFactionAccess(p, 'Arena', 2, undefined, state);
        const scoredAtk = isStrandedFrontAttackerInBack ? rawScoredAtk * 0.35 : rawScoredAtk;
        const isClown = Boolean(inst.customFlags?.isClown);
        const isTempHeadlinedZeroAtkNonMinion =
          Boolean(inst.customFlags?.tempHeadlineHp) && rawScoredAtk === 0 && !isMinionCard(inst.card);
        const scoredHp = isTempHeadlinedZeroAtkNonMinion
          ? 0
          : tempAbsHp > 0 && !canSwingTempNow
            ? Math.max(1, effHp - tempAbsHp) + tempAbsHp * (inst.row === 'front' ? 0.45 : 0.15)
            : effHp;

        // Base body & stats value (Drone & Clown tokens have compact body weight so they trade/chump/pop naturally!)
        let cardScore = isDrone ? 0.4 : isClown ? 0.55 : 4.2;
        cardScore += isDrone
          ? scoredAtk * 2.1 + scoredHp * 1.15
          : isClown
            ? scoredAtk * 2.0 + scoredHp * 1.05
            : scoredAtk * 2.55 + scoredHp * 1.65;

        // First-life free-replay resilience (e.g. Comeback Champ before its first leave-field trigger)
        // and passive opponent-turn Boo engine / destroy-immunity valuation:
        if (!inactive && !disabled) {
          const cEffLow = (inst.card.effects ?? '').toLowerCase();
          if (
            cEffLow.includes('replay it for free and exhaust it') &&
            (inst.customCounters?.comebackCount ?? 0) === 0
          ) {
            cardScore += 5.4;
          }
          if (cEffLow.includes('immune to destroy effects') && scoredAtk >= 6) {
            cardScore += 4.2;
          }
          if (
            cEffLow.includes("opponent's start phase, gain 1 boo") &&
            playerWantsArenaCrowds(state, playerId, controlled)
          ) {
            cardScore += 2.2;
          }
        }

        // Remaining DUR value (Chronites / Spells / finite Buildings) + imminent DUR<=1 expiry discount on
        // high-value continuous engines (so +1/+2 DUR extensions via Tax Collector / Extend & Zal Cell blinks are valued!)
        if (inst.currentDur !== null) {
          if (instHasFaction(inst, 'Chronites')) {
            cardScore += Math.min(inst.currentDur, 4) * 0.65;
          } else if (isSpellCard(inst.card) || isBuildingCard(inst.card)) {
            cardScore += Math.min(inst.currentDur, 4) * 0.55;
          }
          if (!inactive && !disabled && inst.currentDur <= 1) {
            const isCriticalFiniteEngine =
              (isZalPurityCard(inst.card) &&
                (Object.values(p.loyalty).every((v) => v <= 1) ||
                  p.hand.some(
                    (hc) => hc.faceState === 'VOID' || isUnplayableOffFactionCard(state, p, hc)
                  ))) ||
              (isZalMirrorCard(inst.card) && inst.copiedEffectCard !== null) ||
              isZalManipulateCard(inst.card) ||
              isZalArenaCard(inst.card) ||
              isZalMonolithCard(inst.card);
            if (isCriticalFiniteEngine) {
              cardScore -= 3.6;
            }
          }
        }

        // Front vs Back role value
        if (inst.row === 'front') {
          if (isDrone || isClown) {
            if (effAtk > 0) cardScore += 0.5;
          } else {
            if (effAtk > 0) cardScore += 1.0;
            if (rawHp !== null && effHp > 0 && !inactive) cardScore += 0.6; // Front blocking value
            // Fragile Back-only 0-ATK engine dragged into Front (e.g. via Zal Teleporter) is exposed to Front attacks!
            if (
              (inst.card.region === 'Back' || inst.card.region === 'Past') &&
              effAtk === 0 &&
              rawHp !== null &&
              effHp <= 3
            ) {
              cardScore -= 2.4;
            }
          }
        } else {
          // Back row engines / spells / buildings & Chronites [L2] unattackable Past snipers (e.g. Chimera)
          if (!isMinionCard(inst.card) && !disabled && !inactive) {
            cardScore += 0.8;
          }
          if (
            !inactive &&
            effAtk >= 2 &&
            hasFactionAccess(p, 'Chronites', 2, undefined, state) &&
            getEffectiveHooksForInstance(inst).some((h) => h.immuneToAllCardEffects) &&
            p.frontSlots.some(
              (s) =>
                s !== null &&
                s.instanceId !== inst.instanceId &&
                !isBoardCardInactive(s) &&
                (getEffectiveBoardHp(s) ?? 0) > 0
            )
          ) {
            cardScore += 2.8;
          }
        }

        // Active vs Inactive & Effects Disabled penalties
        let hasBoardAbilities = false;
        if (inactive) {
          cardScore *= 0.45;
          cardScore -= 1.8;
        } else if (disabled) {
          cardScore -= 1.4;
        } else {
          // Scripted ability / phaseAuto value when active and not disabled
          // (Include `copiedEffectCard` so Experiment: Mirror copying an engine evaluates with full copied engine value!)
          const effectiveScriptCard = inst.copiedEffectCard ?? inst.card;
          const script = getCardScript(effectiveScriptCard);
          const hasOnFieldScriptEngine = Boolean(
            (script?.abilities && script.abilities.length > 0) || script?.phaseAuto
          );
          const isUntuckedPureGeneCard =
            hasCardGeneEffects(effectiveScriptCard) && !hasOnFieldScriptEngine;
          if (script) {
            const abilityCount = script.abilities?.length ?? 0;
            hasBoardAbilities = abilityCount > 0;
            if (abilityCount > 0) {
              cardScore += Math.min(abilityCount, 2) * 1.45;
            }
            if (script.phaseAuto) cardScore += 2.6;
          }
          if (getEffectiveHooksForInstance(inst).some((h) => h.immuneToAllCardEffects)) {
            cardScore += 2.0 + Math.min(effAtk + effHp, 8) * 0.45;
          }
          if (isHighPriorityInitializeEngine(inst) && effHp <= 2) {
            // Fragile Initialize draw/power generators (e.g. 0/2 Collector) are prime board engines
            cardScore += 3.6;
          }
          // Data-driven genome board engine prior (protects Immortal Mausoleum, Collector, Repair Spire, etc.)
          // Pure Gene-only engines (e.g., Replicating Slimalgae) do NOT activate while sitting untucked on field;
          // they realize their engine value when absorbed face-up underneath an active non-suppressed host below!
          const prior = lookupCardPrior(genome, effectiveScriptCard);
          if (prior?.boardEngineBonus && !isUntuckedPureGeneCard) {
            cardScore += prior.boardEngineBonus * preserveMult;
          }

          // Active inherited Gene abilities, phaseAuto triggers, & engine priors from absorbed face-up cards!
          if (inst.absorbedCards.length > 0 && !areInstanceGeneEffectsSuppressed(inst)) {
            for (let gIdx = 0; gIdx < inst.absorbedCards.length; gIdx++) {
              const entry = inst.absorbedCards[gIdx];
              if (entry.faceDownHusk) continue;
              const eScript = getCardScript(entry.card);
              const genePart = eScript?.gene;
              if (genePart) {
                const gAbilCount = genePart.abilities?.length ?? 0;
                if (gAbilCount > 0) {
                  hasBoardAbilities = true;
                  cardScore += Math.min(gAbilCount, 2) * 1.45;
                }
                if (genePart.phaseAuto) {
                  cardScore += 2.6;
                }
              }
              if (
                entry.allEffectsAsGene ||
                entry.originalOwner !== playerId ||
                isDedicatedTuckGeneCard(entry.card)
              ) {
                const gPrior = lookupCardPrior(genome, entry.card);
                if (gPrior?.boardEngineBonus && gPrior.boardEngineBonus > 0) {
                  cardScore += gPrior.boardEngineBonus * preserveMult;
                }
              }
            }
          }
          if (winPlan) {
            const baseId = (inst.card.originalFace ?? inst.card).id;
            if (isDrone && winPlan.primaryWinPlan === 'DRONE_SWARM') {
              cardScore += 0.55;
            } else if (winPlan.winConCardIds.has(baseId)) {
              cardScore += 1.8 * preserveMult;
            } else if (winPlan.engineCardIds.has(baseId) && !prior?.boardEngineBonus) {
              cardScore += 1.4 * preserveMult;
            }
          }
        }

        // Ready vs Exhausted bonus:
        // Blocking in Remnants does NOT require being unexhausted, so non-ability minions (like 1/1 Drones)
        // only carry a tiny residual unexhausted tie-breaker here while their pre-combat attack potential
        // is scored directly in Section 4 (so realizing Combat damage ALWAYS beats sitting unexhausted!).
        if (!inactive) {
          if (!inst.exhausted) {
            cardScore += hasBoardAbilities ? 0.85 : 0.2;
          } else if (inst.lockedUntilStartOfPlayer !== null || inst.lockedUntilEndOfPlayer != null) {
            cardScore -= 0.7 + Math.min(effAtk, 5) * 0.45;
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

        // Zal Cell blink preservation: allied Purity or damaged allied minion safely tucked until next Start!
        if (!inactive && !disabled && isZalCellCard(inst.card) && inst.banishedUnder.length > 0) {
          for (const bEntry of inst.banishedUnder) {
            if (bEntry.originalOwner === playerId) {
              if (isZalPurityCard(bEntry.card)) {
                cardScore += 13.5;
              } else {
                cardScore += 7.5;
              }
            }
          }
        }

        presenceScore += cardScore;

        // Track ready Front attackers & blocking Front units for lethal-pressure calculation
        // (No-HP Front cards with `rawHp === null` and inactive Front cards never block attacks!)
        if (inst.row === 'front' && !inactive) {
          const hooks = getEffectiveHooksForInstance(inst);
          const blocksFront =
            rawHp !== null && rawHp > 0 && !hooks.some((h) => h.doesNotBlockFront);
          if (blocksFront && pid === playerId) {
            blockingFrontCount += 1;
            const clampHp = Math.max(0, effHp);
            blockingFrontHpSum += clampHp;
            if (clampHp > 0) blockingFrontHps.push(clampHp);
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
            readyFrontAtks.push(effAtk);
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
    readyFrontAtks,
    blockingFrontHpSum,
    blockingFrontCount,
    blockingFrontHps,
    minBlockingFrontHp: minBlockingFrontHp === Infinity ? 0 : minBlockingFrontHp,
    minSelfLossDur,
  };
}

export interface DeckSurvivalStatus {
  deckLen: number;
  ownedDiscardCount: number;
  totalDrawablePool: number;
  totalMatchCards: number;
  mandatoryDrawCount: number;
  willDeckOutNextDraw: boolean;
  turnsUntilDeckOut: number;
}

/**
 * Exact Deck-Out horizon calculator matching `drawCardsForPlayer` (src/engine/board.ts),
 * `advancePhase` (src/engine/phases.ts lines 1160-1165), and `runMachinesDrawPhaseAuto`:
 * - Mandatory Draw-phase draw count = max(0, 1 + MachinesL3 + ArenaL3 + ChronitesL2 - SorcerersL3).
 * - Sorcerers L3 forbids Discard reshuffling (`ownedDiscardCount = 0`).
 * - GA #17 excludes foreign-owned Discard cards from reshuffling into `playerId`'s deck.
 * - Machines L3 `D (Auto)` converts 1 card from `deck` into a Drone BEFORE Draw-phase draws.
 * - Machines L4 first reshuffle each turn forces `+4` bonus draws!
 */
export function computeDeckSurvivalStatus(
  state: MatchState,
  playerId: PlayerId,
  controlledBoardCount = 0
): DeckSurvivalStatus {
  const p = state.players[playerId];
  const deckLen = p.deck.length;
  const sorcerersNoReshuffle = hasFactionAccess(p, 'Sorcerers', 3, undefined, state);

  let ownedDiscardCount = 0;
  for (let i = 0; i < p.discard.length; i++) {
    const c = p.discard[i];
    if (!c.originalOwner || c.originalOwner === playerId) {
      ownedDiscardCount += 1;
    }
  }
  const reshuffleableDiscard = sorcerersNoReshuffle ? 0 : ownedDiscardCount;

  const totalMatchCards =
    deckLen +
    p.hand.length +
    p.discard.length +
    p.oblivion.length +
    p.removedFromGame.length +
    p.chroniteSetAsideCards.length +
    p.orphans.length +
    controlledBoardCount;

  const hasMachinesL3 = hasFactionAccess(p, 'Machines', 3, undefined, state);
  const hasMachinesL4 = hasFactionAccess(p, 'Machines', 4, undefined, state);
  const hasArenaL3 = hasFactionAccess(p, 'Arena', 3, undefined, state);
  const hasChronitesL2 = hasFactionAccess(p, 'Chronites', 2, undefined, state);

  const mandatoryDrawCount = Math.max(
    0,
    1 +
      (hasMachinesL3 ? 1 : 0) +
      (hasArenaL3 ? 1 : 0) +
      (hasChronitesL2 ? 1 : 0) -
      (sorcerersNoReshuffle ? 1 : 0)
  );
  const totalDrawablePool = deckLen + reshuffleableDiscard;

  // Simulate turn-by-turn mandatory D-phase drain (exact match to phases.ts + board.ts!)
  const simulateOneMandatoryDrawPhase = (
    curDeck: number,
    curDisc: number
  ): { survived: boolean; nextDeck: number; nextDisc: number } => {
    let d = curDeck;
    let disc = curDisc;
    if (hasMachinesL3 && d >= 1) {
      d -= 1; // Machines L3 D (Auto) deploys top card as Drone onto board
    }
    if (mandatoryDrawCount === 0) {
      return { survived: true, nextDeck: d, nextDisc: disc };
    }
    let drawsLeft = mandatoryDrawCount;
    let usedMachL4Reshuffle = false;
    while (drawsLeft > 0) {
      if (d === 0) {
        if (sorcerersNoReshuffle || disc === 0) {
          return { survived: false, nextDeck: 0, nextDisc: disc };
        }
        d = disc;
        disc = 0;
        if (hasMachinesL4 && !usedMachL4Reshuffle) {
          usedMachL4Reshuffle = true;
          drawsLeft += 4;
        }
      }
      if (d === 0) {
        return { survived: false, nextDeck: 0, nextDisc: disc };
      }
      d -= 1;
      drawsLeft -= 1;
    }
    return { survived: true, nextDeck: d, nextDisc: disc };
  };

  const nextStep = simulateOneMandatoryDrawPhase(deckLen, reshuffleableDiscard);
  const willDeckOutNextDraw = !nextStep.survived;

  let turnsUntilDeckOut: number;
  if (willDeckOutNextDraw) {
    turnsUntilDeckOut = 0;
  } else if (mandatoryDrawCount === 0) {
    // Sorcerers L3 without extra Draw-phase faction modifiers draws 0 automatically;
    // still flag low deckLen (0..2) gently so voluntary draws don't run out of fuel blindly.
    turnsUntilDeckOut = deckLen === 0 ? 2 : deckLen <= 2 ? 3 : 20;
  } else {
    let simD = nextStep.nextDeck;
    let simDisc = nextStep.nextDisc;
    let turns = 1;
    while (turns < 30) {
      const step = simulateOneMandatoryDrawPhase(simD, simDisc);
      if (!step.survived) break;
      simD = step.nextDeck;
      simDisc = step.nextDisc;
      turns += 1;
    }
    turnsUntilDeckOut = turns;
  }

  return {
    deckLen,
    ownedDiscardCount: reshuffleableDiscard,
    totalDrawablePool,
    totalMatchCards,
    mandatoryDrawCount,
    willDeckOutNextDraw,
    turnsUntilDeckOut,
  };
}

function evaluateHandAndDeck(
  state: MatchState,
  playerId: PlayerId,
  genome: BotGenome,
  winPlan?: DeckWinPlan,
  viewerId: PlayerId = playerId
): number {
  const p = state.players[playerId];
  let score = 0;

  // Hand count (non-MP) with diminishing returns above end-phase hand limit
  // Strictly respect hidden information: never peek at unrevealed opponent hand cards!
  const handLimit = getEndPhaseHandLimit(p, state);
  let nonMpCount = 0;
  let handQuality = 0;
  let hiddenDiversityCredit = 0;
  const seenIds = new Set<string>();
  const isViewerOwner = playerId === viewerId;
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard) continue;
    nonMpCount += 1;
    if (isViewerOwner || Boolean(c.revealedInHand)) {
      seenIds.add(c.id);
      handQuality += computeHandCardValue(c, state, playerId, genome, winPlan);
    } else {
      handQuality += 3.6;
      hiddenDiversityCredit += 0.24;
    }
  }

  const withinLimit = Math.min(nonMpCount, handLimit);
  const overLimit = Math.max(0, nonMpCount - handLimit);
  // Base card advantage + modest card quality & unique-card diversity tie-breaker
  score +=
    withinLimit * 2.1 +
    overLimit * 0.5 +
    handQuality * 0.28 +
    seenIds.size * 0.3 +
    hiddenDiversityCredit;

  return score;
}

/**
 * Pure, fast (<0.05ms) global state evaluator from `actor`'s perspective,
 * parameterized by `genome` and optional matchup context.
 */
export function evaluateState(
  state: MatchState,
  actor: PlayerId,
  rawGenome: BotGenome = GUIDELINE_GENOME,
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
  const genome = resolveEffectiveGenome(rawGenome, matchup?.selfProfile.archetype, p.deckName);

  if (oppP.life <= 0 && p.life > 0) return 10000 - state.turnNumber * 5;
  if (p.life <= 0 && oppP.life > 0) return -10000 + state.turnNumber * 5;

  const w = genome.weights;

  // 2. Board Presence first (so blocking Front count informs dangerHpThreshold dynamically!)
  const ownBoard = evaluateBoardPresenceForPlayer(state, actor, genome, matchup?.selfWinPlan);
  const oppBoard = evaluateBoardPresenceForPlayer(state, opp, genome);

  // Dynamic matchup-aware danger HP threshold + Skill 2 Strategic Posture ("Who's the Beatdown?")
  const stratMode = matchup?.strategicPosture?.mode;
  let ownDangerHp = 4;
  let lifeUrgency = w.dangerHpUrgency;
  let willingToSpendExcessHp = false;
  if (w.dangerHpUrgency > 0) {
    ownDangerHp = ownBoard.blockingFrontCount === 0 ? 6 : ownBoard.blockingFrontCount === 1 ? 4 : 2;
    if (matchup) {
      if (matchup.oppProfile.hasPingThreat) ownDangerHp += 2;
      if (matchup.selfProfile.hasPlayerHealing) ownDangerHp -= 1;
      if (stratMode === 'CONTROL_INEVITABILITY') {
        ownDangerHp += 1;
        lifeUrgency *= 1.35;
      }
      ownDangerHp = Math.max(2, Math.min(9, ownDangerHp));
      willingToSpendExcessHp =
        (matchup.posture === 'SLOW_VS_SLOW' || matchup.posture === 'SLOW_VS_FAST') &&
        (!matchup.oppProfile.hasPingThreat || matchup.selfProfile.hasPlayerHealing);
    }
  }

  // Non-linear Life Differential
  let score =
    (nonLinearLifeScore(p.life, ownDangerHp, lifeUrgency, willingToSpendExcessHp) -
      nonLinearLifeScore(oppP.life, 4, 0, false) * w.oppLifeThreatMult) *
    w.lifeWeight;

  // Board Presence Differential
  score += (ownBoard.presenceScore - oppBoard.presenceScore * w.oppBoardThreatMult) * w.boardWeight;

  // 3. Matchup & Skill 2 Strategic Posture Face vs. Board/Engine Pressure
  if (w.faceVsBoardAggroBonus > 0 && matchup) {
    const isPingDeck = matchup.selfProfile.archetype === 'PING';
    const oppOutHealsPing = matchup.oppProfile.hasPlayerHealing && oppP.life >= 10;
    if (stratMode === 'TWO_TURN_LETHAL_SETUP') {
      // Pivot aggressively into closing out opponent HP within 2-turn reach!
      score += (10 - Math.min(oppP.life, 10)) * 1.4 * w.faceVsBoardAggroBonus;
    } else if (isPingDeck && !oppOutHealsPing) {
      // Ping deck pushes opponent face damage aggressively
      score += (10 - Math.min(oppP.life, 10)) * 1.15 * w.faceVsBoardAggroBonus;
    } else if (
      (stratMode === 'BEATDOWN' || matchup.isFaster) &&
      (oppBoard.blockingFrontCount <= 1 || oppP.life <= 6)
    ) {
      // Beatdown posture (+35% face weight) pushes opponent life before their Turn-5 sweep comes online
      const beatdownMult = stratMode === 'BEATDOWN' ? 0.95 : 0.7;
      score += (10 - Math.min(oppP.life, 10)) * beatdownMult * w.faceVsBoardAggroBonus;
    } else if (stratMode === 'CONTROL_INEVITABILITY' || matchup.posture === 'SLOW_VS_FAST') {
      // Control/Inevitability prioritizes clearing enemy attackers & active resource engines over chip face damage!
      score -= oppBoard.readyFrontAtkSum * 0.55 * w.faceVsBoardAggroBonus;
      let oppLiveEngines = 0;
      for (let i = 0; i < oppBoard.controlled.length; i++) {
        const eb = oppBoard.controlled[i];
        if (
          !isBoardCardInactive(eb) &&
          !eb.effectsDisabled &&
          (isHighPriorityInitializeEngine(eb) || isPrimaryOnFieldEngine(eb.card, genome))
        ) {
          oppLiveEngines += 1;
        }
      }
      if (oppLiveEngines > 0) {
        score -= oppLiveEngines * 2.2;
      }
    }
  }

  // 4. Immediate Lethal Pressure & Expected Pre-Combat Attack Potential
  // (Include Regroup phase when an extra Combat phase is queued via Encore effects, and honor `blocksAllBattles`!)
  const anyActiveBlocksAllBattles = [...ownBoard.controlled, ...oppBoard.controlled].some(
    (b) => !isBoardCardInactive(b) && getEffectiveHooksForInstance(b).some((h) => Boolean(h.blocksAllBattles))
  );
  const actorCanFightSoon =
    !anyActiveBlocksAllBattles &&
    state.activePlayer === actor &&
    (state.phase === 'S' ||
      state.phase === 'D' ||
      state.phase === 'G' ||
      state.phase === 'C' ||
      (state.phase === 'R' && p.extraCombatPhasesQueued > 0));

  let actorHasImmediateLethal = false;
  if (!oppP.preventBattleDamageUntilStart && !anyActiveBlocksAllBattles) {
    if (oppBoard.blockingFrontCount === 0) {
      const unblockedReadyAtk = actorCanFightSoon ? ownBoard.readyFrontAtkSum : 0;
      const projectedOppLife = Math.max(0, oppP.life - unblockedReadyAtk);

      if (unblockedReadyAtk > 0) {
        // Expected pre-combat unblocked damage credit (+1.55/ATK):
        // High enough that exhausting a 1/1 Drone for idle +1 Power in Group phase is net negative,
        // yet strictly smaller than realized life damage (+2.64..+9.90/ATK) so attacking ALWAYS wins in Combat!
        score += Math.min(unblockedReadyAtk, oppP.life) * 1.55;
      } else if (ownBoard.readyFrontAtkSum > 0 && ownBoard.readyFrontAtkSum >= oppP.life) {
        score += 22 * w.lethalUrgency;
      }

      if (unblockedReadyAtk > 0 && projectedOppLife === 0) {
        actorHasImmediateLethal = true;
        score += 48 * w.lethalUrgency;
      } else if (projectedOppLife <= 2) {
        // Invariant across the attack itself (`oppP.life - unblockedReadyAtk` stays constant when the
        // last Drone swings 3 -> 2!), eliminating the old vanishing near-lethal cliff!
        score += (3 - projectedOppLife) * 5.5 * w.lethalUrgency;
      }
    } else if (ownBoard.readyFrontAtkSum > 0) {
      const reach = computePostBlockerCombatFaceReach(
        ownBoard.readyFrontAtks,
        oppBoard.blockingFrontHps
      );
      if (reach.canClearAllBlockers && reach.postBlockerFaceDmg > 0) {
        const breakthroughAtk = actorCanFightSoon ? reach.postBlockerFaceDmg : 0;
        const projectedOppLife = Math.max(0, oppP.life - breakthroughAtk);
        if (breakthroughAtk > 0) {
          score += Math.min(breakthroughAtk, oppP.life) * 1.45;
          if (projectedOppLife === 0) {
            actorHasImmediateLethal = true;
            score += 48 * w.lethalUrgency;
          } else if (projectedOppLife <= 2) {
            score += (3 - projectedOppLife) * 5.5 * w.lethalUrgency;
          }
        } else if (reach.postBlockerFaceDmg >= oppP.life) {
          score += 18 * w.lethalUrgency;
        }
      } else if (
        actorCanFightSoon &&
        oppBoard.minBlockingFrontHp > 0 &&
        ownBoard.readyFrontAtkSum >= oppBoard.minBlockingFrontHp
      ) {
        // Includes both single-unit kills AND multi-Drone gang-up kills (`readyFrontAtkSum >= minBlockingFrontHp`)
        const canOneShot = ownBoard.readyFrontMaxAtk >= oppBoard.minBlockingFrontHp;
        score +=
          (canOneShot ? 2.2 : 1.1) * w.lethalUrgency +
          Math.min(ownBoard.readyFrontAtkSum, oppBoard.blockingFrontHpSum) * 0.55;
      }
    }
  }

  // Opponent's immediate lethal & incoming pre-combat attack pressure against us
  const oppAttackLocked =
    anyActiveBlocksAllBattles ||
    oppP.cannotAttackUntilStartOf !== null ||
    oppP.cannotAttackTargetPlayerUntilStartOf?.blockedTargetPlayer === actor ||
    oppP.kingdomSkippedBattleAndDraw;
  const oppCanFightSoon =
    !oppAttackLocked &&
    state.activePlayer === opp &&
    (state.phase === 'S' ||
      state.phase === 'D' ||
      state.phase === 'G' ||
      state.phase === 'C' ||
      (state.phase === 'R' && oppP.extraCombatPhasesQueued > 0));
  if (!p.preventBattleDamageUntilStart && !oppAttackLocked && oppBoard.readyFrontAtkSum > 0) {
    if (oppCanFightSoon) {
      score -= Math.min(oppBoard.readyFrontAtkSum, p.life) * 1.25;
    }
    const oppThreatMult = state.activePlayer === opp ? 1.0 : 0.7;
    if (ownBoard.blockingFrontCount === 0) {
      if (oppBoard.readyFrontAtkSum >= p.life) {
        score -= 42 * oppThreatMult * w.lethalUrgency;
      } else if (oppBoard.readyFrontAtkSum >= p.life - 2) {
        score -= 10 * oppThreatMult * w.lethalUrgency;
      }
    } else {
      const oppReach = computePostBlockerCombatFaceReach(
        oppBoard.readyFrontAtks,
        ownBoard.blockingFrontHps
      );
      if (oppReach.canClearAllBlockers && oppReach.postBlockerFaceDmg >= p.life) {
        score -= 26 * oppThreatMult * w.lethalUrgency;
      }
    }
  }

  // 4a-2. Skill 3 — DESPERATION Guaranteed Next-Turn Lethal Survival Cliff:
  //       When on our own turn (`state.activePlayer === actor`) and opponent's surviving board + visible
  //       repeatable pings still threaten guaranteed lethal next turn (`oppProjectedNextTurnLethal >= p.life`)
  //       with NO affordable Reply-speed lethal breaker in hand, apply a -40.0 survival cliff so the bot
  //       refuses passive "lose-slower" lines / premature ADVANCE_PHASE whenever ANY legal line breaks lethal!
  if (
    genome.generation >= 1 &&
    state.activePlayer === actor &&
    !actorHasImmediateLethal
  ) {
    const oppProjNextLethal = computeOpponentProjectedNextTurnLethal(state, actor);
    if (oppProjNextLethal >= p.life && !hasAffordableReplyLethalBreaker(state, actor)) {
      score -= 40.0 + Math.min(12.0, (oppProjNextLethal - p.life) * 3.0);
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

  // 5. Hand, Win-Con Protection, & Exact Deck-Out Horizon Survival
  score +=
    (evaluateHandAndDeck(state, actor, genome, matchup?.selfWinPlan, actor) -
      evaluateHandAndDeck(state, opp, genome, undefined, actor)) *
    w.handWeight;

  const ownDeckSurvival = computeDeckSurvivalStatus(state, actor, ownBoard.controlled.length);
  const oppDeckSurvival = computeDeckSurvivalStatus(state, opp, oppBoard.controlled.length);

  // Apply deck-out horizon cliffs whenever the match has real populated zones (>= 6 cards across zones,
  // avoiding synthetic 1-2 card unit-test snippets that never initialized a deck).
  if (ownDeckSurvival.totalMatchCards >= 6 && !actorHasImmediateLethal) {
    const hasKingdomSkipEscape = hasFactionAccess(p, 'Kingdom', 2, undefined, state);
    if (ownDeckSurvival.willDeckOutNextDraw) {
      score -= hasKingdomSkipEscape ? 75 : 165;
    } else if (ownDeckSurvival.turnsUntilDeckOut === 1) {
      score -= 52;
    } else if (ownDeckSurvival.turnsUntilDeckOut === 2) {
      score -= 20;
    } else if (ownDeckSurvival.turnsUntilDeckOut === 3) {
      score -= 6;
    }
    // Conserve own total drawable pool (deck + reshuffleable discard) against self-obliteration
    score -= Math.max(0, 22 - ownDeckSurvival.totalDrawablePool) * 0.28;
  }

  if (oppDeckSurvival.totalMatchCards >= 6) {
    const oppHasKingdomSkip = hasFactionAccess(oppP, 'Kingdom', 2, undefined, state);
    const isMillPlan = matchup?.selfWinPlan?.primaryWinPlan === 'MILL_LOCKOUT';
    const millMult = isMillPlan ? 1.25 : 1.0;
    if (oppDeckSurvival.willDeckOutNextDraw) {
      score += (oppHasKingdomSkip ? 55 : 125) * millMult;
    } else if (oppDeckSurvival.deckLen === 0 && oppDeckSurvival.ownedDiscardCount === 0) {
      // Opponent (e.g. Sorcerers L3) is completely out of cards to draw!
      score += 55 * millMult;
    } else if (oppDeckSurvival.turnsUntilDeckOut === 1) {
      score += 42 * millMult;
    } else if (oppDeckSurvival.turnsUntilDeckOut === 2) {
      score += 16 * millMult;
    }
    // Always reward permanently shrinking opponent's drawable pool (e.g. Mana Destruction / Void Anchor),
    // with steeper weight for dedicated mill/lockout plans.
    score += Math.max(0, 30 - oppDeckSurvival.totalDrawablePool) * (isMillPlan ? 0.8 : 0.32);
  }

  // 6. 8 Compact Faction Economy Modules
  score +=
    evaluatePlayerFactionEconomies(state, actor, ownBoard.controlled, genome, matchup) -
    evaluatePlayerFactionEconomies(state, opp, oppBoard.controlled, genome, matchup);

  // 7. Global Tactical Flags
  if (p.preventBattleDamageUntilStart) {
    let oppFrontAtk = oppBoard.readyFrontAtkSum;
    if (state.activePlayer === opp && state.phase === 'C') {
      let totalOppFront = 0;
      for (let i = 0; i < oppP.frontSlots.length; i++) {
        const s = oppP.frontSlots[i];
        if (s && !isBoardCardInactive(s)) {
          totalOppFront += getEffectiveBoardAtk(state, opp, s) ?? 0;
        }
      }
      oppFrontAtk = Math.max(oppFrontAtk, totalOppFront);
    }
    if (oppFrontAtk > 0) {
      score += Math.min(oppFrontAtk * 2.8, 18);
    }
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

  // Credit any horizon-capped unresolved PlayCardStackItems still on replyChain / resolutionQueue
  if (state.replyChain.items.length > 0 || state.resolutionQueue.length > 0) {
    const pendingStackItems = [...state.replyChain.items, ...state.resolutionQueue];
    for (let i = 0; i < pendingStackItems.length; i++) {
      const it = pendingStackItems[i];
      if (it.kind !== 'PLAY_CARD') continue;
      const c = it.card;
      const isSilenced = it.effectsDisabledUntilStartOf !== undefined;
      const prior = lookupCardPrior(genome, c);
      const estBody =
        (c.atk ?? 0) * 1.4 +
        (c.hp ?? 0) * 0.9 +
        (c.dur !== null && c.dur > 0 ? Math.min(c.dur, 4) * 0.8 : 0);
      const estEngine = isSilenced
        ? 0
        : Math.max(0, prior?.boardEngineBonus ?? 0) * 1.6 + (c.effects ? 2.2 : 0);
      const itemCredit = Math.min(18, 2.5 + estBody + estEngine);
      score += it.actor === actor ? itemCredit : -itemCredit;
    }
  }

  return score;
}
