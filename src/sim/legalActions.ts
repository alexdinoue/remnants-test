import { isCrowdMember } from '../engine/arena';
import { collectMpCostCandidates } from '../engine/costs';
import { getEffectiveLoyalty, hasFactionAccess } from '../engine/factionAccess';
import { getPlayerFactionEffects } from '../engine/factionEffects';
import {
  computePayDiscountForCard,
  getEffectiveSpd,
  isCardRepliable,
  parseCardCost,
  parseObliterateCost,
  validateCardPlay,
  validateLoyalty,
} from '../engine/factions';
import {
  getBoardCardActivations,
  getBoardCardAttackReadiness,
  getHandCardActivations,
} from '../engine/harnessHelpers';
import {
  canReplyWithSpeed,
  getAttackLegality,
  getOblivionAbilitiesForCard,
  isSlotLocked,
  otherPlayer,
} from '../engine/reducer';
import type {
  BoardRow,
  CardDefinition,
  MatchAction,
  MatchState,
  PlayerId,
  PromptCandidate,
} from '../engine/types';

export interface LegalActionsResult {
  actor: PlayerId | null;
  actions: MatchAction[];
}

/**
 * Generates bounded index subsets of size `count` from `[0..n-1]` so bots never hit
 * combinatorial blowups on large hands or multi-target prompts.
 */
function generateBoundedSubsets(n: number, count: number, maxSubsets = 12): number[][] {
  if (count <= 0) return [[]];
  if (count > n) return [];
  if (count === n) {
    return [Array.from({ length: n }, (_, i) => i)];
  }
  if (count === 1) {
    return Array.from({ length: Math.min(n, maxSubsets) }, (_, i) => [i]);
  }

  const results: number[][] = [];
  const current: number[] = [];

  const backtrack = (start: number) => {
    if (results.length >= maxSubsets) return;
    if (current.length === count) {
      results.push([...current]);
      return;
    }
    const remainingNeeded = count - current.length;
    for (let i = start; i <= n - remainingNeeded; i++) {
      current.push(i);
      backtrack(i + 1);
      current.pop();
      if (results.length >= maxSubsets) return;
    }
  };

  backtrack(0);

  // Also include the reverse-end slice (highest indices) if not already present,
  // which helps cover newer drawn cards when n is large.
  const tail = Array.from({ length: count }, (_, i) => n - count + i);
  if (!results.some((r) => r.every((v, idx) => v === tail[idx]))) {
    results.push(tail);
  }
  return results;
}

function enumerateCandidateIdSubsets(
  candidates: PromptCandidate[],
  minTargets: number,
  maxTargets: number,
  maxPerSize = 10
): string[][] {
  const results: string[][] = [];
  const hi = Math.min(maxTargets, candidates.length);
  const lo = Math.min(minTargets, hi);

  for (let size = lo; size <= hi; size++) {
    const idxSubsets = generateBoundedSubsets(candidates.length, size, maxPerSize);
    for (const subset of idxSubsets) {
      results.push(subset.map((idx) => candidates[idx].id));
    }
  }
  return results;
}

function getAllowedRowsForCard(card: CardDefinition): BoardRow[] {
  switch (card.region) {
    case 'Front':
    case 'Future':
      return ['front'];
    case 'Back':
    case 'Past':
      return ['back'];
    case 'Any':
    case 'None':
      return ['front', 'back'];
  }
}

function findFirstPlayableSlot(
  state: MatchState,
  playerId: PlayerId,
  row: BoardRow,
  allowExpand = false
): number | null {
  const p = state.players[playerId];
  const slots = row === 'front' ? p.frontSlots : p.backSlots;
  for (let i = 0; i < slots.length; i++) {
    if (slots[i] !== null) continue;
    if (isSlotLocked(state, playerId, row, i)) continue;
    const pendingOnStack = state.replyChain.items.some(
      (it) =>
        it.kind === 'PLAY_CARD' &&
        it.actor === playerId &&
        it.targetRow === row &&
        it.targetSlotIndex === i
    );
    if (!pendingOnStack) return i;
  }
  if (allowExpand) {
    const nextIdx = slots.length;
    const pendingOnStack = state.replyChain.items.some(
      (it) =>
        it.kind === 'PLAY_CARD' &&
        it.actor === playerId &&
        it.targetRow === row &&
        it.targetSlotIndex === nextIdx
    );
    if (!pendingOnStack) return nextIdx;
  }
  return null;
}

