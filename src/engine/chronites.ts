import {
  applyLivingOnHandEntry,
  findBoardInstance,
  findControlledUniqueConflict,
  findOrExpandOverflowSlot,
  getCardOwner,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  isBoardCardInactive,
  isSlotLocked,
  makeBoardInstance,
  normalizePlayerBoardSlots,
  orphanCardsForPlayer,
  otherPlayer,
  pushEvent,
  removeFromShelterLists,
  revertCardToOriginalFace,
  sendCardToDiscard,
  updateBoardInstance,
} from './board';
import { getCardScript, getEffectiveHooksForInstance } from './cards';
import { getEngineOpsApi, releaseBanishedUnder } from './damage';
import { runEffectOps } from './effectRunner';
import { hasFactionAccess } from './factionAccess';
import {
  cardHasFaction,
  doesCardIgnoreSlotLimit,
  doesInstanceIgnoreSlotLimit,
  getEffectiveSpdInState,
  getRowSlotCapacity,
  isMinionCard,
} from './factions';
import { rescueOrphanedHusksL3 } from './geneHunters';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  EffectOp,
  FactionRuleStackItem,
  MatchAction,
  MatchState,
  PlayerId,
} from './types';

export type HeraldDestination =
  | 'HAND'
  | 'DECK_TOP'
  | 'DECK_BOTTOM'
  | 'DISCARD_BOTTOM'
  | 'FIELD';

export interface HeraldCardOptions {
  reason?: string;
  actor?: PlayerId;
  fromInstanceId?: string;
  targetRow?: BoardRow;
  targetSlotIndex?: number;
  exhausted?: boolean;
  free?: boolean;
  skipPlayEffects?: boolean;
  effectsDisabled?: boolean;
  setAtk?: number;
  setHp?: number;
  customFlags?: Record<string, boolean>;
  customCounters?: Record<string, number>;
  afterPlayOps?: EffectOp[];
  cardCatalog?: Map<string, CardDefinition>;
  allowOpponentDeck?: boolean;
}

function findOpenSlotInRow(
  state: MatchState,
  playerId: PlayerId,
  row: BoardRow
): { slots: Array<BoardCardInstance | null>; slotIndex: number } | null {
  const player = state.players[playerId];
  const rowCap = getRowSlotCapacity(state, player, row);
  const rawSlots = row === 'front' ? [...player.frontSlots] : [...player.backSlots];
  const nonIgnoredOccupied = rawSlots.filter(
    (s) => s !== null && !doesInstanceIgnoreSlotLimit(s, row)
  ).length;
  if (nonIgnoredOccupied >= rowCap) return null;
  while (rawSlots.length < rowCap) {
    rawSlots.push(null);
  }
  for (let i = 0; i < rowCap; i++) {
    if (rawSlots[i] === null && !isSlotLocked(state, playerId, row, i)) {
      return { slots: rawSlots, slotIndex: i };
    }
  }
  return null;
}

function fireOnCardHeraldedHooks(
  state: MatchState,
  heraldActor: PlayerId,
  fieldTargetOwner: PlayerId,
  heraldedCard: CardDefinition,
  toZone: HeraldDestination
): MatchState {
  let next = state;
  const api = getEngineOpsApi();
  const watchers: Array<{ instanceId: string; controller: PlayerId }> = [];

  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = next.players[pid];
    for (const inst of [...p.frontSlots, ...p.backSlots]) {
      if (!inst || isBoardCardInactive(inst)) continue;
      if (inst.controller === heraldActor || (toZone === 'FIELD' && inst.controller === fieldTargetOwner)) {
        watchers.push({ instanceId: inst.instanceId, controller: inst.controller });
      }
      for (const att of inst.attachedActiveCards ?? []) {
        if (isBoardCardInactive(att)) continue;
        if (att.controller === heraldActor || (toZone === 'FIELD' && att.controller === fieldTargetOwner)) {
          watchers.push({ instanceId: att.instanceId, controller: att.controller });
        }
      }
    }
  }

  for (const w of watchers) {
    if (next.stage === 'GAME_OVER') break;
    const fresh = findBoardInstance(next, w.instanceId);
    if (!fresh) continue;
    for (const h of getEffectiveHooksForInstance(fresh.instance)) {
      if (!h.onCardHeralded) continue;
      next = h.onCardHeralded({
        state: next,
        self: fresh.instance,
        owner: fresh.instance.controller,
        heraldActor,
        heraldedCard,
        toZone,
        api,
      });
    }
  }

  return next;
}

function firePlayWatchers(
  state: MatchState,
  actor: PlayerId,
  playedInst: BoardCardInstance
): MatchState {
  let next = state;
  const api = getEngineOpsApi();
  const oppId = otherPlayer(actor);
  const allWatchers = [
    ...next.players.P1.frontSlots,
    ...next.players.P1.backSlots,
    ...next.players.P2.frontSlots,
    ...next.players.P2.backSlots,
  ].filter(
    (b): b is BoardCardInstance =>
      b !== null && b.instanceId !== playedInst.instanceId && !isBoardCardInactive(b)
  );

  for (const w of allWatchers) {
    const latest = findBoardInstance(next, w.instanceId);
    if (!latest) continue;
    for (const h of getEffectiveHooksForInstance(latest.instance)) {
      if (latest.instance.controller === actor && h.onOwnerPlayedCard) {
        next = h.onOwnerPlayedCard({
          state: next,
          self: latest.instance,
          owner: actor,
          playedInst,
          api,
        });
      }
      if (latest.instance.controller === oppId && h.onOpponentPlayedCard) {
        next = h.onOpponentPlayedCard({
          state: next,
          self: latest.instance,
          owner: oppId,
          playedInst,
          api,
        });
      }
    }
  }
  return next;
}

/**
 * Removes/transfers a card into the destination zone via Herald mechanics.
 * Fires `onCardHeralded`, enforces GA #17 ownership on deck entry, Sorcerers L3 on discard,
 * and Chronites L2+ full-row `(Play)`-then-destroy when Heralding to a full field.
 */
