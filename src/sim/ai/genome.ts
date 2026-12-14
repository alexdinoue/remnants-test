import championGenomeRaw from '../../../data/ai/champion.json';
import gen002GenomeRaw from '../../../data/ai/gen-002.json';
import gen006GenomeRaw from '../../../data/ai/gen-006.json';
import gen008GenomeRaw from '../../../data/ai/gen-008.json';
import gen011GenomeRaw from '../../../data/ai/gen-011.json';
import gen017GenomeRaw from '../../../data/ai/gen-017.json';
import gen022GenomeRaw from '../../../data/ai/gen-022.json';
import gen030GenomeRaw from '../../../data/ai/gen-030.json';
import gen032GenomeRaw from '../../../data/ai/gen-032.json';
import gen035GenomeRaw from '../../../data/ai/gen-035.json';
import gen042GenomeRaw from '../../../data/ai/gen-042.json';
import gen043GenomeRaw from '../../../data/ai/gen-043.json';
import type { CardDefinition } from '../../engine/types';
import type { DeckArchetype } from './archetype';

export interface CardPrior {
  /** Extra board presence value for protecting/prioritizing key engine cards */
  boardEngineBonus?: number;
  /** Extra hand keep value (or negative for cards best buried/mulliganed away) */
  handKeepBonus?: number;
  /** Bonus when selected as Bury/discard fodder (positive = eager to bury/discard) */
  buryFodderBonus?: number;
  /** Priority boost during Mulligan (positive = aggressively keep, negative = mulligan away) */
  mulliganPriority?: number;
  /** True for cards whose 0-DUR / trigger condition can cause an instant self-loss (e.g., Altar of Desire) */
  avoidSelfLossRisk?: boolean;
  /** True for Any-row / utility engines that belong in Back rather than Front */
  fragileBackEngine?: boolean;
}

export interface BotGenomeWeights {
  // Global evaluation multipliers
  lifeWeight: number;
  oppLifeThreatMult: number;
  boardWeight: number;
  oppBoardThreatMult: number;
  handWeight: number;
  lethalUrgency: number;

  // Matchup & Designer-guideline global knobs
  dangerHpUrgency: number;
  faceVsBoardAggroBonus: number;
  replyGreedWeight: number;
  altarLossAvoidance: number;
  selfBoardPreservation: number;

  // Mulligan knobs
  mulliganCurveWeight: number;
  mulliganEngineWeight: number;
  mulliganDeadHighPenalty: number;

  // Kingdom
  kingdomWeight: number;
  kingdomOrphanSUsePenalty: number;
  kingdomEarlyLevelBonus: number;

  // Sorcerers
  sorcerersWeight: number;
  sorcerersEarlyDrawGreed: number;
  sorcerersCycleLoopPenalty: number;
  sorcerersSpentBlockerMpBonus: number;

  // Arena
  arenaWeight: number;
  arenaCrowdWeight: number;
  arenaOpponentTurnBankBonus: number;
  arenaBlitzCrowdCap: number;

  // Machines
  machinesWeight: number;
  machinesMaterialHoardPenalty: number;
  machinesDroneWeight: number;
  machinesInitAccelBonus: number;

  // Chronites
  chronitesWeight: number;
  chronitesFullRowAgePenalty: number;
  chronitesEarlyDrawBonus: number;

  // Reanimators
  reanimatorsWeight: number;
  reanimatorsLivingBuryBonus: number;
  reanimatorsDiscardPlayableFodderBonus: number;
  reanimatorsReshuffleRiskPenalty: number;

  // Gene Hunters
  geneHuntersWeight: number;
  geneBackEnginePlacementBonus: number;
  geneBlindAbsorbPenalty: number;
  geneHuskPopoutInsurance: number;

  // Zal
  zalWeight: number;
  zalEngineSetupBonus: number;
  zalControlTargetBonus: number;
}

export interface BotGenomeSearch {
  beamWidth: number;
  promptBeamWidth: number;
  maxPromptSteps: number;
  maxStackSteps: number;
  macroPromptBeam: number;
  /** Number of top ply-1 branches expanded by the 2-ply turn sequencer (defaults to 3) */
  turnSeqBeam?: number;
  /** Number of top ply-2 follow-up actions simulated per expanded branch (defaults to 2) */
  ply2Beam?: number;
}

export interface BotGenome {
  version: number;
  id: string;
  generation: number;
  parentId: string | null;
  notes: string;
  weights: BotGenomeWeights;
  search: BotGenomeSearch;
  /**
   * Keyed by card ID (e.g. "MC002") OR normalized lowercase card name (e.g. "jumpstart").
   * Looked up dynamically via `lookupCardPrior` so evaluator/bot code stays card-ID-free.
   */
  cardPriors: Record<string, CardPrior>;
  /**
   * Optional per-archetype weight overrides (`BLITZ_AGRO`, `AGRO_MIDRANGE`, `PING`, `SCALER`, `GIMMICK`).
   * Applied automatically at runtime for ANY 40-card deck (including brand-new custom brews!)
   * based on `classifyDeckProfile`, eliminating single-vector aggro-vs-scaler compromises.
   */
  archetypeWeights?: Partial<Record<DeckArchetype, Partial<BotGenomeWeights>>>;
  /**
   * Optional per-deck specialist weight overrides keyed by deck ID or normalized deck name.
   */
  deckWeights?: Record<string, Partial<BotGenomeWeights>>;
}

