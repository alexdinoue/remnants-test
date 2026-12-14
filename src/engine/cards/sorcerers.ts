import {
  findBoardInstance,
  hasOutsideFieldPlayDiscardTax,
  isBoardCardInactive,
  isSlotLocked,
  removeFromShelterLists,
  revertCardToOriginalFace,
  updateBoardInstance,
} from '../board';
import { getReserveMpForPlayer } from '../costs';
import { collectTargetCandidates } from '../effects';
import {
  getRowSlotCapacity,
  instIsBuilding,
  instIsMinion,
  isBuildingCard,
  isMinionCard,
} from '../factions';
import { recomputeChimeraRuleSuppression } from '../zal';
import type {
  BoardCardInstance,
  CardScriptDefinition,
  CustomOpHandler,
  MatchState,
  PlayerId,
  PromptCandidate,
  StackItem,
} from '../types';

function collectMinionOrBuildingBoardCandidates(
  state: MatchState,
  actor: PlayerId,
  sourceCard: BoardCardInstance['card'],
  sourceInstanceId: string | null,
  excludeInstanceId?: string | null
): PromptCandidate[] {
  return collectTargetCandidates(
    state,
    'ANY_BOARD_CARD',
    {
      actor,
      sourceCard,
      sourceInstanceId,
      isActivatable: true,
    }
  ).filter((cand) => {
    if (cand.ref.kind !== 'BOARD_CARD') return false;
    if (excludeInstanceId && cand.ref.instanceId === excludeInstanceId) return false;
    const found = findBoardInstance(state, cand.ref.instanceId);
    if (!found || isBoardCardInactive(found.instance)) return false;
    return instIsMinion(found.instance) || instIsBuilding(found.instance);
  });
}

function collectStackMinionOrBuildingPlayCandidates(
  items: StackItem[]
): PromptCandidate[] {
  const out: PromptCandidate[] = [];
  for (const it of items) {
    if (it.kind !== 'PLAY_CARD') continue;
    if (!isMinionCard(it.card) && !isBuildingCard(it.card)) continue;
    if (it.playModeFlags?.asPurityToken) continue;
    out.push({
      id: `stack:${it.id}`,
      label: `${it.card.name} (Incoming ${it.card.type} on Reply Chain)`,
      sublabel: `Cancel & prevent effects until your next Start phase`,
      ref: { kind: 'STACK_ITEM', stackItemId: it.id },
    });
  }
  return out;
}

function applyTemporarySilenceToBoardInstance(
  state: MatchState,
  targetInstanceId: string,
  expiresOnStartOf: PlayerId,
  options?: { lockUnexhaust?: boolean }
): MatchState {
  const found = findBoardInstance(state, targetInstanceId);
  if (!found) return state;
  let next = updateBoardInstance(state, targetInstanceId, (inst) => {
    const permanentlyDisabled =
      inst.effectsDisabled && !inst.customStringFlags?.effectsDisabledUntilStartOf;
    return {
      ...inst,
      effectsDisabled: true,
      lockedUntilStartOfPlayer: options?.lockUnexhaust
        ? expiresOnStartOf
        : inst.lockedUntilStartOfPlayer,
      customStringFlags: permanentlyDisabled
        ? inst.customStringFlags
        : {
            ...inst.customStringFlags,
            effectsDisabledUntilStartOf: expiresOnStartOf,
          },
    };
  });
  next = recomputeChimeraRuleSuppression(next, found.instance.controller);
  return next;
}

