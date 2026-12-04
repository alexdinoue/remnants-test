import type {
  BoardRow,
  BoardTopology,
  CardDefinition,
  CardLegalityResult,
  FactionHookDescriptor,
  FactionId,
  LoyaltyAllocation,
  LoyaltyValidationResult,
  NonZalFactionId,
  ParsedCardCost,
  PlayerState,
} from './types';

export const NON_ZAL_FACTIONS: NonZalFactionId[] = [
  'Kingdom',
  'Sorcerers',
  'Machines',
  'Reanimators',
  'Arena',
  'Gene Hunters',
  'Chronites',
];

export const ALL_FACTIONS: FactionId[] = [...NON_ZAL_FACTIONS, 'Zal'];

export const MAX_LOYALTY_POINTS = 4;
export const DEFAULT_SLOTS_PER_ROW = 5;

/** Official faction colors from the Style Standards spreadsheet tab */
export const FACTION_COLORS: Record<FactionId, string> = {
  Sorcerers: '#920E1B',
  Kingdom: '#7A6867',
  Machines: '#10423A',
  'Gene Hunters': '#92388A',
  Reanimators: '#663416',
  Arena: '#D3411E',
  Chronites: '#3A101E',
  Zal: '#E2E8F0',
};

/** Official loyalty tier colors from the Style Standards spreadsheet tab */
export const LOYALTY_TIER_COLORS: Record<number, string> = {
  1: '#58B336',
  2: '#F3E60F',
  3: '#EA541B',
  4: '#E1081D',
};

