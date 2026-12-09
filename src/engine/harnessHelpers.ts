import { isSlotLocked } from './board';
import {
  getDiscardAbilitiesForCard,
  getEffectiveAbilitiesForInstance,
  getEffectiveHooksForInstance,
  getHandAbilitiesForCard,
  getOblivionAbilitiesForCard,
} from './cards';
import { hasFactionAccess } from './factionAccess';
import {
  cardHasFaction,
  computePayDiscountForCard,
  getEffectiveSpdInState,
  getManaBatteryReserveHp,
  getRowSlotCapacity,
  isCardRepliable,
  validateCardPlay,
} from './factions';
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
  if (state.stage !== 'ACTIVE' || !state.replyChain.active || state.pendingPrompt) {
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

  if (next.stage === 'ACTIVE' && next.replyChain.active && !next.pendingPrompt) {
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
  if (inst.row === 'back' && !hasFactionAccess(ownerPlayer, 'Chronites', 2, undefined, state)) {
    return { canAttackNow: false, blockReason: 'Back row cannot attack' };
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
  card: CardDefinition
): boolean {
  if (state.stage !== 'ACTIVE' || state.pendingPrompt !== null || card.isMpCard || card.faceState === 'VOID') {
    return false;
  }

  const player = state.players[playerId];
  const isReply = state.replyChain.active;
  const isNormalTiming =
    !isReply && playerId === state.activePlayer && (state.phase === 'G' || state.phase === 'R');

  if (!isNormalTiming) {
    if (!isReply) return false;
    if (playerId !== state.priorityPlayer) return false;
    if (player.replyLockedForChain) return false;
    if (!isCardRepliable(card)) return false;
  }

  const spd = getEffectiveSpdInState(state, card, playerId);
  if (!canReplyWithSpeed(state, spd).legal) return false;

  const rows: Array<'front' | 'back'> = ['front', 'back'];
  for (const row of rows) {
    const slots = row === 'front' ? player.frontSlots : player.backSlots;
    const cap = getRowSlotCapacity(state, player, row);
    for (let idx = 0; idx < cap; idx++) {
      if (slots[idx] !== null) continue;
      if (isSlotLocked(state, playerId, row, idx)) continue;
      if (validateCardPlay(card, player, row, idx, { fromHand: true, state }).legal) {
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
