import {
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  isBoardCardInactive,
  isSlotLocked,
  markPlayerDefeated,
  orphanCardsForPlayer,
  otherPlayer,
  pushEvent,
  removeFromShelterLists,
  revertCardToOriginalFace,
  sendCardToDiscard,
} from '../board';
import { buildHandCostCandidates } from '../costs';
import { getEffectiveHooksForInstance } from './index';
import { destroyBoardCardByInstanceId, obliterateBoardCardByInstanceId, releaseBanishedUnder } from '../damage';
import { shuffleCards } from '../decks';
import { isTargetProtectedFromEffect } from '../effects';
import {
  computeCardAverageCost,
  getEffectivePlayCost,
  instIsBuilding,
  instIsMinion,
  instIsSpell,
  isBuildingCard,
  isMinionCard,
  isSpellCard,
  validateLoyalty,
} from '../factions';
import {
  applyLivingOnNonDrawHandEntry,
  buryBoardInstance,
  buryCard,
  buryDeckTop,
  buryFromHand,
  canReanimateCard,
  collectReanimateCandidates,
  completeReanimateCostContinuation,
  reanimateCardFromDiscard,
  returnFromDiscard,
  returnFromOblivion,
} from '../reanimators';
import type {
  BoardCardInstance,
  CardDefinition,
  CardScriptDefinition,
  CustomOpHandler,
  EffectContext,
  EffectOp,
  MatchState,
  PlayerId,
  PromptCandidate,
  StackItem,
} from '../types';

function collectUnlockedBoardCards(
  state: MatchState,
  predicate: (inst: BoardCardInstance, boardOwner: PlayerId) => boolean,
  context?: EffectContext
): PromptCandidate[] {
  const candidates: PromptCandidate[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (const row of ['front', 'back'] as const) {
      const slots = row === 'front' ? p.frontSlots : p.backSlots;
      for (const slotInst of slots) {
        if (!slotInst) continue;
        for (const inst of [slotInst, ...(slotInst.attachedActiveCards ?? [])]) {
          if (isSlotLocked(state, pid, row, slotInst.slotIndex)) continue;
          if (!predicate(inst, pid)) continue;
          if (
            context &&
            isTargetProtectedFromEffect(state, inst.controller, inst.instanceId, context, false)
          ) {
            continue;
          }
          const effHp = getEffectiveBoardHp(inst);
          const effAtk = getEffectiveBoardAtk(state, inst.controller, inst);
          candidates.push({
            id: `board:${inst.instanceId}`,
            label: `${inst.card.name} (${pid} ${row === 'front' ? 'Front' : 'Back'} #${slotInst.slotIndex + 1})`,
            sublabel:
              effHp !== null
                ? `${effAtk ?? '—'}/${effHp} HP${inst.currentDur !== null ? ` · DUR ${inst.currentDur}` : ''}`
                : `${inst.card.type}${inst.currentDur !== null ? ` · DUR ${inst.currentDur}` : ''}`,
            ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
          });
        }
      }
    }
  }
  return candidates;
}

function collectDiscardCandidates(
  state: MatchState,
  owner: PlayerId,
  predicate: (card: CardDefinition, index: number) => boolean
): PromptCandidate[] {
  const p = state.players[owner];
  const candidates: PromptCandidate[] = [];
  p.discard.forEach((card, index) => {
    if (!predicate(card, index)) return;
    const stats =
      card.atk !== null || card.hp !== null ? ` · ${card.atk ?? '—'}/${card.hp ?? '—'}` : '';
    candidates.push({
      id: `disc:${owner}:${index}`,
      label: card.isMpCard ? `MP (${card.name})` : card.name,
      sublabel: `${card.type} · Cost ${card.cost || '0'}${stats}`,
      ref: { kind: 'DISCARD_INDEX', owner, index },
    });
  });
  return candidates;
}

function pushToResolutionQueue(
  state: MatchState,
  actor: PlayerId,
  sourceCard: CardDefinition,
  sourceInstanceId: string | null,
  label: string,
  ops: EffectOp[],
  front = false
): MatchState {
  const item: StackItem = {
    kind: 'ACTIVATE_CARD_EFFECT',
    id: `ra-q-${state.nextEventSeq}`,
    actor,
    sourceCard,
    sourceInstanceId,
    abilityId: `ra-queued-${state.nextEventSeq}`,
    label,
    spd: 0,
    ops,
    isOuterContinuation: front,
  };
  return {
    ...state,
    nextEventSeq: state.nextEventSeq + 1,
    resolutionQueue: front ? [item, ...state.resolutionQueue] : [...state.resolutionQueue, item],
  };
}