export function heraldCard(
  state: MatchState,
  owner: PlayerId,
  card: CardDefinition,
  toZone: HeraldDestination,
  options?: HeraldCardOptions
): MatchState {
  const actor = options?.actor ?? owner;
  const trueOwner = getCardOwner(card, owner);
  const reverted = revertCardToOriginalFace({ ...card, originalOwner: trueOwner });
  let next = state;

  if (options?.fromInstanceId) {
    const leaving = findBoardInstance(next, options.fromInstanceId);
    if (leaving) {
      const api = getEngineOpsApi();
      const leaveReason = options.reason ?? `Heralded ${reverted.name} to ${toZone}`;
      for (const h of getEffectiveHooksForInstance(leaving.instance)) {
        if (h.onBeforeLeaveField) {
          const latestSelf = findBoardInstance(next, leaving.instance.instanceId)?.instance ?? leaving.instance;
          next = h.onBeforeLeaveField({
            state: next,
            self: latestSelf,
            owner: latestSelf.controller,
            reason: leaveReason,
            api,
          });
        }
      }
      const latestFound = findBoardInstance(next, options.fromInstanceId);
      if (latestFound) {
        const { playerId: boardOwner, row, slotIndex, instance: inst } = latestFound;
        const bp = next.players[boardOwner];
        const slots = row === 'front' ? [...bp.frontSlots] : [...bp.backSlots];
        if (slots[slotIndex]?.instanceId === inst.instanceId) {
          slots[slotIndex] = null;
          next = {
            ...next,
            players: {
              ...next.players,
              [boardOwner]: {
                ...bp,
                frontSlots: row === 'front' ? slots : bp.frontSlots,
                backSlots: row === 'back' ? slots : bp.backSlots,
              },
            },
          };
        }
        next = removeFromShelterLists(next, boardOwner, inst.instanceId);
        next = normalizePlayerBoardSlots(next, boardOwner);
        if (inst.attachedMp.length > 0) {
          next = orphanCardsForPlayer(next, inst.controller, inst.attachedMp, {
            forceMp: true,
            reason: leaveReason,
          });
        }
        if ((inst.absorbedCards ?? []).length > 0) {
          for (const abs of inst.absorbedCards) {
            const absCard = abs.faceDownHusk
              ? { ...abs.card, faceState: 'HUSK' as const }
              : abs.card;
            next = rescueOrphanedHusksL3(next, abs.originalOwner, [absCard], {
              reason: leaveReason,
              api,
            });
          }
        }
        if ((inst.attachedActiveCards ?? []).length > 0) {
          for (const att of inst.attachedActiveCards) {
            for (const h of getEffectiveHooksForInstance(att)) {
              if (h.onBeforeLeaveField) {
                next = h.onBeforeLeaveField({
                  state: next,
                  self: att,
                  owner: att.controller,
                  reason: leaveReason,
                  api,
                });
              }
            }
            next = orphanCardsForPlayer(next, att.owner ?? att.controller, [att.card], {
              reason: leaveReason,
            });
          }
        }
        next = releaseBanishedUnder(next, inst, leaveReason);
      }
    }
  }

  switch (toZone) {
    case 'HAND': {
      const targetPlayer = next.players[owner];
      const handCard = applyLivingOnHandEntry(
        { ...reverted, isMpCard: false, originalOwner: trueOwner },
        targetPlayer
      );
      next = {
        ...next,
        players: {
          ...next.players,
          [owner]: {
            ...targetPlayer,
            hand: [...targetPlayer.hand, handCard],
          },
        },
      };
      break;
    }

    case 'DECK_TOP':
    case 'DECK_BOTTOM': {
      // GA #17: Foreign cards cannot enter another player's deck unless explicitly sent to their own deck
      if (trueOwner !== owner && !options?.allowOpponentDeck) {
        next = sendCardToDiscard(next, owner, reverted, { forceRevert: true });
        break;
      }
      const deckOwner = trueOwner;
      const targetPlayer = next.players[deckOwner];
      const deckCard = { ...reverted, isMpCard: false, originalOwner: trueOwner };
      next = {
        ...next,
        players: {
          ...next.players,
          [deckOwner]: {
            ...targetPlayer,
            deck:
              toZone === 'DECK_TOP'
                ? [deckCard, ...targetPlayer.deck]
                : [...targetPlayer.deck, deckCard],
          },
        },
      };
      break;
    }

    case 'DISCARD_BOTTOM': {
      const destOwner = trueOwner;
      const targetPlayer = next.players[destOwner];
      const replacedByOblivion = next.discardToOblivionAuras.some(
        (aura) => aura.targetPlayer === 'ALL' || aura.targetPlayer === destOwner
      );
      if (replacedByOblivion) {
        next = {
          ...next,
          zoneTransitionCountThisTurn: (next.zoneTransitionCountThisTurn ?? 0) + 1,
          players: {
            ...next.players,
            [destOwner]: {
              ...targetPlayer,
              oblivion: [reverted, ...targetPlayer.oblivion],
            },
          },
        };
      } else {
        const asMp = hasFactionAccess(targetPlayer, 'Sorcerers', 3, undefined, next);
        const stored: CardDefinition = {
          ...reverted,
          isMpCard: asMp,
          faceState: asMp ? 'MP' : 'NORMAL',
          originalOwner: trueOwner,
        };
        next = {
          ...next,
          players: {
            ...next.players,
            [destOwner]: {
              ...targetPlayer,
              discard: [...targetPlayer.discard, stored],
            },
          },
        };
      }
      break;
    }

    case 'FIELD': {
      const fieldPlayer = next.players[owner];
      let destRow: BoardRow;
      if (options?.targetRow) {
        destRow = options.targetRow;
      } else if (reverted.region === 'Future' || reverted.region === 'Front') {
        destRow = 'front';
      } else if (reverted.region === 'Past' || reverted.region === 'Back') {
        destRow = 'back';
      } else {
        destRow = findOpenSlotInRow(next, owner, 'front') ? 'front' : 'back';
      }

      const cardIgnoresLimit = doesCardIgnoreSlotLimit(reverted, destRow, options?.customFlags);
      let openSlot: { slots: Array<BoardCardInstance | null>; slotIndex: number } | null = null;
      if (cardIgnoresLimit) {
        const overflow = findOrExpandOverflowSlot(next, owner, destRow);
        openSlot = { slots: overflow.nextSlots, slotIndex: overflow.slotIndex };
      } else {
        if (
          options?.targetSlotIndex !== undefined &&
          options.targetSlotIndex >= 0 &&
          options.targetSlotIndex < getRowSlotCapacity(next, fieldPlayer, destRow)
        ) {
          const rawSlots =
            destRow === 'front' ? [...fieldPlayer.frontSlots] : [...fieldPlayer.backSlots];
          const nonIgnoredOccupied = rawSlots.filter(
            (s) => s !== null && !doesInstanceIgnoreSlotLimit(s, destRow)
          ).length;
          while (rawSlots.length <= options.targetSlotIndex) rawSlots.push(null);
          if (
            nonIgnoredOccupied < getRowSlotCapacity(next, fieldPlayer, destRow) &&
            rawSlots[options.targetSlotIndex] === null &&
            !isSlotLocked(next, owner, destRow, options.targetSlotIndex)
          ) {
            openSlot = { slots: rawSlots, slotIndex: options.targetSlotIndex };
          }
        }
        if (!openSlot) {
          openSlot = findOpenSlotInRow(next, owner, destRow);
        }
      }

      // Full-row Herald handling (CNR01 L2: trigger (Play) effects, then destroy)
      if (!openSlot) {
        if (hasFactionAccess(fieldPlayer, 'Chronites', 2)) {
          next = pushEvent(
            next,
            owner,
            'EFFECT',
            `Chronites L2: No open ${destRow === 'front' ? 'Future' : 'Past'} slot for Heralded ${reverted.name} → triggering (Play) then destroying.`
          );
          next = fireOnCardHeraldedHooks(next, actor, owner, reverted, 'FIELD');
          const script = getCardScript(reverted);
          const ops: EffectOp[] = [
            ...(!options?.skipPlayEffects && !options?.effectsDisabled && script?.onPlay
              ? script.onPlay
              : []),
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'CN_FULL_ROW_DESTROY',
              label: `Destroy ${reverted.name} (full row)`,
              payload: { card: reverted, owner: trueOwner, controller: owner },
            },
          ];
          next = runEffectOps(
            next,
            ops,
            { actor: owner, sourceCard: reverted, sourceInstanceId: null },
            options?.cardCatalog
          );
          return next;
        }

        next = sendCardToDiscard(next, owner, reverted, { forceRevert: true });
        return pushEvent(
          next,
          owner,
          'ERROR',
          `No open ${destRow === 'front' ? 'Future' : 'Past'} slot for Heralded ${reverted.name} → sent to Discard.`
        );
      }

      const arenaL2Unexhausted =
        cardHasFaction(reverted, 'Arena') && hasFactionAccess(fieldPlayer, 'Arena', 2);
      const exhausted =
        options?.exhausted !== undefined
          ? options.exhausted
          : isMinionCard(reverted)
            ? !arenaL2Unexhausted
            : false;

      // Keyword #66 (Unique): check AFTER confirming an open slot exists
      const existingUnique = findControlledUniqueConflict(next, owner, reverted);
      if (existingUnique) {
        if (isSlotLocked(next, existingUnique.playerId, existingUnique.row, existingUnique.slotIndex)) {
          next = sendCardToDiscard(next, owner, {
            ...reverted,
            originalOwner: trueOwner,
            destroyedBeforeDiscard: true,
          });
          return pushEvent(
            next,
            owner,
            'RESOLVE',
            `Unique rule: existing ${reverted.name} is in a locked slot — newly Heralded ${reverted.name} was destroyed before (Play) effects.`
          );
        }
        const baseDirectOp = {
          op: 'UNIQUE_RESOLVE_DIRECT' as const,
          existingInstanceId: existingUnique.instance.instanceId,
          placementKind: 'HERALD' as const,
          owner,
          trueOwner,
          actor,
          card: reverted,
          destRow,
          exhausted,
          setAtk: options?.setAtk,
          setHp: options?.setHp,
          effectsDisabled: options?.effectsDisabled,
          skipPlayEffects: options?.skipPlayEffects,
          customFlags: options?.customFlags,
          customCounters: options?.customCounters,
          afterPlayOps: options?.afterPlayOps,
          reason: options?.reason,
        };
        return {
          ...next,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: owner,
            title: `Unique Card Conflict — ${reverted.name}`,
            description: `You already control a Unique "${reverted.name}" on the field. Destroy the existing one to Herald the new copy, or destroy the newly Heralded copy before its (Play) effects trigger.`,
            options: [
              {
                label: `Destroy existing ${reverted.name} (${existingUnique.row} #${existingUnique.slotIndex + 1}) & Herald new copy`,
                ops: [{ ...baseDirectOp, mode: 'DESTROY_EXISTING' }],
              },
              {
                label: `Destroy newly Heralded ${reverted.name} (keep existing)`,
                ops: [{ ...baseDirectOp, mode: 'DESTROY_NEW' }],
              },
            ],
            remainingOps: [],
            context: {
              actor: owner,
              sourceCard: reverted,
              sourceInstanceId: null,
            },
          },
        };
      }

      const instance = makeBoardInstance(
        `inst-${next.nextInstanceSeq}`,
        reverted,
        owner,
        destRow,
        openSlot.slotIndex,
        exhausted,
        {
          owner: trueOwner,
          controller: owner,
          currentAtk: options?.setAtk !== undefined ? options.setAtk : reverted.atk,
          currentHp: options?.setHp !== undefined ? options.setHp : reverted.hp,
          maxHp: options?.setHp !== undefined ? options.setHp : reverted.hp,
          effectsDisabled: Boolean(options?.effectsDisabled),
          customFlags: options?.customFlags ? { ...options.customFlags } : {},
          customCounters: options?.customCounters ? { ...options.customCounters } : {},
        }
      );

      openSlot.slots[openSlot.slotIndex] = instance;

      next = {
        ...next,
        nextInstanceSeq: next.nextInstanceSeq + 1,
        cardsPlayedThisTurn: (next.cardsPlayedThisTurn ?? 0) + 1,
        players: {
          ...next.players,
          [owner]: {
            ...fieldPlayer,
            frontSlots: destRow === 'front' ? openSlot.slots : fieldPlayer.frontSlots,
            backSlots: destRow === 'back' ? openSlot.slots : fieldPlayer.backSlots,
          },
        },
      };
      next = normalizePlayerBoardSlots(next, owner);
      const livePlaced = findBoardInstance(next, instance.instanceId)?.instance ?? instance;

      if (options?.reason) {
        next = pushEvent(
          next,
          owner,
          'EFFECT',
          `Heralded ${reverted.name} to ${destRow === 'front' ? 'Future' : 'Past'} Slot ${livePlaced.slotIndex + 1} (${options.reason}).`
        );
      } else {
        next = pushEvent(
          next,
          owner,
          'EFFECT',
          `Heralded ${reverted.name} to ${destRow === 'front' ? 'Future' : 'Past'} Slot ${livePlaced.slotIndex + 1}.`
        );
      }

      next = firePlayWatchers(next, owner, livePlaced);
      next = fireOnCardHeraldedHooks(next, actor, owner, reverted, 'FIELD');

      const script = getCardScript(reverted);
      const playOps: EffectOp[] = [
        ...(!options?.skipPlayEffects && !options?.effectsDisabled && script?.onPlay
          ? script.onPlay
          : []),
        ...(options?.afterPlayOps ?? []),
      ];

      if (playOps.length > 0 && !next.pendingPrompt && next.stage !== 'GAME_OVER') {
        next = runEffectOps(
          next,
          playOps,
          { actor: owner, sourceCard: reverted, sourceInstanceId: instance.instanceId },
          options?.cardCatalog
        );
      }

      return next;
    }
  }

  if (options?.reason) {
    next = pushEvent(
      next,
      actor,
      'EFFECT',
      `Heralded ${reverted.name} to ${toZone} (${options.reason}).`
    );
  }

  next = fireOnCardHeraldedHooks(next, actor, owner, reverted, toZone);
  return next;
}

