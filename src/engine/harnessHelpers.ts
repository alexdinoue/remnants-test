import { isCrowdMember } from './arena';
import { findOrExpandOverflowSlot, isSlotLocked, revertCardToOriginalFace } from './board';
import {
  getDiscardAbilitiesForCard,
  getEffectiveAbilitiesForInstance,
  getEffectiveHooksForInstance,
  getHandAbilitiesForCard,
  getOblivionAbilitiesForCard,
} from './cards';
import { hasFactionAccess } from './factionAccess';
import {
  canCardConsumeLockedPay,
  cardHasFaction,
  computePayDiscountForCard,
  doesCardIgnoreSlotLimit,
  doesInstanceIgnoreSlotLimit,
  getEffectiveLoyalty,
  getEffectivePlayCost,
  getEffectiveSpdInState,
  getManaBatteryReserveHp,
  getRowSlotCapacity,
  isCardCombatPlayable,
  isCardRepliable,
  validateCardPlay,
} from './factions';
import { getStoreCapacityForInstance } from './machines';
import {
  canReplyWithSpeed,
  dispatchMatchAction,
  findBoardInstance,
  getEffectiveBoardAtk,
  getShelterProvider,
  isBoardCardInactive,
  resolveReplyChain,
} from './reducer';
import type {
  BoardCardInstance,
  CardAbilityDefinition,
  CardDefinition,
  MatchAction,
  MatchState,
  PlayerId,
} from './types';
import { ZAL_GENERATOR_SPELL_CARD_ID } from './zal';

export interface EvaluatedAbility {
  ability: CardAbilityDefinition;
  activatableNow: boolean;
  disabledReason: string | null;
}

/**
 * Resolves an open Reply Chain in one step (equivalent to both players passing priority),
 * preserving a single clean Undo history entry from before the triggering action.
 */
export function passBothAndResolve(
  state: MatchState,
  cardCatalog?: Map<string, CardDefinition>,
  options?: { preserveHistoryFrom?: MatchState['history'] }
): MatchState {
  if ((state.stage !== 'ACTIVE' && state.stage !== 'GS_USE') || !state.replyChain.active || state.pendingPrompt) {
    return state;
  }

  const baseState: MatchState = options?.preserveHistoryFrom
    ? { ...state, history: options.preserveHistoryFrom }
    : state;

  let next = resolveReplyChain(baseState, cardCatalog);
  if (options?.preserveHistoryFrom) {
    next = { ...next, history: options.preserveHistoryFrom };
  }
  return next;
}

/**
 * Wrapper around dispatchMatchAction supporting the hotseat tester's Reply Auto-Pass toggle.
 * When `autoPassReplies` is true, any action that opens or appends to a Reply Chain
 * immediately resolves the chain (stopping cleanly if a pendingPrompt or GAME_OVER occurs),
 * keeping Undo crisp at 1 history snapshot per user action.
 */
export function dispatchWithAutoPass(
  state: MatchState,
  action: MatchAction,
  cardCatalog: Map<string, CardDefinition> | undefined,
  autoPassReplies: boolean
): MatchState {
  const next = dispatchMatchAction(state, action, cardCatalog);

  if (
    !autoPassReplies ||
    action.type === 'UNDO' ||
    action.type === 'RESET' ||
    action.type === 'SET_MODE' ||
    next.lastError !== null
  ) {
    return next;
  }

  if (
    (next.stage === 'ACTIVE' || next.stage === 'GS_USE') &&
    next.replyChain.active &&
    !next.pendingPrompt
  ) {
    return passBothAndResolve(next, cardCatalog, {
      preserveHistoryFrom: next.history,
    });
  }

  return next;
}

/**
 * Evaluates every board ability ((Use)/(Exh)) on a board card instance against the exact
 * rules enforced by `ACTIVATE_BOARD_ABILITY` in reducer.ts.
 */
