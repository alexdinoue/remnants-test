import type {
  BoardCardInstance,
  CardAbilityDefinition,
  CardDefinition,
  CardHooks,
  CardScriptDefinition,
  CustomOpHandler,
  EffectOp,
  TurnPhase,
} from '../types';
import { ARENA_CARDS, ARENA_CUSTOM_OPS } from './arena';
import { CHRONITES_CARDS, CHRONITES_CUSTOM_OPS } from './chronites';
import { GENE_HUNTERS_CARDS, GENE_HUNTERS_CUSTOM_OPS } from './geneHunters';
import { KINGDOM_CARDS } from './kingdom';
import { MACHINES_CARDS, MACHINES_CUSTOM_OPS } from './machines';
import { OTHER_FACTION_CARDS } from './otherFactions';
import { REANIMATORS_CARDS, REANIMATORS_CUSTOM_OPS } from './reanimators';
import { SORCERERS_CARDS, SORCERERS_CUSTOM_OPS } from './sorcerers';
import { ZAL_CARDS, ZAL_CUSTOM_OPS } from './zal';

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
  ...CHRONITES_CARDS,
  ...REANIMATORS_CARDS,
  ...MACHINES_CARDS,
  ...GENE_HUNTERS_CARDS,
  ...ZAL_CARDS,
};

export const CUSTOM_OP_REGISTRY: Record<string, CustomOpHandler> = {
  ...ARENA_CUSTOM_OPS,
  ...CHRONITES_CUSTOM_OPS,
  ...REANIMATORS_CUSTOM_OPS,
  ...MACHINES_CUSTOM_OPS,
  ...GENE_HUNTERS_CUSTOM_OPS,
  ...SORCERERS_CUSTOM_OPS,
  ...ZAL_CUSTOM_OPS,
};

export function getCustomOpHandler(handlerId: string): CustomOpHandler | null {
  return CUSTOM_OP_REGISTRY[handlerId] ?? null;
}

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

export function getDiscardAbilitiesForCard(card: CardDefinition): CardAbilityDefinition[] {
  const script = getCardScript(card);
  if (!script?.abilities) return [];
  return script.abilities.filter((a) => a.activationType === 'DIS');
}

function isFaceDownOrTokenInstance(inst: BoardCardInstance): boolean {
  const fs = inst.card.faceState;
  return (
    fs === 'CROWD_MEMBER' ||
    fs === 'DRONE' ||
    fs === 'HUSK' ||
    fs === 'VOID' ||
    Boolean(inst.customFlags?.isClownToken) ||
    Boolean(inst.customFlags?.isPurityToken) ||
    Boolean(inst.customFlags?.isBarracksToken)
  );
}

function isNonGeneOverlayEntry(entry: BoardCardInstance['absorbedCards'][number]): boolean {
  return Boolean(entry.card.originalFace && !/\bGene\b/.test(entry.card.effects));
}

export function areInstanceGeneEffectsSuppressed(inst: BoardCardInstance): boolean {
  if (inst.effectsDisabled || isFaceDownOrTokenInstance(inst) || inst.card.isMpCard) return true;
  const baseScript = getCardScript(inst.card);
  if (baseScript?.hooks?.isInactive?.(inst)) return true;
  for (const merged of inst.mergedCards ?? []) {
    if (getCardScript(merged)?.hooks?.isInactive?.(inst)) return true;
  }
  if (inst.copiedEffectCard && getCardScript(inst.copiedEffectCard)?.hooks?.isInactive?.(inst)) {
    return true;
  }
  if (baseScript?.hooks?.suppressesGeneEffects?.(inst)) return true;
  if (baseScript?.gene?.hooks?.suppressesGeneEffects?.(inst)) return true;
  for (const entry of inst.absorbedCards ?? []) {
    if (entry.faceDownHusk || isNonGeneOverlayEntry(entry)) continue;
    const sc = getCardScript(entry.card);
    if (sc?.gene?.hooks?.suppressesGeneEffects?.(inst)) return true;
    if (entry.allEffectsAsGene && sc?.hooks?.suppressesGeneEffects?.(inst)) return true;
  }
  return false;
}