export const SORCERERS_CUSTOM_OPS: Record<string, CustomOpHandler> = {
  SR015_HAND_SILENCE: {
    run: ({ state, op, remainingOps, context, api }) => {
      const stackCands = collectStackMinionOrBuildingPlayCandidates(state.resolutionQueue);
      const boardCands = collectMinionOrBuildingBoardCandidates(
        state,
        context.actor,
        context.sourceCard,
        null
      );
      const candidates = [...stackCands, ...boardCands];
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no legal Minion or Building to cancel and silence.',
        {
          title: `${context.sourceCard.name} (Hand) — Cancel & Silence Minion or Building`,
          description:
            'Choose a Minion or Building (on the Reply Chain or on the field) to cancel and prevent its effects until your next Start phase.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref) return state;
      let next = state;

      if (ref.kind === 'STACK_ITEM') {
        const idx = next.resolutionQueue.findIndex((it) => it.id === ref.stackItemId);
        if (idx === -1) return next;
        const targetItem = next.resolutionQueue[idx];
        if (targetItem.kind !== 'PLAY_CARD') return next;
        const updatedQueue = next.resolutionQueue.map((it, i) =>
          i === idx && it.kind === 'PLAY_CARD'
            ? { ...it, effectsDisabledUntilStartOf: context.actor }
            : it
        );
        next = { ...next, resolutionQueue: updatedQueue };
        return api.pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} (Hand): canceled and prevented ${targetItem.card.name}'s effects until ${next.players[context.actor].name}'s next Start phase!`
        );
      }

      if (ref.kind === 'BOARD_CARD') {
        const found = findBoardInstance(next, ref.instanceId);
        if (!found) return next;
        const canceledCount = next.resolutionQueue.filter(
          (it) => it.kind === 'ACTIVATE_CARD_EFFECT' && it.sourceInstanceId === ref.instanceId
        ).length;
        if (canceledCount > 0) {
          next = {
            ...next,
            resolutionQueue: next.resolutionQueue.filter(
              (it) => !(it.kind === 'ACTIVATE_CARD_EFFECT' && it.sourceInstanceId === ref.instanceId)
            ),
          };
        }
        next = applyTemporarySilenceToBoardInstance(next, ref.instanceId, context.actor);
        return api.pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} (Hand): ${
            canceledCount > 0 ? `canceled ${canceledCount} pending effect(s) and ` : ''
          }prevented ${found.instance.card.name}'s effects until ${next.players[context.actor].name}'s next Start phase!`
        );
      }

      return next;
    },
  },

  SR015_EXH_SILENCE_FREEZE: {
    run: ({ state, op, remainingOps, context, api }) => {
      const selfInst = context.sourceInstanceId
        ? findBoardInstance(state, context.sourceInstanceId)?.instance ?? null
        : null;
      const lastTargetId = selfInst?.customStringFlags?.lockdownLastTargetId ?? null;
      const candidates = collectMinionOrBuildingBoardCandidates(
        state,
        context.actor,
        context.sourceCard,
        context.sourceInstanceId,
        lastTargetId
      );
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no legal Minion or Building target (cannot target the same card twice in a row).',
        {
          title: `${context.sourceCard.name} G/R (Exh) — Silence & Freeze Minion or Building`,
          description:
            'Choose a Minion or Building to prevent its effects and prevent it from unexhausting until your next Start phase.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      let next = applyTemporarySilenceToBoardInstance(state, ref.instanceId, context.actor, {
        lockUnexhaust: true,
      });
      if (context.sourceInstanceId && findBoardInstance(next, context.sourceInstanceId)) {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          customStringFlags: {
            ...inst.customStringFlags,
            lockdownLastTargetId: ref.instanceId,
          },
        }));
      }
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} G/R (Exh): prevented ${found.instance.card.name}'s effects and prevented it from unexhausting until ${next.players[context.actor].name}'s next Start phase!`
      );
    },
  },
};

/**
 * Self-contained Sorcerers card definitions (all 29 non-textless Sorcerers cards; SR030 Essence is textless).
 * Every card owns its declarative (Play) / (Use) / (Exh) / (Hand) / (Obl) scripts AND
 * all of its live hooks (MP reserve, dynamic stats, destruction/conversion draws,
 * combat triggers, damage intercepts, and Ruling #10 triggers) in one place.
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
      getReserveMp: (inst) => (isBoardCardInactive(inst) ? 0 : Math.max(0, inst.currentHp ?? 0)),
      getReserveMpLabel: (inst, unitIndex, total) => ({
        label: `Mana Battery HP (${unitIndex}/${total})`,
        sublabel: `${inst.row === 'front' ? 'Front' : 'Back'} #${inst.slotIndex + 1} · Spend 1 HP as MP`,
      }),
      spendReserveMp: ({ state, self, amount, reason, api }) => {
        const found = api.findBoardInstance(state, self.instanceId);
        if (!found || (found.instance.currentHp ?? 0) <= 0 || amount <= 0) {
          return { state, spent: 0 };
        }
        const beforeHp = found.instance.currentHp!;
        const take = Math.min(beforeHp, amount);
        const afterHp = beforeHp - take;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentHp: afterHp,
        }));
        next = api.pushEvent(
          next,
          found.playerId,
          'EFFECT',
          `${found.instance.card.name} (Auto): lowered HP ${beforeHp} → ${afterHp} (-${take} HP as MP).`
        );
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
        label: 'G/R (Exh): Drain 1–3 MP → Heal target up to X+1 missing HP',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        minAttachedMp: 1,
        ops: [{ op: 'DRAIN_UP_TO', maxDrain: 3, mode: 'REGENERATE_HEAL_PLUS_ONE' }],
      },
    ],
  },

  SR005: {
    cardId: 'SR005',
    // Mana Leech: C (Auto): When this minion deals damage to a target, attach to a card on your field
    // the top card of its controller's discard as MP
    hooks: {
      onBattleDamageDealt: ({ state, self, attackerOwner, targetOwner, dealt, api }) => {
        if (state.phase !== 'C') return state;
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
        const atkP = next.players[attackerOwner];
        const ownCards: BoardCardInstance[] = [...atkP.frontSlots, ...atkP.backSlots].filter(
          (c): c is BoardCardInstance => c !== null
        );
        if (ownCards.length <= 1 || next.pendingPrompt) {
          const destId = ownCards[0]?.instanceId ?? self.instanceId;
          next = api.updateBoardInstance(next, destId, (inst) => ({
            ...inst,
            attachedMp: [...inst.attachedMp, { ...topCard, isMpCard: true }],
          }));
          return api.pushEvent(
            next,
            attackerOwner,
            'EFFECT',
            `[Step 5] Mana Leech (Auto): stole ${topCard.name} from ${defP.name}'s Discard and attached it as MP to ${ownCards[0]?.card.name ?? self.card.name}.`
          );
        }
        return {
          ...next,
          pendingPrompt: {
            kind: 'CHOOSE_TARGETS',
            player: attackerOwner,
            title: 'Mana Leech — Choose Card to Attach Stolen MP',
            description: `Choose a card on your field to attach ${topCard.name} (from ${defP.name}'s Discard) as MP.`,
            minTargets: 1,
            maxTargets: 1,
            candidates: ownCards.map((inst) => ({
              id: `board:${inst.instanceId}`,
              label: `${inst.card.name} (${inst.row === 'front' ? 'Front' : 'Back'} #${inst.slotIndex + 1})`,
              sublabel: `${inst.attachedMp.length} MP attached`,
              ref: { kind: 'BOARD_CARD' as const, instanceId: inst.instanceId },
            })),
            activeOp: {
              op: 'MANA_LEECH_ATTACH_STOLEN',
              stolenCards: [{ ...topCard, isMpCard: true }],
              fromPlayer: targetOwner,
            },
            remainingOps: [],
            context: {
              actor: attackerOwner,
              sourceCard: self.card,
              sourceInstanceId: self.instanceId,
            },
          },
        };
      },
    },
  },

  SR006: {
    cardId: 'SR006',
    // Conjure:
    // D (Obl): Skip to your Regroup phase to replay this card for free
    // G/R (Exh): Drain 3 to draw 2 cards
    abilities: [
      {
        abilityId: 'sr006-obl-replay',
        label: 'D (Obl): Skip to Regroup & Replay Conjure Free',
        activationType: 'OBL',
        allowedPhases: ['D'],
        preValidate: ({ state, playerId }) => {
          if (hasOutsideFieldPlayDiscardTax(state, playerId) && state.players[playerId].hand.length < 1) {
            return 'Requires 1 card in hand to discard to play Conjure from outside the field.';
          }
          const openBack = state.players[playerId].backSlots.findIndex((s) => s === null);
          return openBack === -1 ? 'Conjure D (Obl) requires an open Back slot.' : null;
        },
        ops: [{ op: 'CONJURE_OBL_SKIP_TO_REGROUP_REPLAY', oblivionIndex: 0 }],
      },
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
    // Immortal Construct:
    // (Auto): While there are cards attached, set ATK and HP equal X+1. Destroy effects Drain all attached cards instead.
    // (Auto): When taking damage, deal X to a card and then Drain X (where X = damage).
    // (Auto): While there are no cards attached, temporarily inactive.
    hooks: {
      isInactive: (inst) => inst.attachedMp.length === 0,
      getBaseStats: (inst) =>
        inst.attachedMp.length === 0
          ? { atk: inst.currentAtk, hp: inst.currentHp }
          : { atk: inst.attachedMp.length + 1, hp: inst.attachedMp.length + 1 },
      syncInstanceForAttachedMp: (inst) =>
        inst.attachedMp.length === 0
          ? inst
          : {
              ...inst,
              currentAtk: inst.attachedMp.length + 1,
              currentHp: inst.attachedMp.length + 1,
              maxHp: inst.attachedMp.length + 1,
            },
      onAttachedMpDepleted: ({ state, self, api }) =>
        api.updateBoardInstance(state, self.instanceId, (inst) => {
          const baseAtk =
            inst.card.atk !== null ? inst.card.atk + (inst.card.permAtkBonus ?? 0) : null;
          const baseHp =
            inst.card.hp !== null ? inst.card.hp + (inst.card.permHpBonus ?? 0) : null;
          return {
            ...inst,
            currentAtk: baseAtk,
            currentHp: baseHp,
            maxHp: baseHp,
            tempAtkRestore: null,
            tempAtkDeltaUntilEot: 0,
            tempAtkDeltaUntilCombatEnd: 0,
            customCounters: {
              ...inst.customCounters,
              tempHpGainUntilStartOfOwnerTurn: 0,
              tempHpGainUntilStartOfP1: 0,
              tempHpGainUntilStartOfP2: 0,
              tempAtkDeltaUntilBattleEnd: 0,
            },
          };
        }),
      onIncomingDamage: ({ state, self, owner, amount, sourceLabel, actor, options, api }) => {
        if (self.attachedMp.length === 0) {
          return { state, handled: false, destroyed: false, dealt: 0 };
        }
        // Collect legal active, unprotected OTHER board cards with HP to retaliate against
        const candidates =
          amount > 0 && !state.pendingPrompt
            ? api.collectTargetCandidates(
                state,
                'OTHER_BOARD_CARD',
                {
                  actor: owner,
                  sourceCard: self.card,
                  sourceInstanceId: self.instanceId,
                  isActivatable: false,
                },
                {
                  requireHpStat: true,
                  isDamageEffect: true,
                }
              )
            : [];

        if (candidates.length > 0 && !state.pendingPrompt && amount > 0) {
          const next = {
            ...state,
            pendingPrompt: {
              kind: 'CHOOSE_TARGETS' as const,
              player: owner,
              title: `Immortal Construct (Auto) — Deal ${amount} DMG & Drain ${amount}`,
              description: `Immortal Construct took ${amount} damage from ${sourceLabel}. Choose a card with HP to deal ${amount} damage to, then Drain ${amount} MP.`,
              minTargets: 1,
              maxTargets: 1,
              candidates,
              activeOp: {
                op: 'IMMORTAL_CONSTRUCT_RETALIATE_AND_DRAIN' as const,
                amount,
                sourceLabel,
                actor,
                isBattleDamage: options?.isBattleDamage,
              },
              remainingOps: [],
              context: {
                actor: owner,
                sourceCard: self.card,
                sourceInstanceId: self.instanceId,
                isActivatable: false,
              },
            },
          };
          return { state: next, handled: true, destroyed: false, dealt: amount };
        }

        const drained = api.drainAttachedMp(state, self.instanceId, amount);
        const next = api.pushEvent(
          drained.state,
          actor,
          options?.isBattleDamage ? 'COMBAT' : 'EFFECT',
          `${self.card.name} took ${amount} damage from ${sourceLabel} → Drained ${drained.drained} attached MP.`
        );
        return { state: next, handled: true, destroyed: false, dealt: amount };
      },
      onBeforeDestroy: ({ state, self, owner, reason, isObliterate, api }) => {
        if (
          isObliterate ||
          self.attachedMp.length === 0 ||
          reason === 'manually destroyed in harness'
        ) {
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
    // Enforcer:
    // (Play): The first time this card would take damage, prevent it
    // C (Use): Drain 1 to lower a card's ATK by 2 this Combat phase. Repliable
    onPlay: [{ op: 'GRANT_PREVENT_DAMAGE_CHARGE', count: 1 }],
    abilities: [
      {
        abilityId: 'sr008-c-weaken',
        label: 'C (Use): Drain 1 MP → -2 ATK to a card this Combat (Re)',
        activationType: 'USE',
        allowedPhases: ['C'],
        repliable: true,
        opt: true,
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
                untilCombatEnd: true,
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
    // G/R (Exh): Drain 4 -> destroy a card (Re)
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
        label: 'G/R (Exh): Drain 4 MP → Destroy a card (Re)',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        repliable: true,
        minAttachedMp: 4,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 4,
            thenOps: [{ op: 'DESTROY_TARGET', filter: 'ANY_BOARD_CARD', maxTargets: 1 }],
          },
        ],
      },
    ],
  },

  SR010: {
    cardId: 'SR010',
    // Mimic: G/R (Use): Choose a card with HP in any Front and attach X-1 MP (X = HP), move to Front as full copy,
    // maintaining "(Auto): When this card would be destroyed, Drain all attached MP and revert to Back instead"
    abilities: [
      {
        abilityId: 'sr010-use-mimic',
        label: 'G/R (Use): Copy Front Card (Attach HP-1 MP & Move to Front)',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        preValidate: ({ state, playerId }) => {
          const openFront = state.players[playerId].frontSlots.findIndex((s) => s === null);
          return openFront === -1 ? 'Mimic requires an open Front slot to transform into.' : null;
        },
        ops: [{ op: 'MIMIC_CHOOSE_FRONT_CARD' }],
      },
    ],
    hooks: {
      onBeforeDestroy: ({ state, self, owner, reason, isObliterate, api }) => {
        if (
          !self.mimicOriginalCard ||
          self.attachedMp.length === 0 ||
          isObliterate ||
          reason === 'manually destroyed in harness'
        ) {
          return { state, preventDestroy: false };
        }
        const found = api.findBoardInstance(state, self.instanceId);
        if (!found) return { state, preventDestroy: false };
        const ownerP = state.players[owner];
        const backCap = getRowSlotCapacity(state, ownerP, 'back');
        const openBackIdx = ownerP.backSlots.findIndex(
          (slot, idx) => idx < backCap && slot === null && !isSlotLocked(state, owner, 'back', idx)
        );
        if (openBackIdx === -1) {
          return { state, preventDestroy: false };
        }
        const drained =
          self.attachedMp.length > 0
            ? api.drainAttachedMp(state, self.instanceId, self.attachedMp.length)
            : { state, drained: 0 };
        const freshAfterDrain = api.findBoardInstance(drained.state, self.instanceId);
        if (!freshAfterDrain) return { state: drained.state, preventDestroy: true };
        const orig = self.mimicOriginalCard;
        const pAfter = drained.state.players[owner];
        const nextFront = [...pAfter.frontSlots];
        const nextBack = [...pAfter.backSlots];
        if (freshAfterDrain.row === 'front') {
          nextFront[freshAfterDrain.slotIndex] = null;
        } else {
          nextBack[freshAfterDrain.slotIndex] = null;
        }
        const revertedInst: BoardCardInstance = {
          ...freshAfterDrain.instance,
          card: { ...orig, isMpCard: false },
          row: 'back',
          slotIndex: openBackIdx,
          currentAtk: orig.atk,
          currentHp: orig.hp,
          maxHp: orig.hp,
          currentDur: orig.dur,
          attachedMp: [],
          mimicOriginalCard: null,
          tempAtkRestore: null,
          tempAtkDeltaUntilEot: 0,
          tempAtkDeltaUntilCombatEnd: 0,
          preventDamageCharges: 0,
          deathtouchUntilEot: false,
        };
        nextBack[openBackIdx] = revertedInst;
        let next = {
          ...drained.state,
          players: {
            ...drained.state.players,
            [owner]: {
              ...pAfter,
              frontSlots: nextFront,
              backSlots: nextBack,
            },
          },
        };
        next = removeFromShelterLists(next, owner, self.instanceId);
        next = api.pushEvent(
          next,
          owner,
          'EFFECT',
          `Mimic (Auto): prevented destruction (${reason}) — Drained ${drained.drained} attached MP, reverted to Mimic, and moved to Back Slot ${openBackIdx + 1}!`
        );
        return { state: next, preventDestroy: true };
      },
    },
  },

  SR011: {
    cardId: 'SR011',
    // Whirling Golem:
    // G/R (Use): Attach up to 5 cards on your field
    // C (Auto): If this minion fails to destroy a minion or building, Drain all attached cards to deal damage X*2
    abilities: [
      {
        abilityId: 'sr011-use-attach',
        label: 'G/R (Use): Attach up to 5 own field cards',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'ATTACH_OWN_BOARD_CARDS_TO_SELF', minTargets: 0, maxTargets: 5 }],
      },
    ],
    hooks: {
      onBattleFailedToDestroyTarget: ({ state, self, attackerOwner, target, api }) => {
        if (state.phase !== 'C') return state;
        const t = target.card.type.toLowerCase();
        if (!t.includes('minion') && !t.includes('building')) return state;
        const freshSelf = api.findBoardInstance(state, self.instanceId)?.instance;
        if (!freshSelf || freshSelf.attachedMp.length === 0) return state;
        const count = freshSelf.attachedMp.length;
        const drained = api.drainAttachedMp(state, self.instanceId, count);
        if (drained.drained <= 0) return state;
        const burstDmg = drained.drained * 2;
        let next = api.pushEvent(
          drained.state,
          attackerOwner,
          'COMBAT',
          `Whirling Golem (Auto): failed to destroy ${target.card.name} — Drained ${drained.drained} attached card(s) to deal ${burstDmg} DMG!`
        );
        if (api.findBoardInstance(next, target.instanceId)) {
          next = api.dealDamageToBoardCard(
            next,
            target.instanceId,
            burstDmg,
            'Whirling Golem (Whirlwind Burst)',
            attackerOwner,
            { isFrontSource: true, sourceInstanceId: self.instanceId }
          ).state;
        }
        return next;
      },
    },
  },

  SR012: {
    cardId: 'SR012',
    // Starved Wraith:
    // (Auto): Obliterate 1 attached card each time this minion takes damage, then gain 1 HP (even at 0 HP)
    // C (Auto): If this card destroys a card, attach it to this card as MP
    // (Auto): The first time each turn this card has no attached MP, attach top card of your deck as MP to it
    hooks: {
      onAfterDamaged: ({ state, self, owner, hpAfter, api }) => {
        if (self.attachedMp.length === 0) return { state, hpAfter };
        const [obMp, ...restMp] = self.attachedMp;
        const nextHp = hpAfter + 1;
        const obTrueOwner = obMp.originalOwner ?? owner;
        const obOwnerState = state.players[obTrueOwner];
        const revertedOb = revertCardToOriginalFace({ ...obMp, originalOwner: obTrueOwner });
        let next = {
          ...state,
          players: {
            ...state.players,
            [obTrueOwner]: {
              ...obOwnerState,
              oblivion: [revertedOb, ...obOwnerState.oblivion],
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
        if (state.phase !== 'C') return state;
        if (!api.findBoardInstance(state, self.instanceId)) return state;
        const trueOwner = target.owner ?? target.card.originalOwner ?? targetOwner;
        const expectedId = revertCardToOriginalFace(target.card).id;
        const defP = state.players[trueOwner];
        const discIdx = defP.discard.findIndex(
          (c) => (c.originalFace ?? c).id === expectedId && c.faceState !== 'VOID'
        );
        if (discIdx === -1) return state;
        const stolen = defP.discard[discIdx];
        let next = {
          ...state,
          players: {
            ...state.players,
            [trueOwner]: {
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
          `Starved Wraith C (Auto): devoured ${stolen.name} and attached it as MP!`
        );
      },
      onAnyCardDestroyed: ({ state, self, owner, destroyedInst, destroyerInstanceId, reason, api }) => {
        if (state.phase !== 'C' || reason.startsWith('Step 6:')) return state;
        if (destroyerInstanceId !== self.instanceId || destroyedInst.instanceId === self.instanceId) {
          return state;
        }
        const liveSelf = api.findBoardInstance(state, self.instanceId)?.instance;
        if (!liveSelf || (liveSelf.currentHp !== null && liveSelf.currentHp <= 0)) return state;
        const trueOwner =
          destroyedInst.owner ?? destroyedInst.card.originalOwner ?? destroyedInst.controller;
        const expectedId = revertCardToOriginalFace(destroyedInst.card).id;
        const defP = state.players[trueOwner];
        const discIdx = defP.discard.findIndex(
          (c) => (c.originalFace ?? c).id === expectedId && c.faceState !== 'VOID'
        );
        if (discIdx === -1) return state;
        const stolen = defP.discard[discIdx];
        let next = {
          ...state,
          players: {
            ...state.players,
            [trueOwner]: {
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
          owner,
          'EFFECT',
          `Starved Wraith C (Auto): devoured ${stolen.name} and attached it as MP!`
        );
      },
      onAttachedMpEmpty: ({ state, self, owner, api }) => {
        if (self.autoRefilledEmptyMpThisTurn || self.attachedMp.length > 0) return state;
        const p = state.players[owner];
        if (p.deck.length === 0) return state;
        const [topCard, ...restDeck] = p.deck;
        let next = {
          ...state,
          players: {
            ...state.players,
            [owner]: { ...p, deck: restDeck },
          },
        };
        next = api.updateBoardInstance(next, self.instanceId, (inst) => ({
          ...inst,
          attachedMp: [...inst.attachedMp, { ...topCard, isMpCard: true }],
          autoRefilledEmptyMpThisTurn: true,
        }));
        return api.pushEvent(
          next,
          owner,
          'EFFECT',
          `Starved Wraith (Auto): had 0 attached MP — attached top card of Deck (${topCard.name}) as MP!`
        );
      },
    },
  },

  SR013: {
    cardId: 'SR013',
    // Numb:
    // (Hand): Obliterate this card to exhaust a card and prevent it from unexhausting until your next Start phase. Repliable
    // (Exh): Drain 1 to exhaust up to 3 minions with 1 or less HP. Repliable
    abilities: [
      {
        abilityId: 'sr013-hand-numb',
        label: '(Hand): Obliterate → Exhaust & Lock Until Your Next Start (Re)',
        activationType: 'HAND',
        allowedPhases: ['S', 'D', 'G', 'C', 'R', 'E'],
        repliable: true,
        handCost: 'OBLITERATE_SELF',
        ops: [
          {
            op: 'EXHAUST_TARGET',
            filter: 'ANY_BOARD_CARD',
            maxTargets: 1,
            lockUntilActorNextStart: true,
          },
        ],
      },
      {
        abilityId: 'sr013-exh-mark',
        label: '(Exh): Drain 1 MP → Exhaust up to 3 minions with ≤ 1 HP (Re)',
        activationType: 'EXH',
        allowedPhases: ['S', 'D', 'G', 'C', 'R', 'E'],
        repliable: true,
        minAttachedMp: 1,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 1,
            thenOps: [
              {
                op: 'EXHAUST_TARGET',
                filter: 'ANY_MINION',
                maxHp: 1,
                minTargets: 0,
                maxTargets: 3,
              },
            ],
          },
        ],
      },
    ],
  },

  SR014: {
    cardId: 'SR014',
    // (Hand): Obliterate -> destroy card with <= 4 HP (must have HP)
    // G/R (Exh): Drain 5 -> obliterate enemy minion/building & deal its HP to controller
    abilities: [
      {
        abilityId: 'sr014-hand-implode',
        label: '(Hand): Obliterate → Destroy card with <= 4 HP',
        activationType: 'HAND',
        allowedPhases: ['G', 'R'],
        handCost: 'OBLITERATE_SELF',
        ops: [{ op: 'DESTROY_TARGET', filter: 'ANY_BOARD_CARD', maxHp: 4, maxTargets: 1 }],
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

  SR015: {
    cardId: 'SR015',
    // Lockdown:
    // (Hand): Obliterate this card to immediately cancel and prevent the effects of a minion or building until your next Start phase. Repliable
    // G/R (Exh): Drain 2 to prevent a minion or building from triggering or activating any of its effects and prevent it from unexhausting until your next Start phase. Can't target the same card twice in a row
    abilities: [
      {
        abilityId: 'sr015-hand-lockdown',
        label: '(Hand): Obliterate → Cancel & Prevent Minion/Building Effects Until Your Next Start (Re)',
        activationType: 'HAND',
        allowedPhases: ['S', 'D', 'G', 'C', 'R', 'E'],
        repliable: true,
        handCost: 'OBLITERATE_SELF',
        preValidate: ({ state, playerId, card }) => {
          const stackCands = collectStackMinionOrBuildingPlayCandidates(state.replyChain.items);
          if (stackCands.length > 0) return null;
          const boardCands = collectMinionOrBuildingBoardCandidates(state, playerId, card, null);
          return boardCands.length > 0
            ? null
            : 'No legal Minion or Building to cancel and silence.';
        },
        ops: [
          {
            op: 'FACTION_CUSTOM',
            handlerId: 'SR015_HAND_SILENCE',
            label: 'Cancel & Silence Minion or Building',
          },
        ],
      },
      {
        abilityId: 'sr015-exh-lockdown',
        label: 'G/R (Exh): Drain 2 MP → Silence & Freeze Minion/Building Until Your Next Start',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        minAttachedMp: 2,
        preValidate: ({ state, playerId, card, sourceInstanceId }) => {
          const selfInst = sourceInstanceId
            ? findBoardInstance(state, sourceInstanceId)?.instance ?? null
            : null;
          const lastTargetId = selfInst?.customStringFlags?.lockdownLastTargetId ?? null;
          const cands = collectMinionOrBuildingBoardCandidates(
            state,
            playerId,
            card,
            sourceInstanceId ?? null,
            lastTargetId
          );
          return cands.length > 0
            ? null
            : 'No legal Minion or Building target (cannot target the same card twice in a row).';
        },
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 2,
            thenOps: [
              {
                op: 'FACTION_CUSTOM',
                handlerId: 'SR015_EXH_SILENCE_FREEZE',
                label: 'Silence & Freeze Minion or Building',
              },
            ],
          },
        ],
      },
    ],
  },

  SR016: {
    cardId: 'SR016',
    // Efficient Scholar: (Play): Draw 1; (Auto) When THIS card destroys a card -> recover 1 MP from discard
    onPlay: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
    hooks: {
      onOwnerDestroyedCard: ({ state, self, owner, destroyerInstanceId, api }) => {
        if (destroyerInstanceId !== self.instanceId) return state;
        const cur = state.players[owner];
        const mpEntries = cur.discard
          .map((c, idx) => ({ c, idx }))
          .filter(({ c }) => Boolean(c.isMpCard));
        if (mpEntries.length === 0) return state;
        const distinctIds = new Set(mpEntries.map(({ c }) => (c.originalFace ?? c).id)).size;
        if (distinctIds >= 2) {
          if (!state.pendingPrompt) {
            return api.runEffectOps(
              state,
              [{ op: 'RECOVER_MP_FROM_DISCARD', count: 1 }],
              {
                actor: owner,
                sourceCard: self.card,
                sourceInstanceId: self.instanceId,
              }
            );
          }
          const queuedRecover: StackItem = {
            id: `sr016-recover-mp-${state.nextInstanceSeq}`,
            kind: 'ACTIVATE_CARD_EFFECT',
            actor: owner,
            sourceCard: self.card,
            sourceInstanceId: self.instanceId,
            abilityId: 'sr016-auto-recover-mp',
            label: `${self.card.name} (Auto) — Recover 1 MP from Discard`,
            ops: [{ op: 'RECOVER_MP_FROM_DISCARD', count: 1 }],
            spd: 0,
          };
          return {
            ...state,
            nextInstanceSeq: state.nextInstanceSeq + 1,
            resolutionQueue: [...state.resolutionQueue, queuedRecover],
          };
        }
        const mpIdx = mpEntries[0].idx;
        const mpCard = mpEntries[0].c;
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
          `Efficient Scholar (Auto): destroyed a card → returned MP (${mpCard.name}) from Discard to Hand.`
        );
      },
    },
  },

  SR017: {
    cardId: 'SR017',
    // Puppeted Golem:
    // (Auto): When this card would take damage, you may first [(Use): Discard X cards (equal to the HP this card
    // would have lost) to prevent the damage and gain X+1 ATK until the end of the turn]. OPT
    hooks: {
      onIncomingDamage: ({ state, self, owner, amount, sourceLabel, actor, options }) => {
        if (
          options?.bypassPuppetedPrompt ||
          self.damagePreventOptUsedThisTurn ||
          state.pendingPrompt ||
          amount <= 0
        ) {
          return { state, handled: false, destroyed: false, dealt: 0 };
        }
        const lostHp = Math.min(amount, Math.max(0, self.currentHp ?? amount));
        if (lostHp <= 0) {
          return { state, handled: false, destroyed: false, dealt: 0 };
        }
        const ownerState = state.players[owner];
        if (ownerState.hand.length < lostHp) {
          return { state, handled: false, destroyed: false, dealt: 0 };
        }
        return {
          handled: true,
          destroyed: false,
          dealt: 0,
          state: {
            ...state,
            pendingPrompt: {
              kind: 'CHOOSE_OPTION',
              player: owner,
              title: `Puppeted Golem (Auto) — Prevent ${amount} Damage?`,
              description: `Puppeted Golem would lose ${lostHp} HP from ${sourceLabel}. Discard ${lostHp} card(s) from hand to prevent the damage and gain +${lostHp + 1} ATK until End of Turn? (OPT)`,
              options: [
                {
                  label: `Discard ${lostHp} Card(s) → Prevent ${amount} DMG & +${lostHp + 1} ATK until EOT`,
                  ops: [
                    {
                      op: 'PUPPETED_GOLEM_PREVENT',
                      amount: lostHp,
                      sourceLabel,
                      actor,
                    },
                  ],
                },
                {
                  label: `Take ${amount} Damage Normally`,
                  ops: [
                    {
                      op: 'PUPPETED_GOLEM_TAKE',
                      amount,
                      sourceLabel,
                      actor,
                      isBattleDamage: options?.isBattleDamage,
                      isFrontSource: options?.isFrontSource,
                      isSpellDamage: options?.isSpellDamage,
                      sourceInstanceId: options?.sourceInstanceId,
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
          },
        };
      },
    },
  },

  SR018: {
    cardId: 'SR018',
    // Deconstructor:
    // G/R (Use): Deal 1 DMG to a target
    // (Auto): This card deals 1 damage to its target when it attacks
    // (Auto): When this card would damage a building, you may [(Use): Drain 1 to deal 3 more damage]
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
      onBeforeDealDamageToBoard: ({
        state,
        self,
        owner,
        target,
        amount,
        sourceLabel,
        actor,
        options,
      }) => {
        if (
          options?.bypassDeconstructorPrompt ||
          state.pendingPrompt ||
          amount <= 0 ||
          !target.card.type.toLowerCase().includes('building')
        ) {
          return { state, intercepted: false };
        }
        const availDrain = self.attachedMp.length + getReserveMpForPlayer(state.players[owner]);
        if (availDrain < 1) {
          return { state, intercepted: false };
        }
        return {
          intercepted: true,
          state: {
            ...state,
            pendingPrompt: {
              kind: 'CHOOSE_OPTION',
              player: owner,
              title: `Deconstructor (Auto) — Boost Building Damage?`,
              description: `Deconstructor would deal ${amount} damage to Building ${target.card.name}. Drain 1 MP to deal +3 more damage (${amount + 3} total)?`,
              options: [
                {
                  label: `Drain 1 MP → Deal ${amount + 3} DMG to ${target.card.name}`,
                  ops: [
                    {
                      op: 'DECONSTRUCTOR_BOOST_BUILDING_DMG',
                      targetInstanceId: target.instanceId,
                      baseAmount: amount,
                      bonusAmount: 3,
                      drainCost: 1,
                      sourceLabel,
                      actor,
                      isBattleDamage: options?.isBattleDamage,
                      isFrontSource: options?.isFrontSource,
                    },
                  ],
                },
                {
                  label: `Deal normal ${amount} DMG`,
                  ops: [
                    {
                      op: 'DECONSTRUCTOR_BOOST_BUILDING_DMG',
                      targetInstanceId: target.instanceId,
                      baseAmount: amount,
                      bonusAmount: 0,
                      drainCost: 0,
                      sourceLabel,
                      actor,
                      isBattleDamage: options?.isBattleDamage,
                      isFrontSource: options?.isFrontSource,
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
          },
        };
      },
    },
  },

  SR019: {
    cardId: 'SR019',
    // Reset:
    // (Hand): Discard this card to replay for free a card on your opponent's field without triggering any (Play) effects
    // G/R (Exh): Drain 3 to replay for free a card on your field without triggering its (Play) effects
    abilities: [
      {
        abilityId: 'sr019-hand-reset-opp',
        label: '(Hand): Discard → Replay Enemy Board Card (No Play)',
        activationType: 'HAND',
        allowedPhases: ['G', 'R'],
        handCost: 'DISCARD_SELF',
        ops: [
          {
            op: 'REPLAY_TARGET_BOARD_CARD',
            filter: 'OPPONENT_BOARD_CARD',
            skipPlayTrigger: true,
          },
        ],
      },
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
                minTargets: 0,
                maxTargets: 3,
                untilEot: false,
              },
            ],
          },
        ],
      },
    ],
    hooks: {
      onBeforeJoinBattle: ({ state, self, owner, attacker, target, api }) => {
        if (!target || target.instanceId !== self.instanceId) return state;
        if (!api.findBoardInstance(state, attacker.instanceId)) return state;
        const next = api.updateBoardInstance(state, attacker.instanceId, (inst) => ({
          ...inst,
          tempAtkDeltaUntilEot: inst.tempAtkDeltaUntilEot - 1,
        }));
        return api.pushEvent(
          next,
          owner,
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
    // Reckless Caster:
    // (Play): Create 1 MP from top card of deck
    // C (Use): Obliterate X MP from hand or discard to obliterate a card on field with average cost <= X-1 (X >= 1)
    onPlay: [{ op: 'CREATE_MP_FROM_DECK_TOP', count: 1 }],
    abilities: [
      {
        abilityId: 'sr022-c-obliterate',
        label: 'C (Use): Obliterate X MP → Obliterate Field Card (Avg Cost <= X-1)',
        activationType: 'USE',
        allowedPhases: ['C'],
        opt: true,
        ops: [{ op: 'RECKLESS_CASTER_OBLITERATE' }],
      },
    ],
  },

  SR023: {
    cardId: 'SR023',
    // Reforger: (Hand): Obliterate -> discard to hand reverted; G/R (Use): Drain 1 -> revert MP in hand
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
        label: 'G/R (Use): Drain 1 MP → Revert an MP in Hand',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        minAttachedMp: 1,
        ops: [{ op: 'DRAIN_EXACT', amount: 1, thenOps: [{ op: 'REVERT_HAND_MP' }] }],
      },
    ],
  },

  SR024: {
    cardId: 'SR024',
    // Sap Mana:
    // (Hand): Obliterate -> attach to a card on your field as MP 2 cards from opponent's discard
    // G/R (Exh): Drain 2 -> take as MP from a player's hand a card of their choosing into your hand
    abilities: [
      {
        abilityId: 'sr024-hand-sap',
        label: '(Hand): Obliterate → Attach 2 Enemy Discard as MP to Field Card',
        activationType: 'HAND',
        allowedPhases: ['G', 'R'],
        handCost: 'OBLITERATE_SELF',
        ops: [{ op: 'ATTACH_OPPONENT_DISCARD_AS_MP', count: 2 }],
      },
      {
        abilityId: 'sr024-exh-steal-mp',
        label: "G/R (Exh): Drain 2 MP → Take Card From a Player's Hand as MP",
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        minAttachedMp: 2,
        ops: [{ op: 'DRAIN_EXACT', amount: 2, thenOps: [{ op: 'STEAL_HAND_CARD_AS_MP' }] }],
      },
    ],
  },

  SR025: {
    cardId: 'SR025',
    // Overload:
    // S (Exh): Obliterate this card to draw 2 cards
    // E (Obl): Obliterate 1 from top of your deck and your discard, then return this card from oblivion to your hand
    abilities: [
      {
        abilityId: 'sr025-s-overload',
        label: 'S (Exh): Obliterate Overload → Draw 2 cards',
        activationType: 'EXH',
        allowedPhases: ['S'],
        ops: [{ op: 'OBLITERATE_SELF_AND_DRAW', count: 2 }],
      },
      {
        abilityId: 'sr025-obl-return',
        label: 'E (Obl): Obliterate Top Deck & Discard → Return Overload to Hand',
        activationType: 'OBL',
        allowedPhases: ['E'],
        preValidate: ({ state, playerId }) => {
          const p = state.players[playerId];
          if (p.deck.length < 1 || p.discard.length < 1) {
            return 'Overload E (Obl) requires at least 1 card in your Deck and 1 card in your Discard.';
          }
          return null;
        },
        ops: [{ op: 'OVERLOAD_OBL_RETURN_TO_HAND', oblivionIndex: 0 }],
      },
    ],
  },

  SR026: {
    cardId: 'SR026',
    // Void Anchor:
    // (Hand): Obliterate -> obliterate a card in any discard
    // E (Exh): Drain 2 (all discards obliterated instead until next End) OR Drain 4 (1 player's discard only)
    abilities: [
      {
        abilityId: 'sr026-hand-anchor',
        label: '(Hand): Obliterate → Obliterate a Discard card',
        activationType: 'HAND',
        allowedPhases: ['G', 'R'],
        handCost: 'OBLITERATE_SELF',
        ops: [{ op: 'OBLITERATE_ANY_DISCARD_CARD' }],
      },
      {
        abilityId: 'sr026-e-void-aura',
        label: 'E (Exh): Drain 2 (All) or Drain 4 (1 Player) → Discard→Oblivion Aura',
        activationType: 'EXH',
        allowedPhases: ['E'],
        minAttachedMp: 2,
        ops: [
          {
            op: 'CHOOSE_ONE',
            promptTitle: 'Void Anchor — Choose Discard→Oblivion Scope',
            options: [
              {
                label: 'Drain 2 MP → All Discards become Oblivion until your next End',
                ops: [
                  {
                    op: 'DRAIN_EXACT',
                    amount: 2,
                    thenOps: [{ op: 'VOID_ANCHOR_AURA', targetScope: 'ALL' }],
                  },
                ],
              },
              {
                label: "Drain 4 MP → Target 1 Player's Discard only until your next End",
                ops: [
                  {
                    op: 'DRAIN_EXACT',
                    amount: 4,
                    thenOps: [{ op: 'VOID_ANCHOR_AURA', targetScope: 'ONE_PLAYER' }],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },

  SR027: {
    cardId: 'SR027',
    // Enshroud:
    // (Hand): Obliterate self + another hand card -> prevent battle damage until next S (Re)
    // G (Exh): Drain 2 -> banish a card on field under Enshroud, replay for free at start of next End (Re)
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
      {
        abilityId: 'sr027-g-banish',
        label: 'G (Exh): Drain 2 MP → Banish Card Under Enshroud Until Next End (Re)',
        activationType: 'EXH',
        allowedPhases: ['G'],
        repliable: true,
        minAttachedMp: 2,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 2,
            thenOps: [{ op: 'BANISH_UNDER_SELF_UNTIL_END' }],
          },
        ],
      },
    ],
  },

  SR028: {
    cardId: 'SR028',
    // Reconstitute:
    // (Hand): Obliterate -> return oblivion to deck top
    // G/R (Exh): Return discard card to bottom of deck
    // E (Exh): Drain 2 -> oblivion to hand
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
        ops: [{ op: 'RETURN_DISCARD_TO_DECK_BOTTOM' }],
      },
      {
        abilityId: 'sr028-e-retrieve',
        label: 'E (Exh): Drain 2 MP → Return Oblivion card to Hand',
        activationType: 'EXH',
        allowedPhases: ['E'],
        minAttachedMp: 2,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 2,
            thenOps: [{ op: 'RETURN_OBLIVION_TO_HAND' }],
          },
        ],
      },
    ],
  },

  SR029: {
    cardId: 'SR029',
    // Mana Destruction:
    // (Play): Obliterate 1 from a player's hand a card of their choosing
    // G/R (Exh): Drain 4 -> obliterate 5 cards from the top of a player's deck
    onPlay: [{ op: 'OBLITERATE_HAND_CARD', targetPlayer: 'choose' }],
    abilities: [
      {
        abilityId: 'sr029-exh-mill5',
        label: "G/R (Exh): Drain 4 MP → Obliterate Top 5 of a Player's Deck",
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        minAttachedMp: 4,
        ops: [
          {
            op: 'DRAIN_EXACT',
            amount: 4,
            thenOps: [{ op: 'MILL_TO_OBLIVION', count: 5, targetPlayer: 'choose' }],
          },
        ],
      },
    ],
  },
};