export const WEIGHT_BOUNDS: Record<keyof BotGenomeWeights, [number, number]> = {
  lifeWeight: [0.4, 2.2],
  oppLifeThreatMult: [0.7, 1.8],
  boardWeight: [0.4, 2.2],
  oppBoardThreatMult: [0.7, 1.8],
  handWeight: [0.3, 2.2],
  lethalUrgency: [0.4, 2.5],

  dangerHpUrgency: [0.0, 2.5],
  faceVsBoardAggroBonus: [0.0, 2.5],
  replyGreedWeight: [0.0, 2.5],
  altarLossAvoidance: [0.0, 3.0],
  selfBoardPreservation: [0.0, 2.5],

  mulliganCurveWeight: [2.0, 16.0],
  mulliganEngineWeight: [1.0, 12.0],
  mulliganDeadHighPenalty: [1.0, 10.0],

  kingdomWeight: [0.4, 2.2],
  kingdomOrphanSUsePenalty: [0.0, 35.0],
  kingdomEarlyLevelBonus: [0.0, 8.0],

  sorcerersWeight: [0.4, 2.2],
  sorcerersEarlyDrawGreed: [0.0, 8.0],
  sorcerersCycleLoopPenalty: [0.0, 18.0],
  sorcerersSpentBlockerMpBonus: [0.0, 8.0],

  arenaWeight: [0.4, 2.2],
  arenaCrowdWeight: [0.4, 2.2],
  arenaOpponentTurnBankBonus: [0.0, 6.0],
  arenaBlitzCrowdCap: [1.0, 4.0],

  machinesWeight: [0.4, 2.2],
  machinesMaterialHoardPenalty: [0.0, 8.0],
  machinesDroneWeight: [0.5, 2.6],
  machinesInitAccelBonus: [0.0, 8.0],

  chronitesWeight: [0.4, 2.2],
  chronitesFullRowAgePenalty: [0.0, 20.0],
  chronitesEarlyDrawBonus: [0.0, 8.0],

  reanimatorsWeight: [0.4, 2.2],
  reanimatorsLivingBuryBonus: [0.0, 10.0],
  reanimatorsDiscardPlayableFodderBonus: [0.0, 8.0],
  reanimatorsReshuffleRiskPenalty: [0.0, 30.0],

  geneHuntersWeight: [0.4, 2.2],
  geneBackEnginePlacementBonus: [0.0, 8.0],
  geneBlindAbsorbPenalty: [0.0, 10.0],
  geneHuskPopoutInsurance: [0.0, 6.0],

  zalWeight: [0.4, 2.2],
  zalEngineSetupBonus: [0.0, 8.0],
  zalControlTargetBonus: [0.0, 8.0],
};

export function normalizeCardPriorKey(nameOrId: string): string {
  return nameOrId.trim().toLowerCase().replace(/\s+/g, ' ');
}

export function lookupCardPrior(
  genome: BotGenome,
  card: Pick<CardDefinition, 'id' | 'name'>
): CardPrior | undefined {
  const byId = genome.cardPriors[card.id];
  if (byId) return byId;
  const norm = normalizeCardPriorKey(card.name);
  const byName = genome.cardPriors[norm];
  if (byName) {
    // Unban legacy Stage-1 negative Reconstitute prior on Gen-035+ now that E (Exh): Drain 3 -> Oblivion-to-Hand is coached
    if (norm === 'reconstitute' && (byName.boardEngineBonus ?? 0) < 0 && genome.generation >= 35) {
      return GUIDELINE_GENOME.cardPriors[norm];
    }
    // Sync pre-Patch-2 Drone Cannon (2 DMG -> 1 DMG) prior on Gen <= 43 genomes
    if (norm === 'drone cannon' && (byName.boardEngineBonus ?? 0) > 3.2 && genome.generation <= 43) {
      return GUIDELINE_GENOME.cardPriors[norm];
    }
    return byName;
  }
  if (genome.generation >= 1) {
    return GUIDELINE_GENOME.cardPriors[card.id] ?? GUIDELINE_GENOME.cardPriors[norm];
  }
  return undefined;
}

/**
 * Gen-000: Preserves Phase 1 HybridBot weights as a clean benchmark baseline.
 */