export const FACTION_DESCRIPTORS: Record<FactionId, FactionHookDescriptor> = {
  Kingdom: {
    id: 'Kingdom',
    tagline: 'Level-gated mid-range army & fortified walls',
    resourceName: 'LV (Level)',
    summary:
      'Cards cost no mana but require global LV. Playing a card at or above current LV automatically levels you up at End phase.',
    implementedHooks: [
      'GS (Auto): Set LV to 1',
      'L4 S (Auto): Draw 1 at Start phase',
      'L2 S (Use): +1 LV, skipping draws & battles this turn',
      'Play gate: Block Kingdom cards with LV > current LV',
      'E (Auto) & E (Use): Auto-level or discard LV >= current LV to level up',
    ],
    pendingRulesTabs: ['Card-specific Shelter & Pay trigger scripting (Milestone #2)'],
  },
  Sorcerers: {
    id: 'Sorcerers',
    tagline: 'Facedown MP conversion & reusable spell engines',
    resourceName: 'MP (Magic Points)',
    summary:
      'Flip cards facedown into MP to fuel Drain spells and massive constructs. Spells reactivate when MP is attached.',
    implementedHooks: [
      'Loyalty LR validation (0–4) & MP cost verification',
      'L3 D (Auto): Draw 1 less card & natural discard reshuffle disabled',
      'Repliable spell SPD & Reply Chain verification',
    ],
    pendingRulesTabs: ['Attachment / Drain / Obliterate effect handlers (Milestone #2)'],
  },
  Machines: {
    id: 'Machines',
    tagline: 'Permanent Material (M) + volatile Power (P) & Drone swarms',
    resourceName: 'M (Material) / P (Power)',
    summary:
      'Accumulate permanent Material while juggling Power that clears each Start phase unless held in Store buildings. Drones bypass Front slot limits.',
    implementedHooks: [
      'L1 GS (Auto): Gain 2 Material',
      'S (Auto): Destroy all unstored Power; S (Use): +1 Material & +4 Power',
      'L3 D (Auto): Draw +1 card; L3 E (Auto): Hand limit reduced to 5',
      'L4 Deck-Reshuffle (OPT): Draw 4 on discard reshuffle',
    ],
    pendingRulesTabs: ['Store capacity, Discharge & Drone token creation (Milestone #2)'],
  },
  Reanimators: {
    id: 'Reanimators',
    tagline: 'Graveyard-as-hand Bury & Reanimate toolbox',
    resourceName: 'B (Bury / Discard)',
    summary:
      'Treat the discard pile as an active zone. Bury cards to summon 1-HP specialists, scaling hand-play caps per 8 cards in discard.',
    implementedHooks: [
      'Enforced Reanimator hand-play cap (2 + floor(discard / 8) per turn)',
      'Ordered Discard pile (newest top, oldest bottom) & automatic deck reshuffle',
      'L2 Turn 1 start-of-turn discard reminder/hook',
    ],
    pendingRulesTabs: ['Living, Bury, Return & Reanimate card scripting (Milestone #2)'],
  },
  Arena: {
    id: 'Arena',
    tagline: 'Crowd-fueled Cheers & Boos bloodsport spectacle',
    resourceName: 'C (Cheers) / B (Boos)',
    summary:
      'Restricted active Front fighter cap (1 at L1–L2, 3 at L3–L4). Destroying enemy units earns Cheers; losing your own earns Boos.',
    implementedHooks: [
      'Board topology hook: Enforces 1 active Arena Front cap (L1–L2) or 3 cap (L3–L4)',
      'L2 unexhausted entry & L3 D (Auto) +1 Draw',
      'G/R (Use): Convert 2 Boos ↔ 1 Cheer (L2 Repeatable 1)',
      'Combat/destruction hook: Cheer on enemy kill, Boo on own loss; E (Auto) clears unused',
    ],
    pendingRulesTabs: ['Headline / Sideline / Crowd Member batch Replies (Milestone #2)'],
  },
  'Gene Hunters': {
    id: 'Gene Hunters',
    tagline: 'Parasitic Husks & stacked Absorbed Gene effects',
    resourceName: 'A# (Absorb) / Husks',
    summary:
      'Hybrid minions/spells (HySpell, HyBuilding) that Absorb board cards underneath them to inherit Gene effects and fuel Consume.',
    implementedHooks: [
      'Any-region placement support for HySpell & HyBuilding cards',
      'Loyalty LR validation and Husk token catalog entry',
    ],
    pendingRulesTabs: ['Absorb stacks, Gene inheritance & Consume scripting (Milestone #2)'],
  },
  Chronites: {
    id: 'Chronites',
    tagline: 'Double-faced Past/Future time-flipping engine',
    resourceName: 'CN (Discard-to-pay) & DUR',
    summary:
      'Front/Back rows become Future/Past. At 0 DUR, Chronites flip to their linked reverse card (Age: Past→Future, Revert: Future→Past) instead of dying.',
    implementedHooks: [
      'Board topology hook: Renames Front/Back rows to Future/Past & paired deck validation',
      'L2 D (Auto): +1 Draw & resolve 0 DUR flips at Draw phase instead of End phase',
      'L4: Minimum 1 SPD & 0 DUR cards protected during opponent End phases',
      '0 DUR Age/Revert flip via linked_card_id across Past & Future rows',
    ],
    pendingRulesTabs: ['Herald & L4 GS set-aside CN scripting (Milestone #2)'],
  },
  Zal: {
    id: 'Zal',
    tagline: 'Old Empire general cards scaled by declared-faction Tax',
    resourceName: 'T (Tax = Declared Factions)',
    summary:
      'Not counted as a faction and carries no Loyalty Restriction. Tax costs (T-1, T, T+1, T+2) scale with how many factions you declare.',
    implementedHooks: [
      'Deck declaration flag (usesZal) & L4 GS (Auto) -1 starting draw',
      'Loyalty validator: 0 LR and excluded from declared-faction count',
      'Live Tax (T) evaluator & discard-to-pay verification',
    ],
    pendingRulesTabs: ['Void Card & Experiment overlay token scripting (Milestone #2)'],
  },
};

export function createEmptyLoyalty(): LoyaltyAllocation {
  return {
    Kingdom: 0,
    Sorcerers: 0,
    Machines: 0,
    Reanimators: 0,
    Arena: 0,
    'Gene Hunters': 0,
    Chronites: 0,
  };
}

