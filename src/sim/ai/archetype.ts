import { getCardScript, getEffectiveHooksForInstance } from '../../engine/cards';
import {
  isBuildingCard,
  isMinionCard,
  parseCardCost,
  parseKingdomLevelCost,
} from '../../engine/factions';
import { isBoardCardInactive, otherPlayer } from '../../engine/reducer';
import type {
  CardDefinition,
  FactionId,
  LoyaltyAllocation,
  MatchState,
  NonZalFactionId,
  PlayerId,
} from '../../engine/types';
import type { DeckGameplanProfile, StrategicPosture } from './gameplan';

export type DeckArchetype = 'BLITZ_AGRO' | 'AGRO_MIDRANGE' | 'PING' | 'SCALER' | 'GIMMICK';

export type MatchupPosture = 'FAST_VS_SLOW' | 'SLOW_VS_FAST' | 'SLOW_VS_SLOW' | 'FAST_VS_FAST';

export type CrowdBuildStyle = 'BLITZ_LOW' | 'COMBO_HIGH' | 'NONE';

export type PrimaryWinPlan =
  | 'BOARD_TEMPO'
  | 'DRONE_SWARM'
  | 'DIRECT_BURN'
  | 'SCALING_PAYOFF'
  | 'MILL_LOCKOUT';

export interface DeckWinPlan {
  primaryWinPlan: PrimaryWinPlan;
  /** Key high-impact finishers / combo payoffs in this 40-card list */
  winConCardIds: ReadonlySet<string>;
  /** Key repeatable value / resource / draw / reanimate engines in this 40-card list */
  engineCardIds: ReadonlySet<string>;
  /** Cheap vanilla / Bury-only / redundant curve cards best spent as cost/discard fodder */
  fodderCardIds: ReadonlySet<string>;
}

export interface DeckProfile {
  archetype: DeckArchetype;
  /** 0 (slowest scaler/gimmick) to 10 (fastest blitz agro) */
  speedScore: number;
  hasPingThreat: boolean;
  hasPlayerHealing: boolean;
  lowCostRatio: number;
  avgMinionAtk: number;
  crowdBuildStyle: CrowdBuildStyle;
}

export interface MatchupContext {
  selfProfile: DeckProfile;
  oppProfile: DeckProfile;
  posture: MatchupPosture;
  isFaster: boolean;
  /** Designer guideline danger HP threshold (6 empty Front, 2 plenty Front, +/- Ping/Heal) */
  dangerHpThreshold: number;
  /** Runtime win-condition & card-role map derived from actor's legal decklist */
  selfWinPlan?: DeckWinPlan;
  /** Dynamic 40-card macro gameplan & multi-turn clock profile */
  selfGameplan?: DeckGameplanProfile;
  /** Live strategic posture ("Who's the Beatdown?" / Two-Turn Lethal Setup) */
  strategicPosture?: StrategicPosture;
}

const NON_ZAL_FACTIONS: NonZalFactionId[] = [
  'Kingdom',
  'Sorcerers',
  'Machines',
  'Reanimators',
  'Arena',
  'Gene Hunters',
  'Chronites',
];

interface CardTextFlags {
  ping: boolean;
  heal: boolean;
  disrupt: boolean;
}

const cardTextFlagsCache = new Map<string, CardTextFlags>();
const quickCostCache = new Map<string, number>();

