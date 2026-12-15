import { getCardHooks, getEffectiveHooksForInstance } from './cards';
import type {
  BoardCardInstance,
  BoardRow,
  BoardTopology,
  CardDefinition,
  CardLegalityResult,
  FactionHookDescriptor,
  FactionId,
  LoyaltyAllocation,
  LoyaltyValidationResult,
  MatchState,
  NonZalFactionId,
  ParsedCardCost,
  PayTargetFilter,
  PlayerId,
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
      'All 30/30 Kingdom cards active (25 scripted + 5 Keep-synergy vanilla)',
      'Pay system: passive (Noble/Wizard), activatable (Wealth/Tax Collector), Mercenary +1, L2 cross-cost reduction',
      'Shelter walls (Palisade/Stone Wall/Castle/Tower) + battle protection & retaliation',
      'Barrier damage redirect, Repair auto-replay, Mudslide exhaust lock, Keep +2 ATK/draw, Sapper siege, Charger charge',
      'GS LV=1, L4 S (Auto) draw, L2 S (Use) +1 LV, double-level via E (Auto), E (Use) discard-level',
    ],
    pendingRulesTabs: ['Complete (ready for playtesting polish)'],
  },
  Sorcerers: {
    id: 'Sorcerers',
    tagline: 'Facedown MP conversion & reusable spell engines',
    resourceName: 'MP (Magic Points)',
    summary:
      'Flip cards facedown into MP to fuel Drain spells and massive constructs. Non-MP Sorcerers cards stay active even at 0 MP unless a card rule states otherwise.',
    implementedHooks: [
      'Real facedown MP cards in Hand/Discard + G/R (Use) hand/field conversion & 3 MP → Draw 1',
      'Attached MP stacks on board cards + batch-attach MP to 0-MP Sorcerers cards',
      'Drain X / Drain up to X + OB1 obliterate cost payment + L1 D (Auto) MP recovery',
      'L3 discard-to-MP, -1 draw & no reshuffle + L4 opponent Back spell destruction draw',
      'All 30/30 Sorcerer cards automated across Hand (Re) counters, Drain engines & Oblivion recursion',
    ],
    pendingRulesTabs: ['Mimic/Lockdown/Puppeted Golem edge-case polish'],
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
    arenaEitherCheerOrBoo: 0,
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

  const arenaOrMatch = /(\d+)\s*C\s+or\s+(\d+)\s*B\b/i.exec(raw);
  if (arenaOrMatch) {
    res.arenaEitherCheerOrBoo = parseInt(arenaOrMatch[1], 10);
  } else {
    const cMatch = /(\d+)\s*C\b/i.exec(raw);
    if (cMatch) res.arenaCheers = parseInt(cMatch[1], 10);

    const bArenaMatch = /(\d+)\s*B\b/i.exec(raw);
    if (bArenaMatch) res.arenaBoos = parseInt(bArenaMatch[1], 10);
  }

  const cnMatch = /(\d+)\s*CN\b/i.exec(raw);
  if (cnMatch) res.chroniteCn = parseInt(cnMatch[1], 10);

  const buryMatch = /\bB(\d+)\b/i.exec(raw);
  if (buryMatch) res.reanimatorBury = parseInt(buryMatch[1], 10);

  const absMatch = /\bA(\d+)\b/i.exec(raw);
  if (absMatch) res.geneAbsorb = parseInt(absMatch[1], 10);

  return res;
}

export function isCardRepliable(card: CardDefinition): boolean {
  return /\([^)]*\bRe\b[^)]*\bPlay\b|\([^)]*\bPlay\b[^)]*\bRe\b/i.test(card.effects);
}

export function isCardCombatPlayable(card: CardDefinition): boolean {
  return /\bC\s*\([^)]*\bPlay\b/i.test(card.effects);
}

export function isCardUnique(card: CardDefinition): boolean {
  return /\bUnique\b/i.test(card.type);
}

export function parseObliterateCost(cost: string): number {
  const m = /\bOB(\d+)\b/i.exec(cost.trim());
  return m ? parseInt(m[1], 10) : 0;
}

export function isMinionCard(card: CardDefinition): boolean {
  if (card.isMpCard || card.faceState === 'VOID') {
    return false;
  }
  if (card.faceState === 'DRONE' || card.faceState === 'HUSK' || card.faceState === 'CROWD_MEMBER') {
    return true;
  }
  const t = card.type.toLowerCase();
  return (
    t.includes('minion') ||
    t.includes('hyspell') ||
    t.includes('hybuilding') ||
    t.includes('unique all')
  );
}

export function isBuildingCard(card: CardDefinition): boolean {
  if (
    card.isMpCard ||
    card.faceState === 'VOID' ||
    card.faceState === 'CROWD_MEMBER' ||
    card.faceState === 'DRONE' ||
    card.faceState === 'HUSK'
  ) {
    return false;
  }
  const t = card.type.toLowerCase();
  return t.includes('building') || t.includes('hybuilding') || t.includes('unique all');
}

export function isSpellCard(card: CardDefinition): boolean {
  if (
    card.isMpCard ||
    card.faceState === 'VOID' ||
    card.faceState === 'CROWD_MEMBER' ||
    card.faceState === 'DRONE'
  ) {
    return false;
  }
  if (card.faceState === 'HUSK') {
    return true;
  }
  const t = card.type.toLowerCase();
  return t.includes('spell') || t.includes('hyspell') || t.includes('unique all');
}

