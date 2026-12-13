import {
  findOrExpandOverflowSlot,
  hasOutsideFieldPlayDiscardTax,
  isBoardCardInactive,
  isSlotLocked,
  normalizePlayerBoardSlots,
} from '../board';
import {
  doesInstanceIgnoreSlotLimit,
  getRowSlotCapacity,
  instIsBuilding,
  instIsMinion,
} from '../factions';
import type { BoardCardInstance, CardScriptDefinition, MatchState } from '../types';
import { areInstanceGeneEffectsSuppressed, getCardScript } from './index';

function boardAllyHasEffectTextForKeep(state: MatchState, ally: BoardCardInstance): boolean {
  if (ally.effectsDisabled) return false;
  if (ally.card.effects.trim().length > 0) return true;
  if ((ally.mergedCards ?? []).some((m) => m.effects.trim().length > 0)) return true;
  if (ally.copiedEffectCard && ally.copiedEffectCard.effects.trim().length > 0) return true;
  if (
    ally.customStringFlags?.copiedCardId &&
    Boolean(getCardScript(ally.customStringFlags.copiedCardId))
  ) {
    return true;
  }
  if (
    !areInstanceGeneEffectsSuppressed(ally) &&
    (ally.absorbedCards ?? []).some(
      (entry) =>
        !entry.faceDownHusk &&
        (Boolean(getCardScript(entry.card)?.gene) ||
          (Boolean(entry.allEffectsAsGene) && entry.card.effects.trim().length > 0))
    )
  ) {
    return true;
  }

  // Dynamic granted effect text from active MC006 Firewall on controller's field (0 or - ATK Minions/Buildings)
  if (instIsMinion(ally) || instIsBuilding(ally)) {
    const preKeepAtk =
      ally.currentAtk === null
        ? null
        : Math.max(
            0,
            ally.currentAtk +
              ally.tempAtkDeltaUntilEot +
              ally.tempAtkDeltaUntilCombatEnd +
              (ally.customCounters?.tempAtkDeltaUntilBattleEnd ?? 0)
          );
    if (preKeepAtk === null || preKeepAtk === 0) {
      const controllerHasActiveFirewall = (['P1', 'P2'] as const).some((pid) =>
        [...state.players[pid].frontSlots, ...state.players[pid].backSlots].some(
          (b) =>
            b !== null &&
            b.controller === ally.controller &&
            !isBoardCardInactive(b) &&
            !b.effectsDisabled &&
            (b.card.id === 'MC006' ||
              (b.mergedCards ?? []).some((m) => m.id === 'MC006') ||
              b.copiedEffectCard?.id === 'MC006' ||
              b.customStringFlags?.copiedCardId === 'MC006' ||
              (!areInstanceGeneEffectsSuppressed(b) &&
                (b.absorbedCards ?? []).some(
                  (a) => !a.faceDownHusk && Boolean(a.allEffectsAsGene) && a.card.id === 'MC006'
                )))
        )
      );
      if (controllerHasActiveFirewall) return true;
    }
  }

  return false;
}

/**
 * Self-contained Kingdom card definitions (all 25 non-textless Kingdom cards).
 * Each card owns its declarative (Play) / Phase (Auto) / (Use)/(Exh)/(Hand) scripts
 * AND all of its live passive / combat / damage / lifecycle hooks in one place.
 *
 * Note: The 5 textless Kingdom cards (KG014 Barricade, KG021 Knight, KG025 Man-At-Arms,
 * KG027 Militia, KG030 Peasant) automatically synergize with KG011 Keep via Keep's hooks.
 */
