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

export const FACTION_DESCRIPTORS: Record<FactionId, FactionHookDescriptor> = {
  Kingdom: {
    id: 'Kingdom',
    tagline: 'Level-gated mid-range army & fortified walls',
    resourceName: 'LV (Level)',
    summary:
      'Cards cost no mana but require global LV. Playing a card at or above current LV automatically levels you up at End phase.',
    implementedHooks: [
      'GS: Initialize LV to 1',
      'Play gate: Block Kingdom cards with LV > current LV',
      'End phase: Auto-increment LV when qualifying card was played',
    ],
    pendingRulesTabs: ['General Turn Order', 'Battle Order', 'Faction Rules (Shelter/Pay automation)'],
  },
  Sorcerers: {
    id: 'Sorcerers',
    tagline: 'Facedown MP conversion & reusable spell engines',
    resourceName: 'MP (Magic Points)',
    summary:
      'Flip cards facedown into MP to fuel Drain spells and massive constructs. Spells reactivate when MP is attached.',
    implementedHooks: [
      'Loyalty LR validation (0–4)',
      'MP resource pool tracking in hotseat harness',
      'Card Back MP token recognition',
    ],
    pendingRulesTabs: ['Faction Systems (Attachment & Drain stack)', 'General Keywords (Obliterate)'],
  },
  Machines: {
    id: 'Machines',
    tagline: 'Permanent Material (M) + volatile Power (P) & Drone swarms',
    resourceName: 'M (Material) / P (Power)',
    summary:
      'Accumulate permanent Material while juggling Power that clears each Start phase unless held in Store buildings. Drones bypass Front slot limits.',
    implementedHooks: [
      'L1 GS: Initialize Material to 2',
      'Start phase: Clear unstored Power hook',
      'Dual M / P resource counters',
    ],
    pendingRulesTabs: ['Faction Systems (Store capacity & Discharge)', 'Faction Keywords (Initialize)'],
  },
  Reanimators: {
    id: 'Reanimators',
    tagline: 'Graveyard-as-hand Bury & Reanimate toolbox',
    resourceName: 'B (Bury / Discard)',
    summary:
      'Treat the discard pile as an active zone. Bury cards to summon 1-HP specialists, scaling hand-play caps per 8 cards in discard.',
    implementedHooks: [
      'Discard pile tracking on destruction and DUR expiration',
      'Dynamic Reanimator hand-play allowance readout (2 + floor(discard / 8))',
    ],
    pendingRulesTabs: ['Deck Rules (Discard reshuffle)', 'Faction Keywords (Living / Return / Reanimate)'],
  },
  Arena: {
    id: 'Arena',
    tagline: 'Crowd-fueled Cheers & Boos bloodsport spectacle',
    resourceName: 'C (Cheers) / B (Boos)',
    summary:
      'Restricted active Front fighter cap (1 at L1–L2, 3 at L3–L4). Destroying enemy units earns Cheers; losing your own earns Boos.',
    implementedHooks: [
      'Board topology hook: Enforces 1 active Arena Front cap (L1–L2) or 3 cap (L3–L4)',
      'Combat/destruction hook: Auto-grants Cheer on enemy destruction, Boo on own destruction',
      'End phase: Clears unused Cheers & Boos',
    ],
    pendingRulesTabs: ['Faction Keywords (Headline / Sideline / Crowd Member batch Replies)'],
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
    pendingRulesTabs: ['Faction Systems (Absorb stacks, Gene inheritance & Consume)'],
  },
  Chronites: {
    id: 'Chronites',
    tagline: 'Double-faced Past/Future time-flipping engine',
    resourceName: 'CN (Discard-to-pay) & DUR',
    summary:
      'Front/Back rows become Future/Past. At 0 DUR, Chronites flip to their linked reverse card (Age: Past→Future, Revert: Future→Past) instead of dying.',
    implementedHooks: [
      'Board topology hook: Renames Front/Back rows to Future/Past',
      'L4 SPD floor hook: Enforces minimum 1 SPD on Chronites cards',
      'DUR = 0 hook: Automatically Ages/Reverts via linked_card_id across Past & Future rows',
    ],
    pendingRulesTabs: ['Faction Keywords (Herald & L2 D-phase DUR check)'],
  },
  Zal: {
    id: 'Zal',
    tagline: 'Old Empire general cards scaled by declared-faction Tax',
    resourceName: 'T (Tax = Declared Factions)',
    summary:
      'Not counted as a faction and carries no Loyalty Restriction. Tax costs (T-1, T, T+1, T+2) scale with how many factions you declare.',
    implementedHooks: [
      'Loyalty validator: Zal cards require 0 LR and do not count toward declared factions',
      'Live Tax (T) evaluator computing exact discard costs from declared Loyalty',
    ],
    pendingRulesTabs: ['General Keywords (Void Cards & Experiment token overlays)'],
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

export function computeZalTaxCost(costText: string, declaredFactionCount: number): number | null {
  const trimmed = costText.trim().toUpperCase();
  const match = /^T(?:\s*([+-])\s*(\d+))?$/.exec(trimmed);
  if (!match) return null;
  const sign = match[1];
  const offset = match[2] ? parseInt(match[2], 10) : 0;
  const raw =
    sign === '+' ? declaredFactionCount + offset : sign === '-' ? declaredFactionCount - offset : declaredFactionCount;
  return Math.max(0, raw);
}

export function parseKingdomLevelCost(costText: string): number | null {
  const match = /^LV(\d+)$/i.exec(costText.trim());
  return match ? parseInt(match[1], 10) : null;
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
    if (loyalty.Chronites >= 4) {
      notes.push('Chronites L4: All Chronites cards have a minimum SPD of 1.');
    }
  }

  if ((loyalty.Kingdom ?? 0) > 0) {
    notes.push('Kingdom active: Global LV gates Kingdom cards (auto-levels at End phase).');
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
  options?: { bypassCostChecks?: boolean }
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

  if (!options?.bypassCostChecks && card.faction === 'Kingdom') {
    const requiredLv = parseKingdomLevelCost(card.cost);
    if (requiredLv !== null && requiredLv > player.resources.kingdomLv) {
      return {
        legal: false,
        reason: `Requires Kingdom LV ${requiredLv} (current LV: ${player.resources.kingdomLv}).`,
      };
    }
  }

  return { legal: true, reason: null };
}
