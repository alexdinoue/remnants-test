import { findBoardInstance, getEffectiveBoardAtk, isSlotLocked, updateBoardInstance } from '../board';
import { runEffectOps } from '../effectRunner';
import { canPayHeadlineCrowdMemberCost } from '../factions';
import { payHeadlineCrowdMemberCost } from '../targetedEffects';
import type {
  AttackStackItem,
  CardScriptDefinition,
  CustomOpHandler,
  PromptCandidate,
} from '../types';

export const ARENA_CUSTOM_OPS: Record<string, CustomOpHandler> = {
  AR004_TAG_PARTNER_SWAP: {
    run: ({ state, op, remainingOps, context, api }) => {
      const actorP = state.players[context.actor];
      const candidates: PromptCandidate[] = [];
      actorP.backSlots.forEach((slot) => {
        if (!slot) return;
        if (isSlotLocked(state, context.actor, 'back', slot.slotIndex)) return;
        if (!canPayHeadlineCrowdMemberCost(state, context.actor, slot).legal) return;
        const isCrowd = slot.card.faceState === 'CROWD_MEMBER';
        candidates.push({
          id: `board:${slot.instanceId}`,
          label: isCrowd ? `Crowd Member (${slot.card.name})` : slot.card.name,
          sublabel: `Back #${slot.slotIndex + 1} · Headline as new attacker`,
          ref: { kind: 'BOARD_CARD', instanceId: slot.instanceId },
        });
      });
      if (candidates.length === 0) return state;
      const res = api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no Back card available to Headline.',
        {
          minTargets: 0,
          maxTargets: 1,
          title: `${context.sourceCard.name} C (Auto → Use) — Tag In?`,
          description:
            'Optional: choose 1 Back card to Headline as the new attacker against the chosen target, then Sideline Tag Partner (or Skip to keep attacking with Tag Partner).',
        }
      );
      return res.state;
    },
    applyTargets: ({ state, op, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const attackItem = op.payload?.attackItem as AttackStackItem | undefined;
      if (!attackItem) return state;
      const backFound = findBoardInstance(state, ref.instanceId);
      if (!backFound || backFound.row !== 'back') return state;

      let next = state;
      if (
        backFound.instance.card.faceState === 'CROWD_MEMBER' &&
        backFound.instance.controller === context.actor
      ) {
        const paid = payHeadlineCrowdMemberCost(next, context.actor, backFound.instance, api);
        if (!paid.paid) {
          return api.pushEvent(
            next,
            context.actor,
            'ERROR',
            `Tag Partner could not Headline ${backFound.instance.card.name}: ${paid.reason ?? 'unable to pay cost'}.`
          );
        }
        next = paid.state;
      }

      // Mark Tag Partner as swapped so AR004_RESUME_ATTACK does not re-run Tag Partner's attack
      if (context.sourceInstanceId) {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, tagPartnerSwappedThisAttack: true },
        }));
      }

      // Headline chosen Back card to Front
      next = api.headlineBoardCard(next, ref.instanceId, {
        free: false,
        unexhausted: true,
        reason: `${context.sourceCard.name} Tag-In`,
      });

      // Sideline Tag Partner
      if (context.sourceInstanceId && findBoardInstance(next, context.sourceInstanceId)?.row === 'front') {
        next = api.sidelineBoardCard(next, context.sourceInstanceId, {
          actor: context.actor,
          reason: `${context.sourceCard.name} Tag-In`,
        });
      }

      // Exhaust the newly Headlined attacker (taking over the attack) and enqueue the battle
      const newAtkFound = findBoardInstance(next, ref.instanceId);
      if (newAtkFound) {
        next = updateBoardInstance(next, newAtkFound.instance.instanceId, (inst) => ({
          ...inst,
          exhausted: true,
        }));
        const swappedAttack: AttackStackItem = {
          ...attackItem,
          id: `tag-atk-${next.nextEventSeq}`,
          attackerInstanceId: newAtkFound.instance.instanceId,
          attackerName: newAtkFound.instance.card.name,
          tagSwapResolved: true,
        };
        next = {
          ...next,
          resolutionQueue: [swappedAttack, ...next.resolutionQueue],
        };
      }
      return next;
    },
  },

  AR004_RESUME_ATTACK: {
    run: ({ state, op, context }) => {
      const attackItem = op.payload?.attackItem as AttackStackItem | undefined;
      if (!attackItem) return state;
      const selfFound = context.sourceInstanceId
        ? findBoardInstance(state, context.sourceInstanceId)
        : null;
      if (selfFound?.instance.customFlags?.tagPartnerSwappedThisAttack) {
        return updateBoardInstance(state, selfFound.instance.instanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, tagPartnerSwappedThisAttack: false },
        }));
      }
      // Player skipped Tag-In: queue the original attack with tagSwapResolved=true
      const resumed: AttackStackItem = {
        ...attackItem,
        id: `resume-atk-${state.nextEventSeq}`,
        tagSwapResolved: true,
      };
      return {
        ...state,
        resolutionQueue: [resumed, ...state.resolutionQueue],
      };
    },
  },
};

