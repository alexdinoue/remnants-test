import { isCrowdMember } from '../../engine/arena';
import { getCardScript, getEffectiveHooksForInstance } from '../../engine/cards';
import { hasFactionAccess } from '../../engine/factionAccess';
import {
  NON_ZAL_FACTIONS,
  cardHasFaction,
  getEffectivePlayCost,
  getHandMpCardsCount,
  getManaBatteryReserveHp,
  isBuildingCard,
  isCardCombatPlayable,
  isCardRepliable,
  isMinionCard,
  isSpellCard,
  parseCardCost,
  parseKingdomLevelCost,
} from '../../engine/factions';
import {
  getStoreCapacityForInstance,
  getStoredMachinePowerInState,
  getTotalAvailableMachinePower,
} from '../../engine/machines';
import {
  findBoardInstance,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  isBoardCardInactive,
  otherPlayer,
} from '../../engine/reducer';
import { getDeclaredFactionCount } from '../../engine/zal';
import type {
  BoardCardInstance,
  CardDefinition,
  FactionId,
  LoyaltyAllocation,
  MatchAction,
  MatchState,
  PlayerId,
} from '../../engine/types';
import {
  cardHasPingText,
  cardHasPlayerHealingText,
  inferOpponentProfile,
  type DeckWinPlan,
  type MatchupContext,
} from './archetype';
import { cardHasInstantSelfLossRisk, estimateMultiResourceCost } from './evaluateState';
import {
  analyzeSorcererMpNeeds,
  canReachArenaCostThisTurn,
  countOpenBoardSlotsForRow,
  hasCardGeneEffects,
  hasSpendableArenaTargetThisTurn,
  isActivePurityTokenGranter,
  isArenaSoloStageMinion,
  isBoardDrainDrawTwoSpell,
  isCantPlayFromHandCard,
  isConsumeThreeGrowSelfDestructGene,
  isHandBattleDamageFogCard,
  isHighPriorityInitializeEngine,
  isOneShotCostDiscountTokenSpell,
  isOneShotSelfObliterateDrawSpell,
  isPrimaryOnFieldEngine,
  isSorcerersSilenceLockdownCard,
  isUnplayableOffFactionCard,
  isZalChimeraCard,
  isZalMonolithCard,
  isZalMonumentCard,
  isZalMysticCard,
  isZalOutlawCard,
  isZalPurityCard,
  isZalStallCard,
  isZalWatchtowerCard,
} from './factions';
import { GUIDELINE_GENOME, lookupCardPrior, type BotGenome } from './genome';

export type WinConArchetype =
  | 'SWARM_COMBO_RUSH'
  | 'RAMP_INEVITABILITY_SCALE'
  | 'BURN_ARTILLERY_TEMPO'
  | 'ATTRITION_PRISON_CONTROL'
  | 'GRAVEYARD_RECURSION_ENGINE';

export type StrategicPostureMode =
  | 'BEATDOWN'
  | 'CONTROL_INEVITABILITY'
  | 'TWO_TURN_LETHAL_SETUP'
  | 'BALANCED';

export interface DeckGameplanProfile {
  archetype: WinConArchetype;
  /** Estimated turn when this deck's primary win condition / lethal clock comes online (3.8..8.5) */
  estimatedClockTurns: number;
  isEvenKingdomRamp: boolean;
  isLowStarterGeneHunters: boolean;
  hasArenaHighBomb: boolean;
  hasGraveyardCombo: boolean;
  hasPurityShell: boolean;
  maxKingdomLvInDeck: number;
  turnOneDeckCopies: number;
  highCurveBombIds: ReadonlySet<string>;
  turnOneEnablerIds: ReadonlySet<string>;
  triggeredMultiplierEngineIds: ReadonlySet<string>;
}

export interface OpponentClockAssessment {
  estimatedClockTurns: number;
  projectedNextTurnLethal: number;
  hasBoardSweepThreatSoon: boolean;
  activeEngineCount: number;
}

export interface StrategicPosture {
  mode: StrategicPostureMode;
  ownClockTurns: number;
  oppClockTurns: number;
  twoTurnReach: number;
  oppProjectedNextTurnLethal: number;
  oppActiveEngineCount: number;
}

export interface DesperationAssessment {
  isDesperate: boolean;
  isLethalThreatened: boolean;
  oppProjectedNextTurnLethal: number;
  hasReplyLethalBreaker: boolean;
  handHasDirectAnswer: boolean;
  liveOutsInDeck: number;
  deckOutDrawProbability: number;
}

const gameplanCache = new Map<string, DeckGameplanProfile>();

function countDeclared(loyalty: Partial<Record<FactionId, number>> | LoyaltyAllocation): number {
  let c = 0;
  for (let i = 0; i < NON_ZAL_FACTIONS.length; i++) {
    if ((loyalty[NON_ZAL_FACTIONS[i]] ?? 0) > 0) c += 1;
  }
  return c;
}

export function isUniqueCard(card: CardDefinition): boolean {
  return card.type.toLowerCase().includes('unique');
}

export function isTextlessBuffKeepEngine(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return eff.includes('without effects') && (eff.includes('draw') || eff.includes('gain'));
}

export function isSpellTriggerPrismEngine(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return (
    (eff.includes('whenever you play a spell') || eff.includes('when you play a spell')) &&
    (eff.includes('damage') || eff.includes('draw'))
  );
}

export function isTiredTribalDistributorEngine(card: CardDefinition): boolean {
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes('"tired"') ||
    eff.includes('“tired”') ||
    (eff.includes('tired') && (eff.includes('unexhaust') || eff.includes('draw')))
  );
}

export function isTiredNamedMinion(card: CardDefinition): boolean {
  return isMinionCard(card) && card.name.toLowerCase().includes('tired');
}

export function isTextlessMinion(card: CardDefinition): boolean {
  return isMinionCard(card) && (card.effects ?? '').trim().length === 0;
}

/**
 * Parses minimum hand size required to play `card` from hand (e.g. `"While in a hand with 5 or
 * fewer cards, this card can't be played"` -> returns `6`), or `null` if unrestricted.
 */
export function parseMinimumHandSizeToPlay(card: CardDefinition): number | null {
  const eff = (card.effects ?? '').toLowerCase();
  const m = eff.match(/while in a hand with\s+(\d+)\s+or fewer cards/i);
  if (!m) return null;
  return parseInt(m[1], 10) + 1;
}

/**
 * True for LR0 `A1` high-HP defensive walls (`0/6 Rotting Refuse`) which dynamically unlock
 * `GHR01` (`Hand -> Husk`) on Turn 1 even in 0-GH decks like `Even Kingdom`!
 */
export function isLr0OneAbsorbDefensiveWall(
  card: CardDefinition,
  declaredCount: number
): boolean {
  if (card.isMpCard || card.faceState === 'VOID') return false;
  if ((card.loyaltyLevel ?? 0) > 0 && !card.l0Override) return false;
  const parsed = parseCardCost(card, declaredCount);
  return parsed.geneAbsorb === 1 && (card.hp ?? 0) >= 5;
}

function isGhLateFinisherOrSelfWipeCard(card: CardDefinition, geneAbsorbCost: number): boolean {
  if (geneAbsorbCost >= 3) return true;
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes('absorb all') ||
    isConsumeThreeGrowSelfDestructGene(card) ||
    (eff.includes('consume x') && eff.includes('destroy'))
  );
}

function isHighCurveFinisherCard(
  card: CardDefinition,
  declaredCount: number,
  loyalty: Partial<Record<FactionId, number>> | LoyaltyAllocation
): boolean {
  if (card.isMpCard || card.faceState === 'VOID' || isCantPlayFromHandCard(card)) return false;
  const parsed = parseCardCost(card, declaredCount);
  if (parsed.kingdomLv !== null && parsed.kingdomLv >= 7) return true;
  const arenaTotal = parsed.arenaCheers + parsed.arenaBoos + parsed.arenaEitherCheerOrBoo;
  if (arenaTotal >= 8) return true;
  if (parsed.machinePower >= 8 || parsed.machineMaterial >= 5) return true;
  if (isGhLateFinisherOrSelfWipeCard(card, parsed.geneAbsorb)) return true;
  if (parsed.sorcererMp >= 5 && (loyalty.Sorcerers ?? 0) >= 2) return true;
  const eff = (card.effects ?? '').toLowerCase();
  if (parsed.chroniteCn >= 3 && (card.atk ?? 0) + (card.hp ?? 0) >= 7) return true;
  if ((parsed.zalTax ?? 0) >= 3 && !eff.includes('cost')) return true;
  return false;
}

function isArenaCrowdEnablerCard(card: CardDefinition, declaredCount: number): boolean {
  if (card.isMpCard || card.faceState === 'VOID') return false;
  const eff = (card.effects ?? '').toLowerCase();
  const parsed = parseCardCost(card, declaredCount);
  const arenaTotal = parsed.arenaCheers + parsed.arenaBoos + parsed.arenaEitherCheerOrBoo;
  if (arenaTotal > 3) return false;
  if (
    eff.includes('crowd member') ||
    eff.includes('sideline') ||
    eff.includes('cheers or boos') ||
    isTiredTribalDistributorEngine(card) ||
    isTiredNamedMinion(card)
  ) {
    return true;
  }
  return (
    isMinionCard(card) &&
    arenaTotal === 0 &&
    (parsed.kingdomLv ?? 0) <= 1 &&
    parsed.machinePower === 0 &&
    parsed.sorcererMp === 0 &&
    parsed.geneAbsorb === 0 &&
    parsed.reanimatorBury === 0
  );
}

function isBuryOrDiscardEnablerCard(card: CardDefinition, declaredCount: number): boolean {
  if (card.isMpCard || card.faceState === 'VOID' || isCantPlayFromHandCard(card)) return false;
  const parsed = parseCardCost(card, declaredCount);
  const eff = (card.effects ?? '').toLowerCase();
  const costEst = estimateMultiResourceCost(card, declaredCount);
  if (costEst > 2.6) return false;
  return (
    parsed.reanimatorBury >= 1 ||
    eff.includes('bury ') ||
    (eff.includes('discard ') && (eff.includes('draw') || eff.includes('reanimate')))
  );
}

/**
 * Dynamic 40-Card Deck Gameplan Introspector (cached, zero deck-ID or card-ID hardcoding):
 * Classifies ANY custom or bundled 40-card deck into its macro `WinConArchetype`,
 * estimates its fundamental turn clock, and tags turn-1 enablers, triggered engines, and high-curve bombs.
 */
