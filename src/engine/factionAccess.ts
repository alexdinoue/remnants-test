import {
  NON_ZAL_FACTIONS,
  cardHasFaction,
  getEffectiveLoyalty,
  isFactionTierSuppressed,
  normalizeLeadingOrder,
} from './factions';
export { getEffectiveLoyalty };
import type {
  CardDefinition,
  GrantedFactionRule,
  LoyaltyAllocation,
  MatchState,
  NonZalFactionId,
  PlayerId,
  PlayerState,
} from './types';

export interface ActiveFactionAccess {
  faction: NonZalFactionId;
  tier: number;
  source: 'declared' | 'modified' | 'lr0-component';
}

export interface RulePriorityEntry {
  kind: 'FACTION_RULE' | 'CARD_EFFECT' | 'GENERAL_RULE';
  playerId: PlayerId;
  faction?: NonZalFactionId;
  /** Optional card SPD for tie-breaking among card effects (higher SPD resolves first) */
  spd?: number;
  /** Optional creation/instance sequence for older-card tie-break (lower seq = older = first) */
  ageSeq?: number;
}

/**
 * Returns a full LoyaltyAllocation reflecting declared Loyalty + dynamic mid-game modifiers.
 */
export function getEffectiveLoyaltyAllocation(player: PlayerState): LoyaltyAllocation {
  return {
    Kingdom: getEffectiveLoyalty(player, 'Kingdom'),
    Sorcerers: getEffectiveLoyalty(player, 'Sorcerers'),
    Machines: getEffectiveLoyalty(player, 'Machines'),
    Reanimators: getEffectiveLoyalty(player, 'Reanimators'),
    Arena: getEffectiveLoyalty(player, 'Arena'),
    'Gene Hunters': getEffectiveLoyalty(player, 'Gene Hunters'),
    Chronites: getEffectiveLoyalty(player, 'Chronites'),
  };
}

function collectPlayerZoneCards(player: PlayerState, state?: MatchState): CardDefinition[] {
  const cards: CardDefinition[] = [
    ...player.hand,
    ...player.discard,
    ...player.oblivion,
    ...player.orphans,
    ...(player.chroniteSetAsideCards ?? []),
  ];
  const boardInstances = state
    ? [
        ...state.players.P1.frontSlots,
        ...state.players.P1.backSlots,
        ...state.players.P2.frontSlots,
        ...state.players.P2.backSlots,
      ]
    : [...player.frontSlots, ...player.backSlots];
  for (const inst of boardInstances) {
    if (!inst) continue;
    if (inst.controller === player.id) {
      cards.push(inst.card);
      if (inst.attachedMp.length > 0) {
        cards.push(...inst.attachedMp);
      }
      for (const abs of inst.absorbedCards ?? []) {
        if (!abs.faceDownHusk) {
          cards.push(abs.card);
        }
      }
      if ((inst.mergedCards ?? []).length > 0) {
        cards.push(...inst.mergedCards);
      }
    }
    for (const att of inst.attachedActiveCards ?? []) {
      if (att.controller === player.id) {
        cards.push(att.card);
      }
    }
  }
  return cards;
}

/**
 * Checks whether a player currently possesses any card or resource component from `faction`
 * (Loyalty tab rule #3: LR0 faction rules unlock mid-game whenever a player acquires or
 * generates any card or component from a faction they did not start the game loyal to).
 */