function canAffordHandPlayCosts(
  state: MatchState,
  playerId: PlayerId,
  handIndex: number,
  cardToPlay: CardDefinition,
  attachMpHandIndices: number[] = []
): boolean {
  const actorState = state.players[playerId];
  const loyaltyInfo = validateLoyalty(actorState.loyalty);
  const parsedCost = parseCardCost(cardToPlay, loyaltyInfo.zalTax);
  const payDiscount = computePayDiscountForCard(actorState, cardToPlay);
  const crossFactionPay = hasFactionAccess(actorState, 'Kingdom', 2) ? payDiscount : 0;

  const reservedSet = new Set<number>([handIndex, ...attachMpHandIndices]);
  let otherHandCount = actorState.hand.length - reservedSet.size;

  // Discard costs (Chronites CN or Zal Tax)
  let requiredDiscards = 0;
  if (cardToPlay.faction === 'Chronites' && parsedCost.chroniteCn > 0) {
    const reqCn = Math.max(0, parsedCost.chroniteCn - crossFactionPay);
    const cnFromPool = Math.min(actorState.resources.chroniteCn, reqCn);
    requiredDiscards = reqCn - cnFromPool;
  } else if (cardToPlay.faction === 'Zal' && (parsedCost.zalTax ?? 0) > 0) {
    requiredDiscards = Math.max(0, parsedCost.zalTax! - crossFactionPay);
  }
  if (requiredDiscards > otherHandCount) return false;
  otherHandCount -= requiredDiscards;

  // Obliterate cost (OB#)
  const requiredObliterates =
    cardToPlay.faction === 'Sorcerers'
      ? Math.max(0, parseObliterateCost(cardToPlay.cost) - crossFactionPay)
      : 0;
  if (requiredObliterates > otherHandCount) return false;

  // Sorcerers MP cost (after excluding handIndex, attachMpHandIndices, and reserved OB cards)
  if (cardToPlay.faction === 'Sorcerers' && parsedCost.sorcererMp > 0) {
    const reqMp = Math.max(0, parsedCost.sorcererMp - crossFactionPay);
    if (reqMp > 0) {
      const mpCandidates = collectMpCostCandidates(actorState, reservedSet);
      // If we also need to obliterate cards from hand, ensure enough total non-reserved hand/pool/reserve
      const nonMpOtherHand = actorState.hand.filter(
        (c, idx) => !reservedSet.has(idx) && !c.isMpCard
      ).length;
      const obShortfallFromNonMp = Math.max(0, requiredObliterates - nonMpOtherHand);
      if (mpCandidates.length - obShortfallFromNonMp < reqMp) {
        return false;
      }
    }
  }

  return true;
}

/**
 * Canonical Legal Action Enumerator for Match Mode simulations, bots, and fuzzers.
 * Determines who must act right now and enumerates valid MatchActions without duplicating rules.
 */