export function inferDeckGameplan(
  cards: readonly CardDefinition[],
  loyalty: Partial<Record<FactionId, number>> | LoyaltyAllocation,
  usesZal = false
): DeckGameplanProfile {
  const realCards = cards.filter((c) => !c.isMpCard);
  const declaredCount = countDeclared(loyalty);
  const counts = new Map<string, number>();
  const uniqueCards = new Map<string, CardDefinition>();
  let voidCount = 0;

  for (let i = 0; i < realCards.length; i++) {
    const raw = realCards[i];
    if (raw.faceState === 'VOID') voidCount += 1;
    const base = raw.originalFace ?? raw;
    counts.set(base.id, (counts.get(base.id) ?? 0) + 1);
    if (!uniqueCards.has(base.id)) {
      uniqueCards.set(base.id, base);
    }
  }

  const loyaltySig = NON_ZAL_FACTIONS.map((f) => `${f[0]}${loyalty[f] ?? 0}`).join('');
  const deckSig = Array.from(counts.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([id, n]) => `${id}:${n}`)
    .join(',');
  const cacheKey = `${loyaltySig}|Z${usesZal ? 1 : 0}|V${voidCount}|${deckSig}`;
  const cached = gameplanCache.get(cacheKey);
  if (cached) return cached;

  const total = Math.max(1, realCards.length);
  const kgL = loyalty.Kingdom ?? 0;
  const srL = loyalty.Sorcerers ?? 0;
  const mcL = loyalty.Machines ?? 0;
  const raL = loyalty.Reanimators ?? 0;
  const arL = loyalty.Arena ?? 0;
  const ghL = loyalty['Gene Hunters'] ?? 0;
  const cnL = loyalty.Chronites ?? 0;

  let zeroOneBodyCount = 0;
  let freeStarterBodyCount = 0;
  let droneSwarmCount = 0;
  let wideMultiplierCount = 0;
  let highBombCount = 0;
  let pingBurnCount = 0;
  let repeatablePingCount = 0;
  let prisonControlCount = 0;
  let zeroAtkDefenderCount = 0;
  let reanimateCount = 0;
  let burySelfMillCount = 0;
  let purityCount = 0;
  let minionCount = 0;
  let minionAtkSum = 0;
  let evenKgCount = 0;
  let oddKgMidCount = 0;
  let maxKingdomLvInDeck = 1;
  let hasArenaHighBomb = false;
  let turnOneDeckCopies = 0;
  let zalProactiveBurnAndBeaterCount = 0;

  const highCurveBombIds = new Set<string>();
  const turnOneEnablerIds = new Set<string>();
  const triggeredMultiplierEngineIds = new Set<string>();

  for (const [id, card] of uniqueCards.entries()) {
    const qty = counts.get(id) ?? 1;
    const eff = (card.effects ?? '').toLowerCase();
    const parsed = parseCardCost(card, declaredCount);
    const costEst = estimateMultiResourceCost(card, declaredCount);
    const script = getCardScript(card);
    const isRep =
      Boolean(script?.phaseAuto) ||
      Boolean(script?.abilities && script.abilities.length > 0) ||
      eff.includes('(use)') ||
      eff.includes('(exh)');

    if (isZalPurityCard(card)) purityCount += qty;

    if (parsed.kingdomLv !== null) {
      if (parsed.kingdomLv > maxKingdomLvInDeck) {
        maxKingdomLvInDeck = parsed.kingdomLv;
      }
      if (parsed.kingdomLv >= 2 && parsed.kingdomLv <= 8) {
        if (parsed.kingdomLv % 2 === 0) evenKgCount += qty;
        else oddKgMidCount += qty;
      }
    }

    const arenaReq = parsed.arenaCheers + parsed.arenaBoos + parsed.arenaEitherCheerOrBoo;
    if (arenaReq >= 8) hasArenaHighBomb = true;

    const playGainAtkMatch = eff.match(/\(play\)[^.\n]*gain\s+(\d+)\s+atk/i);
    const playGainAtk = playGainAtkMatch ? parseInt(playGainAtkMatch[1], 10) : 0;
    const effectivePrintedAtk = (card.atk ?? 0) + playGainAtk;

    if (isMinionCard(card)) {
      minionCount += qty;
      minionAtkSum += effectivePrintedAtk * qty;
      if (effectivePrintedAtk === 0 && (card.hp ?? 0) >= 3) {
        zeroAtkDefenderCount += qty;
      }
    } else if (isBuildingCard(card) && (card.atk ?? 0) === 0 && (card.hp ?? 0) >= 3) {
      zeroAtkDefenderCount += qty;
    }

    if (
      card.faction === 'Zal' &&
      (effectivePrintedAtk >= 3 ||
        isZalMonumentCard(card) ||
        isZalWatchtowerCard(card) ||
        (eff.includes('increase') && eff.includes('atk')) ||
        (eff.includes('gain') && eff.includes('atk') && isSpellCard(card)))
    ) {
      zalProactiveBurnAndBeaterCount += qty;
    }

    const isFreeBody =
      (isMinionCard(card) || isBuildingCard(card)) &&
      !isCantPlayFromHandCard(card) &&
      (parsed.kingdomLv === null || parsed.kingdomLv <= 1) &&
      parsed.sorcererMp === 0 &&
      arenaReq === 0 &&
      parsed.machinePower === 0 &&
      parsed.machineMaterial === 0 &&
      parsed.reanimatorBury === 0 &&
      parsed.geneAbsorb === 0 &&
      parsed.chroniteCn === 0 &&
      (parsed.zalTax ?? 0) === 0;
    if (isFreeBody) {
      freeStarterBodyCount += qty;
    }
    if (eff.includes('drone')) {
      droneSwarmCount += qty;
    }
    if (
      !isCantPlayFromHandCard(card) &&
      ((isMinionCard(card) && (parsed.kingdomLv !== null ? parsed.kingdomLv <= 2 : costEst <= 1.5)) ||
        eff.includes('as a drone') ||
        eff.includes('as drones') ||
        eff.includes('create a 0 cost'))
    ) {
      zeroOneBodyCount += qty;
    }

    if (
      eff.includes('all your') ||
      eff.includes('other minions') ||
      eff.includes('each drone') ||
      eff.includes('drones you control') ||
      eff.includes('drones gain') ||
      eff.includes('additional front') ||
      eff.includes('front slot') ||
      isTextlessBuffKeepEngine(card) ||
      eff.includes('give prize')
    ) {
      wideMultiplierCount += qty;
    }

    if (isHighCurveFinisherCard(card, declaredCount, loyalty)) {
      highBombCount += qty;
      highCurveBombIds.add(id);
    }

    if (cardHasPingText(card) || isSpellTriggerPrismEngine(card) || isZalMonumentCard(card) || isZalWatchtowerCard(card)) {
      pingBurnCount += qty;
      if (isRep || isSpellTriggerPrismEngine(card)) {
        repeatablePingCount += qty;
      }
    }

    if (
      isZalMonolithCard(card) ||
      isZalStallCard(card) ||
      isZalOutlawCard(card) ||
      eff.includes('obliterate a card in any discard') ||
      eff.includes('obliterate 5 cards') ||
      eff.includes('lower a card') ||
      eff.includes('prevent') ||
      (isBuildingCard(card) && eff.includes('when') && eff.includes('attack'))
    ) {
      prisonControlCount += qty;
    }

    if (eff.includes('reanimate') || (eff.includes('from your discard') && eff.includes('play'))) {
      reanimateCount += qty;
    }
    if (card.hasLiving || isCantPlayFromHandCard(card) || parsed.reanimatorBury > 0 || eff.includes('bury ')) {
      burySelfMillCount += qty;
    }

    // Tag triggered & cost-reducer multiplier engines (Skill 4)
    if (
      isTextlessBuffKeepEngine(card) ||
      isSpellTriggerPrismEngine(card) ||
      isTiredTribalDistributorEngine(card) ||
      Boolean(script?.hooks?.convertsAllControlledCostsToAbsorb) ||
      isZalMysticCard(card) ||
      isOneShotCostDiscountTokenSpell(card) ||
      eff.includes('pay 1') ||
      eff.includes('pay 2') ||
      eff.includes('lower the average cost') ||
      eff.includes('reduce the cost')
    ) {
      triggeredMultiplierEngineIds.add(id);
    }

    // Tag Turn-1 proactive setup enablers (Skill 1)
    const isTurn1Playable =
      !isCantPlayFromHandCard(card) &&
      (isZalPurityCard(card) ||
        isFreeBody ||
        isLr0OneAbsorbDefensiveWall(card, declaredCount) ||
        (parsed.kingdomLv !== null && parsed.kingdomLv <= (kgL >= 2 ? 2 : 1)) ||
        (mcL >= 1 && parsed.machineMaterial <= 2 && parsed.machinePower <= 4) ||
        (arL >= 1 && isArenaCrowdEnablerCard(card, declaredCount)) ||
        (ghL >= 1 &&
          parsed.geneAbsorb >= 1 &&
          parsed.geneAbsorb <= 2 &&
          !isGhLateFinisherOrSelfWipeCard(card, parsed.geneAbsorb) &&
          (hasCardGeneEffects(card) || isPrimaryOnFieldEngine(card))) ||
        (srL >= 1 && (isOneShotSelfObliterateDrawSpell(card) || eff.includes('reserve') || parsed.sorcererMp <= 1)) ||
        (raL >= 1 && isBuryOrDiscardEnablerCard(card, declaredCount)) ||
        (cnL >= 1 && parsed.chroniteCn <= (cnL >= 4 ? 2 : 1) && costEst <= 2.2) ||
        (card.faction === 'Zal' && (parsed.zalTax ?? 0) <= 1));
    if (isTurn1Playable) {
      turnOneEnablerIds.add(id);
      turnOneDeckCopies += qty;
    }
  }

  const avgMinionAtk = minionCount > 0 ? minionAtkSum / minionCount : 0;
  const hasPurityShell = purityCount > 0 && (voidCount >= 4 || declaredCount <= 1);
  const hasGraveyardCombo =
    raL >= 2 || (reanimateCount >= 3 && burySelfMillCount >= 5);
  const isEvenKingdomRamp =
    kgL >= 3 && maxKingdomLvInDeck >= 7 && evenKgCount >= oddKgMidCount + 4;
  const isLowStarterGeneHunters = ghL >= 3 && freeStarterBodyCount <= 6;

  let archetype: WinConArchetype;
  if (
    hasGraveyardCombo &&
    reanimateCount >= 4 &&
    prisonControlCount < 10
  ) {
    archetype = 'GRAVEYARD_RECURSION_ENGINE';
  } else if (
    (zeroOneBodyCount >= 18 &&
      (wideMultiplierCount >= 4 || arL >= 3 || (hasPurityShell && declaredCount === 0))) ||
    (mcL >= 2 && droneSwarmCount >= 14) ||
    (mcL >= 2 && zeroOneBodyCount >= 16 && wideMultiplierCount >= 4 && highBombCount <= 5)
  ) {
    archetype = 'SWARM_COMBO_RUSH';
  } else if (
    declaredCount === 0 &&
    usesZal &&
    !hasPurityShell &&
    zalProactiveBurnAndBeaterCount >= 6
  ) {
    // 0-Loyalty Zal midrange burn/tempo (4/3 Zal Noble, Strengthen, 2-DMG Watchtower, Monument burn):
    // adopt BURN_ARTILLERY_TEMPO clock so it pressures Ramp/Machines rather than stalling passively!
    archetype = 'BURN_ARTILLERY_TEMPO';
  } else if (
    (prisonControlCount >= 9 && avgMinionAtk <= 1.55) ||
    (zeroAtkDefenderCount >= 7 && minionAtkSum <= 18 && droneSwarmCount < 10) ||
    (declaredCount === 0 && usesZal && !hasPurityShell && prisonControlCount >= 6)
  ) {
    archetype = 'ATTRITION_PRISON_CONTROL';
  } else if (
    pingBurnCount >= 7 ||
    (repeatablePingCount >= 4 && highBombCount <= 6) ||
    (cnL >= 2 && pingBurnCount >= 5 && highBombCount <= 5)
  ) {
    archetype = 'BURN_ARTILLERY_TEMPO';
  } else {
    archetype = 'RAMP_INEVITABILITY_SCALE';
  }

  let estimatedClockTurns =
    archetype === 'SWARM_COMBO_RUSH'
      ? 4.3
      : archetype === 'BURN_ARTILLERY_TEMPO'
        ? 5.2
        : archetype === 'GRAVEYARD_RECURSION_ENGINE'
          ? 5.6
          : archetype === 'RAMP_INEVITABILITY_SCALE'
            ? 6.8
            : 8.0;

  if (zeroOneBodyCount >= 22) estimatedClockTurns -= 0.4;
  if (highBombCount >= 8) estimatedClockTurns += 0.45;
  if (isEvenKingdomRamp) estimatedClockTurns = Math.max(estimatedClockTurns, 6.9);

  const profile: DeckGameplanProfile = {
    archetype,
    estimatedClockTurns,
    isEvenKingdomRamp,
    isLowStarterGeneHunters,
    hasArenaHighBomb,
    hasGraveyardCombo,
    hasPurityShell,
    maxKingdomLvInDeck,
    turnOneDeckCopies,
    highCurveBombIds,
    turnOneEnablerIds,
    triggeredMultiplierEngineIds,
  };

  if (gameplanCache.size < 512) {
    gameplanCache.set(cacheKey, profile);
  }
  return profile;
}

/* ============================================================================
 * SKILL 1 — GAMEPLAN-DRIVEN PACKAGE MULLIGANS (`choosePackageMulligan`)
 * ========================================================================== */

/**
 * Evaluates a kept subset of an opening hand (`kept`, with `shippedCount` cards returned to deck
 * for fresh random draws) as a cohesive 7-card strategic package rather than independent cards.
 */