export function hasFactionComponent(
  player: PlayerState,
  faction: NonZalFactionId,
  state?: MatchState
): boolean {
  const res = player.resources;
  switch (faction) {
    case 'Kingdom':
      if (res.kingdomLv > 1 || player.activePayDiscount !== null) return true;
      break;
    case 'Sorcerers':
      if (res.sorcererMp > 0) return true;
      break;
    case 'Machines':
      if (res.machineMaterial > 0 || res.machinePower > 0) return true;
      break;
    case 'Arena':
      if (res.arenaCheers > 0 || res.arenaBoos > 0) return true;
      break;
    case 'Chronites':
      if (res.chroniteCn > 0 || (player.chroniteSetAsideCards?.length ?? 0) > 0) return true;
      break;
    case 'Reanimators':
    case 'Gene Hunters':
      break;
  }

  // Check board instances for Chimera-style allFactionsL0 flag (by controller across both boards)
  const boardInstances = state
    ? [
        ...state.players.P1.frontSlots,
        ...state.players.P1.backSlots,
        ...state.players.P2.frontSlots,
        ...state.players.P2.backSlots,
      ]
    : [...player.frontSlots, ...player.backSlots];
  for (const inst of boardInstances) {
    if (!inst) continue;
    if (inst.controller === player.id && inst.customFlags?.allFactionsL0) return true;
    for (const att of inst.attachedActiveCards ?? []) {
      if (att.controller === player.id && att.customFlags?.allFactionsL0) return true;
    }
  }

  const cards = collectPlayerZoneCards(player, state);
  for (const card of cards) {
    if (card.faceState === 'VOID') continue;
    if (cardHasFaction(card, faction)) return true;
    if (faction === 'Sorcerers' && card.isMpCard) return true;
    if (faction === 'Machines' && card.faceState === 'DRONE') return true;
    if (faction === 'Gene Hunters' && card.faceState === 'HUSK') return true;
    if (faction === 'Arena' && card.faceState === 'CROWD_MEMBER') return true;
  }
  if (
    player.deck.some(
      (c) => !c.isMpCard && c.faceState !== 'VOID' && Boolean(c.allFactionsL0Permanent)
    )
  ) {
    return true;
  }
  return false;
}

/**
 * Returns the highest Faction Rule Loyalty Tier currently active for `player` in `faction`:
 * - `1..4` when the player has effective Loyalty >= 1 (respecting suppressedFactionTiers)
 * - `0` (LR0) when effective Loyalty is 0, but the player holds a card/component of that faction
 *   (or `allFactionsL0` is active), unless `suppressAllLr0AndGrantedRules` is set
 * - `null` when the player has neither Loyalty nor any component from that faction
 */
export function getEffectiveFactionTier(
  player: PlayerState,
  faction: NonZalFactionId,
  state?: MatchState
): number | null {
  let effectiveLoyalty = getEffectiveLoyalty(player, faction);
  while (effectiveLoyalty > 0 && isFactionTierSuppressed(player, faction, effectiveLoyalty, state)) {
    effectiveLoyalty -= 1;
  }
  if (effectiveLoyalty > 0) return effectiveLoyalty;
  if (player.allFactionsL0 && !player.suppressAllLr0AndGrantedRules) return 0;
  if (player.suppressAllLr0AndGrantedRules) return null;
  if (hasFactionComponent(player, faction, state)) return 0;
  return null;
}

/**
 * Checks whether `player` currently has access to a faction rule requiring `minTier` (0..4),
 * including dynamically acquired LR0 access, dynamic loyalty modifiers, and temporarily
 * granted opponent faction rules (ignoring Loyalty restrictions).
 */
export function hasFactionAccess(
  player: PlayerState,
  faction: NonZalFactionId,
  minTier: number,
  ruleId?: string,
  state?: MatchState
): boolean {
  if (
    !player.suppressAllLr0AndGrantedRules &&
    player.grantedFactionRules?.some(
      (grant) =>
        grant.faction === faction &&
        ((ruleId && grant.ruleId === ruleId) ||
          (!ruleId && grant.ruleId.startsWith('TIER:') && grant.minTier === minTier))
    )
  ) {
    return true;
  }
  const effectiveLoyalty = getEffectiveLoyalty(player, faction);
  if (minTier > 0 && isFactionTierSuppressed(player, faction, minTier, state)) {
    return false;
  }
  if (effectiveLoyalty >= minTier && minTier > 0) {
    return !isFactionTierSuppressed(player, faction, minTier, state);
  }
  const tier = getEffectiveFactionTier(player, faction, state);
  return tier !== null && tier >= minTier;
}