export function instIsMinion(inst: BoardCardInstance): boolean {
  if (isMinionCard(inst.card)) return true;
  return (inst.mergedCards ?? []).some((m) => isMinionCard(m));
}

export function instIsBuilding(inst: BoardCardInstance): boolean {
  if (isBuildingCard(inst.card)) return true;
  return (inst.mergedCards ?? []).some((m) => isBuildingCard(m));
}

export function instIsSpell(inst: BoardCardInstance): boolean {
  if (isSpellCard(inst.card)) return true;
  return (inst.mergedCards ?? []).some((m) => isSpellCard(m));
}

export function cardMatchesName(card: CardDefinition, targetName: string): boolean {
  if (card.isMpCard || card.faceState === 'VOID') return false;
  if (getCardHooks(card)?.matchesAllNames) return true;
  return card.name.trim().toLowerCase() === targetName.trim().toLowerCase();
}

export function cardMatchesNameSubstring(card: CardDefinition, substring: string): boolean {
  if (card.isMpCard || card.faceState === 'VOID') return false;
  if (getCardHooks(card)?.matchesAllNames) return true;
  return card.name.toLowerCase().includes(substring.trim().toLowerCase());
}

export function cardHasFaction(card: CardDefinition, faction: FactionId): boolean {
  if (card.isMpCard || card.faceState === 'VOID') {
    return false;
  }
  if (card.faceState === 'DRONE') return faction === 'Machines';
  if (card.faceState === 'HUSK') return faction === 'Gene Hunters';
  if (card.faceState === 'CROWD_MEMBER') return faction === 'Arena';
  if (card.allFactionsL0Permanent && faction !== 'Zal') return true;
  return card.faction === faction;
}

export function instHasFaction(inst: BoardCardInstance, faction: FactionId): boolean {
  if (inst.customFlags?.allFactionsL0 && faction !== 'Zal') return true;
  if (cardHasFaction(inst.card, faction)) return true;
  return (inst.mergedCards ?? []).some((m) => cardHasFaction(m, faction));
}

export function computeCardAverageCost(card: CardDefinition, zalTax = 1): number {
  const raw = (card.cost ?? '').trim().toUpperCase();
  if (!raw || raw === '0' || raw === '-' || raw === '—') return 0;
  const normalized = raw.replace(/T\s*([+-])\s*(\d+)/g, 'T$1$2');
  const atoms = normalized.match(/T[+-]\d+|\bT\b|\d+/g) ?? [];
  const parts: number[] = [];
  for (const tok of atoms) {
    if (tok === 'T') {
      parts.push(zalTax);
      continue;
    }
    const tMod = /^T([+-])(\d+)$/.exec(tok);
    if (tMod) {
      const sign = tMod[1];
      const offset = Number(tMod[2]);
      parts.push(Math.max(0, sign === '+' ? zalTax + offset : zalTax - offset));
      continue;
    }
    parts.push(Number(tok));
  }
  if (parts.length === 0) return 0;
  const sum = parts.reduce((acc, n) => acc + n, 0);
  return Math.floor(sum / parts.length);
}

export function doesCardMatchPayFilter(card: CardDefinition, filter: PayTargetFilter): boolean {
  switch (filter) {
    case 'ANY':
      return true;
    case 'MINION':
      return isMinionCard(card);
    case 'BUILDING':
      return isBuildingCard(card);
    case 'SPELL':
      return isSpellCard(card);
    case 'MINION_OR_BUILDING':
      return isMinionCard(card) || isBuildingCard(card);
  }
}

/**
 * Computes total Kingdom Pay discount available for playing `card`, combining:
 * - Passive board Pay hooks (e.g. minions/buildings or spells discounts)
 * - Active (Use)/(Exh) Pay discount pending on the player
 * - Hand Pay bonus hooks on the played card itself
 */
export function computePayDiscountForCard(player: PlayerState, card: CardDefinition): number {
  let total = 0;
  const allBoard = [...player.frontSlots, ...player.backSlots];
  for (const inst of allBoard) {
    if (!inst || inst.effectsDisabled) continue;
    const hooks = getEffectiveHooksForInstance(inst);
    if (hooks.some((h) => h.isInactive?.(inst))) continue;
    for (const h of hooks) {
      if (h.getPassivePayDiscount) {
        total += h.getPassivePayDiscount({ self: inst, targetCard: card });
      }
    }
  }
  if (player.activePayDiscount && doesCardMatchPayFilter(card, player.activePayDiscount.filter)) {
    total += player.activePayDiscount.amount;
  }
  const handBonusHook = getCardHooks(card)?.getHandPayBonus;
  if (handBonusHook) {
    total += handBonusHook({ card, currentDiscount: total });
  }
  return total;
}

export function computeEffectiveKingdomLvCost(
  player: PlayerState,
  card: CardDefinition
): number | null {
  const baseLv = parseKingdomLevelCost(card.cost);
  if (baseLv === null) return null;
  const discount = computePayDiscountForCard(player, card);
  return Math.max(0, baseLv - discount);
}

export function getHandMpCardsCount(player: PlayerState): number {
  return player.hand.filter((c) => Boolean(c.isMpCard)).length;
}

export function getManaBatteryReserveHp(player: PlayerState): number {
  return [...player.frontSlots, ...player.backSlots].reduce((sum, inst) => {
    if (!inst) return sum;
    let reserve = 0;
    for (const h of getEffectiveHooksForInstance(inst)) {
      if (h.getReserveMp) {
        reserve += Math.max(0, h.getReserveMp(inst));
      }
    }
    return sum + reserve;
  }, 0);
}