export function validateLoyalty(loyalty: LoyaltyAllocation): LoyaltyValidationResult {
  const errors: string[] = [];
  let totalPoints = 0;
  const declaredFactions: NonZalFactionId[] = [];

  for (const faction of NON_ZAL_FACTIONS) {
    const val = loyalty[faction] ?? 0;
    if (!Number.isInteger(val) || val < 0 || val > MAX_LOYALTY_POINTS) {
      errors.push(`${faction} loyalty must be an integer between 0 and ${MAX_LOYALTY_POINTS}.`);
    }
    totalPoints += Math.max(0, val);
    if (val > 0) {
      declaredFactions.push(faction);
    }
  }

  if (totalPoints > MAX_LOYALTY_POINTS) {
    errors.push(
      `Total Loyalty (${totalPoints}) exceeds the ${MAX_LOYALTY_POINTS}-point maximum.`
    );
  }

  return {
    valid: errors.length === 0,
    totalPoints,
    declaredFactions,
    zalTax: declaredFactions.length,
    errors,
  };
}

export function normalizeLeadingOrder(
  loyalty: LoyaltyAllocation,
  preferredOrder?: NonZalFactionId[]
): NonZalFactionId[] {
  const declared = NON_ZAL_FACTIONS.filter((f) => (loyalty[f] ?? 0) > 0);
  const rankMap = new Map<NonZalFactionId, number>();
  (preferredOrder ?? []).forEach((f, idx) => rankMap.set(f, idx));

  return [...declared].sort((a, b) => {
    const diff = (loyalty[b] ?? 0) - (loyalty[a] ?? 0);
    if (diff !== 0) return diff;
    const ra = rankMap.has(a) ? rankMap.get(a)! : 99;
    const rb = rankMap.has(b) ? rankMap.get(b)! : 99;
    if (ra !== rb) return ra - rb;
    return NON_ZAL_FACTIONS.indexOf(a) - NON_ZAL_FACTIONS.indexOf(b);
  });
}

export function getLeadingLoyalty(
  loyalty: LoyaltyAllocation,
  leadingOrder?: NonZalFactionId[]
): NonZalFactionId | null {
  const ordered = normalizeLeadingOrder(loyalty, leadingOrder);
  return ordered[0] ?? null;
}

export function computeZalTaxCost(costText: string, declaredFactionCount: number): number | null {
  const trimmed = costText.trim().toUpperCase();
  const match = /^T(?:\s*([+-])\s*(\d+))?$/.exec(trimmed);
  if (!match) return null;
  const sign = match[1];
  const offset = match[2] ? parseInt(match[2], 10) : 0;
  const raw =
    sign === '+'
      ? declaredFactionCount + offset
      : sign === '-'
        ? declaredFactionCount - offset
        : declaredFactionCount;
  return Math.max(0, raw);
}

export function parseKingdomLevelCost(costText: string): number | null {
  const match = /^LV(\d+)$/i.exec(costText.trim());
  return match ? parseInt(match[1], 10) : null;
}

export function parseCardCost(
  card: CardDefinition,
  declaredFactionCount: number
): ParsedCardCost {
  const raw = card.cost.trim();
  const res: ParsedCardCost = {
    kingdomLv: null,
    machineMaterial: 0,
    machinePower: 0,
    arenaCheers: 0,
    arenaBoos: 0,
    sorcererMp: 0,
    chroniteCn: 0,
    reanimatorBury: 0,
    geneAbsorb: 0,
    zalTax: null,
  };

  if (!raw || raw === '0') return res;

  res.kingdomLv = parseKingdomLevelCost(raw);
  res.zalTax = computeZalTaxCost(raw, declaredFactionCount);

  const mMatch = /(\d+)\s*M\b/i.exec(raw);
  if (mMatch) res.machineMaterial = parseInt(mMatch[1], 10);

  const pMatch = /(\d+)\s*P\b/i.exec(raw);
  if (pMatch) res.machinePower = parseInt(pMatch[1], 10);

  const mpMatch = /(\d+)\s*MP\b/i.exec(raw);
  if (mpMatch) res.sorcererMp = parseInt(mpMatch[1], 10);

  const cMatch = /(\d+)\s*C\b/i.exec(raw);
  if (cMatch) res.arenaCheers = parseInt(cMatch[1], 10);

  const bArenaMatch = /(\d+)\s*B\b/i.exec(raw);
  if (bArenaMatch) res.arenaBoos = parseInt(bArenaMatch[1], 10);

  const cnMatch = /(\d+)\s*CN\b/i.exec(raw);
  if (cnMatch) res.chroniteCn = parseInt(cnMatch[1], 10);

  const buryMatch = /\bB(\d+)\b/i.exec(raw);
  if (buryMatch) res.reanimatorBury = parseInt(buryMatch[1], 10);

  const absMatch = /\bA(\d+)\b/i.exec(raw);
  if (absMatch) res.geneAbsorb = parseInt(absMatch[1], 10);

  return res;
}