function getCardTextFlags(effects: string | undefined): CardTextFlags {
  const key = effects ?? '';
  const cached = cardTextFlagsCache.get(key);
  if (cached) return cached;
  const eff = key.toLowerCase();
  const ping =
    eff.length > 0 &&
    ((/deal\s+\d+\s+damage\s+to\s+(?:a|any)\s+target/i.test(eff) &&
      !/non-player\s+target/i.test(eff) &&
      !/may not be targeted unless/i.test(eff)) ||
      /damage\s+to\s+(?:all\s+players|each\s+player|an?\s+opposing\s+player|your\s+opponent|the\s+opponent|the\s+controller\s+of)/i.test(
        eff
      ));
  const heal =
    eff.length > 0 &&
    (/controller.*(?:gain|raise).*\d+\s*hp/i.test(eff) ||
      /raise.*controller.*hp/i.test(eff) ||
      /set your hp to\s*\d+/i.test(eff) ||
      /controller heals\s*\d+/i.test(eff) ||
      /\[gain\s+\d+\s+hp\]/i.test(eff) ||
      /heal a target\s+\d*\s*missing hp/i.test(eff) ||
      /heal a target\s+x/i.test(eff));
  const disrupt =
    eff.length > 0 &&
    (/(?:obliterate|discard|bury|take|put into your hand)[^.\n]*(?:player(?:'s|’s)|opponent(?:'s|’s))\s+(?:hand|deck|discard)/i.test(
      eff
    ) ||
      /obliterate a card in any discard|sent to[^.\n]*discard[^.\n]*obliterated|discards?[^.\n]*obliterated instead/i.test(
        eff
      ) ||
      /(?:opponent|opposing\s+player)\s+(?:must\s+)?(?:discard|bury|obliterate)/i.test(eff) ||
      /each\s+player\s+(?:discards|obliterates|buries)/i.test(eff) ||
      /opponents?\s+can(?:’|')?t\s+attack\s+you/i.test(eff));

  const flags = { ping, heal, disrupt };
  if (cardTextFlagsCache.size < 2048) {
    cardTextFlagsCache.set(key, flags);
  }
  return flags;
}

function quickCardCost(card: CardDefinition, declaredCount: number): number {
  const cacheKey = `${card.cost ?? ''}|${card.faction}|${declaredCount}`;
  const cached = quickCostCache.get(cacheKey);
  if (cached !== undefined) return cached;
  const parsed = parseCardCost(card, declaredCount);
  let total = 0;
  if (parsed.kingdomLv !== null) total += parsed.kingdomLv;
  total += parsed.machineMaterial * 0.6 + parsed.machinePower * 0.9;
  total += parsed.sorcererMp * 0.85;
  total += parsed.arenaCheers + parsed.arenaBoos + parsed.arenaEitherCheerOrBoo;
  total += parsed.chroniteCn * 1.1;
  total += parsed.reanimatorBury * 1.15;
  total += parsed.geneAbsorb * 1.35;
  if (parsed.zalTax !== null) total += parsed.zalTax * 1.1;
  if (quickCostCache.size < 2048) {
    quickCostCache.set(cacheKey, total);
  }
  return total;
}

export function cardHasPingText(card: CardDefinition): boolean {
  return getCardTextFlags(card.effects).ping;
}

export function cardHasPlayerHealingText(card: CardDefinition): boolean {
  return getCardTextFlags(card.effects).heal;
}

function cardHasHandDeckDisruptionText(card: CardDefinition): boolean {
  return getCardTextFlags(card.effects).disrupt;
}

function countDeclaredFactions(loyalty: Partial<Record<FactionId, number>>): number {
  let count = 0;
  for (let i = 0; i < NON_ZAL_FACTIONS.length; i++) {
    if ((loyalty[NON_ZAL_FACTIONS[i]] ?? 0) > 0) count += 1;
  }
  return count;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * Classifies a deck's macro archetype, tempo speed score (0..10), ping/healing profile,
 * and Arena crowd-building style from its card list + declared loyalty.
 */
export function classifyDeckProfile(
  cards: readonly CardDefinition[],
  loyalty: Partial<Record<FactionId, number>> | LoyaltyAllocation
): DeckProfile {
  const declaredCount = countDeclaredFactions(loyalty);
  const realCards = cards.filter((c) => !c.isMpCard && c.faceState !== 'VOID');
  const total = realCards.length;

  const kingdomL = loyalty.Kingdom ?? 0;
  const sorcL = loyalty.Sorcerers ?? 0;
  const machL = loyalty.Machines ?? 0;
  const reanL = loyalty.Reanimators ?? 0;
  const arenaL = loyalty.Arena ?? 0;
  const geneL = loyalty['Gene Hunters'] ?? 0;
  const chronL = loyalty.Chronites ?? 0;

  // Fallback pure-loyalty prior when no cards are provided
  if (total === 0) {
    return buildLoyaltyPriorProfile(loyalty, false);
  }

  let lowCostCount = 0;
  let minionCount = 0;
  let minionAtkSum = 0;
  let pingCount = 0;
  let healCount = 0;
  let disruptCount = 0;
  let zalCount = 0;
  let arenaCardCount = 0;

  for (let i = 0; i < total; i++) {
    const c = realCards[i];
    if (c.faction === 'Zal') zalCount += 1;
    if (c.faction === 'Arena') arenaCardCount += 1;

    const lv = c.faction === 'Kingdom' ? parseKingdomLevelCost(c.cost) : null;
    const costEst = quickCardCost(c, declaredCount);
    if (lv !== null) {
      if (lv <= 2) lowCostCount += 1;
    } else if (costEst <= 2.15) {
      lowCostCount += 1;
    }

    if (isMinionCard(c)) {
      minionCount += 1;
      minionAtkSum += c.atk ?? 0;
    }
    if (cardHasPingText(c)) pingCount += 1;
    if (cardHasPlayerHealingText(c)) healCount += 1;
    if (cardHasHandDeckDisruptionText(c)) disruptCount += 1;
  }

  const lowCostRatio = lowCostCount / total;
  const minionRatio = minionCount / total;
  const avgMinionAtk = minionCount > 0 ? minionAtkSum / minionCount : 0;
  const pingRatio = pingCount / total;
  const disruptRatio = disruptCount / total;
  const zalRatio = zalCount / total;

  // Compute macro speedScore (0..10)
  let speed = lowCostRatio * 4.2 + minionRatio * 3.0 + Math.min(avgMinionAtk, 3.5) * 0.7;

  // Loyalty pacing adjustments (macro tempo nature of each faction's L3-L4 economy)
  if (arenaL >= 3) speed += 1.25;
  else if (arenaL >= 1) speed += 0.6;

  if (kingdomL >= 1 && kingdomL <= 2) speed += 0.65; // cheap Kingdom body splash
  else if (kingdomL >= 4 && lowCostRatio < 0.5) speed -= 1.0; // Even Kingdom ramp

  if (chronL >= 2) speed += 0.55;

  if (sorcL >= 3) speed -= 2.3; // Sorcerers control/MP ramp
  if (machL >= 3) speed -= 1.4; // Machines Material/Power ramp
  if (reanL >= 3) speed -= 2.1; // Reanimators Bury/Discard engine setup
  if (geneL >= 3) speed -= 1.5; // Gene Hunters Absorb combo setup
  if (zalRatio >= 0.25) speed -= 1.1; // Zal control/gimmick shell

  // Extra push for extreme minion-dense low-curve builds
  if (minionRatio >= 0.75 && lowCostRatio >= 0.65 && arenaL >= 2) {
    speed += 0.8;
  }

  const speedScore = round2(clamp(speed, 0.5, 9.8));
  const hasPingThreat = pingCount >= 3 || pingRatio >= 0.08;
  const hasPlayerHealing = healCount >= 2 || healCount / total >= 0.06;

  // Classify macro archetype
  let archetype: DeckArchetype;
  if (
    (disruptCount >= 6 || disruptRatio >= 0.16) &&
    (minionRatio <= 0.45 || avgMinionAtk <= 1.25)
  ) {
    archetype = 'GIMMICK';
  } else if (speedScore >= 7.2 && minionRatio >= 0.65 && lowCostRatio >= 0.6) {
    archetype = 'BLITZ_AGRO';
  } else if (pingCount >= 6 || (pingRatio >= 0.15 && minionRatio <= 0.65)) {
    archetype = 'PING';
  } else if (speedScore >= 5.3 && minionRatio >= 0.5) {
    archetype = 'AGRO_MIDRANGE';
  } else {
    archetype = 'SCALER';
  }

  let crowdBuildStyle: CrowdBuildStyle = 'NONE';
  if (arenaL > 0 || arenaCardCount >= 4) {
    crowdBuildStyle =
      archetype === 'BLITZ_AGRO' || (speedScore >= 7.2 && lowCostRatio >= 0.65)
        ? 'BLITZ_LOW'
        : 'COMBO_HIGH';
  }

  return {
    archetype,
    speedScore,
    hasPingThreat,
    hasPlayerHealing,
    lowCostRatio: round2(lowCostRatio),
    avgMinionAtk: round2(avgMinionAtk),
    crowdBuildStyle,
  };
}

/**
 * Prior profile derived purely from public declared Loyalty + Zal flag when few opponent
 * cards have been revealed yet (e.g. Mulligan / Turn 1).
 */
function buildLoyaltyPriorProfile(
  loyalty: Partial<Record<FactionId, number>> | LoyaltyAllocation,
  usesZal: boolean
): DeckProfile {
  const kingdomL = loyalty.Kingdom ?? 0;
  const sorcL = loyalty.Sorcerers ?? 0;
  const machL = loyalty.Machines ?? 0;
  const reanL = loyalty.Reanimators ?? 0;
  const arenaL = loyalty.Arena ?? 0;
  const geneL = loyalty['Gene Hunters'] ?? 0;
  const chronL = loyalty.Chronites ?? 0;

  let speedScore = 4.5;
  let archetype: DeckArchetype = 'SCALER';
  let hasPingThreat = false;
  let hasPlayerHealing = false;
  let crowdBuildStyle: CrowdBuildStyle = arenaL > 0 ? 'COMBO_HIGH' : 'NONE';

  if (arenaL >= 3 && kingdomL >= 1) {
    speedScore = 8.2;
    archetype = 'BLITZ_AGRO';
    hasPingThreat = true;
    crowdBuildStyle = 'BLITZ_LOW';
  } else if (arenaL >= 3) {
    speedScore = 6.5;
    archetype = 'AGRO_MIDRANGE';
    hasPlayerHealing = true;
    crowdBuildStyle = 'COMBO_HIGH';
  } else if (chronL >= 2 && kingdomL >= 2) {
    speedScore = 6.4;
    archetype = 'PING';
    hasPingThreat = true;
  } else if (sorcL >= 3) {
    speedScore = usesZal ? 2.5 : 3.4;
    archetype = usesZal ? 'GIMMICK' : 'SCALER';
    hasPlayerHealing = !usesZal;
  } else if (machL >= 3) {
    speedScore = 3.5;
    archetype = 'SCALER';
    hasPingThreat = true; // Drone Cannon is ubiquitous in Machines
  } else if (reanL >= 3) {
    speedScore = 4.0;
    archetype = 'SCALER';
    hasPlayerHealing = true;
  } else if (geneL >= 3) {
    speedScore = 3.8;
    archetype = 'SCALER';
    hasPingThreat = usesZal;
  } else if (kingdomL >= 3) {
    speedScore = 4.4;
    archetype = 'SCALER';
    hasPingThreat = false;
  } else if (chronL >= 3) {
    speedScore = 5.6;
    archetype = 'AGRO_MIDRANGE';
    hasPingThreat = true;
  } else if (usesZal && countDeclaredFactions(loyalty) === 0) {
    // Pure 0-Loyalty Zal ("Full Zal") — 0 Tax control/engine core
    speedScore = 3.2;
    archetype = 'SCALER';
  }

  return {
    archetype,
    speedScore,
    hasPingThreat,
    hasPlayerHealing,
    lowCostRatio: speedScore >= 6.5 ? 0.65 : 0.4,
    avgMinionAtk: speedScore >= 6.5 ? 1.8 : 1.1,
    crowdBuildStyle,
  };
}

/**
 * Infers opponent's DeckProfile using STRICTLY PUBLIC information:
 * declared Loyalty, usesZal flag, visible board cards, Discard, Oblivion,
 * Removed From Game, and explicitly revealed cards in hand.
 * NEVER peeks at opponent's hidden deck or unrevealed hand!
 */
export function inferOpponentProfile(state: MatchState, opp: PlayerId): DeckProfile {
  const oppP = state.players[opp];
  const prior = buildLoyaltyPriorProfile(oppP.loyalty, oppP.usesZal);

  const visibleCards: CardDefinition[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    for (let i = 0; i < bp.frontSlots.length; i++) {
      const inst = bp.frontSlots[i];
      if (inst && inst.owner === opp && inst.card.faceState !== 'HUSK' && inst.card.faceState !== 'CROWD_MEMBER' && inst.card.faceState !== 'DRONE') {
        visibleCards.push(inst.card);
      }
    }
    for (let i = 0; i < bp.backSlots.length; i++) {
      const inst = bp.backSlots[i];
      if (inst && inst.owner === opp && inst.card.faceState !== 'HUSK' && inst.card.faceState !== 'CROWD_MEMBER' && inst.card.faceState !== 'DRONE') {
        visibleCards.push(inst.card);
      }
    }
  }
  for (let i = 0; i < oppP.discard.length; i++) {
    const c = oppP.discard[i];
    if (!c.isMpCard && c.faceState !== 'MP') visibleCards.push(c);
  }
  for (let i = 0; i < oppP.oblivion.length; i++) {
    const c = oppP.oblivion[i];
    if (!c.isMpCard && c.faceState !== 'MP') visibleCards.push(c);
  }
  for (let i = 0; i < oppP.removedFromGame.length; i++) {
    const c = oppP.removedFromGame[i];
    if (!c.isMpCard) visibleCards.push(c);
  }
  for (let i = 0; i < oppP.hand.length; i++) {
    const c = oppP.hand[i];
    if (c.revealedInHand && !c.isMpCard) visibleCards.push(c);
  }

  if (visibleCards.length < 4) {
    // Check immediate visible ping/heal tells even in the first 1-3 revealed cards
    let seenPing = prior.hasPingThreat;
    let seenHeal = prior.hasPlayerHealing;
    for (let i = 0; i < visibleCards.length; i++) {
      if (cardHasPingText(visibleCards[i])) seenPing = true;
      if (cardHasPlayerHealingText(visibleCards[i])) seenHeal = true;
    }
    return {
      ...prior,
      hasPingThreat: seenPing,
      hasPlayerHealing: seenHeal,
    };
  }

  const observed = classifyDeckProfile(visibleCards, oppP.loyalty);
  // Smoothly blend prior into observed profile as more public cards are revealed
  const alpha = clamp((visibleCards.length - 3) / 9, 0.25, 1.0);
  const blendedSpeed = round2(prior.speedScore * (1 - alpha) + observed.speedScore * alpha);

  return {
    archetype: alpha >= 0.55 ? observed.archetype : prior.archetype,
    speedScore: blendedSpeed,
    hasPingThreat: observed.hasPingThreat || (alpha < 0.6 && prior.hasPingThreat),
    hasPlayerHealing: observed.hasPlayerHealing || (alpha < 0.6 && prior.hasPlayerHealing),
    lowCostRatio: observed.lowCostRatio,
    avgMinionAtk: observed.avgMinionAtk,
    crowdBuildStyle: observed.crowdBuildStyle,
  };
}

const deckWinPlanCache = new Map<string, DeckWinPlan>();

function isUnplayableFromHandText(effLower: string): boolean {
  return (
    effLower.includes("can't be played while in a hand") ||
    effLower.includes('can’t be played while in a hand') ||
    effLower.includes('cannot be played while in a hand') ||
    effLower.includes('cannot be played from hand')
  );
}

/**
 * Runtime 40-card decklist introspection (cached by card-ID signature, zero hardcoded card IDs):
 * Identifies ANY deck's primary win plan, top finisher/win-con cards, repeatable setup engines,
 * and expendable cost/discard fodder so `hybridBot` protects win conditions in custom & CSV decks alike.
 */
export function analyzeDeckWinPlan(
  cards: readonly CardDefinition[],
  loyalty: Partial<Record<FactionId, number>> | LoyaltyAllocation,
  profile?: DeckProfile
): DeckWinPlan {
  const realCards = cards.filter((c) => !c.isMpCard && c.faceState !== 'VOID');
  if (realCards.length === 0) {
    return {
      primaryWinPlan: 'BOARD_TEMPO',
      winConCardIds: new Set<string>(),
      engineCardIds: new Set<string>(),
      fodderCardIds: new Set<string>(),
    };
  }

  const resolvedProfile = profile ?? classifyDeckProfile(realCards, loyalty);
  const declaredCount = countDeclaredFactions(loyalty);
  const countsById = new Map<string, number>();
  const uniqueById = new Map<string, CardDefinition>();
  let droneRefCards = 0;

  for (let i = 0; i < realCards.length; i++) {
    const base = realCards[i].originalFace ?? realCards[i];
    countsById.set(base.id, (countsById.get(base.id) ?? 0) + 1);
    if (!uniqueById.has(base.id)) {
      uniqueById.set(base.id, base);
    }
    if ((base.effects ?? '').toLowerCase().includes('drone')) {
      droneRefCards += 1;
    }
  }

  const cacheKey = `${resolvedProfile.archetype}|${declaredCount}|${Array.from(countsById.entries())
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([id, n]) => `${id}:${n}`)
    .join(',')}`;
  const cached = deckWinPlanCache.get(cacheKey);
  if (cached) return cached;

  let primaryWinPlan: PrimaryWinPlan;
  if (resolvedProfile.archetype === 'GIMMICK') {
    primaryWinPlan = 'MILL_LOCKOUT';
  } else if (
    ((loyalty.Machines ?? 0) >= 2 && droneRefCards >= Math.max(4, Math.floor(realCards.length * 0.18))) ||
    droneRefCards >= Math.max(6, Math.floor(realCards.length * 0.25))
  ) {
    primaryWinPlan = 'DRONE_SWARM';
  } else if (resolvedProfile.archetype === 'PING') {
    primaryWinPlan = 'DIRECT_BURN';
  } else if (
    resolvedProfile.archetype === 'BLITZ_AGRO' ||
    resolvedProfile.archetype === 'AGRO_MIDRANGE'
  ) {
    primaryWinPlan = 'BOARD_TEMPO';
  } else {
    primaryWinPlan = 'SCALING_PAYOFF';
  }

  const winConScored: Array<{ id: string; score: number }> = [];
  const engineIds = new Set<string>();
  const fodderIds = new Set<string>();

  for (const [id, card] of uniqueById.entries()) {
    const eff = (card.effects ?? '').toLowerCase();
    const costEst = quickCardCost(card, declaredCount);
    const statSum = (card.atk ?? 0) + (card.hp ?? 0);
    const script = getCardScript(card);
    const isRepeatable =
      Boolean(script?.phaseAuto) ||
      (script?.abilities?.length ?? 0) > 0 ||
      eff.includes('(use)') ||
      eff.includes('(exh)') ||
      eff.includes('auto:');
    const hasSelfLossRisk =
      eff.includes('lose the game when this card') && eff.includes('dur reaches 0');
    const cantPlayFromHand = isUnplayableFromHandText(eff);

    // 1. Expendable fodder: Bury-only Reanimate targets (great to discard/bury from hand!),
    //    or low-cost textless curve filler with >= 3 copies
    if (cantPlayFromHand) {
      fodderIds.add(id);
    } else if (!eff.trim() && costEst <= 2.0 && (countsById.get(id) ?? 0) >= 3) {
      fodderIds.add(id);
    }

    if (hasSelfLossRisk) continue;

    // 2. Setup engines: repeatable draw / ramp / resource / token / reanimate generators
    const generatesValue =
      eff.includes('draw ') ||
      eff.includes('material') ||
      eff.includes('store ') ||
      eff.includes('power') ||
      eff.includes('as mp') ||
      eff.includes('create mp') ||
      eff.includes('pay mp costs with') ||
      eff.includes('as a drone') ||
      eff.includes('as drones') ||
      eff.includes('husk') ||
      eff.includes('crowd member') ||
      eff.includes('herald') ||
      eff.includes('reanimate') ||
      eff.includes('search your deck') ||
      eff.includes('cost ');
    if ((isRepeatable || isBuildingCard(card)) && generatesValue && costEst <= 4.0) {
      engineIds.add(id);
    }

    // 3. Win-Con / Finisher scoring tailored to the deck's primary win plan
    let wcScore = 0;
    if (!cantPlayFromHand) {
      wcScore += Math.min(costEst, 7) * 1.1 + statSum * 0.45 + (card.loyaltyLevel ?? 0) * 0.6;
    } else if ((loyalty.Reanimators ?? 0) >= 1) {
      // Reanimate boss payoff (still fodder in hand, high value once reanimated — don't obliterate!)
      wcScore += statSum * 0.55;
    }

    if (
      eff.includes('each drone') ||
      eff.includes('all your') ||
      eff.includes('for each') ||
      eff.includes('extra combat') ||
      eff.includes('attached mp')
    ) {
      wcScore += 4.5;
    }
    if (primaryWinPlan === 'DRONE_SWARM' && eff.includes('drone')) {
      wcScore += 3.5;
    }
    if (primaryWinPlan === 'DIRECT_BURN' && cardHasPingText(card)) {
      wcScore += isRepeatable ? 5.5 : 3.2;
    }
    if (primaryWinPlan === 'MILL_LOCKOUT' && cardHasHandDeckDisruptionText(card)) {
      wcScore += isRepeatable ? 6.0 : 3.8;
    }
    if (isRepeatable && (card.atk ?? 0) >= 3) {
      wcScore += 2.2;
    }
    if (
      (loyalty.Reanimators ?? 0) >= 2 &&
      !cantPlayFromHand &&
      (eff.includes('reanimate') || (card.loyaltyLevel ?? 0) >= 3)
    ) {
      wcScore += 2.6;
    }

    if (wcScore >= 6.2 && !fodderIds.has(id)) {
      winConScored.push({ id, score: wcScore });
    }
  }

  winConScored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const maxWinCons = Math.min(4, Math.max(2, Math.ceil(uniqueById.size * 0.25)));
  const winConIds = new Set<string>(winConScored.slice(0, maxWinCons).map((e) => e.id));

  const plan: DeckWinPlan = {
    primaryWinPlan,
    winConCardIds: winConIds,
    engineCardIds: engineIds,
    fodderCardIds: fodderIds,
  };
  if (deckWinPlanCache.size < 512) {
    deckWinPlanCache.set(cacheKey, plan);
  }
  return plan;
}

export function collectOwnDeckCards(state: MatchState, actor: PlayerId): CardDefinition[] {
  const p = state.players[actor];
  const cards: CardDefinition[] = [];
  const pushIfOwned = (c: CardDefinition) => {
    if (!c.originalOwner || c.originalOwner === actor) {
      cards.push(c.originalFace ?? c);
    }
  };
  for (let i = 0; i < p.deck.length; i++) pushIfOwned(p.deck[i]);
  for (let i = 0; i < p.hand.length; i++) pushIfOwned(p.hand[i]);
  for (let i = 0; i < p.discard.length; i++) pushIfOwned(p.discard[i]);
  for (let i = 0; i < p.oblivion.length; i++) pushIfOwned(p.oblivion[i]);
  for (let i = 0; i < p.removedFromGame.length; i++) pushIfOwned(p.removedFromGame[i]);
  for (let i = 0; i < p.chroniteSetAsideCards.length; i++) pushIfOwned(p.chroniteSetAsideCards[i]);
  for (let i = 0; i < p.orphans.length; i++) pushIfOwned(p.orphans[i]);
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    for (const inst of [...bp.frontSlots, ...bp.backSlots]) {
      if (!inst) continue;
      if (inst.owner === actor) cards.push(inst.card.originalFace ?? inst.card);
      for (const attMp of inst.attachedMp) pushIfOwned(attMp);
      for (const abs of inst.absorbedCards) pushIfOwned(abs.card);
      for (const mrg of inst.mergedCards) pushIfOwned(mrg);
      for (const attAct of inst.attachedActiveCards ?? []) {
        if (attAct.owner === actor) cards.push(attAct.card.originalFace ?? attAct.card);
      }
    }
  }
  return cards;
}

function countBlockingFrontUnits(state: MatchState, actor: PlayerId): number {
  const p = state.players[actor];
  let count = 0;
  for (let i = 0; i < p.frontSlots.length; i++) {
    const inst = p.frontSlots[i];
    if (!inst || inst.controller !== actor || isBoardCardInactive(inst)) continue;
    const hooks = getEffectiveHooksForInstance(inst);
    if (!hooks.some((h) => h.doesNotBlockFront)) {
      count += 1;
    }
  }
  return count;
}

/**
 * Computes full matchup context ("Who's the Beatdown?") from `actor`'s legal information view.
 */
export function computeMatchupContext(state: MatchState, actor: PlayerId): MatchupContext {
  const opp = otherPlayer(actor);
  const selfCards = collectOwnDeckCards(state, actor);
  const selfProfile = classifyDeckProfile(selfCards, state.players[actor].loyalty);
  const selfWinPlan = analyzeDeckWinPlan(selfCards, state.players[actor].loyalty, selfProfile);
  const oppProfile = inferOpponentProfile(state, opp);

  const selfFast =
    selfProfile.speedScore >= 5.5 ||
    selfProfile.archetype === 'BLITZ_AGRO' ||
    selfProfile.archetype === 'AGRO_MIDRANGE';
  const oppFast =
    oppProfile.speedScore >= 5.5 ||
    oppProfile.archetype === 'BLITZ_AGRO' ||
    oppProfile.archetype === 'AGRO_MIDRANGE';

  let posture: MatchupPosture;
  if (selfFast && !oppFast) posture = 'FAST_VS_SLOW';
  else if (!selfFast && oppFast) posture = 'SLOW_VS_FAST';
  else if (selfFast && oppFast) posture = 'FAST_VS_FAST';
  else posture = 'SLOW_VS_SLOW';

  const isFaster = selfProfile.speedScore >= oppProfile.speedScore + 0.6;

  // Designer guideline danger HP threshold:
  // 6 with empty Front, 4 with 1 blocker, 2 with >= 2 blockers;
  // tighter (+2) if opponent has Ping threat, looser (-1) if self has player healing.
  const blockers = countBlockingFrontUnits(state, actor);
  let dangerHp = blockers === 0 ? 6 : blockers === 1 ? 4 : 2;
  if (oppProfile.hasPingThreat) dangerHp += 2;
  if (selfProfile.hasPlayerHealing) dangerHp -= 1;
  const dangerHpThreshold = clamp(dangerHp, 2, 9);

  return {
    selfProfile,
    oppProfile,
    posture,
    isFaster,
    dangerHpThreshold,
    selfWinPlan,
  };
}