/**
 * Lists every faction currently active for a player (declared, dynamically modified, or LR0).
 */
export function getActiveFactionsForPlayer(
  player: PlayerState,
  state?: MatchState
): ActiveFactionAccess[] {
  const active: ActiveFactionAccess[] = [];
  for (const faction of NON_ZAL_FACTIONS) {
    const declared = player.loyalty[faction] ?? 0;
    const effective = getEffectiveLoyalty(player, faction);
    if (effective > 0) {
      active.push({
        faction,
        tier: effective,
        source: effective !== declared ? 'modified' : 'declared',
      });
    } else if (!player.suppressAllLr0AndGrantedRules && (player.allFactionsL0 || hasFactionComponent(player, faction, state))) {
      active.push({
        faction,
        tier: 0,
        source: 'lr0-component',
      });
    }
  }
  return active;
}

/**
 * Grants a temporary faction rule to `targetPlayer` until the start of `rule.expiresOnStartOf`'s turn.
 */
export function grantTemporaryFactionRule(
  state: MatchState,
  targetPlayer: PlayerId,
  rule: GrantedFactionRule
): MatchState {
  const p = state.players[targetPlayer];
  const existing = p.grantedFactionRules ?? [];
  return {
    ...state,
    players: {
      ...state.players,
      [targetPlayer]: {
        ...p,
        grantedFactionRules: [...existing, rule],
      },
    },
  };
}

/**
 * Expires any temporarily granted faction rules scheduled to end at `startingPlayer`'s Start phase.
 */
export function expireGrantedFactionRulesOnStart(
  state: MatchState,
  startingPlayer: PlayerId
): MatchState {
  let next = state;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = next.players[pid];
    if (!p.grantedFactionRules || p.grantedFactionRules.length === 0) continue;
    const remaining = p.grantedFactionRules.filter((g) => g.expiresOnStartOf !== startingPlayer);
    if (remaining.length !== p.grantedFactionRules.length) {
      next = {
        ...next,
        players: {
          ...next.players,
          [pid]: {
            ...p,
            grantedFactionRules: remaining,
          },
        },
      };
    }
  }
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = next.players[pid];
    if (p.suppressedFactionTiers && p.suppressedFactionTiers.length > 0) {
      const remSup = p.suppressedFactionTiers.filter((s) => s.expiresOnStartOf !== startingPlayer);
      if (remSup.length !== p.suppressedFactionTiers.length) {
        next = {
          ...next,
          players: {
            ...next.players,
            [pid]: { ...p, suppressedFactionTiers: remSup },
          },
        };
      }
    }
    const latestP = next.players[pid];
    if (
      latestP.forcedOpponentRuleActivation &&
      latestP.forcedOpponentRuleActivation.expiresOnStartOf === startingPlayer
    ) {
      next = {
        ...next,
        players: {
          ...next.players,
          [pid]: { ...latestP, forcedOpponentRuleActivation: null },
        },
      };
    }
  }
  return next;
}

/**
 * Expires any temporarily granted faction rules or forced opponent rule activations
 * scheduled to end at the start of `endingPlayer`'s End phase.
 */
export function expireGrantedFactionRulesOnEnd(
  state: MatchState,
  endingPlayer: PlayerId
): MatchState {
  let next = state;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = next.players[pid];
    if (p.grantedFactionRules && p.grantedFactionRules.length > 0) {
      const remaining = p.grantedFactionRules.filter((g) => g.expiresOnEndOf !== endingPlayer);
      if (remaining.length !== p.grantedFactionRules.length) {
        next = {
          ...next,
          players: {
            ...next.players,
            [pid]: {
              ...p,
              grantedFactionRules: remaining,
            },
          },
        };
      }
    }
    const latestP = next.players[pid];
    if (
      latestP.forcedOpponentRuleActivation &&
      latestP.forcedOpponentRuleActivation.expiresOnEndOf === endingPlayer
    ) {
      next = {
        ...next,
        players: {
          ...next.players,
          [pid]: { ...latestP, forcedOpponentRuleActivation: null },
        },
      };
    }
  }
  return next;
}