export function getBoardCardActivations(
  state: MatchState,
  ownerId: PlayerId,
  inst: BoardCardInstance
): EvaluatedAbility[] {
  const abilities = getEffectiveAbilitiesForInstance(inst);
  if (abilities.length === 0) return [];

  const ownerPlayer = state.players[ownerId];
  const inactive = isBoardCardInactive(inst);
  const reserveHp = getManaBatteryReserveHp(ownerPlayer);
  const effSpd = getEffectiveSpdInState(state, inst.card, ownerId, inst);
  const isReply = state.replyChain.active;
  const speedCheck = canReplyWithSpeed(state, effSpd);

  return abilities.map((ability) => {
    if (inst.controller !== ownerId) {
      return { ability, activatableNow: false, disabledReason: 'Not controller' };
    }
    if (state.stage !== 'ACTIVE') {
      return { ability, activatableNow: false, disabledReason: 'Not active' };
    }
    if (state.pendingPrompt !== null) {
      return { ability, activatableNow: false, disabledReason: 'Resolve prompt' };
    }
    if (ownerPlayer.activePayDiscount?.lockedIn) {
      return { ability, activatableNow: false, disabledReason: 'Finish/Cancel Pay' };
    }
    if (inactive) {
      return { ability, activatableNow: false, disabledReason: 'Inactive' };
    }

    if (isReply) {
      if (ownerId !== state.priorityPlayer) {
        return { ability, activatableNow: false, disabledReason: 'No priority' };
      }
      if (ownerPlayer.replyLockedForChain) {
        return { ability, activatableNow: false, disabledReason: 'Reply locked' };
      }
      if (!ability.repliable) {
        return { ability, activatableNow: false, disabledReason: 'Not (Re)' };
      }
      if (
        state.mode === 'MATCH' &&
        ability.allowedPhases.length > 0 &&
        !ability.allowedPhases.includes(state.phase)
      ) {
        return {
          ability,
          activatableNow: false,
          disabledReason: `${ability.allowedPhases.join('/')} only`,
        };
      }
      if (!speedCheck.legal) {
        return {
          ability,
          activatableNow: false,
          disabledReason: `SPD ${effSpd} < ${state.replyChain.speedFloor}`,
        };
      }
    } else if (state.mode === 'MATCH') {
      if (ownerId !== state.activePlayer) {
        return {
          ability,
          activatableNow: false,
          disabledReason: ability.repliable ? 'Reply only on opp turn' : 'Opp turn',
        };
      }
      if (ability.allowedPhases.length > 0 && !ability.allowedPhases.includes(state.phase)) {
        return {
          ability,
          activatableNow: false,
          disabledReason: `${ability.allowedPhases.join('/')} only`,
        };
      }
    }

    if (ability.activationType === 'EXH' && inst.exhausted) {
      return { ability, activatableNow: false, disabledReason: 'Exhausted' };
    }

    const optKey = `ability:${inst.instanceId}:${ability.abilityId}`;
    if (ability.opt && (ownerPlayer.optUsed[optKey] ?? 0) >= 1) {
      return { ability, activatableNow: false, disabledReason: 'OPT Used' };
    }

    if (
      ability.minAttachedMp !== undefined &&
      inst.attachedMp.length + reserveHp < ability.minAttachedMp
    ) {
      return {
        ability,
        activatableNow: false,
        disabledReason: `Needs ${ability.minAttachedMp} MP`,
      };
    }

    if (ability.preValidate) {
      const err = ability.preValidate({
        state,
        playerId: ownerId,
        card: inst.card,
        payDiscount: computePayDiscountForCard(ownerPlayer, inst.card),
        sourceInstanceId: inst.instanceId,
      });
      if (err) {
        return { ability, activatableNow: false, disabledReason: err };
      }
    }

    return { ability, activatableNow: true, disabledReason: null };
  });
}

/**
 * Evaluates whether a board card can legally initiate an attack right now.
 */
export function getBoardCardAttackReadiness(
  state: MatchState,
  ownerId: PlayerId,
  inst: BoardCardInstance
): { canAttackNow: boolean; blockReason: string | null } {
  const ownerPlayer = state.players[ownerId];
  const effAtk = getEffectiveBoardAtk(state, ownerId, inst);
  const inactive = isBoardCardInactive(inst);
  const boardSide = findBoardInstance(state, inst.instanceId)?.playerId ?? ownerId;
  const shelterProvider = getShelterProvider(state, boardSide, inst.instanceId);

  if (inst.controller !== ownerId) return { canAttackNow: false, blockReason: 'Not controller' };
  if (state.stage !== 'ACTIVE') return { canAttackNow: false, blockReason: 'Not active' };
  if (state.pendingPrompt !== null) return { canAttackNow: false, blockReason: 'Resolve prompt' };
  if (ownerPlayer.activePayDiscount?.lockedIn) {
    return { canAttackNow: false, blockReason: 'Finish/Cancel Pay' };
  }
  if (state.replyChain.active) return { canAttackNow: false, blockReason: 'Reply open' };
  if (state.mode === 'MATCH' && ownerId !== state.activePlayer) {
    return { canAttackNow: false, blockReason: 'Opp turn' };
  }
  if (state.mode === 'MATCH' && state.phase !== 'C') {
    return { canAttackNow: false, blockReason: 'Combat (C) only' };
  }
  if (ownerPlayer.cannotAttackUntilStartOf !== null) {
    return { canAttackNow: false, blockReason: 'Player cannot attack' };
  }
  if (effAtk === null) return { canAttackNow: false, blockReason: 'Cannot attack (— ATK)' };
  if (inactive) return { canAttackNow: false, blockReason: 'Inactive' };
  if (inst.exhausted) return { canAttackNow: false, blockReason: 'Exhausted' };
  if (inst.customFlags?.lockedAttackThisTurn) {
    return { canAttackNow: false, blockReason: 'Cannot attack this turn' };
  }
  for (const h of getEffectiveHooksForInstance(inst)) {
    if (h.cannotAttackNaturally) {
      return { canAttackNow: false, blockReason: 'Cannot attack naturally' };
    }
  }
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    for (const b of [...state.players[pid].frontSlots, ...state.players[pid].backSlots]) {
      if (!b || isBoardCardInactive(b)) continue;
      for (const h of getEffectiveHooksForInstance(b)) {
        if (h.blocksAllBattles) {
          return { canAttackNow: false, blockReason: `Blocked by ${b.card.name}` };
        }
        if (b.controller === ownerId && h.blocksOwnNaturalAttacks) {
          return { canAttackNow: false, blockReason: `Blocked by ${b.card.name}` };
        }
      }
    }
  }
  if (shelterProvider && getEffectiveHooksForInstance(shelterProvider).some((h) => h.shelteredCannotAttack)) {
    return { canAttackNow: false, blockReason: `Sheltered by ${shelterProvider.card.name}` };
  }
  if (inst.row === 'back') {
    if (!hasFactionAccess(ownerPlayer, 'Chronites', 2, undefined, state)) {
      return { canAttackNow: false, blockReason: 'Back row cannot attack' };
    }
    if ((ownerPlayer.optUsed['CHRONITES_L2_PAST_ATTACK'] ?? 0) >= 1) {
      return { canAttackNow: false, blockReason: 'Past attack OPT used' };
    }
  }
  if (state.mode === 'MATCH' && ownerPlayer.kingdomSkippedBattleAndDraw) {
    return { canAttackNow: false, blockReason: 'Battles skipped (L2 S Use)' };
  }
  return { canAttackNow: true, blockReason: null };
}