/**
 * Self-contained Arena card definitions (all 29 non-textless Arena cards; AR030 Lost Crowd Member is textless).
 * Every card owns its declarative scripts AND all passive/combat/crowd hooks in one place.
 */
export const ARENA_CARDS: Record<string, CardScriptDefinition> = {
  AR001: {
    cardId: 'AR001',
    // Taunting Combatant:
    // (Auto): Gain 1 ATK for the turn when a card is Headlined. OPT
    // C (Auto): Headline 1 from your field and 1 from an opponent's field
    phaseAuto: {
      C: [
        { op: 'HEADLINE_TARGET', filter: 'OWN_BACK_CARD', free: false, minTargets: 0 },
        { op: 'HEADLINE_TARGET', filter: 'OPPONENT_BACK_CARD', free: true, minTargets: 0 },
      ],
    },
    hooks: {
      onCardHeadlined: ({ state, self, owner, api }) => {
        if (self.customFlags?.tauntingHeadlinedThisTurn) return state;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          tempAtkDeltaUntilEot: inst.tempAtkDeltaUntilEot + 1,
          customFlags: { ...inst.customFlags, tauntingHeadlinedThisTurn: true },
        }));
        next = api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Auto OPT): gained +1 ATK this turn from a card being Headlined.`
        );
        return next;
      },
    },
  },

  AR002: {
    cardId: 'AR002',
    // Showoff:
    // (Auto): If this card survives battle without destroying a card, raise its HP by 1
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
          { op: 'GAIN_ARENA_RESOURCE', kind: 'BOO', amount: 2 },
        ],
      },
    ],
    hooks: {
      onBattleComplete: ({ state, self, selfOwner, opponent, api }) => {
        const selfStillAlive = api.findBoardInstance(state, self.instanceId);
        const oppStillAlive = api.findBoardInstance(state, opponent.instanceId);
        if (!selfStillAlive || !oppStillAlive) return state;
        if (
          (selfStillAlive.instance.currentHp !== null && selfStillAlive.instance.currentHp <= 0) ||
          (oppStillAlive.instance.currentHp !== null && oppStillAlive.instance.currentHp <= 0)
        ) {
          return state;
        }
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentHp: (inst.currentHp ?? 0) + 1,
          maxHp: (inst.maxHp ?? 0) + 1,
        }));
        next = api.pushEvent(
          next,
          selfOwner,
          'EFFECT',
          `${self.card.name} (Auto): survived battle without destroying a card → +1 HP!`
        );
        return next;
      },
    },
  },

  AR003: {
    cardId: 'AR003',
    // Knockout Killjoy:
    // C (Auto): If this card attacks a card and it survives, Sideline that card
    hooks: {
      onBattleFailedToDestroyTarget: ({ state, self, attackerOwner, target, api }) => {
        if (state.phase !== 'C') return state;
        if (!api.findBoardInstance(state, target.instanceId)) return state;
        const next = api.sidelineBoardCard(state, target.instanceId, {
          actor: attackerOwner,
          reason: `${self.card.name} C (Auto) knocked out survivor`,
        });
        return api.pushEvent(
          next,
          attackerOwner,
          'EFFECT',
          `${self.card.name} C (Auto): Sidelined surviving defender ${target.card.name}!`
        );
      },
    },
  },

  AR004: {
    cardId: 'AR004',
    // Tag Partner:
    // C (Auto): When this card attacks and a target is chosen, after the Reply opportunity
    // you may [(Use): Headline 1 from your field and make it the new attacker of the chosen target, then Sideline this card]
    hooks: {
      onAfterAttackReply: ({ state, self, owner, attackItem, api }) => {
        if (state.phase !== 'C') return { state, paused: false };
        const actorP = state.players[owner];
        const hasEligibleBack = actorP.backSlots.some(
          (s) =>
            s !== null &&
            !isSlotLocked(state, owner, 'back', s.slotIndex) &&
            canPayHeadlineCrowdMemberCost(state, owner, s).legal
        );
        if (!hasEligibleBack) return { state, paused: false };
        const next = api.runEffectOps(
          state,
          [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'AR004_TAG_PARTNER_SWAP',
              payload: { attackItem },
            },
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'AR004_RESUME_ATTACK',
              payload: { attackItem },
            },
          ],
          {
            actor: owner,
            sourceCard: self.card,
            sourceInstanceId: self.instanceId,
          }
        );
        return { state: next, paused: Boolean(next.pendingPrompt) };
      },
    },
  },

  AR005: {
    cardId: 'AR005',
    // Fan Favorite:
    // (Play): Headline 1 for free
    // (Auto): When made to leave the field, you may pay 8 Cheers to replay this card for free. OPT
    onPlay: [{ op: 'HEADLINE_TARGET', filter: 'ANY_BACK_CARD', free: true, minTargets: 0 }],
    hooks: {
      onBeforeDestroy: ({ state, self, owner, bypassSave, api }) => {
        if (bypassSave) return { state, preventDestroy: false };
        if (self.customFlags?.fanFavoriteSavedThisTurn) return { state, preventDestroy: false };
        const p = state.players[owner];
        if (p.resources.arenaCheers < 8) return { state, preventDestroy: false };

        let next = {
          ...state,
          players: {
            ...state.players,
            [owner]: {
              ...p,
              resources: { ...p.resources, arenaCheers: p.resources.arenaCheers - 8 },
            },
          },
        };
        next = api.updateBoardInstance(next, self.instanceId, (inst) => ({
          ...inst,
          currentHp: inst.maxHp ?? inst.card.hp,
          exhausted: false,
          customFlags: { ...inst.customFlags, fanFavoriteSavedThisTurn: true },
        }));
        next = api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Auto OPT): paid 8 Cheers to replay itself for free!`
        );
        return { state: next, preventDestroy: true };
      },
    },
  },

  AR006: {
    cardId: 'AR006',
    // Encore Chant:
    // R (Use): Sideline 1 and Headline 1. Then, if you have exactly one Front card, unexhaust it and take another Combat phase
    abilities: [
      {
        abilityId: 'ar006-r-encore',
        label: 'R (Use): Sideline 1, Headline 1 → Solo Front Extra Combat',
        activationType: 'USE',
        allowedPhases: ['R'],
        opt: true,
        ops: [{ op: 'ENCORE_CHANT_SEQUENCE' }],
      },
    ],
  },

  AR007: {
    cardId: 'AR007',
    // Excite Crowd:
    // (Play): Gain a cheer
    // (Auto): All your newly created Boos will now become Cheers instead
    onPlay: [{ op: 'GAIN_ARENA_RESOURCE', kind: 'CHEER', amount: 1 }],
    hooks: {
      interceptArenaResourceGain: ({ state, kind, amount }) => {
        if (kind === 'BOO' && amount > 0) {
          return { state, kind: 'CHEER', amount };
        }
        return null;
      },
    },
  },

  AR008: {
    cardId: 'AR008',
    // Crowd Drawer:
    // (Auto): If this card destroys a card, draw a card, then play a card from your hand as a Crowd Member
    hooks: {
      onBattleDestroyedTarget: ({ state, self, attackerOwner, api }) => {
        let next = api.drawCards(state, attackerOwner, 1, `${self.card.name} destroyed a card`);
        if (next.players[attackerOwner].hand.length > 0 && !next.pendingPrompt) {
          next = runEffectOps(
            next,
            [{ op: 'SIDELINE_FROM_HAND', count: 1, optional: true }],
            { actor: attackerOwner, sourceCard: self.card, sourceInstanceId: self.instanceId }
          );
        }
        return next;
      },
    },
  },

  AR009: {
    cardId: 'AR009',
    // Combo Partner:
    // C (Auto): After this card attacks, temporarily give an unexhausted minion 2 ATK this Combat phase
    hooks: {
      onBattleComplete: ({ state, self, selfOwner, isAttacker }) => {
        if (!isAttacker || state.pendingPrompt) return state;
        return runEffectOps(
          state,
          [{ op: 'GRANT_COMBAT_ATK_BUFF', amount: 2, filter: 'UNEXHAUSTED_MINION' }],
          { actor: selfOwner, sourceCard: self.card, sourceInstanceId: self.instanceId }
        );
      },
    },
  },

  AR010: {
    cardId: 'AR010',
    // Rile Crowd:
    // (Play): Gain a Boo
    // (Auto): All your newly created Cheers will now become Boos instead
    onPlay: [{ op: 'GAIN_ARENA_RESOURCE', kind: 'BOO', amount: 1 }],
    hooks: {
      interceptArenaResourceGain: ({ state, kind, amount }) => {
        if (kind === 'CHEER' && amount > 0) {
          return { state, kind: 'BOO', amount };
        }
        return null;
      },
    },
  },

  AR011: {
    cardId: 'AR011',
    // Cheap Shotter:
    // C (Auto): Set the HP of any card this card attacks to 1 until the end of this Combat phase
    hooks: {
      onAttackBegins: ({ state, self, attackerOwner, target, api }) => {
        if (target.currentHp === null || target.currentHp <= 1) return state;
        const savedHp = target.currentHp;
        let next = api.updateBoardInstance(state, target.instanceId, (inst) => ({
          ...inst,
          currentHp: 1,
          customCounters: {
            ...inst.customCounters,
            cheapShotSavedHp: savedHp,
          },
        }));
        next = api.pushEvent(
          next,
          attackerOwner,
          'EFFECT',
          `${self.card.name} C (Auto): set ${target.card.name}'s HP (${savedHp} → 1) until end of Combat!`
        );
        return next;
      },
    },
  },

  AR012: {
    cardId: 'AR012',
    // Maneater:
    // (Play): Destroy 3 cards with 1 or less HP. If fails to destroy 3 minions, destroy another own minion
    onPlay: [{ op: 'MANEATER_PLAY' }],
  },

  AR013: {
    cardId: 'AR013',
    // Solo Champion:
    // (Play): Sideline all Front cards on your field
    // (Auto): New minions you play or try to Headline on your side of the field are Sidelined
    onPlay: [{ op: 'SIDELINE_ALL_OWN_FRONT', excludeSelf: true }],
    hooks: {
      onOwnerPlayedCard: ({ state, self, owner, playedInst, api }) => {
        if (
          playedInst.instanceId === self.instanceId ||
          !playedInst.card.type.toLowerCase().includes('minion')
        ) {
          return state;
        }
        return api.sidelineBoardCard(state, playedInst.instanceId, {
          reason: `${self.card.name} (Auto) solo stage`,
        });
      },
      onCardHeadlined: ({ state, self, owner, headlinedInstanceId, headlinedOwner, api }) => {
        if (headlinedOwner !== owner || headlinedInstanceId === self.instanceId) return state;
        const found = api.findBoardInstance(state, headlinedInstanceId);
        if (!found || !found.instance.card.type.toLowerCase().includes('minion')) return state;
        return api.sidelineBoardCard(state, headlinedInstanceId, {
          reason: `${self.card.name} (Auto) solo stage`,
        });
      },
    },
  },

  AR014: {
    cardId: 'AR014',
    // Noxious Grappler:
    // (Play): Sideline 1 on your field and 1 on an opposing field
    // (Auto): Cannot attack players directly unless no other cards with HP on that player's field
    // C (Exh): Headline an opponent card and then attempt to attack it
    onPlay: [
      { op: 'SIDELINE_TARGET', filter: 'OWN_OTHER_FRONT_CARD', minTargets: 0, maxTargets: 1 },
      { op: 'SIDELINE_TARGET', filter: 'ENEMY_FRONT_CARD', minTargets: 0, maxTargets: 1 },
    ],
    abilities: [
      {
        abilityId: 'ar014-c-grapple',
        label: 'C (Exh): Headline Opponent Back Card & Attack It',
        activationType: 'EXH',
        allowedPhases: ['C'],
        preValidate: ({ state, playerId }) => {
          const opp = playerId === 'P1' ? 'P2' : 'P1';
          const hasOppBack = state.players[opp].backSlots.some((s) => s !== null);
          return hasOppBack ? null : 'Opponent has no Back cards to Headline.';
        },
        ops: [
          {
            op: 'HEADLINE_TARGET',
            filter: 'OPPONENT_BACK_CARD',
            free: true,
            minTargets: 1,
            thenAttack: true,
          },
        ],
      },
    ],
    hooks: {
      blocksDirectAttackWhileDefenderHasHpCards: true,
    },
  },

  AR015: {
    cardId: 'AR015',
    // Comeback Champ:
    // (Auto): If this card would leave the field, replay it for free and exhaust it.
    // If this is the second time this effect has activated for this card, obliterate it instead
    hooks: {
      onBeforeDestroy: ({ state, self, owner, bypassSave, isObliterate, api }) => {
        if (bypassSave || isObliterate) return { state, preventDestroy: false };
        const count = self.customCounters?.comebackCount ?? 0;
        if (count === 0) {
          let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
            ...inst,
            currentHp: inst.maxHp ?? inst.card.hp,
            exhausted: true,
            customCounters: { ...inst.customCounters, comebackCount: 1 },
          }));
          next = api.pushEvent(
            next,
            owner,
            'EFFECT',
            `${self.card.name} (Auto): Comeback #1 — replayed for free and exhausted!`
          );
          return { state: next, preventDestroy: true };
        }
        // Second time: obliterate instead of normal discard!
        const found = api.findBoardInstance(state, self.instanceId);
        if (!found) return { state, preventDestroy: false };
        const p = state.players[owner];
        const nextSlots =
          found.row === 'front' ? [...p.frontSlots] : [...p.backSlots];
        nextSlots[found.slotIndex] = null;
        const trueOwner = self.card.originalOwner ?? self.owner ?? owner;
        let next = {
          ...state,
          players: {
            ...state.players,
            [owner]: {
              ...p,
              frontSlots: found.row === 'front' ? nextSlots : p.frontSlots,
              backSlots: found.row === 'back' ? nextSlots : p.backSlots,
            },
          },
        };
        const destP = next.players[trueOwner];
        next = {
          ...next,
          players: {
            ...next.players,
            [trueOwner]: {
              ...destP,
              oblivion: [{ ...self.card, isMpCard: false, originalOwner: trueOwner }, ...destP.oblivion],
            },
          },
        };
        next = api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Auto): Comeback #2 — obliterated instead of returning!`
        );
        return { state: next, preventDestroy: true };
      },
    },
  },

  AR016: {
    cardId: 'AR016',
    // Crowd-Fueled Fighter:
    // (Auto): Destroy all newly made Cheers and Boos to gain 1 ATK for each Cheer and 1 HP for each Boo destroyed this way
    hooks: {
      interceptArenaResourceGain: ({ state, self, owner, kind, amount, api }) => {
        if (amount <= 0) return null;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentAtk:
            kind === 'CHEER' ? (inst.currentAtk ?? 0) + amount : inst.currentAtk,
          currentHp: kind === 'BOO' ? (inst.currentHp ?? 0) + amount : inst.currentHp,
          maxHp: kind === 'BOO' ? (inst.maxHp ?? 0) + amount : inst.maxHp,
        }));
        next = api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Auto): absorbed ${amount} ${kind === 'CHEER' ? 'Cheer' : 'Boo'}${amount > 1 ? 's' : ''} → +${amount} ${kind === 'CHEER' ? 'ATK' : 'HP'}!`
        );
        return { state: next, kind, amount: 0 };
      },
    },
  },

  AR017: {
    cardId: 'AR017',
    // Friendly Combatant:
    // (Play): Sideline 1
    // (Auto): If this card battles another card and they both survive, both cards gain 2 HP
    onPlay: [{ op: 'SIDELINE_TARGET', filter: 'ANY_FRONT_CARD', minTargets: 0, maxTargets: 1 }],
    hooks: {
      onBattleComplete: ({ state, self, selfOwner, opponent, api }) => {
        const liveSelf = api.findBoardInstance(state, self.instanceId);
        const liveOpp = api.findBoardInstance(state, opponent.instanceId);
        if (!liveSelf || !liveOpp) {
          return state;
        }
        if (
          (liveSelf.instance.currentHp !== null && liveSelf.instance.currentHp <= 0) ||
          (liveOpp.instance.currentHp !== null && liveOpp.instance.currentHp <= 0)
        ) {
          return state;
        }
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentHp: (inst.currentHp ?? 0) + 2,
          maxHp: (inst.maxHp ?? 0) + 2,
        }));
        next = api.updateBoardInstance(next, opponent.instanceId, (inst) => ({
          ...inst,
          currentHp: (inst.currentHp ?? 0) + 2,
          maxHp: (inst.maxHp ?? 0) + 2,
        }));
        next = api.pushEvent(
          next,
          selfOwner,
          'EFFECT',
          `${self.card.name} (Auto): both ${self.card.name} and ${opponent.card.name} survived → both gained +2 HP!`
        );
        return next;
      },
    },
  },

  AR018: {
    cardId: 'AR018',
    // Tired Combatant:
    // (Play): Exhaust this card. This card can't attack the turn it's played
    // (Auto): Draw a card when this card is exhausted
    onPlay: [{ op: 'EXHAUST_SELF_AND_LOCK_ATTACK_THIS_TURN' }],
    hooks: {
      onSelfExhausted: ({ state, self, owner, api }) =>
        api.drawCards(state, owner, 1, `${self.card.name} exhausted`),
    },
  },

  AR019: {
    cardId: 'AR019',
    // Desperation Dinosaur:
    // (Auto): Immune to destroy effects
    // (Play): Destroy all cards on your field (except self, immune!)
    // C (Auto): Play Crowd Members from your discard equal to the damage this card deals
    onPlay: [{ op: 'DESTROY_ALL_OWN_BOARD', excludeSelf: true }],
    hooks: {
      immuneToDestroyEffects: true,
      onBattleDamageDealt: ({ state, self, attackerOwner, dealt }) => {
        if (dealt <= 0) return state;
        return runEffectOps(
          state,
          [{ op: 'PLAY_CROWD_MEMBERS_FROM_DISCARD', count: dealt }],
          { actor: attackerOwner, sourceCard: self.card, sourceInstanceId: self.instanceId }
        );
      },
    },
  },

  AR020: {
    cardId: 'AR020',
    // Connected Combatant:
    // (Play): Search your deck for a card with "Combatant" in their name and play them for free
    onPlay: [{ op: 'SEARCH_DECK_BY_NAME', nameSubstring: 'Combatant', playForFree: true }],
  },

  AR021: {
    cardId: 'AR021',
    // Event Organizer:
    // (Play): Search your deck for a card with "Crowd" in their name and add it to your hand
    onPlay: [{ op: 'SEARCH_DECK_BY_NAME', nameSubstring: 'Crowd', playForFree: false }],
  },

  AR022: {
    cardId: 'AR022',
    // Beverage Distributor:
    // (Play): Sideline 1, then Unexhaust 1
    // (Auto): Gain 2 Cheers when a card with "tired" in its name on your field is Sidelined or unexhausted
    // D (Exh): Move this card to your Back
    onPlay: [
      { op: 'SIDELINE_TARGET', filter: 'ANY_FRONT_CARD', minTargets: 0, maxTargets: 1 },
      { op: 'UNEXHAUST_TARGET', filter: 'OWN_BOARD_CARD' },
    ],
    abilities: [
      {
        abilityId: 'ar022-d-move-back',
        label: 'D (Exh): Move to Back row',
        activationType: 'EXH',
        allowedPhases: ['D'],
        ops: [{ op: 'MOVE_SELF_TO_BACK' }],
      },
    ],
    hooks: {
      onCardSidelined: ({ state, self, owner, sidelinedCard, sidelinedOwner, api }) => {
        if (sidelinedOwner !== owner) return state;
        if (!sidelinedCard.name.toLowerCase().includes('tired')) return state;
        return api.gainArenaResource(
          state,
          owner,
          'CHEER',
          2,
          `${self.card.name}: ${sidelinedCard.name} Sidelined`
        );
      },
      onCardUnexhausted: ({ state, self, owner, targetCard, api }) => {
        if (!targetCard.name.toLowerCase().includes('tired')) return state;
        return api.gainArenaResource(
          state,
          owner,
          'CHEER',
          2,
          `${self.card.name}: ${targetCard.name} unexhausted`
        );
      },
    },
  },

  AR023: {
    cardId: 'AR023',
    // Eager Combatant:
    // (Play): Gain 1 ATK this turn
    // (Auto): This card deals 2 additional damage to minions with more ATK than itself
    onPlay: [{ op: 'MODIFY_SELF_ATK_EOT', delta: 1 }],
    hooks: {
      getDynamicAttackDamageBonus: ({ state, self, owner, target, targetOwner }) => {
        if (!target.card.type.toLowerCase().includes('minion')) return 0;
        const myAtk = getEffectiveBoardAtk(state, owner, self) ?? 0;
        const tgtAtk = getEffectiveBoardAtk(state, targetOwner, target) ?? 0;
        return tgtAtk > myAtk ? 2 : 0;
      },
    },
  },

  AR024: {
    cardId: 'AR024',
    // Confident Combatant:
    // (Play): Lose 1 ATK and 1 HP if you haven't Sidelined or removed a card from the field this turn
    // C (Use): Allow your opponent to choose this card's target (must be legal). Gains +2 ATK if attacking a card
    onPlay: [{ op: 'CONFIDENT_PLAY_CHECK' }],
    abilities: [
      {
        abilityId: 'ar024-c-taunt-attack',
        label: 'C (Use): Let opponent pick attack target (+2 ATK vs card)',
        activationType: 'USE',
        allowedPhases: ['C'],
        opt: true,
        ops: [{ op: 'CONFIDENT_OPPONENT_TARGET_ATTACK' }],
      },
    ],
  },

  AR025: {
    cardId: 'AR025',
    // Opening Combatant:
    // (Play): Immediately attack any legal target card. If none are available, attack your controller instead
    // (Auto): If this card deals damage and you have gained no Cheers this turn, gain 1 Cheer
    onPlay: [{ op: 'OPENING_IMMEDIATE_ATTACK' }],
    hooks: {
      onBattleDamageDealt: ({ state, self, attackerOwner, dealt, api }) => {
        if (dealt <= 0 || state.players[attackerOwner].gainedCheersThisTurn) return state;
        return api.gainArenaResource(state, attackerOwner, 'CHEER', 1, `${self.card.name} first blood`);
      },
    },
  },

  AR026: {
    cardId: 'AR026',
    // Spoilsport:
    // G (Play): Skip to your Regroup phase
    // (Auto): At your opponent's Start phase, gain 1 Boo. Gain 1 more Boo at your opponent's End phase
    onPlay: [{ op: 'SKIP_TO_REGROUP' }],
    hooks: {
      onOpponentPhaseStart: ({ state, self, owner, phase, api }) => {
        if (phase === 'S' || phase === 'E') {
          return api.gainArenaResource(
            state,
            owner,
            'BOO',
            1,
            `${self.card.name} opponent ${phase} phase`
          );
        }
        return state;
      },
    },
  },

  AR027: {
    cardId: 'AR027',
    // Give Prize:
    // (Auto): Only playable on a card that destroyed another card in battle this turn
    // (Play): Permanently raise a card's ATK and HP by 3 for the duration of the game
    onPlay: [{ op: 'GRANT_PERMANENT_BUFF', atk: 3, hp: 3, filter: 'ANY_BOARD_CARD' }],
    hooks: {
      canPlayFromHand: ({ state }) => {
        const hasBattleKiller =
          state.players.P1.destroyedInBattleInstanceIdsThisTurn.length > 0 ||
          state.players.P2.destroyedInBattleInstanceIdsThisTurn.length > 0;
        if (!hasBattleKiller) {
          return 'Give Prize is only playable if a card destroyed another card in battle this turn.';
        }
        return null;
      },
    },
  },

  AR028: {
    cardId: 'AR028',
    // Send in the Clowns:
    // (Play): Play and exhaust up to 3 cards from discard into Front as 1/1 Minions Cost 0 (Cheer on leave)
    onPlay: [{ op: 'SUMMON_CLOWNS_FROM_DISCARD', maxCount: 3 }],
  },

  AR029: {
    cardId: 'AR029',
    // Halftime Show:
    // C (Re, Play): Modal choice — you pick 1, opponent picks a different 1; you get both, opponent gets theirs
    // (Auto): No battles can start while this card is active
    onPlay: [{ op: 'HALFTIME_SHOW_MODAL' }],
    hooks: {
      canPlayFromHand: ({ state }) => {
        if (state.mode === 'MATCH' && state.phase !== 'C') {
          return 'Halftime Show can only be played during Combat (C) phase.';
        }
        return null;
      },
      blocksAllBattles: true,
    },
  },
};