export const REANIMATORS_CUSTOM_OPS: Record<string, CustomOpHandler> = {
  RA_COMPLETE_REANIMATE_COST: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates, cardCatalog, api }) =>
      completeReanimateCostContinuation(state, continuation, selectedIds, candidates, cardCatalog, api),
  },

  RA_BURY_SPELL_MAX_DUR_1: {
    run: ({ state, op, remainingOps, context, api }) => {
      const candidates = collectUnlockedBoardCards(
        state,
        (inst) => instIsSpell(inst) && inst.currentDur !== null && inst.currentDur <= 1,
        context
      );
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no spell with 1 or less DUR available to Bury.',
        {
          minTargets: 1,
          maxTargets: 1,
          title: `${context.sourceCard.name} — Bury Spell (<= 1 DUR)`,
          description: 'Choose a spell with 1 or less DUR to Bury.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      return buryBoardInstance(state, context.actor, ref.instanceId, api, context.sourceInstanceId).state;
    },
  },

  RA_HAUNT_E_USE: {
    run: ({ state, remainingOps, context }) => {
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} — E (Use)`,
          description: 'Choose whether to Bury Magic-Hungry Haunt to Bury a spell, or Obliterate it to Obliterate a spell.',
          options: [
            {
              label: 'Bury Magic-Hungry Haunt → Bury a Spell',
              ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_HAUNT_EXEC', payload: { mode: 'BURY' } }],
            },
            {
              label: 'Obliterate Magic-Hungry Haunt → Obliterate a Spell',
              ops: [
                { op: 'FACTION_CUSTOM', handlerId: 'RA_HAUNT_EXEC', payload: { mode: 'OBLITERATE' } },
              ],
            },
          ],
          remainingOps,
          context,
        },
      };
    },
  },

  RA_HAUNT_EXEC: {
    run: ({ state, op, remainingOps, context, api }) => {
      const mode = op.payload?.mode === 'OBLITERATE' ? 'OBLITERATE' : 'BURY';
      let next = state;
      if (context.sourceInstanceId) {
        const found = api.findBoardInstance(next, context.sourceInstanceId);
        if (found) {
          if (mode === 'BURY') {
            const res = buryBoardInstance(next, context.actor, context.sourceInstanceId, api);
            if (!res.buried) return res.state;
            next = res.state;
          } else {
            next = api.obliterateBoardCard(
              next,
              found.playerId,
              found.row,
              found.slotIndex,
              context.actor,
              `${context.sourceCard.name} E (Use)`,
              { fromCardOrFactionEffect: true }
            );
            if (api.findBoardInstance(next, context.sourceInstanceId)) {
              return next;
            }
          }
        }
      }
      const candidates = collectUnlockedBoardCards(next, (inst) => instIsSpell(inst), context);
      return api.promptZoneSelection(
        next,
        op,
        remainingOps,
        context,
        candidates,
        `no spell available to ${mode === 'BURY' ? 'Bury' : 'Obliterate'}.`,
        {
          minTargets: 1,
          maxTargets: 1,
          title: `${context.sourceCard.name} — ${mode === 'BURY' ? 'Bury' : 'Obliterate'} a Spell`,
          description: `Choose a Spell on the field to ${mode === 'BURY' ? 'Bury' : 'Obliterate'}.`,
        }
      ).state;
    },
    applyTargets: ({ state, op, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const mode = op.payload?.mode === 'OBLITERATE' ? 'OBLITERATE' : 'BURY';
      if (mode === 'BURY') {
        return buryBoardInstance(state, context.actor, ref.instanceId, api).state;
      }
      return obliterateBoardCardByInstanceId(
        state,
        ref.instanceId,
        context.actor,
        `${context.sourceCard.name} E (Use)`,
        { fromCardOrFactionEffect: true }
      );
    },
  },

  RA_ANIMATOR_PLAY: {
    run: ({ state, remainingOps, context }) => {
      const actor = state.players[context.actor];
      if (actor.hand.length < 2) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} (Play): fewer than 2 cards in hand — skipped optional Bury.`
        );
      }
      const hasOneHp = actor.discard.some(
        (c) => !c.isMpCard && c.hp === 1 && canReanimateCard(state, context.actor, c, { free: true }).legal
      );
      if (!hasOneHp) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} (Play): no eligible 1-HP cards in Discard — skipped.`
        );
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} — Optional (Play) Effect`,
          description: 'You may Bury 2 cards from your hand to Reanimate up to 3 cards with 1 HP for free.',
          options: [
            {
              label: 'Bury 2 from hand → Reanimate up to 3 (1 HP) free',
              ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_ANIMATOR_BURY_2' }],
            },
            {
              label: 'Skip',
              ops: [],
            },
          ],
          remainingOps,
          context,
        },
      };
    },
  },

  RA_ANIMATOR_BURY_2: {
    run: ({ state, remainingOps, context, cardCatalog, api }) => {
      const actor = state.players[context.actor];
      if (actor.hand.length < 2) return state;
      if (actor.hand.length === 2) {
        let next = buryFromHand(state, context.actor, [0, 1], api);
        return api.runEffectOps(
          next,
          [{ op: 'FACTION_CUSTOM', handlerId: 'RA_ANIMATOR_REANIMATE_UP_TO_3' }, ...remainingOps],
          context,
          cardCatalog
        );
      }
      const indices = actor.hand.map((_, i) => i);
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: context.actor,
          title: `${context.sourceCard.name} — Bury 2 from Hand`,
          description: 'Choose 2 cards from your hand to Bury.',
          minTargets: 2,
          maxTargets: 2,
          candidates: buildHandCostCandidates(actor, indices, 'cost-hand'),
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'RA_ANIMATOR_BURY_2',
            sourceInstanceId: context.sourceInstanceId,
            payload: { remainingOps },
            context,
          },
        },
      };
    },
    completeCost: ({ state, continuation, selectedIds, candidates, cardCatalog, api }) => {
      const candMap = new Map(candidates.map((c) => [c.id, c]));
      const indices = selectedIds
        .map((id) => candMap.get(id))
        .filter((c): c is PromptCandidate => Boolean(c && c.ref.kind === 'HAND_INDEX'))
        .map((c) => (c.ref as { kind: 'HAND_INDEX'; index: number }).index);
      const next = buryFromHand(state, continuation.context.actor, indices, api);
      const remOps = ((continuation.payload?.remainingOps as EffectOp[]) ?? []);
      return api.runEffectOps(
        next,
        [{ op: 'FACTION_CUSTOM', handlerId: 'RA_ANIMATOR_REANIMATE_UP_TO_3' }, ...remOps],
        continuation.context,
        cardCatalog
      );
    },
  },

  RA_ANIMATOR_REANIMATE_UP_TO_3: {
    run: ({ state, op, remainingOps, context, api }) => {
      const candidates = collectReanimateCandidates(
        state,
        context.actor,
        context.actor,
        (c) => !c.isMpCard && c.hp === 1,
        { free: true }
      );
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no eligible 1-HP cards in Discard to Reanimate.',
        {
          minTargets: 0,
          maxTargets: Math.min(3, candidates.length),
          title: `${context.sourceCard.name} — Reanimate up to 3 (1 HP) Free`,
          description: 'Choose up to 3 cards with 1 HP from your Discard to Reanimate for free.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, cardCatalog, api }) => {
      const discIndices = refs
        .filter((r): r is { kind: 'DISCARD_INDEX'; owner: PlayerId; index: number } => r.kind === 'DISCARD_INDEX')
        .map((r) => r.index);
      if (discIndices.length === 0) return state;

      const actorP = state.players[context.actor];
      const chosenIds = discIndices
        .map((idx) => actorP.discard[idx]?.id)
        .filter((id): id is string => Boolean(id));
      if (chosenIds.length === 0) return state;

      const [firstId, ...restIds] = chosenIds;
      let next = state;
      if (restIds.length > 0) {
        const queuedOps: EffectOp[] = restIds.map((cardId) => ({
          op: 'FACTION_CUSTOM',
          handlerId: 'RA_REANIMATE_FREE_BY_ID',
          payload: { cardId },
        }));
        next = pushToResolutionQueue(
          next,
          context.actor,
          context.sourceCard,
          context.sourceInstanceId,
          `${context.sourceCard.name} (Reanimate batch)`,
          queuedOps,
          true
        );
      }

      const firstIdx = next.players[context.actor].discard.findIndex(
        (c) => !c.isMpCard && c.id === firstId
      );
      if (firstIdx !== -1) {
        next = reanimateCardFromDiscard(
          next,
          context.actor,
          context.actor,
          firstIdx,
          { free: true, context },
          cardCatalog,
          api
        );
      }
      return next;
    },
  },

  RA_REANIMATE_FREE_BY_ID: {
    run: ({ state, op, context, cardCatalog, api }) => {
      const cardId = String(op.payload?.cardId ?? '');
      const idx = state.players[context.actor].discard.findIndex(
        (c) => !c.isMpCard && c.id === cardId
      );
      if (idx === -1) return state;
      return reanimateCardFromDiscard(
        state,
        context.actor,
        context.actor,
        idx,
        { free: true, context },
        cardCatalog,
        api
      );
    },
  },

  RA_ANIMATOR_R_USE: {
    run: ({ state, op, remainingOps, context, api }) => {
      const candidates = collectUnlockedBoardCards(
        state,
        (inst) => inst.controller === context.actor && inst.instanceId !== context.sourceInstanceId
      );
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'fewer than 2 other cards on your field to return.',
        {
          minTargets: 2,
          maxTargets: 2,
          title: `${context.sourceCard.name} — Return 2 Other Field Cards to Hand`,
          description: 'Choose 2 other cards on your field to return to your hand, then Reanimate a card with HP <= sum of their HP.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, cardCatalog, api }) => {
      let next = state;
      let sumHp = 0;
      const actor = context.actor;

      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = api.findBoardInstance(next, ref.instanceId);
        if (!found) continue;
        const inst = found.instance;
        const hpVal = getEffectiveBoardHp(inst);
        sumHp += hpVal !== null ? Math.max(0, hpVal) : 0;

        const fieldOwner = found.playerId;
        const fp = next.players[fieldOwner];
        const nextSlots = found.row === 'front' ? [...fp.frontSlots] : [...fp.backSlots];
        const slotInst = nextSlots[found.slotIndex];
        if (slotInst && slotInst.instanceId === inst.instanceId) {
          nextSlots[found.slotIndex] = null;
          next = {
            ...next,
            players: {
              ...next.players,
              [fieldOwner]: {
                ...fp,
                frontSlots: found.row === 'front' ? nextSlots : fp.frontSlots,
                backSlots: found.row === 'back' ? nextSlots : fp.backSlots,
              },
            },
          };
          next = removeFromShelterLists(next, fieldOwner, inst.instanceId);
          if (inst.attachedMp.length > 0) {
            next = orphanCardsForPlayer(next, inst.controller, inst.attachedMp, {
              forceMp: true,
              reason: `${inst.card.name} returned to hand`,
            });
          }
          if ((inst.absorbedCards ?? []).length > 0) {
            for (const abs of inst.absorbedCards) {
              next = orphanCardsForPlayer(next, abs.originalOwner, [abs.card], {
                reason: `${inst.card.name} returned to hand`,
              });
            }
          }
          next = releaseBanishedUnder(next, inst, `${inst.card.name} returned to hand`);
        }
        const trueOwner = inst.owner ?? inst.card.originalOwner ?? actor;
        const reverted = revertCardToOriginalFace({ ...inst.card, originalOwner: trueOwner });
        const ownerState = next.players[trueOwner];
        const withLiving = applyLivingOnNonDrawHandEntry(reverted, ownerState);
        next = {
          ...next,
          players: {
            ...next.players,
            [trueOwner]: {
              ...ownerState,
              hand: [...ownerState.hand, withLiving],
            },
          },
        };
      }

      next = pushEvent(
        next,
        actor,
        'EFFECT',
        `${context.sourceCard.name}: returned 2 field cards to hand (total HP ${sumHp}).`
      );

      const reanimateOp: EffectOp = {
        op: 'FACTION_CUSTOM',
        handlerId: 'RA_REANIMATE_FILTER',
        label: `Reanimate card with <= ${sumHp} HP`,
        payload: { filter: 'ANY', maxHp: sumHp },
      };
      return api.runEffectOps(next, [reanimateOp], context, cardCatalog);
    },
  },

  RA_REANIMATE_FILTER: {
    run: ({ state, op, remainingOps, context, cardCatalog, api }) => {
      const payload = (op.payload ?? {}) as {
        filter?: 'MINION' | 'BUILDING' | 'ANY';
        maxAtk?: number;
        maxHp?: number;
        exactHp?: number;
        maxSumAtkHp?: number;
        free?: boolean;
        fromOpponentDiscard?: boolean;
        optional?: boolean;
      };
      const discardOwner = payload.fromOpponentDiscard ? otherPlayer(context.actor) : context.actor;
      const predicate = (c: CardDefinition): boolean => {
        if (c.isMpCard) return false;
        if (payload.filter === 'MINION' && !isMinionCard(c)) return false;
        if (payload.filter === 'BUILDING' && !isBuildingCard(c)) return false;
        if (payload.maxAtk !== undefined && (c.atk === null || c.atk > payload.maxAtk)) return false;
        if (payload.maxHp !== undefined && (c.hp === null || c.hp > payload.maxHp)) return false;
        if (payload.exactHp !== undefined && c.hp !== payload.exactHp) return false;
        if (payload.maxSumAtkHp !== undefined) {
          if (c.hp === null) return false;
          if ((c.atk ?? 0) + c.hp > payload.maxSumAtkHp) return false;
        }
        return true;
      };
      const candidates = collectReanimateCandidates(state, context.actor, discardOwner, predicate, {
        free: Boolean(payload.free),
        fromOpponentDiscard: Boolean(payload.fromOpponentDiscard),
      });
      if (candidates.length === 1 && !payload.optional) {
        const onlyRef = candidates[0].ref;
        if (onlyRef.kind === 'DISCARD_INDEX') {
          return reanimateCardFromDiscard(
            state,
            context.actor,
            onlyRef.owner,
            onlyRef.index,
            {
              free: Boolean(payload.free),
              fromOpponentDiscard: Boolean(payload.fromOpponentDiscard),
              remainingOps,
              context,
              callerHandlesSyncRemainingOps: true,
            },
            cardCatalog,
            api
          );
        }
      }
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no eligible card in Discard to Reanimate.',
        {
          minTargets: payload.optional ? 0 : 1,
          maxTargets: 1,
          title: op.label ? `${context.sourceCard.name} — ${op.label}` : `${context.sourceCard.name} — Reanimate`,
          description: `Choose a card in ${payload.fromOpponentDiscard ? "opponent's " : ''}Discard to Reanimate.`,
        }
      ).state;
    },
    applyTargets: ({ state, op, refs, context, cardCatalog, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DISCARD_INDEX') return state;
      const payload = (op.payload ?? {}) as { free?: boolean; fromOpponentDiscard?: boolean };
      return reanimateCardFromDiscard(
        state,
        context.actor,
        ref.owner,
        ref.index,
        {
          free: Boolean(payload.free),
          fromOpponentDiscard: Boolean(payload.fromOpponentDiscard),
          context,
        },
        cardCatalog,
        api
      );
    },
  },

  RA_RETURN_DISCARD_TO_DECK: {
    run: ({ state, op, remainingOps, context, api }) => {
      const payload = (op.payload ?? {}) as {
        count?: number;
        filter?: 'MINION' | 'BUILDING' | 'HP_1_OR_2' | 'ANY';
        fromOblivion?: boolean;
        destination?: 'DECK_TOP' | 'HAND';
        burySelfAfter?: boolean;
      };
      const count = payload.count ?? 1;
      const dest = payload.destination ?? 'DECK_TOP';
      const actor = state.players[context.actor];
      const matchesFilter = (c: CardDefinition) => {
        if (c.isMpCard) return false;
        if (payload.filter === 'MINION') return isMinionCard(c);
        if (payload.filter === 'BUILDING') return isBuildingCard(c);
        if (payload.filter === 'HP_1_OR_2') return c.hp === 1 || c.hp === 2;
        return true;
      };

      const candidates: PromptCandidate[] = payload.fromOblivion
        ? actor.oblivion
            .map((c, idx) => ({ c, idx }))
            .filter(({ c }) => matchesFilter(c))
            .map(({ c, idx }) => ({
              id: `obl:${context.actor}:${idx}`,
              label: c.name,
              sublabel: `${c.type} · Oblivion`,
              ref: { kind: 'OBLIVION_INDEX' as const, owner: context.actor, index: idx },
            }))
        : collectDiscardCandidates(state, context.actor, (c) => matchesFilter(c));

      const actualCount = Math.min(count, candidates.length);
      if (actualCount === 0) {
        let next = pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: no matching cards to Return.`
        );
        if (payload.burySelfAfter && context.sourceInstanceId) {
          next = buryBoardInstance(next, context.actor, context.sourceInstanceId, api).state;
        }
        return next;
      }

      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no matching cards to Return.',
        {
          minTargets: actualCount,
          maxTargets: actualCount,
          title: `${context.sourceCard.name} — Return ${actualCount} to ${dest === 'HAND' ? 'Hand' : 'Deck Top'}`,
          description: `Select ${actualCount} card(s) to Return to ${dest === 'HAND' ? 'your hand' : 'the top of your deck'}.`,
        }
      ).state;
    },
    applyTargets: ({ state, op, refs, context, api }) => {
      const payload = (op.payload ?? {}) as {
        fromOblivion?: boolean;
        destination?: 'DECK_TOP' | 'HAND';
        burySelfAfter?: boolean;
      };
      const dest = payload.destination ?? 'DECK_TOP';
      let next = state;

      if (payload.fromOblivion) {
        const indices = refs
          .filter((r): r is { kind: 'OBLIVION_INDEX'; owner: PlayerId; index: number } => r.kind === 'OBLIVION_INDEX')
          .map((r) => r.index)
          .sort((a, b) => b - a);
        for (const idx of indices) {
          next = returnFromOblivion(next, context.actor, context.actor, idx, dest, api);
        }
      } else {
        const indices = refs
          .filter((r): r is { kind: 'DISCARD_INDEX'; owner: PlayerId; index: number } => r.kind === 'DISCARD_INDEX')
          .map((r) => r.index)
          .sort((a, b) => b - a);
        for (const idx of indices) {
          next = returnFromDiscard(next, context.actor, context.actor, idx, dest, api);
        }
      }

      if (payload.burySelfAfter && context.sourceInstanceId) {
        next = buryBoardInstance(next, context.actor, context.sourceInstanceId, api).state;
      }
      return next;
    },
  },

  RA_BURY_DECK_TOP: {
    run: ({ state, op, context, api }) => {
      const count = Number(op.payload?.count ?? 1);
      const target = (op.payload?.target as 'actor' | 'opponent' | 'both' | undefined) ?? 'actor';
      let next = state;
      if (target === 'actor' || target === 'both') {
        next = buryDeckTop(next, context.actor, count, api, context.actor, context.sourceInstanceId);
      }
      if (target === 'opponent' || target === 'both') {
        const opp = otherPlayer(context.actor);
        next = buryDeckTop(next, context.actor, count, api, opp, context.sourceInstanceId);
      }
      return next;
    },
  },

  RA_BURY_FROM_HAND: {
    run: ({ state, op, remainingOps, context, api }) => {
      const target = (op.payload?.target as 'actor' | 'opponent' | 'all' | undefined) ?? 'actor';
      const count = Number(op.payload?.count ?? 1);
      if (target === 'all') {
        const oppOp: EffectOp = {
          op: 'FACTION_CUSTOM',
          handlerId: 'RA_BURY_FROM_HAND',
          payload: { target: 'opponent', count },
        };
        const selfOp: EffectOp = {
          op: 'FACTION_CUSTOM',
          handlerId: 'RA_BURY_FROM_HAND',
          payload: { target: 'actor', count },
        };
        return api.runEffectOps(state, [selfOp, oppOp, ...remainingOps], context);
      }

      const targetPlayer = target === 'opponent' ? otherPlayer(context.actor) : context.actor;
      const p = state.players[targetPlayer];
      const actual = Math.min(count, p.hand.length);
      if (actual === 0) {
        return pushEvent(
          state,
          targetPlayer,
          'EFFECT',
          `${p.name} has no cards in hand to Bury.`
        );
      }
      if (p.hand.length === actual) {
        return buryFromHand(
          state,
          targetPlayer,
          p.hand.map((_, i) => i),
          api
        );
      }
      const candidates = buildHandCostCandidates(
        p,
        p.hand.map((_, i) => i),
        'bury-hand'
      );
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no hand cards to Bury.',
        {
          player: targetPlayer,
          minTargets: actual,
          maxTargets: actual,
          title: `${context.sourceCard.name} — Bury ${actual} from Hand`,
          description: `${p.name}: select ${actual} card(s) from your hand to Bury.`,
        }
      ).state;
    },
    applyTargets: ({ state, op, refs, context, api }) => {
      const target = (op.payload?.target as 'actor' | 'opponent' | undefined) ?? 'actor';
      const targetPlayer = target === 'opponent' ? otherPlayer(context.actor) : context.actor;
      const indices = refs
        .filter((r): r is { kind: 'HAND_INDEX'; owner: PlayerId; index: number } => r.kind === 'HAND_INDEX')
        .map((r) => r.index);
      return buryFromHand(state, targetPlayer, indices, api);
    },
  },

  RA_BURY_OWN_FIELD: {
    run: ({ state, op, remainingOps, context, api }) => {
      const candidates = collectUnlockedBoardCards(
        state,
        (inst) => inst.controller === context.actor
      );
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no own field card available to Bury.',
        {
          minTargets: 1,
          maxTargets: 1,
          title: `${context.sourceCard.name} — Bury 1 from Your Field`,
          description: 'Choose a card on your field to Bury.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      return buryBoardInstance(state, context.actor, ref.instanceId, api, context.sourceInstanceId).state;
    },
  },

  RA_BURY_SELF: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      return buryBoardInstance(state, context.actor, context.sourceInstanceId, api).state;
    },
  },

  RA_LOCK_ATTACK_THIS_TURN: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      return api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, lockedAttackThisTurn: true },
      }));
    },
  },

  RA_ACOLYTE_PLAY: {
    run: ({ state, op, remainingOps, context, cardCatalog, api }) => {
      const actor = state.players[context.actor];
      if (actor.hand.length === 0) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} (Play): no cards in hand to discard.`
        );
      }
      const returnOp: EffectOp = {
        op: 'FACTION_CUSTOM',
        handlerId: 'RA_RETURN_DISCARD_TO_DECK',
        payload: { count: 1, destination: 'HAND' },
      };
      if (actor.hand.length === 1) {
        const dc = actor.hand[0];
        let next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [context.actor]: { ...actor, hand: [] },
          },
        };
        next = sendCardToDiscard(next, context.actor, dc, { fromHand: true });
        next = pushEvent(next, context.actor, 'EFFECT', `${context.sourceCard.name}: discarded ${dc.name}.`);
        return api.runEffectOps(next, [returnOp, ...remainingOps], context, cardCatalog);
      }
      const candidates = buildHandCostCandidates(
        actor,
        actor.hand.map((_, i) => i),
        'acolyte-disc'
      );
      return api.promptZoneSelection(
        state,
        op,
        [returnOp, ...remainingOps],
        context,
        candidates,
        'no cards in hand.',
        {
          minTargets: 1,
          maxTargets: 1,
          title: `${context.sourceCard.name} — Discard 1`,
          description: 'Choose 1 card from your hand to discard, then Return 1 from Discard to Hand.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'HAND_INDEX') return state;
      const p = state.players[context.actor];
      if (ref.index < 0 || ref.index >= p.hand.length) return state;
      const dc = p.hand[ref.index];
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: { ...p, hand: p.hand.filter((_, i) => i !== ref.index) },
        },
      };
      next = sendCardToDiscard(next, context.actor, dc, { fromHand: true });
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: discarded ${dc.name}.`
      );
    },
  },

  RA_SOUL_ARENA_E_USE: {
    run: ({ state, op, remainingOps, context, api }) => {
      const candidates = collectUnlockedBoardCards(
        state,
        (inst) => inst.controller === context.actor && inst.instanceId !== context.sourceInstanceId
      );
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no other card on your field to return to hand.',
        {
          minTargets: 1,
          maxTargets: 1,
          title: `${context.sourceCard.name} — Return Field Card to Hand`,
          description: 'Choose another card on your field to return to your hand, then obliterate Soul Arena.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = api.findBoardInstance(state, ref.instanceId);
      if (!found) return state;

      let next = state;
      const inst = found.instance;
      const fieldOwner = found.playerId;
      const fp = next.players[fieldOwner];
      const nextSlots = found.row === 'front' ? [...fp.frontSlots] : [...fp.backSlots];
      nextSlots[found.slotIndex] = null;
      next = {
        ...next,
        players: {
          ...next.players,
          [fieldOwner]: {
            ...fp,
            frontSlots: found.row === 'front' ? nextSlots : fp.frontSlots,
            backSlots: found.row === 'back' ? nextSlots : fp.backSlots,
          },
        },
      };
      next = removeFromShelterLists(next, fieldOwner, inst.instanceId);
      if (inst.attachedMp.length > 0) {
        next = orphanCardsForPlayer(next, inst.controller, inst.attachedMp, { forceMp: true });
      }
      next = releaseBanishedUnder(next, inst, `${inst.card.name} returned to hand`);
      const trueOwner = inst.owner ?? inst.card.originalOwner ?? context.actor;
      const reverted = revertCardToOriginalFace({ ...inst.card, originalOwner: trueOwner });
      const ownerP = next.players[trueOwner];
      const withLiving = applyLivingOnNonDrawHandEntry(reverted, ownerP);
      next = {
        ...next,
        players: {
          ...next.players,
          [trueOwner]: { ...ownerP, hand: [...ownerP.hand, withLiving] },
        },
      };
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: returned ${withLiving.name} to ${ownerP.name}'s hand.`
      );

      if (context.sourceInstanceId) {
        const selfFound = api.findBoardInstance(next, context.sourceInstanceId);
        if (selfFound) {
          next = api.obliterateBoardCard(
            next,
            selfFound.playerId,
            selfFound.row,
            selfFound.slotIndex,
            context.actor,
            `${context.sourceCard.name} E (Use)`,
            { fromCardOrFactionEffect: true }
          );
        }
      }
      return next;
    },
  },

  RA_EMPATHIC_BURY_TRIGGER: {
    run: ({ state, op, remainingOps, context }) => {
      const maxMill = Number(op.payload?.maxMill ?? 2);
      const owner = (op.payload?.owner as PlayerId | undefined) ?? context.actor;
      const p = state.players[owner];
      const avail = Math.min(maxMill, p.deck.length);
      if (avail <= 0) return state;

      const options: Array<{ label: string; ops: EffectOp[] }> = [];
      for (let n = avail; n >= 1; n--) {
        options.push({
          label: `Bury top ${n} card${n > 1 ? 's' : ''} of Deck`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_BURY_DECK_TOP', payload: { count: n } }],
        });
      }
      options.push({ label: 'Decline (Bury 0)', ops: [] });

      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: owner,
          title: `${context.sourceCard.name} (Auto) — Bury up to ${avail} from Deck`,
          description: `Choose how many cards to Bury from the top of your deck (0–${avail}).`,
          options,
          remainingOps,
          context: { ...context, actor: owner },
        },
      };
    },
  },

  RA_RITUALIST_R_USE: {
    run: ({ state, remainingOps, context, cardCatalog, api }) => {
      const actorP = state.players[context.actor];
      const validXs = new Set<number>();
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        for (const inst of [...state.players[pid].frontSlots, ...state.players[pid].backSlots]) {
          if (!inst || !instIsMinion(inst)) continue;
          if (isTargetProtectedFromEffect(state, inst.controller, inst.instanceId, context, false)) {
            continue;
          }
          const hp = getEffectiveBoardHp(inst);
          if (hp !== null && hp >= 1 && hp - 1 <= actorP.hand.length) {
            validXs.add(hp - 1);
          }
        }
      }
      const xs = Array.from(validXs).sort((a, b) => a - b);
      if (xs.length === 0) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: no minion with achievable (X+1) HP to destroy.`
        );
      }
      if (xs.length === 1) {
        return api.runEffectOps(
          state,
          [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'RA_RITUALIST_DISCARD_AND_DESTROY',
              payload: { x: xs[0] },
            },
            ...remainingOps,
          ],
          context,
          cardCatalog
        );
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} — Choose X Cards to Discard`,
          description: 'Discard X cards from your hand, then destroy a minion with X+1 HP.',
          options: xs.map((x) => ({
            label: `Discard ${x} card${x === 1 ? '' : 's'} → Destroy ${x + 1}-HP minion`,
            ops: [
              {
                op: 'FACTION_CUSTOM',
                handlerId: 'RA_RITUALIST_DISCARD_AND_DESTROY',
                payload: { x },
              },
            ],
          })),
          remainingOps,
          context,
        },
      };
    },
  },

  RA_RITUALIST_DISCARD_AND_DESTROY: {
    run: ({ state, op, remainingOps, context, api }) => {
      const x = Number(op.payload?.x ?? 0);
      const actorP = state.players[context.actor];
      if (x === 0) {
        const cands = collectUnlockedBoardCards(
          state,
          (inst) => instIsMinion(inst) && getEffectiveBoardHp(inst) === 1,
          context
        );
        return api.promptZoneSelection(
          state,
          op,
          remainingOps,
          context,
          cands,
          'no 1-HP minion available.',
          {
            minTargets: 1,
            maxTargets: 1,
            title: `${context.sourceCard.name} — Destroy 1-HP Minion`,
            description: 'Choose a minion with 1 HP to destroy.',
          }
        ).state;
      }
      if (actorP.hand.length < x) return state;
      const pool = actorP.hand.map((_, i) => i);
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: context.actor,
          title: `${context.sourceCard.name} — Discard ${x} Card(s)`,
          description: `Select ${x} card(s) from your hand to discard, then destroy a minion with ${x + 1} HP.`,
          minTargets: x,
          maxTargets: x,
          candidates: buildHandCostCandidates(actorP, pool, 'cost-hand'),
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'RA_RITUALIST_DISCARD_AND_DESTROY',
            sourceInstanceId: context.sourceInstanceId,
            payload: { x, remainingOps },
            context,
          },
        },
      };
    },
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const x = Number(continuation.payload?.x ?? 0);
      const remOps = (continuation.payload?.remainingOps as EffectOp[]) ?? [];
      const actor = continuation.context.actor;
      const candMap = new Map(candidates.map((c) => [c.id, c]));
      const indices = selectedIds
        .map((id) => candMap.get(id))
        .filter((c): c is PromptCandidate => Boolean(c && c.ref.kind === 'HAND_INDEX'))
        .map((c) => (c.ref as { kind: 'HAND_INDEX'; index: number }).index)
        .sort((a, b) => b - a);

      const p = state.players[actor];
      const discarded = indices.map((i) => p.hand[i]);
      const removeSet = new Set(indices);
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [actor]: { ...p, hand: p.hand.filter((_, i) => !removeSet.has(i)) },
        },
      };
      for (const dc of discarded) {
        next = sendCardToDiscard(next, actor, dc, { fromHand: true });
      }

      const cands = collectUnlockedBoardCards(
        next,
        (inst) => instIsMinion(inst) && getEffectiveBoardHp(inst) === x + 1,
        continuation.context
      );
      const destroyOp: EffectOp = {
        op: 'FACTION_CUSTOM',
        handlerId: 'RA_RITUALIST_DISCARD_AND_DESTROY',
        payload: { x },
      };
      return api.promptZoneSelection(
        next,
        destroyOp,
        remOps,
        continuation.context,
        cands,
        `no minion with ${x + 1} HP available to destroy.`,
        {
          minTargets: 1,
          maxTargets: 1,
          title: `${continuation.context.sourceCard.name} — Destroy ${x + 1}-HP Minion`,
          description: `Choose a minion with ${x + 1} HP to destroy.`,
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      return destroyBoardCardByInstanceId(
        state,
        ref.instanceId,
        context.actor,
        `${context.sourceCard.name} R (Use)`,
        {
          fromCardOrFactionEffect: true,
          destroyerInstanceId: context.sourceInstanceId ?? undefined,
        }
      );
    },
  },

  RA_LANTERN_ARM: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      return api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, lanternArmed: true },
      }));
    },
  },

  RA_LANTERN_START_TICK: {
    run: ({ state, context, api }) => {
      let next = state;
      if (context.sourceInstanceId) {
        next = api.updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, lanternArmed: false },
        }));
      }
      return buryDeckTop(next, context.actor, 2, api);
    },
  },

  RA_ALTAR_SHUFFLE_DRAW: {
    run: ({ state, context, api }) => {
      const actor = context.actor;
      const p = state.players[actor];
      const ownCards: CardDefinition[] = [...p.deck.map((c) => revertCardToOriginalFace(c))];
      const foreignCards: CardDefinition[] = [];
      for (const c of p.discard) {
        if (c.originalOwner && c.originalOwner !== actor) {
          foreignCards.push(c);
        } else {
          ownCards.push(revertCardToOriginalFace(c));
        }
      }
      const { shuffled, nextSeed } = shuffleCards(ownCards, state.rngSeed);
      let next: MatchState = {
        ...state,
        rngSeed: nextSeed,
        players: {
          ...state.players,
          [actor]: {
            ...p,
            deck: shuffled,
            discard: [],
          },
        },
      };
      for (const fc of foreignCards) {
        next = sendCardToDiscard(next, actor, fc, { forceRevert: true });
      }
      next = pushEvent(
        next,
        actor,
        'EFFECT',
        `${context.sourceCard.name}: shuffled Deck & Discard (${shuffled.length} cards) and drawing 3.`
      );
      return api.drawCards(next, actor, 3, `${context.sourceCard.name} R (Use)`);
    },
  },

  RA_ALTAR_BURY_DECK_REANIMATE: {
    run: ({ state, remainingOps, context, cardCatalog, api }) => {
      const actor = context.actor;
      let next = buryDeckTop(state, actor, state.players[actor].deck.length, api);
      if (next.stage === 'GAME_OVER') return next;
      const reanimateOp: EffectOp = {
        op: 'FACTION_CUSTOM',
        handlerId: 'RA_REANIMATE_FILTER',
        label: 'Reanimate 1',
        payload: { filter: 'ANY' },
      };
      return api.runEffectOps(next, [reanimateOp, ...remainingOps], context, cardCatalog);
    },
  },

  RA_ALTAR_SET_HP_15: {
    run: ({ state, context }) => {
      const p = state.players[context.actor];
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: {
            ...p,
            life: 15,
            maxLife: Math.max(p.maxLife, 15),
          },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: set ${p.name}'s HP to 15 (${p.life} → 15).`
      );
    },
  },

  RA_BURY_BUILDING: {
    run: ({ state, op, remainingOps, context, api }) => {
      const side = op.payload?.side === 'OPPONENT' ? 'OPPONENT' : 'OWN';
      const candidates = collectUnlockedBoardCards(
        state,
        (inst) =>
          instIsBuilding(inst) &&
          (side === 'OWN' ? inst.controller === context.actor : inst.controller !== context.actor),
        context
      );
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        `no ${side === 'OWN' ? 'own' : 'opponent'} building available to Bury.`,
        {
          minTargets: 1,
          maxTargets: 1,
          title: `${context.sourceCard.name} — Bury ${side === 'OWN' ? 'Own' : 'Opponent'} Building`,
          description: `Choose a building ${side === 'OWN' ? 'you control' : 'your opponent controls'} to Bury.`,
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      return buryBoardInstance(state, context.actor, ref.instanceId, api, context.sourceInstanceId).state;
    },
  },

  RA_RESTLESS_GHOST_DIS: {
    run: ({ state, remainingOps, context, cardCatalog, api }) => {
      const actor = context.actor;
      const p = state.players[actor];
      const discIdx = p.discard.findIndex((c) => !c.isMpCard && c.id === context.sourceCard.id);
      if (discIdx === -1) return state;
      if (p.hand.length < 2) return state;

      if (p.hand.length === 2) {
        let next = buryFromHand(state, actor, [0, 1], api);
        const latestIdx = next.players[actor].discard.findIndex(
          (c) => !c.isMpCard && c.id === context.sourceCard.id
        );
        if (latestIdx === -1) return next;
        return reanimateCardFromDiscard(
          next,
          actor,
          actor,
          latestIdx,
          { remainingOps, context, callerHandlesSyncRemainingOps: true },
          cardCatalog,
          api
        );
      }

      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: actor,
          title: `${context.sourceCard.name} S (Dis) — Bury 2 to Reanimate`,
          description: 'Select 2 cards from your hand to Bury as cost to Reanimate Restless Ghost.',
          minTargets: 2,
          maxTargets: 2,
          candidates: buildHandCostCandidates(
            p,
            p.hand.map((_, i) => i),
            'cost-hand'
          ),
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'RA_RESTLESS_GHOST_DIS',
            sourceInstanceId: null,
            payload: { cardId: context.sourceCard.id, remainingOps },
            context,
          },
        },
      };
    },
    completeCost: ({ state, continuation, selectedIds, candidates, cardCatalog, api }) => {
      const actor = continuation.context.actor;
      const candMap = new Map(candidates.map((c) => [c.id, c]));
      const indices = selectedIds
        .map((id) => candMap.get(id))
        .filter((c): c is PromptCandidate => Boolean(c && c.ref.kind === 'HAND_INDEX'))
        .map((c) => (c.ref as { kind: 'HAND_INDEX'; index: number }).index);

      let next = buryFromHand(state, actor, indices, api);
      const cardId = String(continuation.payload?.cardId ?? continuation.context.sourceCard.id);
      const discIdx = next.players[actor].discard.findIndex((c) => !c.isMpCard && c.id === cardId);
      if (discIdx === -1) return next;
      const remOps = (continuation.payload?.remainingOps as EffectOp[]) ?? [];
      return reanimateCardFromDiscard(
        next,
        actor,
        actor,
        discIdx,
        { remainingOps: remOps, context: continuation.context },
        cardCatalog,
        api
      );
    },
  },

  RA_RESTLESS_GHOST_R_AUTO: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const curAtk = found.instance.currentAtk ?? 0;
      const curHp = found.instance.currentHp ?? 0;
      const newAtk = curAtk + 1;
      const newHp = curHp - 1;
      let next = api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentAtk: newAtk,
        currentHp: newHp,
      }));
      next = api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} R (Auto): +1 ATK (${curAtk} → ${newAtk}), -1 HP (${curHp} → ${Math.max(0, newHp)}).`
      );
      if (newHp <= 0) {
        next = destroyBoardCardByInstanceId(
          next,
          context.sourceInstanceId,
          'SYSTEM',
          `${found.instance.card.name} R (Auto) reached 0 HP`
        );
      }
      return next;
    },
  },

  RA_WANDERING_OPP_RETURN: {
    run: ({ state, op, remainingOps, context, api }) => {
      const opp = otherPlayer(context.actor);
      const candidates = collectDiscardCandidates(state, opp, (c) => !c.isMpCard);
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'opponent has no cards in Discard to Return.',
        {
          player: opp,
          minTargets: 0,
          maxTargets: 1,
          title: `${context.sourceCard.name} — Opponent May Return 1 to Hand`,
          description: `${state.players[opp].name}: you may Return 1 card from your Discard to your Hand.`,
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DISCARD_INDEX') return state;
      const opp = otherPlayer(context.actor);
      return returnFromDiscard(state, opp, opp, ref.index, 'HAND', api);
    },
  },

  RA_WANDERING_TRANSFER: {
    run: ({ state, context, api }) => {
      let next = buryDeckTop(state, context.actor, 2, api);
      if (!context.sourceInstanceId || next.stage === 'GAME_OVER') return next;
      const opp = otherPlayer(context.actor);
      const transfer = api.transferBoardCardControl(next, context.sourceInstanceId, opp, {
        targetRow: 'front',
        reason: `${context.sourceCard.name} E (Use)`,
      });
      return transfer.state;
    },
  },

  RA_NOSY_NEIGHBOR_PLAY: {
    run: ({ state, op, remainingOps, context, api }) => {
      const opp = otherPlayer(context.actor);
      const oppP = state.players[opp];
      if (oppP.hand.length === 0) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} (Play): opponent has no cards in hand.`
        );
      }
      const candidates: PromptCandidate[] = oppP.hand.map((_, idx) => ({
        id: `opp-hand:${idx}`,
        label: `Opponent Hand #${idx + 1}`,
        sublabel: 'Reveal hidden card',
        ref: { kind: 'HAND_INDEX', owner: opp, index: idx },
      }));
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'opponent has no cards in hand.',
        {
          minTargets: 1,
          maxTargets: 1,
          title: `${context.sourceCard.name} — Reveal Opponent Hand Card`,
          description: "Choose a card in your opponent's hand to reveal.",
        }
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'HAND_INDEX') return state;
      const opp = ref.owner;
      const oppP = state.players[opp];
      if (ref.index < 0 || ref.index >= oppP.hand.length) return state;
      const target = oppP.hand[ref.index];
      const revealedHand = oppP.hand.map((c, i) =>
        i === ref.index ? { ...c, revealedInHand: true } : c
      );
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [opp]: { ...oppP, hand: revealedHand },
        },
      };
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: revealed ${target.isMpCard ? `MP (${target.name})` : target.name} in ${oppP.name}'s hand.`
      );
      return {
        ...next,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} — Discard Revealed Card?`,
          description: `Revealed ${target.name} in ${oppP.name}'s hand. Discard it? (If you do, opponent may reveal top of deck & draw 1.)`,
          options: [
            {
              label: `Discard ${target.name} (opponent may draw 1)`,
              ops: [
                {
                  op: 'FACTION_CUSTOM',
                  handlerId: 'RA_NOSY_DISCARD_AND_OPP_DRAW',
                  payload: { opp, handIndex: ref.index },
                },
              ],
            },
            {
              label: `Leave ${target.name} in opponent's hand`,
              ops: [],
            },
          ],
          remainingOps: [],
          context,
        },
      };
    },
  },

  RA_NOSY_DISCARD_AND_OPP_DRAW: {
    run: ({ state, op, remainingOps, context }) => {
      const opp = (op.payload?.opp as PlayerId | undefined) ?? otherPlayer(context.actor);
      const handIndex = Number(op.payload?.handIndex ?? 0);
      const oppP = state.players[opp];
      if (handIndex < 0 || handIndex >= oppP.hand.length) return state;

      const card = oppP.hand[handIndex];
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [opp]: { ...oppP, hand: oppP.hand.filter((_, i) => i !== handIndex) },
        },
      };
      next = sendCardToDiscard(next, opp, card, { fromHand: true });
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: discarded ${card.name} from ${oppP.name}'s hand.`
      );

      if (next.players[opp].deck.length === 0) return next;
      const topCard = next.players[opp].deck[0];
      return {
        ...next,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: opp,
          title: `${context.sourceCard.name} — Reveal & Draw Top Card?`,
          description: `${next.players[opp].name}: you may reveal the top card of your deck (${topCard.name}) and draw it.`,
          options: [
            {
              label: `Reveal ${topCard.name} and draw it`,
              ops: [{ op: 'DRAW_CARDS', count: 1, target: opp === context.actor ? 'actor' : 'opponent' }],
            },
            { label: 'Decline', ops: [] },
          ],
          remainingOps,
          context,
        },
      };
    },
  },

  RA_DEAL_1_UP_TO_2_OPP_MINIONS: {
    run: ({ state, op, remainingOps, context, api }) => {
      const candidates = collectUnlockedBoardCards(
        state,
        (inst) =>
          inst.controller !== context.actor &&
          instIsMinion(inst) &&
          getEffectiveBoardHp(inst) !== null,
        context
      );
      if (candidates.length === 0) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: opponent controls no minions with HP.`
        );
      }
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'opponent controls no minions.',
        {
          minTargets: 0,
          maxTargets: Math.min(2, candidates.length),
          title: `${context.sourceCard.name} — Deal 1 DMG to up to 2 Enemy Minions`,
          description: 'Choose up to 2 minions on your opponent’s field to deal 1 damage each.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      let next = state;
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD' || next.stage === 'GAME_OVER') continue;
        next = api.dealDamageToBoardCard(
          next,
          ref.instanceId,
          1,
          context.sourceCard.name,
          context.actor,
          { sourceInstanceId: context.sourceInstanceId ?? undefined }
        ).state;
      }
      return next;
    },
  },

  RA_EMBALMED_KING_E_USE: {
    run: ({ state, op, remainingOps, context, api }) => {
      const opp = otherPlayer(context.actor);
      const candidates = collectReanimateCandidates(
        state,
        context.actor,
        opp,
        (c) => !c.isMpCard,
        { free: true, fromOpponentDiscard: true }
      );
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        "no eligible card in opponent's Discard to Reanimate.",
        {
          minTargets: 1,
          maxTargets: 1,
          title: `${context.sourceCard.name} — Reanimate from Opponent's Discard`,
          description: "Choose a card in your opponent's Discard to Reanimate (Embalmed King takes damage equal to its average cost).",
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, cardCatalog, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DISCARD_INDEX') return state;
      const oppP = state.players[ref.owner];
      if (ref.index < 0 || ref.index >= oppP.discard.length) return state;

      const targetCard = oppP.discard[ref.index];
      const zalTax = validateLoyalty(state.players[context.actor].loyalty).zalTax;
      const avgCost = computeCardAverageCost(targetCard, zalTax);

      let next = state;
      if (avgCost > 0 && context.sourceInstanceId && next.stage !== 'GAME_OVER') {
        const kingFound = api.findBoardInstance(next, context.sourceInstanceId);
        if (kingFound) {
          const kingHpBefore = getEffectiveBoardHp(kingFound.instance) ?? 0;
          const overflow = Math.max(0, avgCost - kingHpBefore);
          next = api.dealDamageToBoardCard(
            next,
            kingFound.instance.instanceId,
            avgCost,
            `${context.sourceCard.name} E (Use)`,
            context.actor
          ).state;
          if (overflow > 0 && next.stage !== 'GAME_OVER') {
            next = api.dealDamageToPlayer(
              next,
              context.actor,
              overflow,
              `${context.sourceCard.name} (overflow cost damage)`,
              context.actor
            ).state;
          }
        }
      }
      if (next.stage === 'GAME_OVER') return next;
      // Locate target card in opponent discard in case self-damage changed indices
      const refreshedOpp = next.players[ref.owner];
      const freshIdx =
        ref.index < refreshedOpp.discard.length &&
        refreshedOpp.discard[ref.index]?.id === targetCard.id
          ? ref.index
          : refreshedOpp.discard.findIndex((c) => c.id === targetCard.id);
      if (freshIdx === -1) return next;
      return reanimateCardFromDiscard(
        next,
        context.actor,
        ref.owner,
        freshIdx,
        { free: true, fromOpponentDiscard: true, context },
        cardCatalog,
        api
      );
    },
  },

  RA_L2_TURN1_DISCARD: {
    run: ({ state, op, remainingOps, context, api }) => {
      const p = state.players[context.actor];
      if (p.hand.length === 0) return state;
      const candidates = buildHandCostCandidates(
        p,
        p.hand.map((_, i) => i),
        'ra-l2-t1-disc'
      );
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no hand card to discard.',
        {
          minTargets: 1,
          maxTargets: 1,
          title: 'Reanimators [L2] Turn 1 (Auto) — Discard 1',
          description: 'Choose 1 card from your hand to discard at the start of your first turn.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'HAND_INDEX') return state;
      const p = state.players[context.actor];
      if (ref.index < 0 || ref.index >= p.hand.length) return state;
      const discarded = p.hand[ref.index];
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: {
            ...p,
            hand: p.hand.filter((_, i) => i !== ref.index),
          },
        },
      };
      next = sendCardToDiscard(next, context.actor, discarded, { fromHand: true });
      return api.pushEvent(
        next,
        context.actor,
        'INFO',
        `Reanimators L2 Turn 1 (Auto): ${p.name} discarded ${discarded.name} to Discard.`
      );
    },
  },

  RA_NECRONOMICON_G_USE: {
    run: ({ state, remainingOps, context, cardCatalog, api }) => {
      const p = state.players[context.actor];
      const hasDisc = p.discard.some((c) => !c.isMpCard);
      const hasObl = p.oblivion.length > 0;
      const options: Array<{ label: string; ops: EffectOp[] }> = [];
      if (hasDisc) {
        options.push({
          label: 'Return 1 from Discard to top of Deck',
          ops: [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'RA_RETURN_DISCARD_TO_DECK',
              payload: { count: 1, destination: 'DECK_TOP' },
            },
          ],
        });
      }
      if (hasObl) {
        options.push({
          label: 'Return 1 from Oblivion to top of Deck, then Bury Necronomicon',
          ops: [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'RA_RETURN_DISCARD_TO_DECK',
              payload: { count: 1, fromOblivion: true, destination: 'DECK_TOP', burySelfAfter: true },
            },
          ],
        });
      }
      if (options.length === 0) return state;
      if (options.length === 1) {
        return api.runEffectOps(state, [...options[0].ops, ...remainingOps], context, cardCatalog);
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: 'Necronomicon G (Use) — Return 1',
          description: 'Choose whether to Return 1 from Discard or Oblivion.',
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  RA_HEAL_SELF_FULL: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.currentHp === null) return state;
      const maxHp = found.instance.maxHp ?? found.instance.card.hp ?? found.instance.currentHp;
      if (found.instance.currentHp >= maxHp) return state;
      let next = api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentHp: maxHp,
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name}: healed all missing HP (${found.instance.currentHp} → ${maxHp}).`
      );
    },
  },

  RA_DESECRATED_DMG_BURY: {
    run: ({ state, op, remainingOps, context, api }) => {
      const damagedPlayer = (op.payload?.damagedPlayer as PlayerId | undefined) ?? context.actor;
      const p = state.players[damagedPlayer];
      if (p.hand.length === 0) return state;
      if (p.hand.length === 1) {
        return buryFromHand(state, damagedPlayer, [0], api);
      }
      const candidates = buildHandCostCandidates(
        p,
        p.hand.map((_, i) => i),
        'desecrated-bury'
      );
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no hand card to Bury.',
        {
          player: damagedPlayer,
          minTargets: 1,
          maxTargets: 1,
          title: `${context.sourceCard.name} — Bury 1 from Hand`,
          description: `${p.name} took damage and must Bury 1 card from their hand.`,
        }
      ).state;
    },
    applyTargets: ({ state, op, refs, api }) => {
      const damagedPlayer = (op.payload?.damagedPlayer as PlayerId | undefined) ?? 'P1';
      const ref = refs[0];
      if (!ref || ref.kind !== 'HAND_INDEX') return state;
      return buryFromHand(state, damagedPlayer, [ref.index], api);
    },
  },

  RA_FINAL_RESTING_PLAY: {
    run: ({ state, op, remainingOps, context, api }) => {
      const boardCands = collectUnlockedBoardCards(
        state,
        (inst) =>
          inst.instanceId !== context.sourceInstanceId &&
          inst.card.id !== 'RA018' &&
          !isTargetProtectedFromEffect(state, inst.controller, inst.instanceId, context, false),
        context
      );
      const discCands = [
        ...collectDiscardCandidates(state, 'P1', () => true),
        ...collectDiscardCandidates(state, 'P2', () => true),
      ];
      const candidates = [...boardCands, ...discCands];
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no other field or discard card available to banish.',
        {
          minTargets: 1,
          maxTargets: 1,
          title: `${context.sourceCard.name} — Banish Field or Discard Card`,
          description: 'Choose another card from the field or a discard to banish under Final Resting Place.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || !context.sourceInstanceId) return state;
      let next = state;

      if (ref.kind === 'BOARD_CARD') {
        const found = api.findBoardInstance(next, ref.instanceId);
        if (!found) return next;
        for (const h of getEffectiveHooksForInstance(found.instance)) {
          if (h.onBeforeLeaveField) {
            next = h.onBeforeLeaveField({
              state: next,
              self: found.instance,
              owner: found.instance.controller,
              reason: `Banished by ${context.sourceCard.name}`,
              api,
            });
          }
        }
        const refreshed = api.findBoardInstance(next, ref.instanceId);
        if (!refreshed) return next;
        const inst = refreshed.instance;
        const fieldOwner = refreshed.playerId;
        const fp = next.players[fieldOwner];
        const slots = refreshed.row === 'front' ? [...fp.frontSlots] : [...fp.backSlots];
        slots[refreshed.slotIndex] = null;
        next = {
          ...next,
          zoneTransitionCountThisTurn: (next.zoneTransitionCountThisTurn ?? 0) + 1,
          players: {
            ...next.players,
            [fieldOwner]: {
              ...fp,
              frontSlots: refreshed.row === 'front' ? slots : fp.frontSlots,
              backSlots: refreshed.row === 'back' ? slots : fp.backSlots,
            },
          },
        };
        next = removeFromShelterLists(next, fieldOwner, inst.instanceId);
        if (inst.attachedMp.length > 0) {
          next = orphanCardsForPlayer(next, inst.controller, inst.attachedMp, { forceMp: true });
        }
        next = releaseBanishedUnder(next, inst, `${inst.card.name} banished`);

        const trueOwner = inst.owner ?? inst.card.originalOwner ?? fieldOwner;
        next = api.updateBoardInstance(next, context.sourceInstanceId, (holder) => ({
          ...holder,
          banishedUnder: [
            ...holder.banishedUnder,
            {
              card: revertCardToOriginalFace({ ...inst.card, originalOwner: trueOwner }),
              originalOwner: trueOwner,
              originalRow: found.row,
              originalSlotIndex: found.slotIndex,
              originalZone: 'field',
              returnAtNextEnd: false,
            },
          ],
          customFlags: { ...holder.customFlags, lockBanishedUnder: true },
        }));
        return api.pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: banished ${inst.card.name} from the field.`
        );
      }

      if (ref.kind === 'DISCARD_INDEX') {
        const dp = next.players[ref.owner];
        if (ref.index < 0 || ref.index >= dp.discard.length) return next;
        const picked = dp.discard[ref.index];
        const trueOwner = picked.originalOwner ?? ref.owner;
        next = {
          ...next,
          players: {
            ...next.players,
            [ref.owner]: {
              ...dp,
              discard: dp.discard.filter((_, i) => i !== ref.index),
            },
          },
        };
        next = api.updateBoardInstance(next, context.sourceInstanceId, (holder) => ({
          ...holder,
          banishedUnder: [
            ...holder.banishedUnder,
            {
              card: revertCardToOriginalFace({ ...picked, originalOwner: trueOwner }),
              originalOwner: trueOwner,
              originalRow: 'back',
              originalSlotIndex: 0,
              originalZone: 'discard',
              returnAtNextEnd: false,
            },
          ],
          customFlags: { ...holder.customFlags, lockBanishedUnder: true },
        }));
        return api.pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: banished ${picked.name} from ${dp.name}'s Discard.`
        );
      }

      return next;
    },
  },

  RA_OMINOUS_SIGN_DESTROYED: {
    run: ({ state, op, remainingOps, context, api }) => {
      const pid = (op.payload?.playerId as PlayerId | undefined) ?? context.actor;
      const cands = collectUnlockedBoardCards(
        state,
        (inst) => inst.controller === pid && instIsMinion(inst)
      );
      if (cands.length === 0) {
        return api.pushEvent(
          state,
          pid,
          'EFFECT',
          `${context.sourceCard.name}: ${state.players[pid].name} has no minions to destroy.`
        );
      }
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no minion to destroy.',
        {
          player: pid,
          minTargets: 1,
          maxTargets: 1,
          title: `${context.sourceCard.name} — Destroy 1 Own Minion to Draw 1`,
          description: `${state.players[pid].name}: destroy 1 minion on your field to draw 1 card.`,
        }
      ).state;
    },
    applyTargets: ({ state, op, refs, context, api }) => {
      const pid = (op.payload?.playerId as PlayerId | undefined) ?? context.actor;
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      let next = destroyBoardCardByInstanceId(
        state,
        ref.instanceId,
        pid,
        `${context.sourceCard.name} (Auto)`
      );
      if (!api.findBoardInstance(next, ref.instanceId) && next.stage !== 'GAME_OVER') {
        next = api.drawCards(next, pid, 1, `${context.sourceCard.name} (Auto)`);
      }
      return next;
    },
  },
};