export function getEffectiveHooksForInstance(inst: BoardCardInstance): CardHooks[] {
  if (inst.effectsDisabled || isFaceDownOrTokenInstance(inst) || inst.card.isMpCard) return [];
  const hooks: CardHooks[] = [];
  const baseScript = getCardScript(inst.card);
  if (baseScript?.hooks) hooks.push(baseScript.hooks);

  const geneSuppressed = areInstanceGeneEffectsSuppressed(inst);
  if (!geneSuppressed) {
    if (baseScript?.gene?.hooks) hooks.push(baseScript.gene.hooks);
    for (const entry of inst.absorbedCards ?? []) {
      if (entry.faceDownHusk || isNonGeneOverlayEntry(entry)) continue;
      const sc = getCardScript(entry.card);
      if (!sc) continue;
      if (sc.gene?.hooks) hooks.push(sc.gene.hooks);
      if (entry.allEffectsAsGene && sc.hooks) hooks.push(sc.hooks);
    }
  }

  for (const merged of inst.mergedCards ?? []) {
    const msc = getCardScript(merged);
    if (msc?.hooks) hooks.push(msc.hooks);
    if (!geneSuppressed && msc?.gene?.hooks) hooks.push(msc.gene.hooks);
  }

  if (inst.copiedEffectCard) {
    const csc = getCardScript(inst.copiedEffectCard);
    if (csc?.hooks) hooks.push(csc.hooks);
    if (!geneSuppressed && csc?.gene?.hooks) hooks.push(csc.gene.hooks);
  }

  const inactiveHook = hooks.find((h) => Boolean(h.isInactive && h.isInactive(inst)));
  if (inactiveHook) {
    return [
      {
        isInactive: inactiveHook.isInactive,
        getBaseStats: inactiveHook.getBaseStats,
        onAttachedMpDepleted: inactiveHook.onAttachedMpDepleted,
        syncInstanceForAttachedMp: inactiveHook.syncInstanceForAttachedMp,
      },
    ];
  }

  return hooks;
}

export function getEffectiveAbilitiesForInstance(
  inst: BoardCardInstance
): CardAbilityDefinition[] {
  if (inst.effectsDisabled || isFaceDownOrTokenInstance(inst) || inst.card.isMpCard) return [];
  if (getEffectiveHooksForInstance(inst).some((h) => Boolean(h.isInactive && h.isInactive(inst)))) {
    return [];
  }
  const abilities: CardAbilityDefinition[] = [];
  const seenIds = new Set<string>();

  const pushAbility = (a: CardAbilityDefinition, suffix?: string | number, forceSuffix = false) => {
    if (a.activationType !== 'USE' && a.activationType !== 'EXH') return;
    let id = forceSuffix && suffix !== undefined ? `${a.abilityId}#${suffix}` : a.abilityId;
    if (seenIds.has(id)) {
      id = `${a.abilityId}#${suffix ?? seenIds.size}`;
    }
    seenIds.add(id);
    abilities.push(id === a.abilityId ? a : { ...a, abilityId: id });
  };

  for (const a of getBoardAbilitiesForCard(inst.card)) {
    pushAbility(a);
  }

  const geneSuppressed = areInstanceGeneEffectsSuppressed(inst);
  if (!geneSuppressed) {
    const baseGeneAbilities = getCardScript(inst.card)?.gene?.abilities ?? [];
    for (const a of baseGeneAbilities) {
      pushAbility(a);
    }
    for (const entry of inst.absorbedCards ?? []) {
      if (entry.faceDownHusk || isNonGeneOverlayEntry(entry)) continue;
      const sc = getCardScript(entry.card);
      if (!sc) continue;
      for (const a of sc.gene?.abilities ?? []) {
        pushAbility(a, entry.attachedAtSeq);
      }
      if (entry.allEffectsAsGene) {
        for (const a of sc.abilities ?? []) {
          pushAbility(a, entry.attachedAtSeq);
        }
      }
    }
  }

  for (let i = 0; i < (inst.mergedCards?.length ?? 0); i++) {
    const merged = inst.mergedCards[i];
    for (const a of getBoardAbilitiesForCard(merged)) {
      pushAbility(a, `m${i}`);
    }
    if (!geneSuppressed) {
      for (const a of getCardScript(merged)?.gene?.abilities ?? []) {
        pushAbility(a, `mg${i}`);
      }
    }
  }

  if (inst.copiedEffectCard) {
    for (const a of getBoardAbilitiesForCard(inst.copiedEffectCard)) {
      pushAbility(a, 'copy');
    }
    if (!geneSuppressed) {
      for (const a of getCardScript(inst.copiedEffectCard)?.gene?.abilities ?? []) {
        pushAbility(a, 'copyg');
      }
    }
  }

  return abilities;
}

