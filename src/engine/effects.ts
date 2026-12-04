import type {
  CardAbilityDefinition,
  CardDefinition,
  CardScriptDefinition,
  EffectContext,
  EffectOp,
  MatchState,
  PlayerId,
  PromptCandidate,
  TargetFilter,
} from './types';

/**
 * Declarative Card Effect Registry (Milestone #2)
 * Maps canonical Card List IDs to pure EffectOp[] pipelines for (Play), Phase (Auto),
 * Board (Use)/(Exh), and (Hand) abilities.
 */
export const CARD_EFFECT_REGISTRY: Record<string, CardScriptDefinition> = {
  // === KINGDOM ===
  KG003: {
    cardId: 'KG003',
    // (Re, Play): Destroy a card being played
    onPlay: [{ op: 'CANCEL_STACK_PLAY', spellsOnly: false }],
  },
  KG004: {
    cardId: 'KG004',
    // (Re, Play): Heal target building its missing HP. Repliable
    onPlay: [{ op: 'HEAL_TARGET_FULL', filter: 'ANY_BUILDING' }],
  },
  KG005: {
    cardId: 'KG005',
    // (Re, Play): Target 2 minions and exhaust them
    onPlay: [{ op: 'EXHAUST_TARGET', filter: 'ANY_MINION', maxTargets: 2 }],
  },
  KG006: {
    cardId: 'KG006',
    // G/R (Play): Deal 2 damage to a card, then 1 damage to a target
    onPlay: [
      { op: 'DEAL_DAMAGE', amount: 2, filter: 'ANY_BOARD_CARD', maxTargets: 1 },
      { op: 'DEAL_DAMAGE', amount: 1, filter: 'ANY_TARGET', maxTargets: 1 },
    ],
  },
  KG007: {
    cardId: 'KG007',
    // D (Auto): Draw 1 card; G/R (Hand): Discard this card to draw 1
    phaseAuto: {
      D: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
    },
    abilities: [
      {
        abilityId: 'kg007-hand-cycle',
        label: 'G/R (Hand): Discard to Draw 1',
        activationType: 'HAND',
        allowedPhases: ['G', 'R'],
        handCost: 'DISCARD_SELF',
        ops: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
      },
    ],
  },
  KG008: {
    cardId: 'KG008',
    // G (Use): Put a building from your deck into your hand
    abilities: [
      {
        abilityId: 'kg008-search-building',
        label: 'G (Use): Search Deck for Building',
        activationType: 'USE',
        allowedPhases: ['G'],
        opt: true,
        ops: [{ op: 'SEARCH_DECK_TO_HAND', typeKeyword: 'Building' }],
      },
    ],
  },
  KG012: {
    cardId: 'KG012',
    // S (Auto): Draw 1 if HP >= 4; E (Auto): Draw 1; R (Exh): +1 Player HP or +2 Minion HP / Gain 1 HP
    phaseAuto: {
      S: [{ op: 'DRAW_CARDS', count: 1, target: 'actor', ifSelfHpAtLeast: 4 }],
      E: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
    },
    abilities: [
      {
        abilityId: 'kg012-r-boost',
        label: 'R (Exh): +1 Your HP or +2 Minion HP',
        activationType: 'EXH',
        allowedPhases: ['R'],
        ops: [
          {
            op: 'CHOOSE_ONE',
            promptTitle: 'Farmstead — Choose Boost',
            options: [
              {
                label: 'Raise your HP by 1',
                ops: [{ op: 'GAIN_PLAYER_HP', amount: 1, target: 'actor' }],
              },
              {
                label: "Raise a minion's HP by 2",
                ops: [{ op: 'GAIN_TARGET_HP', amount: 2, filter: 'ANY_MINION' }],
              },
            ],
          },
        ],
      },
      {
        abilityId: 'kg012-r-grow',
        label: 'R (Exh): Gain 1 HP (Self)',
        activationType: 'EXH',
        allowedPhases: ['R'],
        ops: [{ op: 'GAIN_SELF_HP', amount: 1 }],
      },
    ],
  },
  KG016: {
    cardId: 'KG016',
    // S (Use): Raise your controller's LV by 2
    abilities: [
      {
        abilityId: 'kg016-s-lv',
        label: 'S (Use): Raise LV by 2',
        activationType: 'USE',
        allowedPhases: ['S'],
        opt: true,
        ops: [{ op: 'ADJUST_RESOURCE', key: 'kingdomLv', delta: 2 }],
      },
    ],
  },
  KG018: {
    cardId: 'KG018',
    // G/R (Exh): Deal 3 damage to a card
    abilities: [
      {
        abilityId: 'kg018-exh-zap',
        label: 'G/R (Exh): Deal 3 DMG to a card',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        ops: [{ op: 'DEAL_DAMAGE', amount: 3, filter: 'ANY_BOARD_CARD', maxTargets: 1 }],
      },
    ],
  },
  KG020: {
    cardId: 'KG020',
    // (Play): Unexhaust this card; G/R (Exh): Draw 1 card
    onPlay: [{ op: 'UNEXHAUST_SELF' }],
    abilities: [
      {
        abilityId: 'kg020-exh-draw',
        label: 'G/R (Exh): Draw 1 card',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        ops: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
      },
    ],
  },
  KG022: {
    cardId: 'KG022',
    // G/R (Exh): Deal 1 damage to up to 3 minions in Front
    abilities: [
      {
        abilityId: 'kg022-exh-aoe',
        label: 'G/R (Exh): Deal 1 DMG to up to 3 Front minions',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        ops: [{ op: 'DEAL_DAMAGE', amount: 1, filter: 'FRONT_MINION', maxTargets: 3 }],
      },
    ],
  },
  KG024: {
    cardId: 'KG024',
    // C (Use): Unexhaust a different minion
    abilities: [
      {
        abilityId: 'kg024-c-unexhaust',
        label: 'C (Use): Unexhaust another minion',
        activationType: 'USE',
        allowedPhases: ['C'],
        opt: true,
        ops: [{ op: 'UNEXHAUST_TARGET', filter: 'OWN_OTHER_MINION' }],
      },
    ],
  },
  KG026: {
    cardId: 'KG026',
    // G/R (Use): Deal 2 damage to a minion
    abilities: [
      {
        abilityId: 'kg026-use-bolt',
        label: 'G/R (Use): Deal 2 DMG to a minion',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'DEAL_DAMAGE', amount: 2, filter: 'ANY_MINION', maxTargets: 1 }],
      },
    ],
  },
  KG028: {
    cardId: 'KG028',
    // (Play): Unexhaust this card; G/R (Exh): Deal 1 damage to a target
    onPlay: [{ op: 'UNEXHAUST_SELF' }],
    abilities: [
      {
        abilityId: 'kg028-exh-ping',
        label: 'G/R (Exh): Deal 1 DMG to a target',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        ops: [{ op: 'DEAL_DAMAGE', amount: 1, filter: 'ANY_TARGET', maxTargets: 1 }],
      },
    ],
  },
  KG029: {
    cardId: 'KG029',
    // (Play): Adds 1 DUR to a spell
    onPlay: [{ op: 'MODIFY_DUR', delta: 1, filter: 'ANY_SPELL' }],
  },

  // === CHRONITES ===
  CN002: {
    cardId: 'CN002',
    // E (Auto): Draw 1 card
    phaseAuto: {
      E: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
    },
  },
  CN003: {
    cardId: 'CN003',
    // (Play): Increase another card's DUR by 2
    onPlay: [{ op: 'MODIFY_DUR', delta: 2, filter: 'OTHER_BOARD_CARD' }],
  },
  CN004: {
    cardId: 'CN004',
    // (Play): Reduce another card's DUR by 2
    onPlay: [{ op: 'MODIFY_DUR', delta: -2, filter: 'OTHER_BOARD_CARD' }],
  },
  CN007: {
    cardId: 'CN007',
    // (Play): Unexhaust this card
    onPlay: [{ op: 'UNEXHAUST_SELF' }],
  },
  CN008: {
    cardId: 'CN008',
    // (Play): Unexhaust this card
    onPlay: [{ op: 'UNEXHAUST_SELF' }],
  },

  // === ARENA ===
  AR002: {
    cardId: 'AR002',
    // C (Use): Temporarily set ATK to 0 until the next Regroup phase. Create 2 Boos
    abilities: [
      {
        abilityId: 'ar002-c-showoff',
        label: 'C (Use): Set ATK 0 until Regroup → +2 Boos',
        activationType: 'USE',
        allowedPhases: ['C'],
        opt: true,
        ops: [
          { op: 'SET_SELF_ATK_TEMP', value: 0, untilPhase: 'R' },
          { op: 'ADJUST_RESOURCE', key: 'arenaBoos', delta: 2 },
        ],
      },
    ],
  },
  AR007: {
    cardId: 'AR007',
    // (Play): Gain a Cheer
    onPlay: [{ op: 'ADJUST_RESOURCE', key: 'arenaCheers', delta: 1 }],
  },
  AR010: {
    cardId: 'AR010',
    // (Play): Gain a Boo
    onPlay: [{ op: 'ADJUST_RESOURCE', key: 'arenaBoos', delta: 1 }],
  },
  AR012: {
    cardId: 'AR012',
    // (Play): Destroy up to 3 cards with 1 or less HP
    onPlay: [{ op: 'DESTROY_TARGET', filter: 'ANY_BOARD_CARD', maxHp: 1, maxTargets: 3 }],
  },

  // === SORCERERS ===
  SR004: {
    cardId: 'SR004',
    // (Hand): Obliterate this card to put the bottom card of your discard into your hand, and raise HP by 2. Repliable
    abilities: [
      {
        abilityId: 'sr004-hand-regen',
        label: '(Hand): Obliterate → Return Bottom Discard & +2 HP (Re)',
        activationType: 'HAND',
        allowedPhases: ['S', 'D', 'G', 'C', 'R', 'E'],
        repliable: true,
        handCost: 'OBLITERATE_SELF',
        ops: [
          { op: 'RETURN_BOTTOM_DISCARD_TO_HAND' },
          { op: 'GAIN_PLAYER_HP', amount: 2, target: 'actor' },
        ],
      },
    ],
  },
  SR009: {
    cardId: 'SR009',
    // (Hand): Obliterate this card and top card of deck to destroy a spell being played. Repliable
    abilities: [
      {
        abilityId: 'sr009-hand-dispel',
        label: '(Hand): Obliterate + Mill 1 → Cancel Spell (Re)',
        activationType: 'HAND',
        allowedPhases: ['S', 'D', 'G', 'C', 'R', 'E'],
        repliable: true,
        handCost: 'OBLITERATE_SELF_AND_MILL_1',
        ops: [{ op: 'CANCEL_STACK_PLAY', spellsOnly: true }],
      },
    ],
  },
  SR013: {
    cardId: 'SR013',
    // (Hand): Obliterate this card to exhaust a card. Repliable
    abilities: [
      {
        abilityId: 'sr013-hand-numb',
        label: '(Hand): Obliterate → Exhaust a card (Re)',
        activationType: 'HAND',
        allowedPhases: ['S', 'D', 'G', 'C', 'R', 'E'],
        repliable: true,
        handCost: 'OBLITERATE_SELF',
        ops: [{ op: 'EXHAUST_TARGET', filter: 'ANY_BOARD_CARD', maxTargets: 1 }],
      },
    ],
  },
  SR014: {
    cardId: 'SR014',
    // (Hand): Obliterate this card to destroy a card with 3 or less HP
    abilities: [
      {
        abilityId: 'sr014-hand-implode',
        label: '(Hand): Obliterate → Destroy card with <= 3 HP',
        activationType: 'HAND',
        allowedPhases: ['G', 'R'],
        handCost: 'OBLITERATE_SELF',
        ops: [{ op: 'DESTROY_TARGET', filter: 'ANY_BOARD_CARD', maxHp: 3, maxTargets: 1 }],
      },
    ],
  },
  SR018: {
    cardId: 'SR018',
    // G/R (Use): Deal 1 damage to a target
    abilities: [
      {
        abilityId: 'sr018-use-ping',
        label: 'G/R (Use): Deal 1 DMG to a target',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'DEAL_DAMAGE', amount: 1, filter: 'ANY_TARGET', maxTargets: 1 }],
      },
    ],
  },
};

