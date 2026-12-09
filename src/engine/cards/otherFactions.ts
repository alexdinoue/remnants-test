import type { CardScriptDefinition } from '../types';

/**
 * Self-contained card definitions for Chronites and Zal.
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
  ZL015: {
    cardId: 'ZL015',
    // Does not physically protect Back/Player when standing in Front
    hooks: {
      doesNotBlockFront: true,
    },
  },
};