export function getAvailableMpToSpend(player: PlayerState): number {
  return getHandMpCardsCount(player) + player.resources.sorcererMp + getManaBatteryReserveHp(player);
}

export function getReanimatorHandPlayLimit(player: PlayerState): number {
  return 2 + (player.reanimatorHandPlayBonusThisTurn ?? Math.floor(player.discard.length / 8));
}

export function getEffectiveLoyalty(player: PlayerState, faction: NonZalFactionId): number {
  const base = player.loyalty[faction] ?? 0;
  const delta = player.loyaltyModifiers?.[faction] ?? 0;
  return Math.max(0, Math.min(4, base + delta));
}

function isSourceInstanceOnBoard(state: MatchState, sourceInstanceId: string): boolean {
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (const inst of [...p.frontSlots, ...p.backSlots]) {
      if (!inst) continue;
      if (inst.instanceId === sourceInstanceId) {
        return !inst.effectsDisabled && !getEffectiveHooksForInstance(inst).some((h) => h.isInactive?.(inst));
      }
      if (
        (inst.attachedActiveCards ?? []).some(
          (att) =>
            att.instanceId === sourceInstanceId &&
            !att.effectsDisabled &&
            !getEffectiveHooksForInstance(att).some((h) => h.isInactive?.(att))
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

export function isFactionTierSuppressed(
  player: PlayerState,
  faction: NonZalFactionId,
  tier: number,
  state?: MatchState
): boolean {
  return (player.suppressedFactionTiers ?? []).some((s) => {
    if (s.faction !== faction || s.tier !== tier) return false;
    if (state && s.sourceInstanceId && !s.expiresOnStartOf) {
      return isSourceInstanceOnBoard(state, s.sourceInstanceId);
    }
    return true;
  });
}

function getEffectiveUnsuppressedTier(
  player: PlayerState,
  faction: NonZalFactionId,
  state?: MatchState
): number {
  let lv = getEffectiveLoyalty(player, faction);
  while (lv > 0 && isFactionTierSuppressed(player, faction, lv, state)) {
    lv -= 1;
  }
  return lv;
}

export function getEndPhaseHandLimit(player: PlayerState, state?: MatchState): number {
  // Machines [L3] E (Auto): Discard 2 more below the hand limit (7 - 2 = 5)
  const mcL3 =
    getEffectiveLoyalty(player, 'Machines') >= 3 &&
    !isFactionTierSuppressed(player, 'Machines', 3, state);
  return mcL3 ? 5 : 7;
}

export function getRowSlotCapacity(
  state: MatchState | undefined,
  player: PlayerState,
  row: BoardRow
): number {
  const permDelta =
    row === 'front' ? (player.permanentFrontSlotDelta ?? 0) : (player.permanentBackSlotDelta ?? 0);
  const removed = state?.removedSlotCount?.[player.id]?.[row] ?? 0;
  let hookDelta = 0;
  for (const inst of [...player.frontSlots, ...player.backSlots]) {
    if (!inst || inst.effectsDisabled) continue;
    for (const h of getEffectiveHooksForInstance(inst)) {
      if (h.getSlotGrantDelta && state) {
        const d = h.getSlotGrantDelta({ state, self: inst, owner: player.id });
        hookDelta += row === 'front' ? d.front : d.back;
      }
    }
  }
  return Math.max(1, DEFAULT_SLOTS_PER_ROW + permDelta - removed + hookDelta);
}

function buildSlotPreviewInstance(
  card: CardDefinition,
  row: BoardRow,
  customFlags?: Record<string, boolean>
): BoardCardInstance {
  return {
    instanceId: 'preview',
    card,
    owner: card.originalOwner ?? 'P1',
    controller: card.originalOwner ?? 'P1',
    row,
    slotIndex: 0,
    currentAtk: card.atk,
    currentHp: card.hp,
    maxHp: card.hp,
    currentDur: card.dur,
    exhausted: false,
    flippedFromId: null,
    tempAtkRestore: null,
    tempAtkDeltaUntilEot: 0,
    tempAtkDeltaUntilCombatEnd: 0,
    shelteredIds: [],
    attachedMp: [],
    absorbedCards: [],
    mergedCards: [],
    attachedActiveCards: [],
    linkedTargetInstanceId: null,
    linkedTargetPlayerId: null,
    lockedExhaustedIds: [],
    lockedUntilStartOfPlayer: null,
    markedByInstanceIds: [],
    mimicOriginalCard: null,
    banishedUnder: [],
    autoRefilledEmptyMpThisTurn: false,
    damagePreventOptUsedThisTurn: false,
    preventDamageCharges: 0,
    deathtouchUntilEot: false,
    firestormSelfFinalHit: false,
    firestormDestroysThisTurn: 0,
    customCounters: {},
    customFlags: customFlags ? { ...customFlags } : {},
  };
}

/**
 * Canonical predicate for whether a card definition ignores row slot limits (non-slot card):
 * - Drones (Front)
 * - Crowd Members or Arena cards in Back
 * - Cards with customFlags.ignoreFrontCap (e.g. Clown tokens)
 * - Cards whose hook defines ignoreSlotLimit === true (e.g. Infiltrator, Command Expansion, Generator Spell token)
 */
export function doesCardIgnoreSlotLimit(
  card: CardDefinition,
  row: BoardRow,
  customFlags?: Record<string, boolean>
): boolean {
  if (card.faceState === 'DRONE') return true;
  if (row === 'back' && (card.faceState === 'CROWD_MEMBER' || cardHasFaction(card, 'Arena'))) {
    return true;
  }
  if (Boolean(customFlags?.ignoreFrontCap)) return true;
  const hook = getCardHooks(card);
  if (hook?.ignoreSlotLimit) {
    const preview = buildSlotPreviewInstance(card, row, customFlags);
    if (hook.ignoreSlotLimit(preview) === true) return true;
  }
  return false;
}

/**
 * Canonical predicate for whether a live board instance ignores row slot limits (non-slot card).
 */
export function doesInstanceIgnoreSlotLimit(
  inst: BoardCardInstance,
  row: BoardRow = inst.row
): boolean {
  if (inst.card.faceState === 'DRONE') return true;
  if (row === 'back' && (inst.card.faceState === 'CROWD_MEMBER' || instHasFaction(inst, 'Arena'))) {
    return true;
  }
  if (Boolean(inst.customFlags?.ignoreFrontCap)) return true;
  if (getEffectiveHooksForInstance(inst).some((h) => h.ignoreSlotLimit?.(inst) === true)) {
    return true;
  }
  return false;
}

export function getBoardTopology(
  loyalty: LoyaltyAllocation,
  options?: { state?: MatchState; player?: PlayerState }
): BoardTopology {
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

  const frontSlotCount = options?.player
    ? getRowSlotCapacity(options.state, options.player, 'front')
    : DEFAULT_SLOTS_PER_ROW;
  const backSlotCount = options?.player
    ? getRowSlotCapacity(options.state, options.player, 'back')
    : DEFAULT_SLOTS_PER_ROW;

  return {
    frontLabel: isChronites ? 'Future (Front)' : 'Front',
    backLabel: isChronites ? 'Past (Back)' : 'Back',
    frontSlotCount,
    backSlotCount,
    arenaFrontCap,
    notes,
  };
}

export function getEffectiveSpd(card: CardDefinition, loyalty: LoyaltyAllocation): number {
  const baseSpd = card.spd ?? 0;
  if (cardHasFaction(card, 'Chronites') && (loyalty.Chronites ?? 0) >= 4) {
    return Math.max(1, baseSpd);
  }
  return baseSpd;
}

export function getEffectiveSpdInState(
  state: MatchState,
  card: CardDefinition,
  owner: PlayerId,
  self?: BoardCardInstance
): number {
  const ownerState = state.players[owner];
  let spd = card.spd ?? 0;
  if (self) {
    if (self.customCounters?.forcedSpdZero) {
      spd = 0;
    } else if (self.customCounters?.forcedSpdOverride !== undefined) {
      spd = self.customCounters.forcedSpdOverride;
    } else {
      for (const h of getEffectiveHooksForInstance(self)) {
        if (h.getDynamicCardSpd) {
          spd = h.getDynamicCardSpd({ state, card, owner, self });
          break;
        }
      }
      if (!getEffectiveHooksForInstance(self).some((h) => Boolean(h.getDynamicCardSpd))) {
        spd += self.customCounters?.statSpdDelta ?? 0;
      }
    }
    spd += self.customCounters?.tempSpdDeltaUntilEot ?? 0;
  } else {
    const dynHook = getCardHooks(card)?.getDynamicCardSpd;
    if (dynHook) {
      spd = dynHook({ state, card, owner, self });
    }
  }
  spd += ownerState.pendingSpdModifier ?? 0;

  const selfImmuneToCardEffects = Boolean(
    self &&
      !self.effectsDisabled &&
      !getEffectiveHooksForInstance(self).some((h) => h.isInactive?.(self)) &&
      getEffectiveHooksForInstance(self).some((h) => Boolean(h.immuneToAllCardEffects))
  );
  if (!selfImmuneToCardEffects) {
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const p = state.players[pid];
      for (const inst of [...p.frontSlots, ...p.backSlots]) {
        if (!inst || inst.effectsDisabled) continue;
        for (const gHook of getEffectiveHooksForInstance(inst)) {
          if (gHook.modifyGlobalCardSpd) {
            spd += gHook.modifyGlobalCardSpd({ state, self: inst, selfOwner: pid, card, cardOwner: owner });
          }
        }
      }
    }
  }

  const minSpd =
    cardHasFaction(card, 'Chronites') &&
    getEffectiveLoyalty(ownerState, 'Chronites') >= 4 &&
    !isFactionTierSuppressed(ownerState, 'Chronites', 4, state)
      ? 1
      : 0;
  return Math.max(minSpd, spd);
}

export interface EffectivePlayCost {
  kingdomLv: number | null;
  machineMaterial: number;
  machinePower: number;
  arenaCheers: number;
  arenaBoos: number;
  arenaEitherCheerOrBoo: number;
  sorcererMp: number;
  sorcererObliterate: number;
  chroniteCn: number;
  reanimatorBury: number;
  geneAbsorb: number;
  zalTax: number | null;
  extraDiscard: number;
  costReductionBlocked: boolean;
  convertedToAbsorb: boolean;
  usedAlternateCost: boolean;
}

export function getEffectivePlayCost(
  state: MatchState | undefined,
  player: PlayerState,
  card: CardDefinition,
  options?: {
    useAlternateCost?: boolean;
    asPurityToken?: boolean;
    cnDiscount?: number;
    fromOutsideField?: boolean;
  }
): EffectivePlayCost {
  const fromOutsideField = options?.fromOutsideField ?? true;
  if (options?.asPurityToken) {
    return {
      kingdomLv: null,
      machineMaterial: 0,
      machinePower: 0,
      arenaCheers: 0,
      arenaBoos: 0,
      arenaEitherCheerOrBoo: 0,
      sorcererMp: 0,
      sorcererObliterate: 0,
      chroniteCn: 0,
      reanimatorBury: 0,
      geneAbsorb: 0,
      zalTax: null,
      extraDiscard:
        fromOutsideField && player.extraDiscardCostUntilStartOf !== null ? 1 : 0,
      costReductionBlocked: player.blockCostReductionUntilStartOf !== null,
      convertedToAbsorb: false,
      usedAlternateCost: false,
    };
  }

  const loyaltyInfo = validateLoyalty(player.loyalty);
  const parsed = parseCardCost(card, loyaltyInfo.zalTax);
  const costReductionBlocked = player.blockCostReductionUntilStartOf !== null;
  const extraDiscard =
    fromOutsideField && player.extraDiscardCostUntilStartOf !== null ? 1 : 0;

  const payDiscount = costReductionBlocked ? 0 : computePayDiscountForCard(player, card);
  let genericCostReduction = 0;
  if (!costReductionBlocked && player.pendingCostReduction) {
    const f = player.pendingCostReduction.filter;
    const matches =
      f === 'ANY' ||
      (f === 'CHRONITES' && cardHasFaction(card, 'Chronites')) ||
      (f === 'NON_CHRONITES' && !cardHasFaction(card, 'Chronites'));
    if (matches) {
      genericCostReduction += player.pendingCostReduction.amount;
    }
  }
  const rawAvgDelta = card.tempAvgCostDeltaUntilStartOf?.delta ?? 0;
  let buildingCostRed = 0;
  if (!costReductionBlocked && player.buildingCostReductionUntilStartOf && isBuildingCard(card)) {
    const cond = player.buildingCostReductionUntilStartOf;
    let conditionMet = true;
    if (cond.requiresNoNonZalOnOwnField && state) {
      conditionMet = ![
        ...state.players.P1.frontSlots,
        ...state.players.P1.backSlots,
        ...state.players.P2.frontSlots,
        ...state.players.P2.backSlots,
      ].some((b) => b !== null && b.controller === player.id && !cardHasFaction(b.card, 'Zal'));
    }
    if (conditionMet) {
      buildingCostRed = cond.amount;
    }
  }
  const kingdomL2Active =
    getEffectiveLoyalty(player, 'Kingdom') >= 2 &&
    !isFactionTierSuppressed(player, 'Kingdom', 2, state);
  const crossFactionPay =
    (kingdomL2Active ? payDiscount : 0) + genericCostReduction + buildingCostRed - rawAvgDelta;

  // Check Gene Converter (converts all costs of controlled cards to Absorb floor(avgCost))
  let convertsAllToAbsorb = false;
  if (!costReductionBlocked && state) {
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      for (const inst of [...state.players[pid].frontSlots, ...state.players[pid].backSlots]) {
        if (!inst || inst.controller !== player.id || inst.effectsDisabled) continue;
        if (getEffectiveHooksForInstance(inst).some((h) => h.convertsAllControlledCostsToAbsorb)) {
          convertsAllToAbsorb = true;
          break;
        }
      }
      if (convertsAllToAbsorb) break;
    }
  }

  if (convertsAllToAbsorb) {
    const avg = computeCardAverageCost(card, loyaltyInfo.zalTax);
    return {
      kingdomLv: null,
      machineMaterial: 0,
      machinePower: 0,
      arenaCheers: 0,
      arenaBoos: 0,
      arenaEitherCheerOrBoo: 0,
      sorcererMp: 0,
      sorcererObliterate: 0,
      chroniteCn: 0,
      reanimatorBury: 0,
      geneAbsorb: Math.max(0, avg - crossFactionPay),
      zalTax: null,
      extraDiscard,
      costReductionBlocked,
      convertedToAbsorb: true,
      usedAlternateCost: false,
    };
  }

  // Check alternate hand cost (e.g. Embalmed King: Bury floor(avgCost))
  if (!costReductionBlocked && options?.useAlternateCost && state) {
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      for (const inst of [...state.players[pid].frontSlots, ...state.players[pid].backSlots]) {
        if (!inst || inst.controller !== player.id || inst.effectsDisabled) continue;
        for (const h of getEffectiveHooksForInstance(inst)) {
          if (!h.getAlternateHandCost) continue;
          const alt = h.getAlternateHandCost({ state, playerId: player.id, card });
          if (alt) {
            return {
              kingdomLv: null,
              machineMaterial: 0,
              machinePower: 0,
              arenaCheers: 0,
              arenaBoos: 0,
              arenaEitherCheerOrBoo: 0,
              sorcererMp: 0,
              sorcererObliterate: 0,
              chroniteCn: 0,
              reanimatorBury: alt.kind === 'BURY' ? Math.max(0, alt.amount - crossFactionPay) : 0,
              geneAbsorb: alt.kind === 'ABSORB' ? Math.max(0, alt.amount - crossFactionPay) : 0,
              zalTax: null,
              extraDiscard,
              costReductionBlocked,
              convertedToAbsorb: false,
              usedAlternateCost: true,
            };
          }
        }
      }
    }
  }

  const obCost = parseObliterateCost(card.cost);
  const extraCnDiscount = costReductionBlocked ? 0 : Math.max(0, options?.cnDiscount ?? 0);

  return {
    kingdomLv:
      card.faction === 'Kingdom' && parsed.kingdomLv !== null
        ? Math.max(0, parsed.kingdomLv - payDiscount - genericCostReduction - buildingCostRed + rawAvgDelta)
        : null,
    machineMaterial:
      parsed.machineMaterial > 0 ? Math.max(0, parsed.machineMaterial - crossFactionPay) : 0,
    machinePower:
      parsed.machinePower > 0 ? Math.max(0, parsed.machinePower - crossFactionPay) : 0,
    arenaCheers:
      parsed.arenaCheers > 0 ? Math.max(0, parsed.arenaCheers - crossFactionPay) : 0,
    arenaBoos: parsed.arenaBoos > 0 ? Math.max(0, parsed.arenaBoos - crossFactionPay) : 0,
    arenaEitherCheerOrBoo:
      parsed.arenaEitherCheerOrBoo > 0
        ? Math.max(0, parsed.arenaEitherCheerOrBoo - crossFactionPay)
        : 0,
    sorcererMp: parsed.sorcererMp > 0 ? Math.max(0, parsed.sorcererMp - crossFactionPay) : 0,
    sorcererObliterate: obCost > 0 ? Math.max(0, obCost - crossFactionPay) : 0,
    chroniteCn:
      parsed.chroniteCn > 0
        ? Math.max(0, parsed.chroniteCn - crossFactionPay - extraCnDiscount)
        : 0,
    reanimatorBury:
      parsed.reanimatorBury > 0 ? Math.max(0, parsed.reanimatorBury - crossFactionPay) : 0,
    geneAbsorb: parsed.geneAbsorb > 0 ? Math.max(0, parsed.geneAbsorb - crossFactionPay) : 0,
    zalTax:
      card.faction === 'Zal' && parsed.zalTax !== null
        ? Math.max(0, parsed.zalTax - crossFactionPay)
        : null,
    extraDiscard,
    costReductionBlocked,
    convertedToAbsorb: false,
    usedAlternateCost: false,
  };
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

export function canCardConsumeLockedPay(
  state: MatchState | undefined,
  player: PlayerState,
  card: CardDefinition,
  options?: { asPurityToken?: boolean }
): boolean {
  const pay = player.activePayDiscount;
  if (!pay?.lockedIn) return true;
  if (options?.asPurityToken) return false;
  if (!doesCardMatchPayFilter(card, pay.filter)) return false;
  const kingdomL2Active =
    getEffectiveLoyalty(player, 'Kingdom') >= 2 &&
    !isFactionTierSuppressed(player, 'Kingdom', 2, state);
  return cardHasFaction(card, 'Kingdom') || kingdomL2Active;
}

export function validateCardPlay(
  card: CardDefinition,
  player: PlayerState,
  row: BoardRow,
  slotIndex: number,
  options?: {
    bypassCostChecks?: boolean;
    fromHand?: boolean;
    state?: MatchState;
    useAlternateCost?: boolean;
    asPurityToken?: boolean;
    forHeadline?: boolean;
    forHerald?: boolean;
    cnDiscount?: number;
    excludeAbsorbInstanceId?: string;
    ignoreLoyaltyCheck?: boolean;
  }
): CardLegalityResult {
  if (card.isMpCard) {
    return {
      legal: false,
      reason: 'Facedown MP cards cannot be played onto slots—spend them to pay MP costs or attach them to Sorcerer cards.',
    };
  }
  if (card.faceState === 'VOID' && !options?.asPurityToken) {
    return {
      legal: false,
      reason: 'Void Cards have no text or stats and cannot be played onto the field.',
    };
  }
  if (card.layout === 'Rules') {
    return { legal: false, reason: 'Rules reference cards cannot be played onto the board.' };
  }

  if (
    options?.fromHand &&
    player.activePayDiscount?.lockedIn &&
    !canCardConsumeLockedPay(options?.state, player, card, {
      asPurityToken: options?.asPurityToken,
    })
  ) {
    return {
      legal: false,
      reason: `Active Pay (${player.activePayDiscount.sourceName}) locks you into playing a matching card (or Cancel Pay first).`,
    };
  }

  if (options?.fromHand && options?.state && !options?.asPurityToken) {
    const canPlayHook = getCardHooks(card)?.canPlayFromHand;
    if (canPlayHook) {
      const err = canPlayHook({ state: options.state, playerId: player.id, card });
      if (err) {
        return { legal: false, reason: err };
      }
    }
  }

  if (
    card.faction !== 'Zal' &&
    !card.l0Override &&
    !options?.asPurityToken &&
    !options?.ignoreLoyaltyCheck
  ) {
    const declared = getEffectiveLoyalty(player, card.faction);
    const required = card.loyaltyLevel ?? 0;
    const hasL0Purity = Boolean(player.allFactionsL0);
    if (required > declared && !(required <= 0) && !hasL0Purity) {
      return {
        legal: false,
        reason: `Requires ${card.faction} Loyalty ${required} (declared: ${declared}).`,
      };
    }
    if (hasL0Purity && required > Math.max(declared, 0) && required > 0) {
      return {
        legal: false,
        reason: `Requires ${card.faction} Loyalty ${required} (Purity grants L0 only).`,
      };
    }
  }

  if (options?.asPurityToken) {
    if (row !== 'front') {
      return { legal: false, reason: 'Purity tokens must be played into Front slots.' };
    }
  } else if (!options?.forHeadline && !isRowAllowedForCard(card, row)) {
    return {
      legal: false,
      reason: `${card.name || card.id} belongs in ${card.region}, not ${row === 'front' ? 'Front' : 'Back'}.`,
    };
  }

  const targetSlots = row === 'front' ? player.frontSlots : player.backSlots;
  const rowCap = getRowSlotCapacity(options?.state, player, row);
  const cardIgnoresLimit = Boolean(
    !options?.asPurityToken && doesCardIgnoreSlotLimit(card, row)
  );
  const allowOverflow = Boolean(options?.forHeadline || options?.forHerald || cardIgnoresLimit);
  const nonIgnoredOccupied = targetSlots.filter(
    (s) => s !== null && !doesInstanceIgnoreSlotLimit(s, row)
  ).length;

  if (slotIndex < 0 || (!allowOverflow && slotIndex >= rowCap)) {
    return { legal: false, reason: `Slot ${slotIndex + 1} is out of bounds.` };
  }
  if (!allowOverflow && nonIgnoredOccupied >= rowCap) {
    return {
      legal: false,
      reason: `${row === 'front' ? 'Front' : 'Back'} row slot cap (${rowCap}) reached.`,
    };
  }
  if (
    !options?.forHeadline &&
    !options?.forHerald &&
    slotIndex < targetSlots.length &&
    targetSlots[slotIndex] !== null
  ) {
    return { legal: false, reason: `Slot ${slotIndex + 1} is already occupied.` };
  }

  // Note: Unique card conflicts (General Keywords #66) are resolved interactively on stack
  // resolution (destroy existing copy to play the new one, or destroy newly played copy).

  const effectiveLoyalty: LoyaltyAllocation = {
    Kingdom: getEffectiveUnsuppressedTier(player, 'Kingdom', options?.state),
    Sorcerers: getEffectiveUnsuppressedTier(player, 'Sorcerers', options?.state),
    Machines: getEffectiveUnsuppressedTier(player, 'Machines', options?.state),
    Reanimators: getEffectiveUnsuppressedTier(player, 'Reanimators', options?.state),
    Arena: getEffectiveUnsuppressedTier(player, 'Arena', options?.state),
    'Gene Hunters': getEffectiveUnsuppressedTier(player, 'Gene Hunters', options?.state),
    Chronites: getEffectiveUnsuppressedTier(player, 'Chronites', options?.state),
  };
  const topology = getBoardTopology(effectiveLoyalty);
  const arenaCap =
    topology.arenaFrontCap ?? (cardHasFaction(card, 'Arena') ? 1 : null);
  if (!options?.forHeadline && row === 'front' && cardHasFaction(card, 'Arena') && arenaCap !== null) {
    const activeArenaFrontCount = player.frontSlots.filter(
      (slot) =>
        slot !== null &&
        slot.controller === player.id &&
        !getEffectiveHooksForInstance(slot).some((h) => h.isInactive?.(slot)) &&
        instHasFaction(slot, 'Arena') &&
        !slot.customFlags?.ignoreFrontCap
    ).length;
    if (activeArenaFrontCount >= arenaCap) {
      return {
        legal: false,
        reason: `Arena Front limit reached (${arenaCap} active Arena card${arenaCap > 1 ? 's' : ''} at L${effectiveLoyalty.Arena}).`,
      };
    }
  }

  if (options?.fromHand && cardHasFaction(card, 'Reanimators') && !options?.asPurityToken) {
    const cap = getReanimatorHandPlayLimit(player);
    if (player.reanimatorHandPlaysThisTurn >= cap) {
      return {
        legal: false,
        reason: `Reanimators hand-play cap reached (${player.reanimatorHandPlaysThisTurn}/${cap} this turn).`,
      };
    }
  }

  if (!options?.bypassCostChecks) {
    const effCost = getEffectivePlayCost(options?.state, player, card, {
      useAlternateCost: options?.useAlternateCost,
      asPurityToken: options?.asPurityToken,
      cnDiscount: options?.cnDiscount,
      fromOutsideField: !options?.forHeadline,
    });

    if (effCost.kingdomLv !== null && effCost.kingdomLv > player.resources.kingdomLv) {
      const baseLv = parseKingdomLevelCost(card.cost) ?? effCost.kingdomLv;
      const discount = Math.max(0, baseLv - effCost.kingdomLv);
      return {
        legal: false,
        reason: `Requires Kingdom LV ${effCost.kingdomLv}${
          discount > 0 ? ` (LV${baseLv} - Pay ${discount})` : ''
        } (current LV: ${player.resources.kingdomLv}).`,
      };
    }

    if (effCost.machineMaterial > player.resources.machineMaterial) {
      return {
        legal: false,
        reason: `Requires ${effCost.machineMaterial}M (have ${player.resources.machineMaterial}M).`,
      };
    }
    if (effCost.machinePower > 0) {
      const scanBoards = options?.state
        ? [
            ...options.state.players.P1.frontSlots,
            ...options.state.players.P1.backSlots,
            ...options.state.players.P2.frontSlots,
            ...options.state.players.P2.backSlots,
          ]
        : [...player.frontSlots, ...player.backSlots];
      const storedP = scanBoards.reduce(
        (sum, s) =>
          sum +
          (s && s.controller === player.id ? Math.max(0, s.customCounters?.storedPower ?? 0) : 0),
        0
      );
      const totalP = player.resources.machinePower + storedP;
      if (effCost.machinePower > totalP) {
        return {
          legal: false,
          reason: `Requires ${effCost.machinePower}P (have ${totalP}P).`,
        };
      }
    }

    if (effCost.arenaEitherCheerOrBoo > 0) {
      if (
        player.resources.arenaCheers < effCost.arenaEitherCheerOrBoo &&
        player.resources.arenaBoos < effCost.arenaEitherCheerOrBoo
      ) {
        return {
          legal: false,
          reason: `Requires ${effCost.arenaEitherCheerOrBoo}C or ${effCost.arenaEitherCheerOrBoo}B (have ${player.resources.arenaCheers}C / ${player.resources.arenaBoos}B).`,
        };
      }
    } else {
      if (effCost.arenaCheers > player.resources.arenaCheers) {
        return {
          legal: false,
          reason: `Requires ${effCost.arenaCheers}C (have ${player.resources.arenaCheers}C).`,
        };
      }
      if (effCost.arenaBoos > player.resources.arenaBoos) {
        return {
          legal: false,
          reason: `Requires ${effCost.arenaBoos}B (have ${player.resources.arenaBoos}B).`,
        };
      }
    }

    if (effCost.sorcererMp > 0) {
      const availMp = getAvailableMpToSpend(player);
      if (effCost.sorcererMp > availMp) {
        return {
          legal: false,
          reason: `Requires ${effCost.sorcererMp}MP (have ${availMp}MP — flip a hand card into MP first).`,
        };
      }
    }

    if (effCost.geneAbsorb > 0) {
      const mState = options?.state;
      const isLockedInState = (pid: PlayerId, r: BoardRow, idx: number): boolean =>
        Boolean(
          mState?.lockedSlots.some((l) => l.owner === pid && l.row === r && l.slotIndex === idx)
        );
      const isInstInactiveLocal = (s: BoardCardInstance): boolean => {
        if (s.card.isMpCard || s.card.faceState === 'VOID') return true;
        return getEffectiveHooksForInstance(s).some((h) => Boolean(h.isInactive?.(s)));
      };
      const excludeAbsorbId = options?.excludeAbsorbInstanceId;
      let totalAbsorbable = 0;
      const boardsToScan: Array<{ pid: PlayerId; p: PlayerState }> = mState
        ? [
            { pid: 'P1', p: mState.players.P1 },
            { pid: 'P2', p: mState.players.P2 },
          ]
        : [{ pid: player.id, p: player }];
      for (const { pid, p } of boardsToScan) {
        p.frontSlots.forEach((s, idx) => {
          if (
            s &&
            s.instanceId !== excludeAbsorbId &&
            s.controller === player.id &&
            !isInstInactiveLocal(s) &&
            !isLockedInState(pid, 'front', idx)
          ) {
            totalAbsorbable += 1 + (s.absorbedCards?.length ?? 0);
          }
        });
        p.backSlots.forEach((s, idx) => {
          if (
            s &&
            s.instanceId !== excludeAbsorbId &&
            s.controller === player.id &&
            !isInstInactiveLocal(s) &&
            !isLockedInState(pid, 'back', idx)
          ) {
            totalAbsorbable += 1 + (s.absorbedCards?.length ?? 0);
          }
        });
      }
      if (effCost.geneAbsorb > totalAbsorbable) {
        return {
          legal: false,
          reason: `Requires Absorbing ${effCost.geneAbsorb} card(s) on the field (A${effCost.geneAbsorb}, have ${totalAbsorbable}).`,
        };
      }
    }

    if (options?.fromHand || options?.forHeadline || options?.forHerald) {
      const isNonHandZone = Boolean(options?.forHeadline || options?.forHerald);
      const otherHandCount = isNonHandZone
        ? player.hand.length
        : Math.max(0, player.hand.length - 1);
      const cnNeededFromHand = Math.max(
        0,
        effCost.chroniteCn -
          player.resources.chroniteCn -
          (player.chroniteSetAsideCards?.length ?? 0)
      );
      const totalHandRequired =
        effCost.sorcererObliterate +
        cnNeededFromHand +
        effCost.reanimatorBury +
        (effCost.zalTax ?? 0) +
        effCost.extraDiscard;
      if (totalHandRequired > otherHandCount) {
        return {
          legal: false,
          reason: `Requires ${totalHandRequired} ${isNonHandZone ? '' : 'other '}card${totalHandRequired > 1 ? 's' : ''} in hand to pay costs (have ${otherHandCount}).`,
        };
      }
      if (effCost.sorcererMp > 0) {
        const nonMpHandCount = isNonHandZone
          ? player.hand.filter((c) => !c.isMpCard).length
          : Math.max(0, player.hand.filter((c) => !c.isMpCard).length - (card.isMpCard ? 0 : 1));
        const handShortfallFromMp = Math.max(0, totalHandRequired - nonMpHandCount);
        const availMp = getAvailableMpToSpend(player);
        if (availMp - handShortfallFromMp < effCost.sorcererMp) {
          return {
            legal: false,
            reason: `Requires ${effCost.sorcererMp}MP plus ${totalHandRequired} hand card(s) to pay costs.`,
          };
        }
      }
    }
  }

  return { legal: true, reason: null };
}

export function canPayHeadlineCrowdMemberCost(
  state: MatchState,
  actorId: PlayerId,
  inst: BoardCardInstance
): CardLegalityResult {
  if (inst.card.faceState !== 'CROWD_MEMBER') {
    return { legal: true, reason: null };
  }
  const revealedCard: CardDefinition = { ...inst.card, faceState: 'NORMAL' };
  const actor = state.players[actorId];
  return validateCardPlay(revealedCard, actor, 'front', 0, {
    state,
    forHeadline: true,
    excludeAbsorbInstanceId: inst.instanceId,
  });
}