export function scoreMulliganKeepPackage(
  state: MatchState,
  actor: PlayerId,
  kept: readonly CardDefinition[],
  shippedCount: number,
  genome: BotGenome,
  matchup: MatchupContext,
  gameplan: DeckGameplanProfile
): number {
  const p = state.players[actor];
  const declared = getDeclaredFactionCount(p);
  const w = genome.weights;

  const kgL = p.loyalty.Kingdom ?? 0;
  const srL = p.loyalty.Sorcerers ?? 0;
  const mcL = p.loyalty.Machines ?? 0;
  const raL = p.loyalty.Reanimators ?? 0;
  const arL = p.loyalty.Arena ?? 0;
  const ghL = p.loyalty['Gene Hunters'] ?? 0;

  const isPurityShell =
    gameplan.hasPurityShell ||
    (Object.values(p.loyalty).every((v) => v <= 1) &&
      (p.hand.some((c) => c.faceState === 'VOID') || p.hand.some((c) => isZalPurityCard(c))));

  // Expected value baseline of 1 fresh replacement draw from the remaining deck:
  // Normal playable early/midrange curve cards default slightly ABOVE `replacementBaseline` (kept!),
  // while duplicate Uniques, 2nd+ high-curve payoffs, unsupported late bombs, and 0-setup hands fall
  // well below `replacementBaseline` and get surgically shipped!
  const replacementBaseline = 3.6;
  let score = shippedCount * replacementBaseline;

  const keptHasPurity = kept.some((c) => isZalPurityCard(c));
  const idCounts = new Map<string, number>();

  let turnOneSetupCount = 0;
  let earlyBlockerOrWallCount = 0;
  let fastAttackerCount = 0;
  let highCurvePayoffCount = 0;
  let engineCount = 0;

  // Faction combo-pair trackers
  let hasKgLv1 = false;
  let hasKgLv2 = false;
  let hasKgLv3 = false;
  let hasKgLv4 = false;
  let hasEarlyWall = false;

  let ghA1A2EngineCount = 0;
  let ghA3A4ClunkerCount = 0;

  let buryEnablerCount = 0;
  let reanimateTargetCount = 0;
  let reanimatorSpellOrEngineCount = 0;

  let sorcEarlyFrontOrDeconCount = 0;
  let sorcMpOrDrawEngineCount = 0;
  let sorcReactiveHeavySpellCount = 0;

  let arenaCrowdEnablerCount = 0;
  let arenaHighBombCount = 0;

  for (let i = 0; i < kept.length; i++) {
    const c = kept[i];
    const base = c.originalFace ?? c;
    const prevCopies = idCounts.get(base.id) ?? 0;
    idCounts.set(base.id, prevCopies + 1);

    if (c.faceState === 'VOID') {
      if (keptHasPurity) {
        // Purity (Hand) restores L1 Void cards on Turn-1 Start into playable L0 cards, or 2/2 tokens!
        score += 5.9;
        turnOneSetupCount += 1;
      } else {
        score += isPurityShell ? -6.5 : 0.8;
      }
      continue;
    }

    const parsed = parseCardCost(c, declared);
    const costEst = estimateMultiResourceCost(c, declared);
    const eff = (c.effects ?? '').toLowerCase();
    const prior = lookupCardPrior(genome, c);

    // 1. Duplicate Clump Penalty: NEVER keep 2nd/3rd copies of Unique cards!
    if (isUniqueCard(c) && prevCopies >= 1) {
      score -= 14.0;
      continue;
    }
    // Mild duplicate tax on 3rd copy of any non-token card, or 2nd copy of >= 4-cost cards
    if (prevCopies >= 2) {
      score -= 2.4;
    } else if (
      prevCopies === 1 &&
      (costEst >= 3.8 || (parsed.kingdomLv ?? 0) >= 4 || isHighCurveFinisherCard(c, declared, p.loyalty))
    ) {
      score -= 6.5;
    }

    if (isZalPurityCard(c) && prevCopies === 0) {
      score += isPurityShell ? 32.0 : 12.0;
      turnOneSetupCount += 1;
      continue;
    }

    if (cardHasInstantSelfLossRisk(c, genome) && w.altarLossAvoidance > 0) {
      score -= 9.0;
      continue;
    }

    const isHighPayoff =
      gameplan.highCurveBombIds.has(base.id) || isHighCurveFinisherCard(c, declared, p.loyalty);
    const isT1Enabler = gameplan.turnOneEnablerIds.has(base.id);

    let cardVal =
      !isHighPayoff &&
      !isCantPlayFromHandCard(c) &&
      (parsed.kingdomLv !== null ? parsed.kingdomLv <= 4 : costEst <= 3.6)
        ? 3.85
        : 2.4;
    if (prior?.mulliganPriority) {
      cardVal += prior.mulliganPriority * 0.9;
    } else if (prior?.boardEngineBonus && prior.boardEngineBonus > 0) {
      cardVal += Math.min(3.5, prior.boardEngineBonus * 0.65);
    }

    if (isT1Enabler && !isHighPayoff) {
      turnOneSetupCount += 1;
      cardVal += w.mulliganCurveWeight * 0.85;
    } else if (
      !isHighPayoff &&
      costEst <= 2.3 &&
      !isCantPlayFromHandCard(c) &&
      (parsed.kingdomLv === null || parsed.kingdomLv <= 2)
    ) {
      turnOneSetupCount += 1;
      cardVal += w.mulliganCurveWeight * 0.65;
    }

    if (isHighPayoff) {
      highCurvePayoffCount += 1;
      if (gameplan.archetype === 'SWARM_COMBO_RUSH') {
        cardVal -= 5.5;
      } else {
        // 1st high-curve payoff is evaluated via package support below; base alone sits slightly under replacement
        cardVal += 1.2;
      }
    }

    // Early defensive wall / blocker tracking (including LR0 A1 0/6 Rotting Refuse via GHR01 Husk!)
    const isLr0AbsorbWall = isLr0OneAbsorbDefensiveWall(c, declared);
    const isCheapPlay =
      !isCantPlayFromHandCard(c) &&
      (isLr0AbsorbWall || (parsed.kingdomLv !== null ? parsed.kingdomLv <= 2 : costEst <= 2.4));
    if (isCheapPlay && (isMinionCard(c) || isBuildingCard(c))) {
      if ((c.hp ?? 0) >= 3 && (c.region === 'Front' || c.region === 'Any')) {
        hasEarlyWall = true;
        earlyBlockerOrWallCount += 1;
        if (isLr0AbsorbWall) cardVal = Math.max(cardVal, 4.4);
      } else if ((c.hp ?? 0) >= 2 && c.region !== 'Back') {
        earlyBlockerOrWallCount += 1;
      }
      if ((c.atk ?? 0) >= 1 && c.region !== 'Back') {
        fastAttackerCount += 1;
      }
    }

    // Kingdom level-curve tracking (Even Kingdom LV2 + LV4 + wall!)
    if (parsed.kingdomLv !== null) {
      if (parsed.kingdomLv <= 1) hasKgLv1 = true;
      else if (parsed.kingdomLv === 2) hasKgLv2 = true;
      else if (parsed.kingdomLv === 3) hasKgLv3 = true;
      else if (parsed.kingdomLv === 4) {
        hasKgLv4 = true;
        if (gameplan.isEvenKingdomRamp || kgL >= 3) {
          // LV4 bridge (`Stone Wall`, `Knight`, `Sapper`) is a core Turn-2/3 play in Even Kingdom, NOT deadHigh!
          cardVal += 2.6;
        } else {
          cardVal -= 2.2;
        }
      } else if (parsed.kingdomLv === 5 || parsed.kingdomLv === 6) {
        // Keep 1st copy of LV6 `Keep` / `Noble` or End-phase level fodder in Kingdom L3+
        cardVal +=
          (prior?.boardEngineBonus ?? 0) >= 3.5 && prevCopies === 0
            ? 2.4
            : kgL >= 3 && prevCopies === 0
              ? 1.35
              : -2.0;
      } else if (parsed.kingdomLv >= 7) {
        // 1st LV7+ bomb in Kingdom L3+ doubles as ramp finisher, Firestorm (Hand), and End-discard LV fodder!
        cardVal += kgL >= 3 && prevCopies === 0 ? 0.25 : -2.6;
      }
    }

    // Gene Hunters (`2-3` Starter builds): A1/A2 engines ARE Turn-1 playable via GHR01 Husks!
    if (ghL >= 1 && (parsed.geneAbsorb > 0 || hasCardGeneEffects(c))) {
      if (isGhLateFinisherOrSelfWipeCard(c, parsed.geneAbsorb)) {
        ghA3A4ClunkerCount += 1;
        cardVal -= 2.0;
      } else if (
        parsed.geneAbsorb <= 2 &&
        (hasCardGeneEffects(c) || isPrimaryOnFieldEngine(c, genome) || (c.hp ?? 0) >= 5)
      ) {
        ghA1A2EngineCount += 1;
        turnOneSetupCount += 1;
        cardVal += 4.2;
      }
    }

    // Reanimators / Zomblight `[Bury enabler + Reanimate target]` tracking
    if (isBuryOrDiscardEnablerCard(c, declared)) {
      buryEnablerCount += 1;
      cardVal += 3.2;
    }
    if (isCantPlayFromHandCard(c) || (raL >= 1 && c.hasLiving && costEst >= 2.5)) {
      reanimateTargetCount += 1;
      cardVal += raL >= 1 ? 2.2 : -3.5;
    } else if (raL >= 1 && c.hasLiving) {
      buryEnablerCount += 1;
      cardVal += 3.4;
    }
    if (eff.includes('reanimate') || (eff.includes('from your discard') && eff.includes('play'))) {
      reanimatorSpellOrEngineCount += 1;
      cardVal += 3.0;
    }

    // Sorcerers `[early Front/Deconstructor + MP/Draw engine]` vs 5-reactive-spell brick
    if (srL >= 2) {
      if (
        (isMinionCard(c) && parsed.sorcererMp <= 2 && c.region !== 'Back') ||
        eff.includes('would damage a building')
      ) {
        sorcEarlyFrontOrDeconCount += 1;
        cardVal += 3.0;
      }
      if (
        isOneShotSelfObliterateDrawSpell(c) ||
        isBoardDrainDrawTwoSpell(c) ||
        eff.includes('reserve') ||
        eff.includes('draw 2')
      ) {
        sorcMpOrDrawEngineCount += 1;
        cardVal += 3.8;
      } else if (
        isSpellCard(c) &&
        (parsed.sorcererMp >= 2 || analyzeSorcererMpNeeds(c).fixedMinDrain >= 3 || isCardRepliable(c))
      ) {
        sorcReactiveHeavySpellCount += 1;
      }
    }

    // Arena Ramp `[Crowd/Sideline enablers + <= 1 6C-12B payoff]`:
    // Remember Arena [L1+] (`GS Draw 1 & Sideline 1` + `D Sideline 1`) turns extra hand cards directly into permanent Crowd Members!
    if (arL >= 2) {
      const arenaTotal = parsed.arenaCheers + parsed.arenaBoos + parsed.arenaEitherCheerOrBoo;
      if (isArenaCrowdEnablerCard(c, declared)) {
        arenaCrowdEnablerCount += 1;
        cardVal += 3.4;
      } else if (arenaTotal >= 4 && arenaTotal <= 7 && prevCopies === 0) {
        cardVal = Math.max(cardVal, 4.1);
      } else if (arenaTotal >= 8) {
        arenaHighBombCount += 1;
      }
    }

    // Generic repeatable value engine count
    if (
      eff.includes('draw') ||
      eff.includes('material') ||
      eff.includes('initialize') ||
      eff.includes('crowd member') ||
      eff.includes('herald') ||
      isPrimaryOnFieldEngine(c, genome)
    ) {
      engineCount += 1;
      cardVal += w.mulliganEngineWeight * 0.32;
    }

    if (mcL >= 2 && (eff.includes('initialize') || eff.includes('as a drone'))) {
      cardVal += 2.6;
    }

    // Matchup posture adjustments on single cards
    if (matchup.posture === 'SLOW_VS_FAST') {
      if (cardHasPlayerHealingText(c) || hasEarlyWall || eff.includes('deal 1') || eff.includes('deal 2')) {
        cardVal += 2.2;
      }
    }

    score += cardVal;
  }

  // 2. Role Quota & High-Curve Clump Penalties across the whole kept package
  const hasKingdomDoubleLevelSetup =
    kgL >= 2 && (hasKgLv2 || hasKgLv4 || hasEarlyWall);
  if (turnOneSetupCount >= 1 || hasKingdomDoubleLevelSetup) {
    score += 7.5 + Math.min(2, Math.max(0, turnOneSetupCount - 1)) * 1.8;
  } else if (kept.length >= 4) {
    // Scale missing-Turn-1-setup penalty by the deck's actual Turn-1 card density so low-1-drop
    // ramp decks never chase nonexistent 1-drops!
    const t1DensityScale = Math.min(1.0, gameplan.turnOneDeckCopies / 14);
    score -= 10.5 * t1DensityScale;
  }

  // Cap high-curve late-game payoffs at <= 1 across all archetypes!
  if (highCurvePayoffCount >= 2) {
    score -= (highCurvePayoffCount - 1) * 14.5;
  }

  // Arena [L1+] mulligan restraint: extra cards convert directly into Crowd Members via GS/D Sideline
  if (arL >= 1 && shippedCount > 2) {
    score -= (shippedCount - 2) * 1.15;
  }

  // 3. Combo-Pair Synergy Bonuses & Unsupported-Clunker Penalties
  // 3a. Even Kingdom: LV2 + LV4 + early L0/L1 wall guarantees smooth LV1 -> LV3 -> LV5 -> LV7 double-level ramp
  if (kgL >= 2) {
    if (hasKgLv2 && hasKgLv4) {
      score += 7.5;
      if (hasEarlyWall || hasKgLv1) score += 4.0;
    } else if (hasEarlyWall && hasKgLv4) {
      score += 6.0;
    } else if (hasKgLv1 && hasKgLv2) {
      score += 6.0;
    } else if (hasKgLv2 && hasKgLv3) {
      score += 5.0;
    }
    if (highCurvePayoffCount === 1 && (hasKgLv2 || hasKgLv1 || hasKgLv4 || hasEarlyWall)) {
      score += 2.5;
    } else if (highCurvePayoffCount >= 1 && !hasKgLv2 && !hasKgLv1 && !hasKgLv4) {
      score -= 6.5;
    }
  }

  // 3b. Gene Hunters (including 2-Starter builds): keep A1/A2 engines (GHR01 Husks unlock them T1!),
  //     pitch A3/A4 (`Ultimate Lifeform`) unless already holding an A1/A2 engine (`Slimalgae`/`Queen Beever`)!
  if (ghL >= 2) {
    if (ghA1A2EngineCount >= 1) {
      score += 5.5;
      if (ghA3A4ClunkerCount === 1 && ghA1A2EngineCount >= 1 && kept.length >= 4) {
        score += 3.2;
      }
    }
    if (ghA3A4ClunkerCount >= 1 && ghA1A2EngineCount === 0) {
      score -= ghA3A4ClunkerCount * 9.0;
    }
  }

  // 3c. Reanimators / Graveyard Recursion: keep `[Bury/Living enabler + Reanimate target/spell]` together!
  if (gameplan.hasGraveyardCombo || raL >= 2) {
    if (buryEnablerCount >= 1 && (reanimateTargetCount >= 1 || reanimatorSpellOrEngineCount >= 1)) {
      score += 7.5;
    }
    if (reanimateTargetCount >= 2 && buryEnablerCount === 0) {
      score -= (reanimateTargetCount - 1) * 7.5 + 4.0;
    } else if (reanimateTargetCount === 1 && buryEnablerCount === 0 && raL < 2) {
      // Without RA L2 GS auto-discard or a Bury enabler, a cantPlayFromHand card is stranded
      score -= 6.5;
    }
  }

  // 3d. Sorcerers Spells: `[Early Front/Deconstructor + MP/Draw engine]`; never keep 4+ reactive spells with 0 fuel/board!
  if (srL >= 2) {
    if (sorcEarlyFrontOrDeconCount >= 1 && sorcMpOrDrawEngineCount >= 1) {
      score += 7.0;
    }
    if (sorcReactiveHeavySpellCount >= 3 && sorcMpOrDrawEngineCount === 0 && sorcEarlyFrontOrDeconCount === 0) {
      score -= sorcReactiveHeavySpellCount * 4.5;
    } else if (sorcReactiveHeavySpellCount >= 2 && sorcMpOrDrawEngineCount === 0) {
      score -= (sorcReactiveHeavySpellCount - 1) * 5.0;
    }
  }

  // 3e. Arena Ramp: keep `<= 1` `8C+/8B+/12B` bomb (`Fan Favorite` / `Desperation Dinosaur`) when Crowd enablers are kept!
  if (arL >= 2) {
    if (arenaCrowdEnablerCount >= 2) {
      score += 5.5;
      if (arenaHighBombCount === 1) {
        score += 5.5;
      }
    } else if (arenaCrowdEnablerCount === 1 && arenaHighBombCount === 1) {
      // Arena L1+ GS Sideline draws + sidelines 1 before Turn 1, so 1 Crowd enabler + 1 bomb is playable!
      score += 2.5;
    } else if (arenaHighBombCount >= 1 && arenaCrowdEnablerCount === 0) {
      score -= arenaHighBombCount * 8.0;
    }
  }

  // 4. Matchup Beatdown vs Control package posture
  if (matchup.posture === 'SLOW_VS_FAST') {
    score += Math.min(earlyBlockerOrWallCount, 2) * 3.5;
  } else if (
    gameplan.archetype === 'SWARM_COMBO_RUSH' ||
    matchup.selfProfile.archetype === 'BLITZ_AGRO'
  ) {
    score += Math.min(fastAttackerCount, 3) * 3.2 - highCurvePayoffCount * 4.0;
  } else if (matchup.posture === 'SLOW_VS_SLOW') {
    score += Math.min(engineCount, 3) * 2.2;
  }

  return score;
}