export const BASELINE_GENOME: BotGenome = {
  version: 1,
  id: 'gen-000-baseline',
  generation: 0,
  parentId: null,
  notes: 'Phase 1 baseline weights preserved for A/B and generational benchmarking.',
  weights: {
    lifeWeight: 1.0,
    oppLifeThreatMult: 1.05,
    boardWeight: 1.0,
    oppBoardThreatMult: 1.05,
    handWeight: 1.0,
    lethalUrgency: 1.0,

    dangerHpUrgency: 0.0,
    faceVsBoardAggroBonus: 0.0,
    replyGreedWeight: 0.0,
    altarLossAvoidance: 0.0,
    selfBoardPreservation: 0.0,

    mulliganCurveWeight: 8.0,
    mulliganEngineWeight: 3.5,
    mulliganDeadHighPenalty: 4.5,

    kingdomWeight: 1.0,
    kingdomOrphanSUsePenalty: 0.0,
    kingdomEarlyLevelBonus: 0.0,

    sorcerersWeight: 1.0,
    sorcerersEarlyDrawGreed: 0.0,
    sorcerersCycleLoopPenalty: 0.0,
    sorcerersSpentBlockerMpBonus: 0.0,

    arenaWeight: 1.0,
    arenaCrowdWeight: 1.0,
    arenaOpponentTurnBankBonus: 0.0,
    arenaBlitzCrowdCap: 4.0,

    machinesWeight: 1.0,
    machinesMaterialHoardPenalty: 0.0,
    machinesDroneWeight: 1.0,
    machinesInitAccelBonus: 0.0,

    chronitesWeight: 1.0,
    chronitesFullRowAgePenalty: 0.0,
    chronitesEarlyDrawBonus: 0.0,

    reanimatorsWeight: 1.0,
    reanimatorsLivingBuryBonus: 0.0,
    reanimatorsDiscardPlayableFodderBonus: 0.0,
    reanimatorsReshuffleRiskPenalty: 0.0,

    geneHuntersWeight: 1.0,
    geneBackEnginePlacementBonus: 0.0,
    geneBlindAbsorbPenalty: 0.0,
    geneHuskPopoutInsurance: 0.0,

    zalWeight: 1.0,
    zalEngineSetupBonus: 0.0,
    zalControlTargetBonus: 0.0,
  },
  search: {
    beamWidth: 8,
    promptBeamWidth: 6,
    maxPromptSteps: 4,
    maxStackSteps: 6,
    macroPromptBeam: 3,
  },
  cardPriors: {},
};

/**
 * Gen-001: Incorporates designer strategic priorities from docs/AI_GUIDELINES.md.
 */