/**
 * Evaluates every (Hand) ability on a card in hand against the exact rules
 * enforced by `ACTIVATE_HAND_ABILITY` in reducer.ts.
 */
export function getHandCardActivations(
  state: MatchState,
  playerId: PlayerId,
  card: CardDefinition,
  cardCatalog?: Map<string, CardDefinition>
): EvaluatedAbility[] {
  if (card.isMpCard || card.faceState === 'VOID') return [];
  const player = state.players[playerId];
  const primaryAbilities = getHandAbilitiesForCard(card).map((a) => ({
    ability: a,
    effectiveCard: card,
  }));
  const linkedAbilities =
    cardHasFaction(card, 'Chronites') &&
    card.linkedCardId &&
    hasFactionAccess(player, 'Chronites', 2, undefined, state) &&
    cardCatalog?.has(card.linkedCardId)
      ? getHandAbilitiesForCard(cardCatalog.get(card.linkedCardId)!).map((a) => ({
          ability: a,
          effectiveCard: cardCatalog.get(card.linkedCardId!)!,
        }))
      : [];
  const entries = [...primaryAbilities, ...linkedAbilities];
  if (entries.length === 0) return [];

  const isReply = state.replyChain.active;

  return entries.map(({ ability, effectiveCard }) => {
    const effSpd = getEffectiveSpdInState(state, effectiveCard, playerId);
    const speedCheck = canReplyWithSpeed(state, effSpd);

    if (state.stage !== 'ACTIVE') {
      return { ability, activatableNow: false, disabledReason: 'Not active' };
    }
    if (state.pendingPrompt !== null) {
      return { ability, activatableNow: false, disabledReason: 'Resolve prompt' };
    }
    if (player.activePayDiscount?.lockedIn) {
      const isHandSelfPlay =
        ability.ops.length === 1 &&
        ability.ops[0].op === 'PLAY_FIRESTORM_DISCOUNTED' &&
        canCardConsumeLockedPay(state, player, effectiveCard);
      if (!isHandSelfPlay) {
        return { ability, activatableNow: false, disabledReason: 'Finish/Cancel Pay' };
      }
    }

    if (effectiveCard.faction !== 'Zal' && !effectiveCard.l0Override) {
      const req = effectiveCard.loyaltyLevel ?? 0;
      if (req > 0 && !hasFactionAccess(player, effectiveCard.faction, req, undefined, state)) {
        return { ability, activatableNow: false, disabledReason: `Needs L${req}` };
      }
    }

    if (isReply) {
      if (playerId !== state.priorityPlayer) {
        return { ability, activatableNow: false, disabledReason: 'No priority' };
      }
      if (player.replyLockedForChain) {
        return { ability, activatableNow: false, disabledReason: 'Reply locked' };
      }
      if (!ability.repliable) {
        return { ability, activatableNow: false, disabledReason: 'Not (Re)' };
      }
      if (
        state.mode === 'MATCH' &&
        ability.allowedPhases.length > 0 &&
        !ability.allowedPhases.includes(state.phase)
      ) {
        return {
          ability,
          activatableNow: false,
          disabledReason: `${ability.allowedPhases.join('/')} only`,
        };
      }
      if (!speedCheck.legal) {
        return {
          ability,
          activatableNow: false,
          disabledReason: `SPD ${effSpd} < ${state.replyChain.speedFloor}`,
        };
      }
    } else if (state.mode === 'MATCH') {
      if (playerId !== state.activePlayer) {
        return {
          ability,
          activatableNow: false,
          disabledReason: ability.repliable ? 'Reply only on opp turn' : 'Opp turn',
        };
      }
      if (ability.allowedPhases.length > 0 && !ability.allowedPhases.includes(state.phase)) {
        return {
          ability,
          activatableNow: false,
          disabledReason: `${ability.allowedPhases.join('/')} only`,
        };
      }
    }

    if (ability.handCost === 'OBLITERATE_SELF_AND_MILL_1' && player.deck.length === 0) {
      return { ability, activatableNow: false, disabledReason: 'Deck empty' };
    }
    if (ability.handCost === 'OBLITERATE_SELF_AND_ANOTHER_HAND' && player.hand.length < 2) {
      return { ability, activatableNow: false, disabledReason: 'Need another hand card' };
    }

    if (ability.preValidate) {
      const err = ability.preValidate({
        state,
        playerId,
        card: effectiveCard,
        payDiscount: computePayDiscountForCard(player, effectiveCard),
      });
      if (err) {
        return { ability, activatableNow: false, disabledReason: err };
      }
    }

    return { ability, activatableNow: true, disabledReason: null };
  });
}