export function canSpendChroniteSetAside(state: MatchState, playerId: PlayerId): number {
  return state.players[playerId].chroniteSetAsideCards.length;
}

export function hasPendingChronitesGsUse(state: MatchState): PlayerId | null {
  const order: PlayerId[] = [state.firstPlayer, state.firstPlayer === 'P1' ? 'P2' : 'P1'];
  for (const pid of order) {
    const p = state.players[pid];
    if (
      hasFactionAccess(p, 'Chronites', 4, 'CHRONITES_L4_GS_SET_ASIDE', state) &&
      (p.optUsed['CHRONITES_L4_GS_SET_ASIDE'] ?? 0) < 1 &&
      p.hand.length >= 2
    ) {
      return pid;
    }
    if (
      hasFactionAccess(p, 'Arena', 1, 'ARENA_L1_GS_SIDELINE', state) &&
      (p.optUsed['ARENA_L1_GS_SIDELINE'] ?? 0) < 1 &&
      (p.deck.length > 0 || p.hand.length > 0)
    ) {
      return pid;
    }
  }
  return null;
}

export function validateChronitesFactionRule(
  state: MatchState,
  action: Extract<MatchAction, { type: 'ACTIVATE_FACTION_RULE' }>
): { state: MatchState; label: string; error: string | null } {
  const actor = state.players[action.player];
  if (action.ruleId !== 'CHRONITES_L4_GS_SET_ASIDE') {
    return { state, label: '', error: 'Unsupported Chronites faction rule.' };
  }
  if (state.stage !== 'GS_USE') {
    return {
      state,
      label: '',
      error: 'Chronites L4 GS (Use) can only be activated during the post-Mulligan GS (Use) window.',
    };
  }
  if (!hasFactionAccess(actor, 'Chronites', 4, 'CHRONITES_L4_GS_SET_ASIDE')) {
    return { state, label: '', error: 'Requires Chronites Loyalty 4.' };
  }
  if ((actor.optUsed['CHRONITES_L4_GS_SET_ASIDE'] ?? 0) >= 1) {
    return { state, label: '', error: 'Chronites L4 GS (Use) already used.' };
  }
  if (actor.hand.length < 2) {
    return { state, label: '', error: 'Requires 2 cards in hand to set aside.' };
  }
  const updated: MatchState = {
    ...state,
    players: {
      ...state.players,
      [action.player]: {
        ...actor,
        optUsed: { ...actor.optUsed, CHRONITES_L4_GS_SET_ASIDE: 1 },
      },
    },
  };
  return {
    state: updated,
    label: 'Chronites L4 GS (Use): Set 2 aside as 1 CN each & draw 2',
    error: null,
  };
}