export const GUIDELINE_GENOME: BotGenome = {
  version: 1,
  id: 'gen-001-guideline',
  generation: 1,
  parentId: 'gen-000-baseline',
  notes: 'Initial designer-guideline genome incorporating docs/AI_GUIDELINES.md priorities.',
  weights: {
    lifeWeight: 1.0,
    oppLifeThreatMult: 1.08,
    boardWeight: 1.05,
    oppBoardThreatMult: 1.08,
    handWeight: 1.05,
    lethalUrgency: 1.15,

    dangerHpUrgency: 1.0,
    faceVsBoardAggroBonus: 1.0,
    replyGreedWeight: 1.0,
    altarLossAvoidance: 1.0,
    selfBoardPreservation: 1.0,

    mulliganCurveWeight: 8.5,
    mulliganEngineWeight: 5.5,
    mulliganDeadHighPenalty: 4.8,

    kingdomWeight: 1.05,
    kingdomOrphanSUsePenalty: 18.0,
    kingdomEarlyLevelBonus: 3.2,

    sorcerersWeight: 1.05,
    sorcerersEarlyDrawGreed: 2.8,
    sorcerersCycleLoopPenalty: 6.5,
    sorcerersSpentBlockerMpBonus: 2.6,

    arenaWeight: 1.05,
    arenaCrowdWeight: 1.05,
    arenaOpponentTurnBankBonus: 2.2,
    arenaBlitzCrowdCap: 2.0,

    machinesWeight: 1.05,
    machinesMaterialHoardPenalty: 2.5,
    machinesDroneWeight: 1.4,
    machinesInitAccelBonus: 2.2,

    chronitesWeight: 1.05,
    chronitesFullRowAgePenalty: 8.5,
    chronitesEarlyDrawBonus: 2.4,

    reanimatorsWeight: 1.05,
    reanimatorsLivingBuryBonus: 3.8,
    reanimatorsDiscardPlayableFodderBonus: 3.2,
    reanimatorsReshuffleRiskPenalty: 14.0,

    geneHuntersWeight: 1.05,
    geneBackEnginePlacementBonus: 3.0,
    geneBlindAbsorbPenalty: 3.5,
    geneHuskPopoutInsurance: 2.2,

    zalWeight: 1.0,
    zalEngineSetupBonus: 2.4,
    zalControlTargetBonus: 2.2,
  },
  search: {
    beamWidth: 8,
    promptBeamWidth: 6,
    maxPromptSteps: 4,
    maxStackSteps: 6,
    macroPromptBeam: 3,
  },
  cardPriors: {
    // Kingdom core ramp/draw engines & late-game closers
    quarry: {
      boardEngineBonus: 4.5,
      handKeepBonus: 2.6,
      mulliganPriority: 8.5,
    },
    wealth: {
      boardEngineBonus: 4.8,
      handKeepBonus: 2.8,
      mulliganPriority: 8.5,
    },
    keep: {
      boardEngineBonus: 5.2,
      handKeepBonus: 3.0,
      mulliganPriority: 6.5,
    },
    castle: {
      boardEngineBonus: 5.8,
      handKeepBonus: 3.0,
      mulliganPriority: -3.0,
    },
    firestorm: {
      boardEngineBonus: 6.5,
      handKeepBonus: 3.5,
      mulliganPriority: -3.5,
    },
    // Sorcerers core cheat-MP & draw engines
    'mana battery': {
      boardEngineBonus: 5.5,
      handKeepBonus: 3.4,
      mulliganPriority: 11.0,
    },
    overload: {
      boardEngineBonus: 4.5,
      handKeepBonus: 3.0,
      mulliganPriority: 9.5,
    },
    conjure: {
      boardEngineBonus: 3.5,
      handKeepBonus: 2.2,
      mulliganPriority: 6.5,
    },
    assistant: {
      boardEngineBonus: 3.5,
      handKeepBonus: 2.0,
      mulliganPriority: 6.0,
    },
    'immortal construct': {
      boardEngineBonus: 4.5,
      handKeepBonus: 2.2,
      mulliganPriority: 5.5,
    },
    reconstitute: {
      boardEngineBonus: 2.2,
      handKeepBonus: 1.8,
      buryFodderBonus: 0,
      mulliganPriority: 1.5,
    },
    enshroud: {
      boardEngineBonus: 2.0,
      handKeepBonus: 2.8,
      mulliganPriority: 3.5,
    },
    lockdown: {
      boardEngineBonus: 3.2,
      handKeepBonus: 2.6,
      mulliganPriority: 4.5,
    },
    numb: {
      boardEngineBonus: 2.4,
      handKeepBonus: 2.2,
      mulliganPriority: 4.5,
    },
    // Zal core disruption, discount, & draw engines
    subjugate: {
      boardEngineBonus: 1.5,
      handKeepBonus: 3.0,
      mulliganPriority: 8.5,
    },
    outlaw: {
      boardEngineBonus: 4.2,
      handKeepBonus: 2.8,
      mulliganPriority: 7.5,
      fragileBackEngine: true,
    },
    manipulate: {
      boardEngineBonus: 4.5,
      handKeepBonus: 2.8,
      mulliganPriority: 6.5,
      fragileBackEngine: true,
    },
    'zal monolith': {
      boardEngineBonus: 4.6,
      handKeepBonus: 2.8,
      mulliganPriority: 6.5,
    },
    'zal generator': {
      boardEngineBonus: 4.8,
      handKeepBonus: 3.0,
      mulliganPriority: 9.0,
      fragileBackEngine: true,
    },
    'zal home': {
      boardEngineBonus: 4.4,
      handKeepBonus: 2.6,
      mulliganPriority: 8.5,
      fragileBackEngine: true,
    },
    'zal monument': {
      boardEngineBonus: 4.4,
      handKeepBonus: 2.6,
      mulliganPriority: 7.0,
      fragileBackEngine: true,
    },
    materialize: {
      boardEngineBonus: 3.6,
      handKeepBonus: 3.2,
      mulliganPriority: 9.5,
      fragileBackEngine: true,
    },
    'zal mystic': {
      boardEngineBonus: 1.8,
      handKeepBonus: 2.4,
      mulliganPriority: 8.5,
      fragileBackEngine: true,
    },
    'experiment: purity': {
      boardEngineBonus: 4.6,
      handKeepBonus: 3.4,
      mulliganPriority: 12.0,
      fragileBackEngine: true,
    },
    'experiment: chimera': {
      boardEngineBonus: 4.5,
      handKeepBonus: 3.2,
      mulliganPriority: 8.5,
    },
    'experiment: mirror': {
      boardEngineBonus: 3.6,
      handKeepBonus: 2.8,
      mulliganPriority: 5.5,
    },
    'zal arena': {
      boardEngineBonus: 4.2,
      handKeepBonus: 2.6,
      mulliganPriority: 6.5,
      fragileBackEngine: true,
    },
    'zal teleporter': {
      boardEngineBonus: 3.8,
      handKeepBonus: 2.4,
      mulliganPriority: 6.0,
      fragileBackEngine: true,
    },
    'zal merchant': {
      boardEngineBonus: 4.4,
      handKeepBonus: 3.4,
      mulliganPriority: 9.0,
      fragileBackEngine: true,
    },
    noble: {
      boardEngineBonus: 4.4,
      handKeepBonus: 3.0,
      mulliganPriority: 5.0,
    },
    'zal watchtower': {
      boardEngineBonus: 3.8,
      handKeepBonus: 2.4,
      mulliganPriority: 7.0,
      fragileBackEngine: true,
    },
    'zal barracks': {
      boardEngineBonus: 4.4,
      handKeepBonus: 2.6,
      mulliganPriority: 7.5,
      fragileBackEngine: true,
    },
    acquire: {
      boardEngineBonus: 3.4,
      handKeepBonus: 2.5,
      mulliganPriority: 6.5,
      fragileBackEngine: true,
    },
    // Machines core early setup engines
    jumpstart: {
      boardEngineBonus: 3.5,
      handKeepBonus: 3.2,
      mulliganPriority: 12.0,
    },
    collector: {
      boardEngineBonus: 6.5,
      handKeepBonus: 3.4,
      mulliganPriority: 11.5,
    },
    'repair spire': {
      boardEngineBonus: 5.5,
      handKeepBonus: 2.8,
      mulliganPriority: 9.5,
    },
    'drone cannon': {
      boardEngineBonus: 2.8,
      handKeepBonus: 1.6,
      mulliganPriority: 4.2,
    },
    // Chronites core stat/Herald engine
    'chronite commander': {
      boardEngineBonus: 6.0,
      handKeepBonus: 3.0,
      mulliganPriority: 8.0,
    },
    'chronite guide': {
      boardEngineBonus: 3.8,
      handKeepBonus: 2.4,
      mulliganPriority: 8.0,
    },
    // Reanimators core engine & self-loss risk
    'immortal mausoleum': {
      boardEngineBonus: 7.5,
      handKeepBonus: 3.2,
      mulliganPriority: 10.0,
    },
    'altar of desire': {
      boardEngineBonus: 1.5,
      handKeepBonus: 0.5,
      mulliganPriority: -3.0,
      avoidSelfLossRisk: true,
    },
    'cursed ritualist': {
      boardEngineBonus: 4.2,
      handKeepBonus: 2.2,
      mulliganPriority: 6.5,
    },
    // Arena ramp, tempo, tutors, & extra-combat finishers
    'desperation dinosaur': {
      boardEngineBonus: 7.4,
      handKeepBonus: 4.2,
      mulliganPriority: -1.5,
    },
    'fan favorite': {
      boardEngineBonus: 5.8,
      handKeepBonus: 3.6,
      mulliganPriority: -1.0,
    },
    'comeback champ': {
      boardEngineBonus: 4.8,
      handKeepBonus: 3.3,
      mulliganPriority: 2.0,
    },
    'crowd-fueled fighter': {
      boardEngineBonus: 6.2,
      handKeepBonus: 3.6,
      mulliganPriority: -1.0,
    },
    'noxious grappler': {
      boardEngineBonus: 4.2,
      handKeepBonus: 2.8,
      mulliganPriority: 1.0,
    },
    'halftime show': {
      boardEngineBonus: 3.0,
      handKeepBonus: 2.8,
      mulliganPriority: 0.5,
    },
    'solo champion': {
      boardEngineBonus: 4.4,
      handKeepBonus: 2.8,
      mulliganPriority: 3.0,
    },
    'encore chant': {
      boardEngineBonus: 4.6,
      handKeepBonus: 2.6,
      mulliganPriority: 4.5,
      fragileBackEngine: true,
    },
    'connected combatant': {
      boardEngineBonus: 0.2,
      handKeepBonus: 3.0,
      mulliganPriority: 5.5,
    },
    'send in the clowns': {
      boardEngineBonus: 0.5,
      handKeepBonus: 2.8,
      mulliganPriority: 1.0,
    },
    'cheap shotter': {
      boardEngineBonus: 1.2,
      handKeepBonus: 2.8,
      mulliganPriority: 5.5,
    },
    'crowd drawer': {
      boardEngineBonus: 2.2,
      handKeepBonus: 2.5,
      mulliganPriority: 6.0,
    },
    'beverage distributor': {
      boardEngineBonus: 3.8,
      handKeepBonus: 2.4,
      mulliganPriority: 5.5,
      fragileBackEngine: true,
    },
    'event organizer': {
      boardEngineBonus: 0.2,
      handKeepBonus: 2.5,
      mulliganPriority: 8.0,
    },
    'tired combatant': {
      boardEngineBonus: 0.3,
      handKeepBonus: 2.3,
      mulliganPriority: 7.5,
    },
    showoff: {
      boardEngineBonus: 2.4,
      handKeepBonus: 2.5,
      mulliganPriority: 8.0,
    },
    'combo partner': {
      boardEngineBonus: 0.4,
      handKeepBonus: 2.1,
      mulliganPriority: 6.5,
    },
    'knockout killjoy': {
      boardEngineBonus: 0.8,
      handKeepBonus: 2.3,
      mulliganPriority: 6.5,
    },
    'eager combatant': {
      boardEngineBonus: 0.2,
      handKeepBonus: 2.1,
      mulliganPriority: 7.0,
    },
    'tag partner': {
      boardEngineBonus: 0.6,
      handKeepBonus: 2.0,
      mulliganPriority: 6.5,
    },
    'taunting combatant': {
      boardEngineBonus: 1.4,
      handKeepBonus: 2.2,
      mulliganPriority: 5.0,
    },
    spoilsport: {
      boardEngineBonus: 2.6,
      handKeepBonus: 2.2,
      mulliganPriority: 7.5,
    },
    'rile crowd': {
      boardEngineBonus: 0.4,
      handKeepBonus: 2.2,
      mulliganPriority: 8.5,
      fragileBackEngine: true,
    },
    'excite crowd': {
      boardEngineBonus: 0.4,
      handKeepBonus: 2.2,
      mulliganPriority: 7.5,
      fragileBackEngine: true,
    },
    'give prize': {
      boardEngineBonus: 1.0,
      handKeepBonus: 2.2,
      mulliganPriority: 1.5,
    },
    // Gene Hunters core engines, Gene stacks, & durable hosts
    'gene converter': {
      boardEngineBonus: 6.0,
      handKeepBonus: 3.2,
      mulliganPriority: 10.0,
      fragileBackEngine: true,
    },
    'roaming researcher': {
      boardEngineBonus: 4.2,
      handKeepBonus: 2.4,
      mulliganPriority: 7.0,
      fragileBackEngine: true,
    },
    'replicating slimalgae': {
      boardEngineBonus: 5.2,
      handKeepBonus: 3.4,
      mulliganPriority: 10.5,
      fragileBackEngine: true,
    },
    'evergrowing dinomoss': {
      boardEngineBonus: 4.0,
      handKeepBonus: 2.5,
      mulliganPriority: 6.5,
    },
    'carnivorous fungus': {
      boardEngineBonus: 4.2,
      handKeepBonus: 2.5,
      mulliganPriority: 6.5,
    },
    'bio gel': {
      boardEngineBonus: 4.4,
      handKeepBonus: 2.4,
      mulliganPriority: 7.0,
      fragileBackEngine: true,
    },
    'gene vault': {
      boardEngineBonus: 4.0,
      handKeepBonus: 2.2,
      mulliganPriority: 6.0,
      fragileBackEngine: true,
    },
    'consumption cube': {
      boardEngineBonus: 5.0,
      handKeepBonus: 2.8,
      mulliganPriority: 7.5,
    },
    'creature launcher': {
      boardEngineBonus: 4.8,
      handKeepBonus: 2.6,
      mulliganPriority: 7.0,
      fragileBackEngine: true,
    },
    'queen beever': {
      boardEngineBonus: 5.4,
      handKeepBonus: 3.0,
      mulliganPriority: 9.5,
    },
    'amorphous mass': {
      boardEngineBonus: 1.6,
      handKeepBonus: 2.4,
      mulliganPriority: 5.0,
    },
  },
};