/**
 * Evaluates all `2^N` (`N <= 8`) keep/ship subsets of an opening hand (when full partial mulligan
 * freedom is available) or scores the provided `SUBMIT_MULLIGAN` actions, selecting the optimal
 * 7-card strategic package!
 */
export function choosePackageMulligan(
  state: MatchState,
  legalActions: MatchAction[],
  actor: PlayerId,
  rng: () => number,
  genome: BotGenome,
  matchup: MatchupContext,
  gameplan: DeckGameplanProfile
): MatchAction {
  const p = state.players[actor];
  const hand = p.hand;
  const n = hand.length;

  // Check whether `legalActions` is the standard Game Start mulligan call (includes both keep-all and ship-all)
  const hasKeepAll = legalActions.some(
    (a) => a.type === 'SUBMIT_MULLIGAN' && a.handIndices.length === 0
  );
  const hasShipAll = legalActions.some(
    (a) => a.type === 'SUBMIT_MULLIGAN' && a.handIndices.length === n
  );

  if (n > 0 && n <= 8 && hasKeepAll && hasShipAll) {
    const totalMasks = 1 << n;
    let bestMask = 0; // bit = 1 means SHIP this index
    let bestScore = -Infinity;

    for (let mask = 0; mask < totalMasks; mask++) {
      const kept: CardDefinition[] = [];
      let shippedCount = 0;
      for (let i = 0; i < n; i++) {
        if ((mask & (1 << i)) !== 0) {
          shippedCount += 1;
        } else {
          kept.push(hand[i]);
        }
      }
      const pkgScore =
        scoreMulliganKeepPackage(state, actor, kept, shippedCount, genome, matchup, gameplan) +
        (rng() - 0.5) * 0.02 -
        shippedCount * 0.08;
      if (pkgScore > bestScore) {
        bestScore = pkgScore;
        bestMask = mask;
      }
    }

    const shipIndices: number[] = [];
    for (let i = 0; i < n; i++) {
      if ((bestMask & (1 << i)) !== 0) {
        shipIndices.push(i);
      }
    }
    return {
      type: 'SUBMIT_MULLIGAN',
      player: actor,
      handIndices: shipIndices,
    };
  }

  let bestAction = legalActions[0];
  let bestScore = -Infinity;
  for (const action of legalActions) {
    if (action.type !== 'SUBMIT_MULLIGAN') continue;
    const shipSet = new Set(action.handIndices);
    const kept = hand.filter((_, idx) => !shipSet.has(idx));
    const sc =
      scoreMulliganKeepPackage(state, actor, kept, shipSet.size, genome, matchup, gameplan) +
      (rng() - 0.5) * 0.02;
    if (sc > bestScore) {
      bestScore = sc;
      bestAction = action;
    }
  }
  return bestAction;
}

/* ============================================================================
 * SKILLS 2 & 3 — STRATEGIC POSTURE ("WHO'S THE BEATDOWN?"), TWO-TURN REACH,
 *                NEXT-TURN LETHAL HORIZON, & DESPERATION OUT-DIGGING
 * ========================================================================== */

function collectPlayerBoardCards(state: MatchState, controller: PlayerId): BoardCardInstance[] {
  const out: BoardCardInstance[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    for (let i = 0; i < bp.frontSlots.length; i++) {
      const b = bp.frontSlots[i];
      if (b && b.controller === controller) out.push(b);
    }
    for (let i = 0; i < bp.backSlots.length; i++) {
      const b = bp.backSlots[i];
      if (b && b.controller === controller) out.push(b);
    }
  }
  return out;
}

/**
 * Estimates guaranteed unblocked combat + visible on-board repeatable ping damage that `opp`
 * threatens against `actor` on `opp`'s upcoming turn (100% public board/resource information).
 */
export function computeOpponentProjectedNextTurnLethal(
  state: MatchState,
  actor: PlayerId
): number {
  const opp = otherPlayer(actor);
  const p = state.players[actor];
  const oppP = state.players[opp];

  let combatDamage = 0;
  const oppAttackLocked =
    p.preventBattleDamageUntilStart ||
    (oppP.cannotAttackUntilStartOf !== null &&
      !(state.activePlayer === actor && oppP.cannotAttackUntilStartOf === opp)) ||
    (oppP.cannotAttackTargetPlayerUntilStartOf?.blockedTargetPlayer === actor &&
      oppP.cannotAttackTargetPlayerUntilStartOf.expiresOnStartOf === actor);

  // Note: If `Stall` (`cannotAttackTargetPlayerUntilStartOf`) was played by `actor` this turn,
  // `expiresOnStartOf === actor` (expires at `actor`'s NEXT Start phase), so it blocks `opp`'s entire upcoming turn!
  const stallBlocksUpcomingOppTurn =
    oppP.cannotAttackTargetPlayerUntilStartOf?.blockedTargetPlayer === actor ||
    p.preventBattleDamageUntilStart;

  if (!stallBlocksUpcomingOppTurn && !oppAttackLocked) {
    // Collect active Front blockers controlled by `actor` that will still be on the board next turn
    const blockerHps: number[] = [];
    for (let i = 0; i < p.frontSlots.length; i++) {
      const b = p.frontSlots[i];
      if (!b || b.controller !== actor || isBoardCardInactive(b)) continue;
      const hp = getEffectiveBoardHp(b) ?? 0;
      if (hp <= 0) continue;
      if (getEffectiveHooksForInstance(b).some((h) => h.doesNotBlockFront)) continue;
      // Exclude 1-DUR blockers if we are already at End phase and their DUR is about to hit 0
      blockerHps.push(hp);
    }
    blockerHps.sort((a, b) => b - a);

    // Collect opponent's active Front attackers (they unexhaust at the start of `opp`'s turn unless frozen!)
    const oppFrontAtks: number[] = [];
    let maxOppBackChroniteAtk = 0;
    const oppHasChronitePastAttack = hasFactionAccess(oppP, 'Chronites', 2, undefined, state);

    for (const b of [...oppP.frontSlots, ...oppP.backSlots]) {
      if (!b || b.controller !== opp || isBoardCardInactive(b)) continue;
      const frozenAcrossOppStart =
        b.exhausted &&
        state.activePlayer === actor &&
        (b.lockedUntilStartOfPlayer === actor || b.lockedUntilEndOfPlayer != null);
      if (frozenAcrossOppStart) continue;
      // A card at DUR === 1 on `opp`'s side will tick to 0 at `opp`'s Start phase (unless Chronite flipping)
      if (
        state.activePlayer === actor &&
        b.currentDur === 1 &&
        !cardHasFaction(b.card, 'Chronites')
      ) {
        continue;
      }
      const atk = getEffectiveBoardAtk(state, opp, b) ?? 0;
      if (atk <= 0) continue;
      if (b.row === 'front') {
        oppFrontAtks.push(atk);
      } else if (oppHasChronitePastAttack && isMinionCard(b.card) && atk > maxOppBackChroniteAtk) {
        maxOppBackChroniteAtk = atk;
      }
    }

    oppFrontAtks.sort((a, b) => a - b); // Spend smallest sufficient attackers to clear blockers, largest hit face!
    const usedAttacker = new Array<boolean>(oppFrontAtks.length).fill(false);
    let allBlockersCleared = true;

    for (let bi = 0; bi < blockerHps.length; bi++) {
      let remHp = blockerHps[bi];
      // Try single attacker with smallest ATK >= remHp first
      let singleIdx = -1;
      for (let ai = 0; ai < oppFrontAtks.length; ai++) {
        if (!usedAttacker[ai] && oppFrontAtks[ai] >= remHp) {
          singleIdx = ai;
          break;
        }
      }
      if (singleIdx !== -1) {
        usedAttacker[singleIdx] = true;
        remHp = 0;
      } else {
        // Otherwise gang up smallest available attackers until remHp <= 0
        for (let ai = 0; ai < oppFrontAtks.length && remHp > 0; ai++) {
          if (!usedAttacker[ai]) {
            usedAttacker[ai] = true;
            remHp -= oppFrontAtks[ai];
          }
        }
      }
      if (remHp > 0) {
        allBlockersCleared = false;
        break;
      }
    }

    if (allBlockersCleared) {
      for (let ai = 0; ai < oppFrontAtks.length; ai++) {
        if (!usedAttacker[ai]) {
          combatDamage += oppFrontAtks[ai];
        }
      }
      if (maxOppBackChroniteAtk > 0) {
        combatDamage += maxOppBackChroniteAtk;
      }
    }
  }

  // Visible repeatable non-combat player pings controlled by `opp`
  let visiblePingDamage = 0;
  const oppDeclared = getDeclaredFactionCount(oppP);
  const oppStoredPower = getStoredMachinePowerInState(state, opp);

  for (const b of [...oppP.frontSlots, ...oppP.backSlots]) {
    if (!b || b.controller !== opp || isBoardCardInactive(b) || b.effectsDisabled) continue;
    if (
      state.activePlayer === actor &&
      b.currentDur === 1 &&
      !cardHasFaction(b.card, 'Chronites')
    ) {
      continue;
    }
    const effC = b.copiedEffectCard ?? b.card;
    const eff = (effC.effects ?? '').toLowerCase();
    if (isZalMonumentCard(effC) && oppP.hand.length >= 1) {
      visiblePingDamage += 1;
    } else if (isZalWatchtowerCard(effC)) {
      const wtBurn = Math.max(0, 2 - oppDeclared);
      // Only guaranteed face burn when `actor` has 0 HP targets or Watchtower hits any target
      if (wtBurn > 0 && [...p.frontSlots, ...p.backSlots].every((x) => !x || (getEffectiveBoardHp(x) ?? 0) <= 0)) {
        visiblePingDamage += wtBurn;
      }
    } else if (eff.includes('deal 2 damage to any target') && eff.includes('discharge')) {
      if (oppStoredPower + 4 >= 2) visiblePingDamage += 2;
    } else if (eff.includes('deal 1 damage to an opponent') || eff.includes('deal 1 damage to each opponent')) {
      visiblePingDamage += 1;
    } else if (cardHasFaction(effC, 'Kingdom') && (parseKingdomLevelCost(effC.cost) ?? 0) >= 9) {
      visiblePingDamage += 3;
    }
  }

  return combatDamage + visiblePingDamage;
}