export function applyChronitesGsSetAsideIndices(
  state: MatchState,
  playerId: PlayerId,
  handIndices: number[]
): MatchState {
  const p = state.players[playerId];
  const unique = Array.from(new Set(handIndices))
    .filter((i) => i >= 0 && i < p.hand.length)
    .slice(0, 2);
  if (unique.length !== 2) return state;

  const setAsideCards = unique.map((i) => ({ ...p.hand[i], isMpCard: false }));
  const removeSet = new Set(unique);
  const nextHand = p.hand.filter((_, i) => !removeSet.has(i));

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [playerId]: {
        ...p,
        hand: nextHand,
        chroniteSetAsideCards: [...p.chroniteSetAsideCards, ...setAsideCards],
        optUsed: { ...p.optUsed, CHRONITES_L4_GS_SET_ASIDE: 1 },
      },
    },
  };
  next = pushEvent(
    next,
    playerId,
    'EFFECT',
    `Chronites L4 GS (Use): ${p.name} set 2 cards aside (${setAsideCards.map((c) => c.name).join(', ')}) as 1 CN each.`
  );
  next = getEngineOpsApi().drawCards(next, playerId, 2, 'Chronites L4 GS (Use)');
  return next;
}

export function resolveChronitesFactionRule(
  state: MatchState,
  item: FactionRuleStackItem,
  _cardCatalog?: Map<string, CardDefinition>
): MatchState {
  if (item.ruleId !== 'CHRONITES_L4_GS_SET_ASIDE') return state;
  const p = state.players[item.actor];
  if (p.hand.length < 2) return state;

  if (p.hand.length === 2) {
    return applyChronitesGsSetAsideIndices(state, item.actor, [0, 1]);
  }

  const candidates = p.hand.map((c, idx) => ({
    id: `gs-hand:${idx}`,
    label: c.name,
    sublabel: `${c.faction} · Cost ${c.cost || '0'}`,
    ref: { kind: 'HAND_INDEX' as const, owner: item.actor, index: idx },
  }));

  const ruleCard: CardDefinition = {
    num: '',
    id: 'CHRONITES_L4_GS',
    linkedCardId: null,
    layout: 'Rules',
    name: 'Chronites L4 GS (Use)',
    faction: 'Chronites',
    region: 'None',
    type: 'Rules',
    loyaltyLevel: 4,
    cost: '0',
    atk: null,
    hp: null,
    spd: null,
    dur: null,
    effects: '',
    source: 'seed',
  };

  return {
    ...state,
    pendingPrompt: {
      kind: 'CHOOSE_COST_CARDS',
      player: item.actor,
      title: 'Chronites L4 GS (Use) — Set 2 Cards Aside as 1 CN Each',
      description: 'Select 2 cards from your hand to set aside as 1 CN each, then draw 2 cards.',
      minTargets: 2,
      maxTargets: 2,
      candidates,
      continuation: {
        kind: 'FACTION_CUSTOM',
        handlerId: 'CHRONITES_L4_GS_SET_ASIDE_PICK',
        context: { actor: item.actor, sourceCard: ruleCard, sourceInstanceId: null },
      },
    },
  };
}

