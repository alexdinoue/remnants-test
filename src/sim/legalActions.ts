import { isCrowdMember } from '../engine/arena';
import { findOrExpandOverflowSlot } from '../engine/board';
import { getCardHooks, getEffectiveHooksForInstance } from '../engine/cards';
import { collectMpCostCandidates } from '../engine/costs';
import { hasFactionAccess } from '../engine/factionAccess';
import { getPlayerFactionEffects } from '../engine/factionEffects';
import {
  cardHasFaction,
  doesCardIgnoreSlotLimit,
  doesInstanceIgnoreSlotLimit,
  getEffectiveLoyalty,
  getEffectivePlayCost,
  getEffectiveSpdInState,
  getRowSlotCapacity,
  isCardCombatPlayable,
  isCardRepliable,
  validateCardPlay,
} from '../engine/factions';
import { getAbsorbableUnitCountForInstance } from '../engine/geneHunters';
import {
  getBoardCardActivations,
  getBoardCardAttackReadiness,
  getDiscardCardActivations,
  getHandCardActivations,
  getOblivionCardActivations,
} from '../engine/harnessHelpers';
import {
  getRemainingStoreCapacity,
  getTotalAvailableMachinePower,
} from '../engine/machines';
import {
  canReplyWithSpeed,
  findBoardInstance,
  getAttackLegality,
  isBoardCardInactive,
  isSlotLocked,
  otherPlayer,
} from '../engine/reducer';
import { getDeclaredFactionCount } from '../engine/zal';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  MatchAction,
  MatchState,
  PlayerId,
  PromptCandidate,
} from '../engine/types';
import { scoreDiscardToCrowdCandidate } from './ai/factions';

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

function findFirstPlayableRegularSlot(
  state: MatchState,
  playerId: PlayerId,
  row: BoardRow
): number | null {
  const p = state.players[playerId];
  const slots = row === 'front' ? p.frontSlots : p.backSlots;
  const cap = getRowSlotCapacity(state, p, row);
  const nonIgnoredOccupied = slots.filter(
    (s) => s !== null && !doesInstanceIgnoreSlotLimit(s, row)
  ).length;
  if (nonIgnoredOccupied >= cap) return null;
  for (let i = 0; i < cap; i++) {
    if ((slots[i] ?? null) !== null) continue;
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
  return null;
}

function getControlledAbsorbUnits(state: MatchState, playerId: PlayerId): number {
  let total = 0;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (const inst of [...p.frontSlots, ...p.backSlots]) {
      if (!inst || inst.controller !== playerId) continue;
      total += getAbsorbableUnitCountForInstance(inst);
    }
  }
  return total;
}