/**
 * Checks whether `actor` currently holds an affordable `Reply`-speed combat fog / heal / debuff
 * that prevents opponent's next-turn combat lethal during opponent's turn.
 */
export function hasAffordableReplyLethalBreaker(
  state: MatchState,
  actor: PlayerId
): boolean {
  const p = state.players[actor];
  if (p.preventBattleDamageUntilStart) return true;

  const handMp = getHandMpCardsCount(p);
  const safeBat = Math.max(0, getManaBatteryReserveHp(p) - 1);

  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard || c.faceState === 'VOID') continue;
    // Enshroud `(Hand): OB1 -> Prevent battle damage until next Start (Re)`: needs >= 1 other card in hand!
    if (isHandBattleDamageFogCard(c) && p.hand.length >= 2) {
      return true;
    }
    // Reply-speed player healing in hand (e.g. Regenerate `(Hand)` or Combat-playable heal)
    if (
      cardHasPlayerHealingText(c) &&
      (isCardRepliable(c) || isCardCombatPlayable(c) || (c.effects ?? '').toLowerCase().includes('(hand)'))
    ) {
      const parsed = parseCardCost(c, getDeclaredFactionCount(p));
      if (parsed.sorcererMp <= handMp + safeBat && (parsed.kingdomLv === null || parsed.kingdomLv <= p.resources.kingdomLv)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Estimates our own guaranteed 2-turn burn + unblocked/overkill combat reach against `opp`
 * (`TWO_TURN_LETHAL_SETUP` pivot detector).
 */
export function computeOwnTwoTurnReach(state: MatchState, actor: PlayerId): number {
  const opp = otherPlayer(actor);
  const p = state.players[actor];
  const oppP = state.players[opp];
  const declared = getDeclaredFactionCount(p);

  let oppBlockerCount = 0;
  let oppBlockerHpSum = 0;
  for (let i = 0; i < oppP.frontSlots.length; i++) {
    const b = oppP.frontSlots[i];
    if (!b || isBoardCardInactive(b)) continue;
    const hp = getEffectiveBoardHp(b) ?? 0;
    if (hp <= 0) continue;
    if (getEffectiveHooksForInstance(b).some((h) => h.doesNotBlockFront)) continue;
    oppBlockerCount += 1;
    oppBlockerHpSum += hp;
  }

  let readyThisTurnAtk = 0;
  let nextTurnSurvivingAtk = 0;
  let maxBackChroniteAtk = 0;
  const hasChronitePast = hasFactionAccess(p, 'Chronites', 2, undefined, state);
  const canFightThisTurn =
    state.activePlayer === actor &&
    (state.phase === 'S' ||
      state.phase === 'D' ||
      state.phase === 'G' ||
      state.phase === 'C' ||
      (state.phase === 'R' && p.extraCombatPhasesQueued > 0));

  let repeatableBoardPingPerTurn = 0;

  for (const b of collectPlayerBoardCards(state, actor)) {
    if (isBoardCardInactive(b)) continue;
    const atk = getEffectiveBoardAtk(state, actor, b) ?? 0;
    if (b.row === 'front' && atk > 0) {
      if (canFightThisTurn && !b.exhausted && !b.customFlags?.lockedAttackThisTurn) {
        readyThisTurnAtk += atk;
      }
      if (b.currentDur === null || b.currentDur >= 2 || cardHasFaction(b.card, 'Chronites')) {
        nextTurnSurvivingAtk += atk;
      }
    } else if (b.row === 'back' && hasChronitePast && isMinionCard(b.card) && atk > maxBackChroniteAtk) {
      maxBackChroniteAtk = atk;
    }

    if (!b.effectsDisabled) {
      const effC = b.copiedEffectCard ?? b.card;
      const eff = (effC.effects ?? '').toLowerCase();
      if (isZalMonumentCard(effC)) {
        repeatableBoardPingPerTurn += 1;
      } else if (eff.includes('deal 2 damage to any target') && eff.includes('discharge')) {
        repeatableBoardPingPerTurn += 2;
      } else if (isSpellTriggerPrismEngine(effC)) {
        const cheapSpells = p.hand.filter((hc) => !hc.isMpCard && isSpellCard(hc)).length;
        if (cheapSpells > 0) repeatableBoardPingPerTurn += Math.min(2, cheapSpells);
      } else if (eff.includes('deal 1 damage to any target') || eff.includes('deal 1 damage to an opponent')) {
        repeatableBoardPingPerTurn += 1;
      } else if (cardHasFaction(effC, 'Kingdom') && (parseKingdomLevelCost(effC.cost) ?? 0) >= 9) {
        repeatableBoardPingPerTurn += 3;
      }
    }
  }

  let thisTurnUnblocked = 0;
  if (!oppP.preventBattleDamageUntilStart && canFightThisTurn) {
    if (oppBlockerCount === 0) {
      thisTurnUnblocked = readyThisTurnAtk + maxBackChroniteAtk;
    } else if (readyThisTurnAtk > oppBlockerHpSum) {
      thisTurnUnblocked = Math.max(0, readyThisTurnAtk - oppBlockerHpSum);
    }
  }

  const nextTurnUnblocked =
    oppBlockerCount === 0
      ? nextTurnSurvivingAtk + maxBackChroniteAtk
      : Math.max(0, nextTurnSurvivingAtk - oppBlockerHpSum);

  // Affordable direct-player burn spells currently in our own hand
  let handDirectBurn = 0;
  const availPower = getTotalAvailableMachinePower(p);
  const availMp = getHandMpCardsCount(p) + Math.max(0, getManaBatteryReserveHp(p) - 1);
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard || c.faceState === 'VOID') continue;
    if (!cardHasPingText(c)) continue;
    const parsed = parseCardCost(c, declared);
    if (
      (parsed.kingdomLv === null || parsed.kingdomLv <= p.resources.kingdomLv) &&
      parsed.sorcererMp <= availMp &&
      parsed.machinePower <= availPower &&
      parsed.machineMaterial <= p.resources.machineMaterial
    ) {
      const m = (c.effects ?? '').match(/deal\s+(\d+)\s+damage/i);
      if (m) {
        handDirectBurn += Math.min(4, parseInt(m[1], 10));
      }
    }
  }

  return thisTurnUnblocked + Math.floor(nextTurnUnblocked * 0.75) + repeatableBoardPingPerTurn * 2 + handDirectBurn;
}

/**
 * Infers opponent's fundamental turn clock and live engine threat using STRICTLY PUBLIC info.
 */
export function inferOpponentClock(state: MatchState, oppId: PlayerId): OpponentClockAssessment {
  const oppP = state.players[oppId];
  const oppProfile = inferOpponentProfile(state, oppId);

  // Map public speedScore (0.5..9.8) onto estimated turn clock (9.0..4.0)
  let estimatedClockTurns = 9.0 - oppProfile.speedScore * 0.52;

  const kgL = oppP.loyalty.Kingdom ?? 0;
  const srL = oppP.loyalty.Sorcerers ?? 0;
  const arL = oppP.loyalty.Arena ?? 0;
  const mcL = oppP.loyalty.Machines ?? 0;

  let activeEngineCount = 0;
  let crowdCount = 0;
  for (const b of collectPlayerBoardCards(state, oppId)) {
    if (isBoardCardInactive(b)) continue;
    if (isCrowdMember(b)) {
      crowdCount += 1;
      continue;
    }
    if (!b.effectsDisabled && (isHighPriorityInitializeEngine(b) || isPrimaryOnFieldEngine(b.card))) {
      activeEngineCount += 1;
    }
  }

  const hasBoardSweepThreatSoon =
    (kgL >= 3 && oppP.resources.kingdomLv >= 6) ||
    (srL >= 3 && oppP.discard.filter((c) => c.isMpCard).length + oppP.hand.length >= 5) ||
    (arL >= 3 && crowdCount >= 4) ||
    (mcL >= 3 && oppP.resources.machineMaterial >= 4);

  if (hasBoardSweepThreatSoon) {
    estimatedClockTurns = Math.min(estimatedClockTurns, state.turnNumber + 1.5);
  }

  const projectedNextTurnLethal = computeOpponentProjectedNextTurnLethal(state, otherPlayer(oppId));

  return {
    estimatedClockTurns,
    projectedNextTurnLethal,
    hasBoardSweepThreatSoon,
    activeEngineCount,
  };
}

/**
 * Skill 2 — Dynamic Strategic Posture ("Who's the Beatdown?"):
 * Compares our `DeckGameplanProfile` clock & win con against `inferOpponentClock` and live 2-turn reach.
 */
export function computeStrategicPosture(
  state: MatchState,
  actor: PlayerId,
  gameplan: DeckGameplanProfile
): StrategicPosture {
  const opp = otherPlayer(actor);
  const p = state.players[actor];
  const oppP = state.players[opp];
  const oppClock = inferOpponentClock(state, opp);
  const twoTurnReach = computeOwnTwoTurnReach(state, actor);

  if (
    twoTurnReach > 0 &&
    oppP.life <= twoTurnReach &&
    p.life > oppClock.projectedNextTurnLethal
  ) {
    return {
      mode: 'TWO_TURN_LETHAL_SETUP',
      ownClockTurns: gameplan.estimatedClockTurns,
      oppClockTurns: oppClock.estimatedClockTurns,
      twoTurnReach,
      oppProjectedNextTurnLethal: oppClock.projectedNextTurnLethal,
      oppActiveEngineCount: oppClock.activeEngineCount,
    };
  }

  let mode: StrategicPostureMode = 'BALANCED';
  if (
    gameplan.archetype === 'ATTRITION_PRISON_CONTROL' ||
    gameplan.estimatedClockTurns >= oppClock.estimatedClockTurns + 1.15 ||
    (gameplan.archetype === 'RAMP_INEVITABILITY_SCALE' && oppClock.estimatedClockTurns <= 5.2)
  ) {
    mode = 'CONTROL_INEVITABILITY';
  } else if (
    gameplan.archetype === 'SWARM_COMBO_RUSH' ||
    gameplan.archetype === 'BURN_ARTILLERY_TEMPO' ||
    gameplan.estimatedClockTurns <= oppClock.estimatedClockTurns - 1.15
  ) {
    mode = 'BEATDOWN';
  }

  return {
    mode,
    ownClockTurns: gameplan.estimatedClockTurns,
    oppClockTurns: oppClock.estimatedClockTurns,
    twoTurnReach,
    oppProjectedNextTurnLethal: oppClock.projectedNextTurnLethal,
    oppActiveEngineCount: oppClock.activeEngineCount,
  };
}

function isCardPotentialLethalOut(
  card: CardDefinition,
  state: MatchState,
  actor: PlayerId
): boolean {
  if (card.isMpCard || card.faceState === 'VOID') return false;
  const p = state.players[actor];
  const oppP = state.players[otherPlayer(actor)];
  const declared = getDeclaredFactionCount(p);
  const parsed = parseCardCost(card, declared);

  // Check if non-drawn hard gates make the card impossible to use this turn even if drawn
  if (
    parsed.kingdomLv !== null &&
    parsed.kingdomLv > p.resources.kingdomLv + (p.activePayDiscount?.amount ?? 0)
  ) {
    // Exception: Firestorm `(Hand): Pay 1 / Pay 2` board wipe works below LV9!
    const effCheck = (card.effects ?? '').toLowerCase();
    if (!(parsed.kingdomLv >= 9 && effCheck.includes('(hand)'))) {
      return false;
    }
  }
  if (parsed.machineMaterial > p.resources.machineMaterial) return false;

  const eff = (card.effects ?? '').toLowerCase();
  if (isHandBattleDamageFogCard(card) || isZalStallCard(card) || cardHasPlayerHealingText(card)) {
    return true;
  }
  if (
    eff.includes('destroy') ||
    eff.includes('obliterate') ||
    eff.includes('exhaust') ||
    eff.includes('banish') ||
    eff.includes('sideline') ||
    eff.includes('deal ') ||
    eff.includes('prevent')
  ) {
    return true;
  }
  // Cheap Front chump-blocker out when we have an open Front slot!
  if (
    (isMinionCard(card) || isBuildingCard(card)) &&
    (card.hp ?? 0) >= 1 &&
    (card.region === 'Front' || card.region === 'Any') &&
    countOpenBoardSlotsForRow(state, actor, 'front') > 0 &&
    estimateMultiResourceCost(card, declared) <= 2.2
  ) {
    return true;
  }
  if (oppP.life <= 3 && cardHasPingText(card)) {
    return true;
  }
  return false;
}