export function getEffectivePhaseAutoForInstance(
  inst: BoardCardInstance,
  phase: TurnPhase
): Array<{ ops: EffectOp[]; sourceCard: CardDefinition }> {
  if (inst.effectsDisabled || isFaceDownOrTokenInstance(inst) || inst.card.isMpCard) return [];
  if (getEffectiveHooksForInstance(inst).some((h) => Boolean(h.isInactive && h.isInactive(inst)))) {
    return [];
  }
  const list: Array<{ ops: EffectOp[]; sourceCard: CardDefinition }> = [];

  const baseScript = getCardScript(inst.card);
  const baseAuto = baseScript?.phaseAuto?.[phase];
  if (baseAuto && baseAuto.length > 0) {
    list.push({ ops: baseAuto, sourceCard: inst.card });
  }

  const geneSuppressed = areInstanceGeneEffectsSuppressed(inst);
  if (!geneSuppressed) {
    const baseGeneAuto = baseScript?.gene?.phaseAuto?.[phase];
    if (baseGeneAuto && baseGeneAuto.length > 0) {
      list.push({ ops: baseGeneAuto, sourceCard: inst.card });
    }
    for (const entry of inst.absorbedCards ?? []) {
      if (entry.faceDownHusk || isNonGeneOverlayEntry(entry)) continue;
      const sc = getCardScript(entry.card);
      if (!sc) continue;
      const gAuto = sc.gene?.phaseAuto?.[phase];
      if (gAuto && gAuto.length > 0) {
        list.push({ ops: gAuto, sourceCard: entry.card });
      }
      if (entry.allEffectsAsGene) {
        const sAuto = sc.phaseAuto?.[phase];
        if (sAuto && sAuto.length > 0) {
          list.push({ ops: sAuto, sourceCard: entry.card });
        }
      }
    }
  }

  for (const merged of inst.mergedCards ?? []) {
    const msc = getCardScript(merged);
    const mAuto = msc?.phaseAuto?.[phase];
    if (mAuto && mAuto.length > 0) {
      list.push({ ops: mAuto, sourceCard: merged });
    }
    if (!geneSuppressed) {
      const mgAuto = msc?.gene?.phaseAuto?.[phase];
      if (mgAuto && mgAuto.length > 0) {
        list.push({ ops: mgAuto, sourceCard: merged });
      }
    }
  }

  if (inst.copiedEffectCard) {
    const csc = getCardScript(inst.copiedEffectCard);
    const cAuto = csc?.phaseAuto?.[phase];
    if (cAuto && cAuto.length > 0) {
      list.push({ ops: cAuto, sourceCard: inst.copiedEffectCard });
    }
    if (!geneSuppressed) {
      const cgAuto = csc?.gene?.phaseAuto?.[phase];
      if (cgAuto && cgAuto.length > 0) {
        list.push({ ops: cgAuto, sourceCard: inst.copiedEffectCard });
      }
    }
  }

  return list;
}