export function getLegalActions(
  state: MatchState,
  cardCatalog?: Map<string, CardDefinition>
): LegalActionsResult {
  if (state.stage === 'GAME_OVER' || state.stage === 'PRE_GAME') {
    return { actor: null, actions: [] };
  }

  // 1. Pending interactive prompt takes absolute precedence
  if (state.pendingPrompt) {
    const prompt = state.pendingPrompt;
    const actor = prompt.player;
    const actions: MatchAction[] = [];

    switch (prompt.kind) {
      case 'DISCARD_TO_HAND_LIMIT': {
        const handLen = state.players[actor].hand.length;
        const subsets = generateBoundedSubsets(handLen, prompt.requiredCount, 12);
        for (const handIndices of subsets) {
          actions.push({ type: 'RESOLVE_HAND_LIMIT_DISCARD', player: actor, handIndices });
        }
        return { actor, actions };
      }

      case 'CHOOSE_OPTION': {
        for (let i = 0; i < prompt.options.length; i++) {
          actions.push({
            type: 'RESOLVE_EFFECT_PROMPT',
            player: actor,
            selectedOptionIndex: i,
          });
        }
        return { actor, actions };
      }

      case 'SORCERERS_GS_CHOOSE_CARD': {
        for (const cand of prompt.candidates) {
          actions.push({
            type: 'RESOLVE_EFFECT_PROMPT',
            player: actor,
            selectedTargetIds: [cand.id],
          });
        }
        return { actor, actions };
      }

      case 'CHOOSE_TARGETS': {
        const idSubsets = enumerateCandidateIdSubsets(
          prompt.candidates,
          prompt.minTargets,
          prompt.maxTargets,
          12
        );
        for (const selectedTargetIds of idSubsets) {
          actions.push({
            type: 'RESOLVE_EFFECT_PROMPT',
            player: actor,
            selectedTargetIds,
          });
        }
        return { actor, actions };
      }

      case 'CHOOSE_COST_CARDS': {
        const idSubsets = enumerateCandidateIdSubsets(
          prompt.candidates,
          prompt.minTargets,
          prompt.maxTargets,
          10
        );
        for (const selectedTargetIds of idSubsets) {
          actions.push({
            type: 'RESOLVE_EFFECT_PROMPT',
            player: actor,
            selectedTargetIds,
          });
        }
        const contKind = prompt.continuation.kind;
        const isOptionalCancel =
          contKind === 'PLAY_FROM_HAND_DISCARD' ||
          contKind === 'PLAY_FROM_HAND_OBLITERATE' ||
          contKind === 'PLAY_FROM_HAND_MP' ||
          contKind === 'KINGDOM_E_DISCARD_LEVEL' ||
          contKind === 'SORCERERS_GR_3MP_DRAW' ||
          contKind === 'ATTACH_MP_BATCH' ||
          (contKind === 'DRAIN_SOURCES' &&
            prompt.continuation.mode?.kind === 'DECONSTRUCTOR_BOOST');
        if (isOptionalCancel || actions.length === 0) {
          actions.push({ type: 'CANCEL_COST_PROMPT', player: actor });
        }
        return { actor, actions };
      }
    }
  }

  // 2. Game Start Mulligan
  if (state.stage === 'MULLIGAN') {
    const actor = state.priorityPlayer;
    const hand = state.players[actor].hand;
    const actions: MatchAction[] = [{ type: 'SUBMIT_MULLIGAN', player: actor, handIndices: [] }];

    // Add high-cost mulligan option & full mulligan option & single-card mulligans
    const highCostIndices: number[] = [];
    hand.forEach((c, idx) => {
      const lvMatch = /^LV(\d+)$/i.exec(c.cost.trim());
      if (lvMatch && parseInt(lvMatch[1], 10) >= 3) {
        highCostIndices.push(idx);
      }
    });
    if (highCostIndices.length > 0 && highCostIndices.length < hand.length) {
      actions.push({ type: 'SUBMIT_MULLIGAN', player: actor, handIndices: highCostIndices });
    }
    if (hand.length > 0) {
      actions.push({
        type: 'SUBMIT_MULLIGAN',
        player: actor,
        handIndices: hand.map((_, i) => i),
      });
    }
    return { actor, actions };
  }

  // 3. Active match — either open Reply Chain or main turn window
  if (state.stage !== 'ACTIVE') {
    return { actor: null, actions: [] };
  }

  const isReply = state.replyChain.active;
  const actor: PlayerId = isReply ? state.priorityPlayer : state.activePlayer;
  const actorState = state.players[actor];
  const actions: MatchAction[] = [];

  if (isReply) {
    actions.push({ type: 'PASS_PRIORITY', player: actor });
  } else {
    actions.push({ type: 'ADVANCE_PHASE' });
  }

  // 3a. Play cards from hand (normal G/R or Repliable during Reply Chain)
  const canPlayNormal = !isReply && (state.phase === 'G' || state.phase === 'R');
  if (canPlayNormal || isReply) {
    const handMpIndices: number[] = [];
    actorState.hand.forEach((c, idx) => {
      if (c.isMpCard) handMpIndices.push(idx);
    });
    const hasSorcererAttachAccess = hasFactionAccess(actorState, 'Sorcerers', 0);

    // Deduplicate identical card plays from hand by card ID (first hand index for that card ID)
    const seenCardKeys = new Set<string>();

    actorState.hand.forEach((handCard, handIndex) => {
      if (handCard.isMpCard) return;

      const variants: Array<{ card: CardDefinition; playFutureSide: boolean }> = [
        { card: handCard, playFutureSide: false },
      ];
      if (
        hasFactionAccess(actorState, 'Chronites', 2) &&
        handCard.faction === 'Chronites' &&
        handCard.linkedCardId &&
        cardCatalog?.has(handCard.linkedCardId)
      ) {
        variants.push({
          card: cardCatalog.get(handCard.linkedCardId)!,
          playFutureSide: true,
        });
      }

      for (const { card: cardToPlay, playFutureSide } of variants) {
        const dedupeKey = `${cardToPlay.id}:${playFutureSide ? 'F' : 'P'}`;
        if (seenCardKeys.has(dedupeKey)) continue;

        if (isReply && !isCardRepliable(cardToPlay)) continue;
        const spd = getEffectiveSpd(cardToPlay, actorState.loyalty);
        if (!canReplyWithSpeed(state, spd).legal) continue;

        let emittedForCard = false;
        for (const row of getAllowedRowsForCard(cardToPlay)) {
          const allowExpand = row === 'back' && cardToPlay.faction === 'Arena';
          const slotIndex = findFirstPlayableSlot(state, actor, row, allowExpand);
          if (slotIndex === null) continue;

          const legality = validateCardPlay(cardToPlay, actorState, row, slotIndex, {
            fromHand: true,
          });
          if (!legality.legal) continue;

          if (canAffordHandPlayCosts(state, actor, handIndex, cardToPlay, [])) {
            actions.push({
              type: 'PLAY_FROM_HAND',
              player: actor,
              handIndex,
              row,
              slotIndex,
              ...(playFutureSide ? { playFutureSide: true } : {}),
            });
            emittedForCard = true;
          }

          // Sorcerers LR0: attach MP to a Sorcerer card as you play it (try attaching 1, 2, or up to 3 MP)
          if (
            hasSorcererAttachAccess &&
            cardToPlay.faction === 'Sorcerers' &&
            handMpIndices.length > 0
          ) {
            const availMp = handMpIndices.filter((idx) => idx !== handIndex);
            const attachSizes = Array.from(
              new Set([1, Math.min(2, availMp.length), Math.min(3, availMp.length)])
            ).filter((n) => n > 0 && n <= availMp.length);

            for (const attachCount of attachSizes) {
              const attachSlice = availMp.slice(0, attachCount);
              if (canAffordHandPlayCosts(state, actor, handIndex, cardToPlay, attachSlice)) {
                actions.push({
                  type: 'PLAY_FROM_HAND',
                  player: actor,
                  handIndex,
                  row,
                  slotIndex,
                  ...(playFutureSide ? { playFutureSide: true } : {}),
                  attachMpHandIndices: attachSlice,
                });
                emittedForCard = true;
              }
            }
          }
        }

        if (emittedForCard) {
          seenCardKeys.add(dedupeKey);
        }
      }
    });
  }

  // 3b. Hand abilities ((Hand))
  const seenHandAbilities = new Set<string>();
  actorState.hand.forEach((card, handIndex) => {
    const evals = getHandCardActivations(state, actor, card);
    for (const ev of evals) {
      if (!ev.activatableNow) continue;
      const key = `${card.id}:${ev.ability.abilityId}`;
      if (seenHandAbilities.has(key)) continue;
      seenHandAbilities.add(key);
      actions.push({
        type: 'ACTIVATE_HAND_ABILITY',
        player: actor,
        handIndex,
        abilityId: ev.ability.abilityId,
      });
    }
  });

  // 3c. Board abilities ((Use)/(Exh)) & Crowd Member exhaust (ignores Speed Floor!)
  for (const inst of [...actorState.frontSlots, ...actorState.backSlots]) {
    if (!inst) continue;
    if (isCrowdMember(inst)) {
      if (!inst.exhausted) {
        actions.push({
          type: 'EXHAUST_CROWD_MEMBER',
          player: actor,
          instanceId: inst.instanceId,
          resource: 'CHEER',
        });
        actions.push({
          type: 'EXHAUST_CROWD_MEMBER',
          player: actor,
          instanceId: inst.instanceId,
          resource: 'BOO',
        });
      }
      continue;
    }
    const evals = getBoardCardActivations(state, actor, inst);
    for (const ev of evals) {
      if (!ev.activatableNow) continue;
      actions.push({
        type: 'ACTIVATE_BOARD_ABILITY',
        player: actor,
        instanceId: inst.instanceId,
        abilityId: ev.ability.abilityId,
      });
    }
  }

  // 3d. Oblivion abilities ((Obl))
  const seenOblAbilities = new Set<string>();
  actorState.oblivion.forEach((card, oblivionIndex) => {
    const oblAbilities = getOblivionAbilitiesForCard(card);
    for (const ability of oblAbilities) {
      const key = `${card.id}:${ability.abilityId}`;
      if (seenOblAbilities.has(key)) continue;

      if (card.faction !== 'Zal') {
        const effLoyalty = getEffectiveLoyalty(actorState, card.faction);
        if ((card.loyaltyLevel ?? 0) > effLoyalty) continue;
      }
      if (isReply) {
        if (!ability.repliable) continue;
        if (ability.allowedPhases.length > 0 && !ability.allowedPhases.includes(state.phase)) {
          continue;
        }
      } else {
        if (!ability.allowedPhases.includes(state.phase)) continue;
      }
      const spd = getEffectiveSpd(card, actorState.loyalty);
      if (!canReplyWithSpeed(state, spd).legal) continue;
      const optKey = `obl:${card.id}:${ability.abilityId}`;
      if (ability.opt && (actorState.optUsed[optKey] ?? 0) >= 1) continue;
      if (ability.preValidate) {
        const err = ability.preValidate({
          state,
          playerId: actor,
          card,
          payDiscount: computePayDiscountForCard(actorState, card),
        });
        if (err) continue;
      }

      seenOblAbilities.add(key);
      actions.push({
        type: 'ACTIVATE_OBLIVION_ABILITY',
        player: actor,
        oblivionIndex,
        abilityId: ability.abilityId,
      });
    }
  });

  // 3e. Main-turn-only actions (not during Reply Chain)
  if (!isReply) {
    // Return faceup Sidelined opponent cards to Front during Group phase
    if (state.phase === 'G' && actorState.frontSlots.some((s) => s === null)) {
      for (const inst of actorState.backSlots) {
        if (inst && inst.customFlags?.sidelinedOpponentCard && !inst.exhausted) {
          actions.push({
            type: 'RETURN_SIDELINED_TO_FRONT',
            player: actor,
            instanceId: inst.instanceId,
          });
        }
      }
    }

    // Faction Rule actions (Kingdom S/E, Sorcerers 3MP Draw, Machines S, Arena D/G/R)
    const factionEffects = getPlayerFactionEffects(state, actor);
    for (const eff of factionEffects) {
      if (eff.status === 'READY' && eff.actionRuleId) {
        actions.push({
          type: 'ACTIVATE_FACTION_RULE',
          player: actor,
          ruleId: eff.actionRuleId,
        });
      }
    }

    // Sorcerers LR0 G/R actions (Hand->MP, Field->MP, Attach MP to 0-MP Sorcerer)
    if (
      (state.phase === 'G' || state.phase === 'R') &&
      hasFactionAccess(actorState, 'Sorcerers', 0)
    ) {
      // Hand -> MP (deduplicate by card id)
      const seenConvertIds = new Set<string>();
      actorState.hand.forEach((c, handIndex) => {
        if (c.isMpCard || seenConvertIds.has(c.id)) return;
        seenConvertIds.add(c.id);
        actions.push({
          type: 'CONVERT_HAND_CARD_TO_MP',
          player: actor,
          handIndex,
        });
      });

      // Field -> MP
      const fieldToMpRepeatable = hasFactionAccess(actorState, 'Sorcerers', 4);
      const fieldToMpUsed = (actorState.optUsed['SORCERERS_FIELD_TO_MP'] ?? 0) >= 1;
      if (fieldToMpRepeatable || !fieldToMpUsed) {
        for (const inst of [...actorState.frontSlots, ...actorState.backSlots]) {
          if (!inst) continue;
          if (isSlotLocked(state, actor, inst.row, inst.slotIndex)) continue;
          actions.push({
            type: 'CONVERT_BOARD_CARD_TO_MP',
            player: actor,
            instanceId: inst.instanceId,
          });
        }
      }

      // Attach MP batch to 0-MP Sorcerer board cards
      const handMpIndices: number[] = [];
      actorState.hand.forEach((c, idx) => {
        if (c.isMpCard) handMpIndices.push(idx);
      });
      if (handMpIndices.length > 0) {
        for (const inst of [...actorState.frontSlots, ...actorState.backSlots]) {
          if (!inst) continue;
          if (inst.card.faction !== 'Sorcerers') continue;
          if (inst.attachedMp.length > 0) continue;
          const sizes = Array.from(
            new Set([1, Math.min(2, handMpIndices.length), Math.min(3, handMpIndices.length)])
          ).filter((n) => n > 0 && n <= handMpIndices.length);
          for (const sz of sizes) {
            actions.push({
              type: 'ATTACH_MP_BATCH',
              player: actor,
              handIndices: handMpIndices.slice(0, sz),
              targetInstanceId: inst.instanceId,
            });
          }
        }
      }
    }

    // Combat phase attacks
    if (state.phase === 'C') {
      const opp = otherPlayer(actor);
      const oppState = state.players[opp];
      const targetPlayers: PlayerId[] = hasFactionAccess(actorState, 'Arena', 4)
        ? [opp, actor]
        : [opp];

      for (const inst of [...actorState.frontSlots, ...actorState.backSlots]) {
        if (!inst) continue;
        if (!getBoardCardAttackReadiness(state, actor, inst).canAttackNow) continue;

        // Direct player attack on opponent
        if (getAttackLegality(state, actor, inst.instanceId, opp, null).legal) {
          actions.push({
            type: 'DECLARE_ATTACK',
            player: actor,
            attackerInstanceId: inst.instanceId,
            targetPlayer: opp,
            targetInstanceId: null,
          });
        }

        // Card attacks
        for (const targetPlayer of targetPlayers) {
          const defState = targetPlayer === opp ? oppState : actorState;
          for (const targetInst of [...defState.frontSlots, ...defState.backSlots]) {
            if (!targetInst || targetInst.instanceId === inst.instanceId) continue;
            if (
              getAttackLegality(state, actor, inst.instanceId, targetPlayer, targetInst.instanceId)
                .legal
            ) {
              actions.push({
                type: 'DECLARE_ATTACK',
                player: actor,
                attackerInstanceId: inst.instanceId,
                targetPlayer,
                targetInstanceId: targetInst.instanceId,
              });
            }
          }
        }
      }
    }
  }

  return { actor, actions };
}