export function getCardScript(card: CardDefinition | string): CardScriptDefinition | null {
  const id = typeof card === 'string' ? card : card.id;
  return CARD_EFFECT_REGISTRY[id] ?? null;
}

export function getScriptedCardCount(): number {
  return Object.keys(CARD_EFFECT_REGISTRY).length;
}

export function getBoardAbilitiesForCard(card: CardDefinition): CardAbilityDefinition[] {
  const script = getCardScript(card);
  if (!script?.abilities) return [];
  return script.abilities.filter((a) => a.activationType !== 'HAND');
}

export function getHandAbilitiesForCard(card: CardDefinition): CardAbilityDefinition[] {
  const script = getCardScript(card);
  if (!script?.abilities) return [];
  return script.abilities.filter((a) => a.activationType === 'HAND');
}

export function collectTargetCandidates(
  state: MatchState,
  filter: TargetFilter,
  context: EffectContext,
  options?: { maxHp?: number; requireDurStat?: boolean }
): PromptCandidate[] {
  const candidates: PromptCandidate[] = [];

  // Stack targets (for Counter / Dispel during Reply Chain resolution!)
  if (filter === 'STACK_CARD_PLAY' || filter === 'STACK_SPELL_PLAY') {
    for (const item of state.resolutionQueue) {
      if (item.kind !== 'PLAY_CARD') continue;
      if (filter === 'STACK_SPELL_PLAY' && !item.card.type.toLowerCase().includes('spell')) {
        continue;
      }
      candidates.push({
        id: `stack:${item.id}`,
        label: `${item.card.name} (${item.actor})`,
        sublabel: `${item.card.type} · SPD ${item.spd} · Targeting ${item.targetRow} Slot ${item.targetSlotIndex + 1}`,
        ref: { kind: 'STACK_ITEM', stackItemId: item.id },
      });
    }
    return candidates;
  }

  // Player targets (only for ANY_TARGET)
  if (filter === 'ANY_TARGET') {
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const p = state.players[pid];
      candidates.push({
        id: `player:${pid}`,
        label: `${p.name} (Player)`,
        sublabel: `HP ${p.life}`,
        ref: { kind: 'PLAYER', playerId: pid },
      });
    }
  }

  // Board card targets
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (const row of ['front', 'back'] as const) {
      const slots = row === 'front' ? p.frontSlots : p.backSlots;
      for (const inst of slots) {
        if (!inst) continue;

        if (
          (filter === 'OTHER_BOARD_CARD' ||
            filter === 'OTHER_MINION' ||
            filter === 'OWN_OTHER_MINION') &&
          inst.instanceId === context.sourceInstanceId
        ) {
          continue;
        }

        if (
          (filter === 'OWN_MINION' ||
            filter === 'OWN_OTHER_MINION' ||
            filter === 'OWN_BUILDING') &&
          pid !== context.actor
        ) {
          continue;
        }

        const typeLower = inst.card.type.toLowerCase();
        const isMinion = typeLower.includes('minion');
        const isSpell = typeLower.includes('spell');
        const isBuilding = typeLower.includes('building');

        if (
          (filter === 'ANY_MINION' ||
            filter === 'OTHER_MINION' ||
            filter === 'OWN_MINION' ||
            filter === 'OWN_OTHER_MINION') &&
          !isMinion
        ) {
          continue;
        }
        if (filter === 'FRONT_MINION' && (!isMinion || row !== 'front')) continue;
        if (filter === 'ANY_SPELL' && !isSpell) continue;
        if ((filter === 'ANY_BUILDING' || filter === 'OWN_BUILDING') && !isBuilding) continue;

        if (options?.maxHp !== undefined) {
          if (inst.currentHp === null || inst.currentHp > options.maxHp) continue;
        }
        if (options?.requireDurStat && inst.currentDur === null) {
          continue;
        }
        if (filter === 'ANY_TARGET' && inst.currentHp === null) {
          continue;
        }

        candidates.push({
          id: `card:${inst.instanceId}`,
          label: `${inst.card.name} (${pid})`,
          sublabel: `${row === 'front' ? 'Front' : 'Back'} Slot ${inst.slotIndex + 1} · ${
            inst.currentAtk !== null || inst.currentHp !== null
              ? `${inst.currentAtk ?? '—'}/${inst.currentHp ?? '—'}`
              : inst.card.type
          }${inst.currentDur !== null ? ` · DUR ${inst.currentDur}` : ''}${
            inst.exhausted ? ' · Exh' : ''
          }`,
          ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
        });
      }
    }
  }

  return candidates;
}

