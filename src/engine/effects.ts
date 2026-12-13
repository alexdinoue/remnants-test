import {
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  isBoardCardInactive,
  isBoardInstanceImmuneToCardEffects,
} from './board';
import { getEffectiveHooksForInstance } from './cards';
import { instIsBuilding, instIsMinion, instIsSpell, isSpellCard } from './factions';
import type {
  BoardCardInstance,
  EffectContext,
  EffectOp,
  MatchState,
  PlayerId,
  PromptCandidate,
  TargetFilter,
} from './types';

export {
  CARD_EFFECT_REGISTRY,
  CUSTOM_OP_REGISTRY,
  getBoardAbilitiesForCard,
  getCardHooks,
  getCardScript,
  getCustomOpHandler,
  getDiscardAbilitiesForCard,
  getEffectiveAbilitiesForInstance,
  getEffectiveHooksForInstance,
  getEffectivePhaseAutoForInstance,
  getHandAbilitiesForCard,
  getOblivionAbilitiesForCard,
  getScriptedCardCount,
} from './cards';

/**
 * Checks whether a board card is immune or protected from an incoming card effect
 * by querying each board card's self-contained protection hooks.
 */
export function isTargetProtectedFromEffect(
  state: MatchState,
  targetOwner: PlayerId,
  targetInstanceId: string,
  context: EffectContext,
  isDamageEffect: boolean
): boolean {
  let targetInst: BoardCardInstance | undefined;
  const allControlledByOwner: BoardCardInstance[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (const c of [...p.frontSlots, ...p.backSlots]) {
      if (!c) continue;
      if (c.instanceId === targetInstanceId) targetInst = c;
      if (c.controller === targetOwner) allControlledByOwner.push(c);
      for (const att of c.attachedActiveCards ?? []) {
        if (att.instanceId === targetInstanceId) targetInst = att;
        if (att.controller === targetOwner) allControlledByOwner.push(att);
      }
    }
  }
  if (!targetInst) return false;

  const isFactionRuleContext = Boolean(
    context.isFactionRule ||
      context.sourceCard.layout === 'Rules' ||
      context.sourceCard.type === 'Rules'
  );
  if (!isFactionRuleContext && isBoardInstanceImmuneToCardEffects(targetInst)) {
    return true;
  }

  const sourceIsSpell =
    context.sourceCard.type.toLowerCase().includes('spell') || isSpellCard(context.sourceCard);
  const sourceIsActivatable = Boolean(context.isActivatable);

  for (const targetHook of getEffectiveHooksForInstance(targetInst)) {
    if (
      targetHook.isImmuneToEffects &&
      targetHook.isImmuneToEffects({
        state,
        self: targetInst,
        owner: targetOwner,
        context,
        isDamageEffect,
        isSpell: sourceIsSpell,
        isActivatable: sourceIsActivatable,
        sourceContext: {
          sourceCard: context.sourceCard,
          isSpell: sourceIsSpell,
          isActivatable: sourceIsActivatable,
        },
      })
    ) {
      return true;
    }
  }

  for (const ally of allControlledByOwner) {
    for (const allyHook of getEffectiveHooksForInstance(ally)) {
      if (
        sourceIsSpell &&
        allyHook.protectsShelteredFromSpells &&
        ally.shelteredIds.includes(targetInstanceId)
      ) {
        return true;
      }

      if (
        allyHook.protectsTargetFromEffect &&
        allyHook.protectsTargetFromEffect({
          state,
          self: ally,
          targetOwner,
          targetInstanceId,
          context,
          isDamageEffect,
        })
      ) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Checks whether a Player is protected from an incoming non-damage opponent effect (e.g. Barrier).
 */
export function isPlayerProtectedFromEffect(
  state: MatchState,
  targetPlayerId: PlayerId,
  context: EffectContext,
  isDamageEffect: boolean
): boolean {
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (const ally of [...p.frontSlots, ...p.backSlots]) {
      if (!ally || ally.controller !== targetPlayerId) continue;
      for (const allyHook of getEffectiveHooksForInstance(ally)) {
        if (
          allyHook.protectsTargetFromEffect &&
          allyHook.protectsTargetFromEffect({
            state,
            self: ally,
            targetOwner: targetPlayerId,
            targetInstanceId: null,
            context,
            isDamageEffect,
          })
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

export function collectTargetCandidates(
  state: MatchState,
  filter: TargetFilter,
  context: EffectContext,
  options?: {
    maxHp?: number;
    requireDurStat?: boolean;
    requireHpStat?: boolean;
    requireAtkStat?: boolean;
    isDamageEffect?: boolean;
    bypassProtection?: boolean;
  }
): PromptCandidate[] {
  const candidates: PromptCandidate[] = [];

  // Stack targets (for Counter / Dispel during Reply Chain resolution!)
  if (filter === 'STACK_CARD_PLAY' || filter === 'STACK_SPELL_PLAY') {
    for (const item of state.resolutionQueue) {
      if (item.kind !== 'PLAY_CARD') continue;
      if (filter === 'STACK_SPELL_PLAY' && !isSpellCard(item.card)) {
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

  // Player targets (ANY_TARGET or PLAYER_ONLY)
  if (filter === 'ANY_TARGET' || filter === 'PLAYER_ONLY') {
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      if (
        !options?.bypassProtection &&
        isPlayerProtectedFromEffect(state, pid, context, Boolean(options?.isDamageEffect))
      ) {
        continue;
      }
      const p = state.players[pid];
      candidates.push({
        id: `player:${pid}`,
        label: `${p.name} (Player)`,
        sublabel: `HP ${p.life} · Hand ${p.hand.length}`,
        ref: { kind: 'PLAYER', playerId: pid },
      });
    }
    if (filter === 'PLAYER_ONLY') {
      return candidates;
    }
  }

  // Board card targets (including attachedActiveCards; ownership evaluated via inst.controller)
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (const row of ['front', 'back'] as const) {
      const slots = row === 'front' ? p.frontSlots : p.backSlots;
      for (const slotInst of slots) {
        if (!slotInst) continue;
        const allAtSlot = [slotInst, ...(slotInst.attachedActiveCards ?? [])];
        for (const inst of allAtSlot) {
          if (
            (filter === 'OTHER_BOARD_CARD' ||
              filter === 'OWN_OTHER_BOARD_CARD' ||
              filter === 'OWN_OTHER_FRONT_CARD' ||
              filter === 'OTHER_MINION' ||
              filter === 'OWN_OTHER_MINION' ||
              filter === 'OTHER_SPELL') &&
            inst.instanceId === context.sourceInstanceId
          ) {
            continue;
          }

          const controller = inst.controller;
          if (
            (filter === 'OWN_MINION' ||
              filter === 'OWN_OTHER_MINION' ||
              filter === 'OWN_BUILDING' ||
              filter === 'OWN_BOARD_CARD' ||
              filter === 'OWN_OTHER_BOARD_CARD' ||
              filter === 'OWN_FRONT_CARD' ||
              filter === 'OWN_OTHER_FRONT_CARD' ||
              filter === 'OWN_BACK_CARD') &&
            controller !== context.actor
          ) {
            continue;
          }

          if (
            (filter === 'ENEMY_FRONT_CARD' ||
              filter === 'ENEMY_MINION_OR_BUILDING' ||
              filter === 'OPPONENT_BOARD_CARD' ||
              filter === 'OPPONENT_BACK_CARD') &&
            controller === context.actor
          ) {
            continue;
          }

          const isMinion = instIsMinion(inst);
          const isSpell = instIsSpell(inst);
          const isBuilding = instIsBuilding(inst);

          if (
            (filter === 'ANY_MINION' ||
              filter === 'OTHER_MINION' ||
              filter === 'OWN_MINION' ||
              filter === 'OWN_OTHER_MINION' ||
              filter === 'FRONT_MINION' ||
              filter === 'UNEXHAUSTED_MINION') &&
            !isMinion
          ) {
            continue;
          }
          if (filter === 'UNEXHAUSTED_MINION' && inst.exhausted) {
            continue;
          }
          if (
            (filter === 'FRONT_MINION' ||
              filter === 'ENEMY_FRONT_CARD' ||
              filter === 'OWN_FRONT_CARD' ||
              filter === 'OWN_OTHER_FRONT_CARD' ||
              filter === 'ANY_FRONT_CARD' ||
              filter === 'ANY_FRONT_WITH_HP') &&
            row !== 'front'
          ) {
            continue;
          }
          if (
            (filter === 'OWN_BACK_CARD' ||
              filter === 'OPPONENT_BACK_CARD' ||
              filter === 'ANY_BACK_CARD') &&
            row !== 'back'
          ) {
            continue;
          }
          if (filter === 'ENEMY_MINION_OR_BUILDING' && !isMinion && !isBuilding) {
            continue;
          }
          if ((filter === 'ANY_SPELL' || filter === 'OTHER_SPELL') && !isSpell) {
            continue;
          }
          if ((filter === 'ANY_BUILDING' || filter === 'OWN_BUILDING') && !isBuilding) {
            continue;
          }

          const effHp = getEffectiveBoardHp(inst);
          const effAtk = getEffectiveBoardAtk(state, controller, inst);

          const isFactionRuleContext = Boolean(
            context.isFactionRule ||
              context.sourceCard.layout === 'Rules' ||
              context.sourceCard.type === 'Rules'
          );
          if (!isFactionRuleContext && isBoardInstanceImmuneToCardEffects(inst)) {
            continue;
          }

          // Facedown MP and Void cards have no active stats; unattached slot-occupying inactive
          // cards revert to their printed stats and remain targetable if their stats qualify.
          if (
            (inst.card.isMpCard || inst.card.faceState === 'VOID') &&
            (options?.requireHpStat ||
              options?.requireAtkStat ||
              options?.maxHp !== undefined ||
              options?.requireDurStat ||
              filter === 'ANY_FRONT_WITH_HP')
          ) {
            continue;
          }

          if ((options?.requireHpStat || filter === 'ANY_FRONT_WITH_HP') && effHp === null) {
            continue;
          }
          if (options?.requireAtkStat && effAtk === null) {
            continue;
          }
          if (options?.maxHp !== undefined) {
            if (effHp === null || effHp > options.maxHp) continue;
          }
          if (options?.requireDurStat && inst.currentDur === null) {
            continue;
          }
          if (
            !options?.bypassProtection &&
            isTargetProtectedFromEffect(
              state,
              controller,
              inst.instanceId,
              context,
              Boolean(options?.isDamageEffect)
            )
          ) {
            continue;
          }

          candidates.push({
            id: `board:${inst.instanceId}`,
            label: `${inst.card.name} (${pid} ${row === 'front' ? 'Front' : 'Back'} #${inst.slotIndex + 1}${inst.instanceId !== slotInst.instanceId ? ' [Att]' : ''})`,
            sublabel:
              effHp !== null
                ? `${effAtk ?? '—'}/${effHp} HP${inst.currentDur !== null ? ` · DUR ${inst.currentDur}` : ''}${inst.exhausted ? ' · Exh' : ''}`
                : `${inst.card.type}${inst.currentDur !== null ? ` · DUR ${inst.currentDur}` : ''}${inst.exhausted ? ' · Exh' : ''}`,
            ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
          });
        }
      }
    }
  }

  return candidates;
}

export function describeEffectOp(op: EffectOp, sourceName: string): { title: string; description: string } {
  switch (op.op) {
    case 'DEAL_DAMAGE': {
      const isOptional = op.minTargets === 0;
      return {
        title: `${sourceName} — ${isOptional ? 'Optional ' : ''}Damage Target (${op.amount} DMG)`,
        description: `Deal ${op.amount} damage to ${
          op.maxTargets && op.maxTargets > 1
            ? `up to ${op.maxTargets} targets`
            : isOptional
              ? '1 target (or Skip to stop)'
              : '1 target'
        }.`,
      };
    }
    case 'EXHAUST_TARGET':
      return {
        title: `${sourceName} — Exhaust Target`,
        description: `Choose ${op.maxTargets && op.maxTargets > 1 ? `up to ${op.maxTargets} targets` : 'a target'} to exhaust${op.lockWhileActive ? ' and lock' : ''}.`,
      };
    case 'UNEXHAUST_TARGET':
      return {
        title: `${sourceName} — Unexhaust Target`,
        description: 'Choose a card to unexhaust.',
      };
    case 'HEAL_TARGET_FULL':
      return {
        title: `${sourceName} — Heal Target`,
        description: op.amount
          ? `Choose a card to heal up to ${op.amount} missing HP.`
          : 'Choose a building to heal to full HP.',
      };
    case 'GAIN_TARGET_HP':
      return {
        title: `${sourceName} — Raise HP`,
        description: `Choose a target to gain +${op.amount} HP.`,
      };
    case 'MODIFY_DUR':
      return {
        title: `${sourceName} — Modify DUR`,
        description: `Choose a card to ${op.delta >= 0 ? `add +${op.delta}` : `reduce by ${Math.abs(op.delta)}`} DUR.`,
      };
    case 'MODIFY_TARGET_ATK':
      return {
        title: `${sourceName} — Modify ATK`,
        description: `Choose ${op.maxTargets && op.maxTargets > 1 ? `up to ${op.maxTargets} minions` : 'a target'} to change ATK by ${op.delta}${op.minTargets === 0 ? ' (or Skip)' : ''}.`,
      };
    case 'DESTROY_TARGET': {
      const isOptional = op.minTargets === 0;
      return {
        title: `${sourceName} — ${isOptional ? 'Optional ' : ''}Destroy Target`,
        description: `${isOptional ? 'You may choose' : 'Choose'} ${
          op.maxTargets && op.maxTargets > 1
            ? `up to ${op.maxTargets} cards`
            : op.filter === 'OTHER_SPELL'
              ? 'a different Spell card'
              : 'a card'
        }${op.maxHp !== undefined ? ` with ${op.maxHp} or less HP` : ''} to destroy${isOptional ? ' (or Skip)' : ''}.`,
      };
    }
    case 'OBLITERATE_TARGET':
      return {
        title: `${sourceName} — Obliterate Target`,
        description: 'Choose an enemy minion or building to obliterate.',
      };
    case 'CANCEL_STACK_PLAY':
      return {
        title: `${sourceName} — Cancel Card Being Played`,
        description: op.spellsOnly
          ? 'Choose a Spell on the Reply Chain to destroy before it resolves.'
          : 'Choose a card on the Reply Chain to destroy before it resolves.',
      };
    case 'SEARCH_DECK_TO_HAND':
      return {
        title: `${sourceName} — Search Deck`,
        description: `Choose a ${op.typeKeyword} card from your deck to add to your hand.`,
      };
    case 'SHELTER_TARGETS':
      return {
        title: `${sourceName} — Choose Shelter Targets`,
        description: `Select up to ${op.maxTargets} of your minions to Shelter (protected from battle).`,
      };
    case 'LINK_PROTECT_TARGET':
      return {
        title: `${sourceName} — Choose Barrier Target`,
        description: 'Choose a card or player to protect (damage redirects to Barrier; immune to opponent non-damage effects).',
      };
    case 'CHARGER_PLAY_ATTACK':
      return {
        title: `${sourceName} — (Play) Charge Attack`,
        description: `Choose an enemy Front card to attack immediately with +${op.bonusDamage} bonus damage.`,
      };
    case 'FIRESTORM_BARRAGE':
      return {
        title: `${sourceName} — Firestorm Barrage`,
        description: 'Choose up to 3 cards to deal 3, 2, then 1 damage in order.',
      };
    case 'GRANT_PAY':
      return {
        title: `${sourceName} — Pay ${op.amount}`,
        description: `Reduce the cost of your next eligible card by ${op.amount}.`,
      };
    case 'GAIN_PLAYER_HP':
      return {
        title: `${sourceName} — Gain HP`,
        description: `Raise HP by +${op.amount}.`,
      };
    case 'DRAW_CARDS':
      return {
        title: `${sourceName} — Draw`,
        description: `Draw ${op.count} card${op.count === 1 ? '' : 's'}.`,
      };
    case 'DRAIN_EXACT':
      return {
        title: `${sourceName} — Drain ${op.amount}`,
        description: `Drain ${op.amount} attached MP.`,
      };
    case 'DRAIN_UP_TO':
      return {
        title: `${sourceName} — Choose Drain Amount`,
        description: `Drain 1 to ${op.maxDrain} attached MP.`,
      };
    case 'REPLAY_OWN_BOARD_CARD':
      return {
        title: `${sourceName} — Replay Own Card`,
        description: 'Choose a card you control to replay for free.',
      };
    case 'REVERT_HAND_MP':
      return {
        title: `${sourceName} — Revert MP`,
        description: 'Choose an MP card in your hand to revert back into its original card.',
      };
    case 'RECOVER_DISCARD_REVERT_TO_HAND':
      return {
        title: `${sourceName} — Recover & Revert`,
        description: 'Choose a card in your discard to return to your hand reverted.',
      };
    case 'ATTACH_OPPONENT_DISCARD_AS_MP':
      return {
        title: `${sourceName} — Sap Mana`,
        description: `Attach up to ${op.count} cards from your opponent's discard as MP to one of your board cards.`,
      };
    case 'OBLITERATE_ANY_DISCARD_CARD':
      return {
        title: `${sourceName} — Void Anchor`,
        description: 'Choose a card in any discard pile to obliterate.',
      };
    case 'RETURN_OBLIVION_TO_DECK_TOP':
      return {
        title: `${sourceName} — Reconstitute (Hand)`,
        description: 'Choose a card in your Oblivion to return to the top of your deck.',
      };
    case 'RETURN_OBLIVION_TO_HAND':
      return {
        title: `${sourceName} — Reconstitute (E Exh)`,
        description: 'Choose a card in your Oblivion to return to your hand.',
      };
    case 'RETURN_DISCARD_TO_DECK_BOTTOM':
      return {
        title: `${sourceName} — Reconstitute (G/R Exh)`,
        description: 'Choose a card in your discard to place on the bottom of your deck.',
      };
    case 'MILL_TO_OBLIVION':
      return {
        title: `${sourceName} — Mana Destruction`,
        description: `Choose a player to obliterate the top ${op.count} cards of their deck.`,
      };
    case 'OBLITERATE_HAND_CARD':
      return {
        title: `${sourceName} — Obliterate Hand Card`,
        description: 'Choose a card in hand to obliterate.',
      };
    case 'CONVERT_SELF_TO_MP':
      return {
        title: `${sourceName} — Turn into Hand MP`,
        description: `Turn ${sourceName} into a facedown MP card in your hand.`,
      };
    case 'REPLAY_TARGET_BOARD_CARD':
      return {
        title: `${sourceName} — Replay Target Card`,
        description: 'Choose a card on the field to replay for free.',
      };
    case 'ATTACH_OWN_BOARD_CARDS_TO_SELF':
      return {
        title: `${sourceName} — Attach Field Cards`,
        description: `Choose up to ${op.maxTargets} other cards on your field to attach to ${sourceName}.`,
      };
    case 'MIMIC_CHOOSE_FRONT_CARD':
      return {
        title: `${sourceName} — Choose Front Card to Copy`,
        description: 'Choose a card with HP in any Front row to copy (requires X-1 Hand MP).',
      };
    case 'LOCKDOWN_MARK_SLOT':
      return {
        title: `${sourceName} — Lock Board Slot`,
        description: 'Choose any board slot to lock until the start of your next turn.',
      };
    case 'RECKLESS_CASTER_OBLITERATE':
      return {
        title: `${sourceName} — Obliterate by Average Cost`,
        description: 'Choose X MP from your hand or discard to obliterate a field card with Average Cost <= X-1.',
      };
    case 'STEAL_HAND_CARD_AS_MP':
      return {
        title: `${sourceName} — Sap Mana`,
        description: 'Choose a player to take a card of their choosing from their hand into your hand as MP.',
      };
    case 'VOID_ANCHOR_AURA':
      return {
        title: `${sourceName} — Void Anchor`,
        description:
          op.targetScope === 'ALL'
            ? 'Until your next End phase, cards entering any discard are obliterated instead.'
            : 'Choose which player’s discard will obliterate incoming cards until your next End phase.',
      };
    case 'BANISH_UNDER_SELF_UNTIL_END':
      return {
        title: `${sourceName} — Banish Card`,
        description: 'Choose a card on the field to banish under this card until the start of the next End phase.',
      };
    case 'MANA_LEECH_ATTACH_STOLEN':
      return {
        title: `${sourceName} — Attach Stolen MP`,
        description: `Choose a card on your field to attach ${op.stolenCards.map((c) => c.name).join(', ')} (as MP) to.`,
      };
    case 'RESOLVE_ZERO_DUR_ENTRY':
      return {
        title: `${sourceName} — 0-DUR Chronites Order`,
        description: 'Resolve selected 0-DUR Chronites Age/Revert flip.',
      };
    case 'GS_REANIMATORS_DISCARD_HAND':
      return {
        title: 'Reanimators [L2] GS (Auto) — Discard 1',
        description: 'Choose 1 card from your hand to discard at Game Start.',
      };
    case 'FACTION_CUSTOM':
      return {
        title: op.label ? `${sourceName} — ${op.label}` : sourceName,
        description: op.label ?? 'Resolve faction card effect.',
      };
    case 'SIDELINE_FROM_HAND':
      return {
        title: `${sourceName} — Sideline from Hand`,
        description: `Choose ${op.count} card(s) from your hand to Sideline as a Crowd Member.`,
      };
    case 'SIDELINE_TARGET':
      return {
        title: `${sourceName} — Sideline Target`,
        description: 'Choose a card on the field to Sideline to Back.',
      };
    case 'HEADLINE_TARGET':
      return {
        title: `${sourceName} — Headline Target`,
        description: 'Choose a Back card to Headline to Front.',
      };
    case 'FACTION_CUSTOM':
      return {
        title: op.label ? `${sourceName} — ${op.label}` : sourceName,
        description: op.label ? op.label : 'Resolve card effect.',
      };
    default:
      return {
        title: sourceName,
        description: 'Resolve card effect.',
      };
  }
}