function fireAgeRevertHooks(
  state: MatchState,
  targetInst: BoardCardInstance,
  direction: 'AGE' | 'REVERT'
): MatchState {
  let next = state;
  const api = getEngineOpsApi();
  const watchers: string[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = next.players[pid];
    for (const inst of [...p.frontSlots, ...p.backSlots]) {
      if (!inst || inst.instanceId === targetInst.instanceId || isBoardCardInactive(inst)) continue;
      watchers.push(inst.instanceId);
      for (const att of inst.attachedActiveCards ?? []) {
        if (!isBoardCardInactive(att)) watchers.push(att.instanceId);
      }
    }
  }
  for (const id of watchers) {
    if (next.stage === 'GAME_OVER') break;
    const fresh = findBoardInstance(next, id);
    if (!fresh) continue;
    for (const h of getEffectiveHooksForInstance(fresh.instance)) {
      if (h.onCardAgedOrReverted) {
        next = h.onCardAgedOrReverted({
          state: next,
          self: fresh.instance,
          owner: fresh.instance.controller,
          targetInst,
          direction,
          api,
        });
      }
    }
  }
  return next;
}

/**
 * Ages (Past -> Future) or Reverts (Future -> Past) a board card instance using `flippedDef`.
 * Preserves `originalOwner`, orphans attached MP/absorbed/active cards (Clarification #2),
 * captures `flippedFromStats`, enters minions exhausted unless unexhausted by `(Play)`,
 * and enforces L2+ full-row `(Play)`-then-destroy (`CNR01`).
 */