/**
 * Skill 3 — Desperation Detector & Unordered Deck-Multiset Out Probability:
 * Inspects `p.deck` STRICTLY as an unordered multiset (`for (const c of p.deck)` — never peeking
 * at `p.deck[0]` or deck order!) to see if digging via Draw/Loot/Tutor can find a live survival out!
 */
export function detectDesperationAndScoreOuts(
  state: MatchState,
  actor: PlayerId
): DesperationAssessment {
  const p = state.players[actor];
  const opp = otherPlayer(actor);
  const oppProjectedNextTurnLethal = computeOpponentProjectedNextTurnLethal(state, actor);
  const hasReplyLethalBreaker = hasAffordableReplyLethalBreaker(state, actor);

  const isLethalThreatened =
    !hasReplyLethalBreaker && oppProjectedNextTurnLethal >= p.life;

  // Also check severe unanswered board deficit
  const ownUnits = collectPlayerBoardCards(state, actor).filter(
    (b) => !isBoardCardInactive(b) && !isCrowdMember(b)
  );
  const oppUnits = collectPlayerBoardCards(state, opp).filter(
    (b) => !isBoardCardInactive(b) && !isCrowdMember(b)
  );
  const ownStatSum = ownUnits.reduce(
    (acc, b) => acc + (getEffectiveBoardAtk(state, actor, b) ?? 0) + (getEffectiveBoardHp(b) ?? 0),
    0
  );
  const oppStatSum = oppUnits.reduce(
    (acc, b) => acc + (getEffectiveBoardAtk(state, opp, b) ?? 0) + (getEffectiveBoardHp(b) ?? 0),
    0
  );
  const isSevereDeficit = p.life <= 5 && oppStatSum - ownStatSum >= 12 && ownUnits.length === 0;
  const isDesperate = isLethalThreatened || isSevereDeficit;

  if (!isDesperate) {
    return {
      isDesperate: false,
      isLethalThreatened: false,
      oppProjectedNextTurnLethal,
      hasReplyLethalBreaker,
      handHasDirectAnswer: true,
      liveOutsInDeck: 0,
      deckOutDrawProbability: 0,
    };
  }

  // Does current hand ALREADY hold a playable answer?
  const availPower = getTotalAvailableMachinePower(p);
  const availMp = getHandMpCardsCount(p) + Math.max(0, getManaBatteryReserveHp(p) - 1);
  let handHasDirectAnswer = hasReplyLethalBreaker;
  if (!handHasDirectAnswer) {
    for (let i = 0; i < p.hand.length; i++) {
      const c = p.hand[i];
      if (c.isMpCard || c.faceState === 'VOID') continue;
      if (!isCardPotentialLethalOut(c, state, actor)) continue;
      const effCost = getEffectivePlayCost(state, p, c);
      if (
        (effCost.kingdomLv === null || effCost.kingdomLv <= p.resources.kingdomLv) &&
        effCost.sorcererMp <= availMp &&
        effCost.machinePower <= availPower &&
        effCost.arenaCheers <= p.resources.arenaCheers &&
        effCost.arenaBoos <= p.resources.arenaBoos
      ) {
        handHasDirectAnswer = true;
        break;
      }
    }
  }

  // Fair unordered multiset scan over `p.deck` (zero index/top-card order peeking!)
  let liveOutsInDeck = 0;
  for (const deckCard of p.deck) {
    if (isCardPotentialLethalOut(deckCard, state, actor)) {
      liveOutsInDeck += 1;
    }
  }
  const deckOutDrawProbability =
    p.deck.length > 0 ? liveOutsInDeck / p.deck.length : 0;

  return {
    isDesperate,
    isLethalThreatened,
    oppProjectedNextTurnLethal,
    hasReplyLethalBreaker,
    handHasDirectAnswer,
    liveOutsInDeck,
    deckOutDrawProbability,
  };
}

/**
 * True when `action` draws, loots, or searches/tutors from `actor`'s deck.
 */
export function isDrawLootOrTutorAction(
  state: MatchState,
  actor: PlayerId,
  action: MatchAction,
  cardCatalog?: Map<string, CardDefinition>
): boolean {
  const p = state.players[actor];
  if (p.deck.length === 0) return false;

  if (action.type === 'ACTIVATE_FACTION_RULE') {
    return (
      action.ruleId === 'SORCERERS_GR_DISCARD_3MP_DRAW_1' ||
      action.ruleId === 'MACHINES_D_RECYCLE'
    );
  }

  if (action.type === 'PLAY_FROM_HAND') {
    const raw = p.hand[action.handIndex];
    if (!raw || raw.isMpCard || action.asPurityToken) return false;
    const card =
      action.playFutureSide && raw.linkedCardId && cardCatalog?.has(raw.linkedCardId)
        ? cardCatalog.get(raw.linkedCardId)!
        : raw;
    const eff = (card.effects ?? '').toLowerCase();
    return (
      eff.includes('(play): draw') ||
      eff.includes('(play): search your deck') ||
      eff.includes('reveal the top') ||
      (eff.includes('(play):') && eff.includes('draw '))
    );
  }

  if (action.type === 'ACTIVATE_BOARD_ABILITY') {
    const found = findBoardInstance(state, action.instanceId);
    if (!found) return false;
    const effCard = found.instance.copiedEffectCard ?? found.instance.card;
    const script = getCardScript(effCard);
    const ab = script?.abilities?.find((a) => a.abilityId === action.abilityId);
    const labelLow = (ab?.label ?? effCard.effects ?? '').toLowerCase();
    return (
      labelLow.includes('draw ') ||
      labelLow.includes('search your deck') ||
      labelLow.includes('herald')
    );
  }

  return false;
}

/* ============================================================================
 * SKILL 4 — WHOLE-TURN SEQUENCING PLANNER (`scoreWholeTurnSequencing`)
 * ========================================================================== */

function isCardPlayableRightNow(
  state: MatchState,
  actor: PlayerId,
  handIndex: number
): boolean {
  const p = state.players[actor];
  const card = p.hand[handIndex];
  if (!card || card.isMpCard || card.faceState === 'VOID' || isCantPlayFromHandCard(card)) {
    return false;
  }
  const minHand = parseMinimumHandSizeToPlay(card);
  if (minHand !== null && p.hand.length < minHand) {
    return false;
  }
  if (
    card.faction === 'Reanimators' &&
    p.reanimatorHandPlaysThisTurn >= 2 + Math.floor(p.discard.length / 8)
  ) {
    return false;
  }
  const reqLoyalty = card.l0Override ? 0 : (card.loyaltyLevel ?? 0);
  if (
    card.faction !== 'Zal' &&
    reqLoyalty > 0 &&
    !hasFactionAccess(p, card.faction, reqLoyalty, undefined, state)
  ) {
    return false;
  }
  const effCost = getEffectivePlayCost(state, p, card);
  if (effCost.kingdomLv !== null && effCost.kingdomLv > p.resources.kingdomLv) return false;
  if (effCost.machineMaterial > p.resources.machineMaterial) return false;
  if (effCost.machinePower > getTotalAvailableMachinePower(p)) return false;
  const availMp = getHandMpCardsCount(p) + Math.max(0, getManaBatteryReserveHp(p) - 1);
  if (effCost.sorcererMp > availMp) return false;
  if (effCost.arenaCheers > p.resources.arenaCheers) return false;
  if (effCost.arenaBoos > p.resources.arenaBoos) return false;
  if (
    effCost.arenaCheers + effCost.arenaBoos + effCost.arenaEitherCheerOrBoo >
    p.resources.arenaCheers + p.resources.arenaBoos
  ) {
    return false;
  }
  const otherCards = p.hand.length - 1;
  const handCardsNeeded =
    Math.max(0, effCost.chroniteCn - p.chroniteSetAsideCards.length - p.resources.chroniteCn) +
    (effCost.zalTax ?? 0) +
    effCost.extraDiscard +
    effCost.sorcererObliterate +
    effCost.reanimatorBury;
  if (handCardsNeeded > otherCards) return false;

  const canFront =
    (card.region === 'Front' || card.region === 'Any' || card.region === 'Future') &&
    countOpenBoardSlotsForRow(state, actor, 'front') > 0;
  const canBack =
    (card.region === 'Back' || card.region === 'Any' || card.region === 'Past') &&
    countOpenBoardSlotsForRow(state, actor, 'back') > 0;
  return canFront || canBack;
}

/**
 * Skill 4 — Pre-score whole-turn sequencing adjustments:
 * 1. Positive-EV draw / tutor BEFORE irreversible discard / MP / Husk / last-slot commitments.
 * 2. Triggered engines (`Keep`, `Chronite Prism`, `Beverage Distributor`, `Gene Converter`) BEFORE consumers.
 * 3. Intra-turn currency/slot reservation for affordable turn-defining bombs in hand.
 */