export const KINGDOM_CARDS: Record<string, CardScriptDefinition> = {
  KG001: {
    cardId: 'KG001',
    // (Hand): Pay 1 to play this card (target yourself for final DMG + destroy self)
    // E (Exh): 3, 2, 1 DMG to up to 3 cards, destroy a different Spell, deal 1 DMG to up to 1 card per destroyed card
    abilities: [
      {
        abilityId: 'kg001-hand-pay2-play',
        label: '(Hand): Pay 1 → Play Firestorm (Self-DMG final hit & destroy)',
        activationType: 'HAND',
        allowedPhases: ['G', 'R'],
        handCost: 'NONE',
        preValidate: ({ state, playerId, payDiscount }) => {
          const actor = state.players[playerId];
          if (actor.blockCostReductionUntilStartOf !== null) {
            return 'Firestorm (Hand) Pay 1 is blocked while cost reductions are prevented.';
          }
          if (hasOutsideFieldPlayDiscardTax(state, playerId) && actor.hand.length < 2) {
            return 'Requires discarding 1 other card from hand to play Firestorm from outside the field.';
          }
          const backCap = getRowSlotCapacity(state, actor, 'back');
          const openBack = actor.backSlots.findIndex(
            (s, idx) => idx < backCap && s === null && !isSlotLocked(state, playerId, 'back', idx)
          );
          if (openBack === -1) {
            return 'Firestorm (Hand) Pay 1 requires an open unlocked Back slot.';
          }
          const effLv = Math.max(0, 9 - (1 + payDiscount));
          if (effLv > actor.resources.kingdomLv) {
            return `Firestorm (Hand) Pay 1 requires Kingdom LV ${effLv} (current LV: ${actor.resources.kingdomLv}).`;
          }
          return null;
        },
        ops: [{ op: 'PLAY_FIRESTORM_DISCOUNTED' }],
      },
      {
        abilityId: 'kg001-e-barrage',
        label: 'E (Exh): Firestorm Barrage (3/2/1 DMG + Destroy Spell + Burn)',
        activationType: 'EXH',
        allowedPhases: ['E'],
        ops: [{ op: 'FIRESTORM_BARRAGE' }],
      },
    ],
    hooks: {
      tracksSourceDestroys: true,
      onEffectPipelineComplete: ({ state, self, context, api }) => {
        let next = state;
        if (self.firestormDestroysThisTurn > 0) {
          const burnAmt = self.firestormDestroysThisTurn;
          next = api.updateBoardInstance(next, self.instanceId, (inst) => ({
            ...inst,
            firestormDestroysThisTurn: 0,
          }));
          if (self.firestormSelfFinalHit) {
            next = api.dealDamageToPlayer(
              next,
              context.actor,
              burnAmt,
              'Firestorm (Final Barrage — Pay 1 Self-Target)',
              context.actor
            ).state;
          } else {
            next = api.runEffectOps(
              next,
              [
                {
                  op: 'DEAL_DAMAGE',
                  amount: burnAmt,
                  filter: 'ANY_BOARD_CARD',
                  minTargets: 0,
                  maxTargets: 1,
                },
              ],
              {
                actor: context.actor,
                sourceCard: self.card,
                sourceInstanceId: null,
              }
            );
          }
        }
        if (self.firestormSelfFinalHit) {
          const stillFs = api.findBoardInstance(next, self.instanceId);
          if (stillFs) {
            next = api.destroyBoardCard(
              next,
              stillFs.playerId,
              stillFs.row,
              stillFs.slotIndex,
              'SYSTEM',
              'Firestorm Pay 1 self-destruction'
            );
          }
        }
        return next;
      },
    },
  },

  KG002: {
    cardId: 'KG002',
    // (Re, Play): Choose a target -> Barrier redirects damage & protects target from opponent non-damage effects
    onPlay: [{ op: 'LINK_PROTECT_TARGET', filter: 'ANY_TARGET' }],
    hooks: {
      redirectsDamageFor: ({ self, targetPlayerId, targetInstanceId }) => {
        if (targetInstanceId === null) {
          return self.linkedTargetPlayerId === targetPlayerId;
        }
        return (
          self.linkedTargetInstanceId === targetInstanceId && self.instanceId !== targetInstanceId
        );
      },
      protectsTargetFromEffect: ({
        self,
        targetOwner,
        targetInstanceId,
        context,
        isDamageEffect,
      }) => {
        if (isDamageEffect || context.actor === targetOwner) return false;
        if (targetInstanceId === null) {
          return self.linkedTargetPlayerId === targetOwner;
        }
        return self.linkedTargetInstanceId === targetInstanceId;
      },
    },
  },

  KG003: {
    cardId: 'KG003',
    // (Re, Play): Destroy a card being played
    onPlay: [{ op: 'CANCEL_STACK_PLAY', spellsOnly: false }],
  },

  KG004: {
    cardId: 'KG004',
    // (Re, Play): Heal target building its missing HP; (Auto): Replay it if destroyed while Repair is active
    onPlay: [{ op: 'HEAL_TARGET_FULL', filter: 'ANY_BUILDING', linkForReplayOnDestroy: true }],
    hooks: {
      onLinkedTargetDestroyed: ({ state, self, owner, destroyedInst, row, slotIndex, api }) => {
        if (self.linkedTargetInstanceId !== destroyedInst.instanceId) return state;
        const pLatest = state.players[owner];
        const rowCap = getRowSlotCapacity(state, pLatest, row);
        const ignoresLimit = doesInstanceIgnoreSlotLimit(destroyedInst, row);
        let replayedSlots =
          row === 'front' ? [...pLatest.frontSlots] : [...pLatest.backSlots];
        let destSlotIdx = -1;

        if (ignoresLimit) {
          const ov = findOrExpandOverflowSlot(state, owner, row);
          replayedSlots = ov.nextSlots;
          destSlotIdx = ov.slotIndex;
        } else if (
          slotIndex >= 0 &&
          slotIndex < rowCap &&
          (replayedSlots[slotIndex] ?? null) === null &&
          !isSlotLocked(state, owner, row, slotIndex)
        ) {
          destSlotIdx = slotIndex;
        } else {
          for (let i = 0; i < rowCap; i++) {
            if ((replayedSlots[i] ?? null) === null && !isSlotLocked(state, owner, row, i)) {
              destSlotIdx = i;
              break;
            }
          }
        }
        if (destSlotIdx === -1) return state;
        while (replayedSlots.length <= destSlotIdx) {
          replayedSlots.push(null);
        }

        const trueOwner = destroyedInst.card.originalOwner ?? destroyedInst.owner ?? owner;
        const trueOwnerP = state.players[trueOwner];
        const discIdx = trueOwnerP.discard.findIndex((c) => c.id === destroyedInst.card.id);
        if (discIdx === -1) return state;

        const replayedInst = api.makeBoardInstance(
          `inst-${state.nextInstanceSeq}`,
          destroyedInst.card,
          owner,
          row,
          destSlotIdx,
          false
        );
        replayedSlots[destSlotIdx] = replayedInst;
        const nextTrueOwnerDiscard = trueOwnerP.discard.filter((_, i) => i !== discIdx);
        let next: typeof state = {
          ...state,
          nextInstanceSeq: state.nextInstanceSeq + 1,
          players:
            trueOwner === owner
              ? {
                  ...state.players,
                  [owner]: {
                    ...pLatest,
                    frontSlots: row === 'front' ? replayedSlots : pLatest.frontSlots,
                    backSlots: row === 'back' ? replayedSlots : pLatest.backSlots,
                    discard: nextTrueOwnerDiscard,
                  },
                }
              : {
                  ...state.players,
                  [owner]: {
                    ...pLatest,
                    frontSlots: row === 'front' ? replayedSlots : pLatest.frontSlots,
                    backSlots: row === 'back' ? replayedSlots : pLatest.backSlots,
                  },
                  [trueOwner]: {
                    ...trueOwnerP,
                    discard: nextTrueOwnerDiscard,
                  },
                },
        };
        next = normalizePlayerBoardSlots(next, owner);
        const liveReplayed = api.findBoardInstance(next, replayedInst.instanceId)?.instance ?? replayedInst;
        next = api.pushEvent(
          next,
          owner,
          'EFFECT',
          `Repair (Auto): replayed ${destroyedInst.card.name} back into ${row} Slot ${liveReplayed.slotIndex + 1} at full HP!`
        );
        const repairFound = api.findBoardInstance(next, self.instanceId);
        if (repairFound) {
          next = api.destroyBoardCard(
            next,
            repairFound.playerId,
            repairFound.row,
            repairFound.slotIndex,
            'SYSTEM',
            'consumed by Repair auto-replay'
          );
        }
        return next;
      },
    },
  },

  KG005: {
    cardId: 'KG005',
    // (Re, Play): Target 2 minions and exhaust them; (Auto): Can't unexhaust while Mudslide is active
    onPlay: [
      { op: 'EXHAUST_TARGET', filter: 'ANY_MINION', maxTargets: 2, lockWhileActive: true },
    ],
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
    // G/R (Hand): Discard this card to draw 1 and add 1 DUR to an active Wealth
    // G (Use): Pay 1, then destroy this card
    // D (Auto): Draw 1 card
    phaseAuto: {
      D: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
    },
    abilities: [
      {
        abilityId: 'kg007-hand-cycle',
        label: 'G/R (Hand): Discard → Draw 1 & +1 DUR to Wealth',
        activationType: 'HAND',
        allowedPhases: ['G', 'R'],
        handCost: 'DISCARD_SELF',
        ops: [
          { op: 'DRAW_CARDS', count: 1, target: 'actor' },
          { op: 'ADD_DUR_TO_NAMED_CARD', cardId: 'KG007', delta: 1 },
        ],
      },
      {
        abilityId: 'kg007-g-pay',
        label: 'G (Use): Pay 1, then destroy Wealth',
        activationType: 'USE',
        allowedPhases: ['G'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          state.players[playerId].activePayDiscount
            ? 'An active Pay discount is already pending.'
            : null,
        ops: [{ op: 'GRANT_PAY', amount: 1, filter: 'ANY', destroySelfAfter: true }],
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

  KG009: {
    cardId: 'KG009',
    // Castle: (Auto): Deal 2 DMG to attackers; Take 1 less DMG from all cards; G/R (Use): Shelter 3
    abilities: [
      {
        abilityId: 'kg009-shelter',
        label: 'G/R (Use): Shelter up to 3 minions',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'SHELTER_TARGETS', maxTargets: 3 }],
      },
    ],
    hooks: {
      getIncomingDamageReduction: () => 1,
      onDefendedBattle: ({ state, self, defenderOwner, attacker, api }) => {
        if (!api.findBoardInstance(state, attacker.instanceId)) return state;
        return api.dealDamageToBoardCard(
          state,
          attacker.instanceId,
          2,
          `${self.card.name} (Retaliation)`,
          defenderOwner,
          { deferZeroHpDestroy: true, isBattleDamage: true }
        ).state;
      },
    },
  },

  KG010: {
    cardId: 'KG010',
    // Tower: (Auto): Immune to spells & activatable effects; Sheltered immune to spells & can't battle/protect; G/R (Use): Shelter 1
    abilities: [
      {
        abilityId: 'kg010-shelter',
        label: 'G/R (Use): Shelter 1 minion (Spell-immune)',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'SHELTER_TARGETS', maxTargets: 1 }],
      },
    ],
    hooks: {
      isImmuneToEffects: ({ isSpell, isActivatable }) => Boolean(isSpell || isActivatable),
      protectsShelteredFromSpells: true,
      shelteredCannotAttack: true,
    },
  },

  KG011: {
    cardId: 'KG011',
    // Keep: Front cards without effect text gain +2 ATK; Draw 1 when you play a textless card
    hooks: {
      modifyAllyAtk: ({ state, ally }) =>
        ally.row === 'front' && !boardAllyHasEffectTextForKeep(state, ally) ? 2 : 0,
      onOwnerPlayedCard: ({ state, self, owner, playedInst, api }) => {
        if (playedInst.instanceId === self.instanceId || playedInst.card.effects.trim()) {
          return state;
        }
        return api.drawCards(state, owner, 1, 'Keep (Auto): played textless card');
      },
    },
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

  KG013: {
    cardId: 'KG013',
    // Stone Wall: (Auto): Deal 1 damage to attackers in battle; G/R (Use): Shelter 2
    abilities: [
      {
        abilityId: 'kg013-shelter',
        label: 'G/R (Use): Shelter up to 2 minions',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'SHELTER_TARGETS', maxTargets: 2 }],
      },
    ],
    hooks: {
      onDefendedBattle: ({ state, self, defenderOwner, attacker, api }) => {
        if (!api.findBoardInstance(state, attacker.instanceId)) return state;
        return api.dealDamageToBoardCard(
          state,
          attacker.instanceId,
          1,
          `${self.card.name} (Retaliation)`,
          defenderOwner,
          { deferZeroHpDestroy: true, isBattleDamage: true }
        ).state;
      },
    },
  },

  KG015: {
    cardId: 'KG015',
    // Palisade: (Auto): Deal 1 DMG to attackers if Sheltering a minion; G/R (Use): Shelter 1
    abilities: [
      {
        abilityId: 'kg015-shelter',
        label: 'G/R (Use): Shelter 1 minion',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'SHELTER_TARGETS', maxTargets: 1 }],
      },
    ],
    hooks: {
      onDefendedBattle: ({ state, self, defenderOwner, attacker, api }) => {
        if (self.shelteredIds.length === 0 || !api.findBoardInstance(state, attacker.instanceId)) {
          return state;
        }
        return api.dealDamageToBoardCard(
          state,
          attacker.instanceId,
          1,
          `${self.card.name} (Retaliation)`,
          defenderOwner,
          { deferZeroHpDestroy: true, isBattleDamage: true }
        ).state;
      },
    },
  },

  KG016: {
    cardId: 'KG016',
    // Noble: Passive Pay 2 for minions/buildings; S (Use): +2 LV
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
    hooks: {
      getPassivePayDiscount: ({ targetCard }) => {
        const t = targetCard.type.toLowerCase();
        return t.includes('minion') || t.includes('building') ? 2 : 0;
      },
      onTargetedByEffect: ({
        state,
        self,
        owner,
        activeOp,
        remainingOps,
        originalContext,
        hasOtherLegalTarget,
      }) => {
        const lv = state.players[owner].resources.kingdomLv;
        if (lv <= 1 || !hasOtherLegalTarget || state.pendingPrompt) return null;
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: owner,
            title: 'Noble (Auto) — Redirect Effect?',
            description: `${originalContext.sourceCard.name} targeted Noble. Lower your Kingdom LV by 1 (${lv} → ${lv - 1}) to redirect targeting to a different legal target?`,
            options: [
              {
                label: `Lower LV by 1 (${lv} → ${lv - 1}) & Redirect ${originalContext.sourceCard.name}`,
                ops: [
                  {
                    op: 'NOBLE_REDIRECT_EFFECT',
                    nobleInstanceId: self.instanceId,
                    activeOp,
                    remainingOps,
                    originalContext,
                  },
                ],
              },
              {
                label: `Keep ${originalContext.sourceCard.name} targeting Noble`,
                ops: [
                  {
                    op: 'NOBLE_ACCEPT_EFFECT',
                    nobleInstanceId: self.instanceId,
                    activeOp,
                    remainingOps,
                    originalContext,
                  },
                ],
              },
            ],
            remainingOps: [],
            context: {
              actor: owner,
              sourceCard: self.card,
              sourceInstanceId: self.instanceId,
            },
          },
        };
      },
      onTargetedByAttack: ({
        state,
        self,
        owner,
        attackerInstanceId,
        attackerOwner,
        hasOtherLegalTarget,
      }) => {
        const lv = state.players[owner].resources.kingdomLv;
        if (lv <= 1 || !hasOtherLegalTarget || state.pendingPrompt) return null;
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: owner,
            title: 'Noble (Auto) — Redirect Attack?',
            description: `Noble was targeted by an attack. Lower your Kingdom LV by 1 (${lv} → ${lv - 1}) to redirect the attack to a different legal target?`,
            options: [
              {
                label: `Lower LV by 1 (${lv} → ${lv - 1}) & Redirect Attack`,
                ops: [
                  {
                    op: 'NOBLE_REDIRECT_ATTACK',
                    nobleInstanceId: self.instanceId,
                    attackerInstanceId,
                    attackerOwner,
                  },
                ],
              },
              {
                label: 'Let attack target Noble',
                ops: [
                  {
                    op: 'NOBLE_ACCEPT_ATTACK',
                    nobleInstanceId: self.instanceId,
                    attackerInstanceId,
                    attackerOwner,
                  },
                ],
              },
            ],
            remainingOps: [],
            context: {
              actor: owner,
              sourceCard: self.card,
              sourceInstanceId: self.instanceId,
            },
          },
        };
      },
    },
  },

  KG017: {
    cardId: 'KG017',
    // Mercenary: Passive (Hand) +1 Pay when using Pay; (Auto) pay -2 LV when LV > 2 to prevent leaving field
    hooks: {
      getHandPayBonus: ({ currentDiscount }) => (currentDiscount > 0 ? 1 : 0),
      onBeforeDestroy: ({ state, self, owner, destroyer, reason, bypassSave, isObliterate }) => {
        const player = state.players[owner];
        if (
          bypassSave ||
          player.resources.kingdomLv <= 2 ||
          state.pendingPrompt ||
          reason === 'manually destroyed in harness'
        ) {
          return { state, preventDestroy: false };
        }
        const verb = isObliterate ? 'obliterated' : 'destroyed';
        return {
          preventDestroy: true,
          state: {
            ...state,
            pendingPrompt: {
              kind: 'CHOOSE_OPTION',
              player: owner,
              title: 'Mercenary — Prevent Leaving Field?',
              description: `Mercenary is about to be ${verb} (${reason}). Lower your Kingdom LV by 2 (${player.resources.kingdomLv} → ${player.resources.kingdomLv - 2}) to keep Mercenary on the field?`,
              options: [
                {
                  label: `Lower LV by 2 (${player.resources.kingdomLv} → ${player.resources.kingdomLv - 2}) & Keep Mercenary`,
                  ops: [{ op: 'MERCENARY_SURVIVE' }],
                },
                {
                  label: `Let Mercenary be ${verb}`,
                  ops: [{ op: 'MERCENARY_DIE', destroyer, reason, obliterate: Boolean(isObliterate) }],
                },
              ],
              remainingOps: [],
              context: {
                actor: owner,
                sourceCard: self.card,
                sourceInstanceId: self.instanceId,
              },
            },
          },
        };
      },
    },
  },

  KG018: {
    cardId: 'KG018',
    // Wizard: Passive -2 spell DMG & Pay 1 for spells; G/R (Exh): Deal 3 damage to a card
    abilities: [
      {
        abilityId: 'kg018-exh-zap',
        label: 'G/R (Exh): Deal 3 DMG to a card',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        ops: [{ op: 'DEAL_DAMAGE', amount: 3, filter: 'ANY_BOARD_CARD', maxTargets: 1 }],
      },
    ],
    hooks: {
      getPassivePayDiscount: ({ targetCard }) =>
        targetCard.type.toLowerCase().includes('spell') ? 1 : 0,
      getIncomingDamageReduction: ({ options }) => (options?.isSpellDamage ? 2 : 0),
    },
  },

  KG019: {
    cardId: 'KG019',
    // Sapper: (Auto) attack any building directly for +4 DMG; C (Use): Deathtouch until EOT (Repliable)
    abilities: [
      {
        abilityId: 'kg019-c-sabotage',
        label: 'C (Use): Mutual Destroy on Battle until EOT (Re)',
        activationType: 'USE',
        allowedPhases: ['C'],
        repliable: true,
        opt: true,
        ops: [{ op: 'GRANT_DEATHTOUCH_EOT' }],
      },
    ],
    hooks: {
      canBypassFrontToAttack: ({ target }) => target.card.type.toLowerCase().includes('building'),
      getAttackDamageBonus: ({ target }) =>
        target && target.card.type.toLowerCase().includes('building') ? 4 : 0,
    },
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
    // Mage: (Auto) deal 2 DMG to battle opponent; G/R (Exh): Deal 1 damage to up to 3 minions in Front
    abilities: [
      {
        abilityId: 'kg022-exh-aoe',
        label: 'G/R (Exh): Deal 1 DMG to up to 3 Front minions',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        ops: [{ op: 'DEAL_DAMAGE', amount: 1, filter: 'FRONT_MINION', minTargets: 0, maxTargets: 3 }],
      },
    ],
    hooks: {
      onBeforeJoinBattle: ({ state, self, attacker, target, api }) => {
        if (!target) return state;
        const opponentId =
          attacker.instanceId === self.instanceId
            ? target.instanceId
            : target.instanceId === self.instanceId
              ? attacker.instanceId
              : null;
        if (!opponentId || !api.findBoardInstance(state, opponentId)) return state;
        const latestSelf = api.findBoardInstance(state, self.instanceId);
        if (!latestSelf) return state;
        return api.dealDamageToBoardCard(
          state,
          opponentId,
          2,
          'Mage (Battle Auto)',
          latestSelf.instance.controller,
          {
            isFrontSource: latestSelf.row === 'front',
            isBackSource: latestSelf.row === 'back',
            sourceInstanceId: self.instanceId,
          }
        ).state;
      },
    },
  },

  KG023: {
    cardId: 'KG023',
    // Charger: (Play): Attack a Front card (+2 bonus DMG in that battle); (Auto): Take 1 less DMG from Front
    onPlay: [{ op: 'CHARGER_PLAY_ATTACK', bonusDamage: 2 }],
    hooks: {
      getIncomingDamageReduction: ({ options }) => (options?.isFrontSource ? 1 : 0),
      getAttackDamageBonus: ({ self, target }) =>
        target && (self.customCounters?.tempBattleDamageBonus ?? 0) > 0
          ? self.customCounters.tempBattleDamageBonus
          : 0,
      onBattleComplete: ({ state, self, isAttacker, api }) => {
        if (!isAttacker || (self.customCounters?.tempBattleDamageBonus ?? 0) === 0) return state;
        return api.updateBoardInstance(state, self.instanceId, (inst) => {
          const nextCounters = { ...inst.customCounters };
          delete nextCounters.tempBattleDamageBonus;
          return { ...inst, customCounters: nextCounters };
        });
      },
    },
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
        ops: [{ op: 'UNEXHAUST_TARGET', filter: 'OTHER_MINION' }],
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
    // (Play): Adds 1 DUR to a spell; G/R (Use): Pay 1 for a minion
    onPlay: [{ op: 'MODIFY_DUR', delta: 1, filter: 'ANY_SPELL' }],
    abilities: [
      {
        abilityId: 'kg029-gr-pay',
        label: 'G/R (Use): Pay 1 for next Minion',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          state.players[playerId].activePayDiscount
            ? 'An active Pay discount is already pending.'
            : null,
        ops: [{ op: 'GRANT_PAY', amount: 1, filter: 'MINION' }],
      },
    ],
  },
};