/**
 * Adjusts a player's mid-game dynamic loyalty modifier for `faction` by `delta`.
 */
export function adjustLoyaltyModifier(
  state: MatchState,
  playerId: PlayerId,
  faction: NonZalFactionId,
  delta: number
): MatchState {
  if (delta === 0) return state;
  const p = state.players[playerId];
  const prevDelta = p.loyaltyModifiers?.[faction] ?? 0;
  const nextModifiers = {
    ...p.loyaltyModifiers,
    [faction]: prevDelta + delta,
  };
  const updatedPlayer: PlayerState = {
    ...p,
    loyaltyModifiers: nextModifiers,
  };
  const effectiveAlloc = getEffectiveLoyaltyAllocation(updatedPlayer);
  return {
    ...state,
    players: {
      ...state.players,
      [playerId]: {
        ...updatedPlayer,
        leadingLoyaltyOrder: normalizeLeadingOrder(effectiveAlloc, p.leadingLoyaltyOrder),
      },
    },
  };
}

function getKindRank(kind: RulePriorityEntry['kind']): number {
  switch (kind) {
    case 'FACTION_RULE':
      return 3;
    case 'GENERAL_RULE':
      return 2;
    case 'CARD_EFFECT':
      return 1;
  }
}

function getLeadingRank(player: PlayerState, faction: NonZalFactionId | undefined): number {
  if (!faction) return 99;
  const order = normalizeLeadingOrder(
    getEffectiveLoyaltyAllocation(player),
    player.leadingLoyaltyOrder
  );
  const idx = order.indexOf(faction);
  return idx === -1 ? 99 : idx;
}

/**
 * Canonical GA #15 Timing Conflict comparator (returns < 0 if `a` resolves before `b`):
 * Higher Loyalty Faction Rules > Leading Loyalty Faction Rules > General Rules
 * > faster cards > older cards > Active Player > Defending Player.
 */
export function compareRulePriority(
  a: RulePriorityEntry,
  b: RulePriorityEntry,
  state: MatchState
): number {
  const kindDiff = getKindRank(b.kind) - getKindRank(a.kind);
  if (kindDiff !== 0) return kindDiff;

  if (a.kind === 'FACTION_RULE' && b.kind === 'FACTION_RULE') {
    const aTier = a.faction ? (getEffectiveFactionTier(state.players[a.playerId], a.faction, state) ?? -1) : -1;
    const bTier = b.faction ? (getEffectiveFactionTier(state.players[b.playerId], b.faction, state) ?? -1) : -1;
    if (bTier !== aTier) return bTier - aTier;

    const aLead = getLeadingRank(state.players[a.playerId], a.faction);
    const bLead = getLeadingRank(state.players[b.playerId], b.faction);
    if (aLead !== bLead) return aLead - bLead;
  }

  if (a.kind === 'CARD_EFFECT' && b.kind === 'CARD_EFFECT') {
    const aSpd = a.spd ?? 0;
    const bSpd = b.spd ?? 0;
    if (bSpd !== aSpd) return bSpd - aSpd;

    const aAge = a.ageSeq ?? Number.MAX_SAFE_INTEGER;
    const bAge = b.ageSeq ?? Number.MAX_SAFE_INTEGER;
    if (aAge !== bAge) return aAge - bAge;
  }

  if (a.playerId !== b.playerId) {
    return a.playerId === state.activePlayer ? -1 : 1;
  }

  return 0;
}