function canAffordHandPlayCosts(
  state: MatchState,
  playerId: PlayerId,
  handIndex: number,
  cardToPlay: CardDefinition,
  attachMpHandIndices: number[] = [],
  useAlternateCost = false,
  asPurityToken = false
): boolean {
  const actorState = state.players[playerId];
  const effCost = getEffectivePlayCost(state, actorState, cardToPlay, {
    useAlternateCost,
    asPurityToken,
  });

  const reservedSet = new Set<number>([handIndex, ...attachMpHandIndices]);
  let otherHandCount = actorState.hand.length - reservedSet.size;

  // Discard costs (Chronites CN minus set-aside/pool, Zal Tax, plus extra discard effects)
  const setAsideUsed = Math.min(actorState.chroniteSetAsideCards.length, effCost.chroniteCn);
  const remCn = effCost.chroniteCn - setAsideUsed;
  const cnFromPool = Math.min(actorState.resources.chroniteCn, remCn);
  const requiredDiscards = (remCn - cnFromPool) + (effCost.zalTax ?? 0) + effCost.extraDiscard;
  if (requiredDiscards > otherHandCount) return false;
  otherHandCount -= requiredDiscards;

  // Obliterate (OB#) & Bury (B#) hand costs
  const requiredObliterates = effCost.sorcererObliterate;
  const requiredBuries = effCost.reanimatorBury;
  if (requiredObliterates + requiredBuries > otherHandCount) return false;

  // Machine Power (pool + stored)
  if (effCost.machinePower > getTotalAvailableMachinePower(actorState)) return false;

  // Gene Hunters Absorb (A#)
  if (effCost.geneAbsorb > getControlledAbsorbUnits(state, playerId)) return false;

  // Sorcerers MP cost (after excluding handIndex, attachMpHandIndices, and reserved discards/OB/Bury cards)
  if (effCost.sorcererMp > 0) {
    const mpCandidates = collectMpCostCandidates(actorState, reservedSet);
    const nonMpOtherHand = actorState.hand.filter(
      (c, idx) => !reservedSet.has(idx) && !c.isMpCard
    ).length;
    const handCostShortfallFromMp = Math.max(
      0,
      requiredDiscards + requiredObliterates + requiredBuries - nonMpOtherHand
    );
    if (mpCandidates.length - handCostShortfallFromMp < effCost.sorcererMp) {
      return false;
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
        const titleLow = prompt.title.toLowerCase();
        // Ordered 2-card duel selection ("Choose 2 Cards to Duel" — 1st attacks 2nd):
        // Enumerate ordered cross-controller `[ownFighter, enemyTarget]` pairs FIRST so neither P1 nor P2
        // gets truncated to friendly-only pairs or reversed attacker order on crowded boards!
        if (
          prompt.minTargets === 2 &&
          prompt.maxTargets === 2 &&
          titleLow.includes('cards to duel')
        ) {
          const ownCands: PromptCandidate[] = [];
          const oppCands: PromptCandidate[] = [];
          for (const c of prompt.candidates) {
            if (c.ref.kind === 'BOARD_CARD') {
              const found = findBoardInstance(state, c.ref.instanceId);
              if (found && found.instance.controller === actor) {
                ownCands.push(c);
                continue;
              }
            }
            oppCands.push(c);
          }
          if ((ownCands.length > 0 && oppCands.length > 0) || oppCands.length >= 2) {
            for (const ownC of ownCands) {
              for (const oppC of oppCands) {
                if (actions.length >= 24) break;
                actions.push({
                  type: 'RESOLVE_EFFECT_PROMPT',
                  player: actor,
                  selectedTargetIds: [ownC.id, oppC.id],
                });
              }
              if (actions.length >= 24) break;
            }
            if (oppCands.length >= 2) {
              for (let i = 0; i < oppCands.length && actions.length < 42; i++) {
                for (let j = 0; j < oppCands.length && actions.length < 42; j++) {
                  if (i === j) continue;
                  actions.push({
                    type: 'RESOLVE_EFFECT_PROMPT',
                    player: actor,
                    selectedTargetIds: [oppCands[i].id, oppCands[j].id],
                  });
                }
              }
            }
            return { actor, actions };
          }
        }

        // Multi-target EXHAUST_TARGET (e.g., exhaust up to 3 <= 1 HP minions): place unexhausted enemy
        // targets ahead of friendly/already-exhausted minions so pure-enemy subsets are always enumerated!
        let orderedCandidates = prompt.candidates;
        if (prompt.activeOp.op === 'EXHAUST_TARGET' && prompt.maxTargets >= 2) {
          orderedCandidates = [...prompt.candidates].sort((a, b) => {
            const rank = (c: PromptCandidate): number => {
              if (c.ref.kind !== 'BOARD_CARD') return 2;
              const f = findBoardInstance(state, c.ref.instanceId);
              if (!f) return 3;
              if (f.instance.controller !== actor) {
                return f.instance.exhausted ? 1 : 0;
              }
              return 4;
            };
            return rank(a) - rank(b);
          });
        } else if (prompt.activeOp.op === 'PLAY_CROWD_MEMBERS_FROM_DISCARD') {
          const decl = getDeclaredFactionCount(state.players[actor]);
          orderedCandidates = [...prompt.candidates].sort((a, b) => {
            const rank = (c: PromptCandidate): number => {
              if (c.ref.kind !== 'DISCARD_INDEX') return -100;
              const card = state.players[c.ref.owner].discard[c.ref.index];
              return card ? scoreDiscardToCrowdCandidate(card, decl) : -100;
            };
            return rank(b) - rank(a);
          });
        }

        const maxPerSize =
          titleLow.includes('total hp =') || prompt.activeOp.op === 'EXHAUST_TARGET' ? 24 : 12;
        const idSubsets = enumerateCandidateIdSubsets(
          orderedCandidates,
          prompt.minTargets,
          prompt.maxTargets,
          maxPerSize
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
        const contKind = prompt.continuation.kind;
        if (prompt.continuation.kind === 'PLAY_FROM_HAND_ABSORB') {
          const contAction = prompt.continuation.action;
          const actorP = state.players[actor];
          const baseCard = actorP.hand[contAction.handIndex];
          const cardToPlay =
            contAction.playFutureSide &&
            baseCard?.linkedCardId &&
            cardCatalog?.has(baseCard.linkedCardId)
              ? cardCatalog.get(baseCard.linkedCardId)!
              : baseCard;
          const titleMatch = /\(A(\d+)\)/.exec(prompt.title);
          const requiredAbsorbs = cardToPlay
            ? getEffectivePlayCost(state, actorP, cardToPlay, {
                useAlternateCost: contAction.useAlternateCost,
                asPurityToken: contAction.asPurityToken,
              }).geneAbsorb
            : titleMatch
              ? parseInt(titleMatch[1], 10)
              : prompt.maxTargets;

          const unitsById = new Map<string, number>();
          for (const cand of prompt.candidates) {
            let units = 1;
            if (cand.ref.kind === 'BOARD_CARD') {
              const found = findBoardInstance(state, cand.ref.instanceId);
              if (found) units = getAbsorbableUnitCountForInstance(found.instance);
            }
            unitsById.set(cand.id, units);
          }

          // Compute minimum subset length that can actually reach `requiredAbsorbs`
          const sortedUnitsDesc = Array.from(unitsById.values()).sort((a, b) => b - a);
          let minReachLen = 0;
          let acc = 0;
          for (const u of sortedUnitsDesc) {
            acc += u;
            minReachLen += 1;
            if (acc >= requiredAbsorbs) break;
          }
          const effectiveMin =
            acc >= requiredAbsorbs
              ? Math.max(prompt.minTargets, minReachLen)
              : prompt.minTargets;

          // Place Husks / Drones / non-Crowd fodder ahead of unexhausted Crowd Members so subset caps
          // never hide non-Crowd Absorb combinations in Arena + Gene Hunters hybrids!
          const orderedAbsorbCandidates = [...prompt.candidates].sort((a, b) => {
            const rank = (c: PromptCandidate): number => {
              if (c.ref.kind !== 'BOARD_CARD') return 3;
              const f = findBoardInstance(state, c.ref.instanceId);
              if (!f) return 4;
              const inst = f.instance;
              if (inst.card.faceState === 'HUSK' || inst.card.faceState === 'DRONE') return 0;
              if (isCrowdMember(inst)) return inst.exhausted ? 2 : 5;
              return 1;
            };
            return rank(a) - rank(b);
          });

          const idSubsets = enumerateCandidateIdSubsets(
            orderedAbsorbCandidates,
            effectiveMin,
            prompt.maxTargets,
            10
          );
          for (const selectedTargetIds of idSubsets) {
            const totalUnits = selectedTargetIds.reduce(
              (sum, id) => sum + (unitsById.get(id) ?? 1),
              0
            );
            if (totalUnits < requiredAbsorbs) continue;
            actions.push({
              type: 'RESOLVE_EFFECT_PROMPT',
              player: actor,
              selectedTargetIds,
            });
          }
        } else {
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
        }
        const isOptionalCancel =
          contKind === 'PLAY_FROM_HAND_DISCARD' ||
          contKind === 'PLAY_FROM_HAND_OBLITERATE' ||
          contKind === 'PLAY_FROM_HAND_BURY' ||
          contKind === 'PLAY_FROM_HAND_ABSORB' ||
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

    // Add high-cost mulligan option, Sorcerers engine-keep partial mulligan, and full mulligan
    const highCostIndices: number[] = [];
    const sorcDiscardIndices: number[] = [];
    const isSorcererDeck = hasFactionAccess(state.players[actor], 'Sorcerers', 1, undefined, state);
    hand.forEach((c, idx) => {
      const lvMatch = /^LV(\d+)$/i.exec(c.cost.trim());
      if (lvMatch && parseInt(lvMatch[1], 10) >= 3) {
        highCostIndices.push(idx);
      }
      if (isSorcererDeck) {
        const nm = c.name.toLowerCase();
        const isCoreStarter =
          nm === 'mana battery' ||
          nm === 'overload' ||
          nm === 'conjure' ||
          nm === 'assistant' ||
          nm === 'siphon' ||
          nm === 'immortal construct' ||
          nm === 'reckless caster' ||
          nm === 'mana leech' ||
          nm === 'regenerate';
        if (!isCoreStarter) {
          sorcDiscardIndices.push(idx);
        }
      }
    });
    if (highCostIndices.length > 0 && highCostIndices.length < hand.length) {
      actions.push({ type: 'SUBMIT_MULLIGAN', player: actor, handIndices: highCostIndices });
    }
    if (
      sorcDiscardIndices.length > 0 &&
      sorcDiscardIndices.length < hand.length &&
      sorcDiscardIndices.join(',') !== highCostIndices.join(',')
    ) {
      actions.push({ type: 'SUBMIT_MULLIGAN', player: actor, handIndices: sorcDiscardIndices });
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

  // 2b. Chronites L4 Post-Mulligan GS (Use)
  if (state.stage === 'GS_USE') {
    if (state.replyChain.active) {
      return {
        actor: state.priorityPlayer,
        actions: [{ type: 'PASS_PRIORITY', player: state.priorityPlayer }],
      };
    }
    const actor = state.priorityPlayer;
    const actions: MatchAction[] = [{ type: 'PASS_GS_USE', player: actor }];
    const factionEffects = getPlayerFactionEffects(state, actor);
    for (const eff of factionEffects) {
      if (
        eff.status === 'READY' &&
        (eff.actionRuleId === 'CHRONITES_L4_GS_SET_ASIDE' ||
          eff.actionRuleId === 'ARENA_L1_GS_SIDELINE')
      ) {
        actions.push({
          type: 'ACTIVATE_FACTION_RULE',
          player: actor,
          ruleId: eff.actionRuleId,
        });
      }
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
    if (actorState.replyLockedForChain) {
      return { actor, actions };
    }
  } else {
    actions.push({ type: 'ADVANCE_PHASE' });
  }

  // 3a. Play cards from hand (normal G/R, C-playable cards during C, or Repliable during Reply Chain)
  const canPlayNormal = !isReply && (state.phase === 'G' || state.phase === 'R');
  const canPlayCombat = !isReply && state.phase === 'C';
  if (canPlayNormal || canPlayCombat || isReply) {
    const handMpIndices: number[] = [];
    actorState.hand.forEach((c, idx) => {
      if (c.isMpCard) handMpIndices.push(idx);
    });
    const hasSorcererAttachAccess = hasFactionAccess(actorState, 'Sorcerers', 0);
    const hasPurityGranter = (['P1', 'P2'] as PlayerId[]).some((pid) =>
      [...state.players[pid].frontSlots, ...state.players[pid].backSlots].some(
        (inst) =>
          inst !== null &&
          inst.controller === actor &&
          !inst.effectsDisabled &&
          !isBoardCardInactive(inst) &&
          (Boolean(inst.customFlags?.grantsPurityTokenPlay) ||
            getEffectiveHooksForInstance(inst).some((h) => Boolean(h.grantsPurityTokenPlay)))
      )
    );

    // Deduplicate identical card plays from hand by card ID (first hand index for that card ID)
    const seenCardKeys = new Set<string>();

    actorState.hand.forEach((handCard, handIndex) => {
      if (handCard.isMpCard) return;
      if (handCard.faceState === 'VOID' && !hasPurityGranter) return;

      const variants: Array<{ card: CardDefinition; playFutureSide: boolean }> = [
        { card: handCard, playFutureSide: false },
      ];
      if (
        handCard.faceState !== 'VOID' &&
        hasFactionAccess(actorState, 'Chronites', 2) &&
        cardHasFaction(handCard, 'Chronites') &&
        handCard.linkedCardId &&
        cardCatalog?.has(handCard.linkedCardId)
      ) {
        variants.push({
          card: cardCatalog.get(handCard.linkedCardId)!,
          playFutureSide: true,
        });
      }

      for (const { card: cardToPlay, playFutureSide } of variants) {
        const hasAltCost =
          cardToPlay.faceState !== 'VOID' &&
          (['P1', 'P2'] as PlayerId[]).some((pid) => {
            const p = state.players[pid];
            return [...p.frontSlots, ...p.backSlots].some((inst) => {
              if (!inst || inst.controller !== actor || inst.effectsDisabled) return false;
              const altHook = getCardHooks(inst.card)?.getAlternateHandCost;
              return Boolean(altHook?.({ state, playerId: actor, card: cardToPlay }));
            });
          });

        const lacksLoyaltyForPurity =
          cardToPlay.faction !== 'Zal' &&
          !cardToPlay.l0Override &&
          (cardToPlay.loyaltyLevel ?? 0) > getEffectiveLoyalty(actorState, cardToPlay.faction);

        const playModes: Array<{ useAlternateCost: boolean; asPurityToken: boolean }> = [];
        if (cardToPlay.faceState !== 'VOID') {
          playModes.push({ useAlternateCost: false, asPurityToken: false });
          if (hasAltCost) {
            playModes.push({ useAlternateCost: true, asPurityToken: false });
          }
        }
        if (hasPurityGranter && (cardToPlay.faceState === 'VOID' || lacksLoyaltyForPurity)) {
          playModes.push({ useAlternateCost: false, asPurityToken: true });
        }

        for (const { useAlternateCost, asPurityToken } of playModes) {
          const modeTag = asPurityToken ? 'PURITY' : useAlternateCost ? 'ALT' : 'STD';
          const dedupeKey = `${cardToPlay.id}:${playFutureSide ? 'F' : 'P'}:${modeTag}`;
          if (seenCardKeys.has(dedupeKey)) continue;

          if (isReply && !isCardRepliable(cardToPlay)) continue;
          if (!isReply && state.phase === 'C' && !isCardCombatPlayable(cardToPlay)) continue;
          const spd = getEffectiveSpdInState(state, cardToPlay, actor);
          if (!canReplyWithSpeed(state, spd).legal) continue;

          let emittedForCard = false;
          const allowedRows: BoardRow[] = asPurityToken
            ? ['front']
            : getAllowedRowsForCard(cardToPlay);

          for (const row of allowedRows) {
            const cardIgnoresLimit = Boolean(
              !asPurityToken && doesCardIgnoreSlotLimit(cardToPlay, row)
            );
            const slotIndex = cardIgnoresLimit
              ? findOrExpandOverflowSlot(state, actor, row, { excludePendingStack: true }).slotIndex
              : findFirstPlayableRegularSlot(state, actor, row);
            if (slotIndex === null) continue;

            const legality = validateCardPlay(cardToPlay, actorState, row, slotIndex, {
              fromHand: true,
              state,
              useAlternateCost,
              asPurityToken,
            });
            if (!legality.legal) continue;

            if (
              canAffordHandPlayCosts(
                state,
                actor,
                handIndex,
                cardToPlay,
                [],
                useAlternateCost,
                asPurityToken
              )
            ) {
              actions.push({
                type: 'PLAY_FROM_HAND',
                player: actor,
                handIndex,
                row,
                slotIndex,
                ...(playFutureSide ? { playFutureSide: true } : {}),
                ...(useAlternateCost ? { useAlternateCost: true } : {}),
                ...(asPurityToken ? { asPurityToken: true } : {}),
              });
              emittedForCard = true;
            }

            // Sorcerers LR0: attach MP to a Sorcerer card as you play it (support 1..5 MP & max for big payoffs)
            if (
              !useAlternateCost &&
              !asPurityToken &&
              hasSorcererAttachAccess &&
              cardHasFaction(cardToPlay, 'Sorcerers') &&
              handMpIndices.length > 0
            ) {
              const availMp = handMpIndices.filter((idx) => idx !== handIndex);
              const attachSizes = Array.from(
                new Set([
                  1,
                  Math.min(2, availMp.length),
                  Math.min(3, availMp.length),
                  Math.min(4, availMp.length),
                  Math.min(5, availMp.length),
                  availMp.length,
                ])
              ).filter((n) => n > 0 && n <= availMp.length);

              for (const attachCount of attachSizes) {
                const attachSlice = availMp.slice(0, attachCount);
                if (
                  canAffordHandPlayCosts(
                    state,
                    actor,
                    handIndex,
                    cardToPlay,
                    attachSlice,
                    false,
                    false
                  )
                ) {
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
      }
    });
  }

  // 3b. Hand abilities ((Hand))
  const seenHandAbilities = new Set<string>();
  actorState.hand.forEach((card, handIndex) => {
    const evals = getHandCardActivations(state, actor, card, cardCatalog);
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

  // 3c. Board abilities ((Use)/(Exh)) & deduplicated Crowd Member exhaust across both boards (controller === actor)
  // Emit a single canonical unexhausted Crowd Member (lowest hidden Headline value first so hidden
  // bomb minions stay unexhausted until last, eliminating 2*N duplicate Crowd actions on wide boards!).
  const actorDeclCount = getDeclaredFactionCount(actorState);
  let bestReadyCrowdToTap: BoardCardInstance | null = null;
  let bestReadyCrowdHeadlineScore = Infinity;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const boardP = state.players[pid];
    for (const inst of [...boardP.frontSlots, ...boardP.backSlots]) {
      if (!inst || inst.controller !== actor) continue;
      if (isCrowdMember(inst)) {
        if (!inst.exhausted) {
          const under = inst.card.originalFace ?? inst.card;
          const hlScore = scoreDiscardToCrowdCandidate(under, actorDeclCount);
          if (hlScore < bestReadyCrowdHeadlineScore) {
            bestReadyCrowdHeadlineScore = hlScore;
            bestReadyCrowdToTap = inst;
          }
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
  }
  if (bestReadyCrowdToTap) {
    actions.push({
      type: 'EXHAUST_CROWD_MEMBER',
      player: actor,
      instanceId: bestReadyCrowdToTap.instanceId,
      resource: 'CHEER',
    });
    actions.push({
      type: 'EXHAUST_CROWD_MEMBER',
      player: actor,
      instanceId: bestReadyCrowdToTap.instanceId,
      resource: 'BOO',
    });
  }

  // 3d. Oblivion abilities ((Obl))
  const seenOblAbilities = new Set<string>();
  actorState.oblivion.forEach((card, oblivionIndex) => {
    const evals = getOblivionCardActivations(state, actor, card, cardCatalog);
    for (const ev of evals) {
      if (!ev.activatableNow) continue;
      const key = `${card.id}:${ev.ability.abilityId}`;
      if (seenOblAbilities.has(key)) continue;
      seenOblAbilities.add(key);
      actions.push({
        type: 'ACTIVATE_OBLIVION_ABILITY',
        player: actor,
        oblivionIndex,
        abilityId: ev.ability.abilityId,
      });
    }
  });

  // 3d2. Discard abilities ((Dis))
  const seenDisAbilities = new Set<string>();
  actorState.discard.forEach((card, discardIndex) => {
    const evals = getDiscardCardActivations(state, actor, card, cardCatalog);
    for (const ev of evals) {
      if (!ev.activatableNow) continue;
      const key = `${card.id}:${ev.ability.abilityId}`;
      if (seenDisAbilities.has(key)) continue;
      seenDisAbilities.add(key);
      actions.push({
        type: 'ACTIVATE_DISCARD_ABILITY',
        player: actor,
        discardIndex,
        abilityId: ev.ability.abilityId,
      });
    }
  });

  // 3e. Main-turn-only actions (not during Reply Chain)
  if (!isReply) {
    // Return faceup Sidelined opponent cards to Front during Group phase
    const frontCap = getRowSlotCapacity(state, actorState, 'front');
    const hasOpenRegularFront = Array.from({ length: frontCap }, (_, i) => i).some(
      (i) => (actorState.frontSlots[i] ?? null) === null && !isSlotLocked(state, actor, 'front', i)
    );
    if (state.phase === 'G' && hasOpenRegularFront) {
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
        if (c.isMpCard || c.faceState === 'VOID' || seenConvertIds.has(c.id)) return;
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
            new Set([
              1,
              Math.min(2, handMpIndices.length),
              Math.min(3, handMpIndices.length),
              Math.min(4, handMpIndices.length),
              Math.min(5, handMpIndices.length),
              handMpIndices.length,
            ])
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

    // Machines LR0: transfer Power only when MCR01 Store enter/leave/Power-creation window is open
    if (
      (state.phase === 'G' || state.phase === 'R') &&
      actorState.resources.machinePower > 0 &&
      Boolean(actorState.machineStoreWindowOpen) &&
      hasFactionAccess(actorState, 'Machines', 0)
    ) {
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const bp = state.players[pid];
        for (const inst of [...bp.frontSlots, ...bp.backSlots]) {
          if (!inst || inst.controller !== actor) continue;
          const remCap = getRemainingStoreCapacity(inst);
          if (remCap > 0) {
            actions.push({
              type: 'TRANSFER_MACHINE_POWER',
              player: actor,
              fromInstanceId: 'POOL',
              toInstanceId: inst.instanceId,
              amount: Math.min(actorState.resources.machinePower, remCap),
            });
          }
        }
      }
    }

    // Combat phase attacks
    if (state.phase === 'C') {
      const opp = otherPlayer(actor);
      const targetPlayers: PlayerId[] = hasFactionAccess(actorState, 'Arena', 4)
        ? [opp, actor]
        : [opp];

      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const boardP = state.players[pid];
        for (const inst of [...boardP.frontSlots, ...boardP.backSlots]) {
          if (!inst || inst.controller !== actor) continue;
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

          // Card attacks across both boards (supports foreign-field occupiesOpponentField targets)
          for (const targetPlayer of targetPlayers) {
            for (const defPid of ['P1', 'P2'] as PlayerId[]) {
              const defBoardP = state.players[defPid];
              for (const targetInst of [...defBoardP.frontSlots, ...defBoardP.backSlots]) {
                if (
                  !targetInst ||
                  targetInst.controller !== targetPlayer ||
                  targetInst.instanceId === inst.instanceId
                ) {
                  continue;
                }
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
    }
  }

  return { actor, actions };
}