/**
 * Checks whether a hand card can be legally played onto at least one open board slot right now
 * (either normal G/R timing or as a valid Reply meeting the current Speed Floor).
 */
export function isHandCardPlayableNow(
  state: MatchState,
  playerId: PlayerId,
  card: CardDefinition,
  options?: { useAlternateCost?: boolean; asPurityToken?: boolean }
): boolean {
  if (state.stage !== 'ACTIVE' || state.pendingPrompt !== null || card.isMpCard) {
    return false;
  }

  const player = state.players[playerId];
  const isReply = state.replyChain.active;
  const isNormalTiming =
    !isReply &&
    playerId === state.activePlayer &&
    (state.phase === 'G' ||
      state.phase === 'R' ||
      (state.phase === 'C' && isCardCombatPlayable(card)));

  const purityEligible =
    options?.asPurityToken ||
    (options?.asPurityToken === undefined && canPlayCardAsPurityToken(state, playerId, card));

  if (card.faceState === 'VOID' && !purityEligible) {
    return false;
  }

  if (!isNormalTiming) {
    if (!isReply) return false;
    if (playerId !== state.priorityPlayer) return false;
    if (player.replyLockedForChain) return false;
    if (!isCardRepliable(card)) return false;
  }

  const spd = getEffectiveSpdInState(state, card, playerId);
  if (!canReplyWithSpeed(state, spd).legal) return false;

  const altEligible =
    options?.useAlternateCost ||
    (options?.useAlternateCost === undefined && canPlayCardWithAlternateCost(state, playerId, card));

  const tryValidate = (row: 'front' | 'back', idx: number): boolean => {
    if (
      card.faceState !== 'VOID' &&
      !options?.asPurityToken &&
      validateCardPlay(card, player, row, idx, {
        fromHand: true,
        state,
        useAlternateCost: options?.useAlternateCost,
      }).legal
    ) {
      return true;
    }
    if (
      altEligible &&
      !options?.asPurityToken &&
      card.faceState !== 'VOID' &&
      validateCardPlay(card, player, row, idx, {
        fromHand: true,
        state,
        useAlternateCost: true,
      }).legal
    ) {
      return true;
    }
    if (
      purityEligible &&
      row === 'front' &&
      validateCardPlay(card, player, row, idx, {
        fromHand: true,
        state,
        asPurityToken: true,
      }).legal
    ) {
      return true;
    }
    return false;
  };

  const rows: Array<'front' | 'back'> = ['front', 'back'];
  for (const row of rows) {
    if (!options?.asPurityToken && doesCardIgnoreSlotLimit(card, row)) {
      const overflowIdx = findOrExpandOverflowSlot(state, playerId, row, {
        excludePendingStack: true,
      }).slotIndex;
      if (tryValidate(row, overflowIdx)) {
        return true;
      }
    }
    const slots = row === 'front' ? player.frontSlots : player.backSlots;
    const cap = getRowSlotCapacity(state, player, row);
    for (let idx = 0; idx < cap; idx++) {
      if ((slots[idx] ?? null) !== null) continue;
      if (isSlotLocked(state, playerId, row, idx)) continue;
      if (tryValidate(row, idx)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Evaluates every Oblivion ability on a card in Oblivion against the exact rules
 * enforced by `ACTIVATE_OBLIVION_ABILITY` in reducer.ts.
 */
export function getOblivionCardActivations(
  state: MatchState,
  playerId: PlayerId,
  card: CardDefinition,
  cardCatalog?: Map<string, CardDefinition>
): EvaluatedAbility[] {
  if (card.faceState === 'VOID') return [];
  const player = state.players[playerId];
  const primaryAbilities = getOblivionAbilitiesForCard(card).map((a) => ({
    ability: a,
    effectiveCard: card,
  }));
  const linkedAbilities =
    cardHasFaction(card, 'Chronites') &&
    card.linkedCardId &&
    hasFactionAccess(player, 'Chronites', 2, undefined, state) &&
    cardCatalog?.has(card.linkedCardId)
      ? getOblivionAbilitiesForCard(cardCatalog.get(card.linkedCardId)!).map((a) => ({
          ability: a,
          effectiveCard: cardCatalog.get(card.linkedCardId!)!,
        }))
      : [];
  const entries = [...primaryAbilities, ...linkedAbilities];
  if (entries.length === 0) return [];

  const isReply = state.replyChain.active;

  return entries.map(({ ability, effectiveCard }) => {
    const effSpd = getEffectiveSpdInState(state, effectiveCard, playerId);
    const speedCheck = canReplyWithSpeed(state, effSpd);

    if (state.stage !== 'ACTIVE') {
      return { ability, activatableNow: false, disabledReason: 'Not active' };
    }
    if (state.pendingPrompt !== null) {
      return { ability, activatableNow: false, disabledReason: 'Resolve prompt' };
    }
    if (player.activePayDiscount?.lockedIn) {
      return { ability, activatableNow: false, disabledReason: 'Finish/Cancel Pay' };
    }
    if (effectiveCard.faction !== 'Zal' && !effectiveCard.l0Override) {
      const req = effectiveCard.loyaltyLevel ?? 0;
      if (req > 0 && !hasFactionAccess(player, effectiveCard.faction, req, undefined, state)) {
        return { ability, activatableNow: false, disabledReason: `Needs L${req}` };
      }
    }
    if (isReply) {
      if (playerId !== state.priorityPlayer) {
        return { ability, activatableNow: false, disabledReason: 'No priority' };
      }
      if (player.replyLockedForChain) {
        return { ability, activatableNow: false, disabledReason: 'Reply locked' };
      }
      if (!ability.repliable) {
        return { ability, activatableNow: false, disabledReason: 'Not (Re)' };
      }
      if (
        state.mode === 'MATCH' &&
        ability.allowedPhases.length > 0 &&
        !ability.allowedPhases.includes(state.phase)
      ) {
        return {
          ability,
          activatableNow: false,
          disabledReason: `${ability.allowedPhases.join('/')} only`,
        };
      }
      if (!speedCheck.legal) {
        return {
          ability,
          activatableNow: false,
          disabledReason: `SPD ${effSpd} < ${state.replyChain.speedFloor}`,
        };
      }
    } else if (state.mode === 'MATCH') {
      if (playerId !== state.activePlayer) {
        return {
          ability,
          activatableNow: false,
          disabledReason: ability.repliable ? 'Reply only on opp turn' : 'Opp turn',
        };
      }
      if (ability.allowedPhases.length > 0 && !ability.allowedPhases.includes(state.phase)) {
        return {
          ability,
          activatableNow: false,
          disabledReason: `${ability.allowedPhases.join('/')} only`,
        };
      }
    }

    const optKey = `obl:${effectiveCard.id}:${ability.abilityId}`;
    if (ability.opt && (player.optUsed[optKey] ?? 0) >= 1) {
      return { ability, activatableNow: false, disabledReason: 'OPT Used' };
    }

    if (ability.preValidate) {
      const err = ability.preValidate({
        state,
        playerId,
        card: effectiveCard,
        payDiscount: computePayDiscountForCard(player, effectiveCard),
      });
      if (err) {
        return { ability, activatableNow: false, disabledReason: err };
      }
    }

    return { ability, activatableNow: true, disabledReason: null };
  });
}

/**
 * Evaluates every Discard ability ((Dis)) on a card in Discard against the exact rules
 * enforced by `ACTIVATE_DISCARD_ABILITY` in reducer.ts.
 */
export function getDiscardCardActivations(
  state: MatchState,
  playerId: PlayerId,
  card: CardDefinition,
  cardCatalog?: Map<string, CardDefinition>
): EvaluatedAbility[] {
  if (card.isMpCard || card.faceState === 'VOID') return [];
  const player = state.players[playerId];
  const primaryAbilities = getDiscardAbilitiesForCard(card).map((a) => ({
    ability: a,
    effectiveCard: card,
  }));
  const linkedAbilities =
    cardHasFaction(card, 'Chronites') &&
    card.linkedCardId &&
    hasFactionAccess(player, 'Chronites', 2, undefined, state) &&
    cardCatalog?.has(card.linkedCardId)
      ? getDiscardAbilitiesForCard(cardCatalog.get(card.linkedCardId)!).map((a) => ({
          ability: a,
          effectiveCard: cardCatalog.get(card.linkedCardId!)!,
        }))
      : [];
  const entries = [...primaryAbilities, ...linkedAbilities];
  if (entries.length === 0) return [];

  const isReply = state.replyChain.active;

  return entries.map(({ ability, effectiveCard }) => {
    const effSpd = getEffectiveSpdInState(state, effectiveCard, playerId);
    const speedCheck = canReplyWithSpeed(state, effSpd);

    if (state.stage !== 'ACTIVE') {
      return { ability, activatableNow: false, disabledReason: 'Not active' };
    }
    if (state.pendingPrompt !== null) {
      return { ability, activatableNow: false, disabledReason: 'Resolve prompt' };
    }
    if (player.activePayDiscount?.lockedIn) {
      return { ability, activatableNow: false, disabledReason: 'Finish/Cancel Pay' };
    }
    if (effectiveCard.faction !== 'Zal' && !effectiveCard.l0Override) {
      const req = effectiveCard.loyaltyLevel ?? 0;
      if (req > 0 && !hasFactionAccess(player, effectiveCard.faction, req, undefined, state)) {
        return { ability, activatableNow: false, disabledReason: `Needs L${req}` };
      }
    }
    if (isReply) {
      if (playerId !== state.priorityPlayer) {
        return { ability, activatableNow: false, disabledReason: 'No priority' };
      }
      if (player.replyLockedForChain) {
        return { ability, activatableNow: false, disabledReason: 'Reply locked' };
      }
      if (!ability.repliable) {
        return { ability, activatableNow: false, disabledReason: 'Not (Re)' };
      }
      if (
        state.mode === 'MATCH' &&
        ability.allowedPhases.length > 0 &&
        !ability.allowedPhases.includes(state.phase)
      ) {
        return {
          ability,
          activatableNow: false,
          disabledReason: `${ability.allowedPhases.join('/')} only`,
        };
      }
      if (!speedCheck.legal) {
        return {
          ability,
          activatableNow: false,
          disabledReason: `SPD ${effSpd} < ${state.replyChain.speedFloor}`,
        };
      }
    } else if (state.mode === 'MATCH') {
      if (playerId !== state.activePlayer) {
        return {
          ability,
          activatableNow: false,
          disabledReason: ability.repliable ? 'Reply only on opp turn' : 'Opp turn',
        };
      }
      if (ability.allowedPhases.length > 0 && !ability.allowedPhases.includes(state.phase)) {
        return {
          ability,
          activatableNow: false,
          disabledReason: `${ability.allowedPhases.join('/')} only`,
        };
      }
    }

    const optKey = `dis:${effectiveCard.id}:${ability.abilityId}`;
    if (ability.opt && (player.optUsed[optKey] ?? 0) >= 1) {
      return { ability, activatableNow: false, disabledReason: 'OPT Used' };
    }

    if (ability.preValidate) {
      const err = ability.preValidate({
        state,
        playerId,
        card: effectiveCard,
        payDiscount: computePayDiscountForCard(player, effectiveCard),
      });
      if (err) {
        return { ability, activatableNow: false, disabledReason: err };
      }
    }

    return { ability, activatableNow: true, disabledReason: null };
  });
}

/**
 * Produces a concise button label for on-card quick-activation buttons while stripping
 * verbose phase prefixes (already guaranteed legal right now) so the effect text fits cleanly.
 */
export function formatCompactAbilityLabel(label: string): string {
  const trimmed = label.trim();
  // Match patterns like "G/R (Exh): Deal 1 DMG..." or "G (Use): Pay 1..." or "G/R (Hand) (Re): ..."
  const match = trimmed.match(/^(?:[A-Z/]+(?:\s*\([^)]+\))+)\s*:\s*(.+)$/);
  let compact = trimmed;
  if (match) {
    const body = match[1].trim();
    const isExh = /\(Exh\)/i.test(trimmed);
    const isHand = /\(Hand\)/i.test(trimmed);
    const prefix = isExh ? 'Exh: ' : isHand ? 'Hand: ' : '';
    compact = `${prefix}${body}`;
  }
  if (compact.length <= 24) return compact;
  return `${compact.slice(0, 22).trimEnd()}…`;
}

export interface CardDisplayFaceInfo {
  displayName: string;
  tokenBadge: string | null;
  underlyingName: string | null;
  underlyingCard?: CardDefinition | null;
  displayEffects: string;
  isTokenFace: boolean;
}

function resolvePristineUnderlyingFace(card: CardDefinition): CardDefinition {
  return revertCardToOriginalFace(card, { restoreVoid: true });
}

/**
 * Returns the true face-up identity and text for a board/hand card, ensuring
 * flipped card-back tokens and placeholder-face tokens (Crowd Member, Drone, Husk,
 * Void, Clown, Purity Token, Barracks Recruit, Generator Spell, MP) never masquerade
 * as the underlying printed card in the client UI while exposing `underlyingCard` for inspection.
 */
export function getDisplayFaceInfo(
  card: CardDefinition,
  inst?: BoardCardInstance | null
): CardDisplayFaceInfo {
  if (card.isMpCard) {
    const underlying = resolvePristineUnderlyingFace(card);
    return {
      displayName: 'MP Card',
      tokenBadge: 'MP',
      underlyingName: underlying.name,
      underlyingCard: underlying,
      displayEffects: 'Sorcerers Magic Point (inactive while in play; spend or attach to fuel Sorcerers cards).',
      isTokenFace: true,
    };
  }
  if (card.faceState === 'CROWD_MEMBER') {
    const underlying = resolvePristineUnderlyingFace(card);
    return {
      displayName: 'Crowd Member',
      tokenBadge: 'Crowd',
      underlyingName: underlying.name,
      underlyingCard: underlying,
      displayEffects: '(Exh): Gain 1 Cheer or 1 Boo. (Ignores Speed Floor; usable on your turn or during a Reply Opportunity.)',
      isTokenFace: true,
    };
  }
  if (card.faceState === 'DRONE') {
    const underlying = resolvePristineUnderlyingFace(card);
    return {
      displayName: 'Drone',
      tokenBadge: 'Drone',
      underlyingName: underlying.name,
      underlyingCard: underlying,
      displayEffects: 'Machines 1/1 Front Minion (Card Back; bypasses 5-slot Front cap; reverts when discarded).',
      isTokenFace: true,
    };
  }
  if (card.faceState === 'HUSK') {
    const underlying = resolvePristineUnderlyingFace(card);
    return {
      displayName: 'Husk',
      tokenBadge: 'Husk',
      underlyingName: underlying.name,
      underlyingCard: underlying,
      displayEffects: 'Gene Hunters 0/1 Minion (Card Back; can be Absorbed to pay A# costs).',
      isTokenFace: true,
    };
  }
  if (card.faceState === 'VOID') {
    const underlying = resolvePristineUnderlyingFace(card);
    return {
      displayName: 'Void Card',
      tokenBadge: 'Void',
      underlyingName: underlying.name,
      underlyingCard: underlying,
      displayEffects: 'Face-down Zal Void Card (no text or stats; cannot be played normally).',
      isTokenFace: true,
    };
  }
  if (inst?.customFlags?.isClownToken || inst?.customFlags?.isClown) {
    const underlying = card.originalFace
      ? resolvePristineUnderlyingFace(card.originalFace)
      : inst.mimicOriginalCard
        ? resolvePristineUnderlyingFace(inst.mimicOriginalCard)
        : null;
    return {
      displayName: 'Clown',
      tokenBadge: 'Clown',
      underlyingName: underlying?.name ?? (card.name !== 'Clown' ? card.name : null),
      underlyingCard: underlying,
      displayEffects:
        'Arena 1/1 Front Minion (bypasses Front slot limit; creates a Cheer instead of a Boo when leaving the field; reverts when leaving play).',
      isTokenFace: true,
    };
  }
  if (inst?.customFlags?.isPurityToken) {
    const underlying = card.originalFace
      ? resolvePristineUnderlyingFace(card.originalFace)
      : card.name !== 'Purity Token'
        ? resolvePristineUnderlyingFace(card)
        : null;
    const baseAtk = card.atk ?? inst.currentAtk ?? 1;
    const baseHp = card.hp ?? inst.currentHp ?? baseAtk;
    return {
      displayName: 'Purity Token',
      tokenBadge: 'Purity',
      underlyingName: underlying?.name ?? null,
      underlyingCard: underlying,
      displayEffects: `${baseAtk}/${baseHp} textless Front Minion created by Experiment: Purity (reverts when leaving play).`,
      isTokenFace: true,
    };
  }
  if (
    inst?.customFlags?.isBarracksToken ||
    (card.name === 'Barracks Recruit' && Boolean(card.originalFace))
  ) {
    const underlying = card.originalFace
      ? resolvePristineUnderlyingFace(card.originalFace)
      : null;
    return {
      displayName: 'Barracks Recruit',
      tokenBadge: 'Recruit',
      underlyingName: underlying?.name ?? null,
      underlyingCard: underlying,
      displayEffects:
        '1/2 textless Front Minion created by Zal Barracks (reverts when leaving play).',
      isTokenFace: true,
    };
  }
  if (card.id === ZAL_GENERATOR_SPELL_CARD_ID) {
    const underlying = card.originalFace
      ? resolvePristineUnderlyingFace(card.originalFace)
      : null;
    return {
      displayName: 'Generator Spell',
      tokenBadge: 'Generator',
      underlyingName: underlying?.name ?? null,
      underlyingCard: underlying,
      displayEffects: card.effects,
      isTokenFace: true,
    };
  }
  return {
    displayName: card.name,
    tokenBadge: null,
    underlyingName: null,
    underlyingCard: null,
    displayEffects: card.effects,
    isTokenFace: false,
  };
}

/**
 * Checks whether a Crowd Member can currently be exhausted by its controller for +1 Cheer / +1 Boo.
 */
export function canExhaustCrowdMemberNow(
  state: MatchState,
  playerId: PlayerId,
  inst: BoardCardInstance
): boolean {
  if (state.stage !== 'ACTIVE' || state.pendingPrompt !== null) return false;
  if (state.players[playerId].activePayDiscount?.lockedIn) return false;
  if (inst.controller !== playerId || !isCrowdMember(inst) || inst.exhausted) return false;
  if (state.mode === 'SANDBOX') return true;
  if (state.replyChain.active) return state.priorityPlayer === playerId;
  return state.activePlayer === playerId;
}

/**
 * Checks whether a face-up Sidelined card in the Back row can currently exhaust to return to Front.
 */
export function canReturnSidelinedNow(
  state: MatchState,
  playerId: PlayerId,
  inst: BoardCardInstance
): boolean {
  if (state.stage !== 'ACTIVE' || state.pendingPrompt !== null || state.replyChain.active) {
    return false;
  }
  if (state.players[playerId].activePayDiscount?.lockedIn) return false;
  if (inst.controller !== playerId || inst.row !== 'back' || inst.exhausted) return false;
  if (!inst.customFlags?.sidelinedOpponentCard) return false;
  if (state.mode === 'MATCH' && (state.phase !== 'G' || state.activePlayer !== playerId)) {
    return false;
  }
  if (doesInstanceIgnoreSlotLimit(inst, 'front')) return true;
  const p = state.players[playerId];
  const frontCap = getRowSlotCapacity(state, p, 'front');
  for (let i = 0; i < frontCap; i++) {
    if ((p.frontSlots[i] ?? null) === null && !isSlotLocked(state, playerId, 'front', i)) {
      return true;
    }
  }
  return false;
}

/**
 * Checks whether the player can transfer Machines Power to/from a Store board card right now.
 */
export function canTransferMachinePowerNow(
  state: MatchState,
  playerId: PlayerId,
  inst: BoardCardInstance
): { canStore: boolean; canWithdraw: boolean; stored: number; capacity: number } {
  const capacity = getStoreCapacityForInstance(inst);
  const stored = inst.customCounters?.storedPower ?? 0;
  if (
    capacity <= 0 ||
    state.stage !== 'ACTIVE' ||
    state.pendingPrompt !== null ||
    state.replyChain.active ||
    state.players[playerId].activePayDiscount?.lockedIn ||
    inst.controller !== playerId ||
    isBoardCardInactive(inst) ||
    inst.effectsDisabled
  ) {
    return { canStore: false, canWithdraw: false, stored, capacity };
  }
  if (state.mode === 'MATCH' && state.activePlayer !== playerId) {
    return { canStore: false, canWithdraw: false, stored, capacity };
  }
  if (state.mode === 'MATCH' && !state.players[playerId].machineStoreWindowOpen) {
    return { canStore: false, canWithdraw: false, stored, capacity };
  }
  const pool = state.players[playerId].resources.machinePower;
  return {
    canStore: pool > 0 && stored < capacity,
    canWithdraw: stored > 0,
    stored,
    capacity,
  };
}

/**
 * Checks whether the player can legally play `card` from hand as a 1/1 Purity Token.
 */
export function canPlayCardAsPurityToken(
  state: MatchState,
  playerId: PlayerId,
  card: CardDefinition
): boolean {
  if (card.isMpCard) return false;
  const hasPurityGranter = [
    ...state.players.P1.frontSlots,
    ...state.players.P1.backSlots,
    ...state.players.P2.frontSlots,
    ...state.players.P2.backSlots,
  ].some(
    (inst) =>
      inst &&
      inst.controller === playerId &&
      !inst.effectsDisabled &&
      !isBoardCardInactive(inst) &&
      (Boolean(inst.customFlags?.grantsPurityTokenPlay) ||
        getEffectiveHooksForInstance(inst).some((h) => Boolean(h.grantsPurityTokenPlay)))
  );
  if (!hasPurityGranter) return false;
  const player = state.players[playerId];
  const lacksLoyaltyToPlay =
    card.faction !== 'Zal' &&
    !card.l0Override &&
    (card.loyaltyLevel ?? 0) > getEffectiveLoyalty(player, card.faction);
  return card.faceState === 'VOID' || lacksLoyaltyToPlay;
}

/**
 * Checks whether an active board card grants an alternate hand play cost for `card`
 * (e.g., Bury floor(avgCost)).
 */
export function canPlayCardWithAlternateCost(
  state: MatchState,
  playerId: PlayerId,
  card: CardDefinition
): boolean {
  if (card.isMpCard || card.faceState === 'VOID') return false;
  const eff = getEffectivePlayCost(state, state.players[playerId], card, {
    useAlternateCost: true,
  });
  return Boolean(eff.usedAlternateCost);
}
