import {
  applyLivingOnNonDrawHandEntry,
  describeUniqueConflict,
  findAllControlledUniqueConflicts,
  findBoardInstance,
  findOrExpandOverflowSlot,
  getCardOwner,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  hasOutsideFieldPlayDiscardTax,
  isBoardCardInactive,
  isBoardInstanceImmuneToCardEffects,
  isSlotLocked,
  makeBoardInstance,
  normalizePlayerBoardSlots,
  orphanCardsForPlayer,
  otherPlayer,
  payOutsideFieldPlayDiscardTax,
  pushEvent,
  removeFromShelterLists,
  revertCardToOriginalFace,
  sendCardToDiscard,
} from './board';
import { getCardHooks, getCardScript, getEffectiveHooksForInstance } from './cards';
import {
  applyNonHandMpSpend,
  collectMpCostCandidates,
  parseMpCostSourceIds,
} from './costs';
import {
  checkBeforeNonDestroyLeaveField,
  destroyUnplacedBoardCandidate,
  getEngineOpsApi,
  releaseBanishedUnder,
  type NonDestroyLeaveKind,
} from './damage';
import { runEffectOps } from './effectRunner';
import { hasFactionAccess } from './factionAccess';
import {
  cardHasFaction,
  doesCardIgnoreSlotLimit,
  doesCardMatchPayFilter,
  doesInstanceIgnoreSlotLimit,
  getEffectivePlayCost,
  getEffectiveSpdInState,
  getRowSlotCapacity,
  instHasFaction,
  isMinionCard,
  parseKingdomLevelCost,
  validateCardPlay,
} from './factions';
import {
  buildAbsorbedEntry,
  detachOrphanedAbsorbedCardsFromHost,
  fireOnCardAbsorbedHooks,
} from './geneHunters';
import {
  getStoreCapacityForInstance,
  openMachineStoreWindow,
  spendAvailableMachinePower,
} from './machines';
import { buryCard } from './reanimators';
import type {
  AbsorbedCardEntry,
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
  fromOnField?: boolean;
  targetRow?: BoardRow;
  targetSlotIndex?: number;
  exhausted?: boolean;
  free?: boolean;
  forFree?: boolean;
  cnDiscount?: number;
  bypassLeaveReplacement?: boolean;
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

export type HeraldOptions = HeraldCardOptions;

export function detachAndPayBoardPlayCosts(
  state: MatchState,
  actorId: PlayerId,
  card: CardDefinition,
  options?: {
    cnDiscount?: number;
    excludeAbsorbInstanceId?: string;
    fromOutsideField?: boolean;
  }
): { state: MatchState; absorbedEntries: AbsorbedCardEntry[] } {
  const api = getEngineOpsApi();
  const actor = state.players[actorId];
  const effCost = getEffectivePlayCost(state, actor, card, {
    cnDiscount: options?.cnDiscount,
    fromOutsideField: options?.fromOutsideField,
  });
  let next = state;

  // 1. Arena Cheers / Boos & Machine Material
  let reqC = effCost.arenaCheers;
  let reqB = effCost.arenaBoos;
  if (effCost.arenaEitherCheerOrBoo > 0) {
    if (
      actor.resources.arenaCheers >= effCost.arenaEitherCheerOrBoo &&
      actor.resources.arenaCheers >= actor.resources.arenaBoos
    ) {
      reqC += effCost.arenaEitherCheerOrBoo;
    } else {
      reqB += effCost.arenaEitherCheerOrBoo;
    }
  }
  if (reqC > 0 || reqB > 0 || effCost.machineMaterial > 0) {
    const pNow = next.players[actorId];
    next = {
      ...next,
      players: {
        ...next.players,
        [actorId]: {
          ...pNow,
          resources: {
            ...pNow.resources,
            arenaCheers: Math.max(0, pNow.resources.arenaCheers - reqC),
            arenaBoos: Math.max(0, pNow.resources.arenaBoos - reqB),
            machineMaterial: Math.max(0, pNow.resources.machineMaterial - effCost.machineMaterial),
          },
        },
      },
    };
  }

  // 2. Machine Power
  if (effCost.machinePower > 0) {
    next = spendAvailableMachinePower(next, actorId, effCost.machinePower).state;
  }

  // 3. Sorcerer MP (prefer pool/reserve first, then hand MP so faceup hand cards remain for discard/bury/obliterate)
  if (effCost.sorcererMp > 0) {
    const mpCands = collectMpCostCandidates(next.players[actorId]);
    const sortedMpCands = [...mpCands].sort((a, b) => {
      const rank = (id: string) => (id.startsWith('mp-pool:') ? 0 : id.startsWith('mp-hand:') ? 1 : 2);
      return rank(a.id) - rank(b.id);
    });
    const chosenIds = sortedMpCands.slice(0, effCost.sorcererMp).map((c) => c.id);
    const parsed = parseMpCostSourceIds(chosenIds, mpCands);
    const pNow = next.players[actorId];
    const handRm = new Set(parsed.handIndices);
    const spentHand = parsed.handIndices.map((i) => pNow.hand[i]);
    next = {
      ...next,
      players: {
        ...next.players,
        [actorId]: { ...pNow, hand: pNow.hand.filter((_, i) => !handRm.has(i)) },
      },
    };
    for (const mc of spentHand) {
      next = sendCardToDiscard(next, actorId, mc, { forceMp: true, fromHand: true });
    }
    next = applyNonHandMpSpend(next, actorId, parsed.poolCount, parsed.reserveSpend, api).state;
  }

  // Helper to pick a hand index preferring non-MP cards first
  const popPreferredHandCard = (s: MatchState): { state: MatchState; card: CardDefinition | null } => {
    const curP = s.players[actorId];
    if (curP.hand.length === 0) return { state: s, card: null };
    const nonMpIdx = curP.hand.findIndex((c) => !c.isMpCard);
    const pickIdx = nonMpIdx >= 0 ? nonMpIdx : 0;
    const picked = curP.hand[pickIdx];
    return {
      state: {
        ...s,
        players: {
          ...s.players,
          [actorId]: {
            ...curP,
            hand: curP.hand.filter((_, i) => i !== pickIdx),
          },
        },
      },
      card: picked,
    };
  };

  // 4. Chronite CN (pool -> set-aside moved to removedFromGame -> hand discard)
  if (effCost.chroniteCn > 0) {
    let remCn = effCost.chroniteCn;
    const pNow = next.players[actorId];
    const fromPool = Math.min(remCn, pNow.resources.chroniteCn);
    remCn -= fromPool;
    const setAside = [...(pNow.chroniteSetAsideCards ?? [])];
    const fromSetAside = Math.min(remCn, setAside.length);
    const usedSetAside = setAside
      .splice(0, fromSetAside)
      .map((sc) => revertCardToOriginalFace({ ...sc, originalOwner: sc.originalOwner ?? actorId }));
    remCn -= fromSetAside;
    next = {
      ...next,
      zoneTransitionCountThisTurn:
        (next.zoneTransitionCountThisTurn ?? 0) + usedSetAside.length,
      players: {
        ...next.players,
        [actorId]: {
          ...pNow,
          resources: { ...pNow.resources, chroniteCn: pNow.resources.chroniteCn - fromPool },
          chroniteSetAsideCards: setAside,
          removedFromGame: [...pNow.removedFromGame, ...usedSetAside],
        },
      },
    };
    for (let i = 0; i < remCn && next.players[actorId].hand.length > 0; i++) {
      const popped = popPreferredHandCard(next);
      next = popped.state;
      if (popped.card) {
        next = sendCardToDiscard(next, actorId, popped.card, { fromHand: true });
      }
    }
  }

  // 5. Sorcerers Obliterate hand cost
  for (let i = 0; i < effCost.sorcererObliterate && next.players[actorId].hand.length > 0; i++) {
    const popped = popPreferredHandCard(next);
    next = popped.state;
    if (popped.card) {
      const obl = popped.card;
      const trueOwner = obl.originalOwner ?? actorId;
      const destP = next.players[trueOwner];
      next = {
        ...next,
        zoneTransitionCountThisTurn: (next.zoneTransitionCountThisTurn ?? 0) + 1,
        players: {
          ...next.players,
          [trueOwner]: {
            ...destP,
            oblivion: [
              revertCardToOriginalFace({ ...obl, originalOwner: trueOwner }),
              ...destP.oblivion,
            ],
          },
        },
      };
    }
  }

  // 6. Reanimators Bury hand cost
  for (let i = 0; i < effCost.reanimatorBury && next.players[actorId].hand.length > 0; i++) {
    const popped = popPreferredHandCard(next);
    next = popped.state;
    if (popped.card) {
      next = buryCard(next, actorId, popped.card, 'HAND', api);
    }
  }

  // 7. Gene Hunters Absorb board cost (prefer Husks -> Drones/Crowd Members -> lowest stats)
  const absorbedEntries: AbsorbedCardEntry[] = [];
  if (effCost.geneAbsorb > 0) {
    const candidates: Array<{
      boardOwner: PlayerId;
      row: BoardRow;
      slotIndex: number;
      inst: BoardCardInstance;
      priority: number;
    }> = [];
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const bp = next.players[pid];
      for (const r of ['front', 'back'] as BoardRow[]) {
        const slots = r === 'front' ? bp.frontSlots : bp.backSlots;
        slots.forEach((s, idx) => {
          if (
            !s ||
            s.instanceId === options?.excludeAbsorbInstanceId ||
            s.controller !== actorId ||
            isBoardCardInactive(s) ||
            isSlotLocked(next, pid, r, idx)
          ) {
            return;
          }
          const faceRank =
            s.card.faceState === 'HUSK'
              ? 0
              : s.card.faceState === 'DRONE' || s.card.faceState === 'CROWD_MEMBER'
                ? 100
                : 1000;
          const statScore = Math.max(0, s.currentAtk ?? 0) + Math.max(0, s.currentHp ?? 0);
          candidates.push({
            boardOwner: pid,
            row: r,
            slotIndex: idx,
            inst: s,
            priority: faceRank + statScore,
          });
        });
      }
    }
    candidates.sort((a, b) => a.priority - b.priority);

    let unitsCollected = 0;
    for (const cand of candidates) {
      if (unitsCollected >= effCost.geneAbsorb) break;
      let foundAbs = findBoardInstance(next, cand.inst.instanceId);
      if (!foundAbs || isSlotLocked(next, foundAbs.playerId, foundAbs.row, foundAbs.slotIndex)) {
        continue;
      }
      for (const h of getEffectiveHooksForInstance(foundAbs.instance)) {
        if (h.onBeforeLeaveField) {
          const latestSelf = findBoardInstance(next, cand.inst.instanceId)?.instance ?? foundAbs.instance;
          next = h.onBeforeLeaveField({
            state: next,
            self: latestSelf,
            owner: latestSelf.controller,
            reason: `${card.name} Absorb cost`,
            api,
          });
        }
      }
      foundAbs = findBoardInstance(next, cand.inst.instanceId);
      if (!foundAbs) continue;
      const absInst = foundAbs.instance;
      const absBoardOwner = foundAbs.playerId;
      const ownerP = next.players[absBoardOwner];
      const nextFront =
        foundAbs.row === 'front'
          ? ownerP.frontSlots.map((s, idx) => (idx === foundAbs.slotIndex ? null : s))
          : ownerP.frontSlots;
      const nextBack =
        foundAbs.row === 'back'
          ? ownerP.backSlots.map((s, idx) => (idx === foundAbs.slotIndex ? null : s))
          : ownerP.backSlots;
      next = {
        ...next,
        players: {
          ...next.players,
          [absBoardOwner]: {
            ...ownerP,
            frontSlots: nextFront,
            backSlots: nextBack,
          },
        },
      };
      next = removeFromShelterLists(next, absBoardOwner, absInst.instanceId);
      next = normalizePlayerBoardSlots(next, absBoardOwner);
      if (absInst.attachedMp.length > 0) {
        next = orphanCardsForPlayer(next, absInst.controller, absInst.attachedMp, {
          forceMp: true,
          reason: `${absInst.card.name} Absorbed`,
        });
      }
      for (const att of absInst.attachedActiveCards ?? []) {
        for (const h of getEffectiveHooksForInstance(att)) {
          if (h.onBeforeLeaveField) {
            next = h.onBeforeLeaveField({
              state: next,
              self: att,
              owner: att.controller,
              reason: `${absInst.card.name} Absorbed`,
              api,
            });
          }
        }
        next = sendCardToDiscard(next, att.controller, {
          ...att.card,
          originalOwner: att.owner ?? att.controller,
        });
      }
      if ((absInst.banishedUnder?.length ?? 0) > 0) {
        next = releaseBanishedUnder(next, absInst, `${absInst.card.name} Absorbed`);
      }
      const rawAbsCard = absInst.mimicOriginalCard ?? absInst.card;
      const isHusk = rawAbsCard.faceState === 'HUSK';
      absorbedEntries.push(
        buildAbsorbedEntry(rawAbsCard, absInst.owner, next.nextEventSeq, {
          faceDownHusk: isHusk,
        }),
        ...(absInst.absorbedCards ?? [])
      );
      unitsCollected += 1 + (absInst.absorbedCards?.length ?? 0);
    }
  }

  // 8. Zal Tax + Extra Discard
  const discCount = (effCost.zalTax ?? 0) + effCost.extraDiscard;
  for (let i = 0; i < discCount && next.players[actorId].hand.length > 0; i++) {
    const popped = popPreferredHandCard(next);
    next = popped.state;
    if (popped.card) {
      next = sendCardToDiscard(next, actorId, popped.card, { fromHand: true });
    }
  }

  // 9. Track Kingdom LV played & consume activePayDiscount / pendingCostReduction only when applicable
  const finalP = next.players[actorId];
  const baseLv = parseKingdomLevelCost(card.cost);
  const consumedActivePay =
    !effCost.costReductionBlocked &&
    finalP.activePayDiscount !== null &&
    (cardHasFaction(card, 'Kingdom') ||
      hasFactionAccess(finalP, 'Kingdom', 2, undefined, next)) &&
    doesCardMatchPayFilter(card, finalP.activePayDiscount.filter);
  const consumedPendingCostRed =
    !effCost.costReductionBlocked &&
    finalP.pendingCostReduction !== null &&
    finalP.pendingCostReduction.remainingTurns === undefined &&
    (finalP.pendingCostReduction.filter === 'ANY' ||
      (finalP.pendingCostReduction.filter === 'CHRONITES' &&
        cardHasFaction(card, 'Chronites')) ||
      (finalP.pendingCostReduction.filter === 'NON_CHRONITES' &&
        !cardHasFaction(card, 'Chronites')));

  next = {
    ...next,
    players: {
      ...next.players,
      [actorId]: {
        ...finalP,
        playedMaxKingdomLvThisTurn:
          baseLv !== null
            ? Math.max(finalP.playedMaxKingdomLvThisTurn, baseLv)
            : finalP.playedMaxKingdomLvThisTurn,
        activePayDiscount: consumedActivePay ? null : finalP.activePayDiscount,
        pendingCostReduction: consumedPendingCostRed ? null : finalP.pendingCostReduction,
      },
    },
  };

  return { state: next, absorbedEntries };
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
export function heraldCardWithResult(
  state: MatchState,
  owner: PlayerId,
  card: CardDefinition,
  toZone: HeraldDestination,
  options?: HeraldCardOptions
): { state: MatchState; heralded: boolean } {
  const actor = options?.actor ?? owner;
  const trueOwner = getCardOwner(card, owner);
  const reverted = revertCardToOriginalFace({ ...card, originalOwner: trueOwner });
  const isFree = Boolean(options?.forFree ?? options?.free);
  let next = state;

  let precomputedDestRow: BoardRow | null = null;
  if (toZone === 'FIELD') {
    const fieldPlayer = next.players[owner];
    if (options?.targetRow) {
      precomputedDestRow = options.targetRow;
    } else if (reverted.region === 'Future' || reverted.region === 'Front') {
      precomputedDestRow = 'front';
    } else if (reverted.region === 'Past' || reverted.region === 'Back') {
      precomputedDestRow = 'back';
    } else {
      precomputedDestRow = findOpenSlotInRow(next, owner, 'front') ? 'front' : 'back';
    }

    const cardIgnoresLimit = doesCardIgnoreSlotLimit(
      reverted,
      precomputedDestRow,
      options?.customFlags
    );
    if (
      precomputedDestRow === 'front' &&
      !cardIgnoresLimit &&
      !options?.effectsDisabled &&
      cardHasFaction(reverted, 'Arena')
    ) {
      const arenaCap = hasFactionAccess(fieldPlayer, 'Arena', 3, undefined, next) ? 3 : 1;
      const activeArenaFront = fieldPlayer.frontSlots.filter(
        (s) =>
          s !== null &&
          s.instanceId !== options?.fromInstanceId &&
          !isBoardCardInactive(s) &&
          instHasFaction(s, 'Arena') &&
          !doesInstanceIgnoreSlotLimit(s, 'front')
      ).length;
      if (activeArenaFront >= arenaCap) {
        return {
          state: pushEvent(
            next,
            owner,
            'ERROR',
            `Cannot Herald ${reverted.name} to Front: Arena Front limit (${arenaCap}) reached.`
          ),
          heralded: false,
        };
      }
    }

    const fromOutsideField = !options?.fromInstanceId && !options?.fromOnField;
    if (!isFree) {
      const check = validateCardPlay(reverted, fieldPlayer, precomputedDestRow, 0, {
        state: next,
        forHerald: true,
        cnDiscount: options?.cnDiscount,
        excludeAbsorbInstanceId: options?.fromInstanceId,
        ignoreLoyaltyCheck: trueOwner !== owner,
      });
      if (!check.legal) {
        return {
          state: pushEvent(
            next,
            owner,
            'ERROR',
            `Cannot Herald ${reverted.name} to field: ${check.reason ?? 'unable to pay play cost.'}`
          ),
          heralded: false,
        };
      }
    } else if (fromOutsideField && hasOutsideFieldPlayDiscardTax(next, owner) && fieldPlayer.hand.length < 1) {
      return {
        state: pushEvent(
          next,
          owner,
          'ERROR',
          `Cannot Herald ${reverted.name} to field: requires 1 card in hand to discard to play from outside the field.`
        ),
        heralded: false,
      };
    }
  }

  if (options?.fromInstanceId) {
    const leaving = findBoardInstance(next, options.fromInstanceId);
    if (leaving) {
      if (isBoardInstanceImmuneToCardEffects(leaving.instance)) {
        return {
          state: pushEvent(
            next,
            leaving.instance.controller,
            'EFFECT',
            `${leaving.instance.card.name} is immune to card effects and cannot be Heralded off the field.`
          ),
          heralded: false,
        };
      }
      const api = getEngineOpsApi();
      const leaveReason = options.reason ?? `Heralded ${reverted.name} to ${toZone}`;
      if (toZone !== 'FIELD') {
        const leaveKind: NonDestroyLeaveKind =
          toZone === 'HAND'
            ? 'BOUNCE_HAND'
            : toZone === 'DECK_TOP' || toZone === 'DECK_BOTTOM'
              ? 'TUCK_DECK'
              : 'BANISH';
        const leaveRep = checkBeforeNonDestroyLeaveField(
          next,
          leaving.instance.instanceId,
          leaveKind,
          leaveReason,
          { bypassLeaveReplacement: options.bypassLeaveReplacement, api }
        );
        if (leaveRep.preventLeave) {
          return { state: leaveRep.state, heralded: false };
        }
        next = leaveRep.state;
      }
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
          next = detachOrphanedAbsorbedCardsFromHost(next, inst, leaveReason, 'ORPHANED', api);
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
      const handCard = applyLivingOnNonDrawHandEntry(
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
      const fromOutsideField = !options?.fromInstanceId && !options?.fromOnField;
      let paidAbsorbedEntries: AbsorbedCardEntry[] = [];
      if (!isFree) {
        const paid = detachAndPayBoardPlayCosts(next, owner, reverted, {
          cnDiscount: options?.cnDiscount,
          excludeAbsorbInstanceId: options?.fromInstanceId,
          fromOutsideField,
        });
        next = paid.state;
        paidAbsorbedEntries = paid.absorbedEntries;
      } else if (fromOutsideField) {
        const taxPaid = payOutsideFieldPlayDiscardTax(
          next,
          owner,
          options?.reason ?? `Herald ${reverted.name}`
        );
        if (!taxPaid.paid) {
          return { state: next, heralded: false };
        }
        next = taxPaid.state;
      }

      const fieldPlayer = next.players[owner];
      let destRow: BoardRow;
      if (options?.targetRow) {
        destRow = options.targetRow;
      } else if (reverted.region === 'Future' || reverted.region === 'Front') {
        destRow = 'front';
      } else if (reverted.region === 'Past' || reverted.region === 'Back') {
        destRow = 'back';
      } else {
        destRow = findOpenSlotInRow(next, owner, 'front') ? 'front' : (precomputedDestRow ?? 'back');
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

      // Full-row Herald handling (Chronites L2: trigger (Play) effects, then destroy)
      if (!openSlot) {
        if (paidAbsorbedEntries.length > 0) {
          const syntheticHost = makeBoardInstance(
            `inst-herald-host-${next.nextInstanceSeq}`,
            reverted,
            owner,
            destRow,
            0,
            false,
            { owner: trueOwner, controller: owner, absorbedCards: paidAbsorbedEntries }
          );
          next = detachOrphanedAbsorbedCardsFromHost(
            next,
            syntheticHost,
            `${reverted.name} full-row Herald`,
            'HOST_DESTROYED',
            getEngineOpsApi()
          );
        }
        if (hasFactionAccess(next.players[owner], 'Chronites', 2, undefined, next)) {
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
              op: 'DESTROY_UNPLACED_CANDIDATE',
              card: reverted,
              owner: trueOwner,
              controller: owner,
              row: destRow,
              reason: `Chronites L2: ${reverted.name} had no open slot after (Play)`,
            },
          ];
          next = runEffectOps(
            next,
            ops,
            { actor: owner, sourceCard: reverted, sourceInstanceId: null },
            options?.cardCatalog
          );
          return { state: next, heralded: true };
        }

        next = destroyUnplacedBoardCandidate(
          next,
          trueOwner,
          owner,
          reverted,
          destRow,
          `No open ${destRow === 'front' ? 'Future' : 'Past'} slot for Heralded ${reverted.name}`
        );
        return { state: next, heralded: false };
      }

      const arenaL2Unexhausted =
        cardHasFaction(reverted, 'Arena') &&
        hasFactionAccess(next.players[owner], 'Arena', 2, undefined, next);
      const exhausted =
        options?.exhausted !== undefined
          ? options.exhausted
          : isMinionCard(reverted)
            ? !arenaL2Unexhausted
            : false;

      // Keyword #66 (Unique): check AFTER confirming an open slot exists
      const uniqueConflicts = findAllControlledUniqueConflicts(next, owner, reverted);
      if (uniqueConflicts.length > 0) {
        const lockedConflict = uniqueConflicts.find((c) =>
          isSlotLocked(next, c.playerId, c.row, c.slotIndex)
        );
        if (lockedConflict) {
          next = destroyUnplacedBoardCandidate(
            next,
            trueOwner,
            owner,
            reverted,
            destRow,
            `Unique rule conflict (${reverted.name})`,
            { absorbedCards: paidAbsorbedEntries }
          );
          next = pushEvent(
            next,
            owner,
            'RESOLVE',
            `Unique rule: existing ${lockedConflict.instance.card.name} is in a locked slot — newly Heralded ${reverted.name} was destroyed before (Play) effects.`
          );
          return { state: next, heralded: false };
        }
        const copy = describeUniqueConflict(reverted, uniqueConflicts, 'Herald');
        const baseDirectOp = {
          op: 'UNIQUE_RESOLVE_DIRECT' as const,
          existingInstanceId: uniqueConflicts[0].instance.instanceId,
          existingInstanceIds: uniqueConflicts.map((c) => c.instance.instanceId),
          placementKind: 'HERALD' as const,
          owner,
          trueOwner,
          actor,
          card: reverted,
          destRow,
          exhausted,
          absorbedOnPlay: paidAbsorbedEntries.length > 0 ? paidAbsorbedEntries : undefined,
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
          state: {
            ...next,
            pendingPrompt: {
              kind: 'CHOOSE_OPTION',
              player: owner,
              title: copy.title,
              description: copy.description,
              options: [
                {
                  label: copy.destroyExistingLabel,
                  ops: [{ ...baseDirectOp, mode: 'DESTROY_EXISTING' }],
                },
                {
                  label: copy.destroyNewLabel,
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
          },
          heralded: true,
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
          absorbedCards: paidAbsorbedEntries,
          effectsDisabled: Boolean(options?.effectsDisabled),
          customFlags: options?.customFlags ? { ...options.customFlags } : {},
          customCounters: options?.customCounters ? { ...options.customCounters } : {},
        }
      );

      openSlot.slots[openSlot.slotIndex] = instance;
      const latestFieldPlayer = next.players[owner];

      next = {
        ...next,
        nextInstanceSeq: next.nextInstanceSeq + 1,
        cardsPlayedThisTurn: (next.cardsPlayedThisTurn ?? 0) + 1,
        players: {
          ...next.players,
          [owner]: {
            ...latestFieldPlayer,
            frontSlots: destRow === 'front' ? openSlot.slots : latestFieldPlayer.frontSlots,
            backSlots: destRow === 'back' ? openSlot.slots : latestFieldPlayer.backSlots,
          },
        },
      };
      next = normalizePlayerBoardSlots(next, owner);
      const livePlaced = findBoardInstance(next, instance.instanceId)?.instance ?? instance;
      if (!isBoardCardInactive(livePlaced) && getStoreCapacityForInstance(livePlaced) > 0) {
        next = openMachineStoreWindow(next, livePlaced.controller);
      }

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
      if (paidAbsorbedEntries.length > 0) {
        const api = getEngineOpsApi();
        for (const absEntry of paidAbsorbedEntries) {
          next = fireOnCardAbsorbedHooks(next, livePlaced.instanceId, absEntry.card, api);
          const selfAbsHook = getCardHooks(absEntry.card)?.onCardAbsorbed;
          const latestHost = findBoardInstance(next, livePlaced.instanceId)?.instance;
          if (selfAbsHook && latestHost) {
            next = selfAbsHook({
              state: next,
              self: latestHost,
              owner: latestHost.controller,
              absorberInst: latestHost,
              absorbedCard: absEntry.card,
              api,
            });
          }
        }
      }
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

      return { state: next, heralded: true };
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
  return { state: next, heralded: true };
}

export function heraldCard(
  state: MatchState,
  owner: PlayerId,
  card: CardDefinition,
  toZone: HeraldDestination,
  options?: HeraldCardOptions
): MatchState {
  return heraldCardWithResult(state, owner, card, toZone, options).state;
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
    next = detachOrphanedAbsorbedCardsFromHost(
      next,
      current,
      `${current.card.name} ${direction === 'AGE' ? 'Aged' : 'Reverted'} (absorbed)`,
      'ORPHANED',
      api
    );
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
    if (hasFactionAccess(destPlayer, 'Chronites', 2, undefined, next)) {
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
          op: 'DESTROY_UNPLACED_CANDIDATE',
          card: preservedFlippedDef,
          owner: trueOwner,
          controller,
          row: destRow,
          reason: `Chronites L2: ${preservedFlippedDef.name} had no open slot after (Play)`,
          flippedFromId: current.card.id,
          flippedFromStats,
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

    next = destroyUnplacedBoardCandidate(
      next,
      trueOwner,
      controller,
      current.card,
      row,
      `${current.card.name} hit 0 DUR to flip into ${flippedDef.name}, but no open ${destRow === 'front' ? 'Future' : 'Past'} slot remained`,
      { skipBeforeLeaveField: true }
    );
    return next;
  }

  const arenaL2Unexhausted =
    cardHasFaction(preservedFlippedDef, 'Arena') && hasFactionAccess(destPlayer, 'Arena', 2);
  const entersExhausted = isMinionCard(preservedFlippedDef) ? !arenaL2Unexhausted : false;

  // Keyword #66 (Unique): check AFTER confirming an open slot exists
  const uniqueConflicts = findAllControlledUniqueConflicts(next, controller, preservedFlippedDef);
  if (uniqueConflicts.length > 0) {
    const lockedConflict = uniqueConflicts.find((c) =>
      isSlotLocked(next, c.playerId, c.row, c.slotIndex)
    );
    if (lockedConflict) {
      next = destroyUnplacedBoardCandidate(
        next,
        trueOwner,
        controller,
        preservedFlippedDef,
        destRow,
        `Unique rule conflict (${preservedFlippedDef.name})`,
        {
          flippedFromId: current.card.id,
          flippedFromStats,
        }
      );
      return pushEvent(
        next,
        controller,
        'DUR',
        `Unique rule: existing ${lockedConflict.instance.card.name} is in a locked slot — flipped ${preservedFlippedDef.name} was destroyed before (Play) effects.`
      );
    }
    const copy = describeUniqueConflict(preservedFlippedDef, uniqueConflicts, 'flip into');
    const baseDirectOp = {
      op: 'UNIQUE_RESOLVE_DIRECT' as const,
      existingInstanceId: uniqueConflicts[0].instance.instanceId,
      existingInstanceIds: uniqueConflicts.map((c) => c.instance.instanceId),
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
        title: copy.title,
        description: copy.description,
        options: [
          {
            label: copy.destroyExistingLabel,
            ops: [{ ...baseDirectOp, mode: 'DESTROY_EXISTING' }],
          },
          {
            label: copy.destroyNewLabel,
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
  if (!isBoardCardInactive(liveFlipped) && getStoreCapacityForInstance(liveFlipped) > 0) {
    next = openMachineStoreWindow(next, liveFlipped.controller);
  }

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
  ) => BoardCardInstance,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  return ageOrRevertBoardInstance(
    state,
    targetPlayerId,
    entry.row,
    entry.slotIndex,
    entry.inst,
    flippedDef,
    makeInstance,
    { reasonLabel: '0 DUR flip', cardCatalog }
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
    return destroyUnplacedBoardCandidate(
      state,
      trueOwner,
      owner,
      card,
      destRow,
      `No open ${destRow === 'front' ? 'Future' : 'Past'} slot remained for Heralded ${card.name}`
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
  if (!isBoardCardInactive(livePlaced) && getStoreCapacityForInstance(livePlaced) > 0) {
    next = openMachineStoreWindow(next, livePlaced.controller);
  }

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
    return destroyUnplacedBoardCandidate(
      state,
      trueOwner,
      owner,
      card,
      destRow,
      `No open ${destRow === 'front' ? 'Future' : 'Past'} slot remained for flipped ${card.name}`,
      {
        flippedFromId: params.flippedFromId ?? null,
        flippedFromStats: params.flippedFromStats ?? null,
      }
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
  if (!isBoardCardInactive(liveFlipped) && getStoreCapacityForInstance(liveFlipped) > 0) {
    next = openMachineStoreWindow(next, liveFlipped.controller);
  }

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