export function ageOrRevertBoardInstance(
  state: MatchState,
  boardOwner: PlayerId,
  row: BoardRow,
  slotIndex: number,
  current: BoardCardInstance,
  flippedDef: CardDefinition,
  makeInstance: (
    instanceId: string,
    card: CardDefinition,
    controller: PlayerId,
    row: BoardRow,
    slotIndex: number,
    exhausted: boolean,
    extras?: Partial<BoardCardInstance>
  ) => BoardCardInstance,
  options?: {
    reasonLabel?: string;
    cardCatalog?: Map<string, CardDefinition>;
  }
): MatchState {
  const controller = current.controller ?? boardOwner;
  const trueOwner = current.owner ?? current.card.originalOwner ?? controller;
  const destRow: BoardRow =
    flippedDef.region === 'Future' || flippedDef.region === 'Front' ? 'front' : 'back';
  const direction: 'AGE' | 'REVERT' = destRow === 'front' ? 'AGE' : 'REVERT';
  const actionVerb = direction === 'AGE' ? 'Aged (Past → Future)' : 'Reverted (Future → Past)';

  const flippedFromStats = {
    reason: direction,
    atk: getEffectiveBoardAtk(state, controller, current),
    hp: getEffectiveBoardHp(current),
    spd: getEffectiveSpdInState(state, current.card, controller, current),
    dur: current.currentDur,
  };

  let next = state;
  const api = getEngineOpsApi();

  // Trigger onBeforeLeaveField on the departing face
  for (const h of getEffectiveHooksForInstance(current)) {
    if (h.onBeforeLeaveField) {
      next = h.onBeforeLeaveField({
        state: next,
        self: current,
        owner: controller,
        reason: options?.reasonLabel ?? actionVerb,
        api,
      });
    }
  }

  const latestBoardOwner = next.players[boardOwner];
  const sourceSlots =
    row === 'front' ? [...latestBoardOwner.frontSlots] : [...latestBoardOwner.backSlots];
  if (!sourceSlots[slotIndex] || sourceSlots[slotIndex]!.instanceId !== current.instanceId) {
    return next;
  }
  sourceSlots[slotIndex] = null;

  next = {
    ...next,
    players: {
      ...next.players,
      [boardOwner]: {
        ...latestBoardOwner,
        frontSlots: row === 'front' ? sourceSlots : latestBoardOwner.frontSlots,
        backSlots: row === 'back' ? sourceSlots : latestBoardOwner.backSlots,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, boardOwner);

  // Clarification #2: Attached cards to a Chronite get orphaned when they flip
  if (current.attachedMp.length > 0) {
    next = orphanCardsForPlayer(next, controller, current.attachedMp, {
      forceMp: true,
      reason: `${current.card.name} ${direction === 'AGE' ? 'Aged' : 'Reverted'}`,
    });
  }
  if ((current.absorbedCards ?? []).length > 0) {
    for (const abs of current.absorbedCards) {
      const absCard = abs.faceDownHusk
        ? { ...abs.card, faceState: 'HUSK' as const }
        : abs.card;
      next = rescueOrphanedHusksL3(next, abs.originalOwner, [absCard], {
        reason: `${current.card.name} ${direction === 'AGE' ? 'Aged' : 'Reverted'} (absorbed)`,
        api,
      });
    }
  }
  if ((current.attachedActiveCards ?? []).length > 0) {
    for (const att of current.attachedActiveCards) {
      next = orphanCardsForPlayer(next, att.owner ?? att.controller, [att.card], {
        reason: `${current.card.name} ${direction === 'AGE' ? 'Aged' : 'Reverted'} (attached)`,
      });
    }
  }
  next = releaseBanishedUnder(next, current, `${current.card.name} flipped`);

  const destPlayer = next.players[controller];
  const preservedFlippedDef: CardDefinition = {
    ...flippedDef,
    isMpCard: false,
    faceState: 'NORMAL',
    originalOwner: trueOwner,
  };
  const flipIgnoresLimit = doesCardIgnoreSlotLimit(preservedFlippedDef, destRow);
  const openSlot = flipIgnoresLimit
    ? (() => {
        const ov = findOrExpandOverflowSlot(next, controller, destRow);
        return { slots: ov.nextSlots, slotIndex: ov.slotIndex };
      })()
    : findOpenSlotInRow(next, controller, destRow);

  if (!openSlot) {
    if (hasFactionAccess(destPlayer, 'Chronites', 2)) {
      next = pushEvent(
        next,
        controller,
        'DUR',
        `${current.card.name} ${actionVerb} into ${flippedDef.name}, but no open ${destRow === 'front' ? 'Future' : 'Past'} slot remained → triggering (Play) then destroying.`
      );
      const script = getCardScript(preservedFlippedDef);
      const taggedPlayOps: EffectOp[] = (script?.onPlay ?? []).map((op) =>
        op.op === 'FACTION_CUSTOM'
          ? { ...op, payload: { ...op.payload, flippedFromStats } }
          : op
      );
      const ops: EffectOp[] = [
        ...taggedPlayOps,
        {
          op: 'FACTION_CUSTOM',
          handlerId: 'CN_FULL_ROW_DESTROY',
          label: `Destroy ${preservedFlippedDef.name} (full row)`,
          payload: {
            card: preservedFlippedDef,
            owner: trueOwner,
            controller,
            flippedFromStats,
          },
        },
      ];
      next = runEffectOps(
        next,
        ops,
        { actor: controller, sourceCard: preservedFlippedDef, sourceInstanceId: null },
        options?.cardCatalog
      );
      return maybeOpenAgedPlayReplyOpportunity(
        next,
        controller,
        preservedFlippedDef,
        null,
        direction
      );
    }

    next = sendCardToDiscard(next, controller, {
      ...current.card,
      originalOwner: trueOwner,
      destroyedBeforeDiscard: true,
    });
    return pushEvent(
      next,
      controller,
      'DUR',
      `${current.card.name} hit 0 DUR to flip into ${flippedDef.name}, but no open ${destRow === 'front' ? 'Future' : 'Past'} slot remained → destroyed.`
    );
  }

  const arenaL2Unexhausted =
    cardHasFaction(preservedFlippedDef, 'Arena') && hasFactionAccess(destPlayer, 'Arena', 2);
  const entersExhausted = isMinionCard(preservedFlippedDef) ? !arenaL2Unexhausted : false;

  // Keyword #66 (Unique): check AFTER confirming an open slot exists
  const existingUnique = findControlledUniqueConflict(next, controller, preservedFlippedDef);
  if (existingUnique) {
    if (isSlotLocked(next, existingUnique.playerId, existingUnique.row, existingUnique.slotIndex)) {
      next = sendCardToDiscard(next, controller, {
        ...preservedFlippedDef,
        originalOwner: trueOwner,
        destroyedBeforeDiscard: true,
      });
      return pushEvent(
        next,
        controller,
        'DUR',
        `Unique rule: existing ${preservedFlippedDef.name} is in a locked slot — flipped ${preservedFlippedDef.name} was destroyed before (Play) effects.`
      );
    }
    const baseDirectOp = {
      op: 'UNIQUE_RESOLVE_DIRECT' as const,
      existingInstanceId: existingUnique.instance.instanceId,
      placementKind: 'CHRONITE_FLIP' as const,
      owner: controller,
      trueOwner,
      actor: controller,
      card: preservedFlippedDef,
      destRow,
      exhausted: entersExhausted,
      flippedFromId: current.card.id,
      flippedFromStats,
      flipDirection: direction,
    };
    return {
      ...next,
      pendingPrompt: {
        kind: 'CHOOSE_OPTION',
        player: controller,
        title: `Unique Card Conflict — ${preservedFlippedDef.name}`,
        description: `You already control a Unique "${preservedFlippedDef.name}" on the field. Destroy the existing one to finish flipping into the new copy, or destroy the newly flipped copy before its (Play) effects trigger.`,
        options: [
          {
            label: `Destroy existing ${preservedFlippedDef.name} (${existingUnique.row} #${existingUnique.slotIndex + 1}) & flip into new copy`,
            ops: [{ ...baseDirectOp, mode: 'DESTROY_EXISTING' }],
          },
          {
            label: `Destroy newly flipped ${preservedFlippedDef.name} (keep existing)`,
            ops: [{ ...baseDirectOp, mode: 'DESTROY_NEW' }],
          },
        ],
        remainingOps: [],
        context: {
          actor: controller,
          sourceCard: preservedFlippedDef,
          sourceInstanceId: null,
        },
      },
    };
  }

  const flippedInstance = makeInstance(
    `inst-${next.nextInstanceSeq}`,
    preservedFlippedDef,
    controller,
    destRow,
    openSlot.slotIndex,
    entersExhausted,
    {
      owner: trueOwner,
      controller,
      flippedFromId: current.card.id,
      flippedFromStats,
    }
  );
  openSlot.slots[openSlot.slotIndex] = flippedInstance;

  const latestDest = next.players[controller];
  next = {
    ...next,
    nextInstanceSeq: next.nextInstanceSeq + 1,
    cardsPlayedThisTurn: (next.cardsPlayedThisTurn ?? 0) + 1,
    players: {
      ...next.players,
      [controller]: {
        ...latestDest,
        frontSlots: destRow === 'front' ? openSlot.slots : latestDest.frontSlots,
        backSlots: destRow === 'back' ? openSlot.slots : latestDest.backSlots,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, controller);
  const liveFlipped = findBoardInstance(next, flippedInstance.instanceId)?.instance ?? flippedInstance;

  next = pushEvent(
    next,
    controller,
    'DUR',
    `${current.card.name} ${actionVerb} into ${flippedDef.name} (${destRow === 'front' ? 'Future' : 'Past'} Slot ${liveFlipped.slotIndex + 1}).`
  );

  next = fireAgeRevertHooks(next, liveFlipped, direction);
  next = firePlayWatchers(next, controller, liveFlipped);

  const script = getCardScript(preservedFlippedDef);
  if (script?.onPlay && script.onPlay.length > 0 && !next.pendingPrompt && next.stage !== 'GAME_OVER') {
    next = runEffectOps(
      next,
      script.onPlay,
      {
        actor: controller,
        sourceCard: preservedFlippedDef,
        sourceInstanceId: flippedInstance.instanceId,
      },
      options?.cardCatalog
    );
  }

  return maybeOpenAgedPlayReplyOpportunity(
    next,
    controller,
    preservedFlippedDef,
    flippedInstance,
    direction
  );
}

export function controllerSuppressesReplyOnAge(
  state: MatchState,
  controller: PlayerId
): boolean {
  const p = state.players[controller];
  for (const inst of [...p.frontSlots, ...p.backSlots]) {
    if (!inst || isBoardCardInactive(inst)) continue;
    for (const h of getEffectiveHooksForInstance(inst)) {
      if (h.suppressesReplyOnAge) return true;
    }
    for (const att of inst.attachedActiveCards ?? []) {
      if (isBoardCardInactive(att)) continue;
      for (const h of getEffectiveHooksForInstance(att)) {
        if (h.suppressesReplyOnAge) return true;
      }
    }
  }
  return false;
}

function maybeOpenAgedPlayReplyOpportunity(
  state: MatchState,
  controller: PlayerId,
  agedCard: CardDefinition,
  agedInst: BoardCardInstance | null,
  direction: 'AGE' | 'REVERT'
): MatchState {
  if (direction !== 'AGE') return state;
  if (controllerSuppressesReplyOnAge(state, controller)) {
    return pushEvent(
      state,
      controller,
      'EFFECT',
      `${agedCard.name} played via Aging (Reply Opportunity suppressed).`
    );
  }
  if (
    state.stage !== 'ACTIVE' ||
    state.phase === 'E' ||
    state.replyChain.active ||
    state.pendingPrompt ||
    state.resolutionQueue.length > 0
  ) {
    return state;
  }
  const spd = getEffectiveSpdInState(state, agedCard, controller, agedInst ?? undefined);
  const stackItem = {
    kind: 'ACTIVATE_CARD_EFFECT' as const,
    id: `age-reply-${state.nextEventSeq}`,
    actor: controller,
    sourceCard: agedCard,
    sourceInstanceId: agedInst?.instanceId ?? null,
    abilityId: 'chronites-aged-play-reply',
    label: `${agedCard.name} (Aged play)`,
    spd,
    ops: [],
  };
  const next: MatchState = {
    ...state,
    priorityPlayer: controller,
    replyChain: {
      active: true,
      speedFloor: spd,
      items: [stackItem],
      passedBy: [],
    },
  };
  return pushEvent(
    next,
    controller,
    'PLAY',
    `${agedCard.name} played via Aging (SPD ${spd}) → Reply Opportunity opened (Speed Floor ${spd}).`
  );
}

/**
 * Resolves 0-DUR Age/Revert flips for Chronites cards on `targetPlayerId`'s field.
 */
export function resolveChroniteZeroDurFlip(
  state: MatchState,
  targetPlayerId: PlayerId,
  entry: { row: BoardRow; slotIndex: number; inst: BoardCardInstance },
  flippedDef: CardDefinition,
  makeInstance: (
    instanceId: string,
    card: CardDefinition,
    controller: PlayerId,
    row: BoardRow,
    slotIndex: number,
    exhausted: boolean,
    extras?: Partial<BoardCardInstance>
  ) => BoardCardInstance
): MatchState {
  return ageOrRevertBoardInstance(
    state,
    targetPlayerId,
    entry.row,
    entry.slotIndex,
    entry.inst,
    flippedDef,
    makeInstance,
    { reasonLabel: '0 DUR flip' }
  );
}

/**
 * Completes placing a Heralded Unique card onto the field after Unique conflict resolution
 * confirmed the existing Unique copy left the field.
 */
export function completeHeraldUniquePlacement(
  state: MatchState,
  params: {
    owner: PlayerId;
    trueOwner: PlayerId;
    actor: PlayerId;
    card: CardDefinition;
    destRow: BoardRow;
    exhausted: boolean;
    setAtk?: number;
    setHp?: number;
    effectsDisabled?: boolean;
    skipPlayEffects?: boolean;
    customFlags?: Record<string, boolean>;
    customCounters?: Record<string, number>;
    afterPlayOps?: EffectOp[];
    reason?: string;
    cardCatalog?: Map<string, CardDefinition>;
  }
): MatchState {
  const { owner, trueOwner, actor, card, destRow, exhausted } = params;
  const cardIgnoresLimit = doesCardIgnoreSlotLimit(card, destRow, params.customFlags);
  const openSlot = cardIgnoresLimit
    ? (() => {
        const ov = findOrExpandOverflowSlot(state, owner, destRow);
        return { slots: ov.nextSlots, slotIndex: ov.slotIndex };
      })()
    : findOpenSlotInRow(state, owner, destRow);

  if (!openSlot) {
    const discarded = sendCardToDiscard(state, owner, {
      ...card,
      originalOwner: trueOwner,
    });
    return pushEvent(
      discarded,
      owner,
      'ERROR',
      `No open ${destRow === 'front' ? 'Future' : 'Past'} slot remained for Heralded ${card.name} → sent to Discard.`
    );
  }

  const instance = makeBoardInstance(
    `inst-${state.nextInstanceSeq}`,
    card,
    owner,
    destRow,
    openSlot.slotIndex,
    exhausted,
    {
      owner: trueOwner,
      controller: owner,
      currentAtk: params.setAtk !== undefined ? params.setAtk : card.atk,
      currentHp: params.setHp !== undefined ? params.setHp : card.hp,
      maxHp: params.setHp !== undefined ? params.setHp : card.hp,
      effectsDisabled: Boolean(params.effectsDisabled),
      customFlags: params.customFlags ? { ...params.customFlags } : {},
      customCounters: params.customCounters ? { ...params.customCounters } : {},
    }
  );
  openSlot.slots[openSlot.slotIndex] = instance;

  const fieldPlayer = state.players[owner];
  let next: MatchState = {
    ...state,
    nextInstanceSeq: state.nextInstanceSeq + 1,
    cardsPlayedThisTurn: (state.cardsPlayedThisTurn ?? 0) + 1,
    players: {
      ...state.players,
      [owner]: {
        ...fieldPlayer,
        frontSlots: destRow === 'front' ? openSlot.slots : fieldPlayer.frontSlots,
        backSlots: destRow === 'back' ? openSlot.slots : fieldPlayer.backSlots,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, owner);
  const livePlaced = findBoardInstance(next, instance.instanceId)?.instance ?? instance;

  next = pushEvent(
    next,
    owner,
    'EFFECT',
    `Unique rule: replaced existing copy — Heralded ${card.name} to ${destRow === 'front' ? 'Future' : 'Past'} Slot ${livePlaced.slotIndex + 1}${params.reason ? ` (${params.reason})` : ''}.`
  );

  next = firePlayWatchers(next, owner, livePlaced);
  next = fireOnCardHeraldedHooks(next, actor, owner, card, 'FIELD');

  const script = getCardScript(card);
  const playOps: EffectOp[] = [
    ...(!params.skipPlayEffects && !params.effectsDisabled && script?.onPlay ? script.onPlay : []),
    ...(params.afterPlayOps ?? []),
  ];
  if (playOps.length > 0 && !next.pendingPrompt && next.stage !== 'GAME_OVER') {
    next = runEffectOps(
      next,
      playOps,
      { actor: owner, sourceCard: card, sourceInstanceId: livePlaced.instanceId },
      params.cardCatalog
    );
  }
  return next;
}

/**
 * Completes placing a Chronite Age/Revert Unique card onto the field after Unique conflict
 * resolution confirmed the existing Unique copy left the field.
 */
export function completeChroniteFlipUniquePlacement(
  state: MatchState,
  params: {
    owner: PlayerId;
    trueOwner: PlayerId;
    card: CardDefinition;
    destRow: BoardRow;
    exhausted: boolean;
    flippedFromId?: string | null;
    flippedFromStats?: BoardCardInstance['flippedFromStats'];
    flipDirection?: 'AGE' | 'REVERT';
    cardCatalog?: Map<string, CardDefinition>;
  }
): MatchState {
  const { owner, trueOwner, card, destRow, exhausted } = params;
  const flipIgnoresLimit = doesCardIgnoreSlotLimit(card, destRow);
  const openSlot = flipIgnoresLimit
    ? (() => {
        const ov = findOrExpandOverflowSlot(state, owner, destRow);
        return { slots: ov.nextSlots, slotIndex: ov.slotIndex };
      })()
    : findOpenSlotInRow(state, owner, destRow);

  if (!openSlot) {
    const discarded = sendCardToDiscard(state, owner, {
      ...card,
      originalOwner: trueOwner,
      destroyedBeforeDiscard: true,
    });
    return pushEvent(
      discarded,
      owner,
      'DUR',
      `No open ${destRow === 'front' ? 'Future' : 'Past'} slot remained for flipped ${card.name} → destroyed.`
    );
  }

  const flippedInstance = makeBoardInstance(
    `inst-${state.nextInstanceSeq}`,
    card,
    owner,
    destRow,
    openSlot.slotIndex,
    exhausted,
    {
      owner: trueOwner,
      controller: owner,
      flippedFromId: params.flippedFromId ?? null,
      flippedFromStats: params.flippedFromStats ?? null,
    }
  );
  openSlot.slots[openSlot.slotIndex] = flippedInstance;

  const latestDest = state.players[owner];
  let next: MatchState = {
    ...state,
    nextInstanceSeq: state.nextInstanceSeq + 1,
    cardsPlayedThisTurn: (state.cardsPlayedThisTurn ?? 0) + 1,
    players: {
      ...state.players,
      [owner]: {
        ...latestDest,
        frontSlots: destRow === 'front' ? openSlot.slots : latestDest.frontSlots,
        backSlots: destRow === 'back' ? openSlot.slots : latestDest.backSlots,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, owner);
  const liveFlipped = findBoardInstance(next, flippedInstance.instanceId)?.instance ?? flippedInstance;

  const direction = params.flipDirection ?? (destRow === 'front' ? 'AGE' : 'REVERT');
  next = pushEvent(
    next,
    owner,
    'DUR',
    `Unique rule: replaced existing copy — flipped into ${card.name} (${destRow === 'front' ? 'Future' : 'Past'} Slot ${liveFlipped.slotIndex + 1}).`
  );
  next = fireAgeRevertHooks(next, liveFlipped, direction);
  next = firePlayWatchers(next, owner, liveFlipped);

  const script = getCardScript(card);
  if (script?.onPlay && script.onPlay.length > 0 && !next.pendingPrompt && next.stage !== 'GAME_OVER') {
    next = runEffectOps(
      next,
      script.onPlay,
      {
        actor: owner,
        sourceCard: card,
        sourceInstanceId: liveFlipped.instanceId,
      },
      params.cardCatalog
    );
  }

  return maybeOpenAgedPlayReplyOpportunity(next, owner, card, liveFlipped, direction);
}