/**
 * Promoted Generational Bot Lab genomes imported statically from `data/ai/*.json`
 * (browser-bundle safe via Vite & tsx static JSON imports; zero `node:fs` / `node:path`).
 */
export const GEN_002_GENOME: BotGenome = gen002GenomeRaw as unknown as BotGenome;
export const GEN_006_GENOME: BotGenome = gen006GenomeRaw as unknown as BotGenome;
export const GEN_008_GENOME: BotGenome = gen008GenomeRaw as unknown as BotGenome;
export const GEN_011_GENOME: BotGenome = gen011GenomeRaw as unknown as BotGenome;
export const GEN_017_GENOME: BotGenome = gen017GenomeRaw as unknown as BotGenome;
export const GEN_022_GENOME: BotGenome = gen022GenomeRaw as unknown as BotGenome;
export const GEN_030_GENOME: BotGenome = gen030GenomeRaw as unknown as BotGenome;
export const GEN_032_GENOME: BotGenome = gen032GenomeRaw as unknown as BotGenome;
export const GEN_035_GENOME: BotGenome = gen035GenomeRaw as unknown as BotGenome;
export const GEN_042_GENOME: BotGenome = gen042GenomeRaw as unknown as BotGenome;
export const GEN_043_GENOME: BotGenome = gen043GenomeRaw as unknown as BotGenome;