export function scoreWholeTurnSequencing(
  state: MatchState,
  actor: PlayerId,
  action: MatchAction,
  genome: BotGenome,
  gameplan: DeckGameplanProfile,
  winPlan?: DeckWinPlan,
  cardCatalog?: Map<string, CardDefinition>
): number {
  if (state.stage !== 'ACTIVE' || state.activePlayer !== actor || state.replyChain.active || state.pendingPrompt) {
    return 0;
  }
  if (state.phase !== 'G' && state.phase !== 'R') return 0;

  const p = state.players[actor];
  let delta = 0;

  // Check if a free/clean positive-EV draw or tutor play is currently available in hand or on board
  const safeDeckForDraw =
    p.deck.length >= 3 && !(p.discard.length >= 8 && p.deck.length <= 2);
  let hasCleanDrawAvailableNow = false;
  if (safeDeckForDraw) {
    for (let i = 0; i < p.hand.length; i++) {
      const hc = p.hand[i];
      if (!hc || hc.isMpCard || hc.faceState === 'VOID') continue;
      const eff = (hc.effects ?? '').toLowerCase();
      if (
        (eff.includes('(play): draw') || eff.includes('(play): search your deck')) &&
        !eff.includes('discard') &&
        isCardPlayableRightNow(state, actor, i)
      ) {
        hasCleanDrawAvailableNow = true;
        break;
      }
    }
  }

  // 0. Minimum-Hand-Size Gate (`"while in a hand with X or fewer cards, this card can't be played"`,
  //    e.g. `Master Animator` requiring `hand.length >= 6`):
  //    MUST play it FIRST before any non-draw play / conversion shrinks `hand.length < minHand`!
  let waitingMinHandThreshold: number | null = null;
  let waitingMinHandIdx = -1;
  for (let i = 0; i < p.hand.length; i++) {
    const hc = p.hand[i];
    if (!hc || hc.isMpCard || hc.faceState === 'VOID') continue;
    const mh = parseMinimumHandSizeToPlay(hc);
    if (mh !== null && p.hand.length >= mh && isCardPlayableRightNow(state, actor, i)) {
      if (waitingMinHandThreshold === null || mh > waitingMinHandThreshold) {
        waitingMinHandThreshold = mh;
        waitingMinHandIdx = i;
      }
    }
  }
  if (waitingMinHandThreshold !== null) {
    if (action.type === 'PLAY_FROM_HAND' && action.handIndex === waitingMinHandIdx) {
      delta += p.hand.length <= waitingMinHandThreshold + 1 ? 42 : 34;
    } else if (!isDrawLootOrTutorAction(state, actor, action, cardCatalog)) {
      if (action.type === 'PLAY_FROM_HAND') {
        const cOther = p.hand[action.handIndex];
        const effOther = cOther ? getEffectivePlayCost(state, p, cOther) : null;
        const handDrop =
          1 +
          (action.attachMpHandIndices?.length ?? 0) +
          (effOther
            ? effOther.reanimatorBury +
              effOther.sorcererObliterate +
              (effOther.zalTax ?? 0) +
              effOther.extraDiscard
            : 0);
        if (p.hand.length - handDrop < waitingMinHandThreshold) {
          delta -= 32;
        }
      } else if (
        action.type === 'CONVERT_HAND_CARD_TO_MP' ||
        (action.type === 'ACTIVATE_FACTION_RULE' && action.ruleId === 'GENE_GR_HAND_TO_HUSK')
      ) {
        if (p.hand.length - 1 < waitingMinHandThreshold) {
          delta -= 28;
        }
      }
    }
  }

  // 1. Information & Draw First
  if (safeDeckForDraw && isDrawLootOrTutorAction(state, actor, action, cardCatalog)) {
    // Only boost non-destructive draw/tutors (Monument G-loot already has its own strict fodder gate)
    if (action.type === 'PLAY_FROM_HAND') {
      const c = p.hand[action.handIndex];
      const cEff = (c?.effects ?? '').toLowerCase();
      if (!cEff.includes('destroy this card') && !cEff.includes('obliterate')) {
        delta += 14;
      }
    } else if (action.type === 'ACTIVATE_BOARD_ABILITY') {
      const found = findBoardInstance(state, action.instanceId);
      const effC = found?.instance.copiedEffectCard ?? found?.instance.card;
      if (effC && !isZalMonumentCard(effC)) {
        delta += 12;
      }
    }
  } else if (hasCleanDrawAvailableNow) {
    if (
      action.type === 'CONVERT_HAND_CARD_TO_MP' ||
      (action.type === 'ACTIVATE_FACTION_RULE' && action.ruleId === 'GENE_GR_HAND_TO_HUSK')
    ) {
      delta -= 14;
    }
  }

  if (action.type !== 'PLAY_FROM_HAND') return delta;

  const card = p.hand[action.handIndex];
  if (!card || card.isMpCard) return delta;
  const baseId = (card.originalFace ?? card).id;

  // 2. Triggered Engines (`Keep`, `Chronite Prism`, `Beverage Distributor`) BEFORE their trigger consumers!
  let playableKeepInHand = false;
  let playablePrismInHand = false;
  let playableDistributorInHand = false;

  for (let i = 0; i < p.hand.length; i++) {
    if (i === action.handIndex) continue;
    const hc = p.hand[i];
    if (!hc || hc.isMpCard || hc.faceState === 'VOID') continue;
    if (!isCardPlayableRightNow(state, actor, i)) continue;
    if (isTextlessBuffKeepEngine(hc)) playableKeepInHand = true;
    if (isSpellTriggerPrismEngine(hc)) playablePrismInHand = true;
    if (isTiredTribalDistributorEngine(hc)) playableDistributorInHand = true;
  }

  const hasTextlessConsumerInHand = p.hand.some(
    (hc, i) => i !== action.handIndex && !hc.isMpCard && (isTextlessMinion(hc) || hc.faceState === 'VOID')
  );
  const hasSpellConsumerInHand = p.hand.some(
    (hc, i) => i !== action.handIndex && !hc.isMpCard && isSpellCard(hc)
  );
  const hasTiredConsumerInHand = p.hand.some(
    (hc, i) => i !== action.handIndex && !hc.isMpCard && isTiredNamedMinion(hc)
  );

  if (isTextlessBuffKeepEngine(card) && hasTextlessConsumerInHand) {
    delta += 24;
  } else if (playableKeepInHand && (isTextlessMinion(card) || Boolean(action.asPurityToken))) {
    delta -= 22;
  }

  if (isSpellTriggerPrismEngine(card) && hasSpellConsumerInHand) {
    delta += 22;
  } else if (playablePrismInHand && isSpellCard(card) && !isOneShotCostDiscountTokenSpell(card)) {
    delta -= 18;
  }

  if (isTiredTribalDistributorEngine(card) && hasTiredConsumerInHand) {
    delta += 22;
  } else if (playableDistributorInHand && isTiredNamedMinion(card)) {
    delta -= 18;
  }

  // 3. Intra-Turn Currency & Slot Reservation for an Affordable Turn-Defining Bomb in Hand!
  const isCurrentBombOrEngine =
    Boolean(winPlan?.winConCardIds.has(baseId)) ||
    gameplan.highCurveBombIds.has(baseId) ||
    gameplan.triggeredMultiplierEngineIds.has(baseId) ||
    isPrimaryOnFieldEngine(card, genome) ||
    isDrawLootOrTutorAction(state, actor, action, cardCatalog);

  if (!isCurrentBombOrEngine) {
    const myCost = getEffectivePlayCost(state, p, card);
    const openRowSlots = countOpenBoardSlotsForRow(state, actor, action.row);
    for (let i = 0; i < p.hand.length; i++) {
      if (i === action.handIndex) continue;
      const hc = p.hand[i];
      if (!hc || hc.isMpCard || hc.faceState === 'VOID') continue;
      const hBaseId = (hc.originalFace ?? hc).id;
      const isWaitingBomb =
        Boolean(winPlan?.winConCardIds.has(hBaseId)) ||
        gameplan.highCurveBombIds.has(hBaseId) ||
        (lookupCardPrior(genome, hc)?.boardEngineBonus ?? 0) >= 3.8;
      if (!isWaitingBomb || isZalChimeraCard(hc)) continue;
      if (!isCardPlayableRightNow(state, actor, i)) continue;

      const bombCost = getEffectivePlayCost(state, p, hc);
      const starvesCheers =
        myCost.arenaCheers + myCost.arenaEitherCheerOrBoo > 0 &&
        bombCost.arenaCheers > 0 &&
        p.resources.arenaCheers - (myCost.arenaCheers + myCost.arenaEitherCheerOrBoo) < bombCost.arenaCheers;
      const starvesBoos =
        myCost.arenaBoos + myCost.arenaEitherCheerOrBoo > 0 &&
        bombCost.arenaBoos > 0 &&
        p.resources.arenaBoos - (myCost.arenaBoos + myCost.arenaEitherCheerOrBoo) < bombCost.arenaBoos;
      const starvesPower =
        myCost.machinePower > 0 &&
        bombCost.machinePower >= 4 &&
        getTotalAvailableMachinePower(p) - myCost.machinePower < bombCost.machinePower;
      const starvesOnlySlot =
        openRowSlots === 1 &&
        ((action.row === 'front' && hc.region === 'Front') ||
          (action.row === 'back' && hc.region === 'Back'));

      if (starvesCheers || starvesBoos || starvesPower || starvesOnlySlot) {
        delta -= 20;
        break;
      }
    }
  }

  return delta;
}

/**
 * Rollout-level verification of Skill 4 sequencing (rewards playing triggered engines before consumers
 * and penalizes filler plays that strand an affordable in-hand bomb).
 */
export function scoreWholeTurnRolloutDelta(
  fromState: MatchState,
  act: MatchAction,
  toState: MatchState,
  actor: PlayerId,
  genome: BotGenome,
  gameplan: DeckGameplanProfile,
  winPlan?: DeckWinPlan
): number {
  if (
    fromState.stage !== 'ACTIVE' ||
    fromState.activePlayer !== actor ||
    (fromState.phase !== 'G' && fromState.phase !== 'R') ||
    toState.stage === 'GAME_OVER' ||
    act.type !== 'PLAY_FROM_HAND'
  ) {
    return 0;
  }

  const fromP = fromState.players[actor];
  const card = fromP.hand[act.handIndex];
  if (!card || card.isMpCard) return 0;

  let delta = 0;

  // Penalize plays that drop `hand.length` below a previously-playable minimum-hand-size gated card (`Master Animator`)!
  for (let i = 0; i < fromP.hand.length; i++) {
    if (i === act.handIndex) continue;
    const hc = fromP.hand[i];
    if (!hc || hc.isMpCard || hc.faceState === 'VOID') continue;
    const mh = parseMinimumHandSizeToPlay(hc);
    if (mh !== null && fromP.hand.length >= mh && isCardPlayableRightNow(fromState, actor, i)) {
      const hBaseId = (hc.originalFace ?? hc).id;
      const stillInHand = toState.players[actor].hand.some(
        (tc) => !tc.isMpCard && (tc.originalFace ?? tc).id === hBaseId
      );
      if (stillInHand && toState.players[actor].hand.length < mh) {
        delta -= 10.5;
        break;
      }
    }
  }

  // Penalize playing a consumer BEFORE an already-affordable triggered engine in hand!
  for (let i = 0; i < fromP.hand.length; i++) {
    if (i === act.handIndex) continue;
    const hc = fromP.hand[i];
    if (!hc || hc.isMpCard || hc.faceState === 'VOID') continue;
    if (!isCardPlayableRightNow(fromState, actor, i)) continue;

    if (isTextlessBuffKeepEngine(hc) && (isTextlessMinion(card) || Boolean(act.asPurityToken))) {
      delta -= 4.8;
    } else if (isSpellTriggerPrismEngine(hc) && isSpellCard(card) && !isOneShotCostDiscountTokenSpell(card)) {
      delta -= 4.2;
    } else if (isTiredTribalDistributorEngine(hc) && isTiredNamedMinion(card)) {
      delta -= 4.2;
    }
  }

  // Penalize filler plays that strand a previously-affordable high-curve bomb in hand!
  const myBaseId = (card.originalFace ?? card).id;
  const isFiller =
    !winPlan?.winConCardIds.has(myBaseId) &&
    !gameplan.highCurveBombIds.has(myBaseId) &&
    !gameplan.triggeredMultiplierEngineIds.has(myBaseId) &&
    !isPrimaryOnFieldEngine(card, genome) &&
    !isZalChimeraCard(card);
  if (isFiller) {
    for (let i = 0; i < fromP.hand.length; i++) {
      if (i === act.handIndex) continue;
      const hc = fromP.hand[i];
      if (!hc || hc.isMpCard || hc.faceState === 'VOID' || isZalChimeraCard(hc)) continue;
      const hBaseId = (hc.originalFace ?? hc).id;
      const isBomb =
        Boolean(winPlan?.winConCardIds.has(hBaseId)) ||
        gameplan.highCurveBombIds.has(hBaseId);
      if (!isBomb || !isCardPlayableRightNow(fromState, actor, i)) continue;
      // Find matching card in `toState` hand
      const idxAfter = toState.players[actor].hand.findIndex(
        (tc) => !tc.isMpCard && (tc.originalFace ?? tc).id === hBaseId
      );
      if (idxAfter !== -1 && !isCardPlayableRightNow(toState, actor, idxAfter)) {
        delta -= 4.5;
        break;
      }
    }
  }

  return delta;
}

/* ============================================================================
 * SKILL 5 — MULTI-TURN RESOURCE CONSERVATION & SURVIVAL HOLDS
 * ========================================================================== */

/**
 * Computes how much `Stored Power` (`MCR01`) `actor` wants to keep banked across the turn
 * boundary so `storedPower + 4 (Start Generate)` unlocks a next-turn high-Power payoff in hand!
 */
export function computeDesiredBankedStoredPower(
  state: MatchState,
  actor: PlayerId
): number {
  const p = state.players[actor];
  if (!hasFactionAccess(p, 'Machines', 0, undefined, state)) return 0;

  let totalStoreCap = 0;
  for (const b of collectPlayerBoardCards(state, actor)) {
    if (!isBoardCardInactive(b)) {
      totalStoreCap += getStoreCapacityForInstance(b);
    }
  }
  const curStored = getStoredMachinePowerInState(state, actor);
  if (curStored <= 0 && totalStoreCap <= 0) return 0;

  const declared = getDeclaredFactionCount(p);
  const nextTurnMaterial = p.resources.machineMaterial + 1;
  let desiredBank = 0;

  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard || c.faceState === 'VOID') continue;
    const cost = parseCardCost(c, declared);
    if (cost.machinePower >= 5 && cost.machineMaterial <= nextTurnMaterial) {
      // Next turn Start generates +4P, so banking `cost.machinePower - 4` reaches it immediately!
      const needStored = Math.min(Math.max(curStored, totalStoreCap), Math.max(0, cost.machinePower - 4));
      if (needStored > desiredBank) {
        desiredBank = needStored;
      }
    }
  }

  return desiredBank;
}

/**
 * Checks whether `candidateCard` (at `candidateHandIndex`) is our ONLY `cardLv >= curLv` Kingdom
 * card needed to guarantee `+1 LV` via `KINGDOM_E_DISCARD_LEVEL` at `End` phase when `E (Auto)`
 * has NOT been armed yet this turn!
 */
