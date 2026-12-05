import type { CardScriptDefinition } from '../types';

/**
 * Self-contained Sorcerers card definitions.
 * Every card owns its declarative (Play) / (Use) / (Exh) / (Hand) scripts AND
 * all of its live hooks (MP reserve, dynamic stats, destruction/conversion draws,
 * combat triggers, and Ruling #10 triggers) in one place.
 */
export const SORCERERS_CARDS: Record<string, CardScriptDefinition> = {
  SR001: {
    cardId: 'SR001',
    // (Auto): If this card would become inactive, you may turn it into MP, first
    // (Auto): If this card is turned into MP while on the field or destroyed while on the field, draw a card
    hooks: {
      onBeforeBecomeInactive: ({ state, self, owner }) => {
        if (state.pendingPrompt) return null;
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: owner,
            title: 'Assistant (Auto) — Turn into MP First?',
            description:
              'Assistant is about to become Inactive. You may turn it into Hand MP first (triggering its Draw 1 effect).',
            options: [
              {
                label: 'Turn Assistant into Hand MP (+ Draw 1)',
                ops: [{ op: 'CONVERT_SELF_TO_MP' }],
              },
              {
                label: 'Keep on board (let it become Inactive)',
                ops: [],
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
      onConvertedToMp: ({ state, owner, api }) =>
        api.drawCards(state, owner, 1, 'Assistant turned into MP on field'),
      onDestroyed: ({ state, owner, api }) =>
        api.drawCards(state, owner, 1, 'Assistant destroyed'),
    },
  },

  SR002: {
    cardId: 'SR002',
    // Siphon: G/R (Exh): Drain up to 3 to deal X to another card, then put 1 MP from discard into hand
    abilities: [
      {
        abilityId: 'sr002-exh-siphon',
        label: 'G/R (Exh): Drain 1–3 MP → Deal X DMG & Recover 1 MP',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        minAttachedMp: 1,
        ops: [{ op: 'DRAIN_UP_TO', maxDrain: 3, mode: 'SIPHON_DAMAGE_AND_RECOVER_MP' }],
      },
    ],
  },

  SR003: {
    cardId: 'SR003',
    // Mana Battery: HP may be spent as MP for paying costs and Draining
    hooks: {
      getReserveMp: (inst) => Math.max(0, inst.currentHp ?? 0),
      getReserveMpLabel: (inst, unitIndex, total) => ({
        label: `Mana Battery HP (${unitIndex}/${total})`,
        sublabel: `${inst.row === 'front' ? 'Front' : 'Back'} #${inst.slotIndex + 1} · Spend 1 HP as MP`,
      }),
      spendReserveMp: ({ state, self, amount, reason, api }) => {
        const found = api.findBoardInstance(state, self.instanceId);
        if (!found || (found.instance.currentHp ?? 0) <= 0 || amount <= 0) {
          return { state, spent: 0 };
        }
        const take = Math.min(found.instance.currentHp!, amount);
        const afterHp = found.instance.currentHp! - take;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentHp: afterHp,
        }));
        if (afterHp <= 0) {
          next = api.destroyBoardCard(
            next,
            found.playerId,
            found.row,
            found.slotIndex,
            'SYSTEM',
            reason
          );
        }
        return { state: next, spent: take };
      },
    },
  },

  SR004: {
    cardId: 'SR004',
    // (Hand): Obliterate -> bottom discard to hand & +2 HP (Re)
    // G/R (Exh): Drain up to 3 to heal a target X+1 missing HP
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
      {
        abilityId: 'sr004-exh-heal',
        label: 'G/R (Exh): Drain 1–3 MP → Heal target X+1 HP',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        minAttachedMp: 1,
        ops: [{ op: 'DRAIN_UP_TO', maxDrain: 3, mode: 'REGENERATE_HEAL_PLUS_ONE' }],
      },
    ],
  },

  SR005: {
    cardId: 'SR005',
    // Mana Leech: C (Auto) when dealing damage, attach top card of target controller's discard as MP
    hooks: {
      onBattleDamageDealt: ({ state, self, attackerOwner, targetOwner, dealt, api }) => {
        if (dealt <= 0 || !api.findBoardInstance(state, self.instanceId)) return state;
        const defP = state.players[targetOwner];
        if (defP.discard.length === 0) return state;
        const [topCard, ...restDisc] = defP.discard;
        let next = {
          ...state,
          players: {
            ...state.players,
            [targetOwner]: { ...defP, discard: restDisc },
          },
        };
        next = api.updateBoardInstance(next, self.instanceId, (inst) => ({
          ...inst,
          attachedMp: [...inst.attachedMp, { ...topCard, isMpCard: true }],
        }));
        return api.pushEvent(
          next,
          attackerOwner,
          'EFFECT',
          `Mana Leech (Auto): stole ${topCard.name} from ${defP.name}'s Discard and attached it as MP!`
        );
      },
    },
  },

  SR006: {
    cardId: 'SR006',
    // Conjure: G/R (Exh): Drain 3 to draw 2 cards
    abilities: [
      {
        abilityId: 'sr006-exh-conjure',
        label: 'G/R (Exh): Drain 3 MP → Draw 2 cards',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        minAttachedMp: 3,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 3,
            thenOps: [{ op: 'DRAW_CARDS', count: 2, target: 'actor' }],
          },
        ],
      },
    ],
  },

  SR007: {
    cardId: 'SR007',
    // Immortal Construct: Dynamic ATK/HP = attachedMp + 1, inactive at 0 MP,
    // incoming damage drains MP instead, destroy drains all MP instead
    hooks: {
      isInactive: (inst) => inst.attachedMp.length === 0,
      getBaseStats: (inst) =>
        inst.attachedMp.length === 0
          ? { atk: null, hp: null }
          : { atk: inst.attachedMp.length + 1, hp: inst.attachedMp.length + 1 },
      onIncomingDamage: ({ state, self, amount, sourceLabel, actor, options, api }) => {
        const drained = api.drainAttachedMp(state, self.instanceId, amount);
        const next = api.pushEvent(
          drained.state,
          actor,
          options?.isBattleDamage ? 'COMBAT' : 'EFFECT',
          `${self.card.name} took ${amount} damage from ${sourceLabel} → Drained ${drained.drained} attached MP.`
        );
        return { state: next, handled: true, destroyed: false, dealt: amount };
      },
      onBeforeDestroy: ({ state, self, owner, reason, api }) => {
        if (self.attachedMp.length === 0 || reason === 'manually destroyed in harness') {
          return { state, preventDestroy: false };
        }
        const drained = api.drainAttachedMp(state, self.instanceId, self.attachedMp.length);
        const next = api.pushEvent(
          drained.state,
          owner,
          'EFFECT',
          `Immortal Construct prevented destruction (${reason}) by Draining all ${drained.drained} attached MP!`
        );
        return { state: next, preventDestroy: true };
      },
    },
  },

  SR008: {
    cardId: 'SR008',
    // Enforcer: (Play): Prevent first damage; C (Use): Drain 1 to lower a card's ATK by 2 this Combat (Re)
    onPlay: [{ op: 'GRANT_PREVENT_DAMAGE_CHARGE', count: 1 }],
    abilities: [
      {
        abilityId: 'sr008-c-weaken',
        label: 'C (Use): Drain 1 MP → -2 ATK to a card this Combat (Re)',
        activationType: 'USE',
        allowedPhases: ['C'],
        repliable: true,
        minAttachedMp: 1,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 1,
            thenOps: [
              {
                op: 'MODIFY_TARGET_ATK',
                delta: -2,
                filter: 'ANY_BOARD_CARD',
                maxTargets: 1,
                untilEot: true,
              },
            ],
          },
        ],
      },
    ],
  },

  SR009: {
    cardId: 'SR009',
    // (Hand): Obliterate + mill 1 -> destroy spell being played (Re)
    // G/R (Exh): Drain 5 -> destroy a card (Re)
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
      {
        abilityId: 'sr009-exh-destroy',
        label: 'G/R (Exh): Drain 5 MP → Destroy a card (Re)',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        repliable: true,
        minAttachedMp: 5,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 5,
            thenOps: [{ op: 'DESTROY_TARGET', filter: 'ANY_BOARD_CARD', maxTargets: 1 }],
          },
        ],
      },
    ],
  },

  SR012: {
    cardId: 'SR012',
    // Starved Wraith: Ruling #10 — when damaged, obliterate 1 attached MP & gain +1 HP before 0 HP check;
    // when destroying an enemy in battle, attach it as MP
    hooks: {
      onAfterDamaged: ({ state, self, owner, hpAfter, api }) => {
        if (self.attachedMp.length === 0) return { state, hpAfter };
        const [obMp, ...restMp] = self.attachedMp;
        const nextHp = hpAfter + 1;
        const wOwner = state.players[owner];
        let next = {
          ...state,
          players: {
            ...state.players,
            [owner]: {
              ...wOwner,
              oblivion: [{ ...obMp, isMpCard: false }, ...wOwner.oblivion],
            },
          },
        };
        next = api.updateBoardInstance(next, self.instanceId, (inst) => ({
          ...inst,
          attachedMp: restMp,
          currentHp: nextHp,
          maxHp: Math.max(inst.maxHp ?? nextHp, nextHp),
        }));
        next = api.pushEvent(
          next,
          owner,
          'EFFECT',
          `Starved Wraith obliterated 1 attached MP (${obMp.name}) and gained +1 HP (now ${nextHp} HP)!`
        );
        return { state: next, hpAfter: nextHp };
      },
      onBattleDestroyedTarget: ({ state, self, attackerOwner, target, targetOwner, api }) => {
        if (!api.findBoardInstance(state, self.instanceId)) return state;
        const defP = state.players[targetOwner];
        const discIdx = defP.discard.findIndex((c) => c.id === target.card.id);
        if (discIdx === -1) return state;
        const stolen = defP.discard[discIdx];
        let next = {
          ...state,
          players: {
            ...state.players,
            [targetOwner]: {
              ...defP,
              discard: defP.discard.filter((_, idx) => idx !== discIdx),
            },
          },
        };
        next = api.updateBoardInstance(next, self.instanceId, (inst) => ({
          ...inst,
          attachedMp: [...inst.attachedMp, { ...stolen, isMpCard: true }],
        }));
        return api.pushEvent(
          next,
          attackerOwner,
          'EFFECT',
          `Starved Wraith (Auto): devoured ${stolen.name} and attached it as MP!`
        );
      },
    },
  },

  SR013: {
    cardId: 'SR013',
    // (Hand): Obliterate -> exhaust a card (Re); G/R (Exh): Mark & exhaust a card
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
      {
        abilityId: 'sr013-exh-mark',
        label: 'G/R (Exh): Exhaust & lock a card',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        minAttachedMp: 1,
        ops: [
          { op: 'EXHAUST_TARGET', filter: 'ANY_BOARD_CARD', maxTargets: 1, lockWhileActive: true },
        ],
      },
    ],
  },

  SR014: {
    cardId: 'SR014',
    // (Hand): Obliterate -> destroy card with <= 3 HP
    // G/R (Exh): Drain 5 -> obliterate enemy minion/building & deal its HP to controller
    abilities: [
      {
        abilityId: 'sr014-hand-implode',
        label: '(Hand): Obliterate → Destroy card with <= 3 HP',
        activationType: 'HAND',
        allowedPhases: ['G', 'R'],
        handCost: 'OBLITERATE_SELF',
        ops: [{ op: 'DESTROY_TARGET', filter: 'ANY_BOARD_CARD', maxHp: 3, maxTargets: 1 }],
      },
      {
        abilityId: 'sr014-exh-obliterate',
        label: 'G/R (Exh): Drain 5 MP → Obliterate enemy & burn HP',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        minAttachedMp: 5,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 5,
            thenOps: [
              {
                op: 'OBLITERATE_TARGET',
                filter: 'ENEMY_MINION_OR_BUILDING',
                dealControllerHpDamage: true,
              },
            ],
          },
        ],
      },
    ],
  },

  SR016: {
    cardId: 'SR016',
    // Efficient Scholar: (Play): Draw 1; (Auto) on destroy card -> recover 1 MP from discard
    onPlay: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
    hooks: {
      onOwnerDestroyedCard: ({ state, owner, api }) => {
        const cur = state.players[owner];
        const mpIdx = cur.discard.findIndex((c) => Boolean(c.isMpCard));
        if (mpIdx === -1) return state;
        const mpCard = cur.discard[mpIdx];
        const next = {
          ...state,
          players: {
            ...state.players,
            [owner]: {
              ...cur,
              discard: cur.discard.filter((_, idx) => idx !== mpIdx),
              hand: [...cur.hand, { ...mpCard, isMpCard: true }],
            },
          },
        };
        return api.pushEvent(
          next,
          owner,
          'EFFECT',
          `Efficient Scholar (Auto): returned MP (${mpCard.name}) from Discard to Hand.`
        );
      },
    },
  },

  SR018: {
    cardId: 'SR018',
    // Deconstructor: G/R (Use): Deal 1 DMG; (Auto) deals +1 DMG when attacking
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
    hooks: {
      getAttackDamageBonus: () => 1,
    },
  },

  SR019: {
    cardId: 'SR019',
    // Reset: G/R (Exh): Drain 3 to replay a card on your field without triggering (Play)
    abilities: [
      {
        abilityId: 'sr019-exh-reset',
        label: 'G/R (Exh): Drain 3 MP → Replay own board card (no Play)',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        minAttachedMp: 3,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 3,
            thenOps: [{ op: 'REPLAY_OWN_BOARD_CARD', skipPlayTrigger: true }],
          },
        ],
      },
    ],
  },

  SR020: {
    cardId: 'SR020',
    // Inhibitor: (Auto) lower attacker ATK by 1 until EOT; G/R (Exh): Drain 3 -> -1 ATK to up to 3 minions (Re)
    abilities: [
      {
        abilityId: 'sr020-exh-weaken',
        label: 'G/R (Exh): Drain 3 MP → -1 ATK to up to 3 minions (Re)',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        repliable: true,
        minAttachedMp: 3,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 3,
            thenOps: [
              {
                op: 'MODIFY_TARGET_ATK',
                delta: -1,
                filter: 'ANY_MINION',
                maxTargets: 3,
                untilEot: false,
              },
            ],
          },
        ],
      },
    ],
    hooks: {
      onDefendedBattle: ({ state, defenderOwner, attacker, api }) => {
        if (!api.findBoardInstance(state, attacker.instanceId)) return state;
        const next = api.updateBoardInstance(state, attacker.instanceId, (inst) => ({
          ...inst,
          tempAtkDeltaUntilEot: inst.tempAtkDeltaUntilEot - 1,
        }));
        return api.pushEvent(
          next,
          defenderOwner,
          'EFFECT',
          `Inhibitor (Auto): lowered ${attacker.card.name}'s ATK by -1 until End of Turn.`
        );
      },
    },
  },

  SR021: {
    cardId: 'SR021',
    // Repeater: C (Exh): Drain 2 -> unexhaust a card; G/R (Exh): Drain 3 -> replay own board card
    abilities: [
      {
        abilityId: 'sr021-c-unexhaust',
        label: 'C (Exh): Drain 2 MP → Unexhaust a card',
        activationType: 'EXH',
        allowedPhases: ['C'],
        minAttachedMp: 2,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 2,
            thenOps: [{ op: 'UNEXHAUST_TARGET', filter: 'ANY_BOARD_CARD' }],
          },
        ],
      },
      {
        abilityId: 'sr021-gr-replay',
        label: 'G/R (Exh): Drain 3 MP → Replay own board card',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        minAttachedMp: 3,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 3,
            thenOps: [{ op: 'REPLAY_OWN_BOARD_CARD', skipPlayTrigger: false }],
          },
        ],
      },
    ],
  },

  SR022: {
    cardId: 'SR022',
    // Reckless Caster: (Play): Create 1 MP from top card of deck
    onPlay: [{ op: 'CREATE_MP_FROM_DECK_TOP', count: 1 }],
  },

  SR023: {
    cardId: 'SR023',
    // Reforger: (Hand): Obliterate -> discard to hand reverted; G/R (Use): Drain 2 -> revert MP in hand
    abilities: [
      {
        abilityId: 'sr023-hand-reforge',
        label: '(Hand): Obliterate → Recover & Revert Discard Card',
        activationType: 'HAND',
        allowedPhases: ['G', 'R'],
        handCost: 'OBLITERATE_SELF',
        ops: [{ op: 'RECOVER_DISCARD_REVERT_TO_HAND' }],
      },
      {
        abilityId: 'sr023-use-revert',
        label: 'G/R (Use): Drain 2 MP → Revert an MP in Hand',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        minAttachedMp: 2,
        ops: [{ op: 'DRAIN_EXACT', amount: 2, thenOps: [{ op: 'REVERT_HAND_MP' }] }],
      },
    ],
  },

  SR024: {
    cardId: 'SR024',
    // Sap Mana: (Hand): Obliterate -> attach 2 cards from opponent's discard as MP to own board card
    abilities: [
      {
        abilityId: 'sr024-hand-sap',
        label: '(Hand): Obliterate → Attach 2 Enemy Discard as MP',
        activationType: 'HAND',
        allowedPhases: ['G', 'R'],
        handCost: 'OBLITERATE_SELF',
        ops: [{ op: 'ATTACH_OPPONENT_DISCARD_AS_MP', count: 2 }],
      },
    ],
  },

  SR025: {
    cardId: 'SR025',
    // Overload: S (Exh): Obliterate self to draw 2 cards
    abilities: [
      {
        abilityId: 'sr025-s-overload',
        label: 'S (Exh): Obliterate Overload → Draw 2 cards',
        activationType: 'EXH',
        allowedPhases: ['S'],
        minAttachedMp: 1,
        ops: [{ op: 'OBLITERATE_SELF_AND_DRAW', count: 2 }],
      },
    ],
  },

  SR026: {
    cardId: 'SR026',
    // Void Anchor: (Hand): Obliterate -> obliterate a card in any discard
    abilities: [
      {
        abilityId: 'sr026-hand-anchor',
        label: '(Hand): Obliterate → Obliterate a Discard card',
        activationType: 'HAND',
        allowedPhases: ['G', 'R'],
        handCost: 'OBLITERATE_SELF',
        ops: [{ op: 'OBLITERATE_ANY_DISCARD_CARD' }],
      },
    ],
  },

  SR027: {
    cardId: 'SR027',
    // Enshroud: (Hand): Obliterate self + another hand card -> prevent battle damage until next S (Re)
    abilities: [
      {
        abilityId: 'sr027-hand-enshroud',
        label: '(Hand): Obliterate + 1 Hand Card → Prevent Battle DMG (Re)',
        activationType: 'HAND',
        allowedPhases: ['S', 'D', 'G', 'C', 'R', 'E'],
        repliable: true,
        handCost: 'OBLITERATE_SELF_AND_ANOTHER_HAND',
        ops: [{ op: 'PREVENT_BATTLE_DAMAGE_UNTIL_START' }],
      },
    ],
  },

  SR028: {
    cardId: 'SR028',
    // Reconstitute: (Hand): Obliterate -> return oblivion to deck top; G/R (Exh): discard to deck bottom; E (Exh): Drain 3 -> oblivion to hand
    abilities: [
      {
        abilityId: 'sr028-hand-reconstitute',
        label: '(Hand): Obliterate → Oblivion card to Top of Deck',
        activationType: 'HAND',
        allowedPhases: ['G', 'R'],
        handCost: 'OBLITERATE_SELF',
        ops: [{ op: 'RETURN_OBLIVION_TO_DECK_TOP' }],
      },
      {
        abilityId: 'sr028-gr-recycle',
        label: 'G/R (Exh): Discard card → Bottom of Deck',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        minAttachedMp: 1,
        ops: [{ op: 'RETURN_DISCARD_TO_DECK_BOTTOM' }],
      },
      {
        abilityId: 'sr028-e-retrieve',
        label: 'E (Exh): Drain 3 MP → Return Oblivion card to Hand',
        activationType: 'EXH',
        allowedPhases: ['E'],
        minAttachedMp: 3,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 3,
            thenOps: [{ op: 'RETURN_OBLIVION_TO_HAND' }],
          },
        ],
      },
    ],
  },

  SR029: {
    cardId: 'SR029',
    // Mana Destruction: (Play): Obliterate 1 card from opponent's hand; G/R (Exh): Drain 4 -> obliterate top 5 of deck
    onPlay: [{ op: 'OBLITERATE_HAND_CARD', targetPlayer: 'opponent' }],
    abilities: [
      {
        abilityId: 'sr029-exh-mill5',
        label: 'G/R (Exh): Drain 4 MP → Obliterate top 5 cards of Deck',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        minAttachedMp: 4,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 4,
            thenOps: [{ op: 'MILL_TO_OBLIVION', count: 5 }],
          },
        ],
      },
    ],
  },
};