export function describeEffectOp(op: EffectOp, sourceName: string): { title: string; description: string } {
  switch (op.op) {
    case 'DEAL_DAMAGE':
      return {
        title: `${sourceName} — Choose Damage Target`,
        description: `Select up to ${op.maxTargets ?? 1} target${(op.maxTargets ?? 1) > 1 ? 's' : ''} to deal ${op.amount} damage.`,
      };
    case 'EXHAUST_TARGET':
      return {
        title: `${sourceName} — Exhaust Target`,
        description: `Select up to ${op.maxTargets ?? 1} target${(op.maxTargets ?? 1) > 1 ? 's' : ''} to exhaust.`,
      };
    case 'UNEXHAUST_TARGET':
      return {
        title: `${sourceName} — Unexhaust Target`,
        description: 'Select a target to unexhaust.',
      };
    case 'HEAL_TARGET_FULL':
      return {
        title: `${sourceName} — Heal Target`,
        description: 'Select a building to restore its missing HP.',
      };
    case 'GAIN_TARGET_HP':
      return {
        title: `${sourceName} — Raise Target HP`,
        description: `Select a target to gain +${op.amount} HP.`,
      };
    case 'MODIFY_DUR':
      return {
        title: `${sourceName} — Modify DUR`,
        description: `Select a card to ${op.delta >= 0 ? `add +${op.delta}` : `reduce ${Math.abs(op.delta)}`} DUR.`,
      };
    case 'DESTROY_TARGET':
      return {
        title: `${sourceName} — Destroy Target`,
        description: `Select up to ${op.maxTargets ?? 1} legal card${(op.maxTargets ?? 1) > 1 ? 's' : ''} to destroy.`,
      };
    case 'CANCEL_STACK_PLAY':
      return {
        title: `${sourceName} — Cancel Card Being Played`,
        description: op.spellsOnly
          ? 'Select a Spell currently on the Reply Chain to destroy.'
          : 'Select a card currently on the Reply Chain to destroy.',
      };
    case 'SEARCH_DECK_TO_HAND':
      return {
        title: `${sourceName} — Search Deck`,
        description: `Choose a ${op.typeKeyword} card from your deck to put into your hand.`,
      };
    default:
      return { title: sourceName, description: 'Choose a target.' };
  }
}