export const REANIMATORS_CARDS: Record<string, CardScriptDefinition> = {
  RA001: {
    cardId: 'RA001',
    // Magic-Hungry Haunt:
    // (Auto): This card can’t be played while in a hand
    // (Play): Unexhaust this card, then Bury a spell with 1 or less DUR
    // E (Use): Bury this card to bury a spell or obliterate this card to obliterate that spell instead
    onPlay: [
      { op: 'UNEXHAUST_SELF' },
      { op: 'FACTION_CUSTOM', handlerId: 'RA_BURY_SPELL_MAX_DUR_1', label: 'Bury Spell (<=1 DUR)' },
    ],
    abilities: [
      {
        abilityId: 'ra001-e-haunt',
        label: 'E (Use): Bury/Obliterate self → Bury/Obliterate Spell',
        activationType: 'USE',
        allowedPhases: ['E'],
        opt: true,
        preValidate: ({ state }) => {
          const hasSpell = [
            ...state.players.P1.frontSlots,
            ...state.players.P1.backSlots,
            ...state.players.P2.frontSlots,
            ...state.players.P2.backSlots,
          ].some((s) => s !== null && instIsSpell(s));
          return hasSpell ? null : 'Requires at least 1 Spell on the field.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_HAUNT_E_USE' }],
      },
    ],
    hooks: {
      canPlayFromHand: () => 'Magic-Hungry Haunt cannot be played while in a hand.',
    },
  },

  RA002: {
    cardId: 'RA002',
    // Master Animator:
    // (Auto): While in a hand with 5 or fewer cards, this card can’t be played
    // (Play): You may Bury 2 cards from your hand to Reanimate up to 3 cards with 1 HP for free
    // R (Use): Return 2 other cards on your side of the field to your hand to Reanimate a card with HP less than or equal the sum of their HP
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_ANIMATOR_PLAY' }],
    abilities: [
      {
        abilityId: 'ra002-r-animator',
        label: 'R (Use): Return 2 other field cards to hand → Reanimate (HP <= sum)',
        activationType: 'USE',
        allowedPhases: ['R'],
        opt: true,
        preValidate: ({ state, playerId, sourceInstanceId }) => {
          const unlocked = collectUnlockedBoardCards(
            state,
            (inst) => inst.controller === playerId && inst.instanceId !== sourceInstanceId
          );
          if (unlocked.length < 2) {
            return 'Requires at least 2 other unlocked cards on your field.';
          }
          return null;
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_ANIMATOR_R_USE' }],
      },
    ],
    hooks: {
      canPlayFromHand: ({ state, playerId }) => {
        if (state.players[playerId].hand.length <= 5) {
          return 'Master Animator cannot be played while in a hand with 5 or fewer cards.';
        }
        return null;
      },
    },
  },

  RA003: {
    cardId: 'RA003',
    // Gravedigger:
    // (Auto): When drawn, gain and retain Living until discarded or destroyed
    // G (Exh): Return 10 to then Return 1 to your hand
    // E (Exh): Bury 3 from the top of your deck
    isLivingOnDraw: true,
    abilities: [
      {
        abilityId: 'ra003-g-return10',
        label: 'G (Exh): Return 10 → Return 1 to Hand',
        activationType: 'EXH',
        allowedPhases: ['G'],
        opt: true,
        preValidate: ({ state, playerId }) => {
          const nonMpCount = state.players[playerId].discard.filter((c) => !c.isMpCard).length;
          return nonMpCount >= 11 ? null : 'Requires at least 11 cards in Discard (10 to Return + 1 to Hand).';
        },
        ops: [
          {
            op: 'FACTION_CUSTOM',
            handlerId: 'RA_RETURN_DISCARD_TO_DECK',
            label: 'Return 10 to Deck',
            payload: { count: 10, destination: 'DECK_TOP' },
          },
          {
            op: 'FACTION_CUSTOM',
            handlerId: 'RA_RETURN_DISCARD_TO_DECK',
            label: 'Return 1 to Hand',
            payload: { count: 1, destination: 'HAND' },
          },
        ],
      },
      {
        abilityId: 'ra003-e-bury3',
        label: 'E (Exh): Bury 3 from Top of Deck',
        activationType: 'EXH',
        allowedPhases: ['E'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          state.players[playerId].deck.length > 0 ? null : 'Deck is empty.',
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_BURY_DECK_TOP', payload: { count: 3 } }],
      },
    ],
  },

  RA004: {
    cardId: 'RA004',
    // Tired Mason:
    // (Auto): When drawn, gain and retain Living until discarded or destroyed
    // (Play): Draw 1. This card can't attack the turn it's played
    // R (Exh): Return 1 building to your hand
    isLivingOnDraw: true,
    onPlay: [
      { op: 'DRAW_CARDS', count: 1, target: 'actor' },
      { op: 'FACTION_CUSTOM', handlerId: 'RA_LOCK_ATTACK_THIS_TURN' },
    ],
    abilities: [
      {
        abilityId: 'ra004-r-mason',
        label: 'R (Exh): Return 1 Building to Hand',
        activationType: 'EXH',
        allowedPhases: ['R'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          state.players[playerId].discard.some((c) => !c.isMpCard && isBuildingCard(c))
            ? null
            : 'No Building in Discard to Return.',
        ops: [
          {
            op: 'FACTION_CUSTOM',
            handlerId: 'RA_RETURN_DISCARD_TO_DECK',
            payload: { count: 1, filter: 'BUILDING', destination: 'HAND' },
          },
        ],
      },
    ],
  },

  RA005: {
    cardId: 'RA005',
    // Immortal Mausoleum:
    // (Play): Bury 3 from the top of your deck
    // (Auto): Make this card’s controller gain 1 HP the first time it Buries a living card each turn
    // R (Use): Bury 1 from your field
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_BURY_DECK_TOP', payload: { count: 3 } }],
    abilities: [
      {
        abilityId: 'ra005-r-bury-field',
        label: 'R (Use): Bury 1 from Your Field',
        activationType: 'USE',
        allowedPhases: ['R'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          collectUnlockedBoardCards(state, (inst) => inst.controller === playerId).length > 0
            ? null
            : 'No unlocked card on your field to Bury.',
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_BURY_OWN_FIELD' }],
      },
    ],
    hooks: {
      onCardBuried: ({ state, self, owner, buriedCard, byPlayer, sourceInstanceId, api }) => {
        if (self.instanceId.startsWith('buried-self:')) return state;
        if (sourceInstanceId !== self.instanceId) return state;
        if (byPlayer !== owner || !buriedCard.hasLiving) return state;
        const optKey = `RA005_HEAL_${self.instanceId}`;
        const p = state.players[owner];
        if ((p.optUsed[optKey] ?? 0) >= 1) return state;
        const nextLife = p.life + 1;
        let next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [owner]: {
              ...p,
              life: nextLife,
              maxLife: Math.max(p.maxLife, nextLife),
              optUsed: { ...p.optUsed, [optKey]: 1 },
            },
          },
        };
        return api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Auto): Buried Living ${buriedCard.name} → ${p.name} gained +1 HP (${p.life} → ${nextLife}).`
        );
      },
    },
  },

  RA006: {
    cardId: 'RA006',
    // Sacrificial Soul:
    // (Auto): When drawn, gain and retain Living until discarded or destroyed
    // R (Use): Bury this card, then Reanimate a minion with 1 HP
    isLivingOnDraw: true,
    abilities: [
      {
        abilityId: 'ra006-r-sac',
        label: 'R (Use): Bury self → Reanimate 1-HP Minion',
        activationType: 'USE',
        allowedPhases: ['R'],
        opt: true,
        ops: [
          { op: 'FACTION_CUSTOM', handlerId: 'RA_BURY_SELF' },
          {
            op: 'FACTION_CUSTOM',
            handlerId: 'RA_REANIMATE_FILTER',
            label: 'Reanimate 1-HP Minion',
            payload: { filter: 'MINION', exactHp: 1 },
          },
        ],
      },
    ],
  },

  RA007: {
    cardId: 'RA007',
    // Animated Foundation:
    // (Play): Reanimate a building with 2 or less HP
    // R (Exh): Return a card with either 1 or 2 HP
    // R (Exh): Return a minion, then Bury this card
    onPlay: [
      {
        op: 'FACTION_CUSTOM',
        handlerId: 'RA_REANIMATE_FILTER',
        label: 'Reanimate Building (<=2 HP)',
        payload: { filter: 'BUILDING', maxHp: 2 },
      },
    ],
    abilities: [
      {
        abilityId: 'ra007-r-return-hp12',
        label: 'R (Exh): Return Card (1 or 2 HP)',
        activationType: 'EXH',
        allowedPhases: ['R'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          state.players[playerId].discard.some((c) => !c.isMpCard && (c.hp === 1 || c.hp === 2))
            ? null
            : 'No 1-HP or 2-HP card in Discard to Return.',
        ops: [
          {
            op: 'FACTION_CUSTOM',
            handlerId: 'RA_RETURN_DISCARD_TO_DECK',
            payload: { count: 1, filter: 'HP_1_OR_2', destination: 'DECK_TOP' },
          },
        ],
      },
      {
        abilityId: 'ra007-r-return-minion-bury',
        label: 'R (Exh): Return Minion → Bury Self',
        activationType: 'EXH',
        allowedPhases: ['R'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          state.players[playerId].discard.some((c) => !c.isMpCard && isMinionCard(c))
            ? null
            : 'No Minion in Discard to Return.',
        ops: [
          {
            op: 'FACTION_CUSTOM',
            handlerId: 'RA_RETURN_DISCARD_TO_DECK',
            payload: { count: 1, filter: 'MINION', destination: 'DECK_TOP', burySelfAfter: true },
          },
        ],
      },
    ],
  },

  RA008: {
    cardId: 'RA008',
    // Acolyte:
    // (Auto): When drawn, gain and retain Living until discarded or destroyed
    // (Play): Discard 1, then Return 1 to your hand
    isLivingOnDraw: true,
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_ACOLYTE_PLAY' }],
  },

  RA009: {
    cardId: 'RA009',
    // Soul Arena:
    // (Play): Return 3
    // (Auto): The first time a minion is destroyed each turn, Return it to the top of its owner’s deck
    // E (Use): Return a card from your field to your hand, then obliterate this card
    onPlay: [
      {
        op: 'FACTION_CUSTOM',
        handlerId: 'RA_RETURN_DISCARD_TO_DECK',
        payload: { count: 3, destination: 'DECK_TOP' },
      },
    ],
    abilities: [
      {
        abilityId: 'ra009-e-return-obliterate',
        label: 'E (Use): Return Field Card to Hand → Obliterate Self',
        activationType: 'USE',
        allowedPhases: ['E'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          collectUnlockedBoardCards(state, (inst) => inst.controller === playerId).length >= 2
            ? null
            : 'Requires another unlocked card on your field to return.',
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_SOUL_ARENA_E_USE' }],
      },
    ],
    hooks: {
      onAnyCardDestroyed: ({ state, self, owner, destroyedInst, api }) => {
        if (self.effectsDisabled || !instIsMinion(destroyedInst)) return state;
        const optKey = `RA009_RET_${self.instanceId}`;
        if ((state.players[owner].optUsed[optKey] ?? 0) >= 1) return state;

        const baseCard = destroyedInst.mimicOriginalCard ?? destroyedInst.card;
        const trueOwner = baseCard.originalOwner ?? destroyedInst.owner ?? destroyedInst.controller;
        const idx = state.players[trueOwner].discard.findIndex(
          (c) => c.id === baseCard.id && Boolean(c.destroyedBeforeDiscard)
        );
        if (idx === -1) return state;

        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [owner]: {
              ...state.players[owner],
              optUsed: { ...state.players[owner].optUsed, [optKey]: 1 },
            },
          },
        };
        return returnFromDiscard(next, trueOwner, trueOwner, idx, 'DECK_TOP', api);
      },
    },
  },

  RA010: {
    cardId: 'RA010',
    // Skeletal Scholar:
    // (Auto): This card can’t be played while in a hand
    // (Play): Unexhaust this card
    // S (Auto): Draw 1 card
    // R (Exh): Draw 1 card
    onPlay: [{ op: 'UNEXHAUST_SELF' }],
    phaseAuto: {
      S: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
    },
    abilities: [
      {
        abilityId: 'ra010-r-draw',
        label: 'R (Exh): Draw 1',
        activationType: 'EXH',
        allowedPhases: ['R'],
        opt: true,
        ops: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
      },
    ],
    hooks: {
      canPlayFromHand: () => 'Skeletal Scholar cannot be played while in a hand.',
    },
  },

  RA011: {
    cardId: 'RA011',
    // Summoning Stone:
    // (Auto): Can’t be played if there are 10 or more cards in your discard
    // (Auto): If your deck runs out of cards, draw 2 cards, then Bury this card
    // R (Use): Reanimate a card with a combined HP and ATK of 3 or less
    abilities: [
      {
        abilityId: 'ra011-r-reanimate',
        label: 'R (Use): Reanimate (ATK + HP <= 3)',
        activationType: 'USE',
        allowedPhases: ['R'],
        opt: true,
        preValidate: ({ state, playerId }) => {
          const hasTarget = state.players[playerId].discard.some(
            (c) =>
              !c.isMpCard &&
              c.hp !== null &&
              (c.atk ?? 0) + c.hp <= 3 &&
              canReanimateCard(state, playerId, c).legal
          );
          return hasTarget ? null : 'No eligible card (ATK + HP <= 3) in Discard to Reanimate.';
        },
        ops: [
          {
            op: 'FACTION_CUSTOM',
            handlerId: 'RA_REANIMATE_FILTER',
            label: 'Reanimate (ATK+HP <= 3)',
            payload: { filter: 'ANY', maxSumAtkHp: 3 },
          },
        ],
      },
    ],
    hooks: {
      canPlayFromHand: ({ state, playerId }) => {
        if (state.players[playerId].discard.length >= 10) {
          return 'Summoning Stone cannot be played with 10 or more cards in your Discard.';
        }
        return null;
      },
      canPlayFromDiscard: ({ state, playerId }) => {
        if (state.players[playerId].discard.length >= 10) {
          return 'Summoning Stone cannot be played with 10 or more cards in your Discard.';
        }
        return null;
      },
      onOwnerDrewCard: ({ state, self, owner, api }) => {
        if (state.players[owner].deck.length > 0 || self.customFlags?.stoneTriggered) return state;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, stoneTriggered: true },
        }));
        next = api.drawCards(next, owner, 2, `${self.card.name} (Auto: deck ran out)`);
        if (next.stage !== 'GAME_OVER') {
          next = buryBoardInstance(next, owner, self.instanceId, api).state;
        }
        return next;
      },
      onOwnerDeckEmptied: ({ state, self, owner, api }) => {
        if (state.players[owner].deck.length > 0 || self.customFlags?.stoneTriggered) return state;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, stoneTriggered: true },
        }));
        next = api.drawCards(next, owner, 2, `${self.card.name} (Auto: deck ran out)`);
        if (next.stage !== 'GAME_OVER') {
          next = buryBoardInstance(next, owner, self.instanceId, api).state;
        }
        return next;
      },
      onCardBuried: ({ state, self, owner, fromZone, api }) => {
        if (self.instanceId.startsWith('buried-self:') || self.customFlags?.stoneTriggered) {
          return state;
        }
        if (fromZone !== 'DECK' || state.players[owner].deck.length > 0) return state;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, stoneTriggered: true },
        }));
        next = api.drawCards(next, owner, 2, `${self.card.name} (Auto: deck ran out)`);
        if (next.stage !== 'GAME_OVER') {
          next = buryBoardInstance(next, owner, self.instanceId, api).state;
        }
        return next;
      },
    },
  },

  RA012: {
    cardId: 'RA012',
    // Empathic Wanderer:
    // (Auto): When drawn, gain and retain Living until discarded or destroyed
    // (Auto): If this card is Buried from anywhere, you may Bury up to 2 from the top of your deck. You may Bury up to 2 more if this was instead Buried from the field
    // C (Auto): When this card attacks, Bury 1 from the top of each player’s decks
    isLivingOnDraw: true,
    hooks: {
      onCardBuried: ({ state, self, owner, buriedCard, fromZone, api }) => {
        if (!self.instanceId.startsWith('buried-self:') || buriedCard.id !== 'RA012') {
          return state;
        }
        const maxMill = fromZone === 'FIELD' ? 4 : 2;
        if (state.players[owner].deck.length === 0) return state;
        if (state.pendingPrompt) {
          return pushToResolutionQueue(
            state,
            owner,
            buriedCard,
            null,
            `${buriedCard.name} (Auto Bury)`,
            [
              {
                op: 'FACTION_CUSTOM',
                handlerId: 'RA_EMPATHIC_BURY_TRIGGER',
                payload: { maxMill, owner },
              },
            ]
          );
        }
        return api.runEffectOps(
          state,
          [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'RA_EMPATHIC_BURY_TRIGGER',
              payload: { maxMill, owner },
            },
          ],
          { actor: owner, sourceCard: buriedCard, sourceInstanceId: null }
        );
      },
      onAttackBegins: ({ state, attackerOwner, api }) => {
        let next = buryDeckTop(state, attackerOwner, 1, api, attackerOwner);
        if (next.stage !== 'GAME_OVER') {
          next = buryDeckTop(next, attackerOwner, 1, api, otherPlayer(attackerOwner));
        }
        return next;
      },
      onDirectAttackBegins: ({ state, attackerOwner, api }) => {
        let next = buryDeckTop(state, attackerOwner, 1, api, attackerOwner);
        if (next.stage !== 'GAME_OVER') {
          next = buryDeckTop(next, attackerOwner, 1, api, otherPlayer(attackerOwner));
        }
        return next;
      },
    },
  },

  RA013: {
    cardId: 'RA013',
    // Ancient Archer:
    // (Auto): This card can’t be played while in a hand
    // (Play): Unexhaust this card
    // R (Exh): Deal 1 damage to a target
    onPlay: [{ op: 'UNEXHAUST_SELF' }],
    abilities: [
      {
        abilityId: 'ra013-r-ping',
        label: 'R (Exh): Deal 1 DMG to Target',
        activationType: 'EXH',
        allowedPhases: ['R'],
        opt: true,
        ops: [{ op: 'DEAL_DAMAGE', amount: 1, filter: 'ANY_TARGET', maxTargets: 1 }],
      },
    ],
    hooks: {
      canPlayFromHand: () => 'Ancient Archer cannot be played while in a hand.',
    },
  },

  RA014: {
    cardId: 'RA014',
    // Phantom Estate:
    // (Auto): This card can’t be played while in a hand
    // R (Auto): Reanimate a minion with 2 or less ATK and 2 or less HP for free
    phaseAuto: {
      R: [
        {
          op: 'FACTION_CUSTOM',
          handlerId: 'RA_REANIMATE_FILTER',
          label: 'Reanimate <=2/<=2 Minion Free',
          payload: { filter: 'MINION', maxAtk: 2, maxHp: 2, free: true },
        },
      ],
    },
    hooks: {
      canPlayFromHand: () => 'Phantom Estate cannot be played while in a hand.',
    },
  },

  RA015: {
    cardId: 'RA015',
    // Cursed Ritualist:
    // (Auto): When drawn, gain and retain Living until discarded or destroyed
    // (Auto): When you Bury or discard cards from your hand, draw 1. OPT
    // R (Use): Discard X cards from your hand, then destroy a minion with X+1 HP
    isLivingOnDraw: true,
    abilities: [
      {
        abilityId: 'ra015-r-ritual',
        label: 'R (Use): Discard X → Destroy (X+1)-HP Minion',
        activationType: 'USE',
        allowedPhases: ['R'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_RITUALIST_R_USE' }],
      },
    ],
    hooks: {
      onCardBuried: ({ state, self, owner, fromZone, byPlayer, api }) => {
        if (self.instanceId.startsWith('buried-self:') || self.effectsDisabled) return state;
        if (fromZone !== 'HAND' || byPlayer !== owner) return state;
        const optKey = `RA015_DRAW_${self.instanceId}`;
        if ((state.players[owner].optUsed[optKey] ?? 0) >= 1) return state;
        let next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [owner]: {
              ...state.players[owner],
              optUsed: { ...state.players[owner].optUsed, [optKey]: 1 },
            },
          },
        };
        return api.drawCards(next, owner, 1, `${self.card.name} (Auto OPT)`);
      },
      onCardDiscarded: ({ state, self, owner, fromPlayer, fromZone, api }) => {
        if (self.effectsDisabled || fromZone !== 'HAND' || fromPlayer !== owner) return state;
        const optKey = `RA015_DRAW_${self.instanceId}`;
        if ((state.players[owner].optUsed[optKey] ?? 0) >= 1) return state;
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [owner]: {
              ...state.players[owner],
              optUsed: { ...state.players[owner].optUsed, [optKey]: 1 },
            },
          },
        };
        return api.drawCards(next, owner, 1, `${self.card.name} (Auto OPT)`);
      },
    },
  },

  RA016: {
    cardId: 'RA016',
    // Rune-Carved Cadaver:
    // (Auto): This card can’t be played while in a hand
    // (Auto): This card is immune to spells
    hooks: {
      canPlayFromHand: () => 'Rune-Carved Cadaver cannot be played while in a hand.',
      isImmuneToEffects: ({ context }) => isSpellCard(context.sourceCard),
    },
  },

  RA017: {
    cardId: 'RA017',
    // Soul Lantern:
    // (Play): Until your next Start phase, Bury the next Front minion played with 2 or less ATK
    // S (Auto): Bury 2 from the top of your deck
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_LANTERN_ARM' }],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_LANTERN_START_TICK' }],
    },
    hooks: {
      onOwnerPlayedCard: ({ state, self, playedInst, api }) => {
        if (!self.customFlags?.lanternArmed) return state;
        if (playedInst.row !== 'front' || !instIsMinion(playedInst)) return state;
        const atk = getEffectiveBoardAtk(state, playedInst.controller, playedInst);
        if (atk === null || atk > 2) return state;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, lanternArmed: false },
        }));
        return buryBoardInstance(next, self.controller, playedInst.instanceId, api).state;
      },
      onOpponentPlayedCard: ({ state, self, playedInst, api }) => {
        if (!self.customFlags?.lanternArmed) return state;
        if (playedInst.row !== 'front' || !instIsMinion(playedInst)) return state;
        const atk = getEffectiveBoardAtk(state, playedInst.controller, playedInst);
        if (atk === null || atk > 2) return state;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, lanternArmed: false },
        }));
        return buryBoardInstance(next, self.controller, playedInst.instanceId, api).state;
      },
    },
  },

  RA018: {
    cardId: 'RA018',
    // Altar of Desire:
    // (Auto): This card is immune to destruction and banish card effects. Lose the game when this card’s DUR reaches 0
    // R (Use): Shuffle your deck and discard together, then draw 3
    // R (Exh): Bury your deck, then Reanimate 1
    // R (Exh): Set your HP to 15
    abilities: [
      {
        abilityId: 'ra018-r-shuffle-draw3',
        label: 'R (Use): Shuffle Deck & Discard → Draw 3',
        activationType: 'USE',
        allowedPhases: ['R'],
        opt: true,
        preValidate: ({ state, playerId }) => {
          const p = state.players[playerId];
          const ownDisc = p.discard.filter((c) => !c.originalOwner || c.originalOwner === playerId).length;
          return p.deck.length + ownDisc >= 3
            ? null
            : 'Requires at least 3 owned cards across Deck + Discard.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_ALTAR_SHUFFLE_DRAW' }],
      },
      {
        abilityId: 'ra018-r-bury-deck-reanimate',
        label: 'R (Exh): Bury Your Deck → Reanimate 1',
        activationType: 'EXH',
        allowedPhases: ['R'],
        opt: true,
        preValidate: ({ state, playerId }) => {
          const p = state.players[playerId];
          return p.deck.length > 0 || p.discard.length > 0
            ? null
            : 'Both Deck and Discard are empty.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_ALTAR_BURY_DECK_REANIMATE' }],
      },
      {
        abilityId: 'ra018-r-hp15',
        label: 'R (Exh): Set Your HP to 15',
        activationType: 'EXH',
        allowedPhases: ['R'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_ALTAR_SET_HP_15' }],
      },
    ],
    hooks: {
      immuneToDestroyEffects: true,
      isImmuneToEffects: ({ context, isDamageEffect }) => {
        if (isDamageEffect) return false;
        const srcId = context.sourceCard.id;
        if (
          srcId === 'CN051' ||
          srcId === 'SR027' ||
          srcId === 'RA029' ||
          srcId === 'ZL008' ||
          srcId === 'ZL015' ||
          srcId === 'ZL024' ||
          srcId === 'MC007'
        ) {
          return true;
        }
        return /\bbanish\b/i.test(context.sourceCard.effects ?? '');
      },
      onZeroDurOverride: ({ state, self, owner }) => {
        if (self.currentDur === null || self.currentDur > 0) {
          return { state, handled: false };
        }
        const next = markPlayerDefeated(
          state,
          owner,
          `${self.card.name}'s DUR reached 0 (Altar of Desire loss condition).`
        );
        return { state: next, handled: true };
      },
    },
  },

  RA019: {
    cardId: 'RA019',
    // Returned Demolitionist:
    // (Auto): This card can’t be played while in a hand
    // (Play): Bury a building you control and a building your opponent controls
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'RA_BURY_BUILDING', payload: { side: 'OWN' } },
      { op: 'FACTION_CUSTOM', handlerId: 'RA_BURY_BUILDING', payload: { side: 'OPPONENT' } },
    ],
    hooks: {
      canPlayFromHand: () => 'Returned Demolitionist cannot be played while in a hand.',
    },
  },

  // RA020 Lonely Visage is Textless

  RA021: {
    cardId: 'RA021',
    // Restless Ghost:
    // S (Dis): Bury 2 to Reanimate this card
    // D (Exh): Draw 1, then Bury 1 from your hand
    // R (Auto): Gain 1 ATK and lose 1 HP
    phaseAuto: {
      R: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_RESTLESS_GHOST_R_AUTO' }],
    },
    abilities: [
      {
        abilityId: 'ra021-s-dis-reanimate',
        label: 'S (Dis): Bury 2 → Reanimate Self',
        activationType: 'DIS',
        allowedPhases: ['S'],
        opt: true,
        preValidate: ({ state, playerId, card }) => {
          const p = state.players[playerId];
          const effCost = getEffectivePlayCost(state, p, card);
          if (p.hand.length < 2 + effCost.reanimatorBury) {
            return `Requires ${2 + effCost.reanimatorBury} cards in hand (2 for S (Dis) + B${effCost.reanimatorBury} cost).`;
          }
          const check = canReanimateCard(state, playerId, card, { free: true });
          if (!check.legal) return check.reason;
          return null;
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_RESTLESS_GHOST_DIS' }],
      },
      {
        abilityId: 'ra021-d-draw-bury',
        label: 'D (Exh): Draw 1 → Bury 1 from Hand',
        activationType: 'EXH',
        allowedPhases: ['D'],
        opt: true,
        ops: [
          { op: 'DRAW_CARDS', count: 1, target: 'actor' },
          { op: 'FACTION_CUSTOM', handlerId: 'RA_BURY_FROM_HAND', payload: { count: 1, target: 'actor' } },
        ],
      },
    ],
  },

  RA022: {
    cardId: 'RA022',
    // Wandering Spirit:
    // (Play): Draw 1
    // R (Auto): Draw 1, then let your opponent Return a card to their hand
    // E (Use): Bury 2 from the top of your deck, then transfer control of this card to your opponent and move it to an empty Front slot on their field
    onPlay: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
    phaseAuto: {
      R: [
        { op: 'DRAW_CARDS', count: 1, target: 'actor' },
        { op: 'FACTION_CUSTOM', handlerId: 'RA_WANDERING_OPP_RETURN' },
      ],
    },
    abilities: [
      {
        abilityId: 'ra022-e-transfer',
        label: 'E (Use): Bury 2 Deck Top → Give Control to Opponent',
        activationType: 'USE',
        allowedPhases: ['E'],
        opt: true,
        preValidate: ({ state, playerId }) => {
          const opp = otherPlayer(playerId);
          const hasOpenOppFront = state.players[opp].frontSlots.some(
            (s, idx) => s === null && !isSlotLocked(state, opp, 'front', idx)
          );
          return hasOpenOppFront ? null : 'Opponent has no empty unlocked Front slot.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_WANDERING_TRANSFER' }],
      },
    ],
  },

  RA023: {
    cardId: 'RA023',
    // Nosy Neighbor:
    // (Auto): When drawn, gain and retain Living until discarded or destroyed
    // (Play): Reveal a card in your opponent’s hand. You may then discard it. If you do, your opponent may then reveal the top card of their deck and then draw it
    isLivingOnDraw: true,
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_NOSY_NEIGHBOR_PLAY' }],
  },

  RA024: {
    cardId: 'RA024',
    // Raving Madman:
    // (Auto): When drawn, gain and retain Living until discarded or destroyed
    // (Play): Deal 1 damage to up to 2 minions on your opponent’s field, then deal 1 damage to a minion on your field
    isLivingOnDraw: true,
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'RA_DEAL_1_UP_TO_2_OPP_MINIONS' },
      { op: 'DEAL_DAMAGE', amount: 1, filter: 'OWN_MINION', minTargets: 1, maxTargets: 1 },
    ],
  },

  RA025: {
    cardId: 'RA025',
    // Embalmed King:
    // (Auto): All your non-Reanimator cards now have an alternate cost of Bury X where their average cost rounded down is equal to X
    // E (Use): Reanimate a card from your opponent’s discard onto your field. Take damage equal to that card’s average cost rounded down instead of paying that cost. Deal damage to this card’s controller for each damage deal past 0 to this card this way
    abilities: [
      {
        abilityId: 'ra025-e-steal-reanimate',
        label: 'E (Use): Reanimate from Opp Discard (HP cost = Avg Cost)',
        activationType: 'USE',
        allowedPhases: ['E'],
        opt: true,
        preValidate: ({ state, playerId }) => {
          const opp = otherPlayer(playerId);
          const hasValid = state.players[opp].discard.some(
            (c) =>
              !c.isMpCard &&
              canReanimateCard(state, playerId, c, { free: true, fromOpponentDiscard: true }).legal
          );
          return hasValid
            ? null
            : "No eligible card in opponent's Discard to Reanimate onto your field.";
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_EMBALMED_KING_E_USE' }],
      },
    ],
    hooks: {
      getAlternateHandCost: ({ state, playerId, card }) => {
        if (card.faction === 'Reanimators') return null;
        const zalTax = validateLoyalty(state.players[playerId].loyalty).zalTax;
        return { kind: 'BURY', amount: computeCardAverageCost(card, zalTax) };
      },
    },
  },

  RA026: {
    cardId: 'RA026',
    // Hardened Skeleton:
    // (Auto): Take one less damage from battle
    // R (Use): Bury 1 from your hand to heal all missing HP
    abilities: [
      {
        abilityId: 'ra026-r-heal',
        label: 'R (Use): Bury 1 from Hand → Heal All Missing HP',
        activationType: 'USE',
        allowedPhases: ['R'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          state.players[playerId].hand.length >= 1 ? null : 'Requires at least 1 card in hand to Bury.',
        ops: [
          { op: 'FACTION_CUSTOM', handlerId: 'RA_BURY_FROM_HAND', payload: { count: 1, target: 'actor' } },
          { op: 'FACTION_CUSTOM', handlerId: 'RA_HEAL_SELF_FULL' },
        ],
      },
    ],
    hooks: {
      getIncomingDamageReduction: ({ options }) => (options?.isBattleDamage ? 1 : 0),
    },
  },

  RA027: {
    cardId: 'RA027',
    // Necronomicon:
    // (Auto): The next time you would Return a card, [(Exh): Return that card to your hand instead]
    // S (Use): Reanimate a minion with 3 or less ATK and 1 or less HP, then Bury this card
    // G (Use): Return 1. You may Return 1 from your oblivion instead, but you must then Bury this card
    abilities: [
      {
        abilityId: 'ra027-s-reanimate',
        label: 'S (Use): Reanimate Minion (<=3 ATK, <=1 HP) → Bury Self',
        activationType: 'USE',
        allowedPhases: ['S'],
        opt: true,
        preValidate: ({ state, playerId }) => {
          const hasValid = state.players[playerId].discard.some(
            (c) =>
              !c.isMpCard &&
              isMinionCard(c) &&
              (c.atk ?? 0) <= 3 &&
              c.hp !== null &&
              c.hp <= 1 &&
              canReanimateCard(state, playerId, c).legal
          );
          return hasValid ? null : 'No eligible minion (<=3 ATK, <=1 HP) in Discard to Reanimate.';
        },
        ops: [
          {
            op: 'FACTION_CUSTOM',
            handlerId: 'RA_REANIMATE_FILTER',
            label: 'Reanimate Minion (<=3/<=1)',
            payload: { filter: 'MINION', maxAtk: 3, maxHp: 1 },
          },
          { op: 'FACTION_CUSTOM', handlerId: 'RA_BURY_SELF' },
        ],
      },
      {
        abilityId: 'ra027-g-return',
        label: 'G (Use): Return 1 (or from Oblivion & Bury Self)',
        activationType: 'USE',
        allowedPhases: ['G'],
        opt: true,
        preValidate: ({ state, playerId }) => {
          const p = state.players[playerId];
          return p.discard.some((c) => !c.isMpCard) || p.oblivion.length > 0
            ? null
            : 'No cards in Discard or Oblivion to Return.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_NECRONOMICON_G_USE', label: 'Return 1' }],
      },
    ],
    hooks: {
      onReturnFromDiscardIntercept: ({ state, self, owner, api }) => {
        if (self.exhausted || self.effectsDisabled || isBoardCardInactive(self)) return null;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          exhausted: true,
        }));
        next = api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Auto Exh): intercepted Return → returning card to Hand instead!`
        );
        return { state: next, toHandInstead: true };
      },
    },
  },

  RA028: {
    cardId: 'RA028',
    // Desecrated Grounds:
    // (Auto): When a player takes damage, they must Bury 1 from their hand. OPT
    // C (Auto): Lower by 1 the ATK of all minions during battles (can’t go lower than 0)
    hooks: {
      modifyGlobalBoardAtk: ({ state, target }) => {
        const inBattle =
          Boolean(state.inActiveBattle) ||
          state.replyChain.items.some(
            (i) => i.kind === 'DECLARE_ATTACK' || i.kind === 'FINALIZE_BATTLE'
          );
        if (inBattle && instIsMinion(target)) return -1;
        return 0;
      },
      onPlayerTookDamage: ({ state, self, owner, damagedPlayer, amount, api }) => {
        if (amount <= 0 || self.effectsDisabled || isBoardCardInactive(self)) return state;
        const optKey = `RA028_DMG_${self.instanceId}`;
        if ((state.players[owner].optUsed[optKey] ?? 0) >= 1) return state;
        if (state.players[damagedPlayer].hand.length === 0) return state;

        let next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [owner]: {
              ...state.players[owner],
              optUsed: { ...state.players[owner].optUsed, [optKey]: 1 },
            },
          },
        };
        if (next.players[damagedPlayer].hand.length === 1) {
          return buryFromHand(next, damagedPlayer, [0], api);
        }
        const op: EffectOp = {
          op: 'FACTION_CUSTOM',
          handlerId: 'RA_DESECRATED_DMG_BURY',
          payload: { damagedPlayer },
        };
        if (next.pendingPrompt) {
          return pushToResolutionQueue(
            next,
            damagedPlayer,
            self.card,
            self.instanceId,
            `${self.card.name} (Auto Bury)`,
            [op]
          );
        }
        return api.runEffectOps(next, [op], {
          actor: damagedPlayer,
          sourceCard: self.card,
          sourceInstanceId: self.instanceId,
        });
      },
    },
  },

  RA029: {
    cardId: 'RA029',
    // Final Resting Place:
    // (Play): Banish to under this card another card from the field or a discard
    // (Auto): The card banished by this card can’t be removed from banishment by any card but this one
    // (Auto): Return the banished card to its owner’s hand if this card is destroyed
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_FINAL_RESTING_PLAY' }],
    hooks: {
      onBeforeLeaveField: ({ state, self, isDestroy, api }) => {
        // RA029 explicit rule: return to owner's hand ONLY if destroyed;
        // non-destroy leaves follow Banish (GenKeywords #17) via releaseBanishedUnder.
        if (!isDestroy || self.banishedUnder.length === 0) return state;

        let next = state;
        const entries = [...self.banishedUnder];
        next = api.updateBoardInstance(next, self.instanceId, (inst) => ({
          ...inst,
          banishedUnder: [],
        }));
        for (const entry of entries) {
          const destOwner = entry.originalOwner;
          const destP = next.players[destOwner];
          const reverted = revertCardToOriginalFace({ ...entry.card, originalOwner: destOwner });
          const withLiving = applyLivingOnNonDrawHandEntry(reverted, destP);
          next = {
            ...next,
            players: {
              ...next.players,
              [destOwner]: {
                ...destP,
                hand: [...destP.hand, withLiving],
              },
            },
          };
          next = api.pushEvent(
            next,
            destOwner,
            'EFFECT',
            `${self.card.name} destroyed: returned banished ${withLiving.name} to ${destP.name}'s hand.`
          );
        }
        return next;
      },
    },
  },

  RA030: {
    cardId: 'RA030',
    // Ominous Sign:
    // (Play): Have all players Bury 1 card from their hand
    // (Auto): When this card is destroyed, both players destroy a minion on their field to draw 1
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'RA_BURY_FROM_HAND', payload: { target: 'all', count: 1 } }],
    hooks: {
      onDestroyed: ({ state, self, owner, api }) => {
        const p1 = state.activePlayer;
        const p2 = otherPlayer(p1);
        const ops: EffectOp[] = [
          { op: 'FACTION_CUSTOM', handlerId: 'RA_OMINOUS_SIGN_DESTROYED', payload: { playerId: p1 } },
          { op: 'FACTION_CUSTOM', handlerId: 'RA_OMINOUS_SIGN_DESTROYED', payload: { playerId: p2 } },
        ];
        if (state.pendingPrompt) {
          return pushToResolutionQueue(
            state,
            owner,
            self.card,
            self.instanceId,
            `${self.card.name} (Auto)`,
            ops
          );
        }
        return api.runEffectOps(state, ops, {
          actor: owner,
          sourceCard: self.card,
          sourceInstanceId: self.instanceId,
        });
      },
    },
  },
};