/**
 * Active validated champion from the Generational Bot Lab, automatically synced
 * whenever `scripts/train-bots.ts` promotes a new `data/ai/champion.json`.
 */
export const CHAMPION_GENOME: BotGenome = championGenomeRaw as unknown as BotGenome;

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function round3(val: number): number {
  return Math.round(val * 1000) / 1000;
}

const effectiveGenomeCache = new WeakMap<BotGenome, Map<string, BotGenome>>();

/**
 * Resolves the effective `BotGenome` for a player's classified `DeckArchetype` (and optional `deckId`),
 * overlaying `genome.archetypeWeights[archetype]` and `genome.deckWeights[deckId]` with zero per-call
 * heap churn via WeakMap caching.
 */
export function resolveEffectiveGenome(
  genome: BotGenome,
  archetype?: DeckArchetype,
  deckId?: string
): BotGenome {
  const hasArch = Boolean(archetype && genome.archetypeWeights?.[archetype]);
  const normDeck = deckId ? normalizeCardPriorKey(deckId) : '';
  const slugDeck = normDeck
    ? 'playtest-' + normDeck.replace(/['’]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')
    : '';
  const deckOverride =
    deckId && genome.deckWeights
      ? genome.deckWeights[deckId] ?? genome.deckWeights[normDeck] ?? genome.deckWeights[slugDeck]
      : undefined;
  const hasDeck = Boolean(deckOverride);
  if (!hasArch && !hasDeck) {
    return genome;
  }

  const cacheKey = `${archetype ?? ''}|${normDeck}`;
  let perGenome = effectiveGenomeCache.get(genome);
  if (!perGenome) {
    perGenome = new Map<string, BotGenome>();
    effectiveGenomeCache.set(genome, perGenome);
  } else {
    const hit = perGenome.get(cacheKey);
    if (hit) return hit;
  }

  const mergedWeights: BotGenomeWeights = { ...genome.weights };
  const applyOverrides = (ov?: Partial<BotGenomeWeights>) => {
    if (!ov) return;
    for (const key of Object.keys(ov) as Array<keyof BotGenomeWeights>) {
      const val = ov[key];
      const bounds = WEIGHT_BOUNDS[key];
      if (typeof val === 'number' && Number.isFinite(val) && bounds) {
        mergedWeights[key] = clamp(val, bounds[0], bounds[1]);
      }
    }
  };

  if (archetype) {
    applyOverrides(genome.archetypeWeights?.[archetype]);
  }
  if (deckOverride) {
    applyOverrides(deckOverride);
  }

  const resolved: BotGenome = {
    ...genome,
    weights: mergedWeights,
  };
  perGenome.set(cacheKey, resolved);
  return resolved;
}

export interface MutateGenomeOptions {
  generation: number;
  id: string;
  mutationRate?: number;
  mutationScale?: number;
  notes?: string;
  /** When set, mutates ONLY `archetypeWeights[targetArchetype]` while freezing base weights & other archetypes */
  targetArchetype?: DeckArchetype;
  /** When set, mutates ONLY `deckWeights[targetDeckId]` while freezing base weights */
  targetDeckId?: string;
}

/**
 * Deterministic bounded genome mutator using ONLY the provided seeded `rng`.
 * Never produces NaN, Infinity, or out-of-bounds/negative-broken weights.
 */
export function mutateGenome(
  parent: BotGenome,
  rng: () => number,
  options?: MutateGenomeOptions
): BotGenome {
  const generation = options?.generation ?? parent.generation + 1;
  const id = options?.id ?? `gen-${String(generation).padStart(3, '0')}`;
  const mutationRate = clamp(options?.mutationRate ?? 0.25, 0.0, 1.0);
  const mutationScale = clamp(options?.mutationScale ?? 0.15, 0.01, 0.8);
  const weightKeys = Object.keys(WEIGHT_BOUNDS) as Array<keyof BotGenomeWeights>;

  // Specialist mode 1: targeted archetype weight override evolution
  if (options?.targetArchetype) {
    const arch = options.targetArchetype;
    const baseEffective = resolveEffectiveGenome(parent, arch).weights;
    const prevArchOverrides: Partial<BotGenomeWeights> = {
      ...(parent.archetypeWeights?.[arch] ?? {}),
    };
    for (let i = 0; i < weightKeys.length; i++) {
      const key = weightKeys[i];
      const [minVal, maxVal] = WEIGHT_BOUNDS[key];
      const cur = clamp(baseEffective[key], minVal, maxVal);
      if (rng() < mutationRate) {
        const noise = rng() + rng() - 1;
        const span = maxVal - minVal;
        const delta =
          Math.abs(cur) >= 0.5
            ? cur * noise * mutationScale
            : span * 0.15 * noise * mutationScale;
        prevArchOverrides[key] = round3(clamp(cur + delta, minVal, maxVal));
      }
    }
    return {
      ...parent,
      id,
      generation,
      parentId: parent.id,
      notes:
        options.notes ??
        `Archetype [${arch}] specialist mutated from ${parent.id} (rate=${mutationRate}, scale=${mutationScale})`,
      archetypeWeights: {
        ...(parent.archetypeWeights ?? {}),
        [arch]: prevArchOverrides,
      },
    };
  }

  // Specialist mode 2: targeted single-deck weight override evolution
  if (options?.targetDeckId) {
    const deckId = options.targetDeckId;
    const baseEffective = resolveEffectiveGenome(parent, undefined, deckId).weights;
    const prevDeckOverrides: Partial<BotGenomeWeights> = {
      ...(parent.deckWeights?.[deckId] ?? {}),
    };
    for (let i = 0; i < weightKeys.length; i++) {
      const key = weightKeys[i];
      const [minVal, maxVal] = WEIGHT_BOUNDS[key];
      const cur = clamp(baseEffective[key], minVal, maxVal);
      if (rng() < mutationRate) {
        const noise = rng() + rng() - 1;
        const span = maxVal - minVal;
        const delta =
          Math.abs(cur) >= 0.5
            ? cur * noise * mutationScale
            : span * 0.15 * noise * mutationScale;
        prevDeckOverrides[key] = round3(clamp(cur + delta, minVal, maxVal));
      }
    }
    return {
      ...parent,
      id,
      generation,
      parentId: parent.id,
      notes:
        options.notes ??
        `Deck [${deckId}] specialist mutated from ${parent.id} (rate=${mutationRate}, scale=${mutationScale})`,
      deckWeights: {
        ...(parent.deckWeights ?? {}),
        [deckId]: prevDeckOverrides,
      },
    };
  }

  const nextWeights: BotGenomeWeights = { ...parent.weights };

  for (let i = 0; i < weightKeys.length; i++) {
    const key = weightKeys[i];
    const [minVal, maxVal] = WEIGHT_BOUNDS[key];
    const cur = clamp(parent.weights[key], minVal, maxVal);
    if (rng() < mutationRate) {
      // Triangular noise in [-1, 1] centered around 0
      const noise = rng() + rng() - 1;
      const span = maxVal - minVal;
      const delta =
        Math.abs(cur) >= 0.5
          ? cur * noise * mutationScale
          : span * 0.15 * noise * mutationScale;
      nextWeights[key] = round3(clamp(cur + delta, minVal, maxVal));
    } else {
      nextWeights[key] = round3(cur);
    }
  }

  // Mutate search parameters at a lower rate and keep strict performance-safe bounds
  const nextSearch: BotGenomeSearch = { ...parent.search };
  if (rng() < mutationRate * 0.35) {
    const step = rng() < 0.5 ? -1 : 1;
    nextSearch.beamWidth = Math.round(clamp(parent.search.beamWidth + step, 5, 12));
  }
  if (rng() < mutationRate * 0.35) {
    const step = rng() < 0.5 ? -1 : 1;
    nextSearch.promptBeamWidth = Math.round(clamp(parent.search.promptBeamWidth + step, 4, 9));
  }
  nextSearch.maxPromptSteps = Math.round(clamp(nextSearch.maxPromptSteps, 2, 6));
  nextSearch.maxStackSteps = Math.round(clamp(nextSearch.maxStackSteps, 4, 8));
  nextSearch.macroPromptBeam = Math.round(clamp(nextSearch.macroPromptBeam, 2, 5));

  // Mutate numeric card priors gently
  const nextPriors: Record<string, CardPrior> = {};
  const priorKeys = Array.from(
    new Set([...Object.keys(GUIDELINE_GENOME.cardPriors), ...Object.keys(parent.cardPriors)])
  ).sort();
  for (let i = 0; i < priorKeys.length; i++) {
    const k = priorKeys[i];
    const rawOrig = parent.cardPriors[k] ?? GUIDELINE_GENOME.cardPriors[k];
    const orig =
      k === 'reconstitute' && (rawOrig.boardEngineBonus ?? 0) < 0
        ? GUIDELINE_GENOME.cardPriors.reconstitute
        : k === 'drone cannon' && (rawOrig.boardEngineBonus ?? 0) > 3.2 && parent.generation <= 43
          ? GUIDELINE_GENOME.cardPriors['drone cannon']
          : rawOrig;
    const copy: CardPrior = { ...orig };
    const priorNumericFields: Array<
      ['boardEngineBonus' | 'handKeepBonus' | 'buryFodderBonus' | 'mulliganPriority', number, number]
    > = [
      ['boardEngineBonus', -6, 14],
      ['handKeepBonus', -6, 8],
      ['buryFodderBonus', -6, 8],
      ['mulliganPriority', -10, 18],
    ];
    for (let f = 0; f < priorNumericFields.length; f++) {
      const [field, lo, hi] = priorNumericFields[f];
      const v = copy[field];
      if (typeof v === 'number' && rng() < mutationRate * 0.6) {
        const noise = rng() + rng() - 1;
        const delta = Math.max(0.8, Math.abs(v)) * noise * mutationScale;
        copy[field] = round3(clamp(v + delta, lo, hi));
      }
    }
    nextPriors[k] = copy;
  }

  return {
    version: parent.version,
    id,
    generation,
    parentId: parent.id,
    notes: options?.notes ?? `Mutated from ${parent.id} (rate=${mutationRate}, scale=${mutationScale})`,
    weights: nextWeights,
    search: nextSearch,
    cardPriors: nextPriors,
    ...(parent.archetypeWeights ? { archetypeWeights: structuredClone(parent.archetypeWeights) } : {}),
    ...(parent.deckWeights ? { deckWeights: structuredClone(parent.deckWeights) } : {}),
  };
}
