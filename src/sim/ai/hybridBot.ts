import { isCrowdMember } from '../../engine/arena';
import {
  areInstanceGeneEffectsSuppressed,
  getCardScript,
  getEffectiveHooksForInstance,
} from '../../engine/cards';
import { hasFactionAccess } from '../../engine/factionAccess';
import {
  cardHasFaction,
  getEffectivePlayCost,
  getEndPhaseHandLimit,
  getHandMpCardsCount,
  getManaBatteryReserveHp,
  getRowSlotCapacity,
  isBuildingCard,
  isMinionCard,
  isSpellCard,
  parseCardCost,
  parseKingdomLevelCost,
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
  otherPlayer,
} from '../../engine/reducer';
import { getDeclaredFactionCount } from '../../engine/zal';
import type {
  CardDefinition,
  EffectOp,
  MatchAction,
  MatchState,
  PlayerId,
  PromptCandidate,
} from '../../engine/types';
import type { SimBot } from '../bots';
import { getLegalActions } from '../legalActions';
import {
  cardHasPlayerHealingText,
  computeMatchupContext,
  type MatchupContext,
} from './archetype';
import {
  cardHasInstantSelfLossRisk,
  computeDeckSurvivalStatus,
  computeHandCardValue,
  estimateMultiResourceCost,
  evaluateState,
} from './evaluateState';
import {
  analyzeAbsorbedGeneStack,
  analyzeSorcererMpNeeds,
  canReachArenaCostThisTurn,
  computeGeneStarterHuskTarget,
  countOpenBoardSlotsForRow,
  hasCardGeneEffects,
  hasEndPhaseFrontSelfHuskGene,
  hasHighImpactOblivionTarget,
  hasSpendableArenaTargetThisTurn,
  hostHasPoppableFaceupMinion,
  isAbsorbPopFreeMinionCard,
  isArenaSelfWipeCrowdRefillFinisher,
  isBoardDrainDrawTwoSpell,
  isCantPlayFromHandCard,
  isConsumeThreeGrowSelfDestructGene,
  isDedicatedTuckGeneCard,
  isDroneDependentPassiveCannon,
  isExpendableEmptyStarterUnit,
  isGeneHostVulnerable,
  isHandBattleDamageFogCard,
  isHighPriorityInitializeEngine,
  isMandatoryAutoConsumeGene,
  isOblivionToHandRetrieveSpell,
  isOneShotSelfObliterateDrawSpell,
  isPrimaryOnFieldEngine,
  isRepeatableConsumeGene,
  isTempAbsorbScalerCard,
  playerWantsArenaCrowds,
  playerWantsGeneHusks,
  playerWantsSorcererMp,
  scoreGeneHostSuitability,
  scoreOpponentTurnArenaCrowdResource,
} from './factions';
import {
  GUIDELINE_GENOME,
  lookupCardPrior,
  resolveEffectiveGenome,
  type BotGenome,
} from './genome';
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
        name.includes('WEAKEN')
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

  // Anti-Drone-Spam Target Priority Rule:
  // 1. Fragile Initialize draw/power engines (e.g., 0/2 Collector `+3P & Draw 1`, Recycler) are Target Priority #1!
  // 2. Passive 0-ATK Drone-sacrificing cannons (e.g., 0/4 Drone Cannon) deal 0 damage once Drones are cleared;
  //    deprioritize them while killable 1/1 Drones or <=2 HP Initialize engines remain on the opponent's field!
  let antiSwarmDelta = 0;
  if (isHighPriorityInitializeEngine(inst)) {
    antiSwarmDelta += hp <= 2 ? 14.0 : 8.0;
  } else if (isDroneDependentPassiveCannon(inst)) {
    const ownerP = state.players[owner];
    const hasDronesOrCollectors = [...ownerP.frontSlots, ...ownerP.backSlots].some(
      (b) =>
        b !== null &&
        b.instanceId !== inst.instanceId &&
        !isBoardCardInactive(b) &&
        (b.card.faceState === 'DRONE' ||
          (isHighPriorityInitializeEngine(b) && (getEffectiveBoardHp(b) ?? 99) <= 2))
    );
    if (hasDronesOrCollectors) {
      antiSwarmDelta -= 9.5;
    }
  }

  return Math.max(
    1,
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
        const pingBoost =
          matchup?.selfProfile.archetype === 'PING' ? 18 * w.faceVsBoardAggroBonus : 0;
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

    if (harmful) {
      const controlFocus = isEnemy && threat >= 10 ? w.zalControlTargetBonus * 2.0 : 0;
      let enemyTargetBonus = 0;
      if (isEnemy) {
        if (options?.buildingBonusDamage && isBuildingCard(inst.card)) {
          enemyTargetBonus += 38;
        }
        if (options?.dealDamageAmount && options.dealDamageAmount > 0) {
          const effHp = getEffectiveBoardHp(inst);
          if (effHp !== null && effHp > 0 && effHp <= options.dealDamageAmount) {
            // Reward exact/lethal kills across multi-step damage barrages (e.g., 3, 2, 1)
            enemyTargetBonus += 22 - Math.max(0, options.dealDamageAmount - effHp) * 3.5;
          }
        }
      }
      return isEnemy ? 20 + threat + controlFocus + enemyTargetBonus : -60 - threat;
    }
    const missingHp =
      inst.maxHp !== null && inst.currentHp !== null
        ? Math.max(0, inst.maxHp - inst.currentHp)
        : 0;
    return isEnemy ? -50 - threat : 15 + threat + missingHp * 2;
  }

  if (ref.kind === 'STACK_ITEM') {
    const stackItem = state.resolutionQueue.find((it) => it.id === ref.stackItemId);
    if (!stackItem) return 0;
    return stackItem.actor === opp ? 50 : -80;
  }

  if (ref.kind === 'BOARD_SLOT') {
    return ref.owner === opp ? 25 : -40;
  }

  if (ref.kind === 'HAND_INDEX') {
    const card = state.players[ref.owner].hand[ref.index];
    if (!card) return 0;
    if (ref.owner === opp) return 30;
    let baseScore =
      15 - computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 2.5;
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
    return computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 3 + engineBoost;
  }

  if (ref.kind === 'DISCARD_INDEX') {
    const card = state.players[ref.owner].discard[ref.index];
    if (!card) return 0;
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

  if (action.type === 'CANCEL_COST_PROMPT') return -100;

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
          inst.card.faceState === 'HUSK' ||
          inst.card.faceState === 'DRONE' ||
          isExpendableEmptyStarterUnit(inst) ||
          (inst.currentDur !== null && inst.currentDur <= 1)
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

    const customStep =
      prompt.continuation.kind === 'FACTION_CUSTOM'
        ? (prompt.continuation.payload as { step?: string } | undefined)?.step
        : undefined;
    const isBuryHandCost =
      prompt.continuation.kind === 'PLAY_FROM_HAND_BURY' ||
      (customHandlerId === 'RA_COMPLETE_REANIMATE_COST' && customStep === 'BURY');
    const isObliterateHandCost = prompt.continuation.kind === 'PLAY_FROM_HAND_OBLITERATE';
    const obliteratingPlayIdx =
      prompt.continuation.kind === 'PLAY_FROM_HAND_OBLITERATE'
        ? prompt.continuation.action.handIndex
        : -1;
    const isPlayAbsorbCost =
      prompt.continuation.kind === 'PLAY_FROM_HAND_ABSORB' ||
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
          const prior = lookupCardPrior(genome, card);
          if (prior?.buryFodderBonus) {
            fodderBonus -= prior.buryFodderBonus * 1.5;
          }
          costPenalty +=
            computeHandCardValue(card, state, actor, genome, matchup?.selfWinPlan) * 2.5 +
            fodderBonus;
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
                (isHealthyFighter ? 14.0 : 0)
              : 0;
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
    if (!oppOnStack) return -15;

    const underThreat =
      matchup !== undefined &&
      (matchup.posture === 'SLOW_VS_FAST' || p.life <= matchup.dangerHpThreshold);
    const urgencyBoost = underThreat ? 8 * w.replyGreedWeight : 0;

    if (action.type === 'PLAY_FROM_HAND') {
      const c = p.hand[action.handIndex];
      const eff = c?.effects.toLowerCase() ?? '';
      if (
        eff.includes('destroy a card being played') ||
        eff.includes('redirect') ||
        eff.includes('prevent')
      ) {
        return 42 + urgencyBoost;
      }
      return 22 + urgencyBoost * 0.5;
    }
    if (action.type === 'ACTIVATE_HAND_ABILITY' || action.type === 'ACTIVATE_BOARD_ABILITY') {
      return 26 + urgencyBoost * 0.5;
    }
    return 12;
  }

  switch (action.type) {
    case 'ADVANCE_PHASE':
    case 'PASS_GS_USE':
      return 2;

    case 'DECLARE_ATTACK': {
      const atkFound = findBoardInstance(state, action.attackerInstanceId);
      const myAtk = atkFound ? (getEffectiveBoardAtk(state, actor, atkFound.instance) ?? 0) : 0;
      const myHp = atkFound ? (getEffectiveBoardHp(atkFound.instance) ?? 0) : 0;
      const atkHooks = atkFound ? getEffectiveHooksForInstance(atkFound.instance) : [];
      const pushFaceBias =
        w.faceVsBoardAggroBonus > 0 && matchup
          ? matchup.selfProfile.archetype === 'PING'
            ? 14 * w.faceVsBoardAggroBonus
            : matchup.isFaster
              ? 8 * w.faceVsBoardAggroBonus
              : matchup.posture === 'SLOW_VS_FAST'
                ? -6 * w.faceVsBoardAggroBonus
                : 0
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
        return faceDmg > 0 ? 50 + faceDmg * 10 + pushFaceBias : -10;
      }
      const tgtFound = findBoardInstance(state, action.targetInstanceId);
      if (!tgtFound || tgtFound.playerId === actor) return -40;
      const targetBonus = atkFound
        ? atkHooks.reduce(
            (acc, h) =>
              acc +
              (h.getAttackDamageBonus?.({
                self: atkFound.instance,
                target: tgtFound.instance,
              }) ?? 0),
            0
          )
        : 0;
      const effAtkDmg = myAtk + targetBonus;
      const tgtAtk = getEffectiveBoardAtk(state, opp, tgtFound.instance) ?? 0;
      const tgtHp = getEffectiveBoardHp(tgtFound.instance) ?? 0;
      const tgtThreat = quickBoardThreat(state, opp, action.targetInstanceId, genome);
      const hasDeathtouch =
        Boolean(atkFound?.instance.customFlags?.deathtouchUntilEot) &&
        isMinionCard(tgtFound.instance.card);
      const kills = (effAtkDmg >= tgtHp && tgtHp > 0) || hasDeathtouch;
      const survives = myHp > tgtAtk && !hasDeathtouch;
      const clearBoardBias =
        w.faceVsBoardAggroBonus > 0 && matchup?.posture === 'SLOW_VS_FAST'
          ? 8 * w.faceVsBoardAggroBonus
          : 0;
      // Anti-Drone-Spam Combat Rule:
      // 1. Prioritize killing fragile Initialize draw/power engines (Collector, Recycler) and 1/1 Drones!
      // 2. Do NOT waste attacks chipping or ganging up on a 0-ATK passive Drone Cannon while killable
      //    enemy 1/1 Drones or <= 2 HP Initialize engines are on the field!
      const isTargetInitEngine = isHighPriorityInitializeEngine(tgtFound.instance);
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

      if (kills && survives) return 65 + tgtThreat * 3 + clearBoardBias + initKillBonus;
      if (kills) return 32 + tgtThreat * 2 - myHp * 1.5 + clearBoardBias * 0.6 + initKillBonus;
      if (survives && effAtkDmg > 0) return 18 + effAtkDmg * 2.5;
      // Multi-attacker / multi-Drone gang-up chip setup: keep in top-K beam whenever our combined
      // ready attackers have enough total ATK to finish off `tgtFound` this Combat phase!
      if (effAtkDmg > 0 && tgtHp > 0) {
        const totalReadyAtk = getReadyFrontAtkSum(state, actor) + targetBonus;
        if (totalReadyAtk >= tgtHp) {
          const isDrone = atkFound?.instance.card.faceState === 'DRONE';
          return (isDrone ? 28 : 20) + tgtThreat * 1.35 - myHp * 1.4;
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

      // Purity token mode (`asPurityToken: true`): plays into Front as a free blank 1/1 textless token!
      // - Eagerly convert unplayable `VOID` cards (or off-faction L2+ cards we lack Loyalty to cast normally)
      //   into free 1/1 Purity tokens (or 3/1 cantrips when a textless-card engine like Keep is active!).
      // - NEVER waste a real castable L2+ engine/bomb from our declared factions (like Keep itself!) as a blank 1/1!
      if (action.asPurityToken) {
        const textlessSynergy = hasActiveTextlessEngine ? 16 : 0;
        if (baseCard.faceState === 'VOID') {
          return 34 + textlessSynergy;
        }
        const reqLoyalty = card.l0Override ? 0 : (card.loyaltyLevel ?? 0);
        const canCastNormally =
          card.faction === 'Zal' ||
          reqLoyalty === 0 ||
          hasFactionAccess(p, card.faction, reqLoyalty, undefined, state);
        if (!canCastNormally) {
          return 30 + textlessSynergy;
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
      if (isArenaSelfWipeCrowdRefillFinisher(card)) {
        const ownHasBigBoss = p.frontSlots.some(
          (b) => b !== null && !isBoardCardInactive(b) && (getEffectiveBoardAtk(state, actor, b) ?? 0) >= 5
        );
        score += ownHasBigBoss ? -35 : state.phase === 'G' ? 38 : 26;
      }
      // Arena 8C / 12B bomb reservation: do NOT cast a cheap 1-7 cost Cheer/Boo filler card first
      // when an 8C / 12B bomb is reachable right now and spending the filler cost would strand the bomb!
      if (hasFactionAccess(p, 'Arena', 0, undefined, state)) {
        const parsedArena = parseCardCost(card, declaredCount);
        const cardArenaReq =
          parsedArena.arenaCheers + parsedArena.arenaBoos + parsedArena.arenaEitherCheerOrBoo;
        if (cardArenaReq > 0 && cardArenaReq < 8) {
          const controlledArena = [...p.frontSlots, ...p.backSlots].filter(
            (b): b is NonNullable<typeof b> => b !== null && b.controller === actor
          );
          const spendNow = hasSpendableArenaTargetThisTurn(
            state,
            actor,
            controlledArena,
            matchup?.dangerHpThreshold ?? 4
          );
          if (spendNow.hasLiveHighBooBombNow || spendNow.hasLiveHighCheerBombNow) {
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
            const stillHasHighBomb = p.hand.some((hc, idx) => {
              if (idx === action.handIndex || hc.isMpCard) return false;
              const hcCost = parseCardCost(hc, declaredCount);
              const totalHc =
                hcCost.arenaCheers + hcCost.arenaBoos + hcCost.arenaEitherCheerOrBoo;
              if (totalHc < 8) return false;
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
            if (!stillHasHighBomb) {
              score -= 32;
            }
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
          if (remFaceup === 0 && remRecoverableMp < 3 && p.deck.length > 0 && !eff.includes('draw ')) {
            score -= 22;
          }
        }
      } else if (attachedLen > 0) {
        score -= attachedLen * 12;
      }

      // Avoid skipping own Combat in Group phase when we have ready attackers
      if (state.phase === 'G' && eff.includes('skip to your regroup phase')) {
        score -= 30;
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
      // >= 2 cards with <= 1 HP so it wipes enemy tokens instead of sacrificing our own minions!
      if (eff.includes('1 or less hp') && eff.includes('destroy 3')) {
        const oppLowHp = [...oppP.frontSlots, ...oppP.backSlots].filter(
          (b) => b !== null && getEffectiveBoardHp(b) !== null && (getEffectiveBoardHp(b) ?? 99) <= 1
        ).length;
        const ownMinions = [...p.frontSlots, ...p.backSlots].filter(
          (b) => b !== null && isMinionCard(b.card)
        ).length;
        if (oppLowHp >= 3) {
          score += 34;
        } else if (oppLowHp === 2) {
          score += 22;
        } else if (oppLowHp === 0 && ownMinions > 0) {
          score -= 38;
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
      if (state.phase !== 'G' && state.phase !== 'R' && !isOppTurnBank) return -20;
      if (state.activePlayer === actor) {
        const dangerHp = matchup?.dangerHpThreshold ?? 4;
        const spendStatus = hasSpendableArenaTargetThisTurn(state, actor, undefined, dangerHp);
        // Do NOT prematurely tap Crowd Members on our own turn when even full tapping cannot
        // afford any Cheer/Boo play this phase (or when remaining Crowds are reserved to lock in
        // next turn's 8C / 12B double-tap bomb!) — float them into the opponent's turn!
        if (!spendStatus.canSpendAny) return -28;
        if (action.resource === 'CHEER') {
          return spendStatus.canSpendCheer ? 36 : spendStatus.hasCrowdFueledScaler ? 30 : -14;
        }
        return spendStatus.canSpendBoo ? 36 : spendStatus.hasCrowdFueledScaler ? 30 : -14;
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
        if (
          faceupNow === 0 &&
          handMpNow + discMpNow + safeBatNow - len < 3 &&
          p.deck.length > 0 &&
          !c.effects.toLowerCase().includes('draw ')
        ) {
          return -20;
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
        hasHighImpactOblivionTarget(p)
      ) {
        return 48 - (len - mpNeeds.desired) * 10;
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
        case 'KINGDOM_E_DISCARD_LEVEL':
          return 34;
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
        case 'ARENA_D_SIDELINE': {
          if (!playerWantsArenaCrowds(state, actor)) return -90;
          const crowdCount = p.backSlots.filter((s) => isCrowdMember(s)).length;
          const declared = getDeclaredFactionCount(p);
          let maxArenaCost = 0;
          for (const c of p.hand) {
            if (c.isMpCard) continue;
            const parsed = parseCardCost(c, declared);
            maxArenaCost = Math.max(
              maxArenaCost,
              parsed.arenaCheers,
              parsed.arenaBoos,
              parsed.arenaEitherCheerOrBoo
            );
          }
          const isBlitz = matchup?.selfProfile.crowdBuildStyle === 'BLITZ_LOW';
          const crowdCap = isBlitz
            ? Math.max(2, Math.min(4, Math.round(w.arenaBlitzCrowdCap) + 1))
            : maxArenaCost >= 8
              ? 7
              : 6;
          const minHand = !isBlitz && (crowdCount < 4 || maxArenaCost >= 8) ? 2 : 3;
          return crowdCount < crowdCap && p.hand.length >= minHand ? 32 : -12;
        }
        case 'ARENA_D_HEADLINE':
          return 24;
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
          const availMp = handMpNow + Math.max(0, getManaBatteryReserveHp(p) - 1);
          const faceupNow = p.hand.length - handMpNow;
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
      return 28;
    }

    case 'ACTIVATE_HAND_ABILITY': {
      const handCard = p.hand[action.handIndex];
      const hEff = (handCard?.effects ?? '').toLowerCase();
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
      // Firestorm Two-Mode Mastery:
      // - At LV9+, NEVER use `(Hand): Pay 2` (which burns our own face & self-destructs); play normally via PLAY_FROM_HAND!
      // - At LV7-8, fire `(Hand): Pay 2` as an emergency board wipe when opponent controls >= 2 threats and our HP is safe!
      if (
        handCard &&
        cardHasFaction(handCard, 'Kingdom') &&
        (parseKingdomLevelCost(handCard.cost) ?? 0) >= 9 &&
        hEff.includes('pay 2')
      ) {
        if (p.resources.kingdomLv >= 9) return -45;
        const oppBoardCount = [...oppP.frontSlots, ...oppP.backSlots].filter(Boolean).length;
        if (oppBoardCount >= 2 && p.life > Math.min(4, oppBoardCount) + 2) {
          return 44;
        }
        return -35;
      }
      return 24;
    }
    case 'ACTIVATE_OBLIVION_ABILITY':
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
  const maxPromptSteps = options?.maxPromptSteps ?? genome.search.maxPromptSteps;
  const baseMaxStackSteps = options?.maxStackSteps ?? genome.search.maxStackSteps;
  const maxStackSteps = state.replyChain.active
    ? Math.max(baseMaxStackSteps, 10)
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

      const nonCancel = pActions.filter((a) => a.type !== 'CANCEL_COST_PROMPT');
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
      const isTwoStepSetupPrompt =
        customContHandler === 'GENE_RULE_ABSORB_HOST' ||
        customContHandler === 'GENE_RULE_MOVE_CARD';
      const shouldRolloutInner =
        !isTwoStepSetupPrompt &&
        (promptKind === 'CHOOSE_OPTION' ||
          promptKind === 'CHOOSE_TARGETS' ||
          (promptKind === 'CHOOSE_COST_CARDS' &&
            (next.pendingPrompt.continuation.kind === 'PLAY_FROM_HAND_ABSORB' ||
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

  let best = legalActions[0];
  let bestScore = -Infinity;

  for (const action of legalActions) {
    if (action.type !== 'SUBMIT_MULLIGAN') continue;
    const kept = p.hand.filter((_, i) => !action.handIndices.includes(i));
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
        deadHigh += 1;
        continue;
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
      const isDrone = attacker?.instance.card.faceState === 'DRONE';
      const costRank = (isDrone ? 0 : 10) + atk * 2 + hp;
      followUpAttacks.push({ action: a, atk, costRank });
      totalAvailAtk += atk;
    }
  }

  if (totalAvailAtk < remHp || followUpAttacks.length === 0) {
    return null;
  }

  // Spend cheapest attackers (1/1 Drones) first to complete the gang-up kill
  followUpAttacks.sort((a, b) => a.costRank - b.costRank);

  let curState = afterFirstHit;
  let extraHits = 0;
  const maxFollowUps = Math.min(3, followUpAttacks.length);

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
      const rolloutBaseOpts = {
        maxPromptSteps: options.maxPromptSteps ?? genome.search.maxPromptSteps,
        maxStackSteps: options.maxStackSteps ?? genome.search.maxStackSteps,
        macroPromptBeam: options.macroPromptBeam ?? genome.search.macroPromptBeam,
        genome,
      };

      // 1. Matchup-aware Mulligan
      if (state.stage === 'MULLIGAN') {
        return chooseMulliganAction(state, legalActions, actor, rng, genome, matchup);
      }

      // 2. Apply anti-loop filtering for main turn / prompt actions
      const candidatePool = unstuck.filterLoopingActions(state, actor, legalActions);
      if (candidatePool.length === 1) {
        unstuck.recordAction(state, actor, candidatePool[0]);
        return candidatePool[0];
      }

      const isPrompt = Boolean(state.pendingPrompt);
      const isReply = !isPrompt && state.replyChain.active;
      const isGsUse = !isPrompt && !isReply && state.stage === 'GS_USE';
      const activeBeam = isPrompt || isReply ? promptBeamWidth : beamWidth;

      // 3. Fast 0-ply pre-scoring & diverse top-K selection
      const scoredPool: ScoredCandidate[] = candidatePool.map((action) => ({
        action,
        preScore: preScoreAction(state, actor, action, cardCatalog, genome, matchup),
        unstuckPenalty: unstuck.getActionPenalty(state, actor, action),
        tieBreak: (rng() - 0.5) * 0.005,
      }));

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
        isPrompt && candidatePool.some((a) => a.type !== 'CANCEL_COST_PROMPT');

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
                  !targetCard.effects.toLowerCase().includes('draw ');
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

            // Arena 12B Self-Wipe + Crowd-Refill Finisher (Desperation Dinosaur) & 8C/12B Bomb Reservation:
            if (isArenaCrowdRefillFinisher) {
              const fromP = fromState.players[actor];
              const toP = toState.players[actor];
              const ownHadBigFrontBoss = fromP.frontSlots.some(
                (b) =>
                  b !== null &&
                  !isBoardCardInactive(b) &&
                  (getEffectiveBoardAtk(fromState, actor, b) ?? 0) >= 5
              );
              if (ownHadBigFrontBoss) {
                s -= 18.0;
              } else {
                const eligibleDiscardForCrowds = toP.discard.filter(
                  (c) => !c.isMpCard && c.faceState !== 'VOID'
                ).length;
                const backCap = getRowSlotCapacity(toState, toP, 'back');
                const refillCrowds = Math.min(8, backCap, eligibleDiscardForCrowds);
                const finisherReadyInFront = toP.frontSlots.some(
                  (b) =>
                    b !== null &&
                    !b.exhausted &&
                    !isBoardCardInactive(b) &&
                    isArenaSelfWipeCrowdRefillFinisher(b.card)
                );
                const attackLocked =
                  toP.cannotAttackUntilStartOf !== null || toP.kingdomSkippedBattleAndDraw;
                if (fromState.phase === 'G' && finisherReadyInFront && !attackLocked) {
                  s +=
                    refillCrowds *
                      4.85 *
                      genome.weights.arenaCrowdWeight *
                      genome.weights.arenaWeight +
                    16.5;
                } else {
                  s +=
                    refillCrowds *
                      3.65 *
                      genome.weights.arenaCrowdWeight *
                      genome.weights.arenaWeight +
                    14.0;
                }
              }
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

            // Enshroud board-cast & OB1 draw-spell cannibalization guards in rollout:
            if (playedFace && !act.asPurityToken) {
              const fromP = fromState.players[actor];
              const toP = toState.players[actor];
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
          }

          // 5. Anti-Drone-Spam Combat Focus in rollout (including gang-up):
          //    do NOT attack a 0-ATK passive Drone Cannon while killable enemy 1/1 Drones or <=2 HP Collectors remain!
          if (act.type === 'DECLARE_ATTACK' && act.targetInstanceId !== null) {
            const tgtF = findBoardInstance(fromState, act.targetInstanceId);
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
            if (act.ruleId === 'ARENA_D_SIDELINE' && !playerWantsArenaCrowds(fromState, actor)) {
              s -= 14.0;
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

        // Enshroud `(Hand)` Combat-fog discipline across BOTH main-turn and Reply-window rollouts:
        if (!isPrompt && act.type === 'ACTIVATE_HAND_ABILITY') {
          const hCard = fromState.players[actor].hand[act.handIndex];
          if (hCard && isHandBattleDamageFogCard(hCard)) {
            const fromP = fromState.players[actor];
            const oppId = otherPlayer(actor);
            if (
              fromState.activePlayer === actor ||
              fromState.phase !== 'C' ||
              fromP.preventBattleDamageUntilStart
            ) {
              s -= 18.0;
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
        }

        if (isReply && act.type === 'PASS_PRIORITY') {
          s += replyPassBias;
        }
        if (isPrompt && act.type === 'CANCEL_COST_PROMPT' && hasNonCancelPromptOption) {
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
          } else if (cont.kind === 'PLAY_FROM_HAND_OBLITERATE') {
            const pre = preScorePromptAction(fromState, actor, act, cardCatalog, genome, matchup);
            if (pre < 0) {
              s -= 14.0;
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

        // Avoid phase-boundary horizon distortion (free S->D draw or E->Opponent turn drop)
        if (!isPrompt && !isReply && (act.type === 'ADVANCE_PHASE' || act.type === 'PASS_GS_USE')) {
          rawStateScore = baselineScore + 0.15;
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
        state.players.P1.frontSlots.filter(Boolean).length +
        state.players.P1.backSlots.filter(Boolean).length +
        state.players.P2.frontSlots.filter(Boolean).length +
        state.players.P2.backSlots.filter(Boolean).length;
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
            maxPromptSteps: Math.min(3, rolloutOpts.maxPromptSteps),
          };

          for (let bIdx = 0; bIdx < toExpand.length; bIdx++) {
            const branch = toExpand[bIdx];
            const s1 = branch.rolloutState!;
            const { actor: actor2, actions: legal2 } = getLegalActions(s1, cardCatalog);
            if (actor2 !== actor || legal2.length <= 1) continue;

            const nonPass2 = legal2.filter(
              (a) => !isBaselineAction(a) && a.type !== 'CANCEL_COST_PROMPT'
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