export function isCardRepliable(card: CardDefinition): boolean {
  return /\(Re[\s,)]|\bRepliable\b/i.test(card.effects);
}

export function isCardUnique(card: CardDefinition): boolean {
  return /\bUnique\b/i.test(card.type);
}

export function getReanimatorHandPlayLimit(player: PlayerState): number {
  return 2 + Math.floor(player.discard.length / 8);
}

export function getEndPhaseHandLimit(player: PlayerState): number {
  // Machines [L3] E (Auto): Discard 2 more below the hand limit (7 - 2 = 5)
  return (player.loyalty.Machines ?? 0) >= 3 ? 5 : 7;
}

export function getBoardTopology(loyalty: LoyaltyAllocation): BoardTopology {
  const notes: string[] = [];
  const isChronites = (loyalty.Chronites ?? 0) > 0;
  const arenaLevel = loyalty.Arena ?? 0;

  let arenaFrontCap: number | null = null;
  if (arenaLevel >= 3) {
    arenaFrontCap = 3;
    notes.push('Arena L3+: Active Arena Front cap is 3 fighters.');
  } else if (arenaLevel >= 1) {
    arenaFrontCap = 1;
    notes.push('Arena L1–L2: Active Arena Front cap is 1 fighter.');
  }

  if (isChronites) {
    notes.push('Chronites active: Back is Past, Front is Future. 0 DUR triggers Age/Revert.');
    if (loyalty.Chronites >= 2) {
      notes.push('Chronites L2+: May play Future faces from hand; 0 DUR flips occur in Draw phase.');
    }
    if (loyalty.Chronites >= 4) {
      notes.push('Chronites L4: Minimum 1 SPD & 0 DUR cards protected during opponent End phases.');
    }
  }

  if ((loyalty.Kingdom ?? 0) > 0) {
    notes.push('Kingdom active: Global LV gates Kingdom cards (auto-levels at End phase).');
  }

  if ((loyalty.Machines ?? 0) >= 3) {
    notes.push('Machines L3+: Draw +1 in D phase, End phase hand limit is 5.');
  }

  return {
    frontLabel: isChronites ? 'Future (Front)' : 'Front',
    backLabel: isChronites ? 'Past (Back)' : 'Back',
    frontSlotCount: DEFAULT_SLOTS_PER_ROW,
    backSlotCount: DEFAULT_SLOTS_PER_ROW,
    arenaFrontCap,
    notes,
  };
}

export function getEffectiveSpd(card: CardDefinition, loyalty: LoyaltyAllocation): number {
  const baseSpd = card.spd ?? 0;
  if (card.faction === 'Chronites' && (loyalty.Chronites ?? 0) >= 4) {
    return Math.max(1, baseSpd);
  }
  return baseSpd;
}

export function isRowAllowedForCard(card: CardDefinition, row: BoardRow): boolean {
  switch (card.region) {
    case 'Front':
    case 'Future':
      return row === 'front';
    case 'Back':
    case 'Past':
      return row === 'back';
    case 'Any':
    case 'None':
      return true;
  }
}