export function isSoleKingdomEndPhaseLevelHoldCard(
  state: MatchState,
  actor: PlayerId,
  candidateCard: CardDefinition,
  candidateHandIndex: number,
  maxDeckKingdomLv = 8
): boolean {
  const p = state.players[actor];
  if ((p.loyalty.Kingdom ?? 0) < 1) return false;
  const curLv = p.resources.kingdomLv;
  if (curLv >= maxDeckKingdomLv) return false;
  if (p.kingdomLeveledThisTurn || p.playedMaxKingdomLvThisTurn >= curLv) return false;
  if (candidateCard.isMpCard || candidateCard.faction !== 'Kingdom') return false;
  const candLv = parseKingdomLevelCost(candidateCard.cost) ?? 0;
  if (candLv < curLv) return false;

  // If we are ALREADY inside the `KINGDOM_E_DISCARD_LEVEL` cost prompt itself, pitching it IS the goal!
  if (
    state.pendingPrompt?.kind === 'CHOOSE_COST_CARDS' &&
    state.pendingPrompt.continuation.kind === 'KINGDOM_E_DISCARD_LEVEL'
  ) {
    return false;
  }

  let eligibleCount = 0;
  for (let i = 0; i < p.hand.length; i++) {
    const hc = p.hand[i];
    if (!hc.isMpCard && hc.faction === 'Kingdom' && (parseKingdomLevelCost(hc.cost) ?? 0) >= curLv) {
      eligibleCount += 1;
    }
  }
  return eligibleCount === 1 && candidateHandIndex >= 0;
}

function isReplyInteractionHandCard(card: CardDefinition): boolean {
  if (card.isMpCard || card.faceState === 'VOID') return false;
  if (
    isHandBattleDamageFogCard(card) ||
    isSorcerersSilenceLockdownCard(card)
  ) {
    return true;
  }
  const eff = (card.effects ?? '').toLowerCase();
  return (
    eff.includes('(re)') &&
    (eff.includes('(hand)') || eff.includes('cancel') || eff.includes('destroy') || eff.includes('prevent'))
  );
}

/**
 * Skill 5 — Cost-prompt hold penalty when choosing which hand card to discard / obliterate / convert:
 * Protects:
 * 1. Sole `>= curLv` Kingdom card needed for `End`-phase `KINGDOM_E_DISCARD_LEVEL` (`KGR01`).
 * 2. Key `Reply`-speed interaction (`Enshroud (Hand)`, `Counter`, `Dispel`, `Lockdown`) when opponent threatens pressure.
 */
export function evaluateMultiTurnDiscardHoldPenalty(
  state: MatchState,
  actor: PlayerId,
  candidateCard: CardDefinition,
  candidateHandIndex: number,
  gameplan: DeckGameplanProfile
): number {
  let penalty = 0;
  const p = state.players[actor];
  const opp = otherPlayer(actor);

  if (
    isSoleKingdomEndPhaseLevelHoldCard(
      state,
      actor,
      candidateCard,
      candidateHandIndex,
      gameplan.maxKingdomLvInDeck
    )
  ) {
    penalty += 18.0;
  }

  if (isReplyInteractionHandCard(candidateCard)) {
    const oppLethal = computeOpponentProjectedNextTurnLethal(state, actor);
    const baseId = (candidateCard.originalFace ?? candidateCard).id;
    const copies = p.hand.filter(
      (hc) => !hc.isMpCard && (hc.originalFace ?? hc).id === baseId
    ).length;
    if (copies <= 1 && (oppLethal >= Math.max(2, p.life - 3) || state.players[opp].hand.length >= 2)) {
      penalty += oppLethal >= p.life ? 32.0 : 14.0;
    }
  }

  return penalty;
}

/**
 * Skill 5 — Rollout-level Multi-Turn Conservation & Self-Damage Lethal Guard:
 * 1. Self-Damage Lethal Guard: hard-penalizes voluntary self-damage (`Firestorm (Hand)` early self-hit,
 *    `Unwieldy Disciple`, `Embalmed King`, or destroying/sacrificing own `Jumpstart` `2 DMG`) when it
 *    drops `actor`'s HP into `oppProjectedNextTurnLethal`!
 * 2. Reply Fuel Hold: preserves the `1` spare hand card required by `Enshroud (Hand)` (`OB1`) or
 *    `Outlaw R (Exh)` (`Discard 1`) across `End` phase against incoming enemy pressure!
 * 3. Machines `Stored Power` Banking (`MCR01`): discourages draining banked `Stored Power` below
 *    next-turn `5P+` payoff threshold on low-impact non-lethal actions.
 * 4. Kingdom `E (Use)` `>= curLv` Hold: discourages pitching our sole `>= curLv` Kingdom card without leveling.
 */
export function evaluateMultiTurnRolloutDelta(
  fromState: MatchState,
  act: MatchAction,
  toState: MatchState,
  actor: PlayerId,
  gameplan: DeckGameplanProfile,
  posture: StrategicPosture
): number {
  if (toState.stage === 'GAME_OVER') return 0;

  const fromP = fromState.players[actor];
  const toP = toState.players[actor];
  const opp = otherPlayer(actor);
  let delta = 0;

  // 0. Arena Multi-Turn Crowd Float Hold:
  //    Never dip below `reservedFloatCrowds` on our own turn for a low-cost filler when floating locks in
  //    an 8C / 8B / 12B finisher next turn (and we are not facing immediate next-turn lethal)!
  if (
    fromState.activePlayer === actor &&
    (fromState.phase === 'G' || fromState.phase === 'R') &&
    hasFactionAccess(fromP, 'Arena', 0, undefined, fromState) &&
    posture.oppProjectedNextTurnLethal < fromP.life
  ) {
    const spendBefore = hasSpendableArenaTargetThisTurn(fromState, actor);
    if (
      spendBefore.reservedFloatCrowds > 0 &&
      !spendBefore.hasLiveHighBooBombNow &&
      !spendBefore.hasLiveHighCheerBombNow
    ) {
      const readyAfter = toP.backSlots.filter(
        (b) => b !== null && isCrowdMember(b) && !b.exhausted
      ).length;
      const castHighBomb =
        act.type === 'PLAY_FROM_HAND' &&
        (() => {
          const c = fromP.hand[act.handIndex];
          if (!c || c.isMpCard) return false;
          const pc = parseCardCost(c, getDeclaredFactionCount(fromP));
          const req = pc.arenaCheers + pc.arenaBoos + pc.arenaEitherCheerOrBoo;
          return req >= 6 || (req === 5 && isArenaSoloStageMinion(c));
        })();
      if (!castHighBomb && readyAfter < Math.min(spendBefore.readyCrowds, spendBefore.reservedFloatCrowds)) {
        delta -= 14.0;
      }
    }
  }

  // 0b. Arena Live >=6-Cost Bomb Currency Reservation:
  //     Never spend pooled Cheers/Boos on a lower-cost card (even a 2C tutor like Event Organizer!)
  //     when a >=6-cost bomb IS reachable this turn in `fromState` and becomes UNREACHABLE in `toState`!
  if (
    fromState.activePlayer === actor &&
    (fromState.phase === 'G' || fromState.phase === 'R') &&
    act.type === 'PLAY_FROM_HAND' &&
    hasFactionAccess(fromP, 'Arena', 0, undefined, fromState)
  ) {
    const playedCard = fromP.hand[act.handIndex];
    if (playedCard && !playedCard.isMpCard) {
      const decl = getDeclaredFactionCount(fromP);
      const pCost = parseCardCost(playedCard, decl);
      const pArenaReq = pCost.arenaCheers + pCost.arenaBoos + pCost.arenaEitherCheerOrBoo;
      const spendBefore = hasSpendableArenaTargetThisTurn(fromState, actor);
      if (pArenaReq > 0 && spendBefore.bestLiveBombReq >= 5 && pArenaReq < spendBefore.bestLiveBombReq) {
        const toBoard = collectPlayerBoardCards(toState, actor);
        const readyCrowdsAfter = toBoard.filter(
          (b) => isCrowdMember(b) && !b.exhausted
        ).length;
        const stillHasReachableHighBomb = toP.hand.some((hc) => {
          if (hc.isMpCard) return false;
          const hcCost = parseCardCost(hc, decl);
          if (
            hcCost.arenaCheers + hcCost.arenaBoos + hcCost.arenaEitherCheerOrBoo <
            spendBefore.bestLiveBombReq
          ) {
            return false;
          }
          return canReachArenaCostThisTurn(
            toState,
            toP,
            toBoard,
            readyCrowdsAfter,
            hcCost.arenaCheers,
            hcCost.arenaBoos,
            hcCost.arenaEitherCheerOrBoo
          );
        });
        if (!stillHasReachableHighBomb) {
          delta -= 16.0;
        }
      }
    }
  }

  // 1. Self-Damage Lethal Guard:
  //    If our own voluntary action dealt damage to ourselves and put us within opponent's next-turn lethal!
  if (toP.life < fromP.life && fromState.activePlayer === actor) {
    const oppLethalAfter = computeOpponentProjectedNextTurnLethal(toState, actor);
    if (toP.life <= oppLethalAfter && !hasAffordableReplyLethalBreaker(toState, actor)) {
      delta -= 45.0;
    } else if (toP.life <= oppLethalAfter + 1 && posture.mode === 'CONTROL_INEVITABILITY') {
      delta -= 12.0;
    }
  }

  // 2. Holding Reply-Speed Interaction + 1 Required Fuel Card (`Enshroud (Hand)` `OB1` / `Outlaw` `R Exh`):
  if (fromState.activePlayer === actor && !fromState.replyChain.active) {
    const hadEnshroudReady =
      fromP.hand.some((c) => isHandBattleDamageFogCard(c)) && fromP.hand.length >= 2;
    const stillHasEnshroud = toP.hand.some((c) => isHandBattleDamageFogCard(c));
    if (hadEnshroudReady && stillHasEnshroud && toP.hand.length < 2) {
      // Action spent our LAST spare hand card, stranding Enshroud (Hand) unable to pay OB1 on opponent's Combat!
      const oppLethalAfter = computeOpponentProjectedNextTurnLethal(toState, actor);
      if (oppLethalAfter >= toP.life) {
        delta -= 28.0;
      } else if (oppLethalAfter >= 3) {
        delta -= 9.5;
      }
    }

    const hasActiveOutlaw = [...toP.frontSlots, ...toP.backSlots].some(
      (b) =>
        b !== null &&
        b.controller === actor &&
        !b.exhausted &&
        !b.effectsDisabled &&
        !isBoardCardInactive(b) &&
        isZalOutlawCard(b.card)
    );
    const oppHasUnsuppressedL3L4 = NON_ZAL_FACTIONS.some(
      (f) =>
        (toState.players[opp].loyalty[f] ?? 0) >= 3 &&
        (toP.loyalty[f] ?? 0) < 3 &&
        !(toState.players[opp].suppressedFactionTiers ?? []).some((s) => s.faction === f)
    );
    if (hasActiveOutlaw && oppHasUnsuppressedL3L4 && fromP.hand.length >= 1 && toP.hand.length === 0) {
      delta -= 6.5;
    }
  }

  // 3. Machines Stored Power Threshold Banking (`MCR01`):
  if (
    fromState.activePlayer === actor &&
    (fromState.phase === 'G' || fromState.phase === 'R') &&
    act.type !== 'PLAY_FROM_HAND'
  ) {
    const desiredStored = computeDesiredBankedStoredPower(fromState, actor);
    if (desiredStored > 0) {
      const storedBefore = getStoredMachinePowerInState(fromState, actor);
      const storedAfter = getStoredMachinePowerInState(toState, actor);
      if (storedBefore >= desiredStored && storedAfter < desiredStored) {
        // Only penalize if the board ability didn't kill an enemy unit or push opponent into 1-turn lethal
        const oppUnitsBefore = collectPlayerBoardCards(fromState, opp).length;
        const oppUnitsAfter = collectPlayerBoardCards(toState, opp).length;
        if (oppUnitsAfter >= oppUnitsBefore && toState.players[opp].life > 2) {
          delta -= 5.5;
        }
      }
    }
  }

  // 4. Kingdom LV Progression Hold (`KGR01`):
  if (
    fromState.activePlayer === actor &&
    (fromP.loyalty.Kingdom ?? 0) >= 2 &&
    fromP.resources.kingdomLv < gameplan.maxKingdomLvInDeck &&
    !fromP.kingdomLeveledThisTurn &&
    !toP.kingdomLeveledThisTurn &&
    toP.playedMaxKingdomLvThisTurn < toP.resources.kingdomLv
  ) {
    const curLv = fromP.resources.kingdomLv;
    const hadEligibleBefore = fromP.hand.some(
      (c) => !c.isMpCard && c.faction === 'Kingdom' && (parseKingdomLevelCost(c.cost) ?? 0) >= curLv
    );
    const hasEligibleAfter = toP.hand.some(
      (c) => !c.isMpCard && c.faction === 'Kingdom' && (parseKingdomLevelCost(c.cost) ?? 0) >= curLv
    );
    if (hadEligibleBefore && !hasEligibleAfter) {
      // Action pitched our ONLY >= curLv Kingdom card without arming End-phase Auto level-up!
      delta -= 6.5;
    }
  }

  // Sanity use of `isActivePurityTokenGranter` import check not needed; keep clean
  void isActivePurityTokenGranter;

  return delta;
}
