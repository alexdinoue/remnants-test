import type { CardDefinition } from '../../engine/types';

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
  return genome.cardPriors[normalizeCardPriorKey(card.name)];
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
    // Kingdom core ramp/draw engines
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
      boardEngineBonus: -1.5,
      handKeepBonus: -1.8,
      buryFodderBonus: 2.5,
      mulliganPriority: -5.0,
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
      boardEngineBonus: 4.2,
      handKeepBonus: 2.2,
      mulliganPriority: 6.0,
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
    // Gene Hunters fragile Back engine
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
  },
};

/**
 * Gen-008: Validated champion from the Generational Bot Lab (Pass 1 + Coach Pass + Pass 2).
 * Promoted from gen-006 on disjoint validation (57.1% vs gen-006, 78.3% vs heuristic on core 6 decks,
 * 54.3% vs gen-000-baseline, 52.9% vs gen-001-guideline; Elo 1548.2).
 */
export const CHAMPION_GENOME: BotGenome = {
  version: 1,
  id: 'gen-008',
  generation: 8,
  parentId: 'gen-006',
  notes:
    'Promoted gen 8 from gen-006: val 57.1% vs champ, 78.3% vs heuristic, Elo=1548.2, deadEndPen=132.5 vs 109.5.',
  weights: {
    lifeWeight: 1,
    oppLifeThreatMult: 1.102,
    boardWeight: 1.05,
    oppBoardThreatMult: 0.967,
    handWeight: 0.916,
    lethalUrgency: 1.15,
    dangerHpUrgency: 1,
    faceVsBoardAggroBonus: 0.845,
    replyGreedWeight: 1.057,
    altarLossAvoidance: 1.063,
    selfBoardPreservation: 0.962,
    mulliganCurveWeight: 8.5,
    mulliganEngineWeight: 5.474,
    mulliganDeadHighPenalty: 4.8,
    kingdomWeight: 1.188,
    kingdomOrphanSUsePenalty: 18,
    kingdomEarlyLevelBonus: 3.2,
    sorcerersWeight: 1.023,
    sorcerersEarlyDrawGreed: 2.834,
    sorcerersCycleLoopPenalty: 6.383,
    sorcerersSpentBlockerMpBonus: 3.348,
    arenaWeight: 1.05,
    arenaCrowdWeight: 1.048,
    arenaOpponentTurnBankBonus: 2.2,
    arenaBlitzCrowdCap: 2,
    machinesWeight: 1.05,
    machinesMaterialHoardPenalty: 2.5,
    machinesDroneWeight: 1.405,
    machinesInitAccelBonus: 2.062,
    chronitesWeight: 0.85,
    chronitesFullRowAgePenalty: 8.5,
    chronitesEarlyDrawBonus: 2.559,
    reanimatorsWeight: 1.05,
    reanimatorsLivingBuryBonus: 3.954,
    reanimatorsDiscardPlayableFodderBonus: 3.2,
    reanimatorsReshuffleRiskPenalty: 16.042,
    geneHuntersWeight: 1.242,
    geneBackEnginePlacementBonus: 3.808,
    geneBlindAbsorbPenalty: 3.988,
    geneHuskPopoutInsurance: 2.017,
    zalWeight: 1,
    zalEngineSetupBonus: 2.732,
    zalControlTargetBonus: 2.446,
  },
  search: {
    beamWidth: 8,
    promptBeamWidth: 6,
    maxPromptSteps: 4,
    maxStackSteps: 6,
    macroPromptBeam: 3,
  },
  cardPriors: {
    'altar of desire': {
      boardEngineBonus: 1.479,
      handKeepBonus: 0.5,
      mulliganPriority: -2.853,
      avoidSelfLossRisk: true,
    },
    assistant: {
      boardEngineBonus: 3.5,
      handKeepBonus: 2,
      mulliganPriority: 6,
    },
    'chronite commander': {
      boardEngineBonus: 6,
      handKeepBonus: 2.85,
      mulliganPriority: 7.558,
    },
    'chronite guide': {
      boardEngineBonus: 3.536,
      handKeepBonus: 2.4,
      mulliganPriority: 8.12,
    },
    collector: {
      boardEngineBonus: 6.742,
      handKeepBonus: 3.998,
      mulliganPriority: 11.881,
    },
    conjure: {
      boardEngineBonus: 3.5,
      handKeepBonus: 2.2,
      mulliganPriority: 6.5,
    },
    'cursed ritualist': {
      boardEngineBonus: 4.713,
      handKeepBonus: 2.2,
      mulliganPriority: 6.5,
    },
    'drone cannon': {
      boardEngineBonus: 4.2,
      handKeepBonus: 1.887,
      mulliganPriority: 6,
    },
    'gene converter': {
      boardEngineBonus: 5.823,
      handKeepBonus: 3.2,
      mulliganPriority: 10.083,
      fragileBackEngine: true,
    },
    'immortal construct': {
      boardEngineBonus: 4.737,
      handKeepBonus: 2.079,
      mulliganPriority: 5.451,
    },
    'immortal mausoleum': {
      boardEngineBonus: 8.288,
      handKeepBonus: 2.749,
      mulliganPriority: 11.129,
    },
    jumpstart: {
      boardEngineBonus: 3.5,
      handKeepBonus: 3.2,
      mulliganPriority: 12,
    },
    'mana battery': {
      boardEngineBonus: 5.5,
      handKeepBonus: 3.4,
      mulliganPriority: 10.852,
    },
    overload: {
      boardEngineBonus: 4.5,
      handKeepBonus: 3,
      mulliganPriority: 10.154,
    },
    quarry: {
      boardEngineBonus: 4.336,
      handKeepBonus: 2.395,
      mulliganPriority: 8.537,
    },
    reconstitute: {
      boardEngineBonus: -1.334,
      handKeepBonus: -1.419,
      buryFodderBonus: 2.376,
      mulliganPriority: -5,
    },
    'repair spire': {
      boardEngineBonus: 5.5,
      handKeepBonus: 2.8,
      mulliganPriority: 9.5,
    },
    'roaming researcher': {
      boardEngineBonus: 4.2,
      handKeepBonus: 2.001,
      mulliganPriority: 7,
      fragileBackEngine: true,
    },
    wealth: {
      boardEngineBonus: 4.8,
      handKeepBonus: 2.771,
      mulliganPriority: 8.5,
    },
  },
};

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

function round3(val: number): number {
  return Math.round(val * 1000) / 1000;
}

export interface MutateGenomeOptions {
  generation: number;
  id: string;
  mutationRate?: number;
  mutationScale?: number;
  notes?: string;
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

  const nextWeights: BotGenomeWeights = { ...parent.weights };
  const weightKeys = Object.keys(WEIGHT_BOUNDS) as Array<keyof BotGenomeWeights>;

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
  const priorKeys = Object.keys(parent.cardPriors).sort();
  for (let i = 0; i < priorKeys.length; i++) {
    const k = priorKeys[i];
    const orig = parent.cardPriors[k];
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
  };
}