export function validateCardPlay(
  card: CardDefinition,
  player: PlayerState,
  row: BoardRow,
  slotIndex: number,
  options?: { bypassCostChecks?: boolean; fromHand?: boolean }
): CardLegalityResult {
  if (card.layout === 'Rules') {
    return { legal: false, reason: 'Rules reference cards cannot be played onto the board.' };
  }

  if (card.faction !== 'Zal') {
    const declared = player.loyalty[card.faction] ?? 0;
    const required = card.loyaltyLevel ?? 0;
    if (required > declared) {
      return {
        legal: false,
        reason: `Requires ${card.faction} Loyalty ${required} (declared: ${declared}).`,
      };
    }
  }

  if (!isRowAllowedForCard(card, row)) {
    return {
      legal: false,
      reason: `${card.name || card.id} belongs in ${card.region}, not ${row === 'front' ? 'Front' : 'Back'}.`,
    };
  }

  const targetSlots = row === 'front' ? player.frontSlots : player.backSlots;
  if (slotIndex < 0 || slotIndex >= targetSlots.length) {
    return { legal: false, reason: `Slot ${slotIndex + 1} is out of bounds.` };
  }
  if (targetSlots[slotIndex] !== null) {
    return { legal: false, reason: `Slot ${slotIndex + 1} is already occupied.` };
  }

  // Unique card check (General Keywords #66): exact same name per player
  if (isCardUnique(card)) {
    const hasDuplicateUnique = [...player.frontSlots, ...player.backSlots].some(
      (slot) => slot !== null && slot.card.name === card.name
    );
    if (hasDuplicateUnique) {
      return {
        legal: false,
        reason: `Unique rule: ${player.name} already controls an active "${card.name}".`,
      };
    }
  }

  const topology = getBoardTopology(player.loyalty);
  if (row === 'front' && card.faction === 'Arena' && topology.arenaFrontCap !== null) {
    const activeArenaFrontCount = player.frontSlots.filter(
      (slot) => slot !== null && slot.card.faction === 'Arena'
    ).length;
    if (activeArenaFrontCount >= topology.arenaFrontCap) {
      return {
        legal: false,
        reason: `Arena Front limit reached (${topology.arenaFrontCap} active Arena card${topology.arenaFrontCap > 1 ? 's' : ''} at L${player.loyalty.Arena}).`,
      };
    }
  }

  if (options?.fromHand && card.faction === 'Reanimators') {
    const cap = getReanimatorHandPlayLimit(player);
    if (player.reanimatorHandPlaysThisTurn >= cap) {
      return {
        legal: false,
        reason: `Reanimators hand-play cap reached (${player.reanimatorHandPlaysThisTurn}/${cap} this turn).`,
      };
    }
  }

  if (!options?.bypassCostChecks) {
    const loyaltyInfo = validateLoyalty(player.loyalty);
    const parsedCost = parseCardCost(card, loyaltyInfo.zalTax);

    if (card.faction === 'Kingdom' && parsedCost.kingdomLv !== null) {
      if (parsedCost.kingdomLv > player.resources.kingdomLv) {
        return {
          legal: false,
          reason: `Requires Kingdom LV ${parsedCost.kingdomLv} (current LV: ${player.resources.kingdomLv}).`,
        };
      }
    }

    if (card.faction === 'Machines') {
      if (parsedCost.machineMaterial > player.resources.machineMaterial) {
        return {
          legal: false,
          reason: `Requires ${parsedCost.machineMaterial}M (have ${player.resources.machineMaterial}M).`,
        };
      }
      if (parsedCost.machinePower > player.resources.machinePower) {
        return {
          legal: false,
          reason: `Requires ${parsedCost.machinePower}P (have ${player.resources.machinePower}P).`,
        };
      }
    }

    if (card.faction === 'Arena') {
      if (parsedCost.arenaCheers > player.resources.arenaCheers) {
        return {
          legal: false,
          reason: `Requires ${parsedCost.arenaCheers}C (have ${player.resources.arenaCheers}C).`,
        };
      }
      if (parsedCost.arenaBoos > player.resources.arenaBoos) {
        return {
          legal: false,
          reason: `Requires ${parsedCost.arenaBoos}B (have ${player.resources.arenaBoos}B).`,
        };
      }
    }

    if (card.faction === 'Sorcerers' && parsedCost.sorcererMp > player.resources.sorcererMp) {
      return {
        legal: false,
        reason: `Requires ${parsedCost.sorcererMp}MP (have ${player.resources.sorcererMp}MP).`,
      };
    }
  }

  return { legal: true, reason: null };
}
