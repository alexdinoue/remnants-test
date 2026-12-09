import type { CardAbilityDefinition, CardDefinition, CardHooks, CardScriptDefinition } from '../types';
import { ARENA_CARDS } from './arena';
import { KINGDOM_CARDS } from './kingdom';
import { OTHER_FACTION_CARDS } from './otherFactions';
import { SORCERERS_CARDS } from './sorcerers';

/**
 * Unified Card Registry assembled from self-contained per-faction modules.
 * Core engine files query this registry via getCardScript / getCardHooks —
 * never via hardcoded card ID checks.
 */
export const CARD_EFFECT_REGISTRY: Record<string, CardScriptDefinition> = {
  ...KINGDOM_CARDS,
  ...SORCERERS_CARDS,
  ...ARENA_CARDS,
  ...OTHER_FACTION_CARDS,
};

export function getCardScript(card: CardDefinition | string): CardScriptDefinition | null {
  const id = typeof card === 'string' ? card : card.id;
  return CARD_EFFECT_REGISTRY[id] ?? null;
}

export function getCardHooks(card: CardDefinition | string): CardHooks | null {
  return getCardScript(card)?.hooks ?? null;
}

export function getScriptedCardCount(): number {
  return Object.keys(CARD_EFFECT_REGISTRY).length;
}

export function getBoardAbilitiesForCard(card: CardDefinition): CardAbilityDefinition[] {
  const script = getCardScript(card);
  if (!script?.abilities) return [];
  return script.abilities.filter(
    (a) => a.activationType === 'USE' || a.activationType === 'EXH'
  );
}

export function getHandAbilitiesForCard(card: CardDefinition): CardAbilityDefinition[] {
  const script = getCardScript(card);
  if (!script?.abilities) return [];
  return script.abilities.filter((a) => a.activationType === 'HAND');
}

export function getOblivionAbilitiesForCard(card: CardDefinition): CardAbilityDefinition[] {
  const script = getCardScript(card);
  if (!script?.abilities) return [];
  return script.abilities.filter((a) => a.activationType === 'OBL');
}
