import { isCrowdMember } from '../../engine/arena';
import {
  areInstanceGeneEffectsSuppressed,
  getCardScript,
  getEffectiveHooksForInstance,
} from '../../engine/cards';
import { collectMpCostCandidates, getReserveMpForPlayer } from '../../engine/costs';
import { hasFactionAccess } from '../../engine/factionAccess';
import {
  NON_ZAL_FACTIONS,
  canCardConsumeLockedPay,
  canPayHeadlineCrowdMemberCost,
  cardHasFaction,
  computeCardAverageCost,
  doesCardIgnoreSlotLimit,
  doesCardMatchPayFilter,
  doesInstanceIgnoreSlotLimit,
  getEffectivePlayCost,
  getEndPhaseHandLimit,
  getHandMpCardsCount,
  getManaBatteryReserveHp,
  getRowSlotCapacity,
  instHasFaction,
  isBuildingCard,
  isMinionCard,
  isRowAllowedForCard,
  isSpellCard,
  parseCardCost,
  parseKingdomLevelCost,
  validateCardPlay,
} from '../../engine/factions';
import { getAbsorbableUnitCountForInstance } from '../../engine/geneHunters';
import {
  getRemainingStoreCapacity,
  getTotalAvailableMachinePower,
} from '../../engine/machines';
import { canReanimateCard } from '../../engine/reanimators';
import {
  dispatchMatchAction,
  findBoardInstance,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  isBoardCardInactive,
  isSlotLocked,
  otherPlayer,
} from '../../engine/reducer';
import {
  getDeclaredFactionCount,
  getOpponentActivatableFactionRules,
  getOpponentPassiveOrAutoFactionTiers,
} from '../../engine/zal';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  EffectOp,
  FactionRuleActionId,
  MatchAction,
  MatchState,
  NonZalFactionId,
  PayDiscount,
  PayTargetFilter,
  PlayCardStackItem,
  PlayerId,
  PromptCandidate,
} from '../../engine/types';
import type { SimBot } from '../bots';
import { getLegalActions } from '../legalActions';
import {
  cardHasPlayerHealingText,
  collectOwnDeckCards,
  computeMatchupContext,
  type MatchupContext,
} from './archetype';
import {
  cardHasInstantSelfLossRisk,
  computeDeckSurvivalStatus,
  computeHandCardValue,
  computePostBlockerCombatFaceReach,
  estimateMultiResourceCost,
  evaluateState,
} from './evaluateState';
import {
  analyzeAbsorbedGeneStack,
  analyzeSorcererMpNeeds,
  canReachArenaCostThisTurn,
  computeDesiredArenaCrowdTarget,
  computeFieldDistinctFactionMatchCount,
  computeGeneStarterHuskTarget,
  countOpenBoardSlotsForRow,
  evaluateArenaConversionRule,
  findDrawPhaseHeadlineCrowdBomb,
  getArenaActiveFrontSlotInfo,
  hasCardGeneEffects,
  hasEndPhaseFrontSelfHuskGene,
  hasHighImpactOblivionTarget,
  hasSpendableArenaTargetThisTurn,
  hostHasPoppableFaceupMinion,
  isAbsorbPopFreeMinionCard,
  isActivePurityTokenGranter,
  isArenaExtraCombatSpell,
  isArenaSoloStageMinion,
  isArenaSelfWipeCrowdRefillFinisher,
  isBattleBlockingCombatFogCard,
  isBattleKillerOnlyBuffCard,
  isBoardDrainDrawTwoSpell,
  isCantPlayFromHandCard,
  isConsumeThreeGrowSelfDestructGene,
  isDedicatedTuckGeneCard,
  isDualModeHandDestroyAndBackDrainSpell,
  isDroneDependentPassiveCannon,
  isExpendableEmptyStarterUnit,
  isGeneHostVulnerable,
  isHandBattleDamageFogCard,
  isHighPriorityInitializeEngine,
  isMandatoryAutoConsumeGene,
  isMerchantCheatPayoffCard,
  isOblivionToHandRetrieveSpell,
  isOneShotCostDiscountTokenSpell,
  isOneShotSelfObliterateDrawSpell,
  isPrimaryOnFieldEngine,
  isRepeatableConsumeGene,
  isSelfFieldWipeOnPlayCard,
  isSorcerersMultiExhaustNumbCard,
  isSorcerersSilenceLockdownCard,
  isTempAbsorbScalerCard,
  isUnplayableOffFactionCard,
  isZalAcquireCard,
  isZalArenaCard,
  isZalBarracksCard,
  isZalCellCard,
  isZalChimeraCard,
  isZalManipulateCard,
  isZalMerchantCard,
  isZalMirrorCard,
  isZalMonolithCard,
  isZalMonumentCard,
  isZalMysticCard,
  isZalOutlawCard,
  isZalPurityCard,
  isZalStallCard,
  isZalSubjugateCard,
  isZalTeleporterCard,
  isZalWatchtowerCard,
  playerWantsArenaCrowds,
  playerWantsGeneHusks,
  playerWantsSorcererMp,
  scoreDiscardToCrowdCandidate,
  scoreGeneHostSuitability,
  scoreOpponentTurnArenaCrowdResource,
  shouldBlockHandSelfFieldWipe,
} from './factions';
import {
  GUIDELINE_GENOME,
  lookupCardPrior,
  resolveEffectiveGenome,
  type BotGenome,
} from './genome';
import {
  choosePackageMulligan,
  computeStrategicPosture,
  detectDesperationAndScoreOuts,
  evaluateMultiTurnDiscardHoldPenalty,
  evaluateMultiTurnRolloutDelta,
  inferDeckGameplan,
  isDrawLootOrTutorAction,
  scoreWholeTurnRolloutDelta,
  scoreWholeTurnSequencing,
} from './gameplan';
import { computeBoardFingerprint, createUnstuckGuard } from './unstuck';

export interface HybridBotOptions {
  name?: string;
  /** Parameterized genome controlling evaluation weights, search widths, and card priors */
  genome?: BotGenome;
  /** Top-K beam width for main turn decisions (defaults to genome.search.beamWidth) */
  beamWidth?: number;
  /** Top-K beam width for prompt and reply-chain decisions (defaults to genome.search.promptBeamWidth) */
  promptBeamWidth?: number;
  /** Max inner prompt steps fast-forwarded during a rollout (defaults to genome.search.maxPromptSteps) */
  maxPromptSteps?: number;
  /** Max PASS_PRIORITY steps fast-forwarded to resolve reply chains (defaults to genome.search.maxStackSteps) */
  maxStackSteps?: number;
  /** Inner beam width when macro-resolving CHOOSE_OPTION / CHOOSE_TARGETS (defaults to genome.search.macroPromptBeam) */
  macroPromptBeam?: number;
  /** Number of top ply-1 branches expanded to ply-2 in main-turn sequencing (defaults to genome.search.turnSeqBeam ?? 3) */
  turnSeqBeam?: number;
  /** Number of top ply-2 follow-up actions simulated per expanded branch (defaults to genome.search.ply2Beam ?? 2) */
  ply2Beam?: number;
}

export interface SimulationRolloutResult {
  ok: boolean;
  state: MatchState;
  promptSteps: number;
  stackSteps: number;
}

function isHarmfulOp(op: EffectOp): boolean {
  switch (op.op) {
    case 'DEAL_DAMAGE':
    case 'DESTROY_TARGET':
    case 'EXHAUST_TARGET':
    case 'OBLITERATE_TARGET':
    case 'CANCEL_STACK_PLAY':
    case 'FIRESTORM_BARRAGE':
    case 'BANISH_UNDER_SELF_UNTIL_END':
    case 'MILL_TO_OBLIVION':
    case 'OBLITERATE_HAND_CARD':
    case 'STEAL_HAND_CARD_AS_MP':
    case 'VOID_ANCHOR_AURA':
    case 'SIDELINE_TARGET':
      return true;
    case 'MODIFY_TARGET_ATK':
      return op.delta < 0;
    case 'MODIFY_DUR':
      return op.delta < 0;
    default: {
      const name =
        op.op === 'FACTION_CUSTOM'
          ? `${op.handlerId} ${op.label ?? ''}`.toUpperCase()
          : op.op.toUpperCase();
      if (name.includes('ABSORB_SELF') || name.includes('OWN_')) {
        return false;
      }
      return (
        name.includes('DAMAGE') ||
        name.includes('OVERKILL') ||
        name.includes('DESTROY') ||
        name.includes('OBLITERATE') ||
        name.includes('EXHAUST') ||
        name.includes('LOCK') ||
        name.includes('STEAL') ||
        name.includes('SAP') ||
        name.includes('BANISH') ||
        name.includes('DRAIN') ||
        name.includes('MILL') ||
        name.includes('VOID_ANCHOR') ||
        name.includes('SIDELINE_TARGET') ||
        name.includes('FORCE_DISCARD') ||
        (name.includes('ABSORB') && !name.includes('TUTOR_ABSORB')) ||
        name.includes('INFECT') ||
        name.includes('PLAGUE') ||
        name.includes('WEAKEN') ||
        name.includes('SILENCE') ||
        name.includes('FREEZE') ||
        name.includes('CANCEL')
      );
    }
  }
}

/**
 * Computes the optimal attached MP count for a Sorcerers card obeying SRR01 & engine activity rules:
 * - Non-Drain Sorcerers Minions/Buildings/Spells (Assistant, Efficient Scholar, Mana Battery,
 *   Puppeted Golem, Mana Leech, Starved Wraith, Overload) stay Active at 0 attached MP and want 0!
 * - Untransformed Back-row Mimic wants 0 attached MP (it attaches `HP - 1` MP from Hand when transforming!).
 * - Fixed-minimum `Drain K` cards (`Conjure` 3, `Inhibitor` 3, `Sap Mana` 2, `Implode` 5, `Dispel` 5)
 *   must NEVER attach `1..K-1` sub-threshold MP (which permanently locks out `ATTACH_MP_BATCH` under SRR01!).
 */
function getDesiredSorcererAttachCount(
  card: CardDefinition,
  options?: { isTransformedMimic?: boolean; opponentHasBuilding?: boolean }
): number {
  return analyzeSorcererMpNeeds(card, options).desired;
}

function quickBoardThreat(
  state: MatchState,
  owner: PlayerId,
  instanceId: string,
  genome: BotGenome = GUIDELINE_GENOME
): number {
  const found = findBoardInstance(state, instanceId);
  if (!found) return 0;
  const inst = found.instance;
  const atk = getEffectiveBoardAtk(state, owner, inst) ?? 0;
  const hp = getEffectiveBoardHp(inst) ?? 0;
  const script = getCardScript(inst.card);
  const abilityBonus = (script?.abilities?.length ?? 0) * 1.8 + (script?.phaseAuto ? 1.8 : 0);
  const prior = lookupCardPrior(genome, inst.card);
  const priorBonus = prior?.boardEngineBonus ? Math.max(0, prior.boardEngineBonus) * 0.9 : 0;
  // Dormant 0-MP indestructible-while-powered constructs (e.g. Immortal Construct at 0/2) are
  // temporarily vulnerable before their controller re-attaches MP — recognize their latent threat!
  const effLower = inst.card.effects.toLowerCase();
  const dormantConstructThreat =
    isBoardCardInactive(inst) &&
    inst.attachedMp.length === 0 &&
    hp > 0 &&
    effLower.includes('prevent') &&
    effLower.includes('drain')
      ? 9.0
      : 0;

  // Anti-Drone-Spam & Front Zal Monolith 0-ATK Token Rule:
  // 1. Fragile Initialize draw/power engines (e.g., 0/2 Collector `+3P & Draw 1`, Recycler) are Target Priority #1!
  // 2. Passive 0-ATK Drone-sacrificing cannons (e.g., Drone Cannon) deal 0 damage once live Drones are cleared;
  //    deprioritize them ONLY while >=1-ATK Drones or <=2 HP Initialize engines remain on the opponent's field!
  // 3. Once Front Zal Monolith blanks 1/1 Drones to harmless 0/1s (`atk <= 0`), NEVER waste Monument/Watchtower pings on 0-ATK tokens!
  const isZeroAtkHarmlessToken =
    atk <= 0 &&
    inst.absorbedCards.length === 0 &&
    inst.attachedMp.length === 0 &&
    (inst.card.faceState === 'DRONE' ||
      inst.card.faceState === 'HUSK' ||
      (abilityBonus <= 0 && priorBonus <= 0 && (inst.card.effects ?? '').trim() === ''));
  let antiSwarmDelta = 0;
  if (isZeroAtkHarmlessToken) {
    antiSwarmDelta -= 4.0;
  } else if (isHighPriorityInitializeEngine(inst)) {
    antiSwarmDelta += hp <= 2 ? 14.0 : 8.0;
  } else if (isDroneDependentPassiveCannon(inst)) {
    const ownerP = state.players[owner];
    const hasLiveDronesOrCollectors = [...ownerP.frontSlots, ...ownerP.backSlots].some(
      (b) =>
        b !== null &&
        b.instanceId !== inst.instanceId &&
        !isBoardCardInactive(b) &&
        ((b.card.faceState === 'DRONE' && (getEffectiveBoardAtk(state, owner, b) ?? 0) >= 1) ||
          (isHighPriorityInitializeEngine(b) && (getEffectiveBoardHp(b) ?? 99) <= 2))
    );
    if (hasLiveDronesOrCollectors) {
      antiSwarmDelta -= 9.5;
    }
  }

  return Math.max(
    0.5,
    2 +
      atk * 2.2 +
      hp * 1.2 +
      inst.attachedMp.length * 1.2 +
      abilityBonus +
      priorBonus +
      dormantConstructThreat +
      antiSwarmDelta
  );
}

function countActiveFrontBlockersForPlayer(state: MatchState, playerId: PlayerId): number {
  const p = state.players[playerId];
  let count = 0;
  for (let i = 0; i < p.frontSlots.length; i++) {
    const b = p.frontSlots[i];
    if (!b || isBoardCardInactive(b)) continue;
    if ((getEffectiveBoardHp(b) ?? 0) <= 0) continue;
    if (getEffectiveHooksForInstance(b).some((h) => h.doesNotBlockFront)) continue;
    count += 1;
  }
  return count;
}

function computeOpponentBoardAttackStats(
  state: MatchState,
  oppId: PlayerId
): { totalAtk: number; attackerCount: number } {
  const oppP = state.players[oppId];
  let totalAtk = 0;
  let attackerCount = 0;
  for (const b of [...oppP.frontSlots, ...oppP.backSlots]) {
    if (!b || isBoardCardInactive(b)) continue;
    const atk = getEffectiveBoardAtk(state, oppId, b) ?? 0;
    if (atk >= 1) {
      totalAtk += atk;
      attackerCount += 1;
    }
  }
  return { totalAtk, attackerCount };
}

function isProtectedNonDuplicateGeneEngineInHand(
  card: CardDefinition,
  hand: CardDefinition[],
  genome: BotGenome
): boolean {
  if (card.isMpCard || card.faceState === 'HUSK' || card.faceState === 'VOID') return false;
  const baseId = (card.originalFace ?? card).id;
  let copies = 0;
  for (let i = 0; i < hand.length; i++) {
    const hc = hand[i];
    if (!hc.isMpCard && hc.faceState !== 'HUSK' && (hc.originalFace ?? hc).id === baseId) {
      copies += 1;
    }
  }
  if (copies >= 2) return false;
  return (
    isPrimaryOnFieldEngine(card, genome) ||
    (hasCardGeneEffects(card) && isMandatoryAutoConsumeGene(card))
  );
}

/**
 * Verifies whether firing `GENE_GR_HAND_TO_HUSK` right now has a valid open board slot AND a real
 * this-turn consumer/deployment sequence (prevents converting sole engines or stranding Husks in a
 * full 8-card hand before End-phase discard!).
 */
function evaluateGeneHandToHuskNeed(
  state: MatchState,
  actor: PlayerId,
  genome: BotGenome
): { canUse: boolean; priorityScore: number } {
  if (!playerWantsGeneHusks(state, actor)) {
    return { canUse: false, priorityScore: -90 };
  }
  const p = state.players[actor];
  if (p.hand.length < 2) {
    return { canUse: false, priorityScore: -55 };
  }
  const openFront = countOpenBoardSlotsForRow(state, actor, 'front');
  const openBack = countOpenBoardSlotsForRow(state, actor, 'back');
  const openSlots = openFront + openBack;
  if (openSlots <= 0) {
    return { canUse: false, priorityScore: -75 };
  }

  const controlledBoard = [...p.frontSlots, ...p.backSlots].filter(
    (b): b is NonNullable<typeof b> => b !== null && b.controller === actor
  );
  let expendableBoardUnits = 0;
  let totalControlledAbsorbUnits = 0;
  for (const b of controlledBoard) {
    const u = getAbsorbableUnitCountForInstance(b);
    totalControlledAbsorbUnits += u;
    if (
      b.card.faceState === 'HUSK' ||
      b.card.faceState === 'DRONE' ||
      isExpendableEmptyStarterUnit(b)
    ) {
      expendableBoardUnits += u;
    }
  }

  const handHusks = p.hand.filter((c) => c.faceState === 'HUSK').length;
  const handMp = getHandMpCardsCount(p);
  const isSorcL3 = hasFactionAccess(p, 'Sorcerers', 3, undefined, state);
  const discMp = p.discard.filter((c) => c.isMpCard).length;
  const safeBat = Math.max(0, getManaBatteryReserveHp(p) - 1);
  const faceupNonHuskCount = p.hand.filter(
    (c) => !c.isMpCard && c.faceState !== 'HUSK' && c.faceState !== 'VOID'
  ).length;
  const pitchableMpCount = isSorcL3 && faceupNonHuskCount <= 1
    ? Math.max(0, handMp + discMp + safeBat - 3)
    : handMp;

  let safeNonMpPitchIndices = 0;
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard || c.faceState === 'HUSK' || c.faceState === 'VOID') continue;
    if (!isProtectedNonDuplicateGeneEngineInHand(c, p.hand, genome)) {
      safeNonMpPitchIndices += 1;
    }
  }
  const totalSafePitchable = pitchableMpCount + safeNonMpPitchIndices;
  if (totalSafePitchable <= 0) {
    return { canUse: false, priorityScore: -65 };
  }

  const hungryAutoConsumeHost = controlledBoard.some((b) => {
    if (areInstanceGeneEffectsSuppressed(b)) return false;
    const st = analyzeAbsorbedGeneStack(b);
    return (
      (st.mandatoryAutoConsumeCount > 0 && st.safeFuelBuffer === 0) ||
      (st.consumeThreeGrowGeneCount > 0 && b.absorbedCards.length < 3)
    );
  });
  if (hungryAutoConsumeHost && handHusks === 0 && expendableBoardUnits === 0) {
    return { canUse: true, priorityScore: 38 };
  }

  let maxUnmetReachableNeed = 0;
  let hasReachableAbsorbConsumer = false;
  for (let i = 0; i < p.hand.length; i++) {
    const c = p.hand[i];
    if (c.isMpCard || c.faceState === 'HUSK' || c.faceState === 'VOID') continue;
    const reqLoyalty = c.l0Override ? 0 : (c.loyaltyLevel ?? 0);
    if (
      c.faction !== 'Zal' &&
      reqLoyalty > 0 &&
      !hasFactionAccess(p, c.faction, reqLoyalty, undefined, state)
    ) {
      continue;
    }
    const effCost = getEffectivePlayCost(state, p, c);
    const reqA = effCost.geneAbsorb;
    if (reqA <= 0) continue;
    if (
      (effCost.kingdomLv !== null && effCost.kingdomLv > p.resources.kingdomLv) ||
      effCost.sorcererMp > handMp + safeBat ||
      effCost.machinePower > getTotalAvailableMachinePower(p) ||
      effCost.arenaCheers > p.resources.arenaCheers ||
      effCost.arenaBoos > p.resources.arenaBoos
    ) {
      continue;
    }
    const selfCountedAsSafePitch = !isProtectedNonDuplicateGeneEngineInHand(c, p.hand, genome) ? 1 : 0;
    const sparePitchForCard = Math.max(0, totalSafePitchable - selfCountedAsSafePitch);
    const maxDeployableWithHusks =
      expendableBoardUnits + Math.min(openSlots, handHusks + sparePitchForCard);
    if (reqA > expendableBoardUnits + handHusks && reqA <= maxDeployableWithHusks) {
      hasReachableAbsorbConsumer = true;
      const unmet = reqA - expendableBoardUnits;
      if (unmet > maxUnmetReachableNeed) maxUnmetReachableNeed = unmet;
    }
  }

  const huskPlan = computeGeneStarterHuskTarget(state, actor, controlledBoard);
  if (
    hasReachableAbsorbConsumer &&
    huskPlan.wantedStarters > huskPlan.expendableBoardStarters + huskPlan.handHusks
  ) {
    return { canUse: true, priorityScore: 40 };
  }
  if (hasReachableAbsorbConsumer && handHusks < Math.min(2, maxUnmetReachableNeed)) {
    return { canUse: true, priorityScore: 22 };
  }

  const oppId = otherPlayer(actor);
  const oppFrontAtk = computeOpponentBoardAttackStats(state, oppId).totalAtk;
  const ownFrontBlockers = countActiveFrontBlockersForPlayer(state, actor);
  if (
    openFront >= 1 &&
    handHusks === 0 &&
    ownFrontBlockers === 0 &&
    oppFrontAtk >= Math.min(p.life, 3)
  ) {
    return { canUse: true, priorityScore: 25 };
  }

  return { canUse: false, priorityScore: -55 };
}

function isZeroAtkBlankTokenOrVanilla(
  state: MatchState,
  ownerId: PlayerId,
  inst: BoardCardInstance
): boolean {
  const effAtk = getEffectiveBoardAtk(state, ownerId, inst) ?? 0;
  if (effAtk > 0 || inst.absorbedCards.length > 0 || inst.attachedMp.length > 0) return false;
  if (inst.card.faceState === 'DRONE' || inst.card.faceState === 'HUSK') return true;
  const effCard = inst.copiedEffectCard ?? inst.card;
  const script = getCardScript(effCard);
  return (
    !inst.effectsDisabled &&
    !Boolean(script?.abilities?.length) &&
    !Boolean(script?.phaseAuto) &&
    Object.keys(script?.hooks ?? {}).length === 0 &&
    (effCard.effects ?? '').trim() === ''
  );
}

function scoreEnemyBounceValueInArenaDuel(
  state: MatchState,
  enemyInst: BoardCardInstance,
  enemyAtk: number,
  enemyThreat: number
): number {
  const hasOnPlay = Boolean(getCardScript(enemyInst.card)?.onPlay?.length);
  const stackLossBonus =
    enemyInst.absorbedCards.length * 10 +
    enemyInst.attachedMp.length * 6 +
    (enemyInst.card.faceState === 'DRONE' ||
    enemyInst.card.faceState === 'HUSK' ||
    Boolean(enemyInst.customFlags?.isPurityToken)
      ? 10
      : 0) +
    (enemyAtk > (enemyInst.card.atk ?? 0) ? (enemyAtk - (enemyInst.card.atk ?? 0)) * 4 : 0);
  const oppDecl = getDeclaredFactionCount(state.players[enemyInst.controller]);
  const replayCost = estimateMultiResourceCost(enemyInst.card, oppDecl);
  const cheapEtbReplayPenalty =
    hasOnPlay && stackLossBonus === 0 && replayCost <= 1 ? 18 : hasOnPlay && stackLossBonus === 0 ? 8 : 0;
  return enemyThreat * 2.3 + stackLossBonus + Math.min(replayCost, 4) * 2.5 - cheapEtbReplayPenalty;
}

function scoreZalArenaDuelPair(
  state: MatchState,
  actor: PlayerId,
  firstInst: BoardCardInstance,
  secondInst: BoardCardInstance,
  sourceInstanceId: string | null | undefined,
  genome: BotGenome
): number {
  if (firstInst.instanceId === secondInst.instanceId) return -200;
  // Never pit two friendly cards against each other, and never let enemy attack us unless we initiate for bounce
  if (firstInst.controller === actor && secondInst.controller === actor) return -200;
  if (firstInst.controller !== actor && secondInst.controller === actor) return -200;

  // Mode B: Enemy-vs-Enemy Pit Brawl (`[enemyA, enemyB]`) — zero recoil to our board!
  if (firstInst.controller !== actor && secondInst.controller !== actor) {
    const rawAtkA = getEffectiveBoardAtk(state, firstInst.controller, firstInst);
    const atkA = firstInst.currentAtk === null ? 1 : (rawAtkA ?? 0);
    const hpA = getEffectiveBoardHp(firstInst) ?? 0;
    const rawAtkB = getEffectiveBoardAtk(state, secondInst.controller, secondInst);
    const atkB = secondInst.currentAtk === null ? 1 : (rawAtkB ?? 0);
    const hpB = getEffectiveBoardHp(secondInst) ?? 0;
    if (hpA <= 0 || hpB <= 0) return -200;
    const killsB = atkA >= hpB;
    const killsA = atkB >= hpA;
    if (!killsA && !killsB && atkA < 2 && atkB < 2) {
      // Two low-ATK walls chipping 0-1 non-lethal damage is pointless
      return -45;
    }
    const threatA = quickBoardThreat(state, firstInst.controller, firstInst.instanceId, genome);
    const threatB = quickBoardThreat(state, secondInst.controller, secondInst.instanceId, genome);
    let enemyBrawlScore = 40;
    if (killsB) {
      enemyBrawlScore += scoreEnemyBounceValueInArenaDuel(state, secondInst, atkB, threatB);
    } else {
      enemyBrawlScore += atkA * 4.5;
    }
    if (killsA) {
      enemyBrawlScore += scoreEnemyBounceValueInArenaDuel(state, firstInst, atkA, threatA);
    } else {
      enemyBrawlScore += atkB * 4.5;
    }
    return enemyBrawlScore;
  }

  // Mode A: Own Fighter (`firstInst`) attacks Enemy Target (`secondInst`)
  const ownInst = firstInst;
  const enemyInst = secondInst;
  const ownRawAtk = getEffectiveBoardAtk(state, actor, ownInst);
  const ownAtk = ownInst.currentAtk === null ? 1 : (ownRawAtk ?? 0);
  const ownHp = getEffectiveBoardHp(ownInst) ?? 0;
  const enemyRawAtk = getEffectiveBoardAtk(state, enemyInst.controller, enemyInst);
  const enemyAtk = enemyInst.currentAtk === null ? 1 : (enemyRawAtk ?? 0);
  const enemyHp = getEffectiveBoardHp(enemyInst) ?? 0;
  if (ownHp <= 0 || enemyHp <= 0) return -200;

  const enemyThreat = quickBoardThreat(state, enemyInst.controller, enemyInst.instanceId, genome);
  const ownThreat = quickBoardThreat(state, actor, ownInst.instanceId, genome);
  const isSourceSelf = Boolean(sourceInstanceId && ownInst.instanceId === sourceInstanceId);
  const ownHasPlayBounce =
    !isSourceSelf &&
    !isZalArenaCard(ownInst.card) &&
    Boolean(getCardScript(ownInst.card)?.onPlay?.length) &&
    (ownInst.card.atk ?? 0) <= 2;

  const killsEnemy = ownAtk >= enemyHp;
  const ownSurvives = ownHp > enemyAtk;
  // HARD GUARD: NEVER duel 0-ATK Zal Arena (or any 0-ATK non-ETB card) into an enemy with >= 2 HP!
  if ((isSourceSelf || (ownInst.card.atk ?? 0) === 0) && !killsEnemy && !ownHasPlayBounce) {
    return -85;
  }
  if (isSourceSelf && ownHp - enemyAtk < 2) {
    return -70;
  }
  if (isZeroAtkBlankTokenOrVanilla(state, enemyInst.controller, enemyInst) && !ownHasPlayBounce) {
    return -55;
  }

  const enemyBounceVal = scoreEnemyBounceValueInArenaDuel(state, enemyInst, enemyAtk, enemyThreat);
  const unexhaustDoubleStrikeBonus = ownInst.exhausted && ownAtk >= 2 ? 14 : 0;
  const zeroAtkSnipeBonus =
    ownAtk === 1 && killsEnemy && ownSurvives && (isSourceSelf || (ownInst.card.atk ?? 0) === 0)
      ? 8
      : 0;
  const damagedPlayBounceBonus =
    ownHasPlayBounce &&
    ownInst.maxHp !== null &&
    ownInst.currentHp !== null &&
    ownInst.currentHp < ownInst.maxHp
      ? 12
      : 0;

  if (killsEnemy && ownSurvives) {
    return (
      64 +
      enemyBounceVal +
      unexhaustDoubleStrikeBonus +
      zeroAtkSnipeBonus -
      ownAtk * 0.25
    );
  }
  if (killsEnemy && !ownSurvives) {
    if (isSourceSelf) return -75;
    if (ownHasPlayBounce) {
      return 68 + enemyBounceVal + damagedPlayBounceBonus;
    }
    if (enemyThreat >= ownThreat - 1.0) {
      return 48 + (enemyThreat - ownThreat) * 2.4;
    }
    return -40;
  }
  if (!killsEnemy && !ownSurvives) {
    if (isSourceSelf) return -95;
    if (ownHasPlayBounce) {
      return 52 + ownAtk * 2.5 + damagedPlayBounceBonus + (enemyAtk >= ownHp ? 8 : 0);
    }
    return -82;
  }
  // Both survive (`!killsEnemy && ownSurvives`): only worthwhile with a real >=2 ATK fighter!
  if (ownAtk >= 2) {
    return (
      34 +
      ownAtk * 4.8 +
      unexhaustDoubleStrikeBonus -
      enemyAtk * 1.8 +
      enemyThreat * 0.4
    );
  }
  return -35;
}

function findBestZalArenaDuelScore(
  state: MatchState,
  actor: PlayerId,
  sourceInstanceId: string | null | undefined,
  genome: BotGenome
): number {
  const ownUnits: BoardCardInstance[] = [];
  const enemyUnits: BoardCardInstance[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    for (const b of [...bp.frontSlots, ...bp.backSlots]) {
      if (!b || getEffectiveBoardHp(b) === null || (getEffectiveBoardHp(b) ?? 0) <= 0) continue;
      if (b.controller === actor) ownUnits.push(b);
      else enemyUnits.push(b);
    }
  }
  if (enemyUnits.length === 0) return -200;
  let best = -200;
  for (const o of ownUnits) {
    for (const e of enemyUnits) {
      const s = scoreZalArenaDuelPair(state, actor, o, e, sourceInstanceId, genome);
      if (s > best) best = s;
    }
  }
  if (enemyUnits.length >= 2) {
    for (let i = 0; i < enemyUnits.length; i++) {
      for (let j = 0; j < enemyUnits.length; j++) {
        if (i === j) continue;
        const s = scoreZalArenaDuelPair(
          state,
          actor,
          enemyUnits[i],
          enemyUnits[j],
          sourceInstanceId,
          genome
        );
        if (s > best) best = s;
      }
    }
  }
  return best;
}

function scoreManipulateForceRuleId(
  state: MatchState,
  actor: PlayerId,
  ruleId: FactionRuleActionId | string | undefined
): number {
  if (!ruleId) return -80;
  const opp = otherPlayer(actor);
  const oppP = state.players[opp];
  switch (ruleId) {
    case 'KINGDOM_S_LEVEL_UP':
      return 92;
    case 'SORCERERS_GR_FIELD_TO_MP':
      return 78;
    case 'SORCERERS_GR_HAND_TO_MP':
    case 'GENE_GR_HAND_TO_HUSK':
      return 66;
    case 'ARENA_D_SIDELINE':
      return 64;
    case 'GENE_GR_ABSORB_BOARD':
      return 60;
    case 'MACHINES_G_EXHAUST_FOR_POWER':
      return 56;
    case 'MACHINES_D_RECYCLE':
      return 46;
    case 'ARENA_GR_BOOS_TO_CHEER':
    case 'ARENA_GR_CHEERS_TO_BOO':
      return 38;
    case 'SORCERERS_GR_DISCARD_3MP_DRAW_1':
      if (oppP.deck.length <= 1 && hasFactionAccess(oppP, 'Sorcerers', 3, undefined, state)) {
        return 95;
      }
      return -75;
    case 'MACHINES_S_GENERATE':
    case 'MACHINES_E_DISCARD_DRONE':
    case 'KINGDOM_E_DISCARD_LEVEL':
    case 'CHRONITES_C_PAST_ATTACK':
    case 'SORCERERS_GR_ATTACH_MP':
      return -85;
    default:
      return 12;
  }
}

function scoreManipulateGainOption(
  state: MatchState,
  actor: PlayerId,
  fac: NonZalFactionId | undefined,
  tier: number,
  rId: FactionRuleActionId | undefined
): number {
  const p = state.players[actor];
  if (!rId && fac === 'Sorcerers' && tier === 3) {
    return playerWantsSorcererMp(state, actor) && p.hand.length >= 4 ? 66 : -80;
  }
  if (!rId && fac === 'Reanimators' && tier === 0) return -65;
  if (!rId && fac === 'Kingdom' && tier === 4) return 86;
  if (!rId && fac === 'Arena' && tier === 3) return 84;
  if (!rId && fac === 'Chronites' && tier === 2) return 84;
  if (!rId && fac === 'Machines' && tier === 3) {
    return p.hand.length <= 6 ? 82 : 42;
  }
  if (rId === 'MACHINES_S_GENERATE' || (!rId && fac === 'Machines' && tier === 0)) return 64;
  if (!rId && fac === 'Reanimators' && tier === 3) {
    return p.discard.length > 0 || (p.loyalty.Reanimators ?? 0) >= 1 ? 62 : 18;
  }
  if (!rId && fac === 'Kingdom' && tier === 2) {
    return p.resources.kingdomLv >= 4 ? 64 : -25;
  }
  if (!rId && fac === 'Sorcerers' && tier === 1) {
    return playerWantsSorcererMp(state, actor) || p.discard.some((c) => c.isMpCard) ? 58 : -25;
  }
  if (rId === 'MACHINES_E_DISCARD_DRONE') return p.discard.length > 0 ? 60 : 20;
  if (rId === 'GENE_L3_MOVE_ANY') return 50;
  if (rId === 'SORCERERS_GR_DISCARD_3MP_DRAW_1') return getHandMpCardsCount(p) >= 3 ? 54 : -15;
  if (
    rId === 'KINGDOM_S_LEVEL_UP' &&
    (p.loyalty.Kingdom ?? 0) <= 1
  ) {
    return -40;
  }
  return 22;
}

function isManipulateKeyLockedNow(state: MatchState, inst: BoardCardInstance, ruleKey: string): boolean {
  const lastKey = inst.customStringFlags?.manipulateLastRuleKey;
  if (!lastKey || lastKey !== ruleKey) return false;
  const remEnds = inst.customCounters?.manipulateLockEndsRemaining;
  const lastTurn = inst.customCounters?.manipulateLastTurn;
  if (remEnds === 0) return true;
  if (
    remEnds === 1 &&
    lastTurn !== undefined &&
    (state.turnNumber === lastTurn + 1 || state.turnNumber === lastTurn + 2)
  ) {
    return true;
  }
  return false;
}

function computeBestManipulateGainScore(
  state: MatchState,
  actor: PlayerId,
  manipInst: BoardCardInstance
): number {
  const opp = otherPlayer(actor);
  const oppP = state.players[opp];
  const activatable = getOpponentActivatableFactionRules(oppP, state);
  const tiers = getOpponentPassiveOrAutoFactionTiers(state, opp);
  let best = -90;
  for (const r of activatable) {
    if (isManipulateKeyLockedNow(state, manipInst, `RULE:${r.ruleId}`)) continue;
    const sc = scoreManipulateGainOption(state, actor, r.faction, r.minTier, r.ruleId);
    if (sc > best) best = sc;
  }
  for (const t of tiers) {
    if (isManipulateKeyLockedNow(state, manipInst, `TIER:${t.faction}:${t.tier}`)) continue;
    const sc = scoreManipulateGainOption(state, actor, t.faction, t.tier, undefined);
    if (sc > best) best = sc;
  }
  return best;
}

function computeBestManipulateForceScore(
  state: MatchState,
  actor: PlayerId,
  manipInst: BoardCardInstance
): number {
  const opp = otherPlayer(actor);
  const oppRules = getOpponentActivatableFactionRules(state.players[opp], state);
  let best = -90;
  for (const r of oppRules) {
    if (isManipulateKeyLockedNow(state, manipInst, `RULE:${r.ruleId}`)) continue;
    const sc = scoreManipulateForceRuleId(state, actor, r.ruleId);
    if (sc > best) best = sc;
  }
  return best;
}

function computeExpectedChimeraStatX(
  state: MatchState,
  actor: PlayerId,
  extraAllyFactions: NonZalFactionId[][] = []
): number {
  const matched = computeFieldDistinctFactionMatchCount(state, actor, [
    ...extraAllyFactions,
    [...NON_ZAL_FACTIONS],
  ]);
  return Math.min(4, Math.max(1, matched));
}

function isCardQuicklyAffordableNow(
  state: MatchState,
  actor: PlayerId,
  card: CardDefinition,
  handIdx: number
): { ok: boolean; handCardsSpent: number } {
  if (card.isMpCard || card.faceState === 'VOID') return { ok: false, handCardsSpent: 99 };
  const p = state.players[actor];
  const reqLoyalty = card.l0Override ? 0 : (card.loyaltyLevel ?? 0);
  if (
    card.faction !== 'Zal' &&
    reqLoyalty > 0 &&
    !hasFactionAccess(p, card.faction, reqLoyalty, undefined, state)
  ) {
    return { ok: false, handCardsSpent: 99 };
  }
  const openFront = countOpenBoardSlotsForRow(state, actor, 'front');
  const openBack = countOpenBoardSlotsForRow(state, actor, 'back');
  const hasSlot =
    (isRowAllowedForCard(card, 'front') && openFront > 0) ||
    (isRowAllowedForCard(card, 'back') && openBack > 0);
  if (!hasSlot) return { ok: false, handCardsSpent: 99 };

  const eff = getEffectivePlayCost(state, p, card);
  if (eff.kingdomLv !== null && eff.kingdomLv > p.resources.kingdomLv) {
    return { ok: false, handCardsSpent: 99 };
  }
  if (
    eff.machineMaterial > p.resources.machineMaterial ||
    eff.machinePower > getTotalAvailableMachinePower(p) ||
    eff.arenaCheers > p.resources.arenaCheers ||
    eff.arenaBoos > p.resources.arenaBoos ||
    (eff.arenaEitherCheerOrBoo > 0 &&
      Math.max(p.resources.arenaCheers, p.resources.arenaBoos) < eff.arenaEitherCheerOrBoo)
  ) {
    return { ok: false, handCardsSpent: 99 };
  }
  const nonHandMp = p.resources.sorcererMp + Math.max(0, getManaBatteryReserveHp(p) - 1);
  const handMp = p.hand.filter((hc, idx) => idx !== handIdx && hc.isMpCard).length;
  if (nonHandMp + handMp < eff.sorcererMp) return { ok: false, handCardsSpent: 99 };
  const mpFromHand = Math.max(0, eff.sorcererMp - nonHandMp);

  if (eff.geneAbsorb > 0) {
    const controlledUnits = [...p.frontSlots, ...p.backSlots].reduce(
      (acc, b) =>
        acc +
        (b && b.controller === actor && !isBoardCardInactive(b)
          ? getAbsorbableUnitCountForInstance(b)
          : 0),
      0
    );
    if (controlledUnits < eff.geneAbsorb) return { ok: false, handCardsSpent: 99 };
  }

  const cnUnpaid = Math.max(
    0,
    eff.chroniteCn - p.chroniteSetAsideCards.length - p.resources.chroniteCn
  );
  const extraHandCards =
    (eff.zalTax ?? 0) +
    eff.extraDiscard +
    eff.reanimatorBury +
    eff.sorcererObliterate +
    cnUnpaid +
    mpFromHand;
  if (p.hand.length - 1 < extraHandCards) return { ok: false, handCardsSpent: 99 };
  return { ok: true, handCardsSpent: 1 + extraHandCards };
}

function hasAffordableDistinctAllyBeforeChimera(
  state: MatchState,
  actor: PlayerId,
  chimeraHandIdx: number,
  cardCatalog?: Map<string, CardDefinition>
): boolean {
  const p = state.players[actor];
  const xNow = computeExpectedChimeraStatX(state, actor);
  if (xNow >= 4) return false;
  const openTotal =
    countOpenBoardSlotsForRow(state, actor, 'front') +
    countOpenBoardSlotsForRow(state, actor, 'back');
  if (openTotal < 2) return false;

  const chimeraCard = p.hand[chimeraHandIdx];
  if (!chimeraCard) return false;
  const chimeraCost = getEffectivePlayCost(state, p, chimeraCard);
  const chimeraNeedCards = 1 + (chimeraCost.zalTax ?? 0) + chimeraCost.extraDiscard;

  for (let i = 0; i < p.hand.length; i++) {
    if (i === chimeraHandIdx) continue;
    const raw = p.hand[i];
    if (!raw || raw.isMpCard || raw.faceState === 'VOID' || isZalChimeraCard(raw)) continue;
    const candidates: CardDefinition[] = [raw];
    if (
      hasFactionAccess(p, 'Chronites', 2, undefined, state) &&
      cardHasFaction(raw, 'Chronites') &&
      raw.linkedCardId &&
      cardCatalog?.has(raw.linkedCardId)
    ) {
      candidates.push(cardCatalog.get(raw.linkedCardId)!);
    }
    for (const cand of candidates) {
      if (cand.dur === 0 && isSpellCard(cand)) continue;
      if (cand.effects.toLowerCase().includes('absorb all')) continue;
      const allyFactions = NON_ZAL_FACTIONS.filter((f) => cardHasFaction(cand, f));
      if (allyFactions.length === 0) continue;
      const xWithAlly = computeExpectedChimeraStatX(state, actor, [allyFactions]);
      if (xWithAlly <= xNow) continue;
      const aff = isCardQuicklyAffordableNow(state, actor, cand, i);
      if (!aff.ok) continue;
      if (p.hand.length - aff.handCardsSpent >= chimeraNeedCards) {
        return true;
      }
    }
  }
  return false;
}

function scoreMirrorCopyBoardAlly(
  inst: BoardCardInstance,
  genome: BotGenome
): number {
  if (inst.effectsDisabled || isBoardCardInactive(inst)) return -30;
  const effectiveCard = inst.copiedEffectCard ?? inst.card;
  if (isZalMirrorCard(effectiveCard) || isZalChimeraCard(effectiveCard)) return -25;
  if (
    effectiveCard.faceState === 'DRONE' ||
    effectiveCard.faceState === 'HUSK' ||
    isCrowdMember(inst)
  ) {
    return -25;
  }
  const script = getCardScript(effectiveCard);
  const abilCount = script?.abilities?.length ?? 0;
  const hasAuto = Boolean(script?.phaseAuto);
  const hookKeys = Object.keys(script?.hooks ?? {}).filter(
    (k) => k !== 'matchesAllNames' && k !== 'immuneToAllCardEffects'
  );
  const prior = lookupCardPrior(genome, effectiveCard);
  const engineBonus = Math.max(0, prior?.boardEngineBonus ?? 0);
  if (abilCount === 0 && !hasAuto && hookKeys.length === 0 && engineBonus === 0) {
    return -15;
  }
  return (
    10 +
    engineBonus * 4.5 +
    Math.min(abilCount, 3) * 6.5 +
    (hasAuto ? 12.0 : 0) +
    Math.min(hookKeys.length, 2) * 5.5
  );
}

function findBestMirrorCopyAllyScore(
  state: MatchState,
  actor: PlayerId,
  excludeInstanceId: string | null | undefined,
  genome: BotGenome
): number {
  let best = -30;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    for (const b of [...bp.frontSlots, ...bp.backSlots]) {
      if (!b || b.controller !== actor || b.instanceId === excludeInstanceId) continue;
      const sc = scoreMirrorCopyBoardAlly(b, genome);
      if (sc > best) best = sc;
    }
  }
  return best;
}

function scoreZalTeleporterTarget(
  state: MatchState,
  actor: PlayerId,
  inst: BoardCardInstance,
  genome: BotGenome
): { score: number; preferredRow: BoardRow } {
  const found = findBoardInstance(state, inst.instanceId);
  if (!found) return { score: -80, preferredRow: inst.row };
  if (getEffectiveHooksForInstance(inst).some((h) => h.immuneToAllCardEffects)) {
    return { score: -120, preferredRow: inst.row };
  }
  const ownerId = found.playerId;
  const ownerP = state.players[ownerId];
  const opp = otherPlayer(actor);
  const openFront = countOpenBoardSlotsForRow(state, ownerId, 'front');
  const openBack = countOpenBoardSlotsForRow(state, ownerId, 'back');
  const threat = quickBoardThreat(state, ownerId, inst.instanceId, genome);
  const effAtk = getEffectiveBoardAtk(state, ownerId, inst) ?? 0;

  if (ownerId === opp) {
    // Play A: Move opponent's high-ATK Front-only minion into empty opponent Back slot (strands it unable to attack!)
    if (
      inst.row === 'front' &&
      openBack >= 1 &&
      (inst.card.region === 'Front' || inst.card.region === 'Future') &&
      effAtk >= 1 &&
      !hasFactionAccess(ownerP, 'Chronites', 2, undefined, state) &&
      !hasFactionAccess(ownerP, 'Gene Hunters', 3, undefined, state)
    ) {
      const headlineDiscount = hasFactionAccess(ownerP, 'Arena', 2, undefined, state) ? 14 : 0;
      return {
        score: 52 + effAtk * 10 + threat * 1.1 - headlineDiscount,
        preferredRow: 'back',
      };
    }
    // Play B: Pull opponent's fragile Back engine into empty opponent Front slot to attack & destroy it!
    const script = getCardScript(inst.copiedEffectCard ?? inst.card);
    const isBackEngine =
      isHighPriorityInitializeEngine(inst) ||
      isPrimaryOnFieldEngine(inst.card, genome) ||
      Boolean(script?.abilities?.length) ||
      Boolean(script?.phaseAuto);
    if (
      inst.row === 'back' &&
      openFront >= 1 &&
      !isCrowdMember(inst) &&
      effAtk <= 1 &&
      (getEffectiveBoardHp(inst) ?? 0) > 0 &&
      isBackEngine
    ) {
      return {
        score: 54 + threat * 1.8,
        preferredRow: 'front',
      };
    }
    return { score: -45, preferredRow: inst.row };
  }

  // Friendly repositioning: rescue stranded Front-only attacker from Back -> Front, or retreat fragile 0-ATK Any engine
  if (
    inst.row === 'back' &&
    openFront >= 1 &&
    (inst.card.region === 'Front' || inst.card.region === 'Future') &&
    effAtk >= 2
  ) {
    return { score: 52 + effAtk * 4, preferredRow: 'front' };
  }
  if (
    inst.row === 'front' &&
    openBack >= 1 &&
    inst.card.region === 'Any' &&
    effAtk === 0 &&
    isPrimaryOnFieldEngine(inst.card, genome)
  ) {
    return { score: 44, preferredRow: 'back' };
  }
  return { score: -45, preferredRow: inst.row };
}

function findBestZalTeleporterScore(
  state: MatchState,
  actor: PlayerId,
  genome: BotGenome
): number {
  let best = -80;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    for (const b of [...bp.frontSlots, ...bp.backSlots]) {
      if (!b) continue;
      const sc = scoreZalTeleporterTarget(state, actor, b, genome).score;
      if (sc > best) best = sc;
    }
  }
  return best;
}

function cardBenefitsFromAvgCostDiscount(
  state: MatchState,
  actor: PlayerId,
  card: CardDefinition,
  mode: 'PAY' | 'GEN_TOKEN' | 'MYSTIC_BUILDING',
  payFilter: PayTargetFilter = 'ANY',
  payAmount = 1
): boolean {
  if (card.isMpCard || card.faceState === 'VOID' || card.faceState === 'HUSK') return false;
  const p = state.players[actor];
  const reqLoyalty = card.l0Override ? 0 : (card.loyaltyLevel ?? 0);
  if (
    card.faction !== 'Zal' &&
    reqLoyalty > 0 &&
    !hasFactionAccess(p, card.faction, reqLoyalty, undefined, state)
  ) {
    return false;
  }
  const effCost = getEffectivePlayCost(state, p, card);
  if (effCost.costReductionBlocked) return false;
  const openFront = countOpenBoardSlotsForRow(state, actor, 'front');
  const openBack = countOpenBoardSlotsForRow(state, actor, 'back');
  const hasSlot =
    (isRowAllowedForCard(card, 'front') && openFront > 0) ||
    (isRowAllowedForCard(card, 'back') && openBack > 0) ||
    card.dur === 0;
  if (!hasSlot) return false;

  if (mode === 'MYSTIC_BUILDING') {
    if (!isBuildingCard(card)) return false;
  } else if (mode === 'PAY') {
    if (!doesCardMatchPayFilter(card, payFilter)) return false;
    if (card.faction === 'Kingdom') {
      return (
        effCost.kingdomLv !== null &&
        effCost.kingdomLv > p.resources.kingdomLv &&
        effCost.kingdomLv <= p.resources.kingdomLv + payAmount
      );
    }
    if (!hasFactionAccess(p, 'Kingdom', 2, undefined, state)) return false;
  }

  return (
    (effCost.zalTax !== null && effCost.zalTax >= 1) ||
    effCost.sorcererMp >= 1 ||
    effCost.sorcererObliterate >= 1 ||
    effCost.chroniteCn >= 1 ||
    effCost.reanimatorBury >= 1 ||
    effCost.geneAbsorb >= 1 ||
    effCost.machinePower > getTotalAvailableMachinePower(p) ||
    effCost.arenaCheers > p.resources.arenaCheers ||
    effCost.arenaBoos > p.resources.arenaBoos
  );
}

function canPlayAndAffordCardUnderSimulatedPay(
  stateWithPay: MatchState,
  actor: PlayerId,
  handIndex: number,
  cardToPlay: CardDefinition,
  destroySourceInstanceId?: string,
  extraPayAmount = 0
): boolean {
  const actorState = stateWithPay.players[actor];
  if (!canCardConsumeLockedPay(stateWithPay, actorState, cardToPlay)) return false;

  const candidateRows: BoardRow[] =
    extraPayAmount > 0
      ? ['back']
      : cardToPlay.region === 'Front' || cardToPlay.region === 'Future'
        ? ['front']
        : cardToPlay.region === 'Back' || cardToPlay.region === 'Past'
          ? ['back']
          : ['front', 'back'];

  let hasLegalSlot = false;
  for (const row of candidateRows) {
    const slots = row === 'front' ? actorState.frontSlots : actorState.backSlots;
    const cap = getRowSlotCapacity(stateWithPay, actorState, row);
    const ignoresLimit = doesCardIgnoreSlotLimit(cardToPlay, row);
    if (ignoresLimit) {
      if (
        validateCardPlay(cardToPlay, actorState, row, slots.length, {
          fromHand: true,
          state: stateWithPay,
          excludeAbsorbInstanceId: destroySourceInstanceId,
        }).legal
      ) {
        hasLegalSlot = true;
        break;
      }
    } else {
      for (let sIdx = 0; sIdx < cap; sIdx++) {
        if ((slots[sIdx] ?? null) !== null || isSlotLocked(stateWithPay, actor, row, sIdx)) {
          continue;
        }
        if (
          validateCardPlay(cardToPlay, actorState, row, sIdx, {
            fromHand: true,
            state: stateWithPay,
            excludeAbsorbInstanceId: destroySourceInstanceId,
          }).legal
        ) {
          hasLegalSlot = true;
          break;
        }
      }
      if (hasLegalSlot) break;
    }
  }
  if (!hasLegalSlot) return false;

  const effPlayer =
    extraPayAmount > 0 && actorState.activePayDiscount
      ? {
          ...actorState,
          activePayDiscount: {
            ...actorState.activePayDiscount,
            amount: actorState.activePayDiscount.amount + extraPayAmount,
          },
        }
      : actorState;
  const effState =
    effPlayer === actorState
      ? stateWithPay
      : { ...stateWithPay, players: { ...stateWithPay.players, [actor]: effPlayer } };
  const effCost = getEffectivePlayCost(effState, effPlayer, cardToPlay);

  if (effCost.kingdomLv !== null && effCost.kingdomLv > actorState.resources.kingdomLv) {
    return false;
  }
  if (effCost.machineMaterial > actorState.resources.machineMaterial) return false;
  if (effCost.machinePower > getTotalAvailableMachinePower(actorState)) return false;
  if (effCost.arenaEitherCheerOrBoo > 0) {
    if (
      actorState.resources.arenaCheers < effCost.arenaEitherCheerOrBoo &&
      actorState.resources.arenaBoos < effCost.arenaEitherCheerOrBoo
    ) {
      return false;
    }
  } else if (
    effCost.arenaCheers > actorState.resources.arenaCheers ||
    effCost.arenaBoos > actorState.resources.arenaBoos
  ) {
    return false;
  }

  const reservedSet = new Set<number>([handIndex]);
  let otherHandCount = actorState.hand.length - 1;
  const setAsideUsed = Math.min(actorState.chroniteSetAsideCards.length, effCost.chroniteCn);
  const remCn = effCost.chroniteCn - setAsideUsed;
  const cnFromPool = Math.min(actorState.resources.chroniteCn, remCn);
  const reqDiscards = remCn - cnFromPool + (effCost.zalTax ?? 0) + effCost.extraDiscard;
  if (reqDiscards > otherHandCount) return false;
  otherHandCount -= reqDiscards;
  if (effCost.sorcererObliterate + effCost.reanimatorBury > otherHandCount) return false;

  if (effCost.geneAbsorb > 0) {
    let absorbUnits = 0;
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const bp = stateWithPay.players[pid];
      bp.frontSlots.forEach((inst, idx) => {
        if (
          !inst ||
          inst.instanceId === destroySourceInstanceId ||
          inst.controller !== actor ||
          isBoardCardInactive(inst) ||
          isSlotLocked(stateWithPay, pid, 'front', idx)
        ) {
          return;
        }
        absorbUnits += getAbsorbableUnitCountForInstance(inst);
      });
      bp.backSlots.forEach((inst, idx) => {
        if (
          !inst ||
          inst.instanceId === destroySourceInstanceId ||
          inst.controller !== actor ||
          isBoardCardInactive(inst) ||
          isSlotLocked(stateWithPay, pid, 'back', idx)
        ) {
          return;
        }
        absorbUnits += getAbsorbableUnitCountForInstance(inst);
      });
    }
    if (absorbUnits < effCost.geneAbsorb) return false;
  }

  if (effCost.sorcererMp > 0) {
    const mpCands = collectMpCostCandidates(actorState, reservedSet);
    const nonMpOther = actorState.hand.filter((c, i) => i !== handIndex && !c.isMpCard).length;
    const shortfall = Math.max(
      0,
      reqDiscards + effCost.sorcererObliterate + effCost.reanimatorBury - nonMpOther
    );
    if (mpCands.length - shortfall < effCost.sorcererMp) return false;
  }

  return true;
}

function hasBenefitingHandFollowUpForDiscount(
  state: MatchState,
  actor: PlayerId,
  mode: 'PAY' | 'GEN_TOKEN',
  payFilter: PayTargetFilter = 'ANY',
  payAmount = 1,
  destroySourceInstanceId?: string,
  cardCatalog?: Map<string, CardDefinition>
): boolean {
  const p = state.players[actor];
  if (mode === 'PAY' && p.activePayDiscount !== null) return false;
  if (mode === 'GEN_TOKEN' && p.pendingCostReduction !== null) return false;

  if (mode === 'GEN_TOKEN') {
    for (let i = 0; i < p.hand.length; i++) {
      const c = p.hand[i];
      if (cardBenefitsFromAvgCostDiscount(state, actor, c, mode, payFilter, payAmount)) {
        return true;
      }
    }
    return false;
  }

  const simPay: PayDiscount = {
    amount: payAmount,
    filter: payFilter,
    sourceName: 'sim-pay',
    sourceInstanceId: destroySourceInstanceId,
    destroySourceOnPay: Boolean(destroySourceInstanceId),
    lockedIn: true,
  };
  const stateWithPay: MatchState = {
    ...state,
    players: {
      ...state.players,
      [actor]: {
        ...p,
        activePayDiscount: simPay,
      },
    },
  };

  for (let i = 0; i < p.hand.length; i++) {
    const baseCard = p.hand[i];
    if (baseCard.isMpCard || baseCard.faceState === 'VOID' || baseCard.faceState === 'HUSK') {
      continue;
    }
    const variants: CardDefinition[] = [baseCard];
    if (
      hasFactionAccess(p, 'Chronites', 2, undefined, state) &&
      cardHasFaction(baseCard, 'Chronites') &&
      baseCard.linkedCardId &&
      cardCatalog?.has(baseCard.linkedCardId)
    ) {
      variants.push(cardCatalog.get(baseCard.linkedCardId)!);
    }

    for (const c of variants) {
      const baseCost = getEffectivePlayCost(state, p, c);
      if (baseCost.costReductionBlocked) continue;
      if (!doesCardMatchPayFilter(c, payFilter)) continue;

      const unlocksHigherKingdomLv =
        cardHasFaction(c, 'Kingdom') &&
        baseCost.kingdomLv !== null &&
        baseCost.kingdomLv > p.resources.kingdomLv &&
        baseCost.kingdomLv <= p.resources.kingdomLv + payAmount;
      const tangibleNonLvCostUnits =
        (baseCost.zalTax ?? 0) +
        baseCost.sorcererMp +
        baseCost.sorcererObliterate +
        baseCost.chroniteCn +
        baseCost.reanimatorBury +
        baseCost.geneAbsorb +
        Math.max(0, baseCost.machineMaterial - p.resources.machineMaterial) +
        Math.max(0, baseCost.machinePower - getTotalAvailableMachinePower(p)) +
        Math.max(0, baseCost.arenaCheers - p.resources.arenaCheers) +
        Math.max(0, baseCost.arenaBoos - p.resources.arenaBoos);

      const benefitsEnough = destroySourceInstanceId
        ? unlocksHigherKingdomLv ||
          (hasFactionAccess(p, 'Kingdom', 2, undefined, state) && tangibleNonLvCostUnits >= 2)
        : unlocksHigherKingdomLv ||
          (hasFactionAccess(p, 'Kingdom', 2, undefined, state) && tangibleNonLvCostUnits >= 1);

      if (
        benefitsEnough &&
        canPlayAndAffordCardUnderSimulatedPay(stateWithPay, actor, i, c, destroySourceInstanceId, 0)
      ) {
        return true;
      }

      // Check discounted `(Hand)` self-play spell (`PLAY_FIRESTORM_DISCOUNTED`)
      const script = getCardScript(c);
      const hasDiscountedHandSelfPlay = Boolean(
        script?.abilities?.some(
          (ab) =>
            ab.activationType === 'HAND' &&
            ab.ops.length === 1 &&
            ab.ops[0].op === 'PLAY_FIRESTORM_DISCOUNTED' &&
            (ab.allowedPhases.length === 0 || ab.allowedPhases.includes(state.phase))
        )
      );
      if (
        hasDiscountedHandSelfPlay &&
        baseCost.kingdomLv !== null &&
        baseCost.kingdomLv - 1 > p.resources.kingdomLv &&
        baseCost.kingdomLv - 1 - payAmount <= p.resources.kingdomLv &&
        canPlayAndAffordCardUnderSimulatedPay(stateWithPay, actor, i, c, destroySourceInstanceId, 1)
      ) {
        return true;
      }
    }
  }
  return false;
}

function hasReadyFreeCostDiscountBeforePlay(
  state: MatchState,
  actor: PlayerId,
  cardToPlay: CardDefinition,
  playingHandIdx: number
): boolean {
  if (state.phase !== 'G' && state.phase !== 'R') return false;
  const p = state.players[actor];
  const effCost = getEffectivePlayCost(state, p, cardToPlay);
  if (effCost.costReductionBlocked) return false;
  const savesTangibleCost =
    (effCost.zalTax !== null && effCost.zalTax >= 1) ||
    effCost.sorcererMp >= 1 ||
    effCost.sorcererObliterate >= 1 ||
    effCost.chroniteCn >= 1 ||
    effCost.reanimatorBury >= 1 ||
    effCost.geneAbsorb >= 1;
  if (!savesTangibleCost) return false;

  const controlled = [...p.frontSlots, ...p.backSlots].filter(
    (b): b is NonNullable<typeof b> =>
      b !== null && b.controller === actor && !b.effectsDisabled && !isBoardCardInactive(b)
  );

  // 1. Ready board `Generator Spell` (`G/R (Use): Destroy self -> -1 avg cost`)
  if (
    p.pendingCostReduction === null &&
    controlled.some((b) => isOneShotCostDiscountTokenSpell(b.card))
  ) {
    return true;
  }

  // 2. Ready board non-sacrificial `GRANT_PAY` ability (e.g. `Tax Collector`) under Kingdom [L2]+
  if (
    p.activePayDiscount === null &&
    cardToPlay.faction !== 'Kingdom' &&
    hasFactionAccess(p, 'Kingdom', 2, undefined, state)
  ) {
    const hasReadyPay = controlled.some((b) => {
      const script = getCardScript(b.card);
      if (!script?.abilities) return false;
      return script.abilities.some((ab) => {
        if (!ab.allowedPhases.includes(state.phase)) return false;
        if (ab.activationType === 'EXH' && b.exhausted) return false;
        if (ab.opt && (p.optUsed[`ability:${b.instanceId}:${ab.abilityId}`] ?? 0) >= 1) {
          return false;
        }
        const payOp = ab.ops.find((o) => o.op === 'GRANT_PAY');
        if (!payOp || payOp.op !== 'GRANT_PAY' || payOp.destroySelfAfter) return false;
        return doesCardMatchPayFilter(cardToPlay, payOp.filter);
      });
    });
    if (hasReadyPay) return true;
  }

  // 3. Free `0`-cost `Zal Mystic` in hand before playing a `T+1`/`T+2` Building with 0 non-Zal board cards!
  if (
    isBuildingCard(cardToPlay) &&
    p.buildingCostReductionUntilStartOf === null &&
    p.deck.length >= 2 &&
    !controlled.some((b) => !cardHasFaction(b.card, 'Zal'))
  ) {
    const openBack = countOpenBoardSlotsForRow(state, actor, 'back');
    const openFront = countOpenBoardSlotsForRow(state, actor, 'front');
    const totalOpen = openBack + openFront;
    const cardCanGoFront = isRowAllowedForCard(cardToPlay, 'front') && openFront >= 1;
    const hasSlotsForMysticAndBuilding =
      totalOpen >= 2 && (openBack >= 2 || (openBack >= 1 && cardCanGoFront) || openFront >= 2);
    if (hasSlotsForMysticAndBuilding) {
      const hasFreeMystic = p.hand.some((hc, idx) => {
        if (idx === playingHandIdx || hc.isMpCard || hc.faceState === 'VOID') return false;
        if (!isZalMysticCard(hc)) return false;
        const mCost = getEffectivePlayCost(state, p, hc);
        return (mCost.zalTax ?? 0) === 0 && mCost.extraDiscard === 0;
      });
      if (hasFreeMystic) return true;
    }
  }

  return false;
}

interface UnpaidPlayCostVulnerabilities {
  hasUnpaidEnemyPlay: boolean;
  fizzleTargetInstanceIds: Set<string>;
  minDamageToFizzle: Map<string, number>;
  vulnerableToHandTaxOrDiscard: boolean;
  maxIncomingThreat: number;
}

function computeUnpaidItemEffectiveCost(
  state: MatchState,
  item: PlayCardStackItem,
  ignoreBoardInstanceId?: string
) {
  const payerId: PlayerId = item.costOptions?.costPayer ?? item.actor;
  const basePayer = state.players[payerId];
  const stateToUse: MatchState = ignoreBoardInstanceId
    ? {
        ...state,
        players: {
          P1: {
            ...state.players.P1,
            frontSlots: state.players.P1.frontSlots.map((s) =>
              s?.instanceId === ignoreBoardInstanceId ? null : s
            ),
            backSlots: state.players.P1.backSlots.map((s) =>
              s?.instanceId === ignoreBoardInstanceId ? null : s
            ),
          },
          P2: {
            ...state.players.P2,
            frontSlots: state.players.P2.frontSlots.map((s) =>
              s?.instanceId === ignoreBoardInstanceId ? null : s
            ),
            backSlots: state.players.P2.backSlots.map((s) =>
              s?.instanceId === ignoreBoardInstanceId ? null : s
            ),
          },
        },
      }
    : state;

  const payerState = stateToUse.players[payerId];
  const rawCommittedPay: PayDiscount | null =
    item.committedPay !== undefined ? item.committedPay : basePayer.activePayDiscount;
  const committedPayAlive =
    rawCommittedPay !== null &&
    (!rawCommittedPay.destroySourceOnPay ||
      !rawCommittedPay.sourceInstanceId ||
      findBoardInstance(stateToUse, rawCommittedPay.sourceInstanceId) !== null);
  const effCommittedPay = committedPayAlive ? rawCommittedPay : null;
  const extraPayAmount = item.costOptions?.extraPayAmount ?? 0;
  const syntheticPay: PayDiscount | null =
    effCommittedPay || extraPayAmount > 0
      ? {
          amount:
            (effCommittedPay && doesCardMatchPayFilter(item.card, effCommittedPay.filter)
              ? effCommittedPay.amount
              : 0) + extraPayAmount,
          filter: 'ANY',
          sourceName: effCommittedPay?.sourceName ?? item.card.name,
        }
      : null;

  const payerForCalc = { ...payerState, activePayDiscount: syntheticPay };
  const calcState: MatchState = {
    ...stateToUse,
    players: { ...stateToUse.players, [payerId]: payerForCalc },
  };

  return getEffectivePlayCost(calcState, payerForCalc, item.card, {
    useAlternateCost: item.costOptions?.useAlternateCost,
    asPurityToken: Boolean(item.costOptions?.asPurityToken ?? item.playModeFlags?.asPurityToken),
    cnDiscount: item.costOptions?.cnDiscount,
    fromOutsideField: item.costOptions?.fromOutsideField ?? true,
  });
}

function analyzeUnpaidPlayCostVulnerabilities(
  state: MatchState,
  oppId: PlayerId,
  genome: BotGenome
): UnpaidPlayCostVulnerabilities {
  const fizzleTargetInstanceIds = new Set<string>();
  const minDamageToFizzle = new Map<string, number>();
  let hasUnpaidEnemyPlay = false;
  let vulnerableToHandTaxOrDiscard = false;
  let maxIncomingThreat = 0;

  const allPending = [...state.replyChain.items, ...state.resolutionQueue];
  const unpaidEnemyPlays = allPending.filter(
    (it): it is PlayCardStackItem =>
      it.kind === 'PLAY_CARD' && it.actor === oppId && !it.costsAlreadyPaid
  );
  if (unpaidEnemyPlays.length === 0) {
    return {
      hasUnpaidEnemyPlay: false,
      fizzleTargetInstanceIds,
      minDamageToFizzle,
      vulnerableToHandTaxOrDiscard: false,
      maxIncomingThreat: 0,
    };
  }

  const oppP = state.players[oppId];
  const oppDecl = getDeclaredFactionCount(oppP);

  const oppControlledBoard: Array<{
    pid: PlayerId;
    row: BoardRow;
    idx: number;
    inst: BoardCardInstance;
  }> = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    bp.frontSlots.forEach((inst, idx) => {
      if (inst && inst.controller === oppId) {
        oppControlledBoard.push({ pid, row: 'front', idx, inst });
      }
    });
    bp.backSlots.forEach((inst, idx) => {
      if (inst && inst.controller === oppId) {
        oppControlledBoard.push({ pid, row: 'back', idx, inst });
      }
    });
  }

  const recordFizzleTarget = (inst: BoardCardInstance, dmgNeeded?: number) => {
    fizzleTargetInstanceIds.add(inst.instanceId);
    const hp = getEffectiveBoardHp(inst);
    const reqDmg = dmgNeeded !== undefined ? dmgNeeded : (hp ?? 99);
    const prev = minDamageToFizzle.get(inst.instanceId);
    if (prev === undefined || reqDmg < prev) {
      minDamageToFizzle.set(inst.instanceId, Math.max(1, reqDmg));
    }
  };

  for (const item of unpaidEnemyPlays) {
    const isFree = Boolean(item.costOptions?.free ?? item.playModeFlags?.free);
    const fromOutsideField = item.costOptions?.fromOutsideField ?? true;
    const prior = lookupCardPrior(genome, item.card);
    const threatVal =
      4 +
      estimateMultiResourceCost(item.card, oppDecl) * 2.2 +
      (item.card.loyaltyLevel ?? 0) * 1.8 +
      Math.max(0, prior?.boardEngineBonus ?? 0) * 2.2;
    if (threatVal > maxIncomingThreat) maxIncomingThreat = threatVal;

    if (isFree) {
      if (fromOutsideField && oppP.hand.length === 0) {
        hasUnpaidEnemyPlay = true;
        vulnerableToHandTaxOrDiscard = true;
      }
      continue;
    }

    hasUnpaidEnemyPlay = true;
    const effCost = computeUnpaidItemEffectiveCost(state, item);

    // 1. Committed sacrificial Pay source (if destroyed/removed in Replies, Pay discount vanishes)
    if (item.committedPay?.destroySourceOnPay && item.committedPay.sourceInstanceId) {
      const paySourceFound = findBoardInstance(state, item.committedPay.sourceInstanceId);
      if (paySourceFound) {
        const costWithoutPay = computeUnpaidItemEffectiveCost(
          state,
          item,
          item.committedPay.sourceInstanceId
        );
        const totalMpAvail =
          getHandMpCardsCount(oppP) + oppP.resources.sorcererMp + getReserveMpForPlayer(oppP);
        if (
          (costWithoutPay.kingdomLv !== null &&
            costWithoutPay.kingdomLv > oppP.resources.kingdomLv) ||
          costWithoutPay.machineMaterial > oppP.resources.machineMaterial ||
          costWithoutPay.sorcererMp > totalMpAvail
        ) {
          recordFizzleTarget(paySourceFound.instance);
        }
      }
    }

    // 2. Passive board Pay / Play-Cost-Reduction providers
    for (const { inst } of oppControlledBoard) {
      if (inst.effectsDisabled || isBoardCardInactive(inst)) continue;
      const hooks = getEffectiveHooksForInstance(inst);
      if (
        hooks.some(
          (h) =>
            Boolean(h.getPassivePayDiscount) ||
            Boolean(h.getAlternateHandCost) ||
            Boolean(h.convertsAllControlledCostsToAbsorb)
        )
      ) {
        const costWithoutAura = computeUnpaidItemEffectiveCost(state, item, inst.instanceId);
        const totalStorePow = oppControlledBoard.reduce(
          (s, e) => s + Math.max(0, e.inst.customCounters?.storedPower ?? 0),
          0
        );
        const breaksAffordability =
          (costWithoutAura.kingdomLv !== null &&
            costWithoutAura.kingdomLv > oppP.resources.kingdomLv) ||
          costWithoutAura.machineMaterial > oppP.resources.machineMaterial ||
          costWithoutAura.machinePower > oppP.resources.machinePower + totalStorePow ||
          costWithoutAura.arenaCheers > oppP.resources.arenaCheers ||
          costWithoutAura.arenaBoos > oppP.resources.arenaBoos;
        if (breaksAffordability) {
          recordFizzleTarget(inst);
        }
      }
    }

    // 3. Gene Hunters Absorb fodder (A#)
    if (effCost.geneAbsorb > 0) {
      const eligibleAbsorb = oppControlledBoard.filter(
        ({ pid, row, idx, inst }) =>
          inst.instanceId !== item.costOptions?.excludeAbsorbInstanceId &&
          !isBoardCardInactive(inst) &&
          !isSlotLocked(state, pid, row, idx)
      );
      const totalAbsorb = eligibleAbsorb.reduce(
        (sum, e) => sum + getAbsorbableUnitCountForInstance(e.inst),
        0
      );
      for (const { inst } of eligibleAbsorb) {
        const units = getAbsorbableUnitCountForInstance(inst);
        if (totalAbsorb - units < effCost.geneAbsorb) {
          recordFizzleTarget(inst);
        }
      }
    }

    // 4. Sorcerers Reserve MP providers (MP#)
    const nonCnHandNeeded =
      (effCost.zalTax ?? 0) +
      effCost.extraDiscard +
      effCost.sorcererObliterate +
      effCost.reanimatorBury;
    const minCnFromHand = Math.max(
      0,
      effCost.chroniteCn - oppP.resources.chroniteCn - (oppP.chroniteSetAsideCards?.length ?? 0)
    );
    const totalHandCardsForNonMp = minCnFromHand + nonCnHandNeeded;

    if (effCost.sorcererMp > 0) {
      const handMpCount = getHandMpCardsCount(oppP);
      const nonMpHandCount = oppP.hand.length - handMpCount;
      const handMpConsumedByOtherCosts = Math.max(0, totalHandCardsForNonMp - nonMpHandCount);
      const freeNonReserveMp =
        Math.max(0, handMpCount - handMpConsumedByOtherCosts) + oppP.resources.sorcererMp;
      const reserveNeeded = Math.max(0, effCost.sorcererMp - freeNonReserveMp);
      if (reserveNeeded > 0) {
        const totalReserve = getReserveMpForPlayer(oppP);
        for (const { inst } of oppControlledBoard) {
          if (inst.effectsDisabled) continue;
          const rHook = getEffectiveHooksForInstance(inst).find((h) => Boolean(h.getReserveMp));
          const rUnits = rHook?.getReserveMp ? Math.max(0, rHook.getReserveMp(inst)) : 0;
          if (rUnits <= 0) continue;
          if (totalReserve - rUnits < reserveNeeded) {
            const minDmg = totalReserve - reserveNeeded + 1;
            recordFizzleTarget(inst, minDmg);
          }
        }
      }
    }

    // 5. Machines Stored Power providers (P#)
    if (effCost.machinePower > oppP.resources.machinePower) {
      const storeNeeded = effCost.machinePower - oppP.resources.machinePower;
      const totalStored = oppControlledBoard.reduce(
        (sum, e) => sum + Math.max(0, e.inst.customCounters?.storedPower ?? 0),
        0
      );
      for (const { inst } of oppControlledBoard) {
        const stored = Math.max(0, inst.customCounters?.storedPower ?? 0);
        if (stored > 0 && totalStored - stored < storeNeeded) {
          recordFizzleTarget(inst);
        }
      }
    }

    // 6. Tight Hand-Count Threshold (CN / Extra Discard / Zal Tax / OB / Bury / Hand MP)
    const minHandMpNeeded = Math.max(
      0,
      effCost.sorcererMp - oppP.resources.sorcererMp - getReserveMpForPlayer(oppP)
    );
    const totalMinHandRequired = totalHandCardsForNonMp + minHandMpNeeded;
    if (
      oppP.hand.length <= totalMinHandRequired &&
      (totalMinHandRequired > 0 || (fromOutsideField && oppP.extraDiscardCostUntilStartOf === null))
    ) {
      vulnerableToHandTaxOrDiscard = true;
    }
  }

  return {
    hasUnpaidEnemyPlay,
    fizzleTargetInstanceIds,
    minDamageToFizzle,
    vulnerableToHandTaxOrDiscard,
    maxIncomingThreat,
  };
}

function canEffectRemoveOrFizzleEnabler(
  state: MatchState,
  effLow: string,
  ops: EffectOp[] | undefined,
  vuln: UnpaidPlayCostVulnerabilities
): boolean {
  if (!vuln.hasUnpaidEnemyPlay) return false;
  if (vuln.fizzleTargetInstanceIds.size > 0) {
    const hasHardRemovalText =
      effLow.includes('destroy') ||
      effLow.includes('obliterate') ||
      effLow.includes('sideline') ||
      effLow.includes('return') ||
      effLow.includes('herald') ||
      effLow.includes('banish') ||
      effLow.includes('convert');
    if (hasHardRemovalText) {
      for (const instId of vuln.fizzleTargetInstanceIds) {
        const f = findBoardInstance(state, instId);
        if (!f) continue;
        const hooks = getEffectiveHooksForInstance(f.instance);
        if (hooks.some((h) => h.immuneToAllCardEffects)) continue;
        return true;
      }
    }
    const dmgMatch = /deal\s+(\d+)/.exec(effLow);
    const opMaxDmg = (ops ?? []).reduce((mx, o) => {
      if (o.op === 'DEAL_DAMAGE' && typeof o.amount === 'number') {
        return Math.max(mx, o.amount);
      }
      return mx;
    }, dmgMatch ? parseInt(dmgMatch[1], 10) : 0);
    if (opMaxDmg > 0) {
      for (const [instId, minDmg] of vuln.minDamageToFizzle.entries()) {
        if (opMaxDmg >= minDmg && findBoardInstance(state, instId) !== null) {
          return true;
        }
      }
    }
  }
  if (vuln.vulnerableToHandTaxOrDiscard) {
    if (
      effLow.includes('opponent discards') ||
      effLow.includes('additional card') ||
      effLow.includes('discard an additional') ||
      effLow.includes('subjugate')
    ) {
      return true;
    }
  }
  return false;
}

function scoreHeraldFaceOption(
  state: MatchState,
  actor: PlayerId,
  fieldOwner: PlayerId,
  faceCard: CardDefinition,
  heraldOptions: Record<string, unknown> | undefined,
  genome: BotGenome
): number {
  const fieldP = state.players[fieldOwner];
  const enemyOfFieldOwner = otherPlayer(fieldOwner);
  const enemyP = state.players[enemyOfFieldOwner];

  const isFree = Boolean(heraldOptions?.forFree ?? heraldOptions?.free);
  const cnDiscount =
    typeof heraldOptions?.cnDiscount === 'number' ? heraldOptions.cnDiscount : 0;
  const setAtk = typeof heraldOptions?.setAtk === 'number' ? heraldOptions.setAtk : undefined;
  const setHp = typeof heraldOptions?.setHp === 'number' ? heraldOptions.setHp : undefined;
  const entersExhausted = Boolean(heraldOptions?.exhausted);
  const skipPlayEffects = Boolean(heraldOptions?.skipPlayEffects);
  const effectsDisabled = Boolean(heraldOptions?.effectsDisabled);
  const fromInstanceId =
    typeof heraldOptions?.fromInstanceId === 'string' ? heraldOptions.fromInstanceId : undefined;
  const customFlags = heraldOptions?.customFlags as Record<string, boolean> | undefined;
  const removeFromGameAfterPlay = Boolean(customFlags?.removeFromGameAfterPlay);

  const destRow: BoardRow =
    faceCard.region === 'Future' || faceCard.region === 'Front' ? 'front' : 'back';

  if (!isFree) {
    const check = validateCardPlay(faceCard, fieldP, destRow, 0, {
      state,
      forHerald: true,
      cnDiscount,
      excludeAbsorbInstanceId: fromInstanceId,
      ignoreLoyaltyCheck: (faceCard.originalOwner ?? fieldOwner) !== fieldOwner,
    });
    if (!check.legal) {
      return fieldOwner === actor ? -160 : 160;
    }
  }

  const rowCap = getRowSlotCapacity(state, fieldP, destRow);
  const rawSlots = destRow === 'front' ? fieldP.frontSlots : fieldP.backSlots;
  const occupiedCount = rawSlots.filter(
    (s) =>
      s !== null &&
      s.instanceId !== fromInstanceId &&
      !doesInstanceIgnoreSlotLimit(s, destRow)
  ).length;
  const openSlotsInDestRow = Math.max(0, rowCap - occupiedCount);
  const ignoresLimit = doesCardIgnoreSlotLimit(faceCard, destRow, customFlags);
  const fullRowWillDestroyAfterPlay = !ignoresLimit && openSlotsInDestRow === 0;
  const willLeaveImmediately = removeFromGameAfterPlay || fullRowWillDestroyAfterPlay;

  const eff = (faceCard.effects ?? '').toLowerCase();
  const script = getCardScript(faceCard);

  // 1. Immediate `(Play)` effect value for `fieldOwner`
  let onPlayScore = 0;
  if (!skipPlayEffects && !effectsDisabled) {
    const hasOnPlay = eff.includes('(play):') || Boolean(script?.onPlay && script.onPlay.length > 0);
    const isAgingOnlyOnPlay =
      eff.includes('(play): if this card was played via aging') ||
      (eff.includes('if this card was aged') && !eff.includes('draw') && !eff.includes('herald'));
    if (hasOnPlay && !isAgingOnlyOnPlay) {
      const enemyBoardCount = [...enemyP.frontSlots, ...enemyP.backSlots].filter(Boolean).length;
      const ownChroniteBoardCount = [...fieldP.frontSlots, ...fieldP.backSlots].filter(
        (b) => b !== null && b.instanceId !== fromInstanceId && instHasFaction(b, 'Chronites')
      ).length;
      if (eff.includes('draw 2') || eff.includes('draw two')) onPlayScore += 16;
      else if (eff.includes('draw 1') || eff.includes('draw a card')) onPlayScore += 8.5;

      if (eff.includes('herald')) onPlayScore += 11;
      if (
        eff.includes('destroy') ||
        eff.includes('obliterate') ||
        eff.includes('banish') ||
        eff.includes('return')
      ) {
        onPlayScore += enemyBoardCount > 0 ? 13 : 2;
      }
      if (eff.includes('deal ')) {
        onPlayScore += enemyBoardCount > 0 || enemyP.life <= 6 ? 11.5 : 4.5;
      }
      if (eff.includes('age') || eff.includes('revert')) {
        onPlayScore += ownChroniteBoardCount > 0 ? 8 : 2.5;
      }
      if (eff.includes('unexhaust') && !eff.includes('exhaust this card')) {
        onPlayScore += 5.5;
      }
      if (eff.includes('exhaust this card') && !entersExhausted && !willLeaveImmediately) {
        onPlayScore -= 2.5;
      }
      if (onPlayScore === 0) {
        onPlayScore += 6.5;
      }
    }
  }

  // 2. Staying-on-board body, engine, & row fit value (0 if card leaves right after `(Play)`)
  let boardBodyScore = 0;
  if (!willLeaveImmediately && !(isSpellCard(faceCard) && faceCard.dur === 0)) {
    const effAtk = setAtk ?? faceCard.atk ?? 0;
    const effHp = setHp ?? faceCard.hp ?? 0;
    const effDur = faceCard.dur;

    if (destRow === 'front') {
      boardBodyScore += effAtk * (entersExhausted ? 1.8 : 2.6) + effHp * 1.65;
      const ownFrontBlockers = countActiveFrontBlockersForPlayer(state, fieldOwner);
      const enemyAtk = computeOpponentBoardAttackStats(state, enemyOfFieldOwner).totalAtk;
      if (ownFrontBlockers === 0 && effHp >= 1 && enemyAtk >= 2) {
        boardBodyScore += 4.5;
      }
    } else {
      const canPastAttack = hasFactionAccess(fieldP, 'Chronites', 2, undefined, state);
      boardBodyScore += effAtk * (canPastAttack ? (entersExhausted ? 1.5 : 2.15) : 0.7) + effHp * 1.45;
    }

    if (!effectsDisabled) {
      const prior = lookupCardPrior(genome, faceCard);
      boardBodyScore += Math.max(0, prior?.boardEngineBonus ?? 0) * 2.6;
      if (script?.abilities && script.abilities.length > 0) boardBodyScore += 4.5;
      if (script?.phaseAuto) boardBodyScore += 5.5;
      if (script?.hooks && Object.keys(script.hooks).length > 0) boardBodyScore += 3.2;
      if (effDur !== null && effDur > 0) {
        boardBodyScore += Math.min(effDur, 4) * 1.15;
      }
    }
  }

  // 3. Remaining paid cost penalty when not free
  let costPenalty = 0;
  if (!isFree) {
    const effCost = getEffectivePlayCost(state, fieldP, faceCard, {
      cnDiscount,
      fromOutsideField: !fromInstanceId,
    });
    const netCn = effCost.chroniteCn;
    const netOther =
      (effCost.zalTax ?? 0) +
      effCost.extraDiscard +
      effCost.sorcererMp +
      effCost.sorcererObliterate +
      effCost.reanimatorBury +
      effCost.geneAbsorb;
    costPenalty = (netCn + netOther) * 2.2;
  }

  const totalFaceVal = onPlayScore + boardBodyScore - costPenalty;
  return fieldOwner === actor ? 35 + totalFaceVal : 35 - totalFaceVal;
}

function hasOpenSlotOnOwnerBoardForMerchant(
  state: MatchState,
  ownerId: PlayerId,
  card: CardDefinition
): boolean {
  const ownerP = state.players[ownerId];
  const candidateRows: BoardRow[] =
    card.region === 'Front' || card.region === 'Future'
      ? ['front']
      : card.region === 'Back' || card.region === 'Past'
        ? ['back']
        : isMinionCard(card)
          ? ['front', 'back']
          : ['back', 'front'];
  for (const row of candidateRows) {
    const cap = getRowSlotCapacity(state, ownerP, row);
    const slots = row === 'front' ? ownerP.frontSlots : ownerP.backSlots;
    const occupied = slots.filter(
      (s) => s !== null && !doesInstanceIgnoreSlotLimit(s, row)
    ).length;
    if (occupied < cap) return true;
  }
  return false;
}

function scoreZalMerchantSingleFace(
  state: MatchState,
  actor: PlayerId,
  handOwner: PlayerId,
  handIdx: number,
  card: CardDefinition,
  genome: BotGenome
): number {
  if (!card || card.isMpCard || card.faceState === 'VOID' || isCantPlayFromHandCard(card)) {
    return -100;
  }
  if (!hasOpenSlotOnOwnerBoardForMerchant(state, handOwner, card)) return -90;

  const actorP = state.players[actor];
  const opp = otherPlayer(actor);
  const oppP = state.players[opp];
  const effCost = getEffectivePlayCost(state, actorP, card);
  const avgRed = effCost.costReductionBlocked ? 0 : 1;

  const needLv =
    effCost.kingdomLv !== null ? Math.max(0, effCost.kingdomLv - avgRed) : null;
  const needMat =
    effCost.machineMaterial > 0 ? Math.max(0, effCost.machineMaterial - avgRed) : 0;
  const needPow =
    effCost.machinePower > 0 ? Math.max(0, effCost.machinePower - avgRed) : 0;
  const needCheers =
    effCost.arenaCheers > 0 ? Math.max(0, effCost.arenaCheers - avgRed) : 0;
  const needBoos =
    effCost.arenaBoos > 0 ? Math.max(0, effCost.arenaBoos - avgRed) : 0;
  const needEither =
    effCost.arenaEitherCheerOrBoo > 0
      ? Math.max(0, effCost.arenaEitherCheerOrBoo - avgRed)
      : 0;
  const needMp =
    effCost.sorcererMp > 0 ? Math.max(0, effCost.sorcererMp - avgRed) : 0;
  const needObl =
    effCost.sorcererObliterate > 0 ? Math.max(0, effCost.sorcererObliterate - avgRed) : 0;
  const needCn =
    effCost.chroniteCn > 0 ? Math.max(0, effCost.chroniteCn - avgRed) : 0;
  const needBury =
    effCost.reanimatorBury > 0 ? Math.max(0, effCost.reanimatorBury - avgRed) : 0;
  const needAbsorb =
    effCost.geneAbsorb > 0 ? Math.max(0, effCost.geneAbsorb - avgRed) : 0;
  const needTax =
    effCost.zalTax !== null ? Math.max(0, effCost.zalTax - avgRed) : 0;
  const needExtraDiscard = effCost.extraDiscard;

  const totalPow = getTotalAvailableMachinePower(actorP);
  const canPayEither =
    needEither === 0 ||
    actorP.resources.arenaCheers >= needEither ||
    actorP.resources.arenaBoos >= needEither;
  if (
    actorP.resources.machineMaterial < needMat ||
    totalPow < needPow ||
    (needLv !== null && actorP.resources.kingdomLv < needLv) ||
    actorP.resources.arenaCheers < needCheers ||
    actorP.resources.arenaBoos < needBoos ||
    !canPayEither
  ) {
    return -95;
  }

  const nonHandMp = actorP.resources.sorcererMp + Math.max(0, getManaBatteryReserveHp(actorP) - 1);
  const handMpTotal = actorP.hand.filter(
    (hc, idx) => hc.isMpCard && !(handOwner === actor && idx === handIdx)
  ).length;
  if (nonHandMp + handMpTotal < needMp) return -95;
  const handMpUsed = Math.max(0, needMp - nonHandMp);

  const setAsideUsed = Math.min(actorP.chroniteSetAsideCards.length, needCn);
  const remCn = needCn - setAsideUsed;
  const cnUnpaid = Math.max(0, remCn - actorP.resources.chroniteCn);

  const totalHandCostCards = cnUnpaid + needTax + needExtraDiscard + needBury + needObl;
  const spareHandCards =
    actorP.hand.length - (handOwner === actor ? 1 : 0) - handMpUsed;
  if (spareHandCards < totalHandCostCards) return -95;

  if (needAbsorb > 0) {
    let absorbUnits = 0;
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      for (const b of [...state.players[pid].frontSlots, ...state.players[pid].backSlots]) {
        if (!b || b.controller !== actor || isBoardCardInactive(b)) continue;
        absorbUnits += getAbsorbableUnitCountForInstance(b);
      }
    }
    if (absorbUnits < needAbsorb) return -95;
  }

  const script = getCardScript(card);
  const hasOnPlay = Boolean(script?.onPlay && script.onPlay.length > 0);
  const eff = (card.effects ?? '').toLowerCase();

  // Mode B: Disrupting a publicly revealed opponent hand card (`card.revealedInHand === true`)
  if (handOwner !== actor) {
    if (!card.revealedInHand) return -45;
    const totalRemainingPaid =
      needMat +
      needPow +
      needCheers +
      needBoos +
      needEither +
      needMp +
      needCn +
      needAbsorb +
      totalHandCostCards;
    if (totalRemainingPaid > 0) return -70;
    if (!hasOnPlay) return -90;
    if (isSpellCard(card)) {
      const hasOngoingSpellEngine =
        Boolean(script?.abilities && script.abilities.length > 0) || Boolean(script?.phaseAuto);
      if (card.dur === 0 || card.dur === null || !hasOngoingSpellEngine) {
        return 66 + estimateMultiResourceCost(card, getDeclaredFactionCount(oppP)) * 6;
      }
      // Even on finite-DUR `(Play)` spells like Materialize / Strengthen, stripping their initial `(Play)` saves 1 trigger!
      if (eff.includes('(play): draw') || eff.includes('(play): increase') || eff.includes('give prize')) {
        return 56;
      }
    }
    // Minions whose combat threat comes from `(Play)` (e.g. `Zal Noble` 0/2 gaining +3 ATK on `(Play)` -> bricks as 0/2!)
    const isPlayDependentZeroAtkBrick =
      (card.atk ?? 0) === 0 && eff.includes('(play):') && eff.includes('gain') && eff.includes('atk');
    if (isPlayDependentZeroAtkBrick) {
      return 68;
    }
    const bodyStats = (card.atk ?? 0) + (card.hp ?? 0);
    const hasBoardPresence =
      Boolean(script?.abilities && script.abilities.length > 0) || Boolean(script?.phaseAuto);
    if (bodyStats <= 3 && !hasBoardPresence) {
      return 54;
    }
    return -90;
  }

  // Mode A: Cheating our own hand card onto our field at `-1` avg cost (skipping `(Play)`)
  if (isSpellCard(card) && card.dur === 0) return -95;

  const oppLowTwoHp = [...oppP.frontSlots, ...oppP.backSlots].filter(
    (b) => b !== null && getEffectiveBoardHp(b) !== null && (getEffectiveBoardHp(b) ?? 99) <= 2
  ).length;
  const oppLowOneHp = [...oppP.frontSlots, ...oppP.backSlots].filter(
    (b) => b !== null && getEffectiveBoardHp(b) !== null && (getEffectiveBoardHp(b) ?? 99) <= 1
  ).length;
  const ownFragileUnits = [...actorP.frontSlots, ...actorP.backSlots].filter(
    (b) => b !== null && (getEffectiveBoardHp(b) ?? 99) <= 2
  ).length;
  const ownCrowds = actorP.backSlots.filter((b) => isCrowdMember(b)).length;
  const isDownsideOnPlay =
    eff.includes('(play): exhaust this card') ||
    (eff.includes('deal 1 to two other') && ownFragileUnits >= 1) ||
    (eff.includes('destroy a card with 2 or less hp') && oppLowTwoHp === 0) ||
    (eff.includes('obliterate a card with 2 or less hp') && oppLowTwoHp === 0) ||
    eff.includes('more than 1 hp or more than 1 dur, destroy this card') ||
    (eff.includes('1 or less hp') && eff.includes('destroy 3') && oppLowOneHp <= 1) ||
    (isArenaSelfWipeCrowdRefillFinisher(card) && ownCrowds >= 3);
  const isNeutralAgingOnlyOnPlay =
    eff.includes('(play): if this card was played via aging') ||
    eff.includes('(play): unexhaust this card. gain 2 dur if this card was aged');

  if (hasOnPlay && !isDownsideOnPlay && !isNeutralAgingOnlyOnPlay) {
    return -85;
  }

  if (isZalArenaCard(card) && Boolean(getCardScript(card)?.hooks?.blocksOwnNaturalAttacks)) {
    const ownAttackingUnits = [...actorP.frontSlots, ...actorP.backSlots].filter(
      (b): b is NonNullable<typeof b> =>
        b !== null && !isBoardCardInactive(b) && (getEffectiveBoardAtk(state, actor, b) ?? 0) >= 1
    );
    const ownTotalAtk = ownAttackingUnits.reduce(
      (sum, b) => sum + (getEffectiveBoardAtk(state, actor, b) ?? 0),
      0
    );
    const oppTotalAtk = computeOpponentBoardAttackStats(state, opp).totalAtk;
    if (ownAttackingUnits.length >= 2 && ownTotalAtk > oppTotalAtk && ownTotalAtk >= 3) {
      return -45;
    }
  }

  const rawAvg = computeCardAverageCost(card, getDeclaredFactionCount(actorP));
  const savedCost =
    avgRed > 0 &&
    (rawAvg >= 1 ||
      (effCost.zalTax ?? 0) >= 1 ||
      effCost.sorcererMp >= 1 ||
      effCost.chroniteCn >= 1 ||
      effCost.reanimatorBury >= 1 ||
      effCost.geneAbsorb >= 1 ||
      effCost.sorcererObliterate >= 1 ||
      effCost.machinePower >= 1 ||
      effCost.arenaCheers + effCost.arenaBoos + effCost.arenaEitherCheerOrBoo >= 1)
      ? 1
      : 0;
  const bypassesLoyalty = isUnplayableOffFactionCard(state, actorP, card);
  if (savedCost === 0 && !bypassesLoyalty && !isDownsideOnPlay) {
    return -25;
  }

  const prior = lookupCardPrior(genome, card);
  return (
    50 +
    savedCost * 10 +
    (bypassesLoyalty ? 12 : 0) +
    (isDownsideOnPlay ? 14 : 0) +
    (prior?.boardEngineBonus ?? 0) * 2.5 +
    ((card.atk ?? 0) + (card.hp ?? 0)) * 1.4 -
    totalHandCostCards * 2.5
  );
}

function scoreZalMerchantHandCandidate(
  state: MatchState,
  actor: PlayerId,
  handOwner: PlayerId,
  handIdx: number,
  genome: BotGenome,
  cardCatalog?: Map<string, CardDefinition>,
  chosenSideOverride?: 'PAST' | 'FUTURE'
): number {
  const ownerP = state.players[handOwner];
  const rawCard = ownerP.hand[handIdx];
  if (!rawCard || rawCard.isMpCard || rawCard.faceState === 'VOID') return -100;

  if (
    cardHasFaction(rawCard, 'Chronites') &&
    rawCard.linkedCardId &&
    cardCatalog?.has(rawCard.linkedCardId) &&
    hasFactionAccess(ownerP, 'Chronites', 2, undefined, state)
  ) {
    const linked = cardCatalog.get(rawCard.linkedCardId)!;
    const rawIsFuture = rawCard.region === 'Future' || rawCard.region === 'Front';
    const pastFace: CardDefinition = rawIsFuture
      ? { ...linked, revealedInHand: rawCard.revealedInHand, originalOwner: rawCard.originalOwner }
      : rawCard;
    const futureFace: CardDefinition = rawIsFuture
      ? rawCard
      : { ...linked, revealedInHand: rawCard.revealedInHand, originalOwner: rawCard.originalOwner };
    if (chosenSideOverride === 'PAST') {
      return scoreZalMerchantSingleFace(state, actor, handOwner, handIdx, pastFace, genome);
    }
    if (chosenSideOverride === 'FUTURE') {
      return scoreZalMerchantSingleFace(state, actor, handOwner, handIdx, futureFace, genome);
    }
    const pastSc = scoreZalMerchantSingleFace(state, actor, handOwner, handIdx, pastFace, genome);
    const futSc = scoreZalMerchantSingleFace(state, actor, handOwner, handIdx, futureFace, genome);
    return Math.max(pastSc, futSc);
  }

  return scoreZalMerchantSingleFace(state, actor, handOwner, handIdx, rawCard, genome);
}

function isProtectedUniqueZalControlOrEngineInHand(
  card: CardDefinition,
  hand: CardDefinition[]
): boolean {
  if (card.isMpCard || card.faceState === 'VOID' || card.faceState === 'HUSK') return false;
  const baseId = (card.originalFace ?? card).id;
  let copies = 0;
  for (let i = 0; i < hand.length; i++) {
    const hc = hand[i];
    if (!hc.isMpCard && hc.faceState !== 'VOID' && (hc.originalFace ?? hc).id === baseId) {
      copies += 1;
    }
  }
  if (copies >= 2) return false;
  const eff = (card.effects ?? '').toLowerCase();
  return (
    isZalPurityCard(card) ||
    isZalChimeraCard(card) ||
    isZalMerchantCard(card) ||
    isZalSubjugateCard(card) ||
    isZalOutlawCard(card) ||
    isZalManipulateCard(card) ||
    isZalMonolithCard(card) ||
    (card.faction === 'Zal' &&
      (eff.includes('draw 2') || eff.includes('create a 0 cost')))
  );
}

function preScorePromptCandidate(
  state: MatchState,
  actor: PlayerId,
  cand: PromptCandidate,
  harmful: boolean,
  genome: BotGenome,
  matchup?: MatchupContext,
  options?: {
    isOwnFieldBury?: boolean;
    isOwnExhaustCost?: boolean;
    isOwnFieldAttachCost?: boolean;
    isGsReanimatorDiscard?: boolean;
    isOwnSacrificeForHpDamage?: boolean;
    isEncoreSidelineStep?: boolean;
    isEncoreHeadlineStep?: boolean;
    isMimicCopyTarget?: boolean;
    isDeckToAbsorbTutor?: boolean;
    isSelfReanimate?: boolean;
    isOneHpOnlyReanimate?: boolean;
    isOwnFrontToHusk?: boolean;
    isExhaustTargetPrompt?: boolean;
    isSilenceOrFreezePrompt?: boolean;
    isFreezeAlso?: boolean;
    isPositiveDurModifyPrompt?: boolean;
    isZalCellBanishPrompt?: boolean;
    isSidelineTargetPrompt?: boolean;
    isHeadlineTargetPrompt?: boolean;
    isFreeHeadlinePrompt?: boolean;
    isSidelineFromHandPrompt?: boolean;
    isOpeningAttackPrompt?: boolean;
    isManeaterTargetPrompt?: boolean;
    isManeaterOwnSacrificePrompt?: boolean;
    isArenaCombatantTutorPrompt?: boolean;
    isArenaCrowdTutorPrompt?: boolean;
    isArenaClownSummonPrompt?: boolean;
    isArenaCrowdFromDiscardPrompt?: boolean;
    isUnexhaustTargetPrompt?: boolean;
    isPermanentBuffPrompt?: boolean;
    dealDamageAmount?: number;
    buildingBonusDamage?: boolean;
    sourceInstanceId?: string | null;
  }
): number {
  const opp = otherPlayer(actor);
  const ref = cand.ref;
  const w = genome.weights;

  if (ref.kind === 'PLAYER') {
    if (harmful) {
      if (ref.playerId === opp) {
        const stratMode = matchup?.strategicPosture?.mode;
        const pingBoost =
          stratMode === 'TWO_TURN_LETHAL_SETUP'
            ? 26 * Math.max(0.8, w.faceVsBoardAggroBonus)
            : matchup?.selfProfile.archetype === 'PING' || stratMode === 'BEATDOWN'
              ? 18 * w.faceVsBoardAggroBonus
              : 0;
        return 30 + Math.max(0, 10 - state.players[opp].life) * 3 + pingBoost;
      }
      return -100;
    }
    return ref.playerId === actor ? 25 + Math.max(0, 10 - state.players[actor].life) * 3 : -80;
  }

  if (ref.kind === 'BOARD_CARD') {
    // Own-field attach/scoop cost (e.g., Whirling Golem G/R Use "Attach up to 5 cards on your field"):
    // Never cannibalize active minions/buildings/engines; only siphon genuinely spare attached MP
    // or cheap/expiring tokens when the host actually needs burst ammo!
    if (options?.isOwnFieldAttachCost) {
      const hostInst = options.sourceInstanceId
        ? findBoardInstance(state, options.sourceInstanceId)?.instance
        : undefined;
      const hostNeedsAmmo = (hostInst?.attachedMp.length ?? 0) < 2;
      if (ref.instanceId.startsWith('field-att-mp:')) {
        const [, mpHostId] = ref.instanceId.split(':');
        const mpHost = mpHostId ? findBoardInstance(state, mpHostId)?.instance : undefined;
        if (!mpHost) return -10;
        const desiredOnHost = Math.max(1, getDesiredSorcererAttachCount(mpHost.card));
        if (mpHost.attachedMp.length > desiredOnHost && hostNeedsAmmo) {
          return 6;
        }
        return mpHost.attachedMp.length <= 1 ? -28 : -10;
      }
      if (ref.instanceId.startsWith('field-att-abs:') || ref.instanceId.startsWith('field-att-act:')) {
        return -14;
      }
      const foundOwn = findBoardInstance(state, ref.instanceId);
      if (!foundOwn) return -10;
      const ownInst = foundOwn.instance;
      if (options.sourceInstanceId && ref.instanceId === options.sourceInstanceId) return -80;
      const ownThreat = quickBoardThreat(state, foundOwn.playerId, ref.instanceId, genome);
      const isExpendableToken =
        ownInst.card.faceState === 'HUSK' ||
        ownInst.card.faceState === 'DRONE' ||
        (ownInst.currentDur !== null && ownInst.currentDur <= 1 && (getEffectiveBoardAtk(state, actor, ownInst) ?? 0) === 0);
      if (isExpendableToken && hostNeedsAmmo) {
        return 5;
      }
      if (isBoardCardInactive(ownInst) && getDesiredSorcererAttachCount(ownInst.card) <= 1 && hostNeedsAmmo) {
        return 3;
      }
      return -14 - ownThreat * 2.2;
    }

    const found = findBoardInstance(state, ref.instanceId);
    if (!found) return 0;
    const inst = found.instance;
    const isEnemy = found.playerId === opp;
    const threat = quickBoardThreat(state, found.playerId, ref.instanceId, genome);

    // Special handling for voluntary own-field Bury prompts (e.g., Immortal Mausoleum R Use):
    // Strongly prefer Living minions (ONLY when a Living Bury-draw is still unused this turn!) or cheap
    // tokens, NEVER self-burying our sole/needed Front blocker against enemy attackers or core engines!
    if (options?.isOwnFieldBury && !isEnemy) {
      let buryScore = 15 - threat * 1.6;
      const pSelf = state.players[actor];
      const maxLivingDraws = hasFactionAccess(pSelf, 'Reanimators', 4, undefined, state) ? 2 : 1;
      const canProcLiving = (pSelf.livingBuryDrawsThisTurn ?? 0) < maxLivingDraws;
      const livingReshuffleRisk =
        w.reanimatorsReshuffleRiskPenalty > 0 &&
        state.activePlayer === actor &&
        pSelf.discard.length >= 8 &&
        pSelf.deck.length <= 2;
      if (inst.card.hasLiving) {
        if (livingReshuffleRisk) {
          buryScore -= 30;
        } else if (canProcLiving) {
          buryScore += 28 + w.reanimatorsLivingBuryBonus * 2.5;
        } else if (pSelf.life <= 3) {
          buryScore += 4;
        }
      }
      if (inst.card.faceState === 'HUSK' || inst.card.faceState === 'DRONE') {
        buryScore += 10;
      }
      const ownFrontBlockers = countActiveFrontBlockersForPlayer(state, actor);
      const { totalAtk: oppTotalAtk, attackerCount: oppAttackerCount } =
        computeOpponentBoardAttackStats(state, opp);
      if (
        inst.row === 'front' &&
        (getEffectiveBoardHp(inst) ?? 0) > 0 &&
        oppTotalAtk > 0 &&
        pSelf.life > 1
      ) {
        if (ownFrontBlockers <= 1) {
          buryScore -= 58;
        } else if (ownFrontBlockers === 2 && (oppTotalAtk >= 3 || oppAttackerCount >= 2)) {
          buryScore -= 34;
        }
      }
      const prior = lookupCardPrior(genome, inst.card);
      if (prior?.boardEngineBonus && prior.boardEngineBonus > 0) {
        buryScore -= prior.boardEngineBonus * 6.0;
      }
      if (options.sourceInstanceId && ref.instanceId === options.sourceInstanceId) {
        buryScore -= 55;
      }
      return buryScore;
    }

    // Own-minion sacrifice to deal damage scaling with sacrificed HP (e.g., Creature Launcher):
    // Maximize HP while preserving high-ATK attackers and scripted board engines (launch 0/6 fodder first!).
    if (options?.isOwnSacrificeForHpDamage && !isEnemy) {
      const myHp = getEffectiveBoardHp(inst) ?? 0;
      const myAtk = getEffectiveBoardAtk(state, actor, inst) ?? 0;
      const script = getCardScript(inst.card);
      const abilVal = (script?.abilities?.length ?? 0) * 1.8 + (script?.phaseAuto ? 2.2 : 0);
      const prior = lookupCardPrior(genome, inst.card);
      const priorVal = Math.max(0, prior?.boardEngineBonus ?? 0);
      return myHp * 5.2 - myAtk * 4.5 - (abilVal + priorVal) * 3.5;
    }

    // Encore extra-Combat sequencing:
    // Step 1 (Sideline): if we have >=2 Front cards, sidelining our weakest excess Front card drops us toward 1 solo Front;
    // if we already have <=1 Front card, sideline the opponent's Front blocker so our solo attacker swings unblocked!
    if (options?.isEncoreSidelineStep) {
      const ownFrontCount = state.players[actor].frontSlots.filter(Boolean).length;
      if (ownFrontCount >= 2) {
        if (!isEnemy) {
          return 32 - threat; // sideline weakest friendly Front so strongest stays solo!
        }
        return 10 + threat * 0.5;
      }
      return isEnemy ? 35 + threat : -65 - threat;
    }

    // Step 2 (Headline): Encore triggers extra Combat ONLY when `ownFrontCount === 1` after Headlining!
    // - If `ownFrontCount === 1` already, Headline an ENEMY fragile Back engine into their Front (keeps `ownFrontCount === 1`!).
    // - If `ownFrontCount === 0`, Headline our strongest friendly Back fighter into Front (`ownFrontCount -> 1`!).
    if (options?.isEncoreHeadlineStep) {
      const ownFrontCount = state.players[actor].frontSlots.filter(Boolean).length;
      if (ownFrontCount === 1) {
        if (isEnemy) {
          const enemyAtk = getEffectiveBoardAtk(state, opp, inst) ?? 0;
          return 36 - enemyAtk * 3 + threat * 0.4;
        }
        return -45; // Headlining a 2nd friendly card would break the solo-Front extra Combat condition!
      }
      if (ownFrontCount === 0 && !isEnemy) {
        const myAtk = getEffectiveBoardAtk(state, actor, inst) ?? 0;
        return 30 + myAtk * 6 + threat * 0.5;
      }
    }

    // Machines L2 G (Use): Exhaust own minion for +1 Power — strongly prefer lowest-ATK / 1/1 Drone!
    if (options?.isOwnExhaustCost && !isEnemy) {
      const myAtk = getEffectiveBoardAtk(state, actor, inst) ?? 0;
      const isDrone = inst.card.faceState === 'DRONE';
      return 32 - myAtk * 6 - threat * 0.75 + (isDrone ? 10 : 0);
    }

    // Mimic Front-copy selection: copies ANY Front card with HP (enemy OR friendly!) without harming it,
    // attaching max(0, HP - 1) MP from hand & moving Mimic into Front as a full copy!
    // When we currently control 0 Front attack pressure, copy >= 1 ATK minions (1/2, 2/1, 1/3) to establish a clock!
    if (options?.isMimicCopyTarget) {
      const pSelf = state.players[actor];
      const handMp = getHandMpCardsCount(pSelf);
      const tgtHp = getEffectiveBoardHp(inst) ?? inst.card.hp ?? 1;
      const reqAttachMp = Math.max(0, tgtHp - 1);
      if (reqAttachMp > handMp) return -45;
      const tgtAtk = getEffectiveBoardAtk(state, found.playerId, inst) ?? 0;
      const ownFrontAtkSum = pSelf.frontSlots.reduce(
        (sum, s) =>
          sum + (s && !isBoardCardInactive(s) ? (getEffectiveBoardAtk(state, actor, s) ?? 0) : 0),
        0
      );
      if (ownFrontAtkSum === 0) {
        if (tgtAtk < 1) return -25;
        return 34 + threat * 2.4 + tgtAtk * 4.0 - reqAttachMp * 1.0;
      }
      if (tgtAtk <= 1 && tgtHp <= 1) return -25;
      return 26 + threat * 2.4 - reqAttachMp * 1.1;
    }

    if (options?.isOwnFrontToHusk) {
      if (inst.card.faceState === 'HUSK') return 85;
      if (isExpendableEmptyStarterUnit(inst)) return 68;
      return 20 - threat * 3.0 - inst.absorbedCards.length * 8.0;
    }

    if (options?.isSilenceOrFreezePrompt) {
      if (!isEnemy) return -140;
      let silenceBonus = 24 + threat * 1.4;
      const hasPendingStackEffect =
        state.resolutionQueue.some(
          (it) => it.kind === 'ACTIVATE_CARD_EFFECT' && it.sourceInstanceId === inst.instanceId
        ) ||
        state.replyChain.items.some(
          (it) => it.kind === 'ACTIVATE_CARD_EFFECT' && it.sourceInstanceId === inst.instanceId
        );
      if (hasPendingStackEffect) silenceBonus += 38;
      const instScript = getCardScript(inst.card);
      const hasLiveText =
        !inst.effectsDisabled &&
        (Boolean(instScript?.abilities?.length) ||
          Boolean(instScript?.phaseAuto) ||
          Object.keys(instScript?.hooks ?? {}).length > 0 ||
          inst.absorbedCards.length > 0);
      if (hasLiveText) silenceBonus += 22;
      else if (inst.effectsDisabled && !options.isFreezeAlso) silenceBonus -= 32;
      if (options.isFreezeAlso) {
        const enemyAtk = getEffectiveBoardAtk(state, opp, inst) ?? 0;
        if (enemyAtk >= 1) {
          silenceBonus += 10 + enemyAtk * 3.5 + (inst.exhausted ? 8 : 0);
        }
      }
      return silenceBonus;
    }

    if (options?.isPositiveDurModifyPrompt) {
      if (isEnemy || inst.currentDur === null || isBoardCardInactive(inst) || inst.effectsDisabled) {
        return -85;
      }
      if (getEffectiveHooksForInstance(inst).some((h) => h.immuneToAllCardEffects)) {
        return -120;
      }
      const effCard = inst.copiedEffectCard ?? inst.card;
      const isCritZalEngine =
        isZalPurityCard(inst.card) ||
        (isZalMirrorCard(inst.card) && inst.copiedEffectCard !== null) ||
        isZalManipulateCard(effCard) ||
        isZalArenaCard(effCard) ||
        isZalMonolithCard(effCard);
      const isLiveEngine =
        isCritZalEngine ||
        isPrimaryOnFieldEngine(effCard, genome) ||
        Boolean(getCardScript(effCard)?.phaseAuto) ||
        Boolean(getCardScript(effCard)?.abilities?.length);
      if (inst.currentDur <= 1) {
        return (isCritZalEngine ? 74 : isLiveEngine ? 56 : 26) + threat * 0.8;
      }
      if (inst.currentDur === 2) {
        return (isCritZalEngine ? 46 : isLiveEngine ? 34 : 14) + threat * 0.5;
      }
      return 10 + threat * 0.3;
    }

    if (options?.isZalCellBanishPrompt) {
      if (getEffectiveHooksForInstance(inst).some((h) => h.immuneToAllCardEffects)) {
        return -120;
      }
      if (isEnemy) {
        if (isZeroAtkBlankTokenOrVanilla(state, opp, inst)) return -35;
        const enemyAtk = getEffectiveBoardAtk(state, opp, inst) ?? 0;
        return 36 + threat * 1.5 + enemyAtk * 4.0;
      }
      // Friendly blink at End phase: save an expiring DUR=1 Experiment: Purity or heavily damaged non-stacked minion!
      if (
        !isBoardCardInactive(inst) &&
        inst.absorbedCards.length === 0 &&
        inst.attachedMp.length === 0
      ) {
        if (isZalPurityCard(inst.card) && inst.currentDur !== null && inst.currentDur <= 1) {
          return 62;
        }
        const missHp =
          inst.maxHp !== null && inst.currentHp !== null ? inst.maxHp - inst.currentHp : 0;
        if (missHp >= 2 && (inst.card.hp ?? 0) >= 3) {
          return 44 + missHp * 3;
        }
      }
      return -75 - threat;
    }

    if (options?.isHeadlineTargetPrompt && !options?.isEncoreHeadlineStep) {
      const pSelf = state.players[actor];
      const under = inst.card.originalFace ?? inst.card;
      const underEff = (under.effects ?? '').toLowerCase();
      if (isEnemy) {
        // Pulling an opponent's Back card into Front (Taunting Combatant / Noxious Grappler / Fan Favorite):
        // prioritize active continuous Back engines (Keep, Wealth, Quarry, Conjure, Siphon, Collector) & fragile spells!
        const enemyAtk = getEffectiveBoardAtk(state, opp, inst) ?? under.atk ?? 0;
        const enemyHp = getEffectiveBoardHp(inst);
        const fragileSpellOrEngine =
          enemyHp === null || enemyHp <= 3 ? 28 : Math.max(0, 14 - enemyHp * 2);
        const continuousEngineBonus =
          isPrimaryOnFieldEngine(inst.card, genome) ||
          isHighPriorityInitializeEngine(inst) ||
          (!inst.exhausted && Boolean(getCardScript(inst.card)?.abilities?.length)) ||
          Boolean(getCardScript(inst.card)?.phaseAuto)
            ? 22
            : 0;
        return 36 + threat * 1.3 + fragileSpellOrEngine + continuousEngineBonus - enemyAtk * 3.5;
      }
      const underAtk = isCrowdMember(inst)
        ? (under.atk ?? 0)
        : (getEffectiveBoardAtk(state, actor, inst) ?? under.atk ?? 0);
      const underHp = isCrowdMember(inst)
        ? (under.hp ?? 0)
        : (getEffectiveBoardHp(inst) ?? under.hp ?? 0);
      // Never Headline our own 0/null-ATK Back spell into Front as a fragile -/1 non-attacker!
      if (!isMinionCard(under) && underAtk <= 0) {
        return -115;
      }
      if (underEff.includes('1 or less hp') && underEff.includes('destroy 3')) {
        const oppLow = [...state.players[opp].frontSlots, ...state.players[opp].backSlots].filter(
          (b) => b !== null && getEffectiveBoardHp(b) !== null && (getEffectiveBoardHp(b) ?? 99) <= 1
        ).length;
        const ownNonClown = [...pSelf.frontSlots, ...pSelf.backSlots].filter(
          (b) => b !== null && b.instanceId !== inst.instanceId && isMinionCard(b.card) && !b.customFlags?.isClown
        ).length;
        if (oppLow <= 1 && ownNonClown > 0) return -95;
      }
      if (isSelfFieldWipeOnPlayCard(under)) {
        let activeDinoCount = 0;
        let vulnerableNonClownFrontAtk = 0;
        for (const b of pSelf.frontSlots) {
          if (!b || b.instanceId === inst.instanceId || isBoardCardInactive(b)) continue;
          if (isArenaSelfWipeCrowdRefillFinisher(b.card)) activeDinoCount += 1;
          const bHooks = getEffectiveHooksForInstance(b);
          const destroyImmune = bHooks.some(
            (h) => h.immuneToDestroyEffects || h.immuneToAllCardEffects
          );
          if (!b.customFlags?.isClown && !destroyImmune) {
            vulnerableNonClownFrontAtk += getEffectiveBoardAtk(state, actor, b) ?? 0;
          }
        }
        if (activeDinoCount >= 2 || vulnerableNonClownFrontAtk >= 4) return -85;
        return activeDinoCount === 1 ? 115 : 94;
      }
      const decl = getDeclaredFactionCount(pSelf);
      const underCost = estimateMultiResourceCost(under, decl);
      const prior = lookupCardPrior(genome, under);
      const exhaustedCrowdBonus = isCrowdMember(inst) && inst.exhausted ? 8 : 0;
      if (options.isFreeHeadlinePrompt) {
        // Fan Favorite `(Play): Headline 1 for free` — flip our highest-cost / highest-impact hidden minion!
        return (
          42 +
          underCost * 5.5 +
          underAtk * 4.8 +
          underHp * 2.2 +
          (prior?.boardEngineBonus ?? 0) * 3.0 +
          exhaustedCrowdBonus
        );
      }
      if (underAtk <= 0 && !underEff.includes('search your deck')) {
        return -75;
      }
      return (
        26 +
        underCost * 2.4 +
        underAtk * 5.2 +
        underHp * 2.0 +
        (prior?.boardEngineBonus ?? 0) * 2.5 +
        exhaustedCrowdBonus
      );
    }

    if (options?.isSidelineTargetPrompt && !options?.isEncoreSidelineStep) {
      const pSelf = state.players[actor];
      const hasTiredCheerEngine = [...pSelf.frontSlots, ...pSelf.backSlots].some(
        (b) =>
          b !== null &&
          b.controller === actor &&
          !isBoardCardInactive(b) &&
          !b.effectsDisabled &&
          (b.card.effects ?? '').toLowerCase().includes('"tired" in its name')
      );
      if (!isEnemy) {
        if (hasTiredCheerEngine && (inst.card.name ?? '').toLowerCase().includes('tired')) {
          return 56;
        }
        if (Boolean(inst.customFlags?.tempHeadlineHp) && (getEffectiveBoardAtk(state, actor, inst) ?? 0) === 0) {
          return 52;
        }
        const myAtk = getEffectiveBoardAtk(state, actor, inst) ?? 0;
        const myHp = getEffectiveBoardHp(inst) ?? 0;
        const frontInfo = getArenaActiveFrontSlotInfo(state, actor);
        const frontClogged =
          frontInfo.arenaCap !== null && frontInfo.activeArenaFront >= frontInfo.arenaCap;
        const cEff = (inst.card.effects ?? '').toLowerCase();
        const hasReusablePlay = cEff.includes('(play):');
        if (myAtk === 0 && !isBuildingCard(inst.card)) {
          return 38;
        }
        if (frontClogged && myAtk <= 1 && myHp <= 2) {
          return 28 + (hasReusablePlay ? 10 : 0) + (inst.exhausted ? 6 : 0);
        }
        return -65 - threat;
      }
      const oppFrontBlockers = countActiveFrontBlockersForPlayer(state, opp);
      const readyAtk = getReadyFrontAtkSum(state, actor);
      const isFrontBlocker = inst.row === 'front' && (getEffectiveBoardHp(inst) ?? 0) > 0;
      const unlocksDirectFace =
        isFrontBlocker && oppFrontBlockers === 1 && readyAtk > 0
          ? readyAtk >= state.players[opp].life
            ? 55
            : 26 + readyAtk * 3.0
          : isFrontBlocker
            ? 14 + (getEffectiveBoardHp(inst) ?? 0) * 2.2
            : 0;
      return 30 + threat * 1.3 + unlocksDirectFace;
    }

    if (options?.isOpeningAttackPrompt) {
      if (!isEnemy) {
        if (Boolean(inst.customFlags?.isClown)) return 18;
        return -95 - threat;
      }
      const enemyAtk = getEffectiveBoardAtk(state, opp, inst) ?? 0;
      const enemyHp = getEffectiveBoardHp(inst) ?? 1;
      const killsOneHp = enemyHp <= 1 ? 26 : 0;
      const survivesZeroAtk = enemyAtk === 0 ? 22 : 0;
      return 42 + killsOneHp + survivesZeroAtk + threat * 0.9 - enemyAtk * 1.5;
    }

    if (options?.isManeaterTargetPrompt) {
      if (!isEnemy) {
        if (Boolean(inst.customFlags?.isClown)) return 8;
        if (Boolean(inst.customFlags?.tempHeadlineHp) && (getEffectiveBoardAtk(state, actor, inst) ?? 0) === 0) {
          return 12;
        }
        return -90 - threat;
      }
      return 68 + threat * 1.6;
    }

    if (options?.isManeaterOwnSacrificePrompt && !isEnemy) {
      if (Boolean(inst.customFlags?.isClown)) return 75;
      if (isCrowdMember(inst)) {
        return inst.exhausted ? -18 : -48;
      }
      const myAtk = getEffectiveBoardAtk(state, actor, inst) ?? 0;
      const myHp = getEffectiveBoardHp(inst) ?? 1;
      return 20 - myAtk * 8 - myHp * 4 - threat;
    }

    if (harmful) {
      const controlFocus = isEnemy && threat >= 10 ? w.zalControlTargetBonus * 2.0 : 0;
      let enemyTargetBonus = 0;
      if (isEnemy) {
        const isHarmlessZeroAtkToken = isZeroAtkBlankTokenOrVanilla(state, opp, inst);
        // Cost-denial Reply target priority: when an opponent's unpaid PlayCardStackItem depends on
        // this board card (Absorb fodder, Reserve MP, sacrificial/passive Pay, or Stored Power),
        // prioritize removing/depleting it so the pending play fizzles at Cost Paid!
        const unpaidVuln = analyzeUnpaidPlayCostVulnerabilities(state, opp, genome);
        if (
          unpaidVuln.fizzleTargetInstanceIds.has(inst.instanceId) &&
          !options?.isExhaustTargetPrompt
        ) {
          const minFizzleDmg =
            unpaidVuln.minDamageToFizzle.get(inst.instanceId) ?? (getEffectiveBoardHp(inst) ?? 99);
          const canDenyViaThisPrompt =
            options?.dealDamageAmount && options.dealDamageAmount > 0
              ? options.dealDamageAmount >= minFizzleDmg
              : true;
          if (canDenyViaThisPrompt) {
            enemyTargetBonus += 78 + Math.min(24, unpaidVuln.maxIncomingThreat * 1.5);
          }
        }
        if (options?.isExhaustTargetPrompt) {
          if (inst.exhausted || isHarmlessZeroAtkToken) {
            enemyTargetBonus -= 38;
          } else {
            const enemyAtk = getEffectiveBoardAtk(state, opp, inst) ?? 0;
            enemyTargetBonus += 16 + enemyAtk * 4.0;
          }
        }
        if (options?.buildingBonusDamage && isBuildingCard(inst.card)) {
          enemyTargetBonus += 38;
        }
        if (options?.dealDamageAmount && options.dealDamageAmount > 0) {
          if (
            isHarmlessZeroAtkToken &&
            !unpaidVuln.fizzleTargetInstanceIds.has(inst.instanceId)
          ) {
            // Never waste Monument / Watchtower pings on 0-ATK Drones blanked by Front Zal Monolith!
            enemyTargetBonus -= 24;
          } else {
            const effHp = getEffectiveBoardHp(inst);
            if (effHp !== null && effHp > 0 && effHp <= options.dealDamageAmount) {
              // Reward exact/lethal kills across multi-step damage barrages (e.g., 3, 2, 1)
              enemyTargetBonus += 22 - Math.max(0, options.dealDamageAmount - effHp) * 3.5;
            }
          }
        }
      }
      return isEnemy ? 20 + threat + controlFocus + enemyTargetBonus : -60 - threat;
    }
    const missingHp =
      inst.maxHp !== null && inst.currentHp !== null
        ? Math.max(0, inst.maxHp - inst.currentHp)
        : 0;
    if (options?.isPermanentBuffPrompt) {
      return isEnemy ? -140 - threat : 42 + threat * 1.4;
    }
    if (options?.isUnexhaustTargetPrompt && !isEnemy) {
      const pSelf = state.players[actor];
      const hasTiredCheerEngine = [...pSelf.frontSlots, ...pSelf.backSlots].some(
        (b) =>
          b !== null &&
          b.controller === actor &&
          !isBoardCardInactive(b) &&
          !b.effectsDisabled &&
          (b.card.effects ?? '').toLowerCase().includes('"tired" in its name')
      );
      const tiredBonus =
        hasTiredCheerEngine && (inst.card.name ?? '').toLowerCase().includes('tired') ? 32 : 0;
      return 18 + threat + tiredBonus;
    }
    return isEnemy ? -50 - threat : 15 + threat + missingHp * 2;
  }

  if (ref.kind === 'STACK_ITEM') {
    const stackItem =
      state.resolutionQueue.find((it) => it.id === ref.stackItemId) ??
      state.replyChain.items.find((it) => it.id === ref.stackItemId);
    if (!stackItem) return 0;
    if (stackItem.actor !== opp) return -120;
    if (stackItem.kind === 'PLAY_CARD') {
      const hasCardEffects = Boolean(
        stackItem.card.effects && stackItem.card.effects.trim().length > 0
      );
      if (!hasCardEffects && options?.isSilenceOrFreezePrompt) {
        return -45;
      }
      const oppDecl = getDeclaredFactionCount(state.players[opp]);
      const estCost = estimateMultiResourceCost(stackItem.card, oppDecl);
      const prior = lookupCardPrior(genome, stackItem.card);
      const engineBonus = Math.max(0, prior?.boardEngineBonus ?? 0);
      if (options?.isSilenceOrFreezePrompt) {
        // Silencing a Minion/Building on stack forces the opponent to still pay full Cost Paid for a blank body!
        const hasOnPlay = (stackItem.card.effects ?? '').toLowerCase().includes('(play):');
        return 58 + estCost * 5.0 + engineBonus * 4.5 + (hasOnPlay ? 16 : 0);
      }
      return 62 + estCost * 4.2 + engineBonus * 4.0 + (isSpellCard(stackItem.card) ? 6 : 0);
    }
    return 54;
  }

  if (ref.kind === 'BOARD_SLOT') {
    return ref.owner === opp ? 25 : -40;
  }

  if (ref.kind === 'HAND_INDEX') {
    const card = state.players[ref.owner].hand[ref.index];
    if (!card) return 0;
    if (ref.owner === opp) {
      // Strictly respect hidden information: ONLY inspect opponent card stats/cost when publicly `revealedInHand` (or facedown MP)!
      if (card.isMpCard) return 14;
      if (card.revealedInHand) {
        const oppDecl = getDeclaredFactionCount(state.players[opp]);
        const prior = lookupCardPrior(genome, card);
        return (
          38 +
          computeHandCardValue(card, state, opp, genome) * 4.0 +
          (card.loyaltyLevel ?? 0) * 4.5 +
          estimateMultiResourceCost(card, oppDecl) * 3.0 +
          Math.max(0, prior?.boardEngineBonus ?? 0) * 3.0
        );
      }
      return 28;
    }
    let baseScore =
      15 - computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 2.5;
    if (options?.isSidelineFromHandPrompt) {
      const pSelf = state.players[actor];
      const baseId = (card.originalFace ?? card).id;
      const copiesInHand = pSelf.hand.filter(
        (hc) => !hc.isMpCard && (hc.originalFace ?? hc).id === baseId
      ).length;
      if (copiesInHand >= 2) {
        baseScore += 16 + (copiesInHand - 2) * 5;
      }
      const cEff = (card.effects ?? '').toLowerCase();
      const holdingFreeHeadlineLegend = pSelf.hand.some(
        (hc, idx) =>
          idx !== ref.index &&
          !hc.isMpCard &&
          (hc.effects ?? '').toLowerCase().includes('headline 1 for free')
      );
      const decl = getDeclaredFactionCount(pSelf);
      const pCost = parseCardCost(card, decl);
      const singleArena = Math.max(
        pCost.arenaCheers,
        pCost.arenaBoos,
        pCost.arenaEitherCheerOrBoo
      );
      // Situational / duplicate cards make ideal Crowd Member Sideline fodder!
      if (isBattleKillerOnlyBuffCard(card) && pSelf.destroyedInBattleInstanceIdsThisTurn.length === 0) {
        baseScore += 14;
      }
      if (cEff.includes('1/1 minions') && cEff.includes('from your discard') && pSelf.discard.length < 2) {
        baseScore += copiesInHand >= 2 ? 18 : 8;
      }
      if (
        cEff.includes('immediately attack any legal target card') &&
        state.turnNumber === 1 &&
        state.firstPlayer === actor &&
        [...state.players[opp].frontSlots, ...state.players[opp].backSlots].every((s) => s === null)
      ) {
        baseScore += 14;
      }
      // Pitch off-mood cards when an active mood engine or polarized hand locks them out!
      const hasBoardExcite = [...pSelf.frontSlots, ...pSelf.backSlots].some(
        (b) =>
          b !== null &&
          !isBoardCardInactive(b) &&
          !b.effectsDisabled &&
          (b.card.effects ?? '').toLowerCase().includes('newly created boos will now become cheers')
      );
      const hasBoardRile = [...pSelf.frontSlots, ...pSelf.backSlots].some(
        (b) =>
          b !== null &&
          !isBoardCardInactive(b) &&
          !b.effectsDisabled &&
          (b.card.effects ?? '').toLowerCase().includes('newly created cheers will now become boos')
      );
      if (hasBoardExcite && cEff.includes('newly created boos will now become cheers')) {
        baseScore += 22;
      }
      if (hasBoardRile && cEff.includes('newly created cheers will now become boos')) {
        baseScore += 22;
      }
      if (hasBoardExcite && pCost.arenaBoos > 0) baseScore += 14;
      if (hasBoardRile && pCost.arenaCheers > 0) baseScore += 14;
      if (cEff.includes('newly created boos will now become cheers')) {
        const otherBooReq = pSelf.hand.reduce(
          (s, hc, idx) => s + (idx !== ref.index && !hc.isMpCard ? parseCardCost(hc, decl).arenaBoos : 0),
          0
        );
        if (otherBooReq >= 3) baseScore += 18;
      }
      if (cEff.includes('newly created cheers will now become boos')) {
        const otherCheerReq = pSelf.hand.reduce(
          (s, hc, idx) => s + (idx !== ref.index && !hc.isMpCard ? parseCardCost(hc, decl).arenaCheers : 0),
          0
        );
        if (otherCheerReq >= 3) baseScore += 18;
      }
      // Synergy: Sidelining a costly non-self-wiping minion while holding Fan Favorite sets up a FREE Headline!
      if (
        holdingFreeHeadlineLegend &&
        isMinionCard(card) &&
        singleArena >= 6 &&
        !cEff.includes('destroy all cards on your field')
      ) {
        baseScore += 20;
      }
      // Protect our sole apex finisher (`12B` / `8C` / `6C`) & our sole Turn 1-2 curve play!
      if (copiesInHand === 1 && singleArena >= 8 && !holdingFreeHeadlineLegend) {
        baseScore -= 18;
      }
      if (state.turnNumber <= 2 && copiesInHand === 1 && singleArena >= 1 && singleArena <= 2 && isMinionCard(card)) {
        const otherEarlyPlays = pSelf.hand.filter((hc, idx) => {
          if (idx === ref.index || hc.isMpCard || !isMinionCard(hc)) return false;
          const hpc = parseCardCost(hc, decl);
          const hs = Math.max(hpc.arenaCheers, hpc.arenaBoos, hpc.arenaEitherCheerOrBoo);
          return hs <= 2;
        }).length;
        if (otherEarlyPlays === 0) baseScore -= 16;
      }
    }
    if (!card.isMpCard && isHandBattleDamageFogCard(card)) {
      const fogCopies = state.players[actor].hand.filter(
        (hc) => !hc.isMpCard && isHandBattleDamageFogCard(hc)
      ).length;
      const oppFrontAtk = state.players[opp].frontSlots.reduce(
        (sum, s) => sum + (s && !isBoardCardInactive(s) ? (getEffectiveBoardAtk(state, opp, s) ?? 0) : 0),
        0
      );
      if (fogCopies <= 1 && (oppFrontAtk >= 3 || state.players[actor].life <= 6)) {
        baseScore -= 22;
      }
    }
    // Reanimators [L2] GS (Auto): Discard 1 from hand is a normal Discard (not a Bury!),
    // so Living does NOT draw here — preserve Living cards in hand for Turn 1 Bury costs,
    // while eagerly pitching "Can't be played from hand" fatties, (Dis) cards, or non-Living reanimate targets!
    if (options?.isGsReanimatorDiscard) {
      const eff = (card.effects ?? '').toLowerCase();
      if (isCantPlayFromHandCard(card)) baseScore += 24;
      if (eff.includes('(dis)')) baseScore += 14;
      if (isMinionCard(card) && !card.hasLiving && (card.atk ?? 0) + (card.hp ?? 0) >= 6) {
        baseScore += 10;
      }
      if (card.hasLiving) {
        baseScore -= 10;
      }
    }
    return baseScore;
  }

  if (ref.kind === 'DECK_INDEX') {
    const card = state.players[actor].deck[ref.index];
    if (!card) return 0;
    if (options?.isDeckToAbsorbTutor) {
      const hostInst = options.sourceInstanceId
        ? findBoardInstance(state, options.sourceInstanceId)?.instance
        : undefined;
      const alreadyHasSame = Boolean(
        hostInst?.absorbedCards.some((e) => !e.faceDownHusk && e.card.id === card.id)
      );
      // Turn order is S -> D -> G! If `hostInst` currently has 0 absorbed cards at S phase,
      // tutoring a mandatory D (Auto) Consume Gene (Slimalgae) onto an empty host would cause it
      // to immediately consume ITSELF at D phase before G phase can feed a Husk — whereas once
      // `hostInst.absorbedCards.length >= 1`, any existing card/Husk at idx 0 buffers D phase!
      const hostHasPreExistingBuffer = (hostInst?.absorbedCards.length ?? 0) >= 1;
      const eff = (card.effects ?? '').toLowerCase();
      if (hasCardGeneEffects(card)) {
        if (!alreadyHasSame && isMandatoryAutoConsumeGene(card)) {
          return hostHasPreExistingBuffer ? 72 : 34;
        }
        if (
          !alreadyHasSame &&
          (eff.includes('dur') || eff.includes('prevent') || eff.includes('reduce all damage'))
        ) {
          return 58;
        }
        if (!alreadyHasSame && isRepeatableConsumeGene(card)) return 52;
        if (!alreadyHasSame) return 44;
        return 24;
      }
      return 6 - computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 0.8;
    }
    const prior = lookupCardPrior(genome, card);
    const engineBoost = (prior?.mulliganPriority ?? 0) * 1.2 + (prior?.boardEngineBonus ?? 0) * 1.5;
    let mirrorTutorBonus = 0;
    if (isZalMirrorCard(card)) {
      const alreadyHasMirrorOnBoard = [
        ...state.players[actor].frontSlots,
        ...state.players[actor].backSlots,
      ].some((b) => b !== null && b.controller === actor && isZalMirrorCard(b.card));
      const bestCopy = findBestMirrorCopyAllyScore(state, actor, null, genome);
      const srcEff =
        state.pendingPrompt?.kind === 'CHOOSE_TARGETS'
          ? (state.pendingPrompt.context.sourceCard?.effects ?? '').toLowerCase()
          : '';
      const playsFreeFromDeck = srcEff.includes('play them for free') || srcEff.includes('play it for free');
      if (!alreadyHasMirrorOnBoard && bestCopy >= 18) {
        mirrorTutorBonus += (playsFreeFromDeck ? 36 : 24) + Math.min(14, bestCopy * 0.35);
      } else if (alreadyHasMirrorOnBoard || bestCopy < 6) {
        mirrorTutorBonus -= 14;
      }
    }
    let arenaTutorBonus = 0;
    if (options?.isArenaCombatantTutorPrompt) {
      const pSelf = state.players[actor];
      const frontInfo = getArenaActiveFrontSlotInfo(state, actor);
      const canEnterFree =
        !cardHasFaction(card, 'Arena') ||
        frontInfo.arenaCap === null ||
        frontInfo.activeArenaFront < frontInfo.arenaCap;
      const cEff = (card.effects ?? '').toLowerCase();
      if (isZalMirrorCard(card)) {
        const bestCopy = findBestMirrorCopyAllyScore(state, actor, null, genome);
        if (bestCopy >= 18) arenaTutorBonus += 34;
      } else if (
        canEnterFree &&
        cEff.includes('search your deck for a card with "combatant"') &&
        (frontInfo.arenaCap === null || frontInfo.activeArenaFront <= frontInfo.arenaCap - 2)
      ) {
        // Chain Connected -> Connected -> 3rd Combatant when >= 2 Arena Front slots remain open!
        arenaTutorBonus += 28;
      } else if (
        canEnterFree &&
        state.phase === 'G' &&
        cEff.includes('sideline 1') &&
        countActiveFrontBlockersForPlayer(state, opp) >= 1
      ) {
        arenaTutorBonus += 26;
      } else if (
        canEnterFree &&
        state.phase === 'G' &&
        cEff.includes('deals 2 additional damage to minions with more atk') &&
        state.players[opp].frontSlots.some(
          (s) => s !== null && !isBoardCardInactive(s) && (getEffectiveBoardAtk(state, opp, s) ?? 0) >= 3
        )
      ) {
        arenaTutorBonus += 26;
      } else if (canEnterFree && cEff.includes('draw a card when this card is exhausted')) {
        const hasTiredEngine = [...pSelf.frontSlots, ...pSelf.backSlots].some(
          (b) =>
            b !== null &&
            !isBoardCardInactive(b) &&
            !b.effectsDisabled &&
            (b.card.effects ?? '').toLowerCase().includes('"tired" in its name')
        );
        arenaTutorBonus += (state.phase === 'R' ? 22 : 12) + (hasTiredEngine ? 18 : 0);
      } else if (
        canEnterFree &&
        state.phase === 'G' &&
        pSelf.sidelinedOrRemovedThisTurn &&
        cEff.includes('sidelined or removed a card')
      ) {
        arenaTutorBonus += 20;
      } else if (cEff.includes('immediately attack any legal target card')) {
        const oppHasCard = [...state.players[opp].frontSlots, ...state.players[opp].backSlots].some(
          (s) => s !== null && getEffectiveBoardHp(s) !== null
        );
        arenaTutorBonus += oppHasCard && !pSelf.gainedCheersThisTurn ? 10 : -24;
      }
    } else if (options?.isArenaCrowdTutorPrompt) {
      const pSelf = state.players[actor];
      const crowdCount = pSelf.backSlots.filter((s) => isCrowdMember(s)).length;
      const crowdTarget = computeDesiredArenaCrowdTarget(state, actor, genome, matchup);
      const cEff = (card.effects ?? '').toLowerCase();
      const decl = getDeclaredFactionCount(pSelf);
      let handCheerNeed = 0;
      let handBooNeed = 0;
      for (const hc of pSelf.hand) {
        if (hc.isMpCard) continue;
        const pc = parseCardCost(hc, decl);
        handCheerNeed += pc.arenaCheers;
        handBooNeed += pc.arenaBoos;
      }
      if (cEff.includes('destroy all newly made cheers and boos')) {
        arenaTutorBonus += crowdCount >= 4 ? 26 : 6;
      } else if (cEff.includes('if this card destroys a card, draw a card')) {
        const oppHasSmallTarget = [...state.players[opp].frontSlots, ...state.players[opp].backSlots].some(
          (s) => s !== null && (getEffectiveBoardHp(s) ?? 99) <= 2
        );
        arenaTutorBonus += oppHasSmallTarget ? 18 : 6;
      } else if (cEff.includes('newly created cheers will now become boos')) {
        const alreadyRile = [...pSelf.frontSlots, ...pSelf.backSlots].some(
          (b) =>
            b !== null &&
            !isBoardCardInactive(b) &&
            (b.card.effects ?? '').toLowerCase().includes('newly created cheers will now become boos')
        );
        arenaTutorBonus += !alreadyRile && handBooNeed > handCheerNeed ? 22 : -12;
      } else if (cEff.includes('newly created boos will now become cheers')) {
        const alreadyExcite = [...pSelf.frontSlots, ...pSelf.backSlots].some(
          (b) =>
            b !== null &&
            !isBoardCardInactive(b) &&
            (b.card.effects ?? '').toLowerCase().includes('newly created boos will now become cheers')
        );
        arenaTutorBonus += !alreadyExcite && handCheerNeed >= handBooNeed ? 20 : -12;
      } else if ((card.cost === '0' || !card.cost) && isMinionCard(card) && (card.atk ?? 0) >= 2) {
        arenaTutorBonus += state.turnNumber <= 3 || crowdCount < crowdTarget.desiredCrowds ? 16 : 8;
      }
    }
    return (
      computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 3 +
      engineBoost +
      mirrorTutorBonus +
      arenaTutorBonus
    );
  }

  if (ref.kind === 'DISCARD_INDEX') {
    const card = state.players[ref.owner].discard[ref.index];
    if (!card) return 0;
    if (options?.isArenaCrowdFromDiscardPrompt && !harmful) {
      return scoreDiscardToCrowdCandidate(
        card,
        getDeclaredFactionCount(state.players[actor])
      );
    }
    if (options?.isArenaClownSummonPrompt && !harmful) {
      // Summon the maximum number of 1/1 Clowns using lowest-recursion-value cards first!
      const val = card.isMpCard
        ? 0.5
        : computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan);
      return 38 - Math.min(12, val * 1.5);
    }
    if (card.isMpCard) return harmful ? 12 : -5;
    let reanimateBonus = 0;
    if (options?.isSelfReanimate && !harmful) {
      const eff = (card.effects ?? '').toLowerCase();
      if (isCantPlayFromHandCard(card)) reanimateBonus += 18;
      const oppHasBuilding = [...state.players[opp].frontSlots, ...state.players[opp].backSlots].some(
        (b) => b !== null && isBuildingCard(b.card)
      );
      if (oppHasBuilding && eff.includes('building') && eff.includes('destroy')) {
        reanimateBonus += 28;
      }
      if (
        !options.isOneHpOnlyReanimate &&
        (card.atk ?? 0) <= 1 &&
        (card.hp ?? 0) <= 1 &&
        !eff.includes('destroy') &&
        !eff.includes('draw') &&
        !eff.includes('reanimate')
      ) {
        reanimateBonus -= 16;
      }
    }
    return (
      computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 3 +
      (card.atk ?? 0) * 2.8 +
      (card.hp ?? 0) +
      reanimateBonus
    );
  }

  if (ref.kind === 'OBLIVION_INDEX') {
    const card = state.players[ref.owner].oblivion[ref.index];
    if (!card) return 0;
    const prior = lookupCardPrior(genome, card);
    if (prior && (prior.boardEngineBonus ?? 0) < 0) return -40;
    const eff = (card.effects ?? '').toLowerCase();
    let oblPriority = 0;
    if (isHandBattleDamageFogCard(card)) {
      const oppFrontAtk = state.players[opp].frontSlots.reduce(
        (sum, s) => sum + (s && !isBoardCardInactive(s) ? (getEffectiveBoardAtk(state, opp, s) ?? 0) : 0),
        0
      );
      const alreadyHoldingFog = state.players[actor].hand.some(
        (hc) => !hc.isMpCard && isHandBattleDamageFogCard(hc)
      );
      if (!alreadyHoldingFog && (oppFrontAtk >= 2 || state.players[actor].life <= 7)) {
        oblPriority += 28;
      } else {
        oblPriority += 10;
      }
    } else if (
      eff.includes('destroy') ||
      eff.includes('obliterate') ||
      eff.includes('draw 2') ||
      analyzeSorcererMpNeeds(card).scalesWithMp ||
      (card.atk ?? 0) >= 3
    ) {
      oblPriority += 16;
    }
    return (
      computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 3 +
      (prior?.boardEngineBonus ?? 0) * 2.0 +
      oblPriority
    );
  }

  return 5;
}

function preScorePromptAction(
  state: MatchState,
  actor: PlayerId,
  action: MatchAction,
  cardCatalog: Map<string, CardDefinition> | undefined,
  genome: BotGenome,
  matchup?: MatchupContext
): number {
  const prompt = state.pendingPrompt;
  if (!prompt) return 0;
  const p = state.players[actor];
  const w = genome.weights;

  if (action.type === 'CANCEL_COST_PROMPT' || action.type === 'CANCEL_PROMPT') return -100;

  if (action.type === 'RESOLVE_HAND_LIMIT_DISCARD') {
    let discardedVal = 0;
    for (const idx of action.handIndices) {
      const c = p.hand[idx];
      if (c) discardedVal += computeHandCardValue(c, state, actor, genome, matchup?.selfWinPlan);
    }
    return 50 - discardedVal * 4;
  }

  if (action.type !== 'RESOLVE_EFFECT_PROMPT') return 0;

  if (prompt.kind === 'CHOOSE_OPTION') {
    const opt = prompt.options[action.selectedOptionIndex ?? 0];
    if (!opt) return 0;
    const lbl = opt.label.toLowerCase();
    const titleLow = prompt.title.toLowerCase();

    // Jelleagle R (Auto) Consume X -> Destroy cards with exact total HP = X:
    // ONLY choose X >= 1 when an exact 1..3-card subset of OPPONENT HP board cards sums to X!
    if (titleLow.includes('consume x')) {
      if (opt.ops.length === 0 || lbl.includes('consume 0') || lbl.includes('skip')) {
        return 25;
      }
      const firstOp = opt.ops[0];
      const x =
        firstOp?.op === 'FACTION_CUSTOM'
          ? Number((firstOp.payload as { x?: number } | undefined)?.x ?? 0)
          : Number(/consume\s+(\d+)/i.exec(opt.label)?.[1] ?? 0);
      if (x <= 0) return 25;
      const survival = computeDeckSurvivalStatus(state, actor);
      if (
        p.deck.length - x <= 1 &&
        survival.mandatoryDrawCount > 0 &&
        p.discard.length + x < 3
      ) {
        return -85;
      }
      const opp = otherPlayer(actor);
      const oppUnits = [...state.players[opp].frontSlots, ...state.players[opp].backSlots]
        .filter((b): b is NonNullable<typeof b> => {
          if (!b) return false;
          const hp = getEffectiveBoardHp(b);
          return hp !== null && hp > 0 && hp <= x;
        })
        .map((b) => ({
          hp: getEffectiveBoardHp(b) ?? 1,
          threat: quickBoardThreat(state, opp, b.instanceId, genome),
        }));
      let bestOppThreat = -1;
      for (let i = 0; i < oppUnits.length; i++) {
        if (oppUnits[i].hp === x) {
          bestOppThreat = Math.max(bestOppThreat, oppUnits[i].threat);
        }
        for (let j = i + 1; j < oppUnits.length; j++) {
          if (oppUnits[i].hp + oppUnits[j].hp === x) {
            bestOppThreat = Math.max(bestOppThreat, oppUnits[i].threat + oppUnits[j].threat);
          }
          for (let k = j + 1; k < oppUnits.length; k++) {
            if (oppUnits[i].hp + oppUnits[j].hp + oppUnits[k].hp === x) {
              bestOppThreat = Math.max(
                bestOppThreat,
                oppUnits[i].threat + oppUnits[j].threat + oppUnits[k].threat
              );
            }
          }
        }
      }
      if (bestOppThreat < 0) {
        return -95;
      }
      return 28 + bestOppThreat * 2.2 - x * 2.2;
    }

    // Amorphous Mass (Auto): Play 1 previously Absorbed minion for free!
    if (titleLow.includes('previously absorbed')) {
      if (opt.ops.length === 0 || lbl === 'skip') return 4;
      const firstOp = opt.ops[0];
      if (firstOp?.op === 'FACTION_CUSTOM') {
        const payload = firstOp.payload as { absorberId?: string; index?: number } | undefined;
        const absorber = payload?.absorberId
          ? findBoardInstance(state, payload.absorberId)?.instance
          : undefined;
        const entry =
          absorber && typeof payload?.index === 'number'
            ? absorber.absorbedCards[payload.index]
            : undefined;
        if (entry) {
          if (entry.faceDownHusk) return 14;
          const eEff = (entry.card.effects ?? '').toLowerCase();
          if (eEff.includes('absorb all')) return -45;
          const ePrior = lookupCardPrior(genome, entry.card);
          return (
            60 +
            computeHandCardValue(entry.card, state, actor, genome, matchup?.selfWinPlan) * 4.0 +
            (ePrior?.boardEngineBonus ?? 0) * 3.0
          );
        }
      }
      return 48;
    }

    // Outlaw (Play): Name a Faction — target opponent's highest declared non-self-colliding L4 (or L3) faction!
    if (titleLow.includes('name a faction')) {
      const opp = otherPlayer(actor);
      const oppP = state.players[opp];
      const firstOp = opt.ops[0];
      const faction =
        (firstOp?.op === 'FACTION_CUSTOM'
          ? (firstOp.payload as { faction?: NonZalFactionId } | undefined)?.faction
          : undefined) ?? (opt.label as NonZalFactionId);
      const oppLv = oppP.loyalty[faction] ?? 0;
      const myLv = p.loyalty[faction] ?? 0;
      if (oppLv >= 4) {
        return 88 - (myLv >= 4 ? 75 : myLv === 3 ? 12 : 0);
      }
      if (oppLv === 3) {
        return 56 - (myLv >= 4 ? 70 : myLv === 3 ? 40 : 0);
      }
      if (oppLv >= 1) {
        return 22 - (myLv >= 3 ? 45 : 0);
      }
      return myLv === 0 ? 10 : -45;
    }

    // Manipulate E (Exh): Gain Opponent Faction Rule — prioritize immediate +1 Draw & passive value rules,
    // NEVER gaining Reanimators [LR0] (Hand Play Cap 2) or Sorcerers [L3] (-1 Draw) outside Sorcerer MP shells!
    if (titleLow.includes('gain opponent faction rule')) {
      const firstOp = opt.ops[0];
      const payload =
        firstOp?.op === 'FACTION_CUSTOM'
          ? (firstOp.payload as {
              ruleId?: FactionRuleActionId;
              faction?: NonZalFactionId;
              minTier?: number;
            } | undefined)
          : undefined;
      return scoreManipulateGainOption(
        state,
        actor,
        payload?.faction,
        Number(payload?.minTier ?? -1),
        payload?.ruleId
      );
    }

    // Manipulate E (Exh): Select Opponent Rule to Force — ONLY force disruptive rules, NEVER gift upside!
    if (titleLow.includes('select opponent rule to force')) {
      const firstOp = opt.ops[0];
      const rId =
        firstOp?.op === 'FACTION_CUSTOM'
          ? (firstOp.payload as { ruleId?: FactionRuleActionId } | undefined)?.ruleId
          : undefined;
      return scoreManipulateForceRuleId(state, actor, rId);
    }

    // Zal Merchant + Chronites [L2]: Choose Chronites Side to Play (`PAST` vs `FUTURE`)
    if (titleLow.includes('choose chronites side to play')) {
      const firstOp = opt.ops[0];
      const payload =
        firstOp?.op === 'FACTION_CUSTOM'
          ? (firstOp.payload as {
              handOwner?: PlayerId;
              handIndex?: number;
              chosenSide?: 'PAST' | 'FUTURE';
            } | undefined)
          : undefined;
      if (
        payload?.handOwner &&
        typeof payload.handIndex === 'number' &&
        payload.chosenSide
      ) {
        return scoreZalMerchantHandCandidate(
          state,
          actor,
          payload.handOwner,
          payload.handIndex,
          genome,
          cardCatalog,
          payload.chosenSide
        );
      }
    }

    // Chronites [L2]+ Herald Past vs Future Face (`CN_COMMIT_HERALD_FACE_CHOICE`):
    {
      const firstOp = opt.ops[0];
      if (
        firstOp?.op === 'FACTION_CUSTOM' &&
        firstOp.handlerId === 'CN_COMMIT_HERALD_FACE_CHOICE'
      ) {
        const payload = firstOp.payload as
          | {
              fieldOwner?: PlayerId;
              faceCard?: CardDefinition;
              heraldOptions?: Record<string, unknown>;
            }
          | undefined;
        if (payload?.fieldOwner && payload.faceCard) {
          return scoreHeraldFaceOption(
            state,
            actor,
            payload.fieldOwner,
            payload.faceCard,
            payload.heraldOptions,
            genome
          );
        }
      }
      if (firstOp?.op === 'COMMIT_STACK_PLAY_ARENA_CHOICE') {
        const decl = getDeclaredFactionCount(p);
        let handCheerNeed = 0;
        let handBooNeed = 0;
        for (const hc of p.hand) {
          if (hc.isMpCard) continue;
          const pc = parseCardCost(hc, decl);
          handCheerNeed += pc.arenaCheers;
          handBooNeed += pc.arenaBoos;
        }
        const cSurplus = p.resources.arenaCheers - handCheerNeed;
        const bSurplus = p.resources.arenaBoos - handBooNeed;
        return firstOp.choice === 'CHEER' ? 35 + cSurplus * 3 : 35 + bSurplus * 3;
      }
    }

    // Zal Monument C (Exh) — Deal 1 Damage (`Deal 1 damage to a card` vs `Discard 1 → Deal 1 damage to a player`):
    if (titleLow.includes('c (exh) — deal 1 damage')) {
      const opp = otherPlayer(actor);
      const oppP = state.players[opp];
      const oppUnits = [...oppP.frontSlots, ...oppP.backSlots].filter(
        (b): b is NonNullable<typeof b> =>
          b !== null &&
          (getEffectiveBoardHp(b) ?? 0) > 0 &&
          !getEffectiveHooksForInstance(b).some((h) => h.immuneToAllCardEffects)
      );
      const oppMeaningfulUnits = oppUnits.filter(
        (b) => !isZeroAtkBlankTokenOrVanilla(state, opp, b)
      );
      const hasEnemyOneHpKill = oppMeaningfulUnits.some((b) => (getEffectiveBoardHp(b) ?? 99) <= 1);
      const hasAnyEnemyHpTarget = oppMeaningfulUnits.length > 0;
      const unblockedReadyAtk =
        countActiveFrontBlockersForPlayer(state, opp) === 0
          ? getReadyFrontAtkSum(state, actor)
          : 0;
      const isPlayerLethalOrSetup =
        oppP.life <= 1 || (unblockedReadyAtk > 0 && oppP.life <= unblockedReadyAtk + 1);
      const hasDiscardSynergy =
        hasFactionAccess(p, 'Sorcerers', 3, undefined, state) ||
        p.hand.some((c) => isUnplayableOffFactionCard(state, p, c) || c.faceState === 'VOID') ||
        [...p.frontSlots, ...p.backSlots].some(
          (b) => b !== null && !b.effectsDisabled && isZalBarracksCard(b.card)
        );

      const stratMode = matchup?.strategicPosture?.mode;
      const isAggressiveBurnClock =
        stratMode === 'BEATDOWN' ||
        stratMode === 'TWO_TURN_LETHAL_SETUP' ||
        getDeclaredFactionCount(p) === 0;

      if (lbl.includes('deal 1 damage to a player') || lbl.includes('discard 1')) {
        if (isPlayerLethalOrSetup) return 96;
        if (!hasAnyEnemyHpTarget) {
          return p.hand.length >= 2 || hasDiscardSynergy || oppP.life <= 5 ? 58 : 14;
        }
        if (
          !hasEnemyOneHpKill &&
          ((hasDiscardSynergy && p.hand.length >= 2) ||
            (isAggressiveBurnClock && oppP.life <= 7 && p.hand.length >= 2) ||
            (oppP.life <= 4 && p.hand.length >= 2) ||
            p.hand.length >= 5)
        ) {
          return 56;
        }
        return 26;
      }
      if (lbl.includes('deal 1 damage to a card')) {
        if (!hasAnyEnemyHpTarget) return -75;
        return hasEnemyOneHpKill ? 74 : 44;
      }
      if (lbl.includes('do not discard')) {
        return 12;
      }
    }

    // Stall D (Auto) — Discard 2 or Destroy Stall:
    // Choose `Destroy Stall` unless opponent controls real threatening attackers (`>= 3` ATK or lethal) and we can afford Discard 2!
    if (titleLow.includes('discard 2 or destroy stall')) {
      const opp = otherPlayer(actor);
      const oppAtk = computeOpponentBoardAttackStats(state, opp).totalAtk;
      const shouldPayStall =
        oppAtk >= p.life ||
        (oppAtk >= 3 && p.hand.length >= 4) ||
        (oppAtk >= 2 && hasFactionAccess(p, 'Sorcerers', 3, undefined, state) && p.hand.length >= 4);
      if (lbl.includes('destroy')) {
        return shouldPayStall ? 12 : 52;
      }
      if (lbl.includes('discard 2')) {
        return shouldPayStall ? 56 : -58;
      }
    }

    // Unique conflict guard for Experiment: Chimera — never destroy an existing healthy Chimera for a same/smaller X!
    if (
      prompt.context.sourceCard &&
      isZalChimeraCard(prompt.context.sourceCard) &&
      (lbl.includes('destroy existing') || lbl.includes('destroy newly played'))
    ) {
      const existingChimera = [...p.frontSlots, ...p.backSlots].find(
        (b) => b !== null && b.controller === actor && isZalChimeraCard(b.card)
      );
      if (existingChimera) {
        const xNow = computeExpectedChimeraStatX(state, actor);
        const curAtk = existingChimera.currentAtk ?? 1;
        const dying =
          (getEffectiveBoardHp(existingChimera) ?? 1) <= 1 ||
          (existingChimera.currentDur ?? 1) <= 1;
        const worthReplacing = dying || xNow >= curAtk + 2;
        if (lbl.includes('destroy newly played')) return worthReplacing ? -20 : 46;
        if (lbl.includes('destroy existing')) return worthReplacing ? 46 : -65;
      }
    }

    // Stall E (Auto) — Lift Attack Lock? (asked to the locked player):
    // Only pay `Discard 2` when our board threatens lethal or >= 4 clean damage with >= 4 cards in hand!
    if (titleLow.includes('lift attack lock')) {
      if (lbl.includes('decline') || opt.ops.length === 0) return 22;
      if (lbl.includes('discard 2')) {
        const opp = otherPlayer(actor);
        const oppP = state.players[opp];
        const myBoardAtk = computeOpponentBoardAttackStats(state, actor).totalAtk;
        if (myBoardAtk >= oppP.life && oppP.life > 0) return 65;
        if (myBoardAtk >= 4 && p.hand.length >= 4) return 48;
        return -48;
      }
    }

    // Arena D (Use) — Sideline Source (`Sideline 1 from Hand` vs `Sideline 1 from Front`):
    if (titleLow.includes('sideline source')) {
      const frontInfo = getArenaActiveFrontSlotInfo(state, actor);
      const frontClogged =
        frontInfo.arenaCap !== null && frontInfo.activeArenaFront >= frontInfo.arenaCap;
      const hasTiredCheerEngine = [...p.frontSlots, ...p.backSlots].some(
        (b) =>
          b !== null &&
          !isBoardCardInactive(b) &&
          !b.effectsDisabled &&
          (b.card.effects ?? '').toLowerCase().includes('"tired" in its name')
      );
      const hasTiredOnFront =
        hasTiredCheerEngine &&
        p.frontSlots.some((b) => b !== null && (b.card.name ?? '').toLowerCase().includes('tired'));
      const hasZeroAtkNonBuildingFront = p.frontSlots.some(
        (b) =>
          b !== null &&
          !isBuildingCard(b.card) &&
          (Boolean(b.customFlags?.tempHeadlineHp) || (getEffectiveBoardAtk(state, actor, b) ?? 0) === 0)
      );
      const hasWeakFrontFodder = p.frontSlots.some(
        (b) =>
          b !== null &&
          !b.customFlags?.isClown &&
          (getEffectiveBoardAtk(state, actor, b) ?? 0) <= 1 &&
          (getEffectiveBoardHp(b) ?? 0) <= 2
      );
      const handHasStrongerFrontPlay = p.hand.some(
        (hc) =>
          !hc.isMpCard &&
          isMinionCard(hc) &&
          ((hc.atk ?? 0) >= 2 || (hc.effects ?? '').toLowerCase().includes('search your deck'))
      );
      const preferFrontSideline =
        hasTiredOnFront ||
        hasZeroAtkNonBuildingFront ||
        p.hand.length <= 1 ||
        (frontClogged && hasWeakFrontFodder && handHasStrongerFrontPlay);

      if (lbl.includes('from front')) {
        return preferFrontSideline ? 62 : 12;
      }
      if (lbl.includes('from hand')) {
        return preferFrontSideline ? 18 : 54;
      }
    }

    // Modal Combat-fog choices (e.g. "Choose First Effect" -> Draw 2 / Gain 2 HP / Heal 5 missing HP):
    if (titleLow.includes('choose first effect')) {
      if (lbl.includes('draw 2')) {
        return p.deck.length <= 3 ? -65 : 50;
      }
      if (lbl.includes('gain 2 hp')) {
        return p.life <= 6 ? 56 : 38;
      }
      if (lbl.includes('heal a card')) {
        let maxMiss = 0;
        for (const b of [...p.frontSlots, ...p.backSlots]) {
          if (!b || b.maxHp === null || b.currentHp === null) continue;
          const miss = Math.max(0, b.maxHp - b.currentHp);
          if (miss > maxMiss) maxMiss = miss;
        }
        return maxMiss >= 3 ? 44 + maxMiss * 2 : 8;
      }
    }

    if (opt.ops.length === 0 || lbl.includes('skip') || lbl.includes('decline')) return 4;
    if (lbl.includes('destroy newly played')) return -10;

    // Machines L2 D (Use): strongly prefer creating a Drone over hoarding excess Material,
    // UNLESS popping top-of-deck into a Drone would endanger upcoming Draw-phase survival!
    if (prompt.title.toLowerCase().includes('machines')) {
      if (lbl.includes('as drone')) {
        const survival = computeDeckSurvivalStatus(state, actor);
        if (survival.totalMatchCards >= 6 && survival.turnsUntilDeckOut <= 1) {
          return -55;
        }
        if (w.machinesMaterialHoardPenalty > 0) {
          const boardFrontAndDrones =
            p.frontSlots.filter((s) => s !== null && !isBoardCardInactive(s)).length +
            p.backSlots.filter((s) => s !== null && s.card.faceState === 'DRONE').length;
          return p.resources.machineMaterial >= 4 || boardFrontAndDrones <= 1 ? 38 : 24;
        }
      }
      if (
        w.machinesMaterialHoardPenalty > 0 &&
        lbl.includes('+1 material') &&
        p.resources.machineMaterial >= 5
      ) {
        return 6;
      }
    }

    if (lbl.includes('drain 1 mp') && lbl.includes('dmg')) return 46;
    if (lbl.includes('pay 8 cheers')) return 48;
    // Gene Converter DUR-vs-HP balancing: drain whichever stat is higher so Gene Converter
    // survives twice as many non-GH plays + draws instead of dying at 0 DUR while still at full HP!
    if (lbl.includes('reduce dur by 1') || lbl.includes('reduce hp by 1')) {
      const convInst = prompt.context.sourceInstanceId
        ? findBoardInstance(state, prompt.context.sourceInstanceId)?.instance
        : undefined;
      if (convInst) {
        const curDur = convInst.currentDur ?? 0;
        const curHp = getEffectiveBoardHp(convInst) ?? convInst.currentHp ?? 0;
        if (lbl.includes('reduce dur by 1')) {
          return curDur >= curHp ? 36 : curDur <= 1 ? -25 : 18;
        }
        return curHp > curDur ? 36 : curHp <= 1 ? -25 : 18;
      }
    }
    if (lbl.includes('enable gene effects')) {
      const hostInst = prompt.context.sourceInstanceId
        ? findBoardInstance(state, prompt.context.sourceInstanceId)?.instance
        : undefined;
      if (!hostInst) return 38;
      const stack = analyzeAbsorbedGeneStack(hostInst);
      if (
        stack.huskFuelCount >= 2 ||
        stack.activeGeneCount === 0 ||
        hostInst.absorbedCards.length >= 2 + stack.activeGeneCount
      ) {
        return 42;
      }
      return 12;
    }

    if (lbl.includes('draw') || lbl.includes('heal') || lbl.includes('+')) return 24;
    return 15;
  }

  if (prompt.kind === 'SORCERERS_GS_CHOOSE_CARD') {
    const targetId = action.selectedTargetIds?.[0];
    const cand = prompt.candidates.find((c) => c.id === targetId);
    if (cand && cand.ref.kind === 'DECK_INDEX') {
      const card = p.deck[cand.ref.index];
      if (card) {
        const cost = estimateMultiResourceCost(card, getDeclaredFactionCount(p));
        const prior = lookupCardPrior(genome, card);
        const engineBoost = (prior?.mulliganPriority ?? 0) * 3.0 + (prior?.boardEngineBonus ?? 0) * 2.5;
        return (
          computeHandCardValue(card, state, actor, genome) * 5 +
          Math.max(0, 4 - cost) * 3 +
          engineBoost
        );
      }
    }
    return 0;
  }

  if (prompt.kind === 'CHOOSE_TARGETS') {
    const ids = action.selectedTargetIds ?? [];
    const titleLower = prompt.title.toLowerCase();
    const descLower = prompt.description.toLowerCase();

    // Jelleagle Step 2: Destroy Cards (Total HP = X) — MUST sum to exact X using OPPONENT cards only!
    const exactHpMatch = /total\s+hp\s*=\s*(\d+)/i.exec(prompt.title);
    if (exactHpMatch) {
      const targetSum = parseInt(exactHpMatch[1], 10);
      if (ids.length === 0) return -25;
      let hpSum = 0;
      let oppThreatSum = 0;
      for (const id of ids) {
        const cand = prompt.candidates.find((c) => c.id === id);
        if (!cand || cand.ref.kind !== 'BOARD_CARD') return -150;
        const f = findBoardInstance(state, cand.ref.instanceId);
        if (!f || f.instance.controller === actor) return -150;
        const hp = getEffectiveBoardHp(f.instance);
        if (hp === null) return -150;
        hpSum += hp;
        oppThreatSum += quickBoardThreat(state, f.playerId, f.instance.instanceId, genome);
      }
      if (hpSum !== targetSum) return -125;
      return 65 + oppThreatSum * 2.0;
    }

    // Zal Arena C (Exh): Choose 2 Cards to Duel — strictly pair [1 own HP card, 1 enemy HP card]!
    if (titleLower.includes('cards to duel')) {
      if (ids.length !== 2) return -200;
      const candA = prompt.candidates.find((c) => c.id === ids[0]);
      const candB = prompt.candidates.find((c) => c.id === ids[1]);
      if (!candA || !candB || candA.ref.kind !== 'BOARD_CARD' || candB.ref.kind !== 'BOARD_CARD') {
        return -200;
      }
      const fA = findBoardInstance(state, candA.ref.instanceId);
      const fB = findBoardInstance(state, candB.ref.instanceId);
      if (!fA || !fB) return -200;
      return scoreZalArenaDuelPair(
        state,
        actor,
        fA.instance,
        fB.instance,
        prompt.context.sourceInstanceId,
        genome
      );
    }

    // Zal Merchant G/R (Use): Reveal & Play Card without (Play) at -1 avg cost!
    if (titleLower.includes('reveal & play card')) {
      if (ids.length !== 1) return -100;
      const cand = prompt.candidates.find((c) => c.id === ids[0]);
      if (!cand || cand.ref.kind !== 'HAND_INDEX') return -100;
      return scoreZalMerchantHandCandidate(
        state,
        actor,
        cand.ref.owner,
        cand.ref.index,
        genome,
        cardCatalog
      );
    }

    // Experiment: Mirror (Play): Copy Own Field Card Effect — copy highest-value active allied engine!
    if (titleLower.includes('copy own field card effect')) {
      if (ids.length !== 1) return -80;
      const cand = prompt.candidates.find((c) => c.id === ids[0]);
      if (!cand || cand.ref.kind !== 'BOARD_CARD') return -80;
      const f = findBoardInstance(state, cand.ref.instanceId);
      if (!f || f.instance.controller !== actor) return -80;
      return 35 + scoreMirrorCopyBoardAlly(f.instance, genome);
    }

    // Zal Teleporter E (Exh) Step 1: Choose board card to teleport cross-row!
    if (prompt.context.sourceCard && isZalTeleporterCard(prompt.context.sourceCard)) {
      if (ids.length !== 1) return -80;
      const cand = prompt.candidates.find((c) => c.id === ids[0]);
      if (!cand || cand.ref.kind !== 'BOARD_CARD') return -80;
      const f = findBoardInstance(state, cand.ref.instanceId);
      if (!f) return -80;
      return scoreZalTeleporterTarget(state, actor, f.instance, genome).score;
    }

    // Tag Partner C (Auto -> Use) — Tag In?:
    // ONLY tag in a Back/Crowd card when it is a real attacker that improves damage/survival;
    // NEVER tag in a 0/null-ATK Back spell (return < 0 so `ids.length === 0` Skip = 0 wins cleanly)!
    if (titleLower.includes('tag in?')) {
      if (ids.length === 0) return 0;
      const cand = prompt.candidates.find((c) => c.id === ids[0]);
      if (!cand || cand.ref.kind !== 'BOARD_CARD') return -120;
      const f = findBoardInstance(state, cand.ref.instanceId);
      if (!f || f.instance.controller !== actor) return -120;
      const backInst = f.instance;
      const under = backInst.card.originalFace ?? backInst.card;
      const underEff = (under.effects ?? '').toLowerCase();
      const newAtk = isCrowdMember(backInst)
        ? (under.atk ?? 0)
        : (getEffectiveBoardAtk(state, actor, backInst) ?? under.atk ?? 0);
      const newHp = isCrowdMember(backInst)
        ? (under.hp ?? 0)
        : (getEffectiveBoardHp(backInst) ?? under.hp ?? 0);
      if (!isMinionCard(under) || (newAtk <= 0 && !underEff.includes('set the hp'))) {
        return -140;
      }
      if (underEff.includes('destroy all cards on your field')) {
        return -120;
      }
      const tagInst = prompt.context.sourceInstanceId
        ? findBoardInstance(state, prompt.context.sourceInstanceId)?.instance
        : undefined;
      const tagAtk = tagInst ? (getEffectiveBoardAtk(state, actor, tagInst) ?? 1) : 1;
      const tagHp = tagInst ? (getEffectiveBoardHp(tagInst) ?? 3) : 3;
      const payload =
        prompt.activeOp.op === 'FACTION_CUSTOM'
          ? (prompt.activeOp.payload as { attackItem?: { targetInstanceId?: string | null } } | undefined)
          : undefined;
      const tgtId = payload?.attackItem?.targetInstanceId ?? null;
      const tgtInst = tgtId ? findBoardInstance(state, tgtId)?.instance : undefined;
      const tgtAtk = tgtInst ? (getEffectiveBoardAtk(state, otherPlayer(actor), tgtInst) ?? 0) : 0;
      const tgtHp = tgtInst ? (getEffectiveBoardHp(tgtInst) ?? 0) : 0;

      const setsOneHp = underEff.includes('set the hp of any card this card attacks to 1');
      const giantBonus =
        underEff.includes('deals 2 additional damage to minions with more atk') &&
        tgtInst &&
        isMinionCard(tgtInst.card) &&
        tgtAtk > newAtk
          ? 2
          : 0;
      const effNewDmg = setsOneHp && tgtInst ? Math.max(newAtk, tgtHp) : newAtk + giantBonus;
      const tagDies = tgtInst ? tagHp <= tgtAtk : false;
      const newKills = tgtInst ? effNewDmg >= tgtHp && tgtHp > 0 : false;
      const tagKills = tgtInst ? tagAtk >= tgtHp && tgtHp > 0 : false;

      if (!tgtInst) {
        // Direct face attack: only tag in if new attacker deals strictly more face damage and doesn't starve Crowd target!
        const crowdCount = p.backSlots.filter((s) => isCrowdMember(s)).length;
        const desired = computeDesiredArenaCrowdTarget(state, actor, genome, matchup).desiredCrowds;
        if (
          newAtk >= tagAtk + 2 &&
          (newAtk >= state.players[otherPlayer(actor)].life || crowdCount >= desired)
        ) {
          return 25 + (newAtk - tagAtk) * 8;
        }
        return -35;
      }

      if ((newKills && !tagKills) || (tagDies && newHp > tgtAtk) || (tagHp === 1 && newHp >= 3)) {
        return 42 + effNewDmg * 5 + newHp * 2;
      }
      return -35;
    }

    if (ids.length === 0) return 0;
    const harmful = isHarmfulOp(prompt.activeOp);
    const isSelfReanimate =
      prompt.activeOp.op === 'FACTION_CUSTOM' &&
      prompt.activeOp.handlerId === 'RA_REANIMATE_FILTER';
    const isOwnFieldBury =
      (prompt.activeOp.op === 'FACTION_CUSTOM' &&
        prompt.activeOp.handlerId === 'RA_BURY_OWN_FIELD') ||
      (titleLower.includes('bury') &&
        prompt.candidates.every(
          (c) => c.ref.kind === 'BOARD_CARD' && findBoardInstance(state, c.ref.instanceId)?.playerId === actor
        ));

    const isOwnExhaustCost =
      prompt.activeOp.op === 'FACTION_CUSTOM' &&
      prompt.activeOp.handlerId === 'mc_rule_g_exhaust_for_power';
    const isOwnFieldAttachCost = prompt.activeOp.op === 'ATTACH_OWN_BOARD_CARDS_TO_SELF';
    const isGsReanimatorDiscard = prompt.activeOp.op === 'GS_REANIMATORS_DISCARD_HAND';
    const isOwnFrontToHusk =
      titleLower.includes('into husk') || descLower.includes('0/1 dur 1 husk');
    const isExhaustTargetPrompt = prompt.activeOp.op === 'EXHAUST_TARGET';
    const isSilenceOrFreezePrompt =
      titleLower.includes('silence minion or building') ||
      titleLower.includes('silence & freeze');
    const isFreezeAlso = titleLower.includes('silence & freeze');
    const isOwnSacrificeForHpDamage =
      titleLower.includes('to launch') ||
      (descLower.includes('destroy') && descLower.includes('its hp'));
    const hasEncoreFinish = prompt.remainingOps.some((op) => op.op === 'ENCORE_CHANT_FINISH');
    const isEncoreSidelineStep = hasEncoreFinish && prompt.activeOp.op === 'SIDELINE_TARGET';
    const isEncoreHeadlineStep = hasEncoreFinish && prompt.activeOp.op === 'HEADLINE_TARGET';
    const isMimicCopyTarget = prompt.activeOp.op === 'MIMIC_CHOOSE_FRONT_CARD';
    const isDeckToAbsorbTutor =
      (prompt.activeOp.op === 'FACTION_CUSTOM' &&
        prompt.activeOp.handlerId.includes('TUTOR_ABSORB')) ||
      descLower.includes('absorb underneath');
    const isOneHpOnlyReanimate =
      (prompt.activeOp.op === 'FACTION_CUSTOM' &&
        prompt.activeOp.handlerId === 'RA_ANIMATOR_REANIMATE_UP_TO_3') ||
      titleLower.includes('(1 hp)');
    const isAnyReanimatePrompt =
      isSelfReanimate ||
      isOneHpOnlyReanimate ||
      (titleLower.includes('reanimate') &&
        prompt.candidates.some((c) => c.ref.kind === 'DISCARD_INDEX'));
    const dealDamageAmount =
      prompt.activeOp.op === 'DEAL_DAMAGE' ? prompt.activeOp.amount : undefined;
    const isPositiveDurModifyPrompt =
      prompt.activeOp.op === 'MODIFY_DUR' && prompt.activeOp.delta > 0;
    const isZalCellBanishPrompt = Boolean(
      prompt.context.sourceCard && isZalCellCard(prompt.context.sourceCard)
    );
    const isSidelineTargetPrompt = prompt.activeOp.op === 'SIDELINE_TARGET';
    const isHeadlineTargetPrompt = prompt.activeOp.op === 'HEADLINE_TARGET';
    const isFreeHeadlinePrompt =
      prompt.activeOp.op === 'HEADLINE_TARGET' && Boolean(prompt.activeOp.free);
    const isSidelineFromHandPrompt = prompt.activeOp.op === 'SIDELINE_FROM_HAND';
    const isOpeningAttackPrompt = prompt.activeOp.op === 'OPENING_IMMEDIATE_ATTACK';
    const isManeaterTargetPrompt = prompt.activeOp.op === 'MANEATER_PLAY';
    const isManeaterOwnSacrificePrompt =
      prompt.activeOp.op === 'DESTROY_TARGET' &&
      titleLower.includes('destroy own minion');
    const isArenaCombatantTutorPrompt =
      prompt.activeOp.op === 'SEARCH_DECK_BY_NAME' &&
      prompt.activeOp.nameSubstring.toLowerCase() === 'combatant';
    const isArenaCrowdTutorPrompt =
      prompt.activeOp.op === 'SEARCH_DECK_BY_NAME' &&
      prompt.activeOp.nameSubstring.toLowerCase() === 'crowd';
    const isArenaClownSummonPrompt = prompt.activeOp.op === 'SUMMON_CLOWNS_FROM_DISCARD';
    const isArenaCrowdFromDiscardPrompt =
      prompt.activeOp.op === 'PLAY_CROWD_MEMBERS_FROM_DISCARD';
    const isUnexhaustTargetPrompt = prompt.activeOp.op === 'UNEXHAUST_TARGET';
    const isPermanentBuffPrompt = prompt.activeOp.op === 'GRANT_PERMANENT_BUFF';
    const srcEffLower = (prompt.context.sourceCard?.effects ?? '').toLowerCase();
    const srcInst = prompt.context.sourceInstanceId
      ? findBoardInstance(state, prompt.context.sourceInstanceId)?.instance
      : undefined;
    const availDrainMp =
      (srcInst?.attachedMp.length ?? 0) +
      getHandMpCardsCount(p) +
      Math.max(0, getManaBatteryReserveHp(p) - 1);
    const buildingBonusDamage =
      srcEffLower.includes('would damage a building') && availDrainMp >= 1;

    let sum = 0;
    for (const id of ids) {
      const cand = prompt.candidates.find((c) => c.id === id);
      if (!cand) continue;
      sum += preScorePromptCandidate(state, actor, cand, harmful, genome, matchup, {
        isOwnFieldBury,
        isOwnExhaustCost,
        isOwnFieldAttachCost,
        isGsReanimatorDiscard,
        isOwnSacrificeForHpDamage,
        isEncoreSidelineStep,
        isEncoreHeadlineStep,
        isMimicCopyTarget,
        isDeckToAbsorbTutor,
        isSelfReanimate: isAnyReanimatePrompt,
        isOneHpOnlyReanimate,
        isOwnFrontToHusk,
        isExhaustTargetPrompt,
        isSilenceOrFreezePrompt,
        isFreezeAlso,
        isPositiveDurModifyPrompt,
        isZalCellBanishPrompt,
        isSidelineTargetPrompt,
        isHeadlineTargetPrompt,
        isFreeHeadlinePrompt,
        isSidelineFromHandPrompt,
        isOpeningAttackPrompt,
        isManeaterTargetPrompt,
        isManeaterOwnSacrificePrompt,
        isArenaCombatantTutorPrompt,
        isArenaCrowdTutorPrompt,
        isArenaClownSummonPrompt,
        isArenaCrowdFromDiscardPrompt,
        isUnexhaustTargetPrompt,
        isPermanentBuffPrompt,
        dealDamageAmount,
        buildingBonusDamage,
        sourceInstanceId: prompt.context.sourceInstanceId,
      });
      if (
        isSelfReanimate &&
        cand.ref.kind === 'DISCARD_INDEX' &&
        state.players[cand.ref.owner].discard[cand.ref.index]?.id === prompt.context.sourceCard.id
      ) {
        sum -= 60;
      }
    }
    return sum;
  }

  if (prompt.kind === 'CHOOSE_COST_CARDS') {
    const ids = action.selectedTargetIds ?? [];
    const customHandlerId =
      prompt.continuation.kind === 'FACTION_CUSTOM' ? prompt.continuation.handlerId : '';

    // Gene Hunters G/R (Use) Field Absorb Step 1: Choose Host Card!
    // NEVER invert by choosing a 0/1 Husk or Gene-suppressed unit as the host; prefer durable
    // Front tanks (0/6, 1/4, 2/4), protected Back hosts (Bio Gel, Gene Vault), or a hungry
    // mandatory Consume-Gene host needing Husk fuel before Draw phase!
    if (customHandlerId === 'GENE_RULE_ABSORB_HOST') {
      const cand = prompt.candidates.find((c) => c.id === ids[0]);
      if (!cand || cand.ref.kind !== 'BOARD_CARD') return -80;
      const found = findBoardInstance(state, cand.ref.instanceId);
      if (!found) return -80;
      const inst = found.instance;
      const controlledAll = [...p.frontSlots, ...p.backSlots].filter(
        (b): b is NonNullable<typeof b> => b !== null && b.controller === actor
      );
      // Line A Cleave: unexhausted temp-absorb scaler (Ultimate Lifeform) in Group phase absorbs Husks/fodder!
      if (
        state.phase === 'G' &&
        !inst.exhausted &&
        !isBoardCardInactive(inst) &&
        isTempAbsorbScalerCard(inst.card) &&
        (inst.row === 'front' ||
          (hasFactionAccess(p, 'Gene Hunters', 3, undefined, state) &&
            p.frontSlots.some((s) => s === null)))
      ) {
        const hasFeedFodder = controlledAll.some(
          (b) =>
            b.instanceId !== inst.instanceId &&
            (b.card.faceState === 'HUSK' ||
              b.card.faceState === 'DRONE' ||
              isExpendableEmptyStarterUnit(b) ||
              (b.currentDur !== null &&
                b.currentDur <= 1 &&
                !isPrimaryOnFieldEngine(b.card, genome) &&
                analyzeAbsorbedGeneStack(b).activeGeneCount === 0))
        );
        if (hasFeedFodder) return 88;
      }

      let hostScore = 25 + scoreGeneHostSuitability(state, actor, inst);
      const hasAmorphousTargetOnField = controlledAll.some(
        (b) => b.instanceId !== inst.instanceId && isAbsorbPopFreeMinionCard(b.card)
      );
      if (hasAmorphousTargetOnField && hostHasPoppableFaceupMinion(inst)) {
        hostScore += 38;
      }
      if (!areInstanceGeneEffectsSuppressed(inst)) {
        const stack = analyzeAbsorbedGeneStack(inst);
        const hEff = (inst.card.effects ?? '').toLowerCase();
        if (stack.consumeThreeGrowGeneCount > 0 && inst.absorbedCards.length < 3) {
          hostScore += 48;
        } else if (stack.mandatoryAutoConsumeCount > 0 && stack.safeFuelBuffer === 0) {
          hostScore += 38;
        } else if (
          (stack.mandatoryAutoConsumeCount > 0 && stack.safeFuelBuffer === 1) ||
          (stack.repeatableConsumeGeneCount > 0 && stack.safeFuelBuffer === 0)
        ) {
          hostScore += 18;
        } else if (
          hEff.includes('search your deck') &&
          hEff.includes('absorb') &&
          inst.absorbedCards.length === 0
        ) {
          hostScore += 22;
        }
      }
      return hostScore;
    }

    // Gene Hunters G/R (Use) Field Absorb Step 2: Choose Target Card to Absorb under `hostInst`!
    if (customHandlerId === 'GENE_RULE_ABSORB_TARGET') {
      const cand = prompt.candidates.find((c) => c.id === ids[0]);
      if (!cand || cand.ref.kind !== 'BOARD_CARD') return -80;
      const found = findBoardInstance(state, cand.ref.instanceId);
      const hostId =
        prompt.continuation.kind === 'FACTION_CUSTOM'
          ? prompt.continuation.sourceInstanceId
          : undefined;
      const hostFound = hostId ? findBoardInstance(state, hostId) : undefined;
      if (!found || !hostFound) return -80;
      const inst = found.instance;
      const hostInst = hostFound.instance;
      const hostSuppressed = areInstanceGeneEffectsSuppressed(hostInst);
      const hostStack = analyzeAbsorbedGeneStack(hostInst);
      const targetStack = analyzeAbsorbedGeneStack(inst);

      // 0a. Line A Cleave: feed Husks / expendable fodder into an unexhausted Group-phase temp-absorb scaler!
      if (
        state.phase === 'G' &&
        !hostInst.exhausted &&
        !isBoardCardInactive(hostInst) &&
        isTempAbsorbScalerCard(hostInst.card)
      ) {
        if (
          isPrimaryOnFieldEngine(inst.card, genome) ||
          (targetStack.activeGeneCount > 0 && !isGeneHostVulnerable(inst))
        ) {
          return -78;
        }
        if (
          isCrowdMember(inst) &&
          playerWantsArenaCrowds(state, actor)
        ) {
          return inst.exhausted ? -42 : -76;
        }
        if (
          inst.card.faceState === 'HUSK' ||
          inst.card.faceState === 'DRONE' ||
          isExpendableEmptyStarterUnit(inst) ||
          (inst.currentDur !== null && inst.currentDur <= 1 && !isCrowdMember(inst))
        ) {
          return 68 + Math.min(inst.absorbedCards.length, 4) * 4;
        }
      }

      // 0b. Amorphous Mass free-play pop: absorb Amorphous Mass onto a host carrying a faceup absorbed minion!
      if (isAbsorbPopFreeMinionCard(inst.card) && hostHasPoppableFaceupMinion(hostInst)) {
        if (!hostSuppressed) {
          let otherExpendableFront = 0;
          let valuableFront = 0;
          for (const f of p.frontSlots) {
            if (!f || f.instanceId === inst.instanceId || !isMinionCard(f.card) || f.card.faceState === 'VOID') {
              continue;
            }
            const fAtk = getEffectiveBoardAtk(state, actor, f) ?? 0;
            const fHp = getEffectiveBoardHp(f) ?? 1;
            if (
              f.card.faceState === 'HUSK' ||
              f.card.faceState === 'DRONE' ||
              isExpendableEmptyStarterUnit(f) ||
              (fAtk <= 1 && fHp <= 2 && f.absorbedCards.length === 0 && !isPrimaryOnFieldEngine(f.card, genome))
            ) {
              otherExpendableFront += 1;
            } else if (
              fAtk >= 2 ||
              fHp >= 3 ||
              f.absorbedCards.length >= 2 ||
              isPrimaryOnFieldEngine(f.card, genome)
            ) {
              valuableFront += 1;
            }
          }
          const poppedCreatesFrontFodder = hostInst.absorbedCards.some(
            (e) =>
              !e.faceDownHusk &&
              isMinionCard(e.card) &&
              (e.card.region === 'Front' || e.card.region === 'Any') &&
              (e.card.atk ?? 0) <= 1 &&
              (e.card.hp ?? 1) <= 2 &&
              !isPrimaryOnFieldEngine(e.card, genome)
          );
          if (valuableFront >= 1 && otherExpendableFront === 0 && !poppedCreatesFrontFodder) {
            return -68;
          }
        }
        return 74;
      }

      // 0c. Line B Super-Host Tuck: tuck an exhausted `Gene S (Auto): Consume 3 -> +2/+2` unit under a durable host
      //     ONLY when combined `absorbedCards.length >= 3` (never `< 3`, which self-destructs at Start phase!)
      if (isConsumeThreeGrowSelfDestructGene(inst.card)) {
        if (!inst.exhausted && state.phase === 'G' && inst.row === 'front') return -55;
        if (hostSuppressed) return -50;
        const combinedAbsorbed = hostInst.absorbedCards.length + 1 + inst.absorbedCards.length;
        if (combinedAbsorbed < 3) return -92;
        if (scoreGeneHostSuitability(state, actor, hostInst) >= 12) {
          return 68 + Math.min(combinedAbsorbed - 3, 2) * 4;
        }
        return -45;
      }

      // 0d. Never blindly tuck a downside `Gene E (Auto): Turn Front Minion into Husk` onto a lone Front boss!
      if (hasEndPhaseFrontSelfHuskGene(inst.card) && !hostSuppressed) {
        return -62;
      }

      // 1. Migrate an endangered Gene+Fuel stack off a dying/1-DUR host onto a healthy non-suppressed host!
      if (
        targetStack.activeGeneCount > 0 &&
        isGeneHostVulnerable(inst) &&
        !hostSuppressed &&
        !isGeneHostVulnerable(hostInst)
      ) {
        return 70 + targetStack.activeGeneCount * 8;
      }
      // Never swallow a healthy multi-Gene host under another card!
      if (targetStack.activeGeneCount > 0 && !isGeneHostVulnerable(inst)) {
        return -75;
      }

      // 2. Feed facedown Husk fuel to a hungry Consume-Gene host (remember `consumeAttachedCards`
      //    ALWAYS consumes `faceDownHusk` entries before face-up Gene entries regardless of index!)
      const providesHuskBuffer = inst.card.faceState === 'HUSK' || targetStack.huskFuelCount > 0;
      if (!hostSuppressed && providesHuskBuffer) {
        if (hostStack.consumeThreeGrowGeneCount > 0 && hostInst.absorbedCards.length < 3) {
          return 72;
        }
        if (hostStack.mandatoryAutoConsumeCount > 0 && hostStack.safeFuelBuffer === 0) {
          return 66;
        }
        if (
          (hostStack.mandatoryAutoConsumeCount > 0 && hostStack.safeFuelBuffer === 1) ||
          (hostStack.repeatableConsumeGeneCount > 0 && hostStack.safeFuelBuffer === 0)
        ) {
          return 48;
        }
      }

      // 3. Tuck a dedicated Tuck-Gene engine (Slimalgae, Failed Merge, Dinomoss, Fungus) underneath
      //    a durable non-suppressed host — NEVER tuck standalone on-field engines (Gene Converter,
      //    Consumption Cube, Roaming Researcher, Violent Bunker) or >= 2 ATK fighters!
      if (isDedicatedTuckGeneCard(inst.card)) {
        if (hostSuppressed) return -70;
        const hostSuit = scoreGeneHostSuitability(state, actor, hostInst);
        const selfSuit = scoreGeneHostSuitability(state, actor, inst);
        if (hostSuit <= selfSuit + 3) return -35;
        if (isMandatoryAutoConsumeGene(inst.card)) return 64;
        if (isRepeatableConsumeGene(inst.card)) return 56;
        return 50;
      }

      // 4. Pre-loading a fresh host (`activeGeneCount === 0`) with cheap/1-DUR non-Gene fuel
      const isCheapFodder =
        inst.card.faceState === 'HUSK' ||
        inst.card.faceState === 'DRONE' ||
        isBoardCardInactive(inst) ||
        (inst.currentDur !== null && inst.currentDur <= 1 && (getEffectiveBoardAtk(state, actor, inst) ?? 0) <= 1);
      if (isCheapFodder && hostStack.activeGeneCount === 0) {
        return 26;
      }
      return -40 - quickBoardThreat(state, found.playerId, inst.instanceId, genome);
    }

    // Gene Hunters L3 G/R (Use) Move Any Step 1: Choose "Any" card to reposition
    if (customHandlerId === 'GENE_RULE_MOVE_CARD') {
      const cand = prompt.candidates.find((c) => c.id === ids[0]);
      if (!cand || cand.ref.kind !== 'BOARD_CARD') return -60;
      const found = findBoardInstance(state, cand.ref.instanceId);
      if (!found) return -60;
      const inst = found.instance;
      const effAtk = getEffectiveBoardAtk(state, actor, inst) ?? 0;
      const eff = (inst.card.effects ?? '').toLowerCase();
      const prior = lookupCardPrior(genome, inst.card);
      const stack = analyzeAbsorbedGeneStack(inst);
      const wantsBackProtection =
        Boolean(prior?.fragileBackEngine) ||
        (effAtk <= 1 &&
          (eff.includes('convert') || eff.includes('draw ') || eff.includes('search your deck'))) ||
        (stack.activeGeneCount > 0 && isGeneHostVulnerable(inst));
      if (inst.row === 'front' && wantsBackProtection) {
        return 48 + stack.activeGeneCount * 6;
      }
      if (
        inst.row === 'back' &&
        state.phase === 'G' &&
        !inst.exhausted &&
        (effAtk >= 3 || isTempAbsorbScalerCard(inst.card))
      ) {
        return 48 + effAtk * 2;
      }
      return -28;
    }

    // Gene Hunters L3 G/R (Use) Move Any Step 2: Choose destination slot
    if (customHandlerId === 'GENE_RULE_MOVE_DEST') {
      const cand = prompt.candidates.find((c) => c.id === ids[0]);
      const movedId =
        prompt.continuation.kind === 'FACTION_CUSTOM'
          ? prompt.continuation.sourceInstanceId
          : undefined;
      const movedFound = movedId ? findBoardInstance(state, movedId) : undefined;
      if (!cand || cand.ref.kind !== 'BOARD_SLOT' || !movedFound) return -40;
      const movedInst = movedFound.instance;
      const effAtk = getEffectiveBoardAtk(state, actor, movedInst) ?? 0;
      const wantsFrontAttack =
        movedInst.row === 'back' &&
        state.phase === 'G' &&
        (effAtk >= 3 || isTempAbsorbScalerCard(movedInst.card));
      if (wantsFrontAttack) {
        return cand.ref.row === 'front' ? 48 : -25;
      }
      return cand.ref.row === 'back' ? 48 : -25;
    }

    // Gene Hunters G/R (Use) Convert Hand Card to Husk: strongly prefer facedown MP / duplicate starters / excess fodder,
    // NEVER pitching a non-duplicate primary engine (Replicating Slimalgae, Queen Beever, Roaming Researcher, Gene Converter)!
    if (customHandlerId === 'GENE_RULE_HAND_TO_HUSK') {
      const cand = prompt.candidates.find((c) => c.id === ids[0]);
      if (!cand || cand.ref.kind !== 'HAND_INDEX') return -60;
      const card = p.hand[cand.ref.index];
      if (!card) return -60;
      if (card.isMpCard) {
        const handMpNow = getHandMpCardsCount(p);
        const isSorcL3 = hasFactionAccess(p, 'Sorcerers', 3, undefined, state);
        const minKeepMp = isSorcL3 ? 3 : 1;
        return handMpNow > minKeepMp ? 58 : 46;
      }
      const prior = lookupCardPrior(genome, card);
      const baseId = (card.originalFace ?? card).id;
      const dupCount = p.hand.filter(
        (hc) => !hc.isMpCard && hc.faceState !== 'HUSK' && (hc.originalFace ?? hc).id === baseId
      ).length;
      const declared = getDeclaredFactionCount(p);
      const cardEff = (card.effects ?? '').toLowerCase();
      const isPlayableLowAbsorbOpener = (hc: CardDefinition): boolean => {
        if (hc.isMpCard || hc.faceState === 'HUSK') return false;
        const reqA = parseCardCost(hc, declared).geneAbsorb;
        const he = (hc.effects ?? '').toLowerCase();
        return reqA >= 1 && reqA <= 2 && !he.includes('absorb all');
      };
      const lowAbsorbOpenersCount = p.hand.filter(isPlayableLowAbsorbOpener).length;

      let protectPenalty = 0;
      if (dupCount >= 2) {
        protectPenalty -= 16;
      } else {
        if (
          isPrimaryOnFieldEngine(card, genome) ||
          (hasCardGeneEffects(card) && isMandatoryAutoConsumeGene(card))
        ) {
          protectPenalty += 55;
        }
        if (isAbsorbPopFreeMinionCard(card)) protectPenalty += 24;
        if (cardEff.includes('absorb all')) protectPenalty += 18;
        if ((prior?.handKeepBonus ?? 0) >= 3.0) protectPenalty += 22;
        if (matchup?.selfWinPlan?.winConCardIds.has(baseId)) protectPenalty += 20;
      }
      if (lowAbsorbOpenersCount === 1 && isPlayableLowAbsorbOpener(card)) {
        protectPenalty += 48;
      }
      return (
        42 -
        computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 3.0 -
        protectPenalty
      );
    }

    // Zal Teleporter E (Exh) Step 2: Choose Empty Slot — move target into its disruptive/rescued destination row!
    if (prompt.title.toLowerCase().includes('choose empty slot')) {
      const cand = prompt.candidates.find((c) => c.id === ids[0]);
      const movedId =
        prompt.continuation.kind === 'FACTION_CUSTOM'
          ? prompt.continuation.sourceInstanceId
          : undefined;
      const movedFound = movedId ? findBoardInstance(state, movedId) : undefined;
      if (!cand || cand.ref.kind !== 'BOARD_SLOT' || !movedFound) return -60;
      const plan = scoreZalTeleporterTarget(state, actor, movedFound.instance, genome);
      return cand.ref.row === plan.preferredRow ? 68 : -55;
    }

    const customStep =
      prompt.continuation.kind === 'FACTION_CUSTOM'
        ? (prompt.continuation.payload as { step?: string } | undefined)?.step
        : undefined;
    const commitStep =
      prompt.continuation.kind === 'COMMIT_STACK_PLAY_COST'
        ? prompt.continuation.step
        : undefined;
    const isCnCost =
      prompt.continuation.kind === 'PLAY_FROM_HAND_CN' || commitStep === 'CN';
    const isStorePowerCost =
      prompt.continuation.kind === 'PLAY_FROM_HAND_POWER' || commitStep === 'MACHINE_POWER';
    const isBuryHandCost =
      prompt.continuation.kind === 'PLAY_FROM_HAND_BURY' ||
      commitStep === 'BURY' ||
      (customHandlerId === 'RA_COMPLETE_REANIMATE_COST' && customStep === 'BURY');
    const isObliterateHandCost =
      prompt.continuation.kind === 'PLAY_FROM_HAND_OBLITERATE' || commitStep === 'OBLITERATE';
    const isDiscardHandCost =
      prompt.continuation.kind === 'PLAY_FROM_HAND_DISCARD' ||
      commitStep === 'DISCARD' ||
      isCnCost ||
      (!isBuryHandCost &&
        !isObliterateHandCost &&
        prompt.title.toLowerCase().includes('discard'));
    const discardingPlayIdx =
      prompt.continuation.kind === 'PLAY_FROM_HAND_DISCARD' ||
      prompt.continuation.kind === 'PLAY_FROM_HAND_CN'
        ? prompt.continuation.action.handIndex
        : -1;
    const obliteratingPlayIdx =
      prompt.continuation.kind === 'PLAY_FROM_HAND_OBLITERATE'
        ? prompt.continuation.action.handIndex
        : -1;
    const isPlayAbsorbCost =
      prompt.continuation.kind === 'PLAY_FROM_HAND_ABSORB' ||
      commitStep === 'ABSORB' ||
      (customHandlerId === 'RA_COMPLETE_REANIMATE_COST' && customStep === 'ABSORB');

    let incomingHostAllowsGenes = false;
    if (prompt.continuation.kind === 'PLAY_FROM_HAND_ABSORB') {
      const contAct = prompt.continuation.action;
      const baseCard = p.hand[contAct.handIndex];
      const incoming =
        contAct.playFutureSide &&
        baseCard?.linkedCardId &&
        cardCatalog?.has(baseCard.linkedCardId)
          ? cardCatalog.get(baseCard.linkedCardId)!
          : baseCard;
      if (incoming) {
        const incScript = getCardScript(incoming);
        const suppresses = Boolean(incScript?.hooks?.suppressesGeneEffects);
        incomingHostAllowsGenes =
          !suppresses && ((incoming.hp ?? 0) >= 3 || (incoming.dur ?? 0) >= 3);
      }
    } else if (
      prompt.continuation.kind === 'COMMIT_STACK_PLAY_COST' &&
      prompt.continuation.step === 'ABSORB'
    ) {
      const incoming = prompt.continuation.stackItem.card;
      const incScript = getCardScript(incoming);
      const suppresses = Boolean(incScript?.hooks?.suppressesGeneEffects);
      incomingHostAllowsGenes =
        !suppresses && ((incoming.hp ?? 0) >= 3 || (incoming.dur ?? 0) >= 3);
    }

    const maxLivingDraws = hasFactionAccess(p, 'Reanimators', 4, undefined, state) ? 2 : 1;
    const canProcLivingDraw = (p.livingBuryDrawsThisTurn ?? 0) < maxLivingDraws;

    let costPenalty = 0;
    let totalAbsorbUnits = 0;
    const batSpendCounts = new Map<string, number>();
    for (const id of ids) {
      if (id.startsWith('mp-bat:')) {
        const batId = id.slice('mp-bat:'.length).split(':')[0];
        batSpendCounts.set(batId, (batSpendCounts.get(batId) ?? 0) + 1);
      }
    }
    const livingReshuffleRisk =
      w.reanimatorsReshuffleRiskPenalty > 0 &&
      state.activePlayer === actor &&
      p.discard.length >= 8 &&
      p.deck.length <= 2;

    for (const id of ids) {
      const cand = prompt.candidates.find((c) => c.id === id);
      if (!cand) continue;
      if (cand.ref.kind === 'HAND_INDEX') {
        const candHandIdx = cand.ref.index;
        const card = p.hand[candHandIdx];
        if (card) {
          let fodderBonus = 0;
          if (isBuryHandCost) {
            const eff = (card.effects ?? '').toLowerCase();
            if (isCantPlayFromHandCard(card)) {
              fodderBonus -= 16.0 + w.reanimatorsDiscardPlayableFodderBonus * 1.2;
            }
            if (card.hasLiving) {
              fodderBonus += livingReshuffleRisk
                ? 22.0
                : canProcLivingDraw
                  ? -(10.5 + w.reanimatorsLivingBuryBonus * 0.8)
                  : -2.0;
            }
            if (eff.includes('(dis)') || eff.includes('if this card is buried')) {
              fodderBonus -= 8.0;
            }
          }
          if (isObliterateHandCost) {
            const eff = (card.effects ?? '').toLowerCase();
            if (card.isMpCard) {
              const handMpNow = getHandMpCardsCount(p);
              const isSorcL3 = hasFactionAccess(p, 'Sorcerers', 3, undefined, state);
              fodderBonus -= handMpNow > (isSorcL3 ? 3 : 1) ? 14.0 : 4.0;
            } else {
              const baseId = (card.originalFace ?? card).id;
              const remSameCopies = p.hand.filter(
                (hc, idx) =>
                  idx !== obliteratingPlayIdx &&
                  idx !== candHandIdx &&
                  !hc.isMpCard &&
                  (hc.originalFace ?? hc).id === baseId
              ).length;
              const isCoreDrawOrEngine =
                isOneShotSelfObliterateDrawSpell(card) ||
                isBoardDrainDrawTwoSpell(card) ||
                eff.includes('draw 2') ||
                isPrimaryOnFieldEngine(card, genome);
              if (remSameCopies === 0 && isCoreDrawOrEngine) {
                fodderBonus += 48.0;
              }
              if (hasFactionAccess(p, 'Sorcerers', 3, undefined, state)) {
                const remFaceup = p.hand.filter(
                  (hc, idx) =>
                    idx !== obliteratingPlayIdx && idx !== candHandIdx && !hc.isMpCard
                ).length;
                const recMp =
                  getHandMpCardsCount(p) +
                  p.discard.filter((hc) => hc.isMpCard).length +
                  Math.max(0, getManaBatteryReserveHp(p) - 1);
                if (remFaceup === 0 && recMp < 3 && p.deck.length > 0) {
                  fodderBonus += 45.0;
                }
              }
            }
          }
          if (isDiscardHandCost) {
            if (isUnplayableOffFactionCard(state, p, card)) {
              // Stolen off-faction L1+ cards we cannot legally play are #1 free discard fodder!
              fodderBonus -= 32.0;
            } else if (card.faceState === 'VOID') {
              const hasPurityOnField = [...p.frontSlots, ...p.backSlots].some((b) =>
                isActivePurityTokenGranter(b)
              );
              fodderBonus -= hasPurityOnField ? 4.0 : 18.0;
            } else if (card.isMpCard) {
              const handMpNow = getHandMpCardsCount(p);
              const isSorcL3 = hasFactionAccess(p, 'Sorcerers', 3, undefined, state);
              fodderBonus -= handMpNow > (isSorcL3 ? 3 : 1) ? 14.0 : 4.0;
            } else {
              const baseId = (card.originalFace ?? card).id;
              const dupCopies = p.hand.filter(
                (hc, idx) =>
                  idx !== discardingPlayIdx &&
                  !hc.isMpCard &&
                  hc.faceState !== 'VOID' &&
                  (hc.originalFace ?? hc).id === baseId
              ).length;
              if (dupCopies >= 2) {
                fodderBonus -= 9.0;
              } else if (isProtectedUniqueZalControlOrEngineInHand(card, p.hand)) {
                fodderBonus += 26.0;
              } else if (
                (p.loyalty.Kingdom ?? 0) >= 2 &&
                cardHasFaction(card, 'Kingdom') &&
                ((parseKingdomLevelCost(card.cost) ?? 0) >= 5 ||
                  ((parseKingdomLevelCost(card.cost) ?? 0) >= 4 &&
                    (lookupCardPrior(genome, card)?.boardEngineBonus ?? 0) >= 3.5))
              ) {
                // Protect the sole in-hand copy of Keep / Noble / Castle / Firestorm from early Zal discard tax!
                fodderBonus += 24.0;
              }
              if (isCantPlayFromHandCard(card)) {
                fodderBonus -= 22.0;
              }
              const cEffLow = (card.effects ?? '').toLowerCase();
              const linkedFace =
                cardHasFaction(card, 'Chronites') &&
                card.linkedCardId &&
                hasFactionAccess(p, 'Chronites', 2, undefined, state) &&
                cardCatalog?.has(card.linkedCardId)
                  ? cardCatalog.get(card.linkedCardId)
                  : undefined;
              const lEffLow = (linkedFace?.effects ?? '').toLowerCase();
              if (
                cEffLow.includes('(dis)') ||
                cEffLow.includes('if this card is discarded') ||
                lEffLow.includes('(dis)') ||
                lEffLow.includes('if this card is discarded')
              ) {
                fodderBonus -= 13.5;
              }
            }
          }
          const prior = lookupCardPrior(genome, card);
          if (prior?.buryFodderBonus) {
            fodderBonus -= prior.buryFodderBonus * 1.5;
          }
          if (matchup?.selfGameplan && (isDiscardHandCost || isObliterateHandCost)) {
            fodderBonus += evaluateMultiTurnDiscardHoldPenalty(
              state,
              actor,
              card,
              candHandIdx,
              matchup.selfGameplan
            );
          }
          costPenalty +=
            computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 2.5 +
            fodderBonus;
        }
      } else if (cand.id.startsWith('cn-pool:') || cand.id.startsWith('mp-pool:')) {
        costPenalty += 0.1;
      } else if (cand.ref.kind === 'SET_ASIDE_INDEX') {
        // Set-aside CN cards exist specifically to pay CN without shrinking hand size;
        // score at 2.2 so unplayable-from-hand / off-faction / dead VOID hand cards (negative penalty)
        // still pitch into Discard first, while ALL playable hand cards (7.5..30+) stay protected!
        const saCard = p.chroniteSetAsideCards[cand.ref.index];
        costPenalty += 2.2 + (saCard?.loyaltyLevel ?? 0) * 0.25;
      } else if (cand.id.startsWith('pwr-store:') || isStorePowerCost) {
        const storeInst =
          cand.ref.kind === 'BOARD_CARD'
            ? findBoardInstance(state, cand.ref.instanceId)?.instance
            : undefined;
        if (!storeInst) {
          costPenalty += 2.0;
        } else if (storeInst.currentDur !== null && storeInst.currentDur <= 1) {
          costPenalty += 0.3;
        } else if (storeInst.row === 'front' && (getEffectiveBoardHp(storeInst) ?? 99) <= 1) {
          costPenalty += 0.8;
        } else {
          const sEff = (storeInst.card.effects ?? '').toLowerCase();
          const scalesWithPower =
            sEff.includes('for each power') ||
            (sEff.includes('stored on this') && (sEff.includes('atk') || sEff.includes('damage')));
          if (scalesWithPower) {
            costPenalty += 9.0;
          } else if (getRemainingStoreCapacity(storeInst) === 0) {
            costPenalty += 1.4;
          } else {
            costPenalty += 2.2;
          }
        }
      } else if (cand.id.startsWith('mp-bat:')) {
        const batId = cand.id.slice('mp-bat:'.length).split(':')[0];
        const batHp = findBoardInstance(state, batId)?.instance.currentHp ?? 1;
        const totalSpentOnBat = batSpendCounts.get(batId) ?? 1;
        // Never kill a Mana Battery when spending multi-MP if Hand MP is available!
        costPenalty += totalSpentOnBat >= batHp ? 28.0 : 0.4;
      } else if (cand.ref.kind === 'BOARD_CARD') {
        const found = findBoardInstance(state, cand.ref.instanceId);
        if (found) {
          const inst = found.instance;
          totalAbsorbUnits += getAbsorbableUnitCountForInstance(inst);
          const isHusk = inst.card.faceState === 'HUSK';
          const isDrone = inst.card.faceState === 'DRONE';
          const isUnpoweredInactive =
            isPlayAbsorbCost &&
            isBoardCardInactive(inst) &&
            getDesiredSorcererAttachCount(inst.card) <= 1;
          const stack = analyzeAbsorbedGeneStack(inst);
          const isExposedGeneEngine =
            incomingHostAllowsGenes &&
            isDedicatedTuckGeneCard(inst.card) &&
            stack.activeGeneCount === 0 &&
            (getEffectiveBoardHp(inst) ?? 1) <= 2;
          const isSafeConsumeThreeTuck =
            isPlayAbsorbCost &&
            incomingHostAllowsGenes &&
            inst.exhausted &&
            isConsumeThreeGrowSelfDestructGene(inst.card) &&
            1 + inst.absorbedCards.length >= 3;
          const isUnsafeConsumeThreeTuck =
            isPlayAbsorbCost &&
            incomingHostAllowsGenes &&
            isConsumeThreeGrowSelfDestructGene(inst.card) &&
            1 + inst.absorbedCards.length < 3;
          const isEmptyStarterShell = isPlayAbsorbCost && isExpendableEmptyStarterUnit(inst);
          const isHealthyActiveGeneHost =
            stack.activeGeneCount > 0 && !isGeneHostVulnerable(inst);
          const isLivePrimaryEngine =
            !isBoardCardInactive(inst) && isPrimaryOnFieldEngine(inst.card, genome);
          const isCrowdRampProtected =
            isPlayAbsorbCost && isCrowdMember(inst) && playerWantsArenaCrowds(state, actor);
          const crowdCountNow = p.backSlots.filter((b) => isCrowdMember(b)).length;
          const crowdAbsorbPenalty = isCrowdRampProtected
            ? !inst.exhausted
              ? 38.0
              : crowdCountNow <= 5
                ? 18.0
                : 4.0
            : 0;
          const isHealthyFighter =
            !isHusk &&
            !isDrone &&
            !isEmptyStarterShell &&
            !isExposedGeneEngine &&
            !isSafeConsumeThreeTuck &&
            (getEffectiveBoardAtk(state, actor, inst) ?? 0) >= 2 &&
            (getEffectiveBoardHp(inst) ?? 0) >= 2;
          const blindAbsorbExtra =
            isPlayAbsorbCost &&
            !isHusk &&
            !isDrone &&
            !isEmptyStarterShell &&
            !isUnpoweredInactive &&
            !isExposedGeneEngine &&
            !isSafeConsumeThreeTuck
              ? w.geneBlindAbsorbPenalty * 0.8 +
                (isLivePrimaryEngine ? 42.0 : 0) +
                (isHealthyActiveGeneHost ? 36.0 : 0) +
                (isUnsafeConsumeThreeTuck ? 52.0 : 0) +
                (isHealthyFighter ? 14.0 : 0) +
                crowdAbsorbPenalty
              : crowdAbsorbPenalty;
          costPenalty += isHusk
            ? 0.5
            : isSafeConsumeThreeTuck
              ? 0.75
              : isExposedGeneEngine
                ? 0.85
                : isEmptyStarterShell
                  ? 0.95
                  : isUnpoweredInactive
                    ? 1.2
                    : isDrone
                      ? 1.5
                      : quickBoardThreat(state, found.playerId, inst.instanceId, genome) * 0.8 +
                        blindAbsorbExtra;
        } else {
          costPenalty += 2.0;
        }
      } else {
        costPenalty += 1.5;
      }
    }
    if (prompt.continuation.kind === 'PLAY_FROM_HAND_ABSORB') {
      const contAct = prompt.continuation.action;
      const baseCard = p.hand[contAct.handIndex];
      const cardToPlay =
        contAct.playFutureSide &&
        baseCard?.linkedCardId &&
        cardCatalog?.has(baseCard.linkedCardId)
          ? cardCatalog.get(baseCard.linkedCardId)!
          : baseCard;
      const titleMatch = /\(A(\d+)\)/.exec(prompt.title);
      const reqAbs = cardToPlay
        ? getEffectivePlayCost(state, p, cardToPlay, {
            useAlternateCost: contAct.useAlternateCost,
            asPurityToken: contAct.asPurityToken,
          }).geneAbsorb
        : titleMatch
          ? parseInt(titleMatch[1], 10)
          : prompt.maxTargets;
      if (totalAbsorbUnits < reqAbs) {
        return -200;
      }
    }
    return 40 - costPenalty;
  }

  return 0;
}

/**
 * Under `Arena [L4]`, a player's own other Front cards are legal attack targets — meaning an
 * active enemy redirector (`"redirect targeting to a different legal target"`, when opponent
 * has `kingdomLv >= 2`) can redirect an `8 ATK` Dinosaur straight into our OTHER `8 ATK` Dinosaur!
 * Clear non-redirect enemy Front units first, poke redirectors with `<= 2 ATK` teammates, and
 * never swing a `>= 4 ATK` boss into an active redirector when doing so risks killing our own boss!
 */
function evaluateArenaL4RedirectFriendlyFireHazard(
  state: MatchState,
  actor: PlayerId,
  attackerInst: BoardCardInstance,
  targetInst: BoardCardInstance
): { preScorePenalty: number; rolloutPenalty: number; blocksDinoSwing: boolean } {
  const p = state.players[actor];
  if (!hasFactionAccess(p, 'Arena', 4, undefined, state)) {
    return { preScorePenalty: 0, rolloutPenalty: 0, blocksDinoSwing: false };
  }
  if (isBoardCardInactive(targetInst) || targetInst.effectsDisabled) {
    return { preScorePenalty: 0, rolloutPenalty: 0, blocksDinoSwing: false };
  }
  const hasAttackRedirectHook = getEffectiveHooksForInstance(targetInst).some((h) =>
    Boolean(h.onTargetedByAttack)
  );
  if (!hasAttackRedirectHook) {
    return { preScorePenalty: 0, rolloutPenalty: 0, blocksDinoSwing: false };
  }
  const opp = otherPlayer(actor);
  const oppP = state.players[opp];
  if ((oppP.resources.kingdomLv ?? 0) < 2 && cardHasFaction(targetInst.card, 'Kingdom')) {
    return { preScorePenalty: 0, rolloutPenalty: 0, blocksDinoSwing: false };
  }

  const myAtk = getEffectiveBoardAtk(state, actor, attackerInst) ?? 0;
  const myHp = getEffectiveBoardHp(attackerInst) ?? 0;
  if (myAtk <= 2) {
    return { preScorePenalty: 0, rolloutPenalty: 0, blocksDinoSwing: false };
  }

  const otherAllies = p.frontSlots.filter(
    (b): b is NonNullable<typeof b> =>
      b !== null &&
      b.instanceId !== attackerInst.instanceId &&
      !isBoardCardInactive(b) &&
      (getEffectiveBoardHp(b) ?? 0) > 0
  );
  if (otherAllies.length === 0) {
    return { preScorePenalty: 0, rolloutPenalty: 0, blocksDinoSwing: false };
  }

  const oppHasNonRedirectFront = oppP.frontSlots.some(
    (ob) =>
      ob !== null &&
      ob.instanceId !== targetInst.instanceId &&
      !isBoardCardInactive(ob) &&
      (getEffectiveBoardHp(ob) ?? 0) > 0 &&
      !getEffectiveHooksForInstance(ob).some((h) => Boolean(h.onTargetedByAttack))
  );
  if (oppHasNonRedirectFront && myAtk >= 4) {
    return { preScorePenalty: 95, rolloutPenalty: 26.0, blocksDinoSwing: true };
  }

  const risksBossFriendlyFire = otherAllies.some((ally) => {
    const allyAtk = getEffectiveBoardAtk(state, actor, ally) ?? 0;
    const allyHp = getEffectiveBoardHp(ally) ?? 1;
    return (
      allyAtk >= myHp ||
      (allyAtk >= 4 && (myAtk >= allyHp || myAtk + allyAtk >= 12))
    );
  });
  if (risksBossFriendlyFire) {
    return { preScorePenalty: 110, rolloutPenalty: 32.0, blocksDinoSwing: true };
  }

  return { preScorePenalty: 16, rolloutPenalty: 0, blocksDinoSwing: false };
}

/**
 * Evaluates whether trading an expendable (`<= 2/2`) Front unit in Combat (`phase === 'C'`)
 * clears a clogged `3/3 -> 2/3` Front slot and/or farms the `+1 Cheer` (enemy kill / Clown leave)
 * or `+1 Boo` (own non-Clown death) required to deploy a strictly stronger waiting `Regroup` Minion!
 */
function evaluateArenaRegroupSlotAndResourceTrade(
  state: MatchState,
  actor: PlayerId,
  attackerInst: BoardCardInstance,
  killsTarget: boolean,
  attackerDies: boolean,
  genome: BotGenome
): { preScoreBonus: number; rolloutBonus: number } {
  if (state.phase !== 'C' || state.activePlayer !== actor) {
    return { preScoreBonus: 0, rolloutBonus: 0 };
  }
  const p = state.players[actor];
  if (!hasFactionAccess(p, 'Arena', 1, undefined, state)) {
    return { preScoreBonus: 0, rolloutBonus: 0 };
  }
  if (!killsTarget && !attackerDies) {
    return { preScoreBonus: 0, rolloutBonus: 0 };
  }

  const isClown = Boolean(attackerInst.customFlags?.isClown);
  const myAtk = getEffectiveBoardAtk(state, actor, attackerInst) ?? 0;
  const myHp = getEffectiveBoardHp(attackerInst) ?? 0;
  const isSmallExpendableBody = (myAtk <= 2 && myHp <= 2) || (myAtk <= 1 && myHp <= 3);
  if (!isClown && (!isSmallExpendableBody || isPrimaryOnFieldEngine(attackerInst.card, genome))) {
    return { preScoreBonus: 0, rolloutBonus: 0 };
  }

  const controlled = [...p.frontSlots, ...p.backSlots].filter(
    (b): b is NonNullable<typeof b> => b !== null && b.controller === actor
  );
  let boosBecomeCheers = false;
  let cheersBecomeBoos = false;
  let readyCrowds = 0;
  for (let i = 0; i < controlled.length; i++) {
    const b = controlled[i];
    if (isCrowdMember(b) && !b.exhausted) readyCrowds += 1;
    if (!isBoardCardInactive(b) && !b.effectsDisabled) {
      const eff = (b.card.effects ?? '').toLowerCase();
      if (eff.includes('newly created boos will now become cheers')) boosBecomeCheers = true;
      if (eff.includes('newly created cheers will now become boos')) cheersBecomeBoos = true;
    }
  }

  let rawCheers = (killsTarget ? 1 : 0) + (attackerDies && isClown ? 1 : 0);
  let rawBoos = attackerDies && !isClown ? 1 : 0;
  if (boosBecomeCheers) {
    rawCheers += rawBoos;
    rawBoos = 0;
  } else if (cheersBecomeBoos) {
    rawBoos += rawCheers;
    rawCheers = 0;
  }

  let otherReadyExpendables = 0;
  for (let i = 0; i < p.frontSlots.length; i++) {
    const f = p.frontSlots[i];
    if (!f || f.instanceId === attackerInst.instanceId || f.exhausted || isBoardCardInactive(f)) {
      continue;
    }
    const fClown = Boolean(f.customFlags?.isClown);
    const fAtk = getEffectiveBoardAtk(state, actor, f) ?? 0;
    const fHp = getEffectiveBoardHp(f) ?? 0;
    const fSmall = (fAtk <= 2 && fHp <= 2) || (fAtk <= 1 && fHp <= 3);
    if (fClown || (fSmall && !isPrimaryOnFieldEngine(f.card, genome))) {
      otherReadyExpendables += 1;
    }
  }
  const opp = otherPlayer(actor);
  const oppFrontTargets = state.players[opp].frontSlots.filter(
    (s) => s !== null && !isBoardCardInactive(s) && (getEffectiveBoardHp(s) ?? 0) > 0
  ).length;
  const extraTrades = Math.min(otherReadyExpendables, Math.max(0, oppFrontTargets));
  let teamExtraCheers = extraTrades;
  let teamExtraBoos = extraTrades;
  if (boosBecomeCheers) {
    teamExtraCheers += teamExtraBoos;
    teamExtraBoos = 0;
  } else if (cheersBecomeBoos) {
    teamExtraBoos += teamExtraCheers;
    teamExtraCheers = 0;
  }

  const regroupSimState: MatchState = {
    ...state,
    phase: 'R',
    replyChain: { ...state.replyChain, active: false },
  };
  const simPlayerBefore = p;
  const simPlayerAfterThis = {
    ...p,
    resources: {
      ...p.resources,
      arenaCheers: p.resources.arenaCheers + rawCheers,
      arenaBoos: p.resources.arenaBoos + rawBoos,
    },
  };
  const simPlayerAfterTeam = {
    ...p,
    resources: {
      ...p.resources,
      arenaCheers: p.resources.arenaCheers + rawCheers + teamExtraCheers,
      arenaBoos: p.resources.arenaBoos + rawBoos + teamExtraBoos,
    },
  };

  const frontInfo = getArenaActiveFrontSlotInfo(state, actor);
  const frontCloggedBefore =
    (frontInfo.arenaCap !== null && frontInfo.activeArenaFront >= frontInfo.arenaCap) ||
    countOpenBoardSlotsForRow(state, actor, 'front') === 0;
  const decl = getDeclaredFactionCount(p);

  let clearsSlotForPayableUpgrade = false;
  let farmsResourceForUpgrade = false;

  for (let i = 0; i < p.hand.length; i++) {
    const hc = p.hand[i];
    if (hc.isMpCard || !isMinionCard(hc)) continue;
    if (!(hc.region === 'Front' || hc.region === 'Any')) continue;
    if (shouldBlockHandSelfFieldWipe(state, actor, hc, controlled)) continue;
    const hcStats = (hc.atk ?? 0) + (hc.hp ?? 0);
    if (hcStats < myAtk + myHp + 3 && (hc.atk ?? 0) < myAtk + 2) continue;

    const pc = parseCardCost(hc, decl);
    const totalReq = pc.arenaCheers + pc.arenaBoos + pc.arenaEitherCheerOrBoo;
    const zeroArenaCost = totalReq === 0 && estimateMultiResourceCost(hc, decl) === 0;
    const reachBefore =
      zeroArenaCost ||
      canReachArenaCostThisTurn(
        regroupSimState,
        simPlayerBefore,
        controlled,
        readyCrowds,
        pc.arenaCheers,
        pc.arenaBoos,
        pc.arenaEitherCheerOrBoo
      );
    const reachAfterThis =
      zeroArenaCost ||
      canReachArenaCostThisTurn(
        regroupSimState,
        simPlayerAfterThis,
        controlled,
        readyCrowds,
        pc.arenaCheers,
        pc.arenaBoos,
        pc.arenaEitherCheerOrBoo
      );
    const reachAfterTeam =
      zeroArenaCost ||
      canReachArenaCostThisTurn(
        regroupSimState,
        simPlayerAfterTeam,
        controlled,
        readyCrowds,
        pc.arenaCheers,
        pc.arenaBoos,
        pc.arenaEitherCheerOrBoo
      );

    if (frontCloggedBefore && attackerDies && reachAfterTeam) {
      clearsSlotForPayableUpgrade = true;
    }
    if (!reachBefore && (rawCheers > 0 || rawBoos > 0) && (reachAfterThis || reachAfterTeam)) {
      farmsResourceForUpgrade = true;
    }
  }

  if (clearsSlotForPayableUpgrade) {
    return {
      preScoreBonus: killsTarget ? 42 : 36,
      rolloutBonus: killsTarget ? 4.8 : 7.8,
    };
  }
  if (farmsResourceForUpgrade) {
    return {
      preScoreBonus: 30,
      rolloutBonus: killsTarget ? 3.5 : 5.8,
    };
  }
  return { preScoreBonus: 0, rolloutBonus: 0 };
}

/**
 * Fast 0-ply action prioritizer with accurate multi-resource cost parsing (LV/M/P/MP/C/B/CN/A/Bury/T)
 * and matchup/genome-aware tactical heuristics.
 */
function preScoreAction(
  state: MatchState,
  actor: PlayerId,
  action: MatchAction,
  cardCatalog: Map<string, CardDefinition> | undefined,
  genome: BotGenome,
  matchup?: MatchupContext
): number {
  if (state.pendingPrompt) {
    return preScorePromptAction(state, actor, action, cardCatalog, genome, matchup);
  }

  const p = state.players[actor];
  const opp = otherPlayer(actor);
  const oppP = state.players[opp];
  const w = genome.weights;

  if (state.replyChain.active) {
    if (action.type === 'PASS_PRIORITY') return 10;

    // Arena ebb-and-flow: tapping Crowd Members during opponent's turn banks Cheers/Boos
    // across the opponent's End phase while untapping at our Start phase for 8C / 12B turns!
    // Concentrate taps into the highest 2-turn reachable finisher (`<= pool + readyCrowds + totalCrowds`)!
    if (
      action.type === 'EXHAUST_CROWD_MEMBER' &&
      state.activePlayer !== actor &&
      w.arenaOpponentTurnBankBonus > 0
    ) {
      const tapPlan = scoreOpponentTurnArenaCrowdResource(state, actor);
      return action.resource === 'CHEER' ? tapPlan.cheerScore : tapPlan.booScore;
    }

    const oppOnStack = state.replyChain.items.some((it) => it.actor === opp);
    if (!oppOnStack) {
      return action.type === 'EXHAUST_CROWD_MEMBER' ? -48 : -15;
    }

    const underThreat =
      matchup !== undefined &&
      (matchup.posture === 'SLOW_VS_FAST' || p.life <= matchup.dangerHpThreshold);
    const urgencyBoost = underThreat ? 8 * w.replyGreedWeight : 0;
    const unpaidVuln = analyzeUnpaidPlayCostVulnerabilities(state, opp, genome);
    const oppDecl = getDeclaredFactionCount(oppP);

    if (action.type === 'PLAY_FROM_HAND') {
      const baseC = p.hand[action.handIndex];
      const c =
        action.playFutureSide &&
        baseC?.linkedCardId &&
        cardCatalog?.has(baseC.linkedCardId)
          ? cardCatalog.get(baseC.linkedCardId)!
          : baseC;
      if (c && isBattleBlockingCombatFogCard(c)) {
        if (state.activePlayer !== opp || state.phase !== 'C') return -65;
        let pendingAtkSum = 0;
        for (const it of state.replyChain.items) {
          if (it.kind === 'DECLARE_ATTACK' && it.actor === opp) {
            const attF = findBoardInstance(state, it.attackerInstanceId);
            pendingAtkSum += attF ? (getEffectiveBoardAtk(state, opp, attF.instance) ?? 0) : 0;
          }
        }
        const totalOppCombatAtk = pendingAtkSum + getReadyFrontAtkSum(state, opp);
        if (totalOppCombatAtk >= p.life) return 92;
        if (totalOppCombatAtk >= 3 || (totalOppCombatAtk >= 2 && p.life <= 7)) return 68;
        return -38;
      }
      const eff = c?.effects.toLowerCase() ?? '';
      const script = c ? getCardScript(c) : undefined;
      if (c && canEffectRemoveOrFizzleEnabler(state, eff, script?.onPlay, unpaidVuln)) {
        return 62 + Math.min(20, unpaidVuln.maxIncomingThreat * 1.4) + urgencyBoost;
      }
      if (eff.includes('destroy a card being played')) {
        let bestCounterTargetVal = -1;
        for (const it of state.replyChain.items) {
          if (it.actor !== opp || it.kind !== 'PLAY_CARD') continue;
          const itPrior = lookupCardPrior(genome, it.card);
          const itCost = estimateMultiResourceCost(it.card, oppDecl);
          const itEngine = Math.max(0, itPrior?.boardEngineBonus ?? 0);
          const itBody = (it.card.atk ?? 0) + (it.card.hp ?? 0);
          const isLowValueVanillaChaff =
            itCost <= 0.5 &&
            itEngine < 1.5 &&
            !isSpellCard(it.card) &&
            itBody <= 3 &&
            !(it.card.effects && it.card.effects.toLowerCase().includes('(play):'));
          const val = isLowValueVanillaChaff
            ? -10
            : itCost * 4.0 + (it.card.loyaltyLevel ?? 0) * 2.5 + itEngine * 3.5 + (isSpellCard(it.card) ? 6 : 0);
          if (val > bestCounterTargetVal) bestCounterTargetVal = val;
        }
        if (bestCounterTargetVal < 0 && !underThreat) {
          return -24;
        }
        return 46 + Math.max(0, Math.min(34, bestCounterTargetVal)) + urgencyBoost;
      }
      if (eff.includes('redirect') || eff.includes('prevent')) {
        return 42 + urgencyBoost;
      }
      return 22 + urgencyBoost * 0.5;
    }
    if (action.type === 'ACTIVATE_HAND_ABILITY') {
      const hCard = p.hand[action.handIndex];
      if (hCard && isHandBattleDamageFogCard(hCard)) {
        // Delegate to main Enshroud Combat-fog checks below!
      } else if (hCard && isSorcerersSilenceLockdownCard(hCard)) {
        let bestSilenceScore = -35;
        for (const it of state.replyChain.items) {
          if (it.actor !== opp) continue;
          if (it.kind === 'PLAY_CARD') {
            const hasText = Boolean(it.card.effects && it.card.effects.trim().length > 0);
            if ((isMinionCard(it.card) || isBuildingCard(it.card)) && hasText) {
              // Silencing an unpaid PlayCardStackItem forces opponent to STILL pay full Cost Paid for a blank body!
              const itCost = estimateMultiResourceCost(it.card, oppDecl);
              const itPrior = lookupCardPrior(genome, it.card);
              const hasOnPlay = (it.card.effects ?? '').toLowerCase().includes('(play):');
              const sc =
                54 +
                Math.min(
                  34,
                  itCost * 4.5 +
                    Math.max(0, itPrior?.boardEngineBonus ?? 0) * 4.0 +
                    (hasOnPlay ? 10 : 0)
                ) +
                urgencyBoost;
              if (sc > bestSilenceScore) bestSilenceScore = sc;
            }
          } else if (it.kind === 'ACTIVATE_CARD_EFFECT' && it.sourceInstanceId) {
            const f = findBoardInstance(state, it.sourceInstanceId);
            if (
              f &&
              f.instance.controller === opp &&
              (isMinionCard(f.instance.card) || isBuildingCard(f.instance.card))
            ) {
              bestSilenceScore = Math.max(bestSilenceScore, 64 + urgencyBoost);
            }
          }
        }
        return bestSilenceScore;
      } else if (hCard) {
        const hScript = getCardScript(hCard);
        const hAbil = hScript?.abilities?.find((a) => a.abilityId === action.abilityId);
        const hEff = `${hCard.effects ?? ''} ${hAbil?.label ?? ''}`.toLowerCase();
        if (canEffectRemoveOrFizzleEnabler(state, hEff, hAbil?.ops, unpaidVuln)) {
          return 64 + Math.min(20, unpaidVuln.maxIncomingThreat * 1.4) + urgencyBoost;
        }
        return 26 + urgencyBoost * 0.5;
      } else {
        return 26 + urgencyBoost * 0.5;
      }
    }
    if (action.type === 'ACTIVATE_BOARD_ABILITY') {
      const bFound = findBoardInstance(state, action.instanceId);
      if (bFound) {
        const bScript = getCardScript(bFound.instance.card);
        const bAbil = bScript?.abilities?.find((a) => a.abilityId === action.abilityId);
        const bEff = `${bFound.instance.card.effects ?? ''} ${bAbil?.label ?? ''}`.toLowerCase();
        if (canEffectRemoveOrFizzleEnabler(state, bEff, bAbil?.ops, unpaidVuln)) {
          return 66 + Math.min(20, unpaidVuln.maxIncomingThreat * 1.4) + urgencyBoost;
        }
      }
      if (bFound && isSorcerersMultiExhaustNumbCard(bFound.instance.card)) {
        const oppReadyOneHp = [...oppP.frontSlots, ...oppP.backSlots].filter(
          (b) =>
            b !== null &&
            !b.exhausted &&
            !isBoardCardInactive(b) &&
            isMinionCard(b.card) &&
            (getEffectiveBoardHp(b) ?? 99) <= 1
        ).length;
        if (state.activePlayer === opp && (state.phase === 'G' || state.phase === 'C')) {
          if (oppReadyOneHp >= 2) return 66 + oppReadyOneHp * 4 + urgencyBoost;
          if (oppReadyOneHp === 1 && state.phase === 'C') return 46 + urgencyBoost;
        }
        return oppReadyOneHp >= 2 ? 42 : -22;
      }
      return 26 + urgencyBoost * 0.5;
    }
    if (action.type === 'ACTIVATE_OBLIVION_ABILITY' || action.type === 'ACTIVATE_DISCARD_ABILITY') {
      const zCard =
        action.type === 'ACTIVATE_OBLIVION_ABILITY'
          ? p.oblivion[action.oblivionIndex]
          : p.discard[action.discardIndex];
      if (zCard) {
        const zScript = getCardScript(zCard);
        const zAbil = zScript?.abilities?.find((a) => a.abilityId === action.abilityId);
        const zEff = `${zCard.effects ?? ''} ${zAbil?.label ?? ''}`.toLowerCase();
        if (canEffectRemoveOrFizzleEnabler(state, zEff, zAbil?.ops, unpaidVuln)) {
          return 62 + Math.min(20, unpaidVuln.maxIncomingThreat * 1.4) + urgencyBoost;
        }
      }
      return 24 + urgencyBoost * 0.5;
    }
    return 12;
  }

  switch (action.type) {
    case 'ADVANCE_PHASE':
    case 'PASS_GS_USE':
      return 2;
    case 'CANCEL_PAY':
      return -25;

    case 'DECLARE_ATTACK': {
      const atkFound = findBoardInstance(state, action.attackerInstanceId);
      const myAtk = atkFound ? (getEffectiveBoardAtk(state, actor, atkFound.instance) ?? 0) : 0;
      const myHp = atkFound ? (getEffectiveBoardHp(atkFound.instance) ?? 0) : 0;
      const atkHooks = atkFound ? getEffectiveHooksForInstance(atkFound.instance) : [];
      const stratMode = matchup?.strategicPosture?.mode;
      const pushFaceBias =
        w.faceVsBoardAggroBonus > 0 && matchup
          ? stratMode === 'TWO_TURN_LETHAL_SETUP'
            ? 20 * Math.max(0.8, w.faceVsBoardAggroBonus)
            : matchup.selfProfile.archetype === 'PING' || stratMode === 'BEATDOWN'
              ? 14 * w.faceVsBoardAggroBonus
              : matchup.isFaster
                ? 8 * w.faceVsBoardAggroBonus
                : stratMode === 'CONTROL_INEVITABILITY' || matchup.posture === 'SLOW_VS_FAST'
                  ? -8 * w.faceVsBoardAggroBonus
                  : 0
          : 0;

      const attEff = !atkFound?.instance.effectsDisabled
        ? (atkFound?.instance.card.effects ?? '').toLowerCase()
        : '';
      const isComboPartnerAttacker =
        attEff.includes('after this card attacks') && attEff.includes('unexhausted minion 2 atk');
      const otherReadyFriendlyMinionExists = p.frontSlots.some(
        (b) =>
          b !== null &&
          b.instanceId !== action.attackerInstanceId &&
          !b.exhausted &&
          !isBoardCardInactive(b) &&
          isMinionCard(b.card) &&
          (getEffectiveBoardAtk(state, actor, b) ?? 0) >= 0
      );
      const otherReadyComboPartnerWaiting =
        !isComboPartnerAttacker &&
        p.frontSlots.some(
          (b) =>
            b !== null &&
            b.instanceId !== action.attackerInstanceId &&
            !b.exhausted &&
            !isBoardCardInactive(b) &&
            !b.effectsDisabled &&
            (b.card.effects ?? '').toLowerCase().includes('after this card attacks') &&
            (b.card.effects ?? '').toLowerCase().includes('unexhausted minion 2 atk')
        );
      const comboOrderBias =
        isComboPartnerAttacker && otherReadyFriendlyMinionExists
          ? 24
          : otherReadyComboPartnerWaiting
            ? -14
            : 0;

      if (action.targetInstanceId === null) {
        const faceBonus = atkFound
          ? atkHooks.reduce(
              (acc, h) =>
                acc + (h.getAttackDamageBonus?.({ self: atkFound.instance, target: null }) ?? 0),
              0
            )
          : 0;
        const faceDmg = myAtk + faceBonus;
        if (faceDmg >= oppP.life && faceDmg > 0) return 500;
        return faceDmg > 0 ? 50 + faceDmg * 10 + pushFaceBias + comboOrderBias : -10;
      }
      const tgtFound = findBoardInstance(state, action.targetInstanceId);
      if (!tgtFound) return -40;

      if (tgtFound.playerId !== actor && atkFound) {
        const redirHazard = evaluateArenaL4RedirectFriendlyFireHazard(
          state,
          actor,
          atkFound.instance,
          tgtFound.instance
        );
        if (redirHazard.preScorePenalty >= 90) {
          return -redirHazard.preScorePenalty;
        }
      }

      // Arena [L4] Intentional Own-Front Attacks:
      // 1. Popping own 1/1 Clown (`+1 Cheer`, frees Front slot, triggers Crowd Drawer / arms Give Prize!)
      // 2. Generating exact final `+1..+2 Boos` to unlock a `>=6B` / `12B` Regroup bomb!
      // 3. Clearing a clogged `3/3` Arena Front slot before Regroup when holding a stronger Front minion!
      // 4. Non-lethal sparring with Friendly Combatant (`+2 HP` to both!) or Showoff (`+1 HP`) when face is blocked!
      if (tgtFound.playerId === actor) {
        if (!atkFound) return -60;
        const selfTgt = tgtFound.instance;
        const selfTgtAtk = getEffectiveBoardAtk(state, actor, selfTgt) ?? 0;
        const selfTgtHp = getEffectiveBoardHp(selfTgt) ?? 1;
        const setsOneHpSelf = attEff.includes('set the hp of any card this card attacks to 1');
        const effSelfTgtHp = setsOneHpSelf ? Math.min(selfTgtHp, 1) : selfTgtHp;
        const killsSelfTgt = myAtk >= effSelfTgtHp && effSelfTgtHp > 0;
        const survivesSelfTgt = myHp > selfTgtAtk;
        const diesSelfAtt = myHp <= selfTgtAtk;
        const isClownTarget = Boolean(selfTgt.customFlags?.isClown);
        const isZeroAtkTempSpell = Boolean(selfTgt.customFlags?.tempHeadlineHp) && selfTgtAtk === 0;
        const decl = getDeclaredFactionCount(p);
        const readyCrowdsNow = p.backSlots.filter(
          (s) => s !== null && isCrowdMember(s) && !s.exhausted
        ).length;
        const holdingGivePrize = p.hand.some(
          (hc) =>
            !hc.isMpCard &&
            isBattleKillerOnlyBuffCard(hc) &&
            p.resources.arenaCheers + readyCrowdsNow + (isClownTarget ? 1 : 0) >= 4
        );
        const isCrowdDrawerAtt = attEff.includes('if this card destroys a card, draw a card');

        if (killsSelfTgt && survivesSelfTgt && (isClownTarget || isZeroAtkTempSpell)) {
          if (holdingGivePrize || isCrowdDrawerAtt) return 72;
          return 38;
        }

        // Check if +1 or +2 Boos from killing our own 1-HP fodder unlocks a >=6B Regroup bomb (e.g., 12B Dinosaur)!
        const boosGained =
          (killsSelfTgt && !isClownTarget ? 1 : 0) +
          (diesSelfAtt && !atkFound.instance.customFlags?.isClown ? 1 : 0);
        if (boosGained > 0 && (selfTgtHp <= 2 || isZeroAtkTempSpell) && selfTgtAtk <= 2) {
          const curMaxBoos = p.resources.arenaBoos + readyCrowdsNow;
          const unlocksRegroupBooBomb = p.hand.some((hc) => {
            if (hc.isMpCard) return false;
            const pc = parseCardCost(hc, decl);
            return pc.arenaBoos >= 6 && curMaxBoos < pc.arenaBoos && curMaxBoos + boosGained >= pc.arenaBoos;
          });
          if (unlocksRegroupBooBomb) {
            return 84;
          }
        }

        // Friendly Combatant non-lethal sparring (`both survive -> both gain +2 HP`!) when Turn 1 or enemy blocks face:
        if (
          !killsSelfTgt &&
          survivesSelfTgt &&
          attEff.includes('they both survive, both cards gain 2 hp') &&
          (state.turnNumber === 1 && state.firstPlayer === actor)
        ) {
          return 52;
        }

        // Clearing a 3/3 clogged Arena Front slot by popping a 1-HP / 0-ATK fodder when opponent has 0 Front cards:
        const frontInfo = getArenaActiveFrontSlotInfo(state, actor);
        const oppHasFront = oppP.frontSlots.some((s) => s !== null && getEffectiveBoardHp(s) !== null);
        if (
          !oppHasFront &&
          frontInfo.arenaCap !== null &&
          frontInfo.activeArenaFront >= frontInfo.arenaCap &&
          killsSelfTgt &&
          survivesSelfTgt &&
          selfTgtAtk <= 1 &&
          selfTgtHp <= 1 &&
          p.hand.some((hc) => !hc.isMpCard && isMinionCard(hc) && (hc.atk ?? 0) >= 3)
        ) {
          return 36;
        }

        return -58;
      }

      const targetBonus = atkFound
        ? atkHooks.reduce(
            (acc, h) =>
              acc +
              (h.getAttackDamageBonus?.({
                self: atkFound.instance,
                target: tgtFound.instance,
              }) ?? 0) +
              (h.getDynamicAttackDamageBonus?.({
                state,
                self: atkFound.instance,
                owner: actor,
                target: tgtFound.instance,
                targetOwner: opp,
              }) ?? 0),
            0
          )
        : 0;
      const tgtAtk = getEffectiveBoardAtk(state, opp, tgtFound.instance) ?? 0;
      const rawTgtHp = getEffectiveBoardHp(tgtFound.instance) ?? 0;
      const setsTargetHpOne = attEff.includes('set the hp of any card this card attacks to 1');
      const giantSlayerBonus =
        attEff.includes('deals 2 additional damage to minions with more atk') &&
        isMinionCard(tgtFound.instance.card) &&
        tgtAtk > myAtk
          ? 2
          : 0;
      const effAtkDmg = myAtk + targetBonus + giantSlayerBonus;
      const tgtHp = setsTargetHpOne && rawTgtHp > 0 ? 1 : rawTgtHp;
      const tgtThreat = quickBoardThreat(state, opp, action.targetInstanceId, genome);
      const hasDeathtouch =
        Boolean(atkFound?.instance.customFlags?.deathtouchUntilEot) &&
        isMinionCard(tgtFound.instance.card);
      const targetDrainsMpOnDamage =
        !tgtFound.instance.effectsDisabled &&
        (tgtFound.instance.card.effects ?? '').toLowerCase().includes('drain mp equal to the damage') &&
        tgtFound.instance.attachedMp.length >= effAtkDmg;
      const kills = ((effAtkDmg >= tgtHp && tgtHp > 0) || hasDeathtouch) && !targetDrainsMpOnDamage;
      const survives = myHp > tgtAtk && !hasDeathtouch;
      const sidelinesSurvivor =
        !kills &&
        attEff.includes('attacks a card and it survives, sideline that card') &&
        tgtHp > 0;
      const isCrowdDrawerKill =
        kills && attEff.includes('if this card destroys a card, draw a card');
      const isFirstLifeComeback =
        attEff.includes('replay it for free and exhaust it') &&
        (atkFound?.instance.customCounters?.comebackCount ?? 0) === 0;
      const isTargetInitEngine = isHighPriorityInitializeEngine(tgtFound.instance);
      const isTargetPrimaryEngine = isPrimaryOnFieldEngine(tgtFound.instance.card, genome);
      const clearBoardBias =
        w.faceVsBoardAggroBonus > 0 &&
        (stratMode === 'CONTROL_INEVITABILITY' || matchup?.posture === 'SLOW_VS_FAST')
          ? (isTargetInitEngine || isTargetPrimaryEngine ? 14 : 9) * w.faceVsBoardAggroBonus
          : 0;
      const beatdownIgnoreHarmlessBackPenalty =
        (stratMode === 'BEATDOWN' || stratMode === 'TWO_TURN_LETHAL_SETUP') &&
        tgtFound.instance.row === 'back' &&
        tgtAtk <= 1 &&
        !isTargetInitEngine &&
        !isTargetPrimaryEngine
          ? 16
          : 0;
      const isTargetPassiveCannon = isDroneDependentPassiveCannon(tgtFound.instance);
      const oppHasKillableDroneOrCollector = [...oppP.frontSlots, ...oppP.backSlots].some(
        (b) =>
          b !== null &&
          b.instanceId !== tgtFound.instance.instanceId &&
          !isBoardCardInactive(b) &&
          (b.card.faceState === 'DRONE' ||
            (isHighPriorityInitializeEngine(b) && (getEffectiveBoardHp(b) ?? 99) <= 2))
      );
      if (isTargetPassiveCannon && oppHasKillableDroneOrCollector) {
        return -20;
      }
      const initKillBonus = isTargetInitEngine && kills ? 26 : 0;
      const drawerBonus = isCrowdDrawerKill ? 24 : 0;
      const cheapShotGiantBonus = setsTargetHpOne && rawTgtHp >= 3 ? rawTgtHp * 4.5 : 0;
      const isCrowdRefillDino = Boolean(
        atkFound &&
          !atkFound.instance.effectsDisabled &&
          isArenaSelfWipeCrowdRefillFinisher(atkFound.instance.card)
      );
      const eligCrowdRefillDisc = isCrowdRefillDino
        ? p.discard.filter((dc) => !dc.isMpCard && dc.faceState !== 'VOID').length
        : 0;
      const dinoRefillAttackBonus =
        isCrowdRefillDino && effAtkDmg > 0
          ? Math.min(8, eligCrowdRefillDisc) * 3.2 + (myHp <= 4 ? 16 : 8)
          : 0;
      // Attacker Ordering: don't waste a >= 6 ATK boss on a <= 3 HP blocker when a smaller ready
      // teammate (`otherAtk >= tgtHp && otherAtk <= myAtk - 3`) can clear it first!
      const overkillOrderPenalty =
        kills &&
        myAtk >= 6 &&
        tgtHp <= 3 &&
        p.frontSlots.some((other) => {
          if (
            !other ||
            other.instanceId === action.attackerInstanceId ||
            other.exhausted ||
            isBoardCardInactive(other)
          ) {
            return false;
          }
          const otherAtk = getEffectiveBoardAtk(state, actor, other) ?? 0;
          return otherAtk >= tgtHp && otherAtk <= myAtk - 3;
        })
          ? 32
          : 0;
      const regroupTrade = atkFound
        ? evaluateArenaRegroupSlotAndResourceTrade(
            state,
            actor,
            atkFound.instance,
            kills,
            !survives && !isFirstLifeComeback,
            genome
          )
        : { preScoreBonus: 0, rolloutBonus: 0 };

      // Knockout Killjoy: ramming a surviving multi-HP Front wall Sidelines it out of Front!
      if (sidelinesSurvivor && tgtFound.instance.row === 'front') {
        const oppBlockers = countActiveFrontBlockersForPlayer(state, opp);
        const otherReadyAtk = Math.max(0, getReadyFrontAtkSum(state, actor) - myAtk);
        const unlocksFace = oppBlockers === 1 && otherReadyAtk > 0 ? 28 + otherReadyAtk * 4 : 0;
        if (survives || unlocksFace >= 36 || rawTgtHp >= 4) {
          return (
            (survives ? 72 : 44) +
            tgtThreat * 2.2 +
            rawTgtHp * 2.5 +
            unlocksFace +
            comboOrderBias
          );
        }
      }
      // Don't waste Knockout Killjoy on a 1-HP target when another Multi-HP surviving Front blocker exists!
      if (
        kills &&
        attEff.includes('attacks a card and it survives, sideline that card') &&
        oppP.frontSlots.some(
          (b) =>
            b !== null &&
            b.instanceId !== tgtFound.instance.instanceId &&
            (getEffectiveBoardHp(b) ?? 0) >= 3
        ) &&
        otherReadyFriendlyMinionExists
      ) {
        return 16;
      }

      if (kills && (survives || isFirstLifeComeback)) {
        return (
          65 +
          tgtThreat * 3 +
          clearBoardBias +
          initKillBonus +
          drawerBonus +
          cheapShotGiantBonus +
          dinoRefillAttackBonus +
          regroupTrade.preScoreBonus +
          comboOrderBias -
          overkillOrderPenalty -
          beatdownIgnoreHarmlessBackPenalty
        );
      }
      if (kills) {
        return (
          34 +
          tgtThreat * 2.2 -
          myHp * 1.4 +
          clearBoardBias * 0.6 +
          initKillBonus +
          drawerBonus +
          cheapShotGiantBonus +
          dinoRefillAttackBonus +
          regroupTrade.preScoreBonus +
          comboOrderBias -
          overkillOrderPenalty -
          beatdownIgnoreHarmlessBackPenalty
        );
      }
      if ((survives || isFirstLifeComeback) && (effAtkDmg > 0 || setsTargetHpOne)) {
        const showoffSurviveBonus = attEff.includes('survives battle without destroying a card')
          ? 12
          : 0;
        return (
          18 +
          effAtkDmg * 2.5 +
          cheapShotGiantBonus +
          showoffSurviveBonus +
          dinoRefillAttackBonus +
          comboOrderBias
        );
      }

      if (regroupTrade.preScoreBonus > 0) {
        return 26 + effAtkDmg * 2.5 + regroupTrade.preScoreBonus + comboOrderBias;
      }
      if (dinoRefillAttackBonus > 0) {
        return 28 + effAtkDmg * 2.5 + dinoRefillAttackBonus + comboOrderBias;
      }

      // Multi-attacker / multi-Drone / multi-Clown gang-up chip setup: keep in top-K beam whenever our combined
      // ready attackers (including Combo Partner's +2 ATK ally buff or Cheap Shotter's 1-HP set!) can finish off `tgtFound`!
      if ((effAtkDmg > 0 || setsTargetHpOne) && tgtHp > 0) {
        const comboTeamAtkBonus = isComboPartnerAttacker && otherReadyFriendlyMinionExists ? 2 : 0;
        const otherReadyCheapShotter =
          isComboPartnerAttacker &&
          p.frontSlots.some(
            (b) =>
              b !== null &&
              b.instanceId !== action.attackerInstanceId &&
              !b.exhausted &&
              !isBoardCardInactive(b) &&
              (b.card.effects ?? '').toLowerCase().includes('set the hp of any card this card attacks to 1')
          );
        const totalReadyAtk =
          getReadyFrontAtkSum(state, actor) + targetBonus + giantSlayerBonus + comboTeamAtkBonus;
        if (isComboPartnerAttacker && otherReadyFriendlyMinionExists && (totalReadyAtk >= tgtHp || otherReadyCheapShotter)) {
          return 38 + comboOrderBias + tgtThreat * 0.8;
        }
        if (totalReadyAtk >= tgtHp || setsTargetHpOne) {
          const isSwarmToken =
            atkFound?.instance.card.faceState === 'DRONE' ||
            Boolean(atkFound?.instance.customFlags?.isClown);
          return (isSwarmToken ? 30 : 20) + tgtThreat * 1.35 - myHp * 1.4 + cheapShotGiantBonus + comboOrderBias;
        }
      }
      return -8;
    }

    case 'PLAY_FROM_HAND': {
      const baseCard = p.hand[action.handIndex];
      if (!baseCard) return 0;
      const card =
        action.playFutureSide &&
        baseCard.linkedCardId &&
        cardCatalog?.has(baseCard.linkedCardId)
          ? cardCatalog.get(baseCard.linkedCardId)!
          : baseCard;

      const hasActiveTextlessEngine = [...p.frontSlots, ...p.backSlots].some(
        (b) =>
          b !== null &&
          !isBoardCardInactive(b) &&
          !b.effectsDisabled &&
          (b.card.effects.toLowerCase().includes('no effect text') ||
            b.card.effects.toLowerCase().includes('without effect text') ||
            b.card.effects.toLowerCase().includes('textless'))
      );

      // Purity token mode (`asPurityToken: true`): plays into Front as a free blank 1/1 (or 2/2 at 0-Loyalty!) textless token!
      // - Eagerly convert unplayable `VOID` cards (or off-faction cards we lack Loyalty to cast normally)
      //   into free 2/2 (0-Loyalty) or 1/1 Purity tokens (or +2/+0 cantrips when Keep is active!).
      // - NEVER waste a real castable card from our declared/restored factions as a blank token!
      if (action.asPurityToken) {
        const textlessSynergy = hasActiveTextlessEngine ? 16 : 0;
        const zeroLoyaltyTwoTwoBoost = getDeclaredFactionCount(p) === 0 ? 14 : 0;
        if (baseCard.faceState === 'VOID') {
          return 34 + zeroLoyaltyTwoTwoBoost + textlessSynergy;
        }
        const reqLoyalty = card.l0Override ? 0 : (card.loyaltyLevel ?? 0);
        const canCastNormally =
          card.faction === 'Zal' ||
          reqLoyalty === 0 ||
          hasFactionAccess(p, card.faction, reqLoyalty, undefined, state);
        if (!canCastNormally) {
          return 30 + zeroLoyaltyTwoTwoBoost + textlessSynergy;
        }
        return -38;
      }

      const declaredCount = getDeclaredFactionCount(p);
      const costNum = estimateMultiResourceCost(card, declaredCount);
      const atk = card.atk ?? 0;
      const hp = card.hp ?? 0;
      let score = 26 + atk * 4 + hp * 2.5 + costNum * 2.2;
      if (action.row === 'front' && card.region !== 'Any') score += 6;
      if (hasActiveTextlessEngine && (!card.effects || card.effects.trim().length === 0)) {
        score += 16;
      }

      const eff = card.effects.toLowerCase();
      if (card.effects && card.effects.trim().length > 0) {
        score += 5;
        if (
          eff.includes('create mp') ||
          eff.includes('as mp') ||
          eff.includes('attached mp') ||
          eff.includes('draw ') ||
          eff.includes('material') ||
          eff.includes('initialize')
        ) {
          score += 10;
        }
      }
      if (getCardScript(card)?.phaseAuto) {
        score += 8;
      }

      // Data-driven genome card priors
      const prior = lookupCardPrior(genome, card);
      if (cardHasInstantSelfLossRisk(card, genome) && w.altarLossAvoidance > 0) {
        score -= 45 * w.altarLossAvoidance;
      }
      if (prior) {
        if (prior.boardEngineBonus) score += prior.boardEngineBonus * 2.6;
        if (prior.fragileBackEngine && w.geneBackEnginePlacementBonus > 0) {
          const hasFrontCover = p.frontSlots.some((s) => s !== null && !isBoardCardInactive(s));
          score += action.row === 'back' ? (hasFrontCover ? 10 : 4) : hasFrontCover ? -8 : 0;
        }
      }

      // Universal Any-row placement discipline:
      // - Scaling/battle attackers (Ultimate Lifeform, Assimilating Amoeba, ATK scalers), Husks, & >=2 ATK fighters -> FRONT!
      // - 0-ATK Buildings (Zal Home, Roaming Researcher), 0-ATK Spells (Seal, Stall, Acquire, Replicating Slimalgae),
      //   & 0-ATK utility Minions (Zal Mystic, Gene Converter) -> BACK so Front stays open for real attackers!
      if (card.region === 'Any') {
        const isScalingOrBattleAttacker =
          eff.includes('absorb all') ||
          eff.includes('if this card battles') ||
          /gain\s+\d+\s+atk/i.test(eff);
        if (isScalingOrBattleAttacker) {
          score += action.row === 'front' ? 26 : -30;
        } else if (card.faceState === 'HUSK') {
          score += action.row === 'front' ? 10 : -4;
        } else if (isZalChimeraCard(card)) {
          // Experiment: Chimera placement:
          // Under Chronites [L2] (Past Attack) with Front cover or restricted Front cap, Back (`Past`) makes
          // a >=2/2 Chimera an unattackable, effect-immune sniper! Otherwise deploy into Front as a boss!
          const xNow = computeExpectedChimeraStatX(state, actor);
          const wantsPastSniper =
            xNow >= 2 &&
            hasFactionAccess(p, 'Chronites', 2, undefined, state) &&
            (countActiveFrontBlockersForPlayer(state, actor) >= 1 ||
              getRowSlotCapacity(state, p, 'front') <= 1);
          score += wantsPastSniper
            ? action.row === 'back'
              ? 24
              : -10
            : action.row === 'front'
              ? 18
              : -10;
        } else if (isZalMonolithCard(card)) {
          // Patch 2 Zal Monolith row-mode mastery:
          // - Front: `-1 ATK to all non-Zal cards` -> blanks unbuffed 1/1 Drones & 1-ATK pingers to 0 ATK!
          //   Deploy in Front against wide minion/Drone factions (Machines, Arena, Kingdom, Chronites, GH, RA)!
          // - Back: `-1 SPD to all non-Zal cards` -> deploy in Back against Sorcerers spell/reply decks!
          const openFrontSlots = countOpenBoardSlotsForRow(state, actor, 'front');
          const oppNonZalAttackers = [...oppP.frontSlots, ...oppP.backSlots].filter(
            (b) =>
              b !== null &&
              !isBoardCardInactive(b) &&
              !cardHasFaction(b.card, 'Zal') &&
              (getEffectiveBoardAtk(state, opp, b) ?? 0) >= 1
          ).length;
          const oppIsPureSorcerersSpell =
            (oppP.loyalty.Sorcerers ?? 0) >= 3 && oppNonZalAttackers <= 1;
          const oppHasMinionSwarmFaction =
            oppNonZalAttackers >= 1 ||
            (oppP.loyalty.Machines ?? 0) >= 2 ||
            (oppP.loyalty.Arena ?? 0) >= 2 ||
            (oppP.loyalty.Kingdom ?? 0) >= 2 ||
            (oppP.loyalty.Chronites ?? 0) >= 2 ||
            (oppP.loyalty['Gene Hunters'] ?? 0) >= 2 ||
            (oppP.loyalty.Reanimators ?? 0) >= 2;
          const wantsFrontDebuff =
            openFrontSlots >= 1 &&
            ((oppP.loyalty.Arena ?? 0) < 4 || openFrontSlots >= 2) &&
            oppHasMinionSwarmFaction &&
            !oppIsPureSorcerersSpell;
          score += wantsFrontDebuff
            ? action.row === 'front'
              ? 20
              : -10
            : action.row === 'back'
              ? 20
              : -14;
        } else if (atk >= 2) {
          score += action.row === 'front' ? 10 : -6;
        } else if (
          atk === 0 &&
          hp < 5 &&
          (isBuildingCard(card) || isSpellCard(card) || isMinionCard(card))
        ) {
          score += action.row === 'back' ? 14 : -14;
        } else if (
          w.geneBackEnginePlacementBonus > 0 &&
          atk <= 1 &&
          (eff.includes('draw ') || eff.includes('convert') || eff.includes('search'))
        ) {
          score += action.row === 'back' ? 12 : -10;
        } else if (action.row === 'front') {
          score += 5;
        }
      }

      // Kingdom LV-up priority
      const lv = parseKingdomLevelCost(card.cost);
      if (
        lv !== null &&
        !p.kingdomLeveledThisTurn &&
        lv >= p.resources.kingdomLv &&
        p.playedMaxKingdomLvThisTurn < p.resources.kingdomLv
      ) {
        score += 24 + (state.turnNumber <= 3 ? w.kingdomEarlyLevelBonus * 2.5 : 0);
      }

      // Gene Converter first-play sequencing: deploy Gene Converter to Back BEFORE spending board units
      // on generic A1 tanks so remaining 0-cost/converted non-GH plays trigger free Converter draws!
      if (
        action.row === 'back' &&
        Boolean(getCardScript(card)?.hooks?.convertsAllControlledCostsToAbsorb)
      ) {
        const nonGhRemaining = p.hand.filter(
          (hc, idx) =>
            idx !== action.handIndex &&
            !hc.isMpCard &&
            hc.faceState !== 'HUSK' &&
            !cardHasFaction(hc, 'Gene Hunters')
        ).length;
        if (nonGhRemaining >= 1 || getReadyFrontAtkSum(state, opp) === 0) {
          score += 26;
        }
      }

      // Gene Hunters 5-ply starter Husk deployment bridge + Ultimate Lifeform board-wipe guard + Enshroud hand-fog keep:
      if (card.faceState === 'HUSK' && action.row === 'front') {
        const huskPlan = computeGeneStarterHuskTarget(state, actor);
        if (huskPlan.wantedStarters > huskPlan.expendableBoardStarters) {
          score += 22;
        }
      }
      if (eff.includes('absorb all')) {
        const ownUnits = [...p.frontSlots, ...p.backSlots].filter(
          (b): b is NonNullable<typeof b> => b !== null && b.controller === actor
        );
        let wipedEngines = 0;
        let wipedReal = 0;
        let collapsedTotal = 0;
        for (const b of ownUnits) {
          collapsedTotal += 1 + b.absorbedCards.length;
          if (!isBoardCardInactive(b) && isPrimaryOnFieldEngine(b.card, genome)) {
            wipedEngines += 1;
          }
          if (
            !areInstanceGeneEffectsSuppressed(b) &&
            analyzeAbsorbedGeneStack(b).activeGeneCount > 0 &&
            !isGeneHostVulnerable(b)
          ) {
            wipedEngines += 1;
          }
          const isFodder =
            b.card.faceState === 'HUSK' ||
            b.card.faceState === 'DRONE' ||
            isExpendableEmptyStarterUnit(b) ||
            (b.currentDur !== null && b.currentDur <= 1);
          if (!isFodder) wipedReal += 1;
        }
        const huskPlanNow = computeGeneStarterHuskTarget(state, actor, ownUnits);
        if (wipedEngines > 0 || wipedReal >= 2) {
          score -= 52;
        } else if (huskPlanNow.wantedStarters >= 2 && collapsedTotal <= 2) {
          // Do NOT cannibalize the 1st/2nd starter Husk needed to land a Turn-1/2 A2 engine (Beever/Slimalgae/Researcher)!
          score -= 40;
        } else if (collapsedTotal >= 5 && oppP.hand.length >= 1) {
          score -= 35;
        } else if (wipedReal === 0 && action.row === 'front' && collapsedTotal === 2) {
          score += 12;
        }
      }
      if (isSelfFieldWipeOnPlayCard(card) && shouldBlockHandSelfFieldWipe(state, actor, card)) {
        return -120;
      }
      if (isArenaSelfWipeCrowdRefillFinisher(card)) {
        score += state.phase === 'G' ? 38 : 26;
      }
      // Arena lone-Front stage lock (`Solo Champion`), battle-blocking Combat fog (`Halftime Show`),
      // extra-Combat Regroup burst (`Encore Chant`), battle-killer buff (`Give Prize`), & conditional 2/2 sequencing:
      const hasActiveSoloStageOnBoard = [...p.frontSlots, ...p.backSlots].some(
        (b) =>
          b !== null &&
          b.controller === actor &&
          !isBoardCardInactive(b) &&
          !b.effectsDisabled &&
          isArenaSoloStageMinion(b.card)
      );
      if (hasActiveSoloStageOnBoard && isMinionCard(card)) {
        if (costNum > 0) return -85;
        score -= 35;
      }
      if (isArenaSoloStageMinion(card)) {
        const liveFront = p.frontSlots.filter(
          (b): b is NonNullable<typeof b> => b !== null && !isBoardCardInactive(b)
        );
        const maxOwnFrontAtk = liveFront.reduce(
          (mx, b) => Math.max(mx, getEffectiveBoardAtk(state, actor, b) ?? 0),
          0
        );
        const sumOwnFrontAtk = liveFront.reduce(
          (sum, b) => sum + (getEffectiveBoardAtk(state, actor, b) ?? 0),
          0
        );
        if (maxOwnFrontAtk >= 4 || (liveFront.length >= 2 && sumOwnFrontAtk >= 5)) {
          score -= 52;
        } else if (liveFront.length >= 1 && maxOwnFrontAtk <= 2) {
          score += 14;
        }
      }
      if (isBattleBlockingCombatFogCard(card)) {
        if (state.activePlayer === opp && state.phase === 'C') {
          const oppReadyAtk = getReadyFrontAtkSum(state, opp);
          if (oppReadyAtk >= p.life) return 92;
          if (oppReadyAtk >= 3 || (oppReadyAtk >= 2 && p.life <= 7)) return 68;
          return -38;
        }
        if (getReadyFrontAtkSum(state, actor) > 0) return -85;
        if (Math.max(p.resources.arenaCheers, p.resources.arenaBoos) < 6 || p.deck.length <= 3) {
          return -65;
        }
      }
      if (isBattleKillerOnlyBuffCard(card)) {
        const hasFriendlyLiveKiller = p.destroyedInBattleInstanceIdsThisTurn.some((id) =>
          [...p.frontSlots, ...p.backSlots].some(
            (b) => b !== null && b.controller === actor && b.instanceId === id && !isBoardCardInactive(b)
          )
        );
        if (!hasFriendlyLiveKiller) return -120;
        score += 28;
      }
      if (isArenaExtraCombatSpell(card)) {
        if (
          state.activePlayer !== actor ||
          state.phase !== 'R' ||
          p.cannotAttackUntilStartOf !== null ||
          p.kingdomSkippedBattleAndDraw
        ) {
          return -65;
        }
        const hasFrontFighter = p.frontSlots.some(
          (b) => b !== null && !isBoardCardInactive(b) && (getEffectiveBoardAtk(state, actor, b) ?? 0) >= 2
        );
        const hasBackFighter = p.backSlots.some(
          (b) =>
            b !== null &&
            !isCrowdMember(b) &&
            !isBoardCardInactive(b) &&
            (getEffectiveBoardAtk(state, actor, b) ?? 0) >= 2
        );
        if (!hasFrontFighter && !hasBackFighter) {
          score -= 55;
        } else {
          score += 28;
        }
      }
      if (eff.includes('sidelined or removed a card') && eff.includes('lose 1 atk')) {
        if (p.sidelinedOrRemovedThisTurn) {
          score += 10;
        } else if (state.phase === 'G' && getReadyFrontAtkSum(state, actor) > 0) {
          score -= 18;
        }
      }
      // Arena tactical card playbooks (`Send in the Clowns`, `Opening Combatant`, `Spoilsport`,
      // `Connected Combatant`, `Excite/Rile Crowd`, `Taunting Combatant`, & `>=6`-cost bomb reservation):
      if (eff.includes('1/1 minions') && eff.includes('from your discard')) {
        const nonVoidDisc = p.discard.filter((dc) => dc.faceState !== 'VOID').length;
        if (nonVoidDisc === 0) return -160;
        if (nonVoidDisc === 1) {
          const emergency =
            countActiveFrontBlockersForPlayer(state, actor) === 0 &&
            computeOpponentBoardAttackStats(state, opp).totalAtk >= p.life;
          if (!emergency) return -72;
          score += 12;
        } else if (nonVoidDisc === 2) {
          score += 18;
        } else {
          score += 34;
        }
      }
      if (eff.includes('immediately attack any legal target card')) {
        const oppHasCardTarget = [...oppP.frontSlots, ...oppP.backSlots].some(
          (b) => b !== null && !isBoardCardInactive(b) && getEffectiveBoardHp(b) !== null
        );
        if (!oppHasCardTarget) {
          const ownHasClown =
            hasFactionAccess(p, 'Arena', 4, undefined, state) &&
            p.frontSlots.some((b) => Boolean(b?.customFlags?.isClown));
          if (!ownHasClown) return -78;
        } else if (!p.gainedCheersThisTurn) {
          // Sequence Opening Combatant FIRST before other Cheer gains to claim its free +1 Cheer!
          score += 28;
        }
      }
      if (eff.includes('search your deck for a card with "combatant"')) {
        const frontInfo = getArenaActiveFrontSlotInfo(state, actor);
        const deckHasMirror =
          p.deck.some((dc) => isZalMirrorCard(dc)) &&
          findBestMirrorCopyAllyScore(state, actor, null, genome) >= 18;
        if (
          !deckHasMirror &&
          frontInfo.arenaCap !== null &&
          frontInfo.activeArenaFront >= frontInfo.arenaCap - 1
        ) {
          // Playing Connected Combatant into slot 2/3 leaves 0 Arena Front slots for the tutored Combatant!
          // In Group phase when ready attackers can trade a slot open in Combat, wait until Regroup!
          if (state.phase === 'G' && getReadyFrontAtkSum(state, actor) > 0) {
            score -= 34;
          } else {
            score -= 16;
          }
        } else {
          score += 22;
        }
      }
      if (
        eff.includes('headline 1 from your field and 1 from an opponent') &&
        oppP.backSlots.every((b) => b === null)
      ) {
        const needBlocker =
          countActiveFrontBlockersForPlayer(state, actor) === 0 &&
          computeOpponentBoardAttackStats(state, opp).totalAtk >= 3;
        if (!needBlocker) score -= 24;
      }
      if (
        eff.includes('newly created boos will now become cheers') ||
        eff.includes('newly created cheers will now become boos')
      ) {
        const isExcite = eff.includes('newly created boos will now become cheers');
        const hasFighterScaler = [...p.frontSlots, ...p.backSlots].some(
          (b) =>
            b !== null &&
            !isBoardCardInactive(b) &&
            !b.effectsDisabled &&
            (b.card.effects ?? '').toLowerCase().includes('destroy all newly made cheers and boos')
        );
        if (hasFighterScaler) {
          score += 28;
        } else {
          const alreadyActiveSameMood = [...p.frontSlots, ...p.backSlots].some(
            (b) =>
              b !== null &&
              !isBoardCardInactive(b) &&
              !b.effectsDisabled &&
              (b.currentDur === null || b.currentDur >= 1) &&
              (b.card.effects ?? '').toLowerCase().includes(
                isExcite
                  ? 'newly created boos will now become cheers'
                  : 'newly created cheers will now become boos'
              )
          );
          let handCheerReq = 0;
          let handBooReq = 0;
          let unlocksExactCardNow = false;
          let unlocksHighPayoffNow = false;
          let canSpendDestThisTurn = false;
          const readyCrowdsNow = p.backSlots.filter(
            (s) => s !== null && isCrowdMember(s) && !s.exhausted
          ).length;
          for (let hi = 0; hi < p.hand.length; hi++) {
            if (hi === action.handIndex || p.hand[hi].isMpCard) continue;
            const pc = parseCardCost(p.hand[hi], declaredCount);
            handCheerReq += pc.arenaCheers;
            handBooReq += pc.arenaBoos;
            const reqDest = isExcite
              ? pc.arenaCheers + (pc.arenaBoos === 0 ? pc.arenaEitherCheerOrBoo : 0)
              : pc.arenaBoos + (pc.arenaCheers === 0 ? pc.arenaEitherCheerOrBoo : 0);
            if (reqDest > 0) {
              const curMaxDest = (isExcite ? p.resources.arenaCheers : p.resources.arenaBoos) + readyCrowdsNow;
              if (curMaxDest + 1 >= reqDest) {
                canSpendDestThisTurn = true;
              }
              if (curMaxDest < reqDest && curMaxDest + 1 >= reqDest) {
                unlocksExactCardNow = true;
                if (reqDest >= 5) unlocksHighPayoffNow = true;
              }
            }
          }
          // 1. Never burn a duplicate mood spell unless its +1 resource unlocks an exact card RIGHT NOW!
          if (alreadyActiveSameMood && !unlocksExactCardNow) {
            return -66;
          }
          // 2. Never lock out mixed-hand opposite-color plays (`Cheap Shotter 3B`, `Send in the Clowns 3B`,
          //    `Comeback Champ 6C`) unless this mood spell unlocks a `>=5`-cost bomb RIGHT NOW!
          if (isExcite && handBooReq >= 3 && !unlocksHighPayoffNow) {
            return -72;
          }
          if (!isExcite && handCheerReq >= 3 && !unlocksHighPayoffNow) {
            return -72;
          }
          // 3. Do not waste a finite 2-DUR mood spell into an empty unspendable pool when we also hold
          //    opposite-color cards or have 0 spendable targets this turn (save or Sideline as a Crowd Member!).
          if (!canSpendDestThisTurn && (isExcite ? handBooReq > 0 : handCheerReq > 0)) {
            return -54;
          }
          const isPureAlignedHand = isExcite
            ? handBooReq === 0 && handCheerReq > 0
            : handCheerReq === 0 && handBooReq > 0;
          const convertsReadyOpeningCombatant =
            !alreadyActiveSameMood &&
            !isExcite &&
            isPureAlignedHand &&
            !p.gainedCheersThisTurn &&
            p.hand.some(
              (hc, hi) =>
                hi !== action.handIndex &&
                !hc.isMpCard &&
                (hc.effects ?? '').toLowerCase().includes('immediately attack any legal target card')
            ) &&
            [...oppP.frontSlots, ...oppP.backSlots].some(
              (b) => b !== null && !isBoardCardInactive(b) && getEffectiveBoardHp(b) !== null
            );
          if (convertsReadyOpeningCombatant) {
            score += 52;
          } else if (unlocksHighPayoffNow) {
            score += 32;
          } else if (!alreadyActiveSameMood && state.turnNumber <= 2 && isPureAlignedHand) {
            score += 26;
          } else if (unlocksExactCardNow) {
            score += 18;
          }
        }
      }

      // Arena >=6-cost payoff priority & anti-hijack / Front-slot reservation:
      // 1. Boost high-impact Arena finishers (`12B Dinosaur`, `8C Fan Favorite`, `8C/8B Fighter`, `6C Comeback Champ`, `6B Grappler`)!
      // 2. NEVER cast a cheaper C/B filler OR a 0-cost Front filler into slot 3/3 when doing so breaks a reachable >=6-cost bomb!
      if (hasFactionAccess(p, 'Arena', 0, undefined, state)) {
        const parsedArena = parseCardCost(card, declaredCount);
        const cardArenaReq =
          parsedArena.arenaCheers + parsedArena.arenaBoos + parsedArena.arenaEitherCheerOrBoo;
        if (cardArenaReq >= 10) {
          score += 52 + Math.min(8, p.discard.length) * 2.5;
        } else if (cardArenaReq >= 8) {
          score += 36;
        } else if (cardArenaReq >= 6 && !isBattleBlockingCombatFogCard(card)) {
          score += 26;
        } else if (cardArenaReq === 5 && isArenaSoloStageMinion(card)) {
          score += 24;
        }

        const controlledArena = [...p.frontSlots, ...p.backSlots].filter(
          (b): b is NonNullable<typeof b> => b !== null && b.controller === actor
        );
        const spendNow = hasSpendableArenaTargetThisTurn(
          state,
          actor,
          controlledArena,
          matchup?.dangerHpThreshold ?? 4
        );

        // Desperation Dinosaur first-play sequencing:
        // When a self-wipe `12B` Dinosaur IS spendable and reachable right now in hand, ALWAYS play
        // Dinosaur FIRST before deploying any other board card (`Showoff`, `Tired Combatant`, etc.)
        // that Dinosaur's `(Play): Destroy all cards on your field` would immediately vaporize!
        if (!isArenaSelfWipeCrowdRefillFinisher(card)) {
          const hasReachableSpendableDinoInHand = p.hand.some((hc, idx) => {
            if (idx === action.handIndex || hc.isMpCard || !isArenaSelfWipeCrowdRefillFinisher(hc)) {
              return false;
            }
            if (shouldBlockHandSelfFieldWipe(state, actor, hc, controlledArena)) {
              return false;
            }
            const dCost = parseCardCost(hc, declaredCount);
            return canReachArenaCostThisTurn(
              state,
              p,
              controlledArena,
              spendNow.readyCrowds,
              dCost.arenaCheers,
              dCost.arenaBoos,
              dCost.arenaEitherCheerOrBoo
            );
          });
          if (hasReachableSpendableDinoInHand) {
            score -= 88;
          }
        }

        const takesArenaFrontSlot =
          action.row === 'front' &&
          cardHasFaction(card, 'Arena') &&
          !card.effects.toLowerCase().includes('ignore front slot');
        const frontInfoNow = getArenaActiveFrontSlotInfo(state, actor);
        const fillsLastArenaFrontSlot =
          takesArenaFrontSlot &&
          frontInfoNow.arenaCap !== null &&
          frontInfoNow.activeArenaFront >= frontInfoNow.arenaCap - 1;

        if (
          spendNow.bestLiveBombReq >= 5 &&
          cardArenaReq < spendNow.bestLiveBombReq &&
          (cardArenaReq > 0 || fillsLastArenaFrontSlot)
        ) {
          const simCheers = Math.max(0, p.resources.arenaCheers - parsedArena.arenaCheers);
          const simBoos = Math.max(0, p.resources.arenaBoos - parsedArena.arenaBoos);
          const deficitFromCrowds =
            Math.max(0, parsedArena.arenaCheers - p.resources.arenaCheers) +
            Math.max(0, parsedArena.arenaBoos - p.resources.arenaBoos) +
            parsedArena.arenaEitherCheerOrBoo;
          const simReadyCrowds = Math.max(0, spendNow.readyCrowds - deficitFromCrowds);
          const simP = {
            ...p,
            resources: { ...p.resources, arenaCheers: simCheers, arenaBoos: simBoos },
          };
          const stillHasBestBomb = p.hand.some((hc, idx) => {
            if (idx === action.handIndex || hc.isMpCard) return false;
            const hcCost = parseCardCost(hc, declaredCount);
            const totalHc =
              hcCost.arenaCheers + hcCost.arenaBoos + hcCost.arenaEitherCheerOrBoo;
            if (totalHc < spendNow.bestLiveBombReq) return false;
            if (
              fillsLastArenaFrontSlot &&
              (hc.region === 'Front' || hc.region === 'Any') &&
              cardHasFaction(hc, 'Arena')
            ) {
              return false;
            }
            return canReachArenaCostThisTurn(
              state,
              simP,
              controlledArena,
              simReadyCrowds,
              hcCost.arenaCheers,
              hcCost.arenaBoos,
              hcCost.arenaEitherCheerOrBoo
            );
          });
          if (!stillHasBestBomb) {
            score -= 82;
          }
        } else if (cardArenaReq > 0 && cardArenaReq < 6 && spendNow.reservedFloatCrowds > 0) {
          const deficitFromCrowds =
            Math.max(0, parsedArena.arenaCheers - p.resources.arenaCheers) +
            Math.max(0, parsedArena.arenaBoos - p.resources.arenaBoos) +
            parsedArena.arenaEitherCheerOrBoo;
          if (spendNow.readyCrowds - deficitFromCrowds < spendNow.reservedFloatCrowds) {
            score -= 58;
          }
        }
      }
      if (isHandBattleDamageFogCard(card)) {
        const attachNow = action.attachMpHandIndices?.length ?? 0;
        const safeBatForFog = Math.max(0, getManaBatteryReserveHp(p) - 1);
        // Never deploy Enshroud onto the board outside Group phase or with < 2 payable Drain MP:
        // its board ability is `G (Exh): Drain 2` only, whereas keeping it in hand preserves Combat fog!
        if (state.phase !== 'G' || attachNow + safeBatForFog < 2) {
          score -= 48;
        } else if (attachNow === 0) {
          const fogCopies = p.hand.filter((hc) => !hc.isMpCard && isHandBattleDamageFogCard(hc)).length;
          const oppAtk = oppP.frontSlots.reduce(
            (sum, b) => sum + (b && !isBoardCardInactive(b) ? (getEffectiveBoardAtk(state, opp, b) ?? 0) : 0),
            0
          );
          if (fogCopies <= 1 && (oppAtk >= 3 || p.life <= 6)) {
            score -= 16;
          }
        }
      }

      // Sorcerers MP-attach alignment (obeying SRR01 & true 0-MP Active rule):
      // - Non-Drain Sorcerers Minions/Buildings/Spells & untransformed Mimic stay Active at 0 MP -> attach 0!
      // - Fixed-minimum `Drain K` cards (`K >= 2`) MUST NEVER attach `1..K-1` sub-threshold MP (even when
      //   Mana Battery is alive — 0 attached MP drains from Battery safely while keeping `ATTACH_MP_BATCH` unbricked!).
      const oppHasBuilding = [...oppP.frontSlots, ...oppP.backSlots].some(
        (b) => b !== null && isBuildingCard(b.card)
      );
      const mpNeeds = analyzeSorcererMpNeeds(card, { opponentHasBuilding: oppHasBuilding });
      const desiredAttach = mpNeeds.desired;
      const attachedLen = action.attachMpHandIndices?.length ?? 0;
      const safeBatNow = Math.max(0, getManaBatteryReserveHp(p) - 1);
      const minNonBrickAttach = mpNeeds.fixedMinDrain >= 2 ? mpNeeds.fixedMinDrain : 1;

      if (desiredAttach > 0) {
        if (attachedLen === 0) {
          // Only true 0-MP-inactive constructs (Immortal Construct) suffer when played at 0 MP;
          // Fixed-Drain cards played at 0 MP stay unbricked for next turn's full ATTACH_MP_BATCH!
          if (mpNeeds.scalesWithMp && Boolean(getCardScript(card)?.hooks?.isInactive)) {
            score -= 12;
          }
        } else if (mpNeeds.fixedMinDrain >= 2 && attachedLen < minNonBrickAttach) {
          score -= 42; // Hard anti-brick guard: never lock 1..(K-1) unpayable MP onto Conjure/Inhibitor/Sap Mana!
        } else if (attachedLen <= desiredAttach) {
          score += 10 + attachedLen * 4.5;
        } else {
          score += 10 + desiredAttach * 4.5 - (attachedLen - desiredAttach) * 6;
        }
        if (attachedLen > 0 && hasFactionAccess(p, 'Sorcerers', 3, undefined, state)) {
          const handMpNow = getHandMpCardsCount(p);
          const discMpNow = p.discard.filter((c) => c.isMpCard).length;
          const remFaceup = p.hand.filter((c, idx) => idx !== action.handIndex && !c.isMpCard).length;
          const remRecoverableMp = handMpNow + discMpNow + safeBatNow - attachedLen;
          if (
            remFaceup === 0 &&
            remRecoverableMp < 3 &&
            p.deck.length > 0 &&
            !eff.includes('draw ') &&
            !(isOblivionToHandRetrieveSpell(card) && p.oblivion.length > 0)
          ) {
            score -= 22;
          }
        }
      } else if (attachedLen > 0) {
        score -= attachedLen * 12;
      }

      // Spoilsport (`G (Play): Skip to your Regroup phase`, `+2 Boos` on opponent's turn):
      // NEVER skip Group/Combat when we have attacks or can play unexhausted attackers after Turn 1;
      // play eagerly in Regroup (`R`) — or on Turn 1 going first with an empty enemy board!
      if (eff.includes('skip to your regroup phase')) {
        if (state.phase === 'R') {
          score += 22;
        } else if (state.phase === 'G') {
          const isTurn1GoingFirstEmptyOpp =
            state.turnNumber === 1 &&
            state.firstPlayer === actor &&
            [...oppP.frontSlots, ...oppP.backSlots].every((b) => b === null);
          if (!isTurn1GoingFirstEmptyOpp) {
            return -92;
          }
          score += 12;
        }
      }

      // Reanimators deck-out reshuffle safety: avoid gratuitous heavy self-mill when deck is tiny & discard stacked
      if (
        w.reanimatorsReshuffleRiskPenalty > 0 &&
        p.discard.length >= 8 &&
        p.deck.length <= 3 &&
        (eff.includes('bury 3 from the top of your deck') || eff.includes('bury your deck'))
      ) {
        score -= 35;
      }

      // Anti-swarm 1-HP sweeper discipline (e.g., Maneater): only deploy when opponent controls
      // >= 2 cards with <= 1 HP (or 1 target + expendable Clown) so it never eats our own minions/Crowds!
      if (eff.includes('1 or less hp') && eff.includes('destroy 3')) {
        const oppLowHp = [...oppP.frontSlots, ...oppP.backSlots].filter(
          (b) => b !== null && getEffectiveBoardHp(b) !== null && (getEffectiveBoardHp(b) ?? 99) <= 1
        ).length;
        const ownNonClownMinions = [...p.frontSlots, ...p.backSlots].filter(
          (b) => b !== null && isMinionCard(b.card) && !b.customFlags?.isClown
        ).length;
        const ownClowns = p.frontSlots.filter((b) => Boolean(b?.customFlags?.isClown)).length;
        if (oppLowHp >= 3) {
          score += 36;
        } else if (oppLowHp === 2) {
          score += ownClowns > 0 || ownNonClownMinions === 0 ? 28 : 14;
        } else if (oppLowHp === 1) {
          score += ownNonClownMinions === 0 || ownClowns >= 1 ? 8 : -68;
        } else if (ownNonClownMinions > 0) {
          return -85;
        }
      }

      // Zal tactical playbooks (Discount Sequencing, Zal Arena deck-fit, Subjugate, Stall, Outlaw):
      if (hasReadyFreeCostDiscountBeforePlay(state, actor, card, action.handIndex)) {
        score -= 26;
      }
      if (p.pendingCostReduction !== null && p.pendingCostReduction.remainingTurns === undefined) {
        const noDiscPlayer = { ...p, pendingCostReduction: null };
        const rawEff = getEffectivePlayCost(state, noDiscPlayer, card);
        const cardSavesNothing =
          (rawEff.zalTax ?? 0) === 0 &&
          rawEff.sorcererMp === 0 &&
          rawEff.sorcererObliterate === 0 &&
          rawEff.chroniteCn === 0 &&
          rawEff.reanimatorBury === 0 &&
          rawEff.geneAbsorb === 0 &&
          rawEff.machinePower === 0 &&
          rawEff.arenaCheers + rawEff.arenaBoos + rawEff.arenaEitherCheerOrBoo === 0;
        if (cardSavesNothing) {
          const otherBenefits = p.hand.some((hc, idx) => {
            if (idx === action.handIndex) return false;
            return cardBenefitsFromAvgCostDiscount(
              { ...state, players: { ...state.players, [actor]: noDiscPlayer } },
              actor,
              hc,
              'GEN_TOKEN'
            );
          });
          if (otherBenefits) score -= 24;
        }
      }
      if (
        isZalMysticCard(card) &&
        action.row === 'back' &&
        p.buildingCostReductionUntilStartOf === null &&
        ![...p.frontSlots, ...p.backSlots].some(
          (b) => b !== null && b.controller === actor && !cardHasFaction(b.card, 'Zal')
        )
      ) {
        const effMysticCost = getEffectivePlayCost(state, p, card);
        if ((effMysticCost.zalTax ?? 0) === 0 && effMysticCost.extraDiscard === 0) {
          const hasTaxedBuildingInHand = p.hand.some(
            (hc, idx) =>
              idx !== action.handIndex &&
              cardBenefitsFromAvgCostDiscount(state, actor, hc, 'MYSTIC_BUILDING')
          );
          if (hasTaxedBuildingInHand) {
            score += 28;
          }
        }
      }
      if (eff.includes('put a non-zal card on an opponent')) {
        const oppNonZalCount = [...oppP.frontSlots, ...oppP.backSlots].filter(
          (b) =>
            b !== null &&
            !cardHasFaction(b.card, 'Zal') &&
            !getEffectiveHooksForInstance(b).some((h) => h.immuneToAllCardEffects)
        ).length;
        const needEmergencyBlocker =
          countActiveFrontBlockersForPlayer(state, actor) === 0 &&
          computeOpponentBoardAttackStats(state, opp).totalAtk >= p.life;
        if (oppNonZalCount === 0 && !needEmergencyBlocker) {
          score -= 34;
        }
      }
      if (isZalChimeraCard(card)) {
        const xNow = computeExpectedChimeraStatX(state, actor);
        const existingChimera = [...p.frontSlots, ...p.backSlots].find(
          (b) => b !== null && b.controller === actor && !isBoardCardInactive(b) && isZalChimeraCard(b.card)
        );
        if (existingChimera) {
          const curAtk = existingChimera.currentAtk ?? 1;
          const dying =
            (getEffectiveBoardHp(existingChimera) ?? 1) <= 1 ||
            (existingChimera.currentDur ?? 1) <= 1;
          if (!dying && xNow < curAtk + 2) {
            score -= 72;
          } else {
            score += (xNow - curAtk) * 8;
          }
        } else if (hasAffordableDistinctAllyBeforeChimera(state, actor, action.handIndex, cardCatalog)) {
          score -= 36;
        } else {
          score += xNow * 7.5;
        }
      } else if (!cardHasFaction(card, 'Zal') && !(card.dur === 0 && isSpellCard(card))) {
        // Boost deploying distinct-faction allies BEFORE a waiting Chimera in hand so Chimera enters as a 3/3 or 4/4!
        const holdingChimera = p.hand.some(
          (hc, idx) => idx !== action.handIndex && !hc.isMpCard && isZalChimeraCard(hc)
        );
        const alreadyControlsChimera = [...p.frontSlots, ...p.backSlots].some(
          (b) => b !== null && b.controller === actor && isZalChimeraCard(b.card)
        );
        if (holdingChimera && !alreadyControlsChimera) {
          const xBefore = computeExpectedChimeraStatX(state, actor);
          const allyFacs = NON_ZAL_FACTIONS.filter((f) => cardHasFaction(card, f));
          if (
            xBefore < 4 &&
            allyFacs.length > 0 &&
            computeExpectedChimeraStatX(state, actor, [allyFacs]) > xBefore
          ) {
            score += 22;
          }
        }
      }
      if (isZalMerchantCard(card)) {
        const boardMerchants = [...p.frontSlots, ...p.backSlots].filter(
          (b) => b !== null && b.controller === actor && !isBoardCardInactive(b) && isZalMerchantCard(b.card)
        ).length;
        const hasCheatTargetInHand = p.hand.some(
          (hc, idx) => idx !== action.handIndex && isMerchantCheatPayoffCard(hc)
        );
        if (boardMerchants === 0) {
          score += (action.row === 'back' ? 16 : 6) + (hasCheatTargetInHand ? 12 : 0);
        } else if (boardMerchants === 1 && hasCheatTargetInHand) {
          score += action.row === 'back' ? 10 : 4;
        }
      }
      // Spell/card +DUR extenders (`Tax Collector`, `Extend`): boost when an active critical engine is at DUR <= 1!
      if (
        getCardScript(card)?.onPlay?.some((o) => o.op === 'MODIFY_DUR' && o.delta > 0)
      ) {
        const extendsSpellsOnly = getCardScript(card)?.onPlay?.some(
          (o) => o.op === 'MODIFY_DUR' && o.filter === 'ANY_SPELL'
        );
        const hasExpiringCritEngine = [...p.frontSlots, ...p.backSlots].some((b) => {
          if (!b || b.controller !== actor || isBoardCardInactive(b) || b.effectsDisabled) return false;
          if (b.currentDur === null || b.currentDur > 1) return false;
          if (getEffectiveHooksForInstance(b).some((h) => h.immuneToAllCardEffects)) return false;
          if (extendsSpellsOnly && !isSpellCard(b.card)) return false;
          const effC = b.copiedEffectCard ?? b.card;
          return (
            isZalPurityCard(b.card) ||
            (isZalMirrorCard(b.card) && b.copiedEffectCard !== null) ||
            isZalManipulateCard(effC) ||
            isZalArenaCard(effC) ||
            isPrimaryOnFieldEngine(effC, genome)
          );
        });
        if (hasExpiringCritEngine) {
          score += 22;
        }
      }
      if (isZalMirrorCard(card)) {
        const bestCopy = findBestMirrorCopyAllyScore(state, actor, null, genome);
        if (bestCopy >= 18) {
          score += 18 + Math.min(14, bestCopy * 0.4);
        } else if (bestCopy < 6) {
          score -= 28;
        }
      }
      if (isZalArenaCard(card)) {
        const blocksNatural = Boolean(getCardScript(card)?.hooks?.blocksOwnNaturalAttacks);
        const ownAttackers = [...p.frontSlots, ...p.backSlots].filter(
          (b): b is NonNullable<typeof b> =>
            b !== null && !isBoardCardInactive(b) && (getEffectiveBoardAtk(state, actor, b) ?? 0) >= 1
        );
        const ownNaturalAtk = ownAttackers.reduce(
          (sum, b) => sum + (getEffectiveBoardAtk(state, actor, b) ?? 0),
          0
        );
        const oppAtk = computeOpponentBoardAttackStats(state, opp).totalAtk;
        if (blocksNatural && ownAttackers.length >= 2 && ownNaturalAtk > oppAtk && ownNaturalAtk >= 3) {
          score -= 40;
        } else {
          score += 16;
        }
      }
      if (isZalSubjugateCard(card)) {
        if (oppP.extraDiscardCostUntilStartOf !== null) {
          score -= 48;
        } else if (oppP.hand.length >= 1) {
          score += state.turnNumber <= 3 ? 28 : 22;
        } else {
          score -= 22;
        }
      }
      if (isZalStallCard(card)) {
        const oppAtk = computeOpponentBoardAttackStats(state, opp).totalAtk;
        const sorcL3MpConvert =
          hasFactionAccess(p, 'Sorcerers', 3, undefined, state) && p.hand.length >= 5;
        if (oppP.cannotAttackTargetPlayerUntilStartOf !== null) {
          score -= 52;
        } else if (((state.turnNumber === 1 && oppAtk === 0) || oppAtk < 2) && !sorcL3MpConvert) {
          score -= 52;
        } else if (oppAtk >= 4 || oppAtk >= p.life) {
          score += 26;
        }
      }
      if (isZalOutlawCard(card)) {
        const nonZalFactions: NonZalFactionId[] = [
          'Kingdom',
          'Sorcerers',
          'Arena',
          'Machines',
          'Chronites',
          'Reanimators',
          'Gene Hunters',
        ];
        const oppHasUncoveredL4 = nonZalFactions.some(
          (f) =>
            (oppP.loyalty[f] ?? 0) >= 4 &&
            (p.loyalty[f] ?? 0) < 4 &&
            !(oppP.suppressedFactionTiers ?? []).some((s) => s.faction === f && s.tier === 4)
        );
        const oppMaxLoyalty = Math.max(...nonZalFactions.map((f) => oppP.loyalty[f] ?? 0));
        if (oppHasUncoveredL4) {
          score += state.turnNumber <= 3 ? 34 : 24;
        } else if (oppMaxLoyalty <= 2) {
          score -= 28;
        }
      }

      return score;
    }

    case 'TRANSFER_MACHINE_POWER':
      return action.fromInstanceId === 'POOL' && action.toInstanceId !== 'POOL'
        ? 36 + action.amount * 4
        : -25;

    case 'EXHAUST_CROWD_MEMBER': {
      const isOppTurnBank =
        state.activePlayer !== actor && w.arenaOpponentTurnBankBonus > 0;
      const isDrawHeadlineTap =
        state.activePlayer === actor &&
        state.phase === 'D' &&
        findDrawPhaseHeadlineCrowdBomb(state, actor) !== null;
      if (state.phase !== 'G' && state.phase !== 'R' && !isOppTurnBank && !isDrawHeadlineTap) {
        return -20;
      }
      if (state.activePlayer === actor) {
        const dangerHp = matchup?.dangerHpThreshold ?? 4;
        const spendStatus = hasSpendableArenaTargetThisTurn(state, actor, undefined, dangerHp);
        if (!spendStatus.canSpendAny) {
          // Exception: if hand holds an `A#` Gene card whose Absorb cost would otherwise eat an unexhausted
          // Crowd Member, OR we have Arena [L3] End-phase Cheer/Boo draw, tapping first banks the resource/draw!
          const nonCrowdAbsorb = [...p.frontSlots, ...p.backSlots].reduce(
            (acc, b) =>
              acc +
              (b && b.controller === actor && !isBoardCardInactive(b) && !isCrowdMember(b)
                ? getAbsorbableUnitCountForInstance(b)
                : 0),
            0
          );
          const hasHungryAbsorbInHand = p.hand.some(
            (hc) =>
              !hc.isMpCard &&
              hc.faceState !== 'VOID' &&
              parseCardCost(hc, getDeclaredFactionCount(p)).geneAbsorb > nonCrowdAbsorb
          );
          if (hasHungryAbsorbInHand) {
            return 34;
          }
          return -28;
        }
        if (action.resource === 'CHEER') {
          if (spendStatus.hasCrowdFueledScaler) return 30;
          if (!spendStatus.canSpendCheer || p.resources.arenaCheers >= spendStatus.maxSingleCheerReqNow) {
            return -28;
          }
          return 36;
        }
        if (spendStatus.hasCrowdFueledScaler) return 30;
        if (!spendStatus.canSpendBoo || p.resources.arenaBoos >= spendStatus.maxSingleBooReqNow) {
          return -28;
        }
        return 36;
      }
      const tapPlan = scoreOpponentTurnArenaCrowdResource(state, actor);
      return action.resource === 'CHEER' ? tapPlan.cheerScore : tapPlan.booScore;
    }

    case 'RETURN_SIDELINED_TO_FRONT':
      return 38;

    case 'CONVERT_HAND_CARD_TO_MP': {
      if (!playerWantsSorcererMp(state, actor)) return -90;
      const handMp = getHandMpCardsCount(p);
      const discMp = p.discard.filter((c) => c.isMpCard).length;
      const safeBat = Math.max(0, getManaBatteryReserveHp(p) - 1);
      const recoverableMp = handMp + discMp + safeBat;
      const faceupNow = p.hand.filter((c) => !c.isMpCard).length;
      const card = p.hand[action.handIndex];
      if (!card) return -10;
      const val = computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan);
      const prior = lookupCardPrior(genome, card);
      const baseId = (card.originalFace ?? card).id;
      const dup = p.hand.filter((c) => !c.isMpCard && (c.originalFace ?? c).id === baseId).length > 1;
      const isKeyWinCon = Boolean(matchup?.selfWinPlan?.winConCardIds.has(baseId));
      const cEff = (card.effects ?? '').toLowerCase();
      const isCoreSorcererSpell =
        isSpellCard(card) &&
        (cEff.includes('destroy') ||
          cEff.includes('obliterate') ||
          cEff.includes('draw 2') ||
          cEff.includes('drain') ||
          cEff.includes('choose a card with hp in any front'));

      // Turns 1-3 Front-wall preservation: do NOT pitch our ONLY Front defender (e.g. Inhibitor, Assistant,
      // Efficient Scholar, Wraith) into MP when Front is currently undefended and non-Front cards exist!
      if (state.turnNumber <= 3 && faceupNow >= 2) {
        const isFrontDefenderCard = (c: CardDefinition): boolean => {
          if (c.isMpCard || !(isMinionCard(c) || isBuildingCard(c))) return false;
          const ce = (c.effects ?? '').toLowerCase();
          if ((c.atk ?? 0) === 0 && (ce.includes('reserve') || ce.includes('as mp'))) return false;
          return c.region === 'Front' || (c.region === 'Any' && (c.atk ?? 0) >= 1);
        };
        const ownFrontDefenders = p.frontSlots.filter(
          (b) => b !== null && !isBoardCardInactive(b) && isFrontDefenderCard(b.card)
        ).length;
        if (ownFrontDefenders === 0 && isFrontDefenderCard(card)) {
          const handFrontDefenders = p.hand.filter(isFrontDefenderCard).length;
          if (handFrontDefenders <= 1) return -32;
        }
      }

      // Never convert a free 0-cost draw-2 spell (Overload) into 1 MP when an open Back slot can deploy it for 2 draws!
      if (!dup && isOneShotSelfObliterateDrawSpell(card) && countOpenBoardSlotsForRow(state, actor, 'back') > 0) {
        return -48;
      }
      // Protect sole Enshroud combat fog in hand unless converting it to 1 MP breaks a 0-MP Sorcerers L3+ draw-lock (e.g. unlocking 1MP Overload)!
      if (!dup && isHandBattleDamageFogCard(card)) {
        const oppAtk = oppP.frontSlots.reduce(
          (sum, b) => sum + (b && !isBoardCardInactive(b) ? (getEffectiveBoardAtk(state, opp, b) ?? 0) : 0),
          0
        );
        const declared = getDeclaredFactionCount(p);
        let unlocksOtherMpPlay = false;
        let unlocksDrawSpell = false;
        for (let idx = 0; idx < p.hand.length; idx++) {
          if (idx === action.handIndex) continue;
          const hc = p.hand[idx];
          if (hc.isMpCard) continue;
          const reqMp = parseCardCost(hc, declared).sorcererMp;
          if (reqMp > handMp + safeBat && reqMp <= handMp + safeBat + 1) {
            unlocksOtherMpPlay = true;
            if (isOneShotSelfObliterateDrawSpell(hc) || hc.effects.toLowerCase().includes('draw ')) {
              unlocksDrawSpell = true;
            }
          }
        }
        const breaksZeroMpSorcLock =
          hasFactionAccess(p, 'Sorcerers', 3, undefined, state) &&
          recoverableMp < 3 &&
          unlocksDrawSpell &&
          oppAtk < p.life;
        if (
          !breaksZeroMpSorcLock &&
          (oppAtk >= 3 || p.life <= 6 || (recoverableMp + 1 < 3 && !unlocksOtherMpPlay))
        ) {
          return -34;
        }
      }

      // Never strip our last playable non-MP card once we already meet the 3-MP Sorcerers floor!
      if (recoverableMp >= 3 && faceupNow <= 1) return -30;
      // Once at >= 3 recoverable MP, protect non-duplicate removal/draw/Mimic spells & core engines!
      if (!dup && ((prior && (prior.handKeepBonus ?? 0) >= 2.8) || isKeyWinCon) && handMp >= 1) {
        return -22;
      }
      if (!dup && isCoreSorcererSpell && recoverableMp >= 3) {
        return -24;
      }
      if (recoverableMp >= 4 && faceupNow <= 2) {
        return -16;
      }
      return handMp < 5 ? 25 - val * 3.2 : -18;
    }

    case 'ATTACH_MP_BATCH': {
      const found = findBoardInstance(state, action.targetInstanceId);
      if (!found || found.instance.attachedMp.length > 0) return -15;
      const c = found.instance.card;
      const oppHasBuilding = [...oppP.frontSlots, ...oppP.backSlots].some(
        (b) => b !== null && isBuildingCard(b.card)
      );
      const mpNeeds = analyzeSorcererMpNeeds(c, {
        isTransformedMimic: Boolean(found.instance.mimicOriginalCard),
        opponentHasBuilding: oppHasBuilding,
      });
      const desired = mpNeeds.desired;
      const len = action.handIndices.length;
      if (desired <= 0) return -32;
      const safeBatNow = Math.max(0, getManaBatteryReserveHp(p) - 1);
      // Strict anti-brick guard: never batch-attach 1..(K-1) MP onto a Drain K >= 2 card (even with Mana Battery)!
      const minNonBrickAttach = mpNeeds.fixedMinDrain >= 2 ? mpNeeds.fixedMinDrain : 1;
      if (mpNeeds.fixedMinDrain >= 2 && len < minNonBrickAttach) {
        return -45;
      }
      if (hasFactionAccess(p, 'Sorcerers', 3, undefined, state)) {
        const handMpNow = getHandMpCardsCount(p);
        const discMpNow = p.discard.filter((card) => card.isMpCard).length;
        const faceupNow = p.hand.filter((card) => !card.isMpCard).length;
        const canRetrieveOblivionThisTurn =
          !found.instance.exhausted &&
          isOblivionToHandRetrieveSpell(c) &&
          p.oblivion.length > 0;
        if (
          faceupNow === 0 &&
          handMpNow + discMpNow + safeBatNow - len < 3 &&
          p.deck.length > 0 &&
          !c.effects.toLowerCase().includes('draw ') &&
          !canRetrieveOblivionThisTurn
        ) {
          return -20;
        }
        // Never pre-park Hand MP onto an ALREADY EXHAUSTED pure-(Exh) non-scaling card when empty-handed
        // and doing so starves this turn's `3 MP -> Draw 1` draw engine!
        if (
          found.instance.exhausted &&
          !mpNeeds.scalesWithMp &&
          !c.effects.toLowerCase().includes('(use)') &&
          handMpNow + safeBatNow >= 3 &&
          handMpNow + safeBatNow - len < 3 &&
          faceupNow === 0 &&
          p.deck.length >= 2
        ) {
          return -42;
        }
      }
      // Prioritize loading exact `desired` MP onto an unexhausted 0-MP `Drain 3 -> Draw 2` spell (Conjure)
      // ahead of `3 MP -> Draw 1` (penalizing wasteful over-attaches `len > desired` so exact `len === desired` wins top-K)!
      if (
        !found.instance.exhausted &&
        isBoardDrainDrawTwoSpell(c) &&
        len >= mpNeeds.desired &&
        p.deck.length >= 4
      ) {
        return 54 - (len - mpNeeds.desired) * 10;
      }
      if (
        !found.instance.exhausted &&
        isOblivionToHandRetrieveSpell(c) &&
        len >= mpNeeds.desired &&
        p.oblivion.length > 0 &&
        (hasHighImpactOblivionTarget(p) || p.hand.filter((card) => !card.isMpCard).length <= 1)
      ) {
        return 50 - (len - mpNeeds.desired) * 10;
      }
      if (len <= desired) return 26 + len * 4.5;
      return 26 + desired * 4.5 - (len - desired) * 8;
    }

    case 'CONVERT_BOARD_CARD_TO_MP': {
      if (!playerWantsSorcererMp(state, actor)) return -90;
      const found = findBoardInstance(state, action.instanceId);
      if (!found) return -20;
      const inst = found.instance;
      // Unbrick Sorcerers L3+ when draw-locked (< 3 recoverable MP & 0 non-MP hand cards) or recycling an Inactive 0-MP spell!
      const isSorcL3 = hasFactionAccess(p, 'Sorcerers', 3, undefined, state);
      const handMp = getHandMpCardsCount(p);
      const discMp = p.discard.filter((c) => c.isMpCard).length;
      const safeBat = Math.max(0, getManaBatteryReserveHp(p) - 1);
      const faceupNow = p.hand.filter((c) => !c.isMpCard).length;
      if (isBoardCardInactive(inst)) {
        // Don't convert a dormant high-ceiling MP construct if we have Hand MP ready to re-attach!
        if (getDesiredSorcererAttachCount(inst.card) >= 3 && handMp >= 1 && !(isSorcL3 && handMp + discMp + safeBat < 3)) {
          return -12;
        }
        return isSorcL3 && handMp + discMp + safeBat < 3 ? 32 : 20;
      }
      if (isSorcL3 && faceupNow === 0 && handMp + discMp + safeBat < 3 && p.deck.length > 0) {
        const priorCheck = lookupCardPrior(genome, inst.card);
        if (!priorCheck || (priorCheck.boardEngineBonus ?? 0) < 5.0) {
          return 28;
        }
      }
      const prior = lookupCardPrior(genome, inst.card);
      if (prior && (prior.boardEngineBonus ?? 0) >= 3.0) return -30;
      if (inst.currentDur !== null && inst.currentDur <= 1) return 20;
      // Designer guideline: convert a spent/damaged low-value blocker into MP before it dies
      // if it grows MP toward 3-MP draw or next-turn plays
      if (w.sorcerersSpentBlockerMpBonus > 0) {
        const isDamagedOrSpent =
          (inst.currentHp !== null && inst.currentHp <= 1) ||
          (inst.exhausted && (inst.currentAtk ?? 0) <= 2);
        if (isDamagedOrSpent && (handMp <= 4 || handMp === 2)) {
          return 16 + w.sorcerersSpentBlockerMpBonus * 3.5;
        }
      }
      return -18;
    }

    case 'ACTIVATE_FACTION_RULE': {
      switch (action.ruleId) {
        case 'MACHINES_S_GENERATE':
          return 45;
        case 'MACHINES_G_EXHAUST_FOR_POWER': {
          // Only promote exhausting a ready Combat attacker for +1P in Group phase when:
          // (a) +1..N Power unlocks an affordable card/ability in hand, OR
          // (b) all ready attackers are bricked by a larger enemy Front wall while we have open Store capacity!
          const availPower = getTotalAvailableMachinePower(p);
          const readyFrontUnits = p.frontSlots.filter(
            (s) => s !== null && !s.exhausted && !isBoardCardInactive(s) && (getEffectiveBoardAtk(state, actor, s) ?? 0) >= 1
          );
          const maxExtraPower = readyFrontUnits.length;
          const declaredCount = getDeclaredFactionCount(p);
          const unlocksHandPlay = p.hand.some((c) => {
            if (c.isMpCard) return false;
            const reqP = parseCardCost(c, declaredCount).machinePower;
            return reqP > availPower && reqP <= availPower + maxExtraPower;
          });
          if (unlocksHandPlay) return 35;

          const oppBlockers = oppP.frontSlots.filter(
            (s) =>
              s !== null &&
              !isBoardCardInactive(s) &&
              getEffectiveBoardHp(s) !== null &&
              (getEffectiveBoardHp(s) ?? 0) > 0
          );
          const minBlockerHp =
            oppBlockers.length > 0
              ? Math.min(...oppBlockers.map((s) => getEffectiveBoardHp(s!) ?? 99))
              : 0;
          const readyAtkSum = getReadyFrontAtkSum(state, actor);
          const hasOpenStore = [...p.frontSlots, ...p.backSlots].some(
            (s) => s !== null && getRemainingStoreCapacity(s) > 0
          );
          if (oppBlockers.length > 0 && readyAtkSum < minBlockerHp && hasOpenStore) {
            return 22;
          }
          return -14;
        }
        case 'MACHINES_E_DISCARD_DRONE': {
          const survival = computeDeckSurvivalStatus(state, actor);
          if (
            survival.totalMatchCards >= 6 &&
            (survival.willDeckOutNextDraw ||
              (survival.deckLen <= 1 && survival.ownedDiscardCount <= 6))
          ) {
            return -65;
          }
          return w.machinesMaterialHoardPenalty > 0 ? 40 : 28;
        }
        case 'MACHINES_D_RECYCLE': {
          if (w.machinesMaterialHoardPenalty > 0 && p.resources.machineMaterial >= 4) {
            return 34;
          }
          return 22;
        }
        case 'KINGDOM_E_DISCARD_LEVEL': {
          if ((p.loyalty.Kingdom ?? 0) <= 1) {
            let higherKingdomCards = 0;
            for (const c of p.hand) {
              if (c.isMpCard || !cardHasFaction(c, 'Kingdom')) continue;
              const cLv = parseKingdomLevelCost(c.cost);
              if (cLv !== null && cLv > p.resources.kingdomLv) {
                higherKingdomCards += 1;
              }
            }
            if (higherKingdomCards === 0 || p.hand.length < 2) {
              return -68;
            }
          }
          return 34;
        }
        case 'KINGDOM_S_LEVEL_UP': {
          if (w.kingdomOrphanSUsePenalty > 0) {
            const nextLv = p.resources.kingdomLv + 1;
            let maxHandLv = 6;
            let canAlsoLevelAtE = false;
            for (const c of p.hand) {
              if (c.isMpCard || !cardHasFaction(c, 'Kingdom')) continue;
              const cLv = parseKingdomLevelCost(c.cost);
              if (cLv === null) continue;
              if (cLv > maxHandLv) maxHandLv = cLv;
              if (cLv >= nextLv) canAlsoLevelAtE = true;
            }
            if (!canAlsoLevelAtE) return -45;
            const readyAtk = getReadyFrontAtkSum(state, actor);
            if (readyAtk === 0 && p.resources.kingdomLv < 6) return 34;
            // Push past LV6 up to LV8-9 when holding late-game Kingdom win-cons (Castle / Firestorm)
            // at safe HP without forfeiting heavy Front combat pressure!
            if (
              maxHandLv >= 8 &&
              p.resources.kingdomLv < Math.min(9, maxHandLv) &&
              readyAtk <= 2 &&
              p.life > (matchup?.dangerHpThreshold ?? 4) &&
              p.hand.length >= 3
            ) {
              return 33;
            }
            return -8;
          }
          return 18;
        }
        case 'CHRONITES_L4_GS_SET_ASIDE':
        case 'ARENA_L1_GS_SIDELINE':
          return 32;
        case 'CHRONITES_C_PAST_ATTACK': {
          const hasReadyBackFighter = p.backSlots.some(
            (b) =>
              b !== null &&
              !b.exhausted &&
              !isBoardCardInactive(b) &&
              (getEffectiveBoardAtk(state, actor, b) ?? 0) >= 1
          );
          const oppHasHpTarget = [...oppP.frontSlots, ...oppP.backSlots].some(
            (b) => b !== null && (getEffectiveBoardHp(b) ?? 0) > 0
          );
          return hasReadyBackFighter && oppHasHpTarget ? 54 : -25;
        }
        case 'ARENA_D_SIDELINE': {
          if (!playerWantsArenaCrowds(state, actor)) return -90;
          // `ARENA_D_SIDELINE` and `ARENA_D_HEADLINE` share the 1/turn Arena `D (Use)` OPT!
          // Never burn that OPT on Sideline when a Draw-phase Crowd-tap Headline bomb is reachable!
          if (findDrawPhaseHeadlineCrowdBomb(state, actor) !== null) return -95;
          const crowdCount = p.backSlots.filter((s) => isCrowdMember(s)).length;
          const crowdTarget = computeDesiredArenaCrowdTarget(state, actor, genome, matchup);
          const frontInfo = getArenaActiveFrontSlotInfo(state, actor);
          const canSidelineCloggedFront =
            (frontInfo.arenaCap !== null &&
              frontInfo.activeArenaFront >= frontInfo.arenaCap &&
              p.frontSlots.some(
                (b) =>
                  b !== null &&
                  !b.customFlags?.isClown &&
                  (getEffectiveBoardAtk(state, actor, b) ?? 0) <= 1
              )) ||
            p.frontSlots.some(
              (b) =>
                b !== null &&
                (Boolean(b.customFlags?.tempHeadlineHp) ||
                  (!isBuildingCard(b.card) && (getEffectiveBoardAtk(state, actor, b) ?? 0) === 0))
            );
          const minHand =
            canSidelineCloggedFront
              ? 0
              : crowdCount < 4 || crowdTarget.maxArenaCost >= 8
                ? 2
                : 3;
          if (crowdCount < crowdTarget.desiredCrowds && p.hand.length >= minHand) {
            return 48;
          }
          if (canSidelineCloggedFront && crowdCount < crowdTarget.maxUsefulCrowds) {
            return 44;
          }
          if (crowdCount < crowdTarget.maxUsefulCrowds && p.hand.length >= 4) {
            return 30;
          }
          return -16;
        }
        case 'ARENA_D_HEADLINE': {
          const hasSoloStage = [...p.frontSlots, ...p.backSlots].some(
            (b) =>
              b !== null &&
              b.controller === actor &&
              !isBoardCardInactive(b) &&
              !b.effectsDisabled &&
              isArenaSoloStageMinion(b.card)
          );
          if (hasSoloStage) return -85;

          // If a Draw-phase Crowd-tap bomb (`8C Fan Favorite` / `12B Desperation Dinosaur`) is STILL
          // tapping Crowds to reach its pool cost, wait until those Crowd taps finish before firing `ARENA_D_HEADLINE`!
          const dBombPlan = findDrawPhaseHeadlineCrowdBomb(state, actor);
          if (dBombPlan) {
            const bombInst = findBoardInstance(state, dBombPlan.instanceId)?.instance;
            if (bombInst && !canPayHeadlineCrowdMemberCost(state, actor, bombInst).legal) {
              return -32;
            }
          }

          const crowdCount = p.backSlots.filter((s) => isCrowdMember(s)).length;
          const crowdTarget = computeDesiredArenaCrowdTarget(state, actor, genome, matchup);
          const decl = getDeclaredFactionCount(p);
          let activeDinoCount = 0;
          let vulnerableNonClownFrontAtk = 0;
          for (const s of p.frontSlots) {
            if (!s || isBoardCardInactive(s)) continue;
            if (isArenaSelfWipeCrowdRefillFinisher(s.card)) activeDinoCount += 1;
            const sHooks = getEffectiveHooksForInstance(s);
            const destroyImmune = sHooks.some(
              (h) => h.immuneToDestroyEffects || h.immuneToAllCardEffects
            );
            if (!s.customFlags?.isClown && !destroyImmune) {
              vulnerableNonClownFrontAtk += getEffectiveBoardAtk(state, actor, s) ?? 0;
            }
          }
          const oppLowHpCount = [...oppP.frontSlots, ...oppP.backSlots].filter(
            (b) => b !== null && getEffectiveBoardHp(b) !== null && (getEffectiveBoardHp(b) ?? 99) <= 1
          ).length;
          const ownNonClownCount = [...p.frontSlots, ...p.backSlots].filter(
            (b) => b !== null && isMinionCard(b.card) && !b.customFlags?.isClown
          ).length;

          // Inspect ONLY Back cards that are ACTUALLY currently payable (`canPayHeadlineCrowdMemberCost`) right now!
          let bestHeadlineAtk = 0;
          let bestHeadlineCost = 0;
          let hasNonCrowdBackFighter = false;
          for (const b of p.backSlots) {
            if (!b) continue;
            const under = b.card.originalFace ?? b.card;
            if (!isMinionCard(under)) continue;
            if (!canPayHeadlineCrowdMemberCost(state, actor, b).legal) continue;
            const uAtk = isCrowdMember(b)
              ? (under.atk ?? 0)
              : (getEffectiveBoardAtk(state, actor, b) ?? under.atk ?? 0);
            if (uAtk <= 0) continue;
            const uEff = (under.effects ?? '').toLowerCase();
            if (uEff.includes('1 or less hp') && uEff.includes('destroy 3') && oppLowHpCount <= 1 && ownNonClownCount > 0) {
              continue;
            }
            if (isSelfFieldWipeOnPlayCard(under) && (activeDinoCount >= 2 || vulnerableNonClownFrontAtk >= 4)) {
              continue;
            }
            const uCost = estimateMultiResourceCost(under, decl);
            if (!isCrowdMember(b)) {
              hasNonCrowdBackFighter = true;
            }
            if (uAtk > bestHeadlineAtk || (uAtk === bestHeadlineAtk && uCost > bestHeadlineCost)) {
              bestHeadlineAtk = uAtk;
              bestHeadlineCost = uCost;
            }
          }

          if (bestHeadlineAtk <= 0) return -75;

          // Temporary Over-Cap / Lethal Headline Check:
          const oppBlocked = countActiveFrontBlockersForPlayer(state, opp) > 0;
          const turn1Protected = state.turnNumber === 1 && state.firstPlayer === actor;
          const curReadyAtk = getReadyFrontAtkSum(state, actor);
          if (!oppBlocked && !turn1Protected && curReadyAtk + bestHeadlineAtk >= oppP.life) {
            return 88;
          }

          // High-impact paid bomb already funded in D phase (`Fan Favorite` / `Desperation Dinosaur` / `>=5` ATK):
          if (bestHeadlineAtk >= 5 || bestHeadlineCost >= 6) {
            return 76 + bestHeadlineAtk * 2;
          }

          // Never clog our LAST open Arena Front slot (`2/3 -> 3/3`) with a weak `<=2`-ATK Crowd Member
          // when our hand holds a `>=3`-ATK or `>=4`-cost Arena Front threat to play in Group phase!
          const frontInfo = getArenaActiveFrontSlotInfo(state, actor);
          if (
            frontInfo.arenaCap !== null &&
            frontInfo.activeArenaFront >= frontInfo.arenaCap - 1 &&
            bestHeadlineAtk <= 2
          ) {
            const handHasStrongerFrontPlay = p.hand.some((hc) => {
              if (hc.isMpCard || !isMinionCard(hc)) return false;
              const pc = parseCardCost(hc, decl);
              const req = pc.arenaCheers + pc.arenaBoos + pc.arenaEitherCheerOrBoo;
              return (hc.atk ?? 0) >= 3 || req >= 4;
            });
            if (handHasStrongerFrontPlay) {
              return -64;
            }
          }

          // Never cannibalize Crowd Members below `desiredCrowds` while we still have hand cards to Sideline!
          if (!hasNonCrowdBackFighter && crowdCount <= crowdTarget.desiredCrowds && p.hand.length >= 2) {
            return -42;
          }
          if (hasNonCrowdBackFighter || crowdCount > crowdTarget.desiredCrowds || p.hand.length <= 1) {
            return 34 + bestHeadlineAtk * 3;
          }
          return -28;
        }
        case 'ARENA_GR_BOOS_TO_CHEER':
        case 'ARENA_GR_CHEERS_TO_BOO':
          return evaluateArenaConversionRule(
            state,
            actor,
            action.ruleId,
            matchup?.dangerHpThreshold ?? 4
          ).preScore;
        case 'SORCERERS_GR_DISCARD_3MP_DRAW_1': {
          if (p.deck.length === 0 && (hasFactionAccess(p, 'Sorcerers', 3, undefined, state) || p.discard.length === 0)) {
            return -200;
          }
          const survival = computeDeckSurvivalStatus(state, actor);
          if (
            survival.totalMatchCards >= 6 &&
            survival.mandatoryDrawCount > 0 &&
            survival.turnsUntilDeckOut <= 1
          ) {
            return -55;
          }
          const handMpNow = getHandMpCardsCount(p);
          const faceupNow = p.hand.length - handMpNow;
          const hasReadyConjureSpell =
            p.deck.length >= 3 &&
            [...p.frontSlots, ...p.backSlots].some(
              (b) =>
                b !== null &&
                b.controller === actor &&
                !b.exhausted &&
                !b.effectsDisabled &&
                !isBoardCardInactive(b) &&
                isBoardDrainDrawTwoSpell(b.card) &&
                (b.attachedMp.length >= 3 || (b.attachedMp.length === 0 && handMpNow >= 3))
            );
          if (hasReadyConjureSpell) {
            return -28;
          }
          const hasReadyOblivionRetrieve =
            p.oblivion.length > 0 &&
            (hasHighImpactOblivionTarget(p) || faceupNow === 0) &&
            [...p.frontSlots, ...p.backSlots].some(
              (b) =>
                b !== null &&
                b.controller === actor &&
                !b.exhausted &&
                !b.effectsDisabled &&
                !isBoardCardInactive(b) &&
                isOblivionToHandRetrieveSpell(b.card) &&
                b.attachedMp.length === 0 &&
                handMpNow >= 3 &&
                handMpNow < 6
            );
          if (hasReadyOblivionRetrieve) {
            return -26;
          }
          const availMp = handMpNow + Math.max(0, getManaBatteryReserveHp(p) - 1);
          const earlyBoost = state.turnNumber <= 4 ? w.sorcerersEarlyDrawGreed * 3.0 : 0;
          if (p.deck.length <= 1 && survival.mandatoryDrawCount > 0) {
            return -30;
          }
          // When empty-handed at Sorcerers L3+ with >= 3 MP & healthy deck, drawing live cards is top priority!
          if (faceupNow === 0 && availMp >= 3 && p.deck.length >= 3) {
            return 48 + earlyBoost;
          }
          return availMp >= 4 ? 34 + earlyBoost : 18 + earlyBoost;
        }
        case 'GENE_GR_HAND_TO_HUSK': {
          return evaluateGeneHandToHuskNeed(state, actor, genome).priorityScore;
        }
        case 'GENE_GR_ABSORB_BOARD': {
          if (!playerWantsGeneHusks(state, actor)) return -90;
          const controlledBoard = [...p.frontSlots, ...p.backSlots].filter(
            (b): b is NonNullable<typeof b> => b !== null && b.controller === actor
          );
          if (controlledBoard.length < 2) return -30;

          // 0a. Line A Cleave: unexhausted Group-phase temp-absorb scaler (Ultimate Lifeform) absorbs Husks/fodder!
          if (state.phase === 'G') {
            const hasReadyCleaveHost = controlledBoard.some(
              (b) =>
                !b.exhausted &&
                !isBoardCardInactive(b) &&
                isTempAbsorbScalerCard(b.card) &&
                (b.row === 'front' ||
                  (hasFactionAccess(p, 'Gene Hunters', 3, undefined, state) &&
                    p.frontSlots.some((s) => s === null)))
            );
            const hasFeedableFodder = controlledBoard.some(
              (b) =>
                b.card.faceState === 'HUSK' ||
                b.card.faceState === 'DRONE' ||
                isExpendableEmptyStarterUnit(b) ||
                (b.currentDur !== null &&
                  b.currentDur <= 1 &&
                  !isPrimaryOnFieldEngine(b.card, genome) &&
                  analyzeAbsorbedGeneStack(b).activeGeneCount === 0)
            );
            if (hasReadyCleaveHost && hasFeedableFodder) return 54;
          }

          // 0b. Amorphous Mass free-play pop: host with faceup absorbed minion absorbs Amorphous Mass!
          const hasAmorphousOnBoard = controlledBoard.some((b) => isAbsorbPopFreeMinionCard(b.card));
          if (
            hasAmorphousOnBoard &&
            controlledBoard.some(
              (b) => !isAbsorbPopFreeMinionCard(b.card) && hostHasPoppableFaceupMinion(b)
            )
          ) {
            return 50;
          }

          // 0c. Line B Super-Host Tuck: tuck exhausted `Consume 3 -> +2/+2` Gene onto durable host with >= 3 combined fuel!
          const canTuckConsumeThreeGrow = controlledBoard.some((ul) => {
            if (!isConsumeThreeGrowSelfDestructGene(ul.card)) return false;
            if (!ul.exhausted && state.phase === 'G' && ul.row === 'front') return false;
            return controlledBoard.some(
              (host) =>
                host.instanceId !== ul.instanceId &&
                !areInstanceGeneEffectsSuppressed(host) &&
                scoreGeneHostSuitability(state, actor, host) >= 12 &&
                host.absorbedCards.length + 1 + ul.absorbedCards.length >= 3
            );
          });
          if (canTuckConsumeThreeGrow) return 48;

          // 1. Feed facedown Husk buffer to a starving mandatory Consume-Gene host (e.g., Slimalgae / <3-fuel UL)!
          const hasHuskOnField = controlledBoard.some(
            (b) => b.card.faceState === 'HUSK' || analyzeAbsorbedGeneStack(b).huskFuelCount > 0
          );
          if (hasHuskOnField) {
            const hasStarvingAutoGene = controlledBoard.some((b) => {
              if (areInstanceGeneEffectsSuppressed(b)) return false;
              const st = analyzeAbsorbedGeneStack(b);
              return (
                (st.consumeThreeGrowGeneCount > 0 && b.absorbedCards.length < 3) ||
                (st.mandatoryAutoConsumeCount > 0 && st.safeFuelBuffer === 0)
              );
            });
            if (hasStarvingAutoGene) return 52;

            const hasBufferableConsumeGene = controlledBoard.some((b) => {
              if (areInstanceGeneEffectsSuppressed(b)) return false;
              const st = analyzeAbsorbedGeneStack(b);
              const bEff = (b.card.effects ?? '').toLowerCase();
              return (
                (st.mandatoryAutoConsumeCount > 0 && st.safeFuelBuffer === 1) ||
                (st.repeatableConsumeGeneCount > 0 && st.safeFuelBuffer === 0) ||
                (bEff.includes('search your deck') &&
                  bEff.includes('absorb') &&
                  b.absorbedCards.length === 0)
              );
            });
            if (hasBufferableConsumeGene) return 35;
          }

          // 2. Tuck an exposed dedicated Tuck-Gene engine underneath a durable non-suppressed host!
          const canTuckExposedGene = controlledBoard.some((geneUnit) => {
            if (!isDedicatedTuckGeneCard(geneUnit.card)) return false;
            const selfSuit = scoreGeneHostSuitability(state, actor, geneUnit);
            return controlledBoard.some(
              (host) =>
                host.instanceId !== geneUnit.instanceId &&
                scoreGeneHostSuitability(state, actor, host) >= Math.max(12, selfSuit + 6)
            );
          });
          if (canTuckExposedGene) return 42;

          // 3. Migrate an endangered active Gene stack off a vulnerable host onto a healthy host!
          const canMigrateVulnerableStack = controlledBoard.some((vuln) => {
            if (!isGeneHostVulnerable(vuln)) return false;
            if (analyzeAbsorbedGeneStack(vuln).activeGeneCount === 0) return false;
            return controlledBoard.some(
              (host) =>
                host.instanceId !== vuln.instanceId &&
                !isGeneHostVulnerable(host) &&
                scoreGeneHostSuitability(state, actor, host) >= 16
            );
          });
          if (canMigrateVulnerableStack) return 41;

          return -24;
        }
        case 'GENE_L3_MOVE_ANY': {
          const hasOpenBack = p.backSlots.some((s) => s === null);
          const hasOpenFront = p.frontSlots.some((s) => s === null);
          const frontUnits = p.frontSlots.filter(
            (s): s is NonNullable<typeof s> => s !== null && !isBoardCardInactive(s)
          );
          if (hasOpenBack && frontUnits.length >= 2) {
            const canRetreatEngine = frontUnits.some((inst) => {
              if (inst.card.region !== 'Any') return false;
              if ((p.optUsed[`GENE_L3_MOVE:${inst.instanceId}`] ?? 0) >= 1) return false;
              const effAtk = getEffectiveBoardAtk(state, actor, inst) ?? 0;
              const eff = (inst.card.effects ?? '').toLowerCase();
              const prior = lookupCardPrior(genome, inst.card);
              const st = analyzeAbsorbedGeneStack(inst);
              return (
                Boolean(prior?.fragileBackEngine) ||
                (effAtk <= 1 &&
                  (eff.includes('convert') || eff.includes('draw ') || eff.includes('search your deck'))) ||
                (st.activeGeneCount > 0 && isGeneHostVulnerable(inst))
              );
            });
            if (canRetreatEngine) return 36;
          }
          if (hasOpenFront && state.phase === 'G') {
            const canAdvanceAttacker = p.backSlots.some((inst) => {
              if (!inst || isBoardCardInactive(inst) || inst.exhausted || inst.card.region !== 'Any') {
                return false;
              }
              if ((p.optUsed[`GENE_L3_MOVE:${inst.instanceId}`] ?? 0) >= 1) return false;
              return (
                (getEffectiveBoardAtk(state, actor, inst) ?? 0) >= 3 ||
                isTempAbsorbScalerCard(inst.card)
              );
            });
            if (canAdvanceAttacker) return 46;
          }
          return -25;
        }
        default:
          return 18;
      }
    }

    case 'ACTIVATE_BOARD_ABILITY': {
      const found = findBoardInstance(state, action.instanceId);
      const eff = found?.instance.card.effects.toLowerCase() ?? '';
      if (action.abilityId.includes('shelter') && (found?.instance.shelteredIds.length ?? 0) > 0) {
        return -45;
      }
      if (eff.includes('bury this card') && eff.includes('reanimate') && found) {
        const maxHp = found.instance.card.hp ?? 1;
        const hasOther = p.discard.some(
          (c) =>
            !c.isMpCard &&
            isMinionCard(c) &&
            c.hp !== null &&
            c.hp <= maxHp &&
            c.id !== found.instance.card.id &&
            canReanimateCard(state, actor, c).legal
        );
        if (!hasOther) return -50;
      }
      // Guard against self-burying a core engine building or our needed Front blocker (e.g., Immortal Mausoleum R Use)
      if (found && eff.includes('bury 1 from your field')) {
        const otherOwn = [...p.frontSlots, ...p.backSlots].filter(
          (b): b is NonNullable<typeof b> =>
            b !== null && b.instanceId !== found.instance.instanceId && b.controller === actor
        );
        if (otherOwn.length === 0) return -48;
        const maxLivingDraws = hasFactionAccess(p, 'Reanimators', 4, undefined, state) ? 2 : 1;
        const canProcLiving = (p.livingBuryDrawsThisTurn ?? 0) < maxLivingDraws;
        const livingReshuffleRisk =
          w.reanimatorsReshuffleRiskPenalty > 0 && p.discard.length >= 8 && p.deck.length <= 2;
        const ownFrontBlockers = countActiveFrontBlockersForPlayer(state, actor);
        const { totalAtk: oppTotalAtk, attackerCount: oppAttackerCount } =
          computeOpponentBoardAttackStats(state, opp);
        const hasSafeProfitableTarget = otherOwn.some((b) => {
          const prior = lookupCardPrior(genome, b.card);
          if ((prior?.boardEngineBonus ?? 0) >= 2.5) return false;
          if (
            b.row === 'front' &&
            (getEffectiveBoardHp(b) ?? 0) > 0 &&
            oppTotalAtk > 0 &&
            p.life > 1
          ) {
            if (ownFrontBlockers <= 1) return false;
            if (ownFrontBlockers === 2 && (oppTotalAtk >= 3 || oppAttackerCount >= 2)) {
              return false;
            }
          }
          return (
            (b.card.hasLiving && canProcLiving && !livingReshuffleRisk) ||
            b.card.faceState === 'HUSK' ||
            b.card.faceState === 'DRONE' ||
            (b.currentDur !== null && b.currentDur <= 1) ||
            (b.card.hasLiving && p.life <= 3 && !livingReshuffleRisk)
          );
        });
        return hasSafeProfitableTarget ? 36 : -48;
      }
      // Pure Zal anti-churn: don't spam optional deck-tutor / draw abilities when already >= 2 cards over End-phase hand limit!
      if (
        found &&
        (eff.includes('search your deck') || eff.includes('draw a card')) &&
        !eff.includes('deal ') &&
        !eff.includes('destroy') &&
        !eff.includes('obliterate')
      ) {
        const nonMpHand = p.hand.filter((c) => !c.isMpCard).length;
        const handLimit = getEndPhaseHandLimit(p, state);
        if (nonMpHand >= handLimit + 2) {
          return -22;
        }
      }
      // Guard against firing own-field scoop abilities (e.g., Whirling Golem G/R Use) when no expendable fodder exists
      if (found && eff.includes('attach') && eff.includes('up to') && eff.includes('field')) {
        if (found.instance.attachedMp.length >= 2) return -35;
        const otherOwn = [...p.frontSlots, ...p.backSlots].filter(
          (b) => b !== null && b.instanceId !== found.instance.instanceId && b.controller === actor
        );
        const hasCheapFodder = otherOwn.some(
          (b) =>
            b!.card.faceState === 'HUSK' ||
            b!.card.faceState === 'DRONE' ||
            (b!.attachedMp.length > Math.max(1, getDesiredSorcererAttachCount(b!.card)))
        );
        if (!hasCheapFodder) return -35;
      }
      // Never waste `Reconstitute`'s `(Exh)` on `G/R (Exh): Discard -> Bottom of Deck` when `E (Exh)` can retrieve from Oblivion!
      if (
        found &&
        state.phase !== 'E' &&
        isOblivionToHandRetrieveSpell(found.instance.card) &&
        p.oblivion.length > 0 &&
        p.deck.length > 1 &&
        (found.instance.attachedMp.length >= 3 || getHandMpCardsCount(p) >= 3)
      ) {
        return -58;
      }
      // Guard against pointless Sorcerer discard-to-deck-bottom recursion loop when deck is healthy
      // (NEVER block `E (Exh): Drain 3 -> Return Oblivion card to Hand`!)
      if (
        found &&
        w.sorcerersCycleLoopPenalty > 0 &&
        p.deck.length > 10 &&
        (action.abilityId.includes('recycle') ||
          (state.phase !== 'E' &&
            eff.includes('from your discard to the bottom of your deck') &&
            !action.abilityId.includes('retrieve')))
      ) {
        return -22;
      }
      // Reconstitute E (Exh): Drain 3 -> Return Oblivion card to Hand (super-scale Enshroud / Implode / Overload loop!)
      if (
        found &&
        state.phase === 'E' &&
        isOblivionToHandRetrieveSpell(found.instance.card)
      ) {
        if (p.oblivion.length === 0) return -35;
        return hasHighImpactOblivionTarget(p) ? 54 : 42;
      }
      // Showoff C (Use): Set ATK 0 until Regroup -> +2 Boos!
      // Because this is a `(Use)` ability (NOT `(Exh)`!), ALWAYS attack FIRST while unexhausted,
      // and THEN pop `C (Use)` AFTER exhausting from attack for +2 FREE Boos!
      if (
        found &&
        state.phase === 'C' &&
        eff.includes('temporarily set atk to 0') &&
        eff.includes('create 2 boos')
      ) {
        const turn1Blocked =
          state.turnNumber === 1 &&
          state.firstPlayer === actor &&
          [...oppP.frontSlots, ...oppP.backSlots].every((b) => b === null);
        const curAtk = getEffectiveBoardAtk(state, actor, found.instance) ?? 0;
        if (!found.instance.exhausted && curAtk > 0 && !turn1Blocked) {
          return -58;
        }
        const hasFighterScaler = [...p.frontSlots, ...p.backSlots].some(
          (b) =>
            b !== null &&
            !isBoardCardInactive(b) &&
            !b.effectsDisabled &&
            (b.card.effects ?? '').toLowerCase().includes('destroy all newly made cheers and boos')
        );
        if (hasFighterScaler) return 72;
        const decl = getDeclaredFactionCount(p);
        const canSpendInRegroup = p.hand.some((hc) => {
          if (hc.isMpCard) return false;
          const pc = parseCardCost(hc, decl);
          return pc.arenaBoos + pc.arenaCheers + pc.arenaEitherCheerOrBoo > 0;
        });
        if (found.instance.exhausted || turn1Blocked) {
          return canSpendInRegroup ? 66 : 24;
        }
        return canSpendInRegroup ? 42 : -22;
      }
      // Noxious Grappler C (Exh): Headline an opponent Back card into Front and immediately attack it!
      if (
        found &&
        state.phase === 'C' &&
        eff.includes('headline an opponent card and then attempt to attack')
      ) {
        const myGAtk = getEffectiveBoardAtk(state, actor, found.instance) ?? 3;
        const myGHp = getEffectiveBoardHp(found.instance) ?? 4;
        const oppHasFragileBack = oppP.backSlots.some((b) => {
          if (!b) return false;
          const bHp = getEffectiveBoardHp(b);
          const bAtk = getEffectiveBoardAtk(state, opp, b) ?? 0;
          return (bHp === null || bHp <= myGAtk) && bAtk < myGHp;
        });
        return oppHasFragileBack ? 66 : oppP.backSlots.some(Boolean) ? 38 : -40;
      }
      // Encore Chant R (Use): Sideline 1 + Headline 1 -> Solo Front unexhaust + extra Combat phase!
      if (found && state.phase === 'R' && isArenaExtraCombatSpell(found.instance.card)) {
        if (p.cannotAttackUntilStartOf !== null || p.kingdomSkippedBattleAndDraw) {
          return -55;
        }
        return 62;
      }
      // Beverage Distributor D (Exh): Move 0-ATK Cheer engine to Back row to free Arena Front cap & protect it!
      if (found && state.phase === 'D' && eff.includes('move this card to your back')) {
        return countOpenBoardSlotsForRow(state, actor, 'back') > 0 ? 52 : -30;
      }
      // Confident Combatant C (Use): Let opponent pick legal attack target (+2 ATK vs card):
      // Under Arena [L4], own other Front cards ARE legal attack targets — NEVER activate when >=2 own Front cards exist!
      if (found && state.phase === 'C' && eff.includes('allow your opponent to choose')) {
        const hasOtherOwnFront = p.frontSlots.some(
          (b) => b !== null && b.instanceId !== found.instance.instanceId
        );
        if (hasFactionAccess(p, 'Arena', 4, undefined, state) && hasOtherOwnFront) {
          return -95;
        }
        return countActiveFrontBlockersForPlayer(state, opp) >= 1 ? 56 : -25;
      }
      // Firestorm E (Exh) multi-target barrage (3, 2, 1 DMG + enemy Spell destroy + burn)
      if (found && (eff.includes('deal 3, 2, and 1') || action.abilityId.includes('barrage'))) {
        const oppTargets = [...oppP.frontSlots, ...oppP.backSlots].filter(Boolean).length;
        if (oppTargets === 0) return -20;
        if (found.instance.customFlags?.firestormSelfFinalHit) {
          return p.life > Math.min(4, oppTargets) + 1 ? 56 : -65;
        }
        return 62;
      }
      // Deconstructor G/R (Use) Building snipe (1 DMG + Drain 1 -> 4 DMG vs Buildings)
      if (found && eff.includes('would damage a building')) {
        const oppHasBuilding = [...oppP.frontSlots, ...oppP.backSlots].some(
          (b) => b !== null && isBuildingCard(b.card)
        );
        const availDrain =
          found.instance.attachedMp.length +
          getHandMpCardsCount(p) +
          Math.max(0, getManaBatteryReserveHp(p) - 1);
        if (oppHasBuilding && availDrain >= 1) return 48;
      }
      // Sapper C (Use) mutual-destroy battle boost: save OPT for enemy >= 3 HP Front blockers!
      if (found && (eff.includes('destroy both cards') || action.abilityId.includes('sabotage'))) {
        const hasBigEnemyFront = oppP.frontSlots.some(
          (b) => b !== null && isMinionCard(b.card) && (getEffectiveBoardHp(b) ?? 0) >= 3
        );
        return hasBigEnemyFront ? 38 : -18;
      }
      // Consumption Cube R (Exh) removal: NEVER fire when zero ENEMY board cards fall within
      // attachedCount + 1 highest-stat range (otherwise it auto-selects and eats our own minion!)
      if (found && eff.includes('highest stat') && eff.includes('absorb')) {
        const attachedCount = found.instance.absorbedCards.length;
        const hasAffordableEnemy = [...oppP.frontSlots, ...oppP.backSlots].some((b) => {
          if (!b) return false;
          const maxStat = Math.max(
            getEffectiveBoardAtk(state, opp, b) ?? 0,
            getEffectiveBoardHp(b) ?? 0,
            b.currentDur ?? 0,
            b.card.spd ?? 0
          );
          return Math.max(0, maxStat - 1) <= attachedCount;
        });
        return hasAffordableEnemy ? 48 : -65;
      }
      // Conjure G/R (Exh): Drain 3 -> Draw 2 cards (2 cards for 3 MP strictly beats 3 MP -> Draw 1!)
      if (found && isBoardDrainDrawTwoSpell(found.instance.card)) {
        const survival = computeDeckSurvivalStatus(state, actor);
        if (
          p.deck.length <= 2 &&
          (hasFactionAccess(p, 'Sorcerers', 3, undefined, state) ||
            (survival.totalMatchCards >= 6 && survival.turnsUntilDeckOut <= 1))
        ) {
          return -80;
        }
        return 58;
      }
      // Overload S (Exh): Obliterate self -> Draw 2 cards (must fire in Start phase unless near deck-out!)
      if (found && isOneShotSelfObliterateDrawSpell(found.instance.card)) {
        const survival = computeDeckSurvivalStatus(state, actor);
        if (
          p.deck.length <= 2 &&
          (hasFactionAccess(p, 'Sorcerers', 3, undefined, state) ||
            (survival.totalMatchCards >= 6 && survival.turnsUntilDeckOut <= 1))
        ) {
          return -80;
        }
        const nonMpHand = p.hand.filter((c) => !c.isMpCard).length;
        const handLimit = getEndPhaseHandLimit(p, state);
        return nonMpHand <= handLimit ? 54 : 24;
      }
      // Mimic G/R (Use) Front copy: attach HP-1 Hand MP to transform into strongest Front minion!
      // When we control 0 Front attack pressure, copy >= 1 ATK Front minions (1/2, 2/1, 1/3) to establish a clock!
      if (found && action.abilityId.includes('mimic')) {
        const handMp = getHandMpCardsCount(p);
        const ownFrontAtkSum = p.frontSlots.reduce(
          (sum, s) =>
            sum + (s && !isBoardCardInactive(s) ? (getEffectiveBoardAtk(state, actor, s) ?? 0) : 0),
          0
        );
        const hasGoodCopyTarget = [...oppP.frontSlots, ...p.frontSlots].some((b) => {
          if (!b) return false;
          const bHp = getEffectiveBoardHp(b);
          const bAtk = getEffectiveBoardAtk(state, b.controller, b) ?? 0;
          if (bHp === null || bHp <= 0) return false;
          if (ownFrontAtkSum === 0) {
            if (bAtk < 1) return false;
          } else if (bAtk < 2 && bHp < 3) {
            return false;
          }
          return Math.max(0, bHp - 1) <= handMp;
        });
        return hasGoodCopyTarget ? (ownFrontAtkSum === 0 ? 50 : 46) : -28;
      }

      // Cost-discount sequencing (`Generator Spell` & `Tax Collector` / `Pay` abilities):
      // Fire BEFORE paying `T`/`T+1`/`T+2` or cross-faction costs, and NEVER waste on an empty/no-follow-up hand!
      if (found && isOneShotCostDiscountTokenSpell(found.instance.card)) {
        return hasBenefitingHandFollowUpForDiscount(state, actor, 'GEN_TOKEN') ? 58 : -44;
      }
      if (found) {
        const script = getCardScript(found.instance.card);
        const matchedAbil = script?.abilities?.find((ab) => ab.abilityId === action.abilityId);
        const grantPayOp = matchedAbil?.ops.find((o) => o.op === 'GRANT_PAY');
        if (grantPayOp && grantPayOp.op === 'GRANT_PAY') {
          const benefits = hasBenefitingHandFollowUpForDiscount(
            state,
            actor,
            'PAY',
            grantPayOp.filter,
            grantPayOp.amount,
            grantPayOp.destroySelfAfter ? found.instance.instanceId : undefined,
            cardCatalog
          );
          if (!benefits) return -42;
          return grantPayOp.destroySelfAfter ? 36 : 56;
        }
      }

      const effFoundCard = found
        ? (found.instance.copiedEffectCard ?? found.instance.card)
        : undefined;

      // Zal Arena C (Exh): sequence natural Combat attacks FIRST so ready >=2 ATK fighters swing naturally
      // and then get UNEXHAUSTED by Zal Arena for a second attack!
      if (found && effFoundCard && isZalArenaCard(effFoundCard)) {
        const hasReadyNaturalAttacker =
          state.phase === 'C' &&
          (getReadyFrontAtkSum(state, actor) >= 2 ||
            (hasFactionAccess(p, 'Chronites', 2, undefined, state) &&
              p.backSlots.some(
                (b) =>
                  b !== null &&
                  !b.exhausted &&
                  !isBoardCardInactive(b) &&
                  (getEffectiveBoardAtk(state, actor, b) ?? 0) >= 2
              )));
        const bestDuel = findBestZalArenaDuelScore(state, actor, found.instance.instanceId, genome);
        if (bestDuel < 30) return -68;
        if (hasReadyNaturalAttacker) return 18;
        return 54 + Math.min(20, (bestDuel - 30) * 0.35);
      }

      // Zal Monument G (Exh) Loot Gate vs C (Exh) Ping/Burn:
      // NOTE: Both G (Exh) and C (Exh) tap the SAME Monument — firing G (Exh) forfeits C (Exh) 1-DMG ping/burn!
      if (found && effFoundCard && isZalMonumentCard(effFoundCard)) {
        if (state.phase === 'G') {
          if (p.hand.length === 0 || p.deck.length <= 1) return -75;
          const oppHasOneHpMeaningfulKill = [...oppP.frontSlots, ...oppP.backSlots].some(
            (b) =>
              b !== null &&
              (getEffectiveBoardHp(b) ?? 99) === 1 &&
              !getEffectiveHooksForInstance(b).some((h) => h.immuneToAllCardEffects) &&
              !isZeroAtkBlankTokenOrVanilla(state, opp, b)
          );
          const isBurnCloseout =
            oppP.life <= 7 &&
            (matchup?.strategicPosture?.mode === 'BEATDOWN' ||
              matchup?.strategicPosture?.mode === 'TWO_TURN_LETHAL_SETUP' ||
              getDeclaredFactionCount(p) === 0);
          if (oppHasOneHpMeaningfulKill || oppP.life <= 5 || isBurnCloseout) {
            return -62;
          }
          const hasZomblightOnBoard = [...p.frontSlots, ...p.backSlots].some((b) => {
            if (!b || b.controller !== actor || isBoardCardInactive(b)) return false;
            return b.absorbedCards.some((a) =>
              Boolean(
                getCardScript(a.card)?.gene?.abilities?.some((ab) =>
                  ab.label.toLowerCase().includes('zomblight')
                )
              )
            );
          });
          const hasGenuineLootFodder = p.hand.some((hc) => {
            if (isUnplayableOffFactionCard(state, p, hc)) return true;
            if (hc.faceState === 'VOID') {
              return ![...p.frontSlots, ...p.backSlots].some((b) =>
                isActivePurityTokenGranter(b)
              );
            }
            if (isCantPlayFromHandCard(hc)) return true;
            if (isZalMirrorCard(hc) && hasZomblightOnBoard) return true;
            const bId = (hc.originalFace ?? hc).id;
            const activeSameUniqueOnBoard =
              hc.type.toLowerCase().includes('unique') &&
              [...p.frontSlots, ...p.backSlots].some(
                (b) =>
                  b !== null &&
                  b.controller === actor &&
                  !isBoardCardInactive(b) &&
                  (b.card.originalFace ?? b.card).id === bId &&
                  (b.currentDur === null || b.currentDur >= 2)
              );
            if (activeSameUniqueOnBoard) return true;
            return (
              p.hand.length >= 4 &&
              computeHandCardValue(hc, state, actor, genome, matchup?.selfWinPlan) < 2.2
            );
          });
          const hasDiscardPayoff =
            hasFactionAccess(p, 'Sorcerers', 3, undefined, state) ||
            hasFactionAccess(p, 'Reanimators', 1, undefined, state);
          return hasGenuineLootFodder || (hasDiscardPayoff && p.hand.length >= 4) ? 46 : -58;
        }
        if (state.phase === 'C') {
          const oppHasKillableOrHp = [...oppP.frontSlots, ...oppP.backSlots].some(
            (b) =>
              b !== null &&
              (getEffectiveBoardHp(b) ?? 0) > 0 &&
              !getEffectiveHooksForInstance(b).some((h) => h.immuneToAllCardEffects) &&
              !isZeroAtkBlankTokenOrVanilla(state, opp, b)
          );
          const unblockedReady =
            countActiveFrontBlockersForPlayer(state, opp) === 0
              ? getReadyFrontAtkSum(state, actor)
              : 0;
          const playerBurnGood =
            p.hand.length >= 1 &&
            (oppP.life <= 1 ||
              (unblockedReady > 0 && oppP.life <= unblockedReady + 1) ||
              p.hand.length >= 2 ||
              hasFactionAccess(p, 'Sorcerers', 3, undefined, state));
          return oppHasKillableOrHp || playerBurnGood ? 52 : -40;
        }
      }

      // Zal Cell E (Exh): banish high-threat enemy minion until next Start, OR blink expiring DUR=1 Purity!
      if (found && effFoundCard && isZalCellCard(effFoundCard) && state.phase === 'E') {
        const hasValuableEnemyMinion = [...oppP.frontSlots, ...oppP.backSlots].some(
          (b) =>
            b !== null &&
            isMinionCard(b.card) &&
            !getEffectiveHooksForInstance(b).some((h) => h.immuneToAllCardEffects) &&
            !isZeroAtkBlankTokenOrVanilla(state, opp, b) &&
            ((getEffectiveBoardAtk(state, opp, b) ?? 0) >= 2 || isPrimaryOnFieldEngine(b.card, genome))
        );
        const hasExpiringPurityToBlink = [...p.frontSlots, ...p.backSlots].some(
          (b) =>
            b !== null &&
            b.controller === actor &&
            !isBoardCardInactive(b) &&
            isZalPurityCard(b.card) &&
            b.currentDur !== null &&
            b.currentDur <= 1
        );
        return hasValuableEnemyMinion || hasExpiringPurityToBlink ? 54 : -48;
      }

      // Zal Teleporter E (Exh): offensive cross-row stranding / Back-engine pull!
      if (found && effFoundCard && isZalTeleporterCard(effFoundCard) && state.phase === 'E') {
        const bestTp = findBestZalTeleporterScore(state, actor, genome);
        return bestTp >= 42 ? 56 : -48;
      }

      // Gene G (Use): Play Zomblight from Discard for free -> also recurs Experiment: Mirror (`matchesAllNames`)!
      if (
        found &&
        state.phase === 'G' &&
        p.discard.some((c) => isZalMirrorCard(c)) &&
        findBestMirrorCopyAllyScore(state, actor, null, genome) >= 18
      ) {
        const hostScript = getCardScript(found.instance.card);
        const matchedGeneAbil =
          hostScript?.abilities?.find((ab) => ab.abilityId === action.abilityId) ??
          found.instance.absorbedCards
            .map((e) => getCardScript(e.card)?.gene?.abilities)
            .find((list) => list?.some((ab) => ab.abilityId === action.abilityId))
            ?.find((ab) => ab.abilityId === action.abilityId);
        if (matchedGeneAbil?.label.toLowerCase().includes('zomblight')) {
          return 56;
        }
      }

      // Zal Watchtower S (Exh) vs E (Exh):
      // Reveal opponent's hand at `S` when `2 - myDeclared <= 0` (`E` deals 0 DMG anyway!),
      // OR whenever holding/controlling `Acquire` (`D Use: Discard 1`) or `Zal Merchant` against unrevealed opponent cards!
      if (found && effFoundCard && isZalWatchtowerCard(effFoundCard)) {
        if (state.phase === 'S') {
          const oppDecl = getDeclaredFactionCount(oppP);
          const oppUnrevealed = oppP.hand.filter((c) => !c.revealedInHand && !c.isMpCard).length;
          if (oppDecl <= 0 || oppUnrevealed === 0) return -68;
          const myDecl = getDeclaredFactionCount(p);
          const endDmg = 2 - myDecl;
          const holdingAcquire = p.hand.some((c) => !c.isMpCard && isZalAcquireCard(c));
          const hasBoardAcquire = [...p.frontSlots, ...p.backSlots].some(
            (b) =>
              b !== null &&
              b.controller === actor &&
              !b.effectsDisabled &&
              !isBoardCardInactive(b) &&
              isZalAcquireCard(b.card)
          );
          const hasMerchant = [...p.frontSlots, ...p.backSlots].some(
            (b) =>
              b !== null &&
              b.controller === actor &&
              !b.effectsDisabled &&
              !isBoardCardInactive(b) &&
              isZalMerchantCard(b.card)
          );
          const readyWatchtowers = [...p.frontSlots, ...p.backSlots].filter(
            (b) =>
              b !== null &&
              b.controller === actor &&
              !b.exhausted &&
              !b.effectsDisabled &&
              !isBoardCardInactive(b) &&
              isZalWatchtowerCard(b.card)
          ).length;
          const oppHpTargets = [...oppP.frontSlots, ...oppP.backSlots].filter(
            (b) => b !== null && (getEffectiveBoardHp(b) ?? 0) > 0
          ).length;
          if (endDmg <= 0) return 56;
          if (hasBoardAcquire && p.hand.length >= 1) return 54;
          if ((holdingAcquire || hasMerchant) && (readyWatchtowers >= 2 || oppHpTargets === 0 || endDmg <= 1)) {
            return 52;
          }
          return -26;
        }
        if (state.phase === 'E') {
          const endDmg = 2 - getDeclaredFactionCount(p);
          return endDmg >= 1 ? 48 : -60;
        }
      }

      // Patch 2 Acquire D (Use) — Discard 1 to steal 1 opponent hand card (opponent may Draw 1):
      if (found && effFoundCard && isZalAcquireCard(effFoundCard) && state.phase === 'D') {
        if (oppP.hand.length === 0 || p.hand.length < 1) return -65;
        const unplayableStolen = p.hand.filter((c) =>
          isUnplayableOffFactionCard(state, p, c)
        ).length;
        const voidWithoutPurity =
          p.hand.some((c) => c.faceState === 'VOID') &&
          ![...p.frontSlots, ...p.backSlots].some((b) => isActivePurityTokenGranter(b));
        const oppHasRevealedBomb = oppP.hand.some(
          (c) => c.revealedInHand && !c.isMpCard && ((c.loyaltyLevel ?? 0) >= 2 || c.faction === 'Zal')
        );
        if (unplayableStolen >= 1 || voidWithoutPurity) return 54;
        if (oppHasRevealedBomb && p.hand.length >= 2) return 52;
        if (p.hand.length >= 3) return 38;
        return -48;
      }

      // Patch 2 Outlaw R (Exh) — Discard 1 to suppress named faction's L3 rules:
      // Fire against L3+ Machines / Sorcerers / Arena / Reanimators / Gene Hunters (NEVER Kingdom or Chronites)!
      if (found && effFoundCard && isZalOutlawCard(effFoundCard) && state.phase === 'R') {
        const named = found.instance.customStringFlags?.outlawFaction as
          | NonZalFactionId
          | undefined;
        if (!named || named === 'Kingdom' || named === 'Chronites') return -68;
        const unplayableStolen = p.hand.filter((c) =>
          isUnplayableOffFactionCard(state, p, c)
        ).length;
        const canPitchForOutlaw =
          unplayableStolen >= 1 ||
          p.hand.length >= 2 ||
          (p.hand.length === 1 && !isProtectedUniqueZalControlOrEngineInHand(p.hand[0], p.hand));
        if (
          (oppP.loyalty[named] ?? 0) >= 3 &&
          (p.loyalty[named] ?? 0) < 3 &&
          canPitchForOutlaw
        ) {
          return 52;
        }
        return -58;
      }

      // Patch 2 Manipulate Double-`E (Exh)` (`Gain` vs `Force`):
      if (found && effFoundCard && isZalManipulateCard(effFoundCard)) {
        if (state.phase === 'E') {
          const script = getCardScript(effFoundCard);
          const matchedAbil = script?.abilities?.find((ab) => ab.abilityId === action.abilityId);
          const isGainMode = Boolean(matchedAbil?.label.toLowerCase().includes('gain'));
          const bestGain = computeBestManipulateGainScore(state, actor, found.instance);
          const bestForce = computeBestManipulateForceScore(state, actor, found.instance);
          if (isGainMode) {
            if (bestGain < 38) return -48;
            return bestGain >= bestForce ? 58 : 44;
          }
          if (bestForce < 38) return -48;
          return bestForce > bestGain ? 58 : 44;
        }
      }

      // Zal Merchant G/R (Use): ONLY activate when at least one Mode A (own non-`(Play)` cheat, including Chronites L2 Future face!)
      // or Mode B (revealed 0-remaining-cost opponent `(Play)` disruption) candidate scores >= 48!
      if (found && effFoundCard && isZalMerchantCard(effFoundCard)) {
        let bestMerchantCand = -100;
        for (const pid of ['P1', 'P2'] as PlayerId[]) {
          const hp = state.players[pid].hand;
          for (let idx = 0; idx < hp.length; idx++) {
            const sc = scoreZalMerchantHandCandidate(
              state,
              actor,
              pid,
              idx,
              genome,
              cardCatalog
            );
            if (sc > bestMerchantCand) bestMerchantCand = sc;
          }
        }
        return bestMerchantCand >= 48 ? 54 : -48;
      }

      // Patch 1 Lockdown G/R (Exh): Drain 2 -> Silence & Freeze ENEMY Minion or Building!
      if (found && isSorcerersSilenceLockdownCard(found.instance.card)) {
        const lastTgt = found.instance.customStringFlags?.lockdownLastTargetId ?? null;
        const hasValuableEnemyTarget = [...oppP.frontSlots, ...oppP.backSlots].some((b) => {
          if (!b || b.instanceId === lastTgt) return false;
          if (!(isMinionCard(b.card) || isBuildingCard(b.card))) return false;
          const bScript = getCardScript(b.card);
          const hasText =
            !b.effectsDisabled &&
            (Boolean(bScript?.abilities?.length) ||
              Boolean(bScript?.phaseAuto) ||
              Object.keys(bScript?.hooks ?? {}).length > 0 ||
              b.absorbedCards.length > 0);
          const bAtk = getEffectiveBoardAtk(state, opp, b) ?? 0;
          return hasText || bAtk >= 2;
        });
        return hasValuableEnemyTarget ? 50 : -65;
      }

      // Patch 1 Numb (Exh): Drain 1 -> Exhaust up to 3 minions with <= 1 HP (prefer opponent's turn!)
      if (found && isSorcerersMultiExhaustNumbCard(found.instance.card)) {
        const oppReadyOneHp = [...oppP.frontSlots, ...oppP.backSlots].filter(
          (b) =>
            b !== null &&
            !b.exhausted &&
            !isBoardCardInactive(b) &&
            isMinionCard(b.card) &&
            (getEffectiveBoardHp(b) ?? 99) <= 1
        ).length;
        if (state.activePlayer !== actor && oppReadyOneHp >= 1) {
          return 52 + oppReadyOneHp * 6;
        }
        return oppReadyOneHp >= 2 && (found.instance.currentDur ?? 1) <= 1 ? 36 : -22;
      }

      return 28;
    }

    case 'ACTIVATE_HAND_ABILITY': {
      const handCard = p.hand[action.handIndex];
      const hEff = (handCard?.effects ?? '').toLowerCase();
      // Experiment: Purity `(Hand)`: Reveal right at Turn-1 Start (S) ahead of ADVANCE_PHASE
      // so all owned L1 Void Cards immediately restore as L0 and unlock Turn-1 LR0 rules (e.g. Machines S Generate)!
      if (handCard && isZalPurityCard(handCard)) {
        return 98;
      }
      // Enshroud `(Hand): Obliterate self + another hand card -> prevent battle damage until next Start (Re)`:
      // Fire strictly during opponent's Combat phase when incoming/ready battle damage threatens >= 3 DMG or lethal!
      if (handCard && isHandBattleDamageFogCard(handCard)) {
        if (
          state.activePlayer === actor ||
          state.phase !== 'C' ||
          p.preventBattleDamageUntilStart
        ) {
          return -85;
        }
        let pendingAtkSum = 0;
        let directFaceAtk = 0;
        for (const it of state.replyChain.items) {
          if (it.kind === 'DECLARE_ATTACK' && it.actor === opp) {
            const attF = findBoardInstance(state, it.attackerInstanceId);
            const atkVal = attF ? (getEffectiveBoardAtk(state, opp, attF.instance) ?? 0) : 0;
            pendingAtkSum += atkVal;
            if (it.targetInstanceId === null && it.targetPlayer === actor) {
              directFaceAtk += atkVal;
            }
          }
        }
        const totalOppCombatAtk = pendingAtkSum + getReadyFrontAtkSum(state, opp);
        const ownBlockers = p.frontSlots.filter(
          (b) => b !== null && !isBoardCardInactive(b) && (getEffectiveBoardHp(b) ?? 0) > 0
        ).length;
        if (
          directFaceAtk >= p.life ||
          (ownBlockers === 0 && totalOppCombatAtk >= p.life)
        ) {
          return 95;
        }
        if (
          totalOppCombatAtk >= 3 ||
          (totalOppCombatAtk >= 2 && p.life <= 6)
        ) {
          return 68;
        }
        return -45;
      }
      // Patch 1 Lockdown `(Hand): Obliterate -> Cancel & Silence Minion or Building`:
      // Best held for Reply Window (`preScoreAction` reply branch above); on main turn ONLY fire
      // against an unsilenced high-priority enemy board engine (e.g. Collector / Queen Beever / Keep)!
      if (handCard && isSorcerersSilenceLockdownCard(handCard)) {
        const hasHighPriorityEnemyEngine = [...oppP.frontSlots, ...oppP.backSlots].some(
          (b) =>
            b !== null &&
            !b.effectsDisabled &&
            !isBoardCardInactive(b) &&
            (isMinionCard(b.card) || isBuildingCard(b.card)) &&
            (isHighPriorityInitializeEngine(b) || isPrimaryOnFieldEngine(b.card, genome))
        );
        return hasHighPriorityEnemyEngine ? 42 : -32;
      }
      // Firestorm Two-Mode Mastery (Patch 1 `(Hand): Pay 1` / legacy `Pay 2`):
      // - At LV9+, NEVER use `(Hand)` self-burn barrage; play normally via PLAY_FROM_HAND!
      // - Below LV9, fire `(Hand)` as an emergency board wipe when opponent controls >= 2 threats and our HP is safe!
      if (
        handCard &&
        cardHasFaction(handCard, 'Kingdom') &&
        (parseKingdomLevelCost(handCard.cost) ?? 0) >= 9 &&
        (hEff.includes('pay 1') || hEff.includes('pay 2'))
      ) {
        if (p.resources.kingdomLv >= 9) return -45;
        const oppBoardCount = [...oppP.frontSlots, ...oppP.backSlots].filter(Boolean).length;
        if (oppBoardCount >= 2 && p.life > Math.min(4, oppBoardCount) + 2) {
          return 44;
        }
        return -35;
      }
      // Conserve repeatable `E (Exh)` Oblivion-retrieve spell (`Reconstitute`) for Back row rather than self-obliterating `(Hand)`!
      if (handCard && isOblivionToHandRetrieveSpell(handCard)) {
        if (p.oblivion.length === 0 || countOpenBoardSlotsForRow(state, actor, 'back') > 0) {
          return -48;
        }
      }
      // Dual-mode `(Hand)` single-target<=3HP destroy vs `Back`-row repeatable `Drain` removal (`Implode`):
      // Do NOT burn our repeatable `Back` removal engine from `(Hand)` on replaceable 0-ATK walls or friendly units!
      if (handCard && isDualModeHandDestroyAndBackDrainSpell(handCard)) {
        const script = getCardScript(handCard);
        const handAbil = script?.abilities?.find((ab) => ab.activationType === 'HAND');
        const destroyOp = handAbil?.ops.find(
          (o) => o.op === 'DESTROY_TARGET' || o.op === 'OBLITERATE_TARGET'
        );
        const maxHpCap =
          destroyOp && 'maxHp' in destroyOp && typeof destroyOp.maxHp === 'number'
            ? destroyOp.maxHp
            : 3;
        const oppInRange = [...oppP.frontSlots, ...oppP.backSlots].filter((b) => {
          if (!b) return false;
          const bHp = getEffectiveBoardHp(b);
          if (bHp === null || bHp <= 0 || bHp > maxHpCap) return false;
          const hooks = getEffectiveHooksForInstance(b);
          return !hooks.some((h) => h.immuneToAllCardEffects || h.immuneToDestroyEffects);
        });
        if (oppInRange.length === 0) {
          return -95;
        }
        const dangerHp = matchup?.dangerHpThreshold ?? 4;
        const playMpCost = getEffectivePlayCost(state, p, handCard).sorcererMp;
        const canDeployBackNow =
          countOpenBoardSlotsForRow(state, actor, 'back') > 0 &&
          getHandMpCardsCount(p) + Math.max(0, getManaBatteryReserveHp(p) - 1) >= playMpCost;
        const hasMeaningfulEnemyTarget = oppInRange.some((b) => {
          if (!b) return false;
          const bAtk = getEffectiveBoardAtk(state, opp, b) ?? 0;
          if (isHighPriorityInitializeEngine(b) || isPrimaryOnFieldEngine(b.card, genome)) {
            return true;
          }
          // Never burn a repeatable Back-row Drain removal spell's 1-shot (Hand) mode on a 0-ATK non-engine wall!
          if (bAtk <= 0) {
            return false;
          }
          if (bAtk >= 2 && (!canDeployBackNow || state.turnNumber >= 3 || p.life <= dangerHp + 2)) {
            return true;
          }
          if (bAtk >= 1 && (!canDeployBackNow || p.life <= dangerHp)) {
            return true;
          }
          return false;
        });
        const baseId = (handCard.originalFace ?? handCard).id;
        const alreadyHasAnotherCopy =
          p.hand.some(
            (hc, idx) =>
              idx !== action.handIndex && !hc.isMpCard && (hc.originalFace ?? hc).id === baseId
          ) ||
          [...p.frontSlots, ...p.backSlots].some(
            (b) =>
              b !== null &&
              b.controller === actor &&
              !isBoardCardInactive(b) &&
              (b.card.originalFace ?? b.card).id === baseId
          );
        const totalPotentialMp =
          getHandMpCardsCount(p) +
          p.discard.filter((c) => c.isMpCard).length +
          [...p.frontSlots, ...p.backSlots].reduce(
            (sum, b) => sum + (b && b.controller === actor ? b.attachedMp.length : 0),
            0
          );
        const hasBackDrainCeiling =
          countOpenBoardSlotsForRow(state, actor, 'back') > 0 &&
          (hasFactionAccess(p, 'Sorcerers', 3, undefined, state) || totalPotentialMp >= 3);
        if (!hasMeaningfulEnemyTarget && hasBackDrainCeiling && !alreadyHasAnotherCopy) {
          return -38;
        }
        return 44;
      }
      return 24;
    }
    case 'ACTIVATE_OBLIVION_ABILITY': {
      const oblCard = p.oblivion[action.oblivionIndex];
      const oEff = (oblCard?.effects ?? '').toLowerCase();
      if (
        oblCard &&
        (isOneShotSelfObliterateDrawSpell(oblCard) ||
          oEff.includes('return this card from oblivion to your hand'))
      ) {
        const survival = computeDeckSurvivalStatus(state, actor);
        if (p.deck.length < 8 || survival.turnsUntilDeckOut <= 2 || p.discard.length < 1) {
          return -85;
        }
        const alreadyHasQueuedSelfObliterateDraw =
          p.hand.some((c) => !c.isMpCard && isOneShotSelfObliterateDrawSpell(c)) ||
          [...p.frontSlots, ...p.backSlots].some(
            (b) =>
              b !== null &&
              b.controller === actor &&
              !isBoardCardInactive(b) &&
              !b.effectsDisabled &&
              isOneShotSelfObliterateDrawSpell(b.card)
          );
        if (alreadyHasQueuedSelfObliterateDraw) {
          return -60;
        }
        const handMp = getHandMpCardsCount(p);
        const discMp = p.discard.filter((c) => c.isMpCard).length;
        const safeBat = Math.max(0, getManaBatteryReserveHp(p) - 1);
        const topIsMp = Boolean(p.discard[0]?.isMpCard);
        const remRecMp = handMp + discMp - (topIsMp ? 1 : 0) + safeBat;
        const minSafeMp = hasFactionAccess(p, 'Sorcerers', 3, undefined, state) ? 3 : 1;
        const nonMpHandNow = p.hand.length - handMp;
        if (remRecMp < minSafeMp || nonMpHandNow >= getEndPhaseHandLimit(p, state) - 1) {
          return -55;
        }
        return 58;
      }
      return 24;
    }
    case 'ACTIVATE_DISCARD_ABILITY':
      return 24;

    default:
      return 0;
  }
}

function getActionDiversityKey(action: MatchAction): string {
  switch (action.type) {
    case 'PLAY_FROM_HAND':
      return `PLAY:${action.handIndex}:${action.row}:${action.playFutureSide ? 1 : 0}`;
    case 'ATTACH_MP_BATCH':
      return `ATTMP:${action.targetInstanceId}`;
    case 'DECLARE_ATTACK':
      return `ATK:${action.attackerInstanceId}`;
    case 'EXHAUST_CROWD_MEMBER':
      return `CROWD:${action.resource}`;
    case 'CONVERT_HAND_CARD_TO_MP':
      return `H2MP`;
    default:
      return `${action.type}:${'abilityId' in action ? action.abilityId : 'ruleId' in action ? action.ruleId : ''}`;
  }
}

function isBaselineAction(action: MatchAction): boolean {
  return (
    action.type === 'ADVANCE_PHASE' ||
    action.type === 'PASS_PRIORITY' ||
    action.type === 'PASS_GS_USE'
  );
}

interface ScoredCandidate {
  action: MatchAction;
  preScore: number;
  unstuckPenalty: number;
  tieBreak: number;
}

/**
 * Selects top-K diverse candidate actions while ALWAYS retaining the baseline
 * (`ADVANCE_PHASE` / `PASS_PRIORITY` / `PASS_GS_USE`) for comparison.
 */
function selectTopKCandidates(
  candidates: ScoredCandidate[],
  beamWidth: number
): ScoredCandidate[] {
  if (candidates.length <= beamWidth) return candidates;

  const sorted = [...candidates].sort(
    (a, b) =>
      b.preScore + b.unstuckPenalty - (a.preScore + a.unstuckPenalty) ||
      b.tieBreak - a.tieBreak
  );

  const selected: ScoredCandidate[] = [];
  const selectedSet = new Set<MatchAction>();

  // Always include baseline action(s) first so they are never pruned out
  for (const c of sorted) {
    if (isBaselineAction(c.action) && !selectedSet.has(c.action)) {
      selected.push(c);
      selectedSet.add(c.action);
    }
  }

  // Pass 1: diversity-capped (max 2 variants per diversity key)
  const keyCounts = new Map<string, number>();
  for (const c of sorted) {
    if (selected.length >= beamWidth) break;
    if (selectedSet.has(c.action)) continue;
    const key = getActionDiversityKey(c.action);
    const count = keyCounts.get(key) ?? 0;
    if (count >= 2) continue;
    keyCounts.set(key, count + 1);
    selected.push(c);
    selectedSet.add(c.action);
  }

  // Pass 2: fill any remaining beam slots with highest pre-scored remaining actions
  for (const c of sorted) {
    if (selected.length >= beamWidth) break;
    if (selectedSet.has(c.action)) continue;
    selected.push(c);
    selectedSet.add(c.action);
  }

  return selected;
}

/**
 * Safe `fastSim` real-engine rollout helper:
 * 1. Dispatches `action` on a `fastSim: true, history: []` state.
 * 2. Interleaves Prompt Macro-Resolution (up to `maxPromptSteps`) and Stack Resolution
 *    Preview (`PASS_PRIORITY` up to `maxStackSteps`) so plays, abilities, attacks, and
 *    replies are evaluated at their true post-resolution board state.
 * 3. When an inner prompt belongs to the opponent (`prompt.player !== actor`), selects the
 *    resolution that minimizes `actor`'s evaluation score.
 */
export function simulateAction(
  state: MatchState,
  action: MatchAction,
  actor: PlayerId,
  cardCatalog?: Map<string, CardDefinition>,
  options?: Pick<HybridBotOptions, 'maxPromptSteps' | 'maxStackSteps' | 'macroPromptBeam' | 'genome'> & {
    matchup?: MatchupContext;
  }
): SimulationRolloutResult {
  const genome = options?.genome ?? GUIDELINE_GENOME;
  const matchup = options?.matchup;
  const maxPromptSteps = options?.maxPromptSteps ?? Math.max(genome.search.maxPromptSteps, 6);
  const baseMaxStackSteps = options?.maxStackSteps ?? Math.max(genome.search.maxStackSteps, 12);
  const maxStackSteps = state.replyChain.active
    ? Math.max(baseMaxStackSteps, 12)
    : baseMaxStackSteps;
  const macroPromptBeam = options?.macroPromptBeam ?? genome.search.macroPromptBeam;

  const simBase: MatchState =
    state.fastSim && state.history.length === 0
      ? state
      : { ...state, fastSim: true, history: [] };

  let next = dispatchMatchAction(simBase, action, cardCatalog);
  if (next.lastError !== null) {
    return { ok: false, state: next, promptSteps: 0, stackSteps: 0 };
  }

  let promptSteps = 0;
  let stackSteps = 0;

  while (next.stage !== 'GAME_OVER') {
    if (next.pendingPrompt) {
      if (promptSteps >= maxPromptSteps) break;
      promptSteps += 1;

      const { actor: pActor, actions: pActions } = getLegalActions(next, cardCatalog);
      if (!pActor || pActions.length === 0) break;

      const nonCancel = pActions.filter(
        (a) => a.type !== 'CANCEL_COST_PROMPT' && a.type !== 'CANCEL_PROMPT'
      );
      const pool = nonCancel.length > 0 ? nonCancel : pActions;

      if (pool.length === 1) {
        const stepped = dispatchMatchAction(next, pool[0], cardCatalog);
        if (stepped.lastError !== null) {
          return { ok: false, state: stepped, promptSteps, stackSteps };
        }
        next = stepped;
        continue;
      }

      const ranked = pool
        .map((a, idx) => ({
          action: a,
          score: preScorePromptAction(next, pActor, a, cardCatalog, genome, matchup),
          idx,
        }))
        .sort((a, b) => b.score - a.score || a.idx - b.idx);

      const promptKind = next.pendingPrompt.kind;
      const customContHandler =
        promptKind === 'CHOOSE_COST_CARDS' &&
        next.pendingPrompt.continuation.kind === 'FACTION_CUSTOM'
          ? next.pendingPrompt.continuation.handlerId
          : '';
      const hasOpponentHandPromptCand =
        promptKind === 'CHOOSE_TARGETS' &&
        next.pendingPrompt.candidates.some(
          (c) => c.ref.kind === 'HAND_INDEX' && c.ref.owner !== pActor
        );
      const isTwoStepSetupPrompt =
        customContHandler === 'GENE_RULE_ABSORB_HOST' ||
        customContHandler === 'GENE_RULE_MOVE_CARD' ||
        hasOpponentHandPromptCand ||
        (next.pendingPrompt.kind === 'CHOOSE_OPTION' &&
          (next.pendingPrompt.title.toLowerCase().includes('herald past or future face') ||
            next.pendingPrompt.title.toLowerCase().includes('choose chronites side to play') ||
            next.pendingPrompt.title.toLowerCase().includes('0-dur chronites flip order'))) ||
        (next.pendingPrompt.kind === 'CHOOSE_TARGETS' &&
          (next.pendingPrompt.title.toLowerCase().includes('cards to duel') ||
            next.pendingPrompt.title.toLowerCase().includes('reveal & play card') ||
            Boolean(
              next.pendingPrompt.context.sourceCard &&
                isZalTeleporterCard(next.pendingPrompt.context.sourceCard)
            )));
      const shouldRolloutInner =
        !isTwoStepSetupPrompt &&
        (promptKind === 'CHOOSE_OPTION' ||
          promptKind === 'CHOOSE_TARGETS' ||
          (promptKind === 'CHOOSE_COST_CARDS' &&
            (next.pendingPrompt.continuation.kind === 'PLAY_FROM_HAND_ABSORB' ||
              (next.pendingPrompt.continuation.kind === 'COMMIT_STACK_PLAY_COST' &&
                next.pendingPrompt.continuation.step === 'ABSORB') ||
              next.pendingPrompt.continuation.kind === 'FACTION_CUSTOM')));

      if (!shouldRolloutInner || macroPromptBeam <= 1) {
        const stepped = dispatchMatchAction(next, ranked[0].action, cardCatalog);
        if (stepped.lastError !== null) {
          return { ok: false, state: stepped, promptSteps, stackSteps };
        }
        next = stepped;
        continue;
      }

      const innerK = Math.min(macroPromptBeam, ranked.length);
      const isActorPrompt = pActor === actor;
      let bestState: MatchState | null = null;
      let bestVal = isActorPrompt ? -Infinity : Infinity;

      for (let i = 0; i < innerK; i++) {
        const probe = dispatchMatchAction(next, ranked[i].action, cardCatalog);
        if (probe.lastError !== null) continue;
        const val = evaluateState(probe, actor, genome, matchup);
        if (isActorPrompt ? val > bestVal : val < bestVal) {
          bestVal = val;
          bestState = probe;
        }
      }

      if (!bestState) {
        return { ok: false, state: next, promptSteps, stackSteps };
      }
      next = bestState;
      continue;
    }

    if (next.replyChain.active) {
      if (stackSteps >= maxStackSteps) break;
      stackSteps += 1;

      const passAct: MatchAction = {
        type: 'PASS_PRIORITY',
        player: next.priorityPlayer,
      };
      const stepped = dispatchMatchAction(next, passAct, cardCatalog);
      if (stepped.lastError !== null) {
        break;
      }
      next = stepped;
      continue;
    }

    break;
  }

  return { ok: true, state: next, promptSteps, stackSteps };
}

/**
 * Matchup-aware & genome-driven Mulligan selector obeying docs/AI_GUIDELINES.md:
 * - Slow vs Fast: keep early blockers, stall tools, healing.
 * - Fast deck: maximize T1-T2 threats & curve.
 * - Slow vs Slow: maximize ramp, draw engines, late-game value.
 * - Faction specifics: Kingdom T1-3 level curve, Machines Jumpstart/Collector/Repair Spire/Drones,
 *   Sorcerers Mana Battery/Overload/draw, Reanimators Living + core engine, Chronites draw/engine.
 */
function chooseMulliganAction(
  state: MatchState,
  legalActions: MatchAction[],
  actor: PlayerId,
  rng: () => number,
  genome: BotGenome,
  matchup: MatchupContext
): MatchAction {
  const p = state.players[actor];
  const declared = getDeclaredFactionCount(p);
  const w = genome.weights;

  const isKingdomCore = p.loyalty.Kingdom >= 2;
  const isMachinesCore = p.loyalty.Machines >= 2;
  const isSorcerersCore = p.loyalty.Sorcerers >= 2;
  const isReanimatorsCore = p.loyalty.Reanimators >= 2;
  const isPurityShell =
    Object.values(p.loyalty).every((v) => v <= 1) &&
    (p.hand.some((c) => c.faceState === 'VOID') || p.hand.some((c) => isZalPurityCard(c)));

  let best = legalActions[0];
  let bestScore = -Infinity;

  for (const action of legalActions) {
    if (action.type !== 'SUBMIT_MULLIGAN') continue;
    const kept = p.hand.filter((_, i) => !action.handIndices.includes(i));
    const keptHasPurity = kept.some((c) => isZalPurityCard(c));
    let countedFirstPurity = false;
    let score = (rng() - 0.5) * 0.05;
    let earlyPlays = 0;
    let deadHigh = 0;
    let engines = 0;
    let hasLv1Kingdom = false;
    let hasLv2Kingdom = false;
    let hasLv3Kingdom = false;
    let blockerCount = 0;
    let fastThreatCount = 0;
    let priorScore = 0;

    for (const c of kept) {
      if (c.faceState === 'VOID') {
        if (keptHasPurity) {
          // Purity (Hand) restores L1 Void Cards on Turn 1 Start into playable L0 cards!
          earlyPlays += 0.85;
        } else {
          deadHigh += isPurityShell ? 2.2 : 1.0;
        }
        continue;
      }
      if (isZalPurityCard(c) && !countedFirstPurity) {
        countedFirstPurity = true;
        priorScore += isPurityShell ? 28.0 : 10.0;
      }
      const parsed = parseCardCost(c, declared);
      const costEst = estimateMultiResourceCost(c, declared);
      const eff = c.effects.toLowerCase();
      const prior = lookupCardPrior(genome, c);

      if (prior?.mulliganPriority) {
        priorScore += prior.mulliganPriority;
      }
      if (cardHasInstantSelfLossRisk(c, genome) && w.altarLossAvoidance > 0) {
        deadHigh += 1;
      }

      if (parsed.kingdomLv !== null) {
        if (parsed.kingdomLv <= 1) hasLv1Kingdom = true;
        if (parsed.kingdomLv === 2) hasLv2Kingdom = true;
        if (parsed.kingdomLv === 3) hasLv3Kingdom = true;
        if (parsed.kingdomLv <= 2) earlyPlays += 1;
        else if (parsed.kingdomLv >= 4) deadHigh += 1;
      } else if (costEst <= 2.2) {
        earlyPlays += 1;
      } else if (costEst >= 4.5) {
        deadHigh += 1;
      }

      const isEarlyMinion = isMinionCard(c) && (parsed.kingdomLv !== null ? parsed.kingdomLv <= 2 : costEst <= 2.5);
      if (isEarlyMinion) {
        if ((c.hp ?? 0) >= 2 || c.region === 'Front' || c.region === 'Any') blockerCount += 1;
        if ((c.atk ?? 0) >= 1 && c.region !== 'Back') fastThreatCount += 1;
      }

      if (
        eff.includes('draw') ||
        eff.includes('material') ||
        eff.includes('power') ||
        eff.includes('crowd') ||
        eff.includes('mana battery') ||
        eff.includes('mp') ||
        eff.includes('drone') ||
        eff.includes('initialize') ||
        eff.includes('herald')
      ) {
        engines += 1;
      }

      // Faction-specific Mulligan nudges
      if (isMachinesCore && (eff.includes('drone') || eff.includes('initialize'))) {
        priorScore += 3.5;
      }
      if (isSorcerersCore && eff.includes('draw')) {
        priorScore += 3.0;
      }
      if (isReanimatorsCore) {
        if (c.hasLiving) priorScore += 3.5;
        if (isCantPlayFromHandCard(c)) priorScore += 1.5; // great Bury fodder early!
      }

      // Matchup posture adjustments
      if (matchup.posture === 'SLOW_VS_FAST') {
        if (cardHasPlayerHealingText(c) || eff.includes('prevent') || eff.includes('deal ')) {
          priorScore += 3.5;
        }
      } else if (matchup.posture === 'SLOW_VS_SLOW') {
        if (getCardScript(c)?.phaseAuto || eff.includes('draw ') || eff.includes('material')) {
          priorScore += 2.5;
        }
      }
    }

    // Kingdom T1-T3 curve consistency bonus
    if (isKingdomCore && w.kingdomEarlyLevelBonus > 0) {
      if (hasLv1Kingdom && hasLv2Kingdom) priorScore += 7.5;
      else if (hasLv2Kingdom && hasLv3Kingdom) priorScore += 5.5; // Even Kingdom S(Use) -> LV2 -> LV3!
      else if (hasLv1Kingdom || hasLv2Kingdom) priorScore += 2.5;
    }

    // Matchup-driven posture scoring
    let postureScore = 0;
    if (matchup.posture === 'SLOW_VS_FAST') {
      postureScore += blockerCount * 4.5 + earlyPlays * 1.5;
    } else if (
      matchup.posture === 'FAST_VS_SLOW' ||
      matchup.posture === 'FAST_VS_FAST' ||
      matchup.selfProfile.archetype === 'BLITZ_AGRO'
    ) {
      postureScore += fastThreatCount * 5.0 - deadHigh * 2.5;
    } else {
      // SLOW_VS_SLOW: reward engines & value
      postureScore += engines * 2.5;
    }

    score +=
      earlyPlays * w.mulliganCurveWeight +
      engines * w.mulliganEngineWeight +
      priorScore +
      postureScore -
      deadHigh * w.mulliganDeadHighPenalty -
      action.handIndices.length * 0.35;

    if (score > bestScore) {
      bestScore = score;
      best = action;
    }
  }

  return best;
}

function getReadyFrontAtkSum(state: MatchState, playerId: PlayerId): number {
  let sum = 0;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = state.players[pid];
    for (let i = 0; i < bp.frontSlots.length; i++) {
      const inst = bp.frontSlots[i];
      if (!inst || inst.controller !== playerId || inst.exhausted) continue;
      if (inst.customFlags?.lockedAttackThisTurn) continue;
      const atk = getEffectiveBoardAtk(state, playerId, inst) ?? 0;
      if (atk > 0) sum += atk;
    }
  }
  return sum;
}

/**
 * Identifies setup/enabler actions whose primary payoff materializes on the NEXT action
 * within the same turn (e.g., exhausting a Drone/Crowd Member for +1 resource -> playing a card,
 * Burying a Living card -> Reanimating, transferring Power, converting Hand->MP -> drawing/playing).
 */
function isTurnSetupEnablerAction(action: MatchAction): boolean {
  switch (action.type) {
    case 'EXHAUST_CROWD_MEMBER':
    case 'ATTACH_MP_BATCH':
    case 'CONVERT_HAND_CARD_TO_MP':
    case 'CONVERT_BOARD_CARD_TO_MP':
    case 'TRANSFER_MACHINE_POWER':
    case 'RETURN_SIDELINED_TO_FRONT':
      return true;
    case 'ACTIVATE_FACTION_RULE':
      return (
        action.ruleId === 'MACHINES_G_EXHAUST_FOR_POWER' ||
        action.ruleId === 'MACHINES_D_RECYCLE' ||
        action.ruleId === 'SORCERERS_GR_DISCARD_3MP_DRAW_1' ||
        action.ruleId === 'ARENA_GR_BOOS_TO_CHEER' ||
        action.ruleId === 'ARENA_GR_CHEERS_TO_BOO' ||
        action.ruleId === 'GENE_GR_HAND_TO_HUSK'
      );
    case 'ACTIVATE_BOARD_ABILITY':
    case 'ACTIVATE_HAND_ABILITY':
    case 'ACTIVATE_DISCARD_ABILITY':
    case 'ACTIVATE_OBLIVION_ABILITY':
      return true;
    default:
      return false;
  }
}

/**
 * Multi-Attacker Combat Gang-Up Planner:
 * When a first hit (`act1`) into an enemy blocker (`targetInstanceId`) leaves the blocker alive
 * in Combat (`C`), checks whether our remaining ready attackers can finish killing that blocker
 * sequentially (up to 3 follow-up swings, cheapest/Drone attackers first) and returns the
 * true post-gang-kill board evaluation!
 */
function evaluateCombatGangUpContinuation(
  afterFirstHit: MatchState,
  targetInstanceId: string,
  actor: PlayerId,
  cardCatalog: Map<string, CardDefinition> | undefined,
  rolloutOpts: Parameters<typeof simulateAction>[4],
  genome: BotGenome,
  matchup: MatchupContext
): number | null {
  if (
    afterFirstHit.stage !== 'ACTIVE' ||
    afterFirstHit.phase !== 'C' ||
    afterFirstHit.activePlayer !== actor ||
    afterFirstHit.pendingPrompt !== null ||
    afterFirstHit.replyChain.active
  ) {
    return null;
  }

  const tgtFound = findBoardInstance(afterFirstHit, targetInstanceId);
  if (!tgtFound || tgtFound.playerId === actor) {
    return null; // Already destroyed on first hit
  }
  const remHp = getEffectiveBoardHp(tgtFound.instance) ?? 0;
  if (remHp <= 0) return null;

  const { actor: nextActor, actions: nextActions } = getLegalActions(afterFirstHit, cardCatalog);
  if (nextActor !== actor) return null;

  const followUpAttacks: Array<{ action: Extract<MatchAction, { type: 'DECLARE_ATTACK' }>; atk: number; costRank: number }> = [];
  let totalAvailAtk = 0;
  for (let i = 0; i < nextActions.length; i++) {
    const a = nextActions[i];
    if (a.type === 'DECLARE_ATTACK' && a.targetInstanceId === targetInstanceId) {
      const attacker = findBoardInstance(afterFirstHit, a.attackerInstanceId);
      const atk = attacker ? (getEffectiveBoardAtk(afterFirstHit, actor, attacker.instance) ?? 0) : 0;
      if (atk <= 0) continue;
      const hp = attacker ? (getEffectiveBoardHp(attacker.instance) ?? 0) : 0;
      const isSwarmToken =
        attacker?.instance.card.faceState === 'DRONE' ||
        Boolean(attacker?.instance.customFlags?.isClown);
      const costRank = (isSwarmToken ? 0 : 10) + atk * 2 + hp;
      followUpAttacks.push({ action: a, atk, costRank });
      totalAvailAtk += atk;
    }
  }

  if (totalAvailAtk < remHp || followUpAttacks.length === 0) {
    return null;
  }

  // Spend cheapest attackers (1/1 Drones & 1/1 Clowns) first to complete the gang-up kill
  followUpAttacks.sort((a, b) => a.costRank - b.costRank);

  let curState = afterFirstHit;
  let extraHits = 0;
  const maxFollowUps = Math.min(4, followUpAttacks.length);

  for (let i = 0; i < maxFollowUps; i++) {
    const stillAlive = findBoardInstance(curState, targetInstanceId);
    if (!stillAlive || curState.stage === 'GAME_OVER') break;

    // Re-verify legality on updated curState
    const { actor: curActor, actions: curLegal } = getLegalActions(curState, cardCatalog);
    if (curActor !== actor) break;
    const matchingAct = curLegal.find(
      (a) =>
        a.type === 'DECLARE_ATTACK' &&
        a.attackerInstanceId === followUpAttacks[i].action.attackerInstanceId &&
        a.targetInstanceId === targetInstanceId
    );
    if (!matchingAct) continue;

    const sim = simulateAction(curState, matchingAct, actor, cardCatalog, rolloutOpts);
    if (!sim.ok) break;
    curState = sim.state;
    extraHits += 1;
  }

  if (extraHits === 0) return null;
  const killedTarget = curState.stage === 'GAME_OVER' || !findBoardInstance(curState, targetInstanceId);
  if (!killedTarget) return null;

  return evaluateState(curState, actor, genome, matchup) - extraHits * 0.04;
}

/**
 * Fast pre-rollout pruning of incidental dead LR0 self-conversion actions
 * (e.g. `Experiment: Chimera` unlocking `GHR01` / `SRR01` / `ARR01` across every
 * `D` / `G` / `R` phase in a 0-GH / 0-SR / 0-AR deck with zero Gene / MP / Cheer-Boo cards).
 * Preserves full LR0 rules whenever `playerWantsGeneHusks` / `playerWantsSorcererMp` /
 * `playerWantsArenaCrowds` is true (including 0-loyalty decks holding/controlling a card
 * that actually uses that mechanic).
 */
function pruneIncidentalDeadLr0Actions(
  st: MatchState,
  actPlayer: PlayerId,
  pool: MatchAction[]
): MatchAction[] {
  if (st.pendingPrompt || st.replyChain.active || st.stage !== 'ACTIVE' || pool.length <= 1) {
    return pool;
  }
  const p = st.players[actPlayer];
  const wantsGh = playerWantsGeneHusks(st, actPlayer);
  const wantsSr = playerWantsSorcererMp(st, actPlayer);
  const wantsAr = playerWantsArenaCrowds(st, actPlayer);

  // Own-turn Arena `EXHAUST_CROWD_MEMBER` spend gate (Fix 2):
  // Never tap Crowd Members on our own turn into End-evaporating pool Cheers/Boos when
  // `currentPool + allReadyCrowds` cannot reach ANY legal card/ability cost in hand/board this turn!
  const isOwnTurnGr =
    st.activePlayer === actPlayer && (st.phase === 'G' || st.phase === 'R' || st.phase === 'D');
  const hasOwnTurnCrowdTap =
    isOwnTurnGr && pool.some((a) => a.type === 'EXHAUST_CROWD_MEMBER');
  let rawHasAnyReachableArenaSpend = true;
  let hasHungryAbsorbForCrowds = false;
  if (hasOwnTurnCrowdTap) {
    if (st.phase === 'D') {
      rawHasAnyReachableArenaSpend = findDrawPhaseHeadlineCrowdBomb(st, actPlayer) !== null;
    } else {
      const controlledBoard = [...p.frontSlots, ...p.backSlots].filter(
        (b): b is NonNullable<typeof b> => b !== null && b.controller === actPlayer
      );
      const readyCrowdsNow = controlledBoard.filter(
        (b) => isCrowdMember(b) && !b.exhausted
      ).length;
      const hasCrowdScaler = controlledBoard.some(
        (b) =>
          !isBoardCardInactive(b) &&
          !b.effectsDisabled &&
          (b.card.effects ?? '').toLowerCase().includes('destroy all newly made cheers and boos')
      );
      const hasBoard8CReplay = controlledBoard.some(
        (b) =>
          !isBoardCardInactive(b) &&
          !b.effectsDisabled &&
          (b.card.effects ?? '').toLowerCase().includes('pay 8 cheers to replay this card') &&
          canReachArenaCostThisTurn(st, p, controlledBoard, readyCrowdsNow, 8, 0, 0)
      );
      const decl = getDeclaredFactionCount(p);
      const hasHandArenaReachable = p.hand.some((hc) => {
        if (hc.isMpCard || hc.faceState === 'VOID') return false;
        const c = parseCardCost(hc, decl);
        if (c.arenaCheers + c.arenaBoos + c.arenaEitherCheerOrBoo === 0) return false;
        return canReachArenaCostThisTurn(
          st,
          p,
          controlledBoard,
          readyCrowdsNow,
          c.arenaCheers,
          c.arenaBoos,
          c.arenaEitherCheerOrBoo
        );
      });
      rawHasAnyReachableArenaSpend = hasCrowdScaler || hasBoard8CReplay || hasHandArenaReachable;
      if (!rawHasAnyReachableArenaSpend) {
        const nonCrowdAbsorb = controlledBoard.reduce(
          (acc, b) =>
            acc + (!isBoardCardInactive(b) && !isCrowdMember(b) ? getAbsorbableUnitCountForInstance(b) : 0),
          0
        );
        hasHungryAbsorbForCrowds = p.hand.some(
          (hc) =>
            !hc.isMpCard &&
            hc.faceState !== 'VOID' &&
            parseCardCost(hc, decl).geneAbsorb > nonCrowdAbsorb
        );
      }
    }
  }

  const filtered = pool.filter((a) => {
    // Fix 3b: Reactive-only Repliable battle-damage fog (`Enshroud (Hand)`) — NEVER fire proactively
    // on our own turn (`st.activePlayer === actPlayer`); hold for opponent's Combat reply window!
    if (st.activePlayer === actPlayer && a.type === 'ACTIVATE_HAND_ABILITY') {
      const hc = p.hand[a.handIndex];
      if (hc && isHandBattleDamageFogCard(hc)) {
        return false;
      }
    }

    // Fix 2: Own-turn Arena `EXHAUST_CROWD_MEMBER` evaporation guard
    if (isOwnTurnGr && a.type === 'EXHAUST_CROWD_MEMBER') {
      if (!rawHasAnyReachableArenaSpend && !hasHungryAbsorbForCrowds) {
        return false;
      }
    }

    if (!wantsGh && a.type === 'ACTIVATE_FACTION_RULE') {
      if (a.ruleId === 'GENE_GR_HAND_TO_HUSK' || a.ruleId === 'GENE_GR_ABSORB_BOARD') {
        return false;
      }
    }
    if (!wantsSr) {
      if (
        a.type === 'CONVERT_HAND_CARD_TO_MP' ||
        a.type === 'CONVERT_BOARD_CARD_TO_MP' ||
        a.type === 'ATTACH_MP_BATCH'
      ) {
        return false;
      }
    }
    if (!wantsAr && a.type === 'ACTIVATE_FACTION_RULE') {
      if (
        a.ruleId === 'ARENA_D_SIDELINE' ||
        a.ruleId === 'ARENA_GR_BOOS_TO_CHEER' ||
        a.ruleId === 'ARENA_GR_CHEERS_TO_BOO'
      ) {
        return false;
      }
    }
    return true;
  });

  return filtered.length > 0 ? filtered : pool;
}

/**
 * Parameterized Hybrid AI (Stage 2 Bot Lab — 2-Ply Turn Sequencer + Gang-Up Combat + Win-Con Introspection):
 * Fast 0-ply action prioritizer (top-K beam) + real-engine `fastSim` rollout
 * with Selective 2-Ply Turn Sequencing, Multi-Attacker Combat Gang-Up Planning,
 * Exact Deck-Out Horizon Survival, Runtime 40-Card Win-Con Role Protection,
 * and universal state-hash anti-loop guard.
 */
export function createHybridBot(options: HybridBotOptions = {}): SimBot {
  const baseGenome = options.genome ?? GUIDELINE_GENOME;
  const name = options.name ?? 'hybrid';
  const beamWidth = options.beamWidth ?? baseGenome.search.beamWidth;
  const promptBeamWidth = options.promptBeamWidth ?? baseGenome.search.promptBeamWidth;
  const baseTurnSeqBeam = options.turnSeqBeam ?? baseGenome.search.turnSeqBeam ?? 3;
  const basePly2Beam = options.ply2Beam ?? baseGenome.search.ply2Beam ?? 2;

  const unstuck = createUnstuckGuard(64);

  return {
    name,
    chooseAction(state, legalActions, actor, rng, cardCatalog) {
      unstuck.syncMatch(state);

      if (legalActions.length === 1) {
        return legalActions[0];
      }

      const matchup = computeMatchupContext(state, actor);
      const genome = resolveEffectiveGenome(
        baseGenome,
        matchup.selfProfile.archetype,
        state.players[actor].deckName
      );
      if (genome.generation >= 1) {
        const ownCards = collectOwnDeckCards(state, actor);
        const gameplan = inferDeckGameplan(
          ownCards,
          state.players[actor].loyalty,
          state.players[actor].usesZal
        );
        matchup.selfGameplan = gameplan;
        if (state.stage === 'ACTIVE') {
          matchup.strategicPosture = computeStrategicPosture(state, actor, gameplan);
        }
      }
      const rolloutBaseOpts = {
        maxPromptSteps: options.maxPromptSteps ?? Math.max(genome.search.maxPromptSteps, 6),
        maxStackSteps: options.maxStackSteps ?? Math.max(genome.search.maxStackSteps, 12),
        macroPromptBeam: options.macroPromptBeam ?? genome.search.macroPromptBeam,
        genome,
      };

      // 1. Gameplan-driven 7-card Package Mulligan (Skill 1)
      if (state.stage === 'MULLIGAN') {
        if (genome.generation >= 1 && matchup.selfGameplan) {
          return choosePackageMulligan(
            state,
            legalActions,
            actor,
            rng,
            genome,
            matchup,
            matchup.selfGameplan
          );
        }
        return chooseMulliganAction(state, legalActions, actor, rng, genome, matchup);
      }

      // 2. Apply anti-loop filtering + prune incidental dead LR0 self-conversions
      // (e.g., `Experiment: Chimera` unlocking all 7 LR0 rules in non-GH / non-SR / non-AR decks)
      const candidatePool = pruneIncidentalDeadLr0Actions(
        state,
        actor,
        unstuck.filterLoopingActions(state, actor, legalActions)
      );
      if (candidatePool.length === 1) {
        unstuck.recordAction(state, actor, candidatePool[0]);
        return candidatePool[0];
      }

      const isPrompt = Boolean(state.pendingPrompt);
      const isReply = !isPrompt && state.replyChain.active;
      const isGsUse = !isPrompt && !isReply && state.stage === 'GS_USE';
      const activeBeam = isPrompt || isReply ? promptBeamWidth : beamWidth;

      // 3. Fast 0-ply pre-scoring & diverse top-K selection (with Skill 3 out-digging & Skill 4 sequencing)
      const desperation =
        !isPrompt && !isReply && !isGsUse && genome.generation >= 1
          ? detectDesperationAndScoreOuts(state, actor)
          : null;

      const scoredPool: ScoredCandidate[] = candidatePool.map((action) => {
        let pre = preScoreAction(state, actor, action, cardCatalog, genome, matchup);
        if (!isPrompt && !isReply && !isGsUse && matchup.selfGameplan) {
          pre += scoreWholeTurnSequencing(
            state,
            actor,
            action,
            genome,
            matchup.selfGameplan,
            matchup.selfWinPlan,
            cardCatalog
          );
          if (
            desperation?.isDesperate &&
            !desperation.handHasDirectAnswer &&
            desperation.liveOutsInDeck > 0 &&
            isDrawLootOrTutorAction(state, actor, action, cardCatalog)
          ) {
            pre += 36 + Math.round(desperation.deckOutDrawProbability * 18);
          }
        }
        return {
          action,
          preScore: pre,
          unstuckPenalty: unstuck.getActionPenalty(state, actor, action),
          tieBreak: (rng() - 0.5) * 0.005,
        };
      });

      // Fair hidden-information prompt rule: when choosing among opponent `HAND_INDEX` candidates
      // (e.g., `Acquire` or `Zal Merchant`), NEVER simulate-peek hidden opponent hand cards via rollout;
      // choose strictly from public-information `preScorePromptAction` (`revealedInHand` / `isMpCard` / own hand)!
      if (
        isPrompt &&
        state.pendingPrompt?.kind === 'CHOOSE_TARGETS' &&
        state.pendingPrompt.candidates.some(
          (c) => c.ref.kind === 'HAND_INDEX' && c.ref.owner !== actor
        )
      ) {
        const fairSorted = [...scoredPool].sort(
          (a, b) =>
            b.preScore + b.unstuckPenalty + b.tieBreak - (a.preScore + a.unstuckPenalty + a.tieBreak)
        );
        unstuck.recordAction(state, actor, fairSorted[0].action);
        return fairSorted[0].action;
      }

      const topK = selectTopKCandidates(scoredPool, activeBeam);

      // 4. Real-engine 1-ply rollout evaluation
      const baselineScore = evaluateState(state, actor, genome, matchup);
      const baselineFp = !isPrompt && !isReply ? computeBoardFingerprint(state) : '';
      const baselineHandLen = state.players[actor].hand.length;
      const preReadyFrontAtk =
        !isPrompt && !isReply && state.phase === 'G' && state.activePlayer === actor
          ? getReadyFrontAtkSum(state, actor)
          : 0;
      const hasNonCancelPromptOption =
        isPrompt &&
        candidatePool.some((a) => a.type !== 'CANCEL_COST_PROMPT' && a.type !== 'CANCEL_PROMPT');

      const rolloutOpts = { ...rolloutBaseOpts, matchup };
      const underReplyThreat =
        isReply &&
        (matchup.posture === 'SLOW_VS_FAST' ||
          state.players[actor].life <= matchup.dangerHpThreshold);
      const replyPassBias =
        genome.weights.replyGreedWeight > 0
          ? underReplyThreat
            ? -0.15
            : 0.15 + 0.55 * genome.weights.replyGreedWeight
          : 0.15;

      let bestAction = topK[0].action;
      let bestScore = -Infinity;

      interface Ply1EvalBranch {
        cand: ScoredCandidate;
        rolloutState: MatchState | null;
        rawStateScore: number;
        evalScore: number;
        isSetupEnabler: boolean;
        isNoOp: boolean;
      }

      const scoreRolloutTransition = (
        fromState: MatchState,
        act: MatchAction,
        toState: MatchState,
        fromFp: string,
        fromHandLen: number,
        fromReadyFrontAtk: number
      ): number => {
        let s = evaluateState(toState, actor, genome, matchup);

        // Skills 3, 4, & 5 rollout transition layer (Desperation Out-Digging, Whole-Turn Sequencing,
        // Multi-Turn Holds, & Self-Damage Lethal Guard)
        if (!isPrompt && !isReply && !isGsUse && matchup.selfGameplan) {
          s += scoreWholeTurnRolloutDelta(
            fromState,
            act,
            toState,
            actor,
            genome,
            matchup.selfGameplan,
            matchup.selfWinPlan
          );
          if (matchup.strategicPosture) {
            s += evaluateMultiTurnRolloutDelta(
              fromState,
              act,
              toState,
              actor,
              matchup.selfGameplan,
              matchup.strategicPosture
            );
          }
          if (
            desperation?.isDesperate &&
            !desperation.handHasDirectAnswer &&
            desperation.liveOutsInDeck > 0 &&
            isDrawLootOrTutorAction(fromState, actor, act, cardCatalog)
          ) {
            s += 9.5 + desperation.deckOutDrawProbability * 12.0;
          }
        }

        // Reanimators self-reshuffle wipe guard: discourage gratuitous voluntary actions
        // that wipe a stacked Reanimator Discard (>= 8) back into the Deck without paralyzing draw/win lines.
        if (
          genome.weights.reanimatorsReshuffleRiskPenalty > 0 &&
          toState.stage !== 'GAME_OVER'
        ) {
          const prevP = fromState.players[actor];
          const nextP = toState.players[actor];
          if (
            prevP.discard.length >= 8 &&
            prevP.deck.length <= 2 &&
            nextP.deck.length >= prevP.deck.length + 5 &&
            nextP.discard.length <= prevP.discard.length - 6
          ) {
            s -= genome.weights.reanimatorsReshuffleRiskPenalty * 0.45;
          }
        }

        // Main-turn guards (phase skip & true no-op detection)
        if (!isPrompt && !isReply && !isGsUse && toState.stage !== 'GAME_OVER') {
          if (
            fromState.phase === 'G' &&
            toState.phase === 'R' &&
            fromReadyFrontAtk > 0
          ) {
            // Penalize accidentally skipping our own Combat phase when we have ready attackers
            s -= fromReadyFrontAtk * 3.5;
          }
          if (
            toState.phase === fromState.phase &&
            toState.activePlayer === fromState.activePlayer &&
            toState.players[actor].hand.length === fromHandLen &&
            computeBoardFingerprint(toState) === fromFp
          ) {
            s -= 2.0;
          }
          // Purity discipline in rollout: never throw away a real declared-faction L2+ card (e.g. Keep while ramping LV1..3!)
          // as a blank 1/1 Purity token unless it prevents immediate lethal or wins on the spot.
          if (act.type === 'PLAY_FROM_HAND' && act.asPurityToken) {
            const playedHandCard = fromState.players[actor].hand[act.handIndex];
            if (playedHandCard && playedHandCard.faceState !== 'VOID') {
              const cardFace =
                act.playFutureSide &&
                playedHandCard.linkedCardId &&
                cardCatalog?.has(playedHandCard.linkedCardId)
                  ? cardCatalog.get(playedHandCard.linkedCardId)!
                  : playedHandCard;
              const reqLoyalty = cardFace.l0Override ? 0 : (cardFace.loyaltyLevel ?? 0);
              const canCastInDeck =
                cardFace.faction === 'Zal' ||
                reqLoyalty === 0 ||
                hasFactionAccess(fromState.players[actor], cardFace.faction, reqLoyalty, undefined, fromState);
              if (canCastInDeck) {
                s -= 14.0;
              }
            }
          }

          // 1. Gene Hunters Husk conversion discipline in rollout:
          //    never fire `GENE_GR_HAND_TO_HUSK` when no open board slot / reachable consumer exists this turn,
          //    and never convert our ONLY playable card in hand on a 1-card topdeck!
          if (act.type === 'ACTIVATE_FACTION_RULE' && act.ruleId === 'GENE_GR_HAND_TO_HUSK') {
            const huskNeed = evaluateGeneHandToHuskNeed(fromState, actor, genome);
            if (!huskNeed.canUse) {
              s -= 12.5;
            }
            const fromP = fromState.players[actor];
            const realHand = fromP.hand.filter((c) => !c.isMpCard && c.faceState !== 'HUSK').length;
            if (realHand <= 1 && getHandMpCardsCount(fromP) === 0) {
              const fromBoard = [...fromP.frontSlots, ...fromP.backSlots].filter(
                (b): b is NonNullable<typeof b> => b !== null && b.controller === actor
              );
              const hasStarvingAutoGene = fromBoard.some((b) => {
                if (areInstanceGeneEffectsSuppressed(b)) return false;
                const st = analyzeAbsorbedGeneStack(b);
                return st.mandatoryAutoConsumeCount > 0 && st.safeFuelBuffer === 0;
              });
              const ownBlockers = countActiveFrontBlockersForPlayer(fromState, actor);
              const oppId = otherPlayer(actor);
              const oppFrontAtk = computeOpponentBoardAttackStats(fromState, oppId).totalAtk;
              const needsEmergencyLethalChump = ownBlockers === 0 && oppFrontAtk >= fromP.life;
              if (!hasStarvingAutoGene && !needsEmergencyLethalChump) {
                s -= 9.5;
              }
            }
          }

          // 2. Sorcerers SRR01 sub-threshold anti-brick & entry-load alignment guard in rollout:
          //    - never trap `1..(K-1)` unpayable MP onto a fixed `Drain K >= 2` card!
          //    - when playing a Drain card that we can cleanly full-load on entry without breaking Sorcerers L3's
          //      3-MP floor, load it on entry rather than leaving it unloaded at 0 MP!
          if (act.type === 'PLAY_FROM_HAND' || act.type === 'ATTACH_MP_BATCH') {
            const fromP = fromState.players[actor];
            const oppId = otherPlayer(actor);
            const oppHasBldg = [
              ...fromState.players[oppId].frontSlots,
              ...fromState.players[oppId].backSlots,
            ].some((b) => b !== null && isBuildingCard(b.card));
            let targetCard: CardDefinition | undefined;
            let attLen = 0;
            let isTransformed = false;
            if (act.type === 'PLAY_FROM_HAND') {
              const raw = fromP.hand[act.handIndex];
              targetCard =
                act.playFutureSide && raw?.linkedCardId && cardCatalog?.has(raw.linkedCardId)
                  ? cardCatalog.get(raw.linkedCardId)!
                  : raw;
              attLen = act.attachMpHandIndices?.length ?? 0;
            } else {
              const fInst = findBoardInstance(fromState, act.targetInstanceId)?.instance;
              targetCard = fInst?.card;
              isTransformed = Boolean(fInst?.mimicOriginalCard);
              attLen = act.handIndices.length;
            }
            if (act.type === 'ATTACH_MP_BATCH') {
              const fInst = findBoardInstance(fromState, act.targetInstanceId)?.instance;
              if (
                fInst &&
                fInst.exhausted &&
                targetCard &&
                !analyzeSorcererMpNeeds(targetCard).scalesWithMp &&
                !targetCard.effects.toLowerCase().includes('(use)')
              ) {
                const handMpNow = getHandMpCardsCount(fromP);
                const safeBatNow = Math.max(0, getManaBatteryReserveHp(fromP) - 1);
                const faceupNow = fromP.hand.length - handMpNow;
                if (
                  hasFactionAccess(fromP, 'Sorcerers', 3, undefined, fromState) &&
                  handMpNow + safeBatNow >= 3 &&
                  handMpNow + safeBatNow - attLen < 3 &&
                  faceupNow === 0 &&
                  fromP.deck.length >= 2
                ) {
                  s -= 14.0;
                }
              }
            }
            if (targetCard && attLen > 0) {
              const needs = analyzeSorcererMpNeeds(targetCard, {
                isTransformedMimic: isTransformed,
                opponentHasBuilding: oppHasBldg,
              });
              const minOk = needs.fixedMinDrain >= 2 ? needs.fixedMinDrain : 1;
              if (needs.desired === 0) {
                s -= attLen * 6.0;
              } else if (needs.fixedMinDrain >= 2 && attLen < minOk) {
                s -= 14.0;
              }
            } else if (
              targetCard &&
              attLen === 0 &&
              act.type === 'PLAY_FROM_HAND' &&
              !act.useAlternateCost &&
              !act.asPurityToken &&
              cardHasFaction(targetCard, 'Sorcerers') &&
              hasFactionAccess(fromP, 'Sorcerers', 0, undefined, fromState)
            ) {
              const needs = analyzeSorcererMpNeeds(targetCard, {
                opponentHasBuilding: oppHasBldg,
              });
              if (needs.desired > 0 && !needs.isUntransformedCopySpell) {
                const handMpNow = getHandMpCardsCount(fromP);
                const discMpNow = fromP.discard.filter((c) => c.isMpCard).length;
                const safeBatNow = Math.max(0, getManaBatteryReserveHp(fromP) - 1);
                const playMpCost = getEffectivePlayCost(fromState, fromP, targetCard).sorcererMp;
                const availAttachMp = Math.max(0, handMpNow - playMpCost);
                const hasSorcL1 = hasFactionAccess(fromP, 'Sorcerers', 1, undefined, fromState);
                const isSorcL3 = hasFactionAccess(fromP, 'Sorcerers', 3, undefined, fromState);
                const remFaceup = fromP.hand.filter(
                  (c, idx) => idx !== act.handIndex && !c.isMpCard
                ).length;
                const recAfterFullAttach =
                  (hasSorcL1 ? handMpNow + discMpNow : handMpNow - playMpCost) +
                  safeBatNow -
                  needs.desired;
                const breaksSorcL3Floor =
                  isSorcL3 &&
                  remFaceup === 0 &&
                  recAfterFullAttach < 3 &&
                  fromP.deck.length > 0 &&
                  !targetCard.effects.toLowerCase().includes('draw ') &&
                  !(isOblivionToHandRetrieveSpell(targetCard) && fromP.oblivion.length > 0);
                if (
                  availAttachMp >= needs.desired &&
                  !breaksSorcL3Floor &&
                  safeBatNow < needs.desired
                ) {
                  s -= 7.5;
                }
              }
            }
          }

          // 3. Gene Hunters primary-engine, active Gene-host, & Ultimate Lifeform board-wipe guard in rollout:
          //    never cannibalize live standalone engines (Gene Converter, Roaming Researcher, Queen Beever,
          //    Consumption Cube, Deconstructor, Collector) OR healthy tucked Slimalgae hosts — including via
          //    destructive `"absorb all"` board-wipe scoops!
          if (act.type === 'PLAY_FROM_HAND') {
            const raw = fromState.players[actor].hand[act.handIndex];
            const playedFace =
              act.playFutureSide && raw?.linkedCardId && cardCatalog?.has(raw.linkedCardId)
                ? cardCatalog.get(raw.linkedCardId)!
                : raw;
            const isBoardScoopFinisher = Boolean(
              playedFace?.effects.toLowerCase().includes('absorb all')
            );
            const isArenaCrowdRefillFinisher = Boolean(
              playedFace && isArenaSelfWipeCrowdRefillFinisher(playedFace)
            );
            const countLiveProtectedEngines = (st: MatchState): number => {
              let cnt = 0;
              for (const pid of ['P1', 'P2'] as PlayerId[]) {
                for (const b of [...st.players[pid].frontSlots, ...st.players[pid].backSlots]) {
                  if (!b || b.controller !== actor || isBoardCardInactive(b)) continue;
                  if (isPrimaryOnFieldEngine(b.card, genome)) {
                    cnt += 1;
                  } else if (
                    !areInstanceGeneEffectsSuppressed(b) &&
                    !isGeneHostVulnerable(b) &&
                    analyzeAbsorbedGeneStack(b).activeGeneCount > 0 &&
                    !analyzeAbsorbedGeneStack(b).hasFrontSelfHuskGene
                  ) {
                    cnt += 1;
                  }
                }
              }
              return cnt;
            };
            const enteredAsPrimary = Boolean(
              playedFace && isPrimaryOnFieldEngine(playedFace, genome)
            );
            const beforeEngines = countLiveProtectedEngines(fromState);
            const afterEngines = countLiveProtectedEngines(toState) - (enteredAsPrimary ? 1 : 0);
            if (afterEngines < beforeEngines && !isArenaCrowdRefillFinisher) {
              s -= (beforeEngines - afterEngines) * 14.0;
            }

            // Arena Self-Wipe Guard, Regroup Pool-Evaporation Refund & 12B/8C Bomb Reservation:
            const blockedSelfFieldWipe = Boolean(
              playedFace &&
                !act.asPurityToken &&
                isSelfFieldWipeOnPlayCard(playedFace) &&
                shouldBlockHandSelfFieldWipe(fromState, actor, playedFace)
            );
            if (
              !blockedSelfFieldWipe &&
              !act.asPurityToken &&
              fromState.phase === 'R' &&
              fromState.activePlayer === actor &&
              (fromState.players[actor].extraCombatPhasesQueued ?? 0) === 0
            ) {
              // Any Cheers/Boos spent on a real `PLAY_FROM_HAND` in Regroup (`R`) would otherwise
              // evaporate to 0 at End phase (`E`), so refund their evaporating pool evaluation weight
              // strictly on `PLAY_FROM_HAND` (never on stalling Crowd-tap / conversion actions!).
              const fromP = fromState.players[actor];
              const toP = toState.players[actor];
              const spentPool =
                Math.max(0, fromP.resources.arenaCheers - toP.resources.arenaCheers) +
                Math.max(0, fromP.resources.arenaBoos - toP.resources.arenaBoos);
              if (spentPool > 0) {
                s += spentPool * 2.15 * genome.weights.arenaWeight;
              }
            }
            if (blockedSelfFieldWipe) {
              s -= 35.0;
            } else if (isArenaCrowdRefillFinisher) {
              const toP = toState.players[actor];
              const finisherReadyInFront = toP.frontSlots.some(
                (b) =>
                  b !== null &&
                  !b.exhausted &&
                  !isBoardCardInactive(b) &&
                  isArenaSelfWipeCrowdRefillFinisher(b.card)
              );
              const attackLocked =
                toP.cannotAttackUntilStartOf !== null || toP.kingdomSkippedBattleAndDraw;
              s += fromState.phase === 'G' && finisherReadyInFront && !attackLocked ? 14.0 : 8.5;
            } else if (
              playedFace &&
              !act.asPurityToken &&
              hasFactionAccess(fromState.players[actor], 'Arena', 0, undefined, fromState)
            ) {
              const fromP = fromState.players[actor];
              const declared = getDeclaredFactionCount(fromP);
              const pCost = parseCardCost(playedFace, declared);
              const totalArenaReq =
                pCost.arenaCheers + pCost.arenaBoos + pCost.arenaEitherCheerOrBoo;
              if (totalArenaReq > 0 && totalArenaReq < 8) {
                const dangerHp = matchup?.dangerHpThreshold ?? 4;
                const spendFrom = hasSpendableArenaTargetThisTurn(
                  fromState,
                  actor,
                  undefined,
                  dangerHp
                );
                if (spendFrom.hasLiveHighBooBombNow || spendFrom.hasLiveHighCheerBombNow) {
                  const spendTo = hasSpendableArenaTargetThisTurn(
                    toState,
                    actor,
                    undefined,
                    dangerHp
                  );
                  if (
                    (spendFrom.hasLiveHighBooBombNow && !spendTo.hasLiveHighBooBombNow) ||
                    (spendFrom.hasLiveHighCheerBombNow && !spendTo.hasLiveHighCheerBombNow)
                  ) {
                    s -= 14.5;
                  }
                }
              }
            }

            // Protect unexhausted/needed Arena Crowd Members from being cannibalized for Gene `A#` play costs!
            if (
              playedFace &&
              !act.asPurityToken &&
              playerWantsArenaCrowds(fromState, actor) &&
              parseCardCost(playedFace, getDeclaredFactionCount(fromState.players[actor])).geneAbsorb > 0
            ) {
              const fromP = fromState.players[actor];
              const toP = toState.players[actor];
              const readyCrowdsBefore = fromP.backSlots.filter(
                (b) => b !== null && isCrowdMember(b) && !b.exhausted
              ).length;
              const readyCrowdsAfter = toP.backSlots.filter(
                (b) => b !== null && isCrowdMember(b) && !b.exhausted
              ).length;
              const totalCrowdsBefore = fromP.backSlots.filter((b) => isCrowdMember(b)).length;
              const totalCrowdsAfter = toP.backSlots.filter((b) => isCrowdMember(b)).length;
              if (readyCrowdsAfter < readyCrowdsBefore) {
                s -= (readyCrowdsBefore - readyCrowdsAfter) * 13.5;
              } else if (totalCrowdsAfter < totalCrowdsBefore && totalCrowdsBefore <= 5) {
                s -= (totalCrowdsBefore - totalCrowdsAfter) * 6.5;
              }
            }

            // Enshroud board-cast & OB1 draw-spell cannibalization & Zal tactical guards in rollout:
            if (playedFace && !act.asPurityToken) {
              const fromP = fromState.players[actor];
              const toP = toState.players[actor];
              const oppId = otherPlayer(actor);
              const fromOpp = fromState.players[oppId];

              if (hasReadyFreeCostDiscountBeforePlay(fromState, actor, playedFace, act.handIndex)) {
                s -= 7.5;
              }
              const fromHasSoloStage = [...fromP.frontSlots, ...fromP.backSlots].some(
                (b) =>
                  b !== null &&
                  b.controller === actor &&
                  !isBoardCardInactive(b) &&
                  !b.effectsDisabled &&
                  isArenaSoloStageMinion(b.card)
              );
              if (fromHasSoloStage && isMinionCard(playedFace)) {
                s -= estimateMultiResourceCost(playedFace, getDeclaredFactionCount(fromP)) > 0 ? 22.0 : 8.5;
              }
              if (isArenaSoloStageMinion(playedFace)) {
                const liveFront = fromP.frontSlots.filter(
                  (b): b is NonNullable<typeof b> => b !== null && !isBoardCardInactive(b)
                );
                const maxFrontAtk = liveFront.reduce(
                  (mx, b) => Math.max(mx, getEffectiveBoardAtk(fromState, actor, b) ?? 0),
                  0
                );
                const sumFrontAtk = liveFront.reduce(
                  (sum, b) => sum + (getEffectiveBoardAtk(fromState, actor, b) ?? 0),
                  0
                );
                if (maxFrontAtk >= 4 || (liveFront.length >= 2 && sumFrontAtk >= 5)) {
                  s -= 16.0;
                }
              }
              if (isBattleKillerOnlyBuffCard(playedFace)) {
                const hasFriendlyKiller = fromP.destroyedInBattleInstanceIdsThisTurn.some((id) =>
                  [...fromP.frontSlots, ...fromP.backSlots].some(
                    (b) =>
                      b !== null &&
                      b.controller === actor &&
                      b.instanceId === id &&
                      !isBoardCardInactive(b)
                  )
                );
                if (!hasFriendlyKiller) {
                  s -= 30.0;
                }
              }
              if (
                isBattleBlockingCombatFogCard(playedFace) &&
                fromState.activePlayer === actor &&
                getReadyFrontAtkSum(fromState, actor) > 0
              ) {
                s -= 22.0;
              }
              if (isArenaExtraCombatSpell(playedFace) && fromState.phase !== 'R') {
                s -= 14.0;
              }
              if (playedFace.effects.toLowerCase().includes('put a non-zal card on an opponent')) {
                const oppNonZalCount = [...fromOpp.frontSlots, ...fromOpp.backSlots].filter(
                  (b) =>
                    b !== null &&
                    !cardHasFaction(b.card, 'Zal') &&
                    !getEffectiveHooksForInstance(b).some((h) => h.immuneToAllCardEffects)
                ).length;
                const needEmergencyBlocker =
                  countActiveFrontBlockersForPlayer(fromState, actor) === 0 &&
                  computeOpponentBoardAttackStats(fromState, oppId).totalAtk >= fromP.life;
                if (oppNonZalCount === 0 && !needEmergencyBlocker) {
                  s -= 9.5;
                }
              }
              if (isZalChimeraCard(playedFace)) {
                const xNow = computeExpectedChimeraStatX(fromState, actor);
                const existingChimera = [...fromP.frontSlots, ...fromP.backSlots].find(
                  (b) =>
                    b !== null &&
                    b.controller === actor &&
                    !isBoardCardInactive(b) &&
                    isZalChimeraCard(b.card)
                );
                if (existingChimera) {
                  const curAtk = existingChimera.currentAtk ?? 1;
                  const dying =
                    (getEffectiveBoardHp(existingChimera) ?? 1) <= 1 ||
                    (existingChimera.currentDur ?? 1) <= 1;
                  if (!dying && xNow < curAtk + 2) {
                    s -= 22.0;
                  }
                } else if (
                  hasAffordableDistinctAllyBeforeChimera(fromState, actor, act.handIndex, cardCatalog)
                ) {
                  s -= xNow <= 1 ? 26.0 : 19.0;
                }
              }
              if (
                isZalArenaCard(playedFace) &&
                Boolean(getCardScript(playedFace)?.hooks?.blocksOwnNaturalAttacks)
              ) {
                const ownAtkUnits = [...fromP.frontSlots, ...fromP.backSlots].filter(
                  (b): b is NonNullable<typeof b> =>
                    b !== null &&
                    !isBoardCardInactive(b) &&
                    (getEffectiveBoardAtk(fromState, actor, b) ?? 0) >= 1
                );
                const ownNatAtk = ownAtkUnits.reduce(
                  (sum, b) => sum + (getEffectiveBoardAtk(fromState, actor, b) ?? 0),
                  0
                );
                const oppNatAtk = computeOpponentBoardAttackStats(fromState, oppId).totalAtk;
                if (ownAtkUnits.length >= 2 && ownNatAtk > oppNatAtk && ownNatAtk >= 3) {
                  s -= 15.0;
                }
              }
              if (isZalSubjugateCard(playedFace) && fromOpp.extraDiscardCostUntilStartOf !== null) {
                s -= 15.0;
              }
              if (isZalStallCard(playedFace)) {
                const oppNatAtk = computeOpponentBoardAttackStats(fromState, oppId).totalAtk;
                const sorcL3Convert =
                  hasFactionAccess(fromP, 'Sorcerers', 3, undefined, fromState) &&
                  fromP.hand.length >= 5;
                if (
                  fromOpp.cannotAttackTargetPlayerUntilStartOf !== null ||
                  (((fromState.turnNumber === 1 && oppNatAtk === 0) || oppNatAtk < 2) &&
                    !sorcL3Convert)
                ) {
                  s -= 16.5;
                }
              }
              if (isHandBattleDamageFogCard(playedFace)) {
                const attNow = act.attachMpHandIndices?.length ?? 0;
                const safeBat = Math.max(0, getManaBatteryReserveHp(fromP) - 1);
                if (fromState.phase !== 'G' || attNow + safeBat < 2) {
                  s -= 16.5;
                }
              }
              if (toP.oblivion.length > fromP.oblivion.length) {
                const newlyOb = toP.oblivion.slice(0, toP.oblivion.length - fromP.oblivion.length);
                for (const obCard of newlyOb) {
                  if (obCard.isMpCard) continue;
                  const obBaseId = (obCard.originalFace ?? obCard).id;
                  const remCopies = toP.hand.filter(
                    (hc) => !hc.isMpCard && (hc.originalFace ?? hc).id === obBaseId
                  ).length;
                  const obEff = (obCard.effects ?? '').toLowerCase();
                  if (
                    remCopies === 0 &&
                    (isOneShotSelfObliterateDrawSpell(obCard) ||
                      isBoardDrainDrawTwoSpell(obCard) ||
                      obEff.includes('draw 2') ||
                      isPrimaryOnFieldEngine(obCard, genome))
                  ) {
                    s -= 16.0;
                  }
                }
                if (hasFactionAccess(toP, 'Sorcerers', 3, undefined, toState)) {
                  const remFaceup = toP.hand.filter((hc) => !hc.isMpCard).length;
                  const recMp =
                    getHandMpCardsCount(toP) +
                    toP.discard.filter((hc) => hc.isMpCard).length +
                    Math.max(0, getManaBatteryReserveHp(toP) - 1);
                  const playedDraws =
                    isOneShotSelfObliterateDrawSpell(playedFace) ||
                    playedFace.effects.toLowerCase().includes('draw ');
                  if (remFaceup === 0 && recMp < 3 && !playedDraws && toP.deck.length > 0) {
                    s -= 15.0;
                  }
                }
              }
            }

            if (isBoardScoopFinisher) {
              const fromP = fromState.players[actor];
              const ownBefore = [...fromP.frontSlots, ...fromP.backSlots].filter(
                (b): b is NonNullable<typeof b> => b !== null && b.controller === actor
              );
              let wipedRealUnits = 0;
              let collapsedTotal = 0;
              for (const b of ownBefore) {
                collapsedTotal += 1 + b.absorbedCards.length;
                const isFodder =
                  b.card.faceState === 'HUSK' ||
                  b.card.faceState === 'DRONE' ||
                  isExpendableEmptyStarterUnit(b) ||
                  (b.currentDur !== null && b.currentDur <= 1);
                if (!isFodder) wipedRealUnits += 1;
              }
              if (wipedRealUnits >= 2) {
                s -= wipedRealUnits * 8.5;
              }
              const huskPlanFrom = computeGeneStarterHuskTarget(fromState, actor, ownBefore);
              if (huskPlanFrom.wantedStarters >= 2 && collapsedTotal <= 2) {
                s -= 11.5;
              }
              const oppId = otherPlayer(actor);
              const oppPState = fromState.players[oppId];
              const oppMayHoldCounter =
                oppPState.hand.length >= 1 &&
                (getHandMpCardsCount(oppPState) >= 2 ||
                  oppPState.resources.arenaBoos +
                    oppPState.backSlots.filter((c) => c !== null && isCrowdMember(c) && !c.exhausted).length >=
                    2 ||
                  hasFactionAccess(oppPState, 'Chronites', 1, undefined, fromState));
              if (collapsedTotal >= 5 && oppMayHoldCounter) {
                s -= 14.0;
              }
            }
          }

          // 4. Own-field scoop & voluntary own-field Bury (Immortal Mausoleum R Use) guards in rollout:
          if (act.type === 'ACTIVATE_BOARD_ABILITY') {
            const abilInst = findBoardInstance(fromState, act.instanceId)?.instance;
            const abilEff = (abilInst?.card.effects ?? '').toLowerCase();
            if (
              abilInst &&
              abilEff.includes('attach') &&
              abilEff.includes('up to') &&
              abilEff.includes('field')
            ) {
              const fromP = fromState.players[actor];
              const otherOwn = [...fromP.frontSlots, ...fromP.backSlots].filter(
                (b) => b !== null && b.instanceId !== abilInst.instanceId && b.controller === actor
              );
              const hasCheapFodder = otherOwn.some(
                (b) =>
                  b!.card.faceState === 'HUSK' ||
                  b!.card.faceState === 'DRONE' ||
                  b!.attachedMp.length > Math.max(1, getDesiredSorcererAttachCount(b!.card))
              );
              if (!hasCheapFodder || abilInst.attachedMp.length >= 2) {
                s -= 12.0;
              }
            }
            if (abilInst && abilEff.includes('bury 1 from your field')) {
              const fromP = fromState.players[actor];
              const oppId = otherPlayer(actor);
              const frontBefore = countActiveFrontBlockersForPlayer(fromState, actor);
              const frontAfter = countActiveFrontBlockersForPlayer(toState, actor);
              const { totalAtk: oppTotalAtk, attackerCount: oppAttackerCount } =
                computeOpponentBoardAttackStats(fromState, oppId);
              if (oppTotalAtk > 0 && frontAfter < frontBefore && fromP.life > 1) {
                if (frontBefore <= 1) {
                  s -= 16.5;
                } else if (frontBefore === 2 && (oppTotalAtk >= 3 || oppAttackerCount >= 2)) {
                  s -= 12.0;
                }
              }
              const drewFromLiving = toState.players[actor].hand.length > fromHandLen;
              if (!drewFromLiving && fromP.life > 4) {
                const countExpendableTokens = (st: MatchState): number =>
                  [...st.players[actor].frontSlots, ...st.players[actor].backSlots].filter(
                    (b) =>
                      b !== null &&
                      b.controller === actor &&
                      (b.card.faceState === 'HUSK' ||
                        b.card.faceState === 'DRONE' ||
                        (b.currentDur !== null && b.currentDur <= 1))
                  ).length;
                if (countExpendableTokens(toState) >= countExpendableTokens(fromState)) {
                  // Buried a real non-token board unit with 0 card draw just for +1 HP above 4 life!
                  s -= 10.5;
                }
              }
            }
            if (abilInst && isOneShotCostDiscountTokenSpell(abilInst.card)) {
              if (!hasBenefitingHandFollowUpForDiscount(fromState, actor, 'GEN_TOKEN')) {
                s -= 10.5;
              }
            }
            if (abilInst) {
              const abilScript = getCardScript(abilInst.card);
              const matchedAb = abilScript?.abilities?.find((ab) => ab.abilityId === act.abilityId);
              const payOp = matchedAb?.ops.find((o) => o.op === 'GRANT_PAY');
              if (
                payOp &&
                payOp.op === 'GRANT_PAY' &&
                !hasBenefitingHandFollowUpForDiscount(
                  fromState,
                  actor,
                  'PAY',
                  payOp.filter,
                  payOp.amount
                )
              ) {
                s -= 10.5;
              }
            }
            const effAbilCard = abilInst
              ? (abilInst.copiedEffectCard ?? abilInst.card)
              : undefined;
            if (abilInst && effAbilCard && isZalArenaCard(effAbilCard)) {
              if (findBestZalArenaDuelScore(fromState, actor, abilInst.instanceId, genome) < 30) {
                s -= 16.0;
              } else if (
                fromState.phase === 'C' &&
                (getReadyFrontAtkSum(fromState, actor) >= 2 ||
                  (hasFactionAccess(fromState.players[actor], 'Chronites', 2, undefined, fromState) &&
                    fromState.players[actor].backSlots.some(
                      (b) =>
                        b !== null &&
                        !b.exhausted &&
                        !isBoardCardInactive(b) &&
                        (getEffectiveBoardAtk(fromState, actor, b) ?? 0) >= 2
                    )))
              ) {
                // Swing natural >=2 ATK attackers first, THEN unexhaust them with Zal Arena!
                s -= 6.5;
              }
            }
            if (abilInst && effAbilCard && isZalMonumentCard(effAbilCard) && fromState.phase === 'G') {
              const preG = preScoreAction(fromState, actor, act, cardCatalog, genome, matchup);
              if (preG < 0) {
                s -= 15.0;
              }
            }
            if (abilInst && effAbilCard && isZalAcquireCard(effAbilCard) && fromState.phase === 'D') {
              const fromP = fromState.players[actor];
              const oppPFrom = fromState.players[otherPlayer(actor)];
              const unplayableStolen = fromP.hand.filter((c) =>
                isUnplayableOffFactionCard(fromState, fromP, c)
              ).length;
              const voidNoPurity =
                fromP.hand.some((c) => c.faceState === 'VOID') &&
                ![...fromP.frontSlots, ...fromP.backSlots].some((b) =>
                  isActivePurityTokenGranter(b)
                );
              const oppHasRevealedBomb = oppPFrom.hand.some(
                (c) =>
                  c.revealedInHand &&
                  !c.isMpCard &&
                  ((c.loyaltyLevel ?? 0) >= 2 || c.faction === 'Zal')
              );
              if (unplayableStolen >= 1 || voidNoPurity) {
                s += 3.5;
              } else if (oppHasRevealedBomb && fromP.hand.length >= 2) {
                s += 3.0;
              } else if (fromP.hand.length < 2) {
                s -= 14.0;
              }
            }
            if (abilInst && effAbilCard && isZalOutlawCard(effAbilCard) && fromState.phase === 'R') {
              const fromP = fromState.players[actor];
              const oppPFrom = fromState.players[otherPlayer(actor)];
              const named = abilInst.customStringFlags?.outlawFaction as
                | NonZalFactionId
                | undefined;
              const unplayableStolen = fromP.hand.filter((c) =>
                isUnplayableOffFactionCard(fromState, fromP, c)
              ).length;
              const canPitchForOutlaw =
                unplayableStolen >= 1 ||
                fromP.hand.length >= 2 ||
                (fromP.hand.length === 1 &&
                  !isProtectedUniqueZalControlOrEngineInHand(fromP.hand[0], fromP.hand));
              if (
                !named ||
                named === 'Kingdom' ||
                named === 'Chronites' ||
                (oppPFrom.loyalty[named] ?? 0) < 3 ||
                (fromP.loyalty[named] ?? 0) >= 3 ||
                !canPitchForOutlaw
              ) {
                s -= 15.0;
              }
            }
            if (abilInst && effAbilCard && isZalManipulateCard(effAbilCard) && fromState.phase === 'E') {
              const script = getCardScript(effAbilCard);
              const matchedAb = script?.abilities?.find((ab) => ab.abilityId === act.abilityId);
              const isGainMode = Boolean(matchedAb?.label.toLowerCase().includes('gain'));
              const bestGain = computeBestManipulateGainScore(fromState, actor, abilInst);
              const bestForce = computeBestManipulateForceScore(fromState, actor, abilInst);
              if (isGainMode) {
                if (bestGain < 38) {
                  s -= 14.0;
                } else {
                  s += Math.max(-6, Math.min(6, (bestGain - Math.max(38, bestForce)) * 0.14));
                }
              } else {
                if (bestForce < 38) {
                  s -= 14.0;
                } else {
                  s += Math.max(-6, Math.min(6, (bestForce - Math.max(38, bestGain)) * 0.14));
                }
              }
            }
            if (abilInst && effAbilCard && isZalTeleporterCard(effAbilCard) && fromState.phase === 'E') {
              if (findBestZalTeleporterScore(fromState, actor, genome) < 42) {
                s -= 14.0;
              }
            }
            if (abilInst && isZalMerchantCard(abilInst.card)) {
              const oppIdMerc = otherPlayer(actor);
              let bestMerc = -100;
              for (const pid of ['P1', 'P2'] as PlayerId[]) {
                const hp = fromState.players[pid].hand;
                for (let idx = 0; idx < hp.length; idx++) {
                  const sc = scoreZalMerchantHandCandidate(
                    fromState,
                    actor,
                    pid,
                    idx,
                    genome,
                    cardCatalog
                  );
                  if (sc > bestMerc) bestMerc = sc;
                }
              }
              if (bestMerc < 48) {
                s -= 13.5;
              } else if (
                toState.players[oppIdMerc].hand.length < fromState.players[oppIdMerc].hand.length
              ) {
                s += 6.5;
              }
            }
            if (abilInst && isSorcerersSilenceLockdownCard(abilInst.card)) {
              const oppPFrom = fromState.players[otherPlayer(actor)];
              const lastTgt = abilInst.customStringFlags?.lockdownLastTargetId ?? null;
              const hasEnemyTgt = [...oppPFrom.frontSlots, ...oppPFrom.backSlots].some(
                (b) =>
                  b !== null &&
                  b.instanceId !== lastTgt &&
                  (isMinionCard(b.card) || isBuildingCard(b.card))
              );
              if (!hasEnemyTgt) {
                s -= 18.0;
              }
            }
            if (
              abilInst &&
              fromState.phase !== 'E' &&
              isOblivionToHandRetrieveSpell(abilInst.card) &&
              fromState.players[actor].oblivion.length > 0 &&
              fromState.players[actor].deck.length > 1 &&
              (abilInst.attachedMp.length >= 3 || getHandMpCardsCount(fromState.players[actor]) >= 3)
            ) {
              s -= 15.0;
            }
            if (
              abilInst &&
              fromState.phase === 'S' &&
              isOneShotSelfObliterateDrawSpell(abilInst.card)
            ) {
              const fromP = fromState.players[actor];
              const survival = computeDeckSurvivalStatus(fromState, actor);
              const nonMpHand = fromP.hand.filter((c) => !c.isMpCard).length;
              const handLimit = getEndPhaseHandLimit(fromP, fromState);
              if (
                fromP.deck.length >= 3 &&
                !(survival.totalMatchCards >= 6 && survival.turnsUntilDeckOut <= 1) &&
                nonMpHand <= handLimit
              ) {
                s += 5.8;
              }
            }
            if (
              abilInst &&
              isArenaExtraCombatSpell(abilInst.card) &&
              toState.players[actor].extraCombatPhasesQueued >
                fromState.players[actor].extraCombatPhasesQueued
            ) {
              s += 12.0;
            }
            if (
              abilInst &&
              act.abilityId.includes('mimic') &&
              getReadyFrontAtkSum(fromState, actor) === 0 &&
              toState.players[actor].frontSlots.some(
                (b) => b !== null && !isBoardCardInactive(b) && (getEffectiveBoardAtk(toState, actor, b) ?? 0) >= 1
              )
            ) {
              s += 4.5;
            }
            if (
              abilInst &&
              fromState.phase === 'C' &&
              abilEff.includes('temporarily set atk to 0') &&
              abilEff.includes('create 2 boos')
            ) {
              const oppId = otherPlayer(actor);
              const turn1Blocked =
                fromState.turnNumber === 1 &&
                fromState.firstPlayer === actor &&
                [...fromState.players[oppId].frontSlots, ...fromState.players[oppId].backSlots].every(
                  (b) => b === null
                );
              if (!abilInst.exhausted && (getEffectiveBoardAtk(fromState, actor, abilInst) ?? 0) > 0 && !turn1Blocked) {
                s -= 14.0;
              } else if (abilInst.exhausted || turn1Blocked) {
                s += 3.2;
              }
            }
            if (
              abilInst &&
              fromState.phase === 'C' &&
              abilEff.includes('allow your opponent to choose') &&
              hasFactionAccess(fromState.players[actor], 'Arena', 4, undefined, fromState) &&
              fromState.players[actor].frontSlots.some(
                (b) => b !== null && b.instanceId !== abilInst.instanceId
              )
            ) {
              s -= 25.0;
            }
          }

          // 5. Anti-Drone-Spam & Arena [L4] Self-Attack Discipline in rollout:
          if (act.type === 'DECLARE_ATTACK' && act.targetInstanceId !== null) {
            const tgtF = findBoardInstance(fromState, act.targetInstanceId);
            if (tgtF && tgtF.playerId === actor) {
              const preSelf = preScoreAction(fromState, actor, act, cardCatalog, genome, matchup);
              if (preSelf < 0) {
                s -= 38.0;
              } else if (preSelf >= 70) {
                s += 6.5;
              }
            } else if (tgtF && tgtF.playerId !== actor) {
              // Reward 1-for-1 giant-slayer up-trades (`Eager Combatant` / `Cheap Shotter` destroying a >=6-stat threat),
              // wounded `<= 4 HP` Crowd-refill Dinosaur swings, and `3/3` full-Front slot-clearing / Cheer-Boo-farming trades!
              const attF = findBoardInstance(fromState, act.attackerInstanceId);
              const targetDestroyed = !findBoardInstance(toState, act.targetInstanceId);
              const attackerDied = Boolean(attF && !findBoardInstance(toState, act.attackerInstanceId));
              if (attF && targetDestroyed) {
                const attEff = (attF.instance.card.effects ?? '').toLowerCase();
                const isGiantSlayer =
                  attEff.includes('deals 2 additional damage to minions with more atk') ||
                  attEff.includes('set the hp of any card this card attacks to 1');
                const tgtStats =
                  (getEffectiveBoardAtk(fromState, tgtF.playerId, tgtF.instance) ?? 0) +
                  (getEffectiveBoardHp(tgtF.instance) ?? 0);
                const attBaseStats = (attF.instance.card.atk ?? 0) + (attF.instance.card.hp ?? 0);
                if (isGiantSlayer && tgtStats >= attBaseStats + 4) {
                  s += 3.6;
                }
              }
              if (
                attF &&
                !attF.instance.effectsDisabled &&
                isArenaSelfWipeCrowdRefillFinisher(attF.instance.card) &&
                (getEffectiveBoardHp(attF.instance) ?? 10) <= 4
              ) {
                s += 5.5;
              }
              if (attF) {
                const redirHazard = evaluateArenaL4RedirectFriendlyFireHazard(
                  fromState,
                  actor,
                  attF.instance,
                  tgtF.instance
                );
                if (redirHazard.rolloutPenalty > 0) {
                  s -= redirHazard.rolloutPenalty;
                }
                const regTrade = evaluateArenaRegroupSlotAndResourceTrade(
                  fromState,
                  actor,
                  attF.instance,
                  targetDestroyed,
                  attackerDied,
                  genome
                );
                s += regTrade.rolloutBonus;
              }
            }
            if (tgtF && isDroneDependentPassiveCannon(tgtF.instance)) {
              const oppId = otherPlayer(actor);
              const oppBoard = [
                ...fromState.players[oppId].frontSlots,
                ...fromState.players[oppId].backSlots,
              ];
              const hasKillableDronesOrCollectors = oppBoard.some(
                (b) =>
                  b !== null &&
                  b.instanceId !== tgtF.instance.instanceId &&
                  !isBoardCardInactive(b) &&
                  (b.card.faceState === 'DRONE' ||
                    (isHighPriorityInitializeEngine(b) && (getEffectiveBoardHp(b) ?? 99) <= 2))
              );
              if (hasKillableDronesOrCollectors) {
                s -= 10.5;
              }
            }
          }

          // 6. Sorcerers spell-hand & early Front-wall preservation in rollout:
          //    - never convert cards into MP in a non-Sorcerer deck (`!playerWantsSorcererMp`)!
          //    - on Turns 1-3 with 0 Front defenders, do not convert our last Front defender in hand!
          //    - once already at >= 3 recoverable MP, do NOT convert our last non-MP card or a unique core spell!
          if (act.type === 'CONVERT_HAND_CARD_TO_MP' || act.type === 'CONVERT_BOARD_CARD_TO_MP') {
            if (!playerWantsSorcererMp(fromState, actor)) {
              s -= 14.0;
            }
          }
          if (act.type === 'ACTIVATE_FACTION_RULE') {
            if (act.ruleId === 'KINGDOM_E_DISCARD_LEVEL') {
              const fromP = fromState.players[actor];
              if ((fromP.loyalty.Kingdom ?? 0) <= 1) {
                const hasHigherKingdomInHand = fromP.hand.some(
                  (c) =>
                    !c.isMpCard &&
                    cardHasFaction(c, 'Kingdom') &&
                    (parseKingdomLevelCost(c.cost) ?? 0) > fromP.resources.kingdomLv
                );
                if (!hasHigherKingdomInHand || fromP.hand.length < 2) {
                  s -= 14.5;
                }
              }
            }
            if (act.ruleId === 'ARENA_D_SIDELINE') {
              if (!playerWantsArenaCrowds(fromState, actor)) {
                s -= 14.0;
              } else if (findDrawPhaseHeadlineCrowdBomb(fromState, actor) !== null) {
                s -= 25.0;
              }
            }
            if (
              act.ruleId === 'ARENA_GR_BOOS_TO_CHEER' ||
              act.ruleId === 'ARENA_GR_CHEERS_TO_BOO'
            ) {
              s += evaluateArenaConversionRule(
                fromState,
                actor,
                act.ruleId,
                matchup?.dangerHpThreshold ?? 4
              ).rolloutDelta;
            }
            if (act.ruleId === 'ARENA_D_HEADLINE') {
              const fromP = fromState.players[actor];
              const preHl = preScoreAction(fromState, actor, act, cardCatalog, genome, matchup);
              if (preHl < 0) {
                s -= 14.5;
              }
              if (
                toState.players[actor].frontSlots.some(
                  (b) =>
                    b !== null &&
                    Boolean(b.customFlags?.tempHeadlineHp) &&
                    (getEffectiveBoardAtk(toState, actor, b) ?? 0) === 0
                ) &&
                !fromP.frontSlots.some(
                  (b) =>
                    b !== null &&
                    Boolean(b.customFlags?.tempHeadlineHp) &&
                    (getEffectiveBoardAtk(fromState, actor, b) ?? 0) === 0
                )
              ) {
                s -= 16.0;
              }
            }
            if (
              (act.ruleId === 'GENE_GR_HAND_TO_HUSK' || act.ruleId === 'GENE_GR_ABSORB_BOARD') &&
              !playerWantsGeneHusks(fromState, actor)
            ) {
              s -= 14.0;
            }
            if (act.ruleId === 'SORCERERS_GR_DISCARD_3MP_DRAW_1') {
              const fromP = fromState.players[actor];
              const handMpNow = getHandMpCardsCount(fromP);
              const faceupNow = fromP.hand.length - handMpNow;
              const hasReadyConjure =
                fromP.deck.length >= 3 &&
                [...fromP.frontSlots, ...fromP.backSlots].some(
                  (b) =>
                    b !== null &&
                    b.controller === actor &&
                    !b.exhausted &&
                    !b.effectsDisabled &&
                    !isBoardCardInactive(b) &&
                    isBoardDrainDrawTwoSpell(b.card) &&
                    (b.attachedMp.length >= 3 || (b.attachedMp.length === 0 && handMpNow >= 3))
                );
              if (hasReadyConjure) {
                s -= 12.0;
              }
              const hasReadyRetrieve =
                fromP.oblivion.length > 0 &&
                (hasHighImpactOblivionTarget(fromP) || faceupNow === 0) &&
                [...fromP.frontSlots, ...fromP.backSlots].some(
                  (b) =>
                    b !== null &&
                    b.controller === actor &&
                    !b.exhausted &&
                    !b.effectsDisabled &&
                    !isBoardCardInactive(b) &&
                    isOblivionToHandRetrieveSpell(b.card) &&
                    b.attachedMp.length === 0 &&
                    handMpNow >= 3 &&
                    handMpNow < 6
                );
              if (hasReadyRetrieve) {
                s -= 10.5;
              }
            }
          }
          if (act.type === 'EXHAUST_CROWD_MEMBER') {
            if (
              fromState.replyChain.active &&
              fromState.activePlayer === actor &&
              !fromState.replyChain.items.some((it) => it.actor !== actor)
            ) {
              s -= 14.0;
            } else if (fromState.activePlayer === actor) {
              const spendFrom = hasSpendableArenaTargetThisTurn(
                fromState,
                actor,
                undefined,
                matchup?.dangerHpThreshold ?? 4
              );
              if (!spendFrom.canSpendAny) {
                const fromP = fromState.players[actor];
                const nonCrowdAbsorb = [...fromP.frontSlots, ...fromP.backSlots].reduce(
                  (acc, b) =>
                    acc +
                    (b && b.controller === actor && !isBoardCardInactive(b) && !isCrowdMember(b)
                      ? getAbsorbableUnitCountForInstance(b)
                      : 0),
                  0
                );
                const hasHungryAbsorb = fromP.hand.some(
                  (hc) =>
                    !hc.isMpCard &&
                    hc.faceState !== 'VOID' &&
                    parseCardCost(hc, getDeclaredFactionCount(fromP)).geneAbsorb > nonCrowdAbsorb
                );
                if (!hasHungryAbsorb) {
                  s -= 11.5;
                }
              } else if (
                !spendFrom.hasCrowdFueledScaler &&
                ((act.resource === 'CHEER' &&
                  (!spendFrom.canSpendCheer ||
                    fromState.players[actor].resources.arenaCheers >=
                      spendFrom.maxSingleCheerReqNow)) ||
                  (act.resource === 'BOO' &&
                    (!spendFrom.canSpendBoo ||
                      fromState.players[actor].resources.arenaBoos >=
                        spendFrom.maxSingleBooReqNow)))
              ) {
                s -= 12.0;
              }
            } else {
              const oppPlan = scoreOpponentTurnArenaCrowdResource(fromState, actor);
              if (
                (oppPlan.preferred === 'BOO' && act.resource === 'CHEER') ||
                (oppPlan.preferred === 'CHEER' && act.resource === 'BOO')
              ) {
                s -= 4.5;
              }
            }
          }
          // Arena 2-ply horizon & tactical rollout guards:
          // - Prevent 0-5 cost fillers from hijacking resources or the 3rd Arena Front slot away from a castable >=6-cost bomb!
          // - Prevent dipping into `reservedFloatCrowds` needed for next turn's 6C/8C/12B finisher!
          // - Enforce Send in the Clowns (<2 discard), Opening Combatant (targetless), Spoilsport (G skip),
          //   Maneater (self-cannibalize), and redundant/off-mood Excite/Rile Crowd discipline in 2-ply leaf scores!
          if (act.type === 'PLAY_FROM_HAND' && !act.asPurityToken) {
            const fromP = fromState.players[actor];
            const playedCard = fromP.hand[act.handIndex];
            if (playedCard && !playedCard.isMpCard) {
              const pEff = (playedCard.effects ?? '').toLowerCase();
              const oppId = otherPlayer(actor);
              const oppFrom = fromState.players[oppId];

              if (pEff.includes('1/1 minions') && pEff.includes('from your discard')) {
                const nonVoidDisc = fromP.discard.filter((dc) => dc.faceState !== 'VOID').length;
                if (nonVoidDisc === 0) {
                  s -= 26.0;
                } else if (nonVoidDisc === 1) {
                  const emergency =
                    countActiveFrontBlockersForPlayer(fromState, actor) === 0 &&
                    computeOpponentBoardAttackStats(fromState, oppId).totalAtk >= fromP.life;
                  if (!emergency) s -= 14.5;
                }
              }
              if (pEff.includes('immediately attack any legal target card')) {
                const oppHasCard = [...oppFrom.frontSlots, ...oppFrom.backSlots].some(
                  (b) => b !== null && !isBoardCardInactive(b) && getEffectiveBoardHp(b) !== null
                );
                const ownHasClown =
                  hasFactionAccess(fromP, 'Arena', 4, undefined, fromState) &&
                  fromP.frontSlots.some((b) => Boolean(b?.customFlags?.isClown));
                if (!oppHasCard && !ownHasClown) {
                  s -= 14.0;
                }
              }
              if (fromState.phase === 'G' && pEff.includes('skip to your regroup phase')) {
                const isT1Empty =
                  fromState.turnNumber === 1 &&
                  fromState.firstPlayer === actor &&
                  [...oppFrom.frontSlots, ...oppFrom.backSlots].every((b) => b === null);
                if (!isT1Empty) {
                  s -= 18.0;
                }
              }
              if (pEff.includes('1 or less hp') && pEff.includes('destroy 3')) {
                const oppLow = [...oppFrom.frontSlots, ...oppFrom.backSlots].filter(
                  (b) => b !== null && getEffectiveBoardHp(b) !== null && (getEffectiveBoardHp(b) ?? 99) <= 1
                ).length;
                const ownNonClown = [...fromP.frontSlots, ...fromP.backSlots].filter(
                  (b) => b !== null && isMinionCard(b.card) && !b.customFlags?.isClown
                ).length;
                const ownClowns = fromP.frontSlots.filter((b) => Boolean(b?.customFlags?.isClown)).length;
                if (oppLow <= 1 && ownNonClown > 0 && ownClowns === 0) {
                  s -= 14.0;
                }
              }
              if (
                pEff.includes('newly created boos will now become cheers') ||
                pEff.includes('newly created cheers will now become boos')
              ) {
                const preMood = preScoreAction(fromState, actor, act, cardCatalog, genome, matchup);
                if (preMood < 0) {
                  s -= 13.5;
                } else if (fromState.turnNumber <= 2) {
                  const isExcite = pEff.includes('newly created boos will now become cheers');
                  const alreadySame = [...fromP.frontSlots, ...fromP.backSlots].some(
                    (b) =>
                      b !== null &&
                      !isBoardCardInactive(b) &&
                      !b.effectsDisabled &&
                      (b.currentDur === null || b.currentDur >= 1) &&
                      (b.card.effects ?? '').toLowerCase().includes(
                        isExcite
                          ? 'newly created boos will now become cheers'
                          : 'newly created cheers will now become boos'
                      )
                  );
                  if (!alreadySame) {
                    const declM = getDeclaredFactionCount(fromP);
                    let hC = 0;
                    let hB = 0;
                    let hasOpening = false;
                    for (let hi = 0; hi < fromP.hand.length; hi++) {
                      if (hi === act.handIndex || fromP.hand[hi].isMpCard) continue;
                      const pcM = parseCardCost(fromP.hand[hi], declM);
                      hC += pcM.arenaCheers;
                      hB += pcM.arenaBoos;
                      if (
                        (fromP.hand[hi].effects ?? '')
                          .toLowerCase()
                          .includes('immediately attack any legal target card')
                      ) {
                        hasOpening = true;
                      }
                    }
                    const pureAligned = isExcite ? hB === 0 && hC > 0 : hC === 0 && hB > 0;
                    if (pureAligned) {
                      const oppHasTgt = [...oppFrom.frontSlots, ...oppFrom.backSlots].some(
                        (b) => b !== null && !isBoardCardInactive(b) && getEffectiveBoardHp(b) !== null
                      );
                      s += !isExcite && hasOpening && oppHasTgt && !fromP.gainedCheersThisTurn ? 6.5 : 4.5;
                    }
                  }
                }
              }

              if (hasFactionAccess(fromP, 'Arena', 0, undefined, fromState)) {
                const decl = getDeclaredFactionCount(fromP);
                const pArena = parseCardCost(playedCard, decl);
                const reqNow =
                  pArena.arenaCheers + pArena.arenaBoos + pArena.arenaEitherCheerOrBoo;
                const ctrlFrom = [...fromP.frontSlots, ...fromP.backSlots].filter(
                  (b): b is NonNullable<typeof b> => b !== null && b.controller === actor
                );
                const spendFrom = hasSpendableArenaTargetThisTurn(
                  fromState,
                  actor,
                  ctrlFrom,
                  matchup?.dangerHpThreshold ?? 4
                );

                if (!isArenaSelfWipeCrowdRefillFinisher(playedCard)) {
                  // Never deploy another board body BEFORE an already-reachable & spendable Desperation Dinosaur!
                  const hasSpendableDinoNow = fromP.hand.some((hc, idx) => {
                    if (idx === act.handIndex || hc.isMpCard || !isArenaSelfWipeCrowdRefillFinisher(hc)) {
                      return false;
                    }
                    if (shouldBlockHandSelfFieldWipe(fromState, actor, hc, ctrlFrom)) {
                      return false;
                    }
                    const dCost = parseCardCost(hc, decl);
                    return canReachArenaCostThisTurn(
                      fromState,
                      fromP,
                      ctrlFrom,
                      spendFrom.readyCrowds,
                      dCost.arenaCheers,
                      dCost.arenaBoos,
                      dCost.arenaEitherCheerOrBoo
                    );
                  });
                  if (hasSpendableDinoNow) {
                    s -= 19.0;
                  }
                }

                const takesArenaFront =
                  act.row === 'front' &&
                  cardHasFaction(playedCard, 'Arena') &&
                  !pEff.includes('ignore front slot');
                const fInfo = getArenaActiveFrontSlotInfo(fromState, actor);
                const fillsLastFront =
                  takesArenaFront && fInfo.arenaCap !== null && fInfo.activeArenaFront >= fInfo.arenaCap - 1;

                if (
                  spendFrom.bestLiveBombReq >= 5 &&
                  reqNow < spendFrom.bestLiveBombReq &&
                  (reqNow > 0 || fillsLastFront)
                ) {
                  const toP = toState.players[actor];
                  const ctrlTo = [...toP.frontSlots, ...toP.backSlots].filter(
                    (b): b is NonNullable<typeof b> => b !== null && b.controller === actor
                  );
                  const spendTo = hasSpendableArenaTargetThisTurn(
                    toState,
                    actor,
                    ctrlTo,
                    matchup?.dangerHpThreshold ?? 4
                  );
                  if (spendTo.bestLiveBombReq < spendFrom.bestLiveBombReq) {
                    s -= 18.5;
                  }
                } else if (reqNow > 0 && reqNow < 6 && spendFrom.reservedFloatCrowds > 0) {
                  const toReadyCrowds = toState.players[actor].backSlots.filter(
                    (b) => b !== null && isCrowdMember(b) && !b.exhausted
                  ).length;
                  if (toReadyCrowds < spendFrom.reservedFloatCrowds) {
                    s -= 12.5;
                  }
                }
              }
            }
          }

          // Front-cover discipline when deploying a 0-ATK Back-row engine (e.g., Gene Converter):
          // do NOT eat our sole remaining Front blocker when facing >= 3 enemy Front ATK with 0 Front refills!
          if (act.type === 'PLAY_FROM_HAND' && act.row === 'back') {
            const rawBack = fromState.players[actor].hand[act.handIndex];
            const backFace =
              act.playFutureSide && rawBack?.linkedCardId && cardCatalog?.has(rawBack.linkedCardId)
                ? cardCatalog.get(rawBack.linkedCardId)!
                : rawBack;
            if (backFace && (backFace.atk ?? 0) === 0) {
              const countFrontBlockers = (st: MatchState): number =>
                st.players[actor].frontSlots.filter(
                  (b) => b !== null && !isBoardCardInactive(b) && (getEffectiveBoardHp(b) ?? 0) > 0
                ).length;
              const oppId = otherPlayer(actor);
              const oppFrontAtk = fromState.players[oppId].frontSlots.reduce(
                (sum, b) =>
                  sum +
                  (b && !isBoardCardInactive(b)
                    ? (getEffectiveBoardAtk(fromState, oppId, b) ?? 0)
                    : 0),
                0
              );
              if (
                countFrontBlockers(fromState) >= 1 &&
                countFrontBlockers(toState) === 0 &&
                oppFrontAtk >= 3
              ) {
                const declared = getDeclaredFactionCount(toState.players[actor]);
                const hasFreeFrontRefill = toState.players[actor].hand.some((hc) => {
                  if (hc.isMpCard) return false;
                  if (!(hc.region === 'Front' || hc.region === 'Any')) return false;
                  return estimateMultiResourceCost(hc, declared) === 0;
                });
                if (!hasFreeFrontRefill) {
                  s -= 11.0;
                }
              }
            }
          }
          if (act.type === 'CONVERT_HAND_CARD_TO_MP') {
            const fromP = fromState.players[actor];
            const handMp = getHandMpCardsCount(fromP);
            const discMp = fromP.discard.filter((c) => c.isMpCard).length;
            const safeBat = Math.max(0, getManaBatteryReserveHp(fromP) - 1);
            const recMp = handMp + discMp + safeBat;
            const faceupNow = fromP.hand.length - handMp;
            const convCard = fromP.hand[act.handIndex];
            if (convCard && fromState.turnNumber <= 3 && faceupNow >= 2) {
              const isFrontDef = (c: CardDefinition): boolean => {
                if (c.isMpCard || !(isMinionCard(c) || isBuildingCard(c))) return false;
                const ce = (c.effects ?? '').toLowerCase();
                if ((c.atk ?? 0) === 0 && (ce.includes('reserve') || ce.includes('as mp'))) {
                  return false;
                }
                return c.region === 'Front' || (c.region === 'Any' && (c.atk ?? 0) >= 1);
              };
              const ownFrontDef = fromP.frontSlots.filter(
                (b) => b !== null && !isBoardCardInactive(b) && isFrontDef(b.card)
              ).length;
              if (
                ownFrontDef === 0 &&
                isFrontDef(convCard) &&
                fromP.hand.filter(isFrontDef).length <= 1
              ) {
                s -= 8.5;
              }
            }
            if (convCard && recMp >= 3) {
              const baseId = (convCard.originalFace ?? convCard).id;
              const dup =
                fromP.hand.filter((c) => !c.isMpCard && (c.originalFace ?? c).id === baseId)
                  .length > 1;
              const cEff = (convCard.effects ?? '').toLowerCase();
              const isCoreSpell =
                isSpellCard(convCard) &&
                (cEff.includes('destroy') ||
                  cEff.includes('obliterate') ||
                  cEff.includes('draw 2') ||
                  cEff.includes('drain') ||
                  cEff.includes('choose a card with hp in any front'));
              if (faceupNow <= 1 || (!dup && isCoreSpell)) {
                s -= 8.5;
              }
            }
            if (
              convCard &&
              isOneShotSelfObliterateDrawSpell(convCard) &&
              countOpenBoardSlotsForRow(fromState, actor, 'back') > 0
            ) {
              const baseId = (convCard.originalFace ?? convCard).id;
              const dup =
                fromP.hand.filter((c) => !c.isMpCard && (c.originalFace ?? c).id === baseId)
                  .length > 1;
              if (!dup) {
                s -= 14.0;
              }
            }
            if (convCard && isHandBattleDamageFogCard(convCard)) {
              const fogCopies = fromP.hand.filter(
                (c) => !c.isMpCard && isHandBattleDamageFogCard(c)
              ).length;
              const oppId = otherPlayer(actor);
              const oppFrontAtk = fromState.players[oppId].frontSlots.reduce(
                (sum, b) =>
                  sum + (b && !isBoardCardInactive(b) ? (getEffectiveBoardAtk(fromState, oppId, b) ?? 0) : 0),
                0
              );
              const declared = getDeclaredFactionCount(fromP);
              let unlocksOtherMpPlay = false;
              let unlocksDrawSpell = false;
              for (let idx = 0; idx < fromP.hand.length; idx++) {
                if (idx === act.handIndex) continue;
                const hc = fromP.hand[idx];
                if (hc.isMpCard) continue;
                const reqMp = parseCardCost(hc, declared).sorcererMp;
                if (reqMp > handMp + safeBat && reqMp <= handMp + safeBat + 1) {
                  unlocksOtherMpPlay = true;
                  if (
                    isOneShotSelfObliterateDrawSpell(hc) ||
                    hc.effects.toLowerCase().includes('draw ')
                  ) {
                    unlocksDrawSpell = true;
                  }
                }
              }
              const breaksZeroMpSorcLock =
                hasFactionAccess(fromP, 'Sorcerers', 3, undefined, fromState) &&
                recMp < 3 &&
                unlocksDrawSpell &&
                oppFrontAtk < fromP.life;
              if (
                fogCopies <= 1 &&
                !breaksZeroMpSorcLock &&
                (oppFrontAtk >= 3 || fromP.life <= 6 || (recMp + 1 < 3 && !unlocksOtherMpPlay))
              ) {
                s -= 9.5;
              }
            }
          }
        }

        // Enshroud `(Hand)` Combat-fog & Purity `(Hand)` Turn-1 Reveal discipline across rollouts:
        if (!isPrompt && act.type === 'ACTIVATE_HAND_ABILITY') {
          const hCard = fromState.players[actor].hand[act.handIndex];
          if (hCard && isZalPurityCard(hCard)) {
            s += 14.0;
          }
          if (hCard && isHandBattleDamageFogCard(hCard)) {
            const fromP = fromState.players[actor];
            const oppId = otherPlayer(actor);
            if (
              fromState.activePlayer === actor ||
              fromState.phase !== 'C' ||
              fromP.preventBattleDamageUntilStart
            ) {
              s -= 55.0;
            } else {
              let pendingAtk = 0;
              for (const it of fromState.replyChain.items) {
                if (it.kind === 'DECLARE_ATTACK' && it.actor === oppId) {
                  const attF = findBoardInstance(fromState, it.attackerInstanceId);
                  pendingAtk += attF ? (getEffectiveBoardAtk(fromState, oppId, attF.instance) ?? 0) : 0;
                }
              }
              const totalOppAtk = pendingAtk + getReadyFrontAtkSum(fromState, oppId);
              if (totalOppAtk <= 1 && fromP.life > 6) {
                s -= 12.0;
              }
            }
          }
          if (hCard && isOblivionToHandRetrieveSpell(hCard)) {
            if (
              fromState.players[actor].oblivion.length === 0 ||
              countOpenBoardSlotsForRow(fromState, actor, 'back') > 0
            ) {
              s -= 15.0;
            }
          }
          if (hCard && isDualModeHandDestroyAndBackDrainSpell(hCard)) {
            const preHand = preScoreAction(fromState, actor, act, cardCatalog, genome, matchup);
            if (preHand < 0) {
              s -= 13.5;
            }
          }
        }
        if (!isPrompt && act.type === 'ACTIVATE_OBLIVION_ABILITY') {
          const preObl = preScoreAction(fromState, actor, act, cardCatalog, genome, matchup);
          if (preObl >= 50) {
            s += 6.5;
          } else if (preObl < 0) {
            s -= 15.0;
          }
        }

        if (isReply && act.type === 'PASS_PRIORITY') {
          s += replyPassBias;
        }
        if (isReply && act.type !== 'PASS_PRIORITY' && act.type !== 'EXHAUST_CROWD_MEMBER') {
          const oppId = otherPlayer(actor);
          const unpaidBefore = fromState.replyChain.items.filter(
            (it): it is PlayCardStackItem =>
              it.kind === 'PLAY_CARD' && it.actor === oppId && !it.costsAlreadyPaid
          );
          if (unpaidBefore.length > 0) {
            const oppHandBefore = fromState.players[oppId].hand.length;
            const oppHandAfter = toState.players[oppId].hand.length;
            if (oppHandAfter > oppHandBefore) {
              // Cost-denial Reply fizzled an opponent's pending card play back to hand, wasting their action/tempo!
              s += 3.8;
            }
          }
        }
        if (isReply && fromState.activePlayer !== actor) {
          if (act.type === 'EXHAUST_CROWD_MEMBER') {
            const oppPlan = scoreOpponentTurnArenaCrowdResource(fromState, actor);
            if (
              (oppPlan.preferred === 'BOO' && act.resource === 'CHEER') ||
              (oppPlan.preferred === 'CHEER' && act.resource === 'BOO')
            ) {
              s -= 6.5;
            } else if (
              oppPlan.preferred === act.resource &&
              Math.max(oppPlan.booScore, oppPlan.cheerScore) >= 50
            ) {
              s += 1.5;
            }
          } else if (act.type === 'PLAY_FROM_HAND' && fromState.phase === 'C') {
            const c = fromState.players[actor].hand[act.handIndex];
            if (c && isBattleBlockingCombatFogCard(c)) {
              const oppId = otherPlayer(actor);
              let pendingAtk = 0;
              for (const it of fromState.replyChain.items) {
                if (it.kind === 'DECLARE_ATTACK' && it.actor === oppId) {
                  const attF = findBoardInstance(fromState, it.attackerInstanceId);
                  pendingAtk += attF
                    ? (getEffectiveBoardAtk(fromState, oppId, attF.instance) ?? 0)
                    : 0;
                }
              }
              const totalOppCombatAtk = pendingAtk + getReadyFrontAtkSum(fromState, oppId);
              const fromP = fromState.players[actor];
              if (
                totalOppCombatAtk >= fromP.life ||
                totalOppCombatAtk >= 3 ||
                (totalOppCombatAtk >= 2 && fromP.life <= 7)
              ) {
                s += 5.0;
              }
            }
          }
        }
        if (
          isPrompt &&
          (act.type === 'CANCEL_COST_PROMPT' || act.type === 'CANCEL_PROMPT') &&
          hasNonCancelPromptOption
        ) {
          s -= 4.5;
        }
        if (
          isPrompt &&
          fromState.pendingPrompt?.kind === 'CHOOSE_TARGETS' &&
          act.type === 'RESOLVE_EFFECT_PROMPT' &&
          (act.selectedTargetIds?.length ?? 0) > 0
        ) {
          const op = fromState.pendingPrompt.activeOp;
          const isVoluntaryFieldScoopOrBury =
            op.op === 'ATTACH_OWN_BOARD_CARDS_TO_SELF' ||
            (op.op === 'FACTION_CUSTOM' && op.handlerId === 'RA_BURY_OWN_FIELD');
          if (isVoluntaryFieldScoopOrBury) {
            const pre = preScorePromptAction(fromState, actor, act, cardCatalog, genome, matchup);
            if (pre < 0) {
              s -= 12.0;
            }
          }
          const tLow = fromState.pendingPrompt.title.toLowerCase();
          if (
            tLow.includes('cards to duel') ||
            tLow.includes('reveal & play card') ||
            tLow.includes('silence minion or building') ||
            tLow.includes('silence & freeze') ||
            tLow.includes('tag in?') ||
            tLow.includes('headline target') ||
            tLow.includes('immediate attack') ||
            tLow.includes('destroy up to 3 cards') ||
            tLow.includes('destroy own minion')
          ) {
            const pre = preScorePromptAction(fromState, actor, act, cardCatalog, genome, matchup);
            if (pre < 0) {
              s -= 24.0;
            }
          }
        }
        if (
          isPrompt &&
          fromState.pendingPrompt?.kind === 'CHOOSE_OPTION' &&
          act.type === 'RESOLVE_EFFECT_PROMPT'
        ) {
          const tLow = fromState.pendingPrompt.title.toLowerCase();
          if (
            tLow.includes('lift attack lock') ||
            tLow.includes('discard 2 or destroy stall') ||
            tLow.includes('c (exh) — deal 1 damage') ||
            tLow.includes('choose chronites side to play') ||
            tLow.includes('herald past or future face') ||
            tLow.includes('select opponent rule to force') ||
            tLow.includes('gain opponent faction rule') ||
            tLow.includes('name a faction') ||
            tLow.includes('sideline source')
          ) {
            const pre = preScorePromptAction(fromState, actor, act, cardCatalog, genome, matchup);
            if (pre < 0) {
              s -= 16.0;
            } else if (tLow.includes('herald past or future face')) {
              s += Math.max(-4.5, Math.min(4.5, (pre - 35) * 0.16));
            }
          }
        }
        if (
          isPrompt &&
          fromState.pendingPrompt?.kind === 'CHOOSE_COST_CARDS' &&
          act.type === 'RESOLVE_EFFECT_PROMPT' &&
          (act.selectedTargetIds?.length ?? 0) > 0
        ) {
          const cont = fromState.pendingPrompt.continuation;
          const fromP = fromState.players[actor];
          if (cont.kind === 'FACTION_CUSTOM' && cont.handlerId === 'GENE_RULE_HAND_TO_HUSK') {
            const pickedCand = fromState.pendingPrompt.candidates.find(
              (c) => c.id === act.selectedTargetIds?.[0]
            );
            if (pickedCand && pickedCand.ref.kind === 'HAND_INDEX') {
              const pitched = fromP.hand[pickedCand.ref.index];
              if (pitched) {
                if (pitched.isMpCard) {
                  const minKeepMp = hasFactionAccess(fromP, 'Sorcerers', 3, undefined, fromState)
                    ? 3
                    : 1;
                  s += getHandMpCardsCount(fromP) > minKeepMp ? 5.5 : 2.5;
                } else if (isProtectedNonDuplicateGeneEngineInHand(pitched, fromP.hand, genome)) {
                  s -= 18.0;
                }
              }
            }
          } else if (
            cont.kind === 'PLAY_FROM_HAND_OBLITERATE' ||
            (cont.kind === 'COMMIT_STACK_PLAY_COST' && cont.step === 'OBLITERATE')
          ) {
            const pre = preScorePromptAction(fromState, actor, act, cardCatalog, genome, matchup);
            if (pre < 0) {
              s -= 14.0;
            }
          } else if (
            cont.kind === 'PLAY_FROM_HAND_CN' ||
            (cont.kind === 'COMMIT_STACK_PLAY_COST' && cont.step === 'CN') ||
            cont.kind === 'PLAY_FROM_HAND_POWER' ||
            (cont.kind === 'COMMIT_STACK_PLAY_COST' && cont.step === 'MACHINE_POWER')
          ) {
            const pre = preScorePromptAction(fromState, actor, act, cardCatalog, genome, matchup);
            s += Math.max(-10.0, Math.min(6.0, (pre - 35) * 0.25));
          } else if (
            cont.kind === 'PLAY_FROM_HAND_DISCARD' ||
            (cont.kind === 'COMMIT_STACK_PLAY_COST' && cont.step === 'DISCARD') ||
            fromState.pendingPrompt.title.toLowerCase().includes('discard')
          ) {
            for (const tid of act.selectedTargetIds ?? []) {
              const cnd = fromState.pendingPrompt.candidates.find((c) => c.id === tid);
              if (cnd && cnd.ref.kind === 'HAND_INDEX') {
                const pitched = fromP.hand[cnd.ref.index];
                if (pitched) {
                  if (isUnplayableOffFactionCard(fromState, fromP, pitched)) {
                    s += 6.5;
                  } else if (isProtectedUniqueZalControlOrEngineInHand(pitched, fromP.hand)) {
                    s -= 8.5;
                  } else if (
                    (fromP.loyalty.Kingdom ?? 0) >= 2 &&
                    cardHasFaction(pitched, 'Kingdom') &&
                    ((parseKingdomLevelCost(pitched.cost) ?? 0) >= 5 ||
                      ((parseKingdomLevelCost(pitched.cost) ?? 0) >= 4 &&
                        (lookupCardPrior(genome, pitched)?.boardEngineBonus ?? 0) >= 3.5))
                  ) {
                    const pBaseId = (pitched.originalFace ?? pitched).id;
                    const pCopies = fromP.hand.filter(
                      (hc) => !hc.isMpCard && (hc.originalFace ?? hc).id === pBaseId
                    ).length;
                    if (pCopies <= 1) {
                      s -= 7.5;
                    }
                  }
                }
              }
            }
          }
        }

        return s;
      };

      const ply1Branches: Ply1EvalBranch[] = [];
      let foundImmediateWin = false;

      for (let i = 0; i < topK.length; i++) {
        const cand = topK[i];
        const act = cand.action;
        let rawStateScore: number;
        let evalScore: number;
        let rolloutState: MatchState | null = null;

        // Avoid phase-boundary horizon distortion (free S->D draw or E->Opponent turn drop),
        // while deducting expiring temporary EOT / Combat-end ATK (`Eager Combatant` / `Combo Partner`)
        // if we pass Combat (`C`) while ready temporary-buffed attackers had legal attack targets!
        if (!isPrompt && !isReply && (act.type === 'ADVANCE_PHASE' || act.type === 'PASS_GS_USE')) {
          let combatPassPenalty = 0;
          if (
            act.type === 'ADVANCE_PHASE' &&
            state.phase === 'C' &&
            state.activePlayer === actor
          ) {
            const curP = state.players[actor];
            const oppId = otherPlayer(actor);
            const curOpp = state.players[oppId];
            const legalEnemyAttacks = candidatePool.filter(
              (ca): ca is Extract<MatchAction, { type: 'DECLARE_ATTACK' }> =>
                ca.type === 'DECLARE_ATTACK' &&
                (ca.targetInstanceId === null ||
                  findBoardInstance(state, ca.targetInstanceId)?.playerId !== actor)
            );
            if (legalEnemyAttacks.length > 0) {
              for (const f of curP.frontSlots) {
                if (!f || f.exhausted || isBoardCardInactive(f)) continue;
                const expAtk =
                  Math.max(0, f.tempAtkDeltaUntilEot ?? 0) +
                  Math.max(0, f.tempAtkDeltaUntilCombatEnd ?? 0);
                if (expAtk > 0) {
                  combatPassPenalty += expAtk * 2.3;
                }
              }

              if (!curOpp.preventBattleDamageUntilStart) {
                const readyAtks: number[] = [];
                for (const f of curP.frontSlots) {
                  if (!f || f.exhausted || isBoardCardInactive(f)) continue;
                  const fHooks = getEffectiveHooksForInstance(f);
                  if (fHooks.some((h) => h.cannotAttackNaturally)) continue;
                  const fAtk = getEffectiveBoardAtk(state, actor, f) ?? 0;
                  if (fAtk > 0) readyAtks.push(fAtk);
                }
                const oppBlockerHps: number[] = [];
                for (const ob of curOpp.frontSlots) {
                  if (!ob || isBoardCardInactive(ob)) continue;
                  const oHooks = getEffectiveHooksForInstance(ob);
                  if (oHooks.some((h) => h.doesNotBlockFront)) continue;
                  const oHp = getEffectiveBoardHp(ob);
                  if (oHp !== null && oHp > 0) oppBlockerHps.push(oHp);
                }
                const reach = computePostBlockerCombatFaceReach(readyAtks, oppBlockerHps);
                if (
                  reach.canClearAllBlockers &&
                  (reach.postBlockerFaceDmg >= 5 || reach.postBlockerFaceDmg >= curOpp.life)
                ) {
                  combatPassPenalty +=
                    reach.postBlockerFaceDmg >= curOpp.life
                      ? 65
                      : 18 + reach.postBlockerFaceDmg * 1.8;
                }

                // Never leave an unexhausted Crowd-refill Dinosaur idle in Combat when it has a
                // survivable, wounded (`<= 4 HP`), wall-breaking, or `>= 3` Discard-refill swing!
                const eligDisc = curP.discard.filter(
                  (dc) => !dc.isMpCard && dc.faceState !== 'VOID'
                ).length;
                const hasIdleLiveDinoSwing = legalEnemyAttacks.some((ca) => {
                  const attF = findBoardInstance(state, ca.attackerInstanceId);
                  if (
                    !attF ||
                    attF.instance.effectsDisabled ||
                    !isArenaSelfWipeCrowdRefillFinisher(attF.instance.card)
                  ) {
                    return false;
                  }
                  if (ca.targetInstanceId === null) return true;
                  const tgtF = findBoardInstance(state, ca.targetInstanceId);
                  if (
                    tgtF &&
                    evaluateArenaL4RedirectFriendlyFireHazard(
                      state,
                      actor,
                      attF.instance,
                      tgtF.instance
                    ).blocksDinoSwing
                  ) {
                    return false;
                  }
                  const myHp = getEffectiveBoardHp(attF.instance) ?? 0;
                  const tgtAtk = tgtF ? (getEffectiveBoardAtk(state, oppId, tgtF.instance) ?? 0) : 0;
                  return (
                    myHp > tgtAtk ||
                    myHp <= 4 ||
                    eligDisc >= 3 ||
                    (reach.canClearAllBlockers && reach.postBlockerFaceDmg >= 5)
                  );
                });
                if (hasIdleLiveDinoSwing) {
                  combatPassPenalty += 16;
                }
              }

              // Penalize passing Combat at `3/3` full Front cap when a profitable expendable `<= 2/2`
              // slot-clearing trade unlocks a waiting payable `Regroup` upgrade!
              const hasCloggedRegroupSlotTrade = legalEnemyAttacks.some((ca) => {
                if (ca.targetInstanceId === null) return false;
                const attF = findBoardInstance(state, ca.attackerInstanceId);
                const tgtF = findBoardInstance(state, ca.targetInstanceId);
                if (!attF || !tgtF) return false;
                const myAtk = getEffectiveBoardAtk(state, actor, attF.instance) ?? 0;
                const myHp = getEffectiveBoardHp(attF.instance) ?? 0;
                const tgtAtk = getEffectiveBoardAtk(state, oppId, tgtF.instance) ?? 0;
                const tgtHp = getEffectiveBoardHp(tgtF.instance) ?? 0;
                const kills = myAtk >= tgtHp && tgtHp > 0;
                const dies = myHp <= tgtAtk;
                return (
                  dies &&
                  evaluateArenaRegroupSlotAndResourceTrade(
                    state,
                    actor,
                    attF.instance,
                    kills,
                    dies,
                    genome
                  ).rolloutBonus >= 4.5
                );
              });
              if (hasCloggedRegroupSlotTrade) {
                combatPassPenalty += 5.5;
              }
            }
          }
          rawStateScore = baselineScore + 0.15 - combatPassPenalty;
          evalScore = rawStateScore + cand.tieBreak;
        } else {
          const rollout = simulateAction(state, act, actor, cardCatalog, rolloutOpts);
          if (!rollout.ok) {
            rawStateScore = -99999;
            evalScore = -99999;
          } else {
            rolloutState = rollout.state;
            rawStateScore = scoreRolloutTransition(
              state,
              act,
              rollout.state,
              baselineFp,
              baselineHandLen,
              preReadyFrontAtk
            );

            // Multi-Attacker Combat Gang-Up check (2-3 Drones teaming up on a 2-3 HP blocker!)
            if (
              !isPrompt &&
              !isReply &&
              state.phase === 'C' &&
              act.type === 'DECLARE_ATTACK' &&
              act.targetInstanceId !== null
            ) {
              if (
                !isDroneDependentPassiveCannon(
                  findBoardInstance(state, act.targetInstanceId)?.instance ??
                    ({ card: { atk: 1, effects: '' }, currentAtk: 1 } as never)
                )
              ) {
                const gangScore = evaluateCombatGangUpContinuation(
                  rollout.state,
                  act.targetInstanceId,
                  actor,
                  cardCatalog,
                  rolloutOpts,
                  genome,
                  matchup
                );
                if (gangScore !== null && gangScore > rawStateScore) {
                  rawStateScore = gangScore;
                }
              }
            }

            if (rawStateScore >= 9000) {
              foundImmediateWin = true;
            }
            // Tiny tie-breaker from preScore + anti-loop penalty + deterministic rng jitter
            evalScore = rawStateScore + cand.preScore * 0.001 + cand.unstuckPenalty + cand.tieBreak;
          }
        }

        const isNoOp =
          rolloutState !== null &&
          rolloutState.phase === state.phase &&
          rolloutState.activePlayer === state.activePlayer &&
          rolloutState.players[actor].hand.length === baselineHandLen &&
          computeBoardFingerprint(rolloutState) === baselineFp;

        ply1Branches.push({
          cand,
          rolloutState,
          rawStateScore,
          evalScore,
          isSetupEnabler: isTurnSetupEnablerAction(act),
          isNoOp,
        });
      }

      // 5. Selective 2-Ply Beam Turn Sequencer across D / G / C / R main-turn actions
      // Dynamically tighten 2-ply width on huge expanded boards (e.g. >= 10 active board cards / >= 16 legal options
      // under Zal Home) so 6-slot Pure Zal games stay fast (~3x speedup) while retaining 2-ply setup lookahead!
      const totalBoardCards =
        state.players.P1.frontSlots.filter((b) => b !== null && !isCrowdMember(b)).length +
        state.players.P1.backSlots.filter((b) => b !== null && !isCrowdMember(b)).length +
        state.players.P2.frontSlots.filter((b) => b !== null && !isCrowdMember(b)).length +
        state.players.P2.backSlots.filter((b) => b !== null && !isCrowdMember(b)).length;
      const isCrowdedTurn = totalBoardCards >= 10 || candidatePool.length >= 16;
      const turnSeqBeam = isCrowdedTurn ? Math.min(baseTurnSeqBeam, 2) : baseTurnSeqBeam;
      const ply2Beam = isCrowdedTurn ? Math.min(basePly2Beam, 1) : basePly2Beam;

      const canRun2Ply =
        !foundImmediateWin &&
        turnSeqBeam > 0 &&
        ply2Beam > 0 &&
        !isPrompt &&
        !isReply &&
        !isGsUse &&
        (state.phase === 'D' || state.phase === 'G' || state.phase === 'C' || state.phase === 'R');

      if (canRun2Ply) {
        const expandable = ply1Branches.filter(
          (b) =>
            !b.isNoOp &&
            b.rolloutState !== null &&
            b.rolloutState.stage === 'ACTIVE' &&
            b.rolloutState.activePlayer === actor &&
            b.rolloutState.pendingPrompt === null &&
            !b.rolloutState.replyChain.active
        );

        if (expandable.length > 0) {
          const byScore = [...expandable].sort((a, b) => b.evalScore - a.evalScore);
          const toExpand: Ply1EvalBranch[] = [];
          const picked = new Set<Ply1EvalBranch>();

          // Pick top ply-1 branches first
          const primaryQuota = Math.max(1, turnSeqBeam - 1);
          for (let i = 0; i < byScore.length && toExpand.length < primaryQuota; i++) {
            toExpand.push(byScore[i]);
            picked.add(byScore[i]);
          }
          // Ensure setup/enabler actions (e.g. Tap Drone for +1P -> Play 3P engine, Bury Living -> Reanimate)
          // get expanded even if their standalone 1-ply score dipped slightly!
          const maxTotalExpand = turnSeqBeam + 1;
          for (let i = 0; i < byScore.length && toExpand.length < maxTotalExpand; i++) {
            if (!picked.has(byScore[i]) && byScore[i].isSetupEnabler) {
              toExpand.push(byScore[i]);
              picked.add(byScore[i]);
            }
          }
          for (let i = 0; i < byScore.length && toExpand.length < turnSeqBeam; i++) {
            if (!picked.has(byScore[i])) {
              toExpand.push(byScore[i]);
              picked.add(byScore[i]);
            }
          }

          const ply2RolloutOpts = {
            ...rolloutOpts,
            maxPromptSteps: Math.min(5, rolloutOpts.maxPromptSteps),
          };

          for (let bIdx = 0; bIdx < toExpand.length; bIdx++) {
            const branch = toExpand[bIdx];
            const s1 = branch.rolloutState!;
            const { actor: actor2, actions: legal2 } = getLegalActions(s1, cardCatalog);
            if (actor2 !== actor || legal2.length <= 1) continue;

            const nonPass2 = pruneIncidentalDeadLr0Actions(
              s1,
              actor,
              legal2.filter(
                (a) =>
                  !isBaselineAction(a) &&
                  a.type !== 'CANCEL_COST_PROMPT' &&
                  a.type !== 'CANCEL_PROMPT' &&
                  a.type !== 'CANCEL_PAY'
              )
            );
            if (nonPass2.length === 0) continue;

            const scored2: ScoredCandidate[] = nonPass2.map((a, idx) => ({
              action: a,
              preScore: preScoreAction(s1, actor, a, cardCatalog, genome, matchup),
              unstuckPenalty: 0,
              tieBreak: -idx * 0.0001,
            }));
            const topPly2 = selectTopKCandidates(scored2, ply2Beam);

            const s1Fp = computeBoardFingerprint(s1);
            const s1HandLen = s1.players[actor].hand.length;
            const s1ReadyAtk = s1.phase === 'G' ? getReadyFrontAtkSum(s1, actor) : 0;

            let bestPly2Score = -Infinity;
            for (let j = 0; j < topPly2.length; j++) {
              const act2 = topPly2[j].action;
              const rollout2 = simulateAction(s1, act2, actor, cardCatalog, ply2RolloutOpts);
              if (!rollout2.ok) continue;
              const s2Score = scoreRolloutTransition(
                s1,
                act2,
                rollout2.state,
                s1Fp,
                s1HandLen,
                s1ReadyAtk
              );
              if (s2Score > bestPly2Score) {
                bestPly2Score = s2Score;
              }
            }

            const s1BaseEval = evaluateState(s1, actor, genome, matchup);
            const ply1GuardPenalty = Math.min(0, branch.rawStateScore - s1BaseEval);
            const effectiveBestPly2 = bestPly2Score + ply1GuardPenalty;
            if (effectiveBestPly2 > branch.rawStateScore) {
              const blended = 0.12 * branch.rawStateScore + 0.88 * effectiveBestPly2;
              branch.evalScore += blended - branch.rawStateScore;
              branch.rawStateScore = blended;
            }
          }
        }
      }

      for (let i = 0; i < ply1Branches.length; i++) {
        if (ply1Branches[i].evalScore > bestScore) {
          bestScore = ply1Branches[i].evalScore;
          bestAction = ply1Branches[i].cand.action;
        }
      }

      unstuck.recordAction(state, actor, bestAction);
      return bestAction;
    },
  };
}

export const hybridBot: SimBot = createHybridBot({ genome: GUIDELINE_GENOME });
