import type { CardScriptDefinition } from '../types';

/**
 * Self-contained card definitions for Chronites, Arena, and Zal.
 * Future factions can each be promoted into their own dedicated file under src/engine/cards/.
 */
export const OTHER_FACTION_CARDS: Record<string, CardScriptDefinition> = {
  CN002: {
    cardId: 'CN002',
    phaseAuto: {
      E: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
    },
  },
  CN003: {
    cardId: 'CN003',
    onPlay: [{ op: 'MODIFY_DUR', delta: 2, filter: 'OTHER_BOARD_CARD' }],
  },
  CN004: {
    cardId: 'CN004',
    onPlay: [{ op: 'MODIFY_DUR', delta: -2, filter: 'OTHER_BOARD_CARD' }],
  },
  CN007: {
    cardId: 'CN007',
    onPlay: [{ op: 'UNEXHAUST_SELF' }],
  },
  CN008: {
    cardId: 'CN008',
    onPlay: [{ op: 'UNEXHAUST_SELF' }],
  },
  CN028: {
    cardId: 'CN028',
    // Chronite Blaster: (Play): Deal 2 damage to a card
    onPlay: [{ op: 'DEAL_DAMAGE', amount: 2, filter: 'ANY_BOARD_CARD', maxTargets: 1 }],
  },
  CN057: {
    cardId: 'CN057',
    // Respawner: G (Auto): return bottom discard card to hand
    phaseAuto: {
      G: [{ op: 'RETURN_BOTTOM_DISCARD_TO_HAND' }],
    },
  },
  AR002: {
    cardId: 'AR002',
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
    onPlay: [{ op: 'ADJUST_RESOURCE', key: 'arenaCheers', delta: 1 }],
  },
  AR010: {
    cardId: 'AR010',
    onPlay: [{ op: 'ADJUST_RESOURCE', key: 'arenaBoos', delta: 1 }],
  },
  AR012: {
    cardId: 'AR012',
    onPlay: [{ op: 'DESTROY_TARGET', filter: 'ANY_BOARD_CARD', maxHp: 1, maxTargets: 3 }],
  },
  ZL015: {
    cardId: 'ZL015',
    // Does not physically protect Back/Player when standing in Front
    hooks: {
      doesNotBlockFront: true,
    },
  },
};
