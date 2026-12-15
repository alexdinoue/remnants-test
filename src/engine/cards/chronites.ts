import { createSeedDataset } from '../../data/tabs';
import {
  findBoardInstance,
  findOrExpandOverflowSlot,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  hasOutsideFieldPlayDiscardTax,
  isBoardCardInactive,
  isSlotLocked,
  normalizePlayerBoardSlots,
  orphanCardsForPlayer,
  otherPlayer,
  pushEvent,
  removeFromShelterLists,
  revertCardToOriginalFace,
  sendCardToDiscard,
  updateBoardInstance,
} from '../board';
import {
  ageOrRevertBoardInstance,
  applyChronitesGsSetAsideIndices,
  hasPendingChronitesGsUse,
  heraldCard,
  heraldCardWithResult,
  type HeraldDestination,
  type HeraldOptions,
} from '../chronites';
import { buildHandCostCandidates } from '../costs';
import {
  applyDamageToBoardCard,
  applyDamageToPlayer,
  checkBeforeNonDestroyLeaveField,
  destroyBoardCard,
  destroyBoardCardByInstanceId,
  getEngineOpsApi,
  obliterateBoardCard,
  obliterateBoardCardByInstanceId,
  releaseBanishedUnder,
} from '../damage';
import { shuffleCards } from '../decks';
import { runEffectOps } from '../effectRunner';
import { hasFactionAccess } from '../factionAccess';
import {
  cardHasFaction,
  computeCardAverageCost,
  doesCardIgnoreSlotLimit,
  doesInstanceIgnoreSlotLimit,
  getEffectivePlayCost,
  getEffectiveSpdInState,
  getRowSlotCapacity,
  instHasFaction,
  instIsMinion,
  instIsSpell,
  validateCardPlay,
  validateLoyalty,
} from '../factions';
import { detachOrphanedAbsorbedCardsFromHost } from '../geneHunters';
import { enterStartPhase } from '../phases';
import { getEffectiveHooksForInstance } from './index';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  CardScriptDefinition,
  CustomOpHandler,
  EffectContext,
  EffectOp,
  EngineOpsApi,
  MatchState,
  PlayerId,
  PromptCandidate,
} from '../types';

let cachedSeedCatalog: Map<string, CardDefinition> | null = null;

function getChronitesCardCatalog(cardCatalog?: Map<string, CardDefinition>): Map<string, CardDefinition> {
  if (cardCatalog && cardCatalog.size > 0) return cardCatalog;
  if (!cachedSeedCatalog) {
    const ds = createSeedDataset();
    cachedSeedCatalog = new Map(ds.cards.map((c) => [c.id, c]));
  }
  return cachedSeedCatalog;
}

function resolveLinkedDef(
  card: CardDefinition,
  cardCatalog?: Map<string, CardDefinition>
): CardDefinition | null {
  if (!card.linkedCardId) return null;
  return getChronitesCardCatalog(cardCatalog).get(card.linkedCardId) ?? null;
}

function getAllControlledInstances(state: MatchState, controller: PlayerId): Array<{
  boardOwner: PlayerId;
  row: BoardRow;
  slotIndex: number;
  inst: BoardCardInstance;
}> {
  const res: Array<{
    boardOwner: PlayerId;
    row: BoardRow;
    slotIndex: number;
    inst: BoardCardInstance;
  }> = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (const row of ['front', 'back'] as BoardRow[]) {
      const slots = row === 'front' ? p.frontSlots : p.backSlots;
      slots.forEach((inst, slotIndex) => {
        if (inst && inst.controller === controller) {
          res.push({ boardOwner: pid, row, slotIndex, inst });
        }
      });
    }
  }
  return res;
}

function moveCardToRow(
  state: MatchState,
  instanceId: string,
  destRow: BoardRow,
  actor: PlayerId,
  sourceName: string
): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found || found.row === destRow) return state;
  if (isSlotLocked(state, found.playerId, found.row, found.slotIndex)) {
    return pushEvent(
      state,
      actor,
      'EFFECT',
      `${sourceName}: ${found.instance.card.name} is in a locked slot and cannot move.`
    );
  }
  const boardP = state.players[found.playerId];
  const isNonSlot = doesInstanceIgnoreSlotLimit(found.instance, destRow);
  const srcSlots = found.row === 'front' ? [...boardP.frontSlots] : [...boardP.backSlots];
  srcSlots[found.slotIndex] = null;

  let destSlots: Array<BoardCardInstance | null>;
  let openIdx = -1;

  if (isNonSlot) {
    const ov = findOrExpandOverflowSlot(state, found.playerId, destRow);
    destSlots = ov.nextSlots;
    openIdx = ov.slotIndex;
  } else {
    const cap = getRowSlotCapacity(state, boardP, destRow);
    destSlots = destRow === 'front' ? [...boardP.frontSlots] : [...boardP.backSlots];
    while (destSlots.length < cap) destSlots.push(null);
    for (let i = 0; i < cap; i++) {
      if (destSlots[i] === null && !isSlotLocked(state, found.playerId, destRow, i)) {
        openIdx = i;
        break;
      }
    }
    if (openIdx === -1) {
      return pushEvent(
        state,
        actor,
        'EFFECT',
        `${sourceName}: no open ${destRow === 'front' ? 'Future' : 'Past'} slot for ${found.instance.card.name}.`
      );
    }
  }

  const movedInst: BoardCardInstance = {
    ...found.instance,
    row: destRow,
    slotIndex: openIdx,
  };
  destSlots[openIdx] = movedInst;

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [found.playerId]: {
        ...boardP,
        frontSlots: destRow === 'front' ? destSlots : srcSlots,
        backSlots: destRow === 'back' ? destSlots : srcSlots,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, found.playerId);
  const liveMoved = findBoardInstance(next, movedInst.instanceId)?.instance ?? movedInst;
  next = pushEvent(
    next,
    actor,
    'EFFECT',
    `${sourceName}: moved ${liveMoved.card.name} to ${destRow === 'front' ? 'Future' : 'Past'} Slot ${liveMoved.slotIndex + 1} without ${destRow === 'front' ? 'Aging' : 'Reverting'}.`
  );
  next = fireOnCardMovedHooks(next, liveMoved);
  return next;
}

function fireOnCardMovedHooks(state: MatchState, movedInst: BoardCardInstance): MatchState {
  let next = state;
  const api = getEngineOpsApi();
  const watchers: string[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = next.players[pid];
    for (const inst of [...p.frontSlots, ...p.backSlots]) {
      if (!inst || isBoardCardInactive(inst)) continue;
      watchers.push(inst.instanceId);
    }
  }
  for (const id of watchers) {
    const fresh = findBoardInstance(next, id);
    if (!fresh) continue;
    for (const h of Object.values(CHRONITES_CARDS)
      .filter((s) => s.cardId === fresh.instance.card.id && s.hooks?.onCardMoved)
      .map((s) => s.hooks!.onCardMoved!)) {
      next = h({
        state: next,
        self: fresh.instance,
        owner: fresh.instance.controller,
        movedInst,
        api,
      });
    }
  }
  return next;
}

function removeFromFieldForHerald(
  state: MatchState,
  found: NonNullable<ReturnType<typeof findBoardInstance>>,
  reason: string
): MatchState {
  let next = state;
  const api = getEngineOpsApi();
  for (const h of getEffectiveHooksForInstance(found.instance)) {
    if (h.onBeforeLeaveField) {
      const latestSelf = findBoardInstance(next, found.instance.instanceId)?.instance ?? found.instance;
      next = h.onBeforeLeaveField({
        state: next,
        self: latestSelf,
        owner: latestSelf.controller,
        reason,
        api,
      });
    }
  }
  const latestFound = findBoardInstance(next, found.instance.instanceId);
  if (!latestFound) return next;
  const { playerId: boardOwner, row, slotIndex, instance: inst } = latestFound;
  const p = next.players[boardOwner];
  const slots = row === 'front' ? [...p.frontSlots] : [...p.backSlots];
  slots[slotIndex] = null;

  next = {
    ...next,
    players: {
      ...next.players,
      [boardOwner]: {
        ...p,
        frontSlots: row === 'front' ? slots : p.frontSlots,
        backSlots: row === 'back' ? slots : p.backSlots,
      },
    },
  };
  next = removeFromShelterLists(next, boardOwner, inst.instanceId);
  if (inst.attachedMp.length > 0) {
    next = orphanCardsForPlayer(next, inst.controller, inst.attachedMp, {
      forceMp: true,
      reason,
    });
  }
  if ((inst.absorbedCards ?? []).length > 0) {
    next = detachOrphanedAbsorbedCardsFromHost(next, inst, reason, 'ORPHANED', api);
  }
  if ((inst.attachedActiveCards ?? []).length > 0) {
    for (const att of inst.attachedActiveCards) {
      for (const h of getEffectiveHooksForInstance(att)) {
        if (h.onBeforeLeaveField) {
          next = h.onBeforeLeaveField({
            state: next,
            self: att,
            owner: att.controller,
            reason,
            api,
          });
        }
      }
      next = orphanCardsForPlayer(next, att.owner ?? att.controller, [att.card], { reason });
    }
  }
  return releaseBanishedUnder(next, inst, reason);
}

function enforceZeroDurOverride(state: MatchState, instanceId: string): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found || found.instance.currentDur === null || found.instance.currentDur > 0) return state;
  let next = state;
  const api = getEngineOpsApi();
  for (const h of getEffectiveHooksForInstance(found.instance)) {
    if (h.onZeroDurOverride) {
      next = h.onZeroDurOverride({
        state: next,
        self: found.instance,
        owner: found.instance.controller,
        api,
      }).state;
    }
  }
  return next;
}

function promptPlanarHopperLeaveChoice(
  state: MatchState,
  self: BoardCardInstance,
  owner: PlayerId
): MatchState {
  return {
    ...state,
    pendingPrompt: {
      kind: 'CHOOSE_OPTION',
      player: owner,
      title: `${self.card.name} — Replace Leaving Field`,
      description: 'Planar Hopper would leave the field not by destruction. Choose where to send it:',
      options: [
        {
          label: 'Herald to Hand',
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN023_REDIRECT_LEAVE', payload: { choice: 'HAND' } }],
        },
        {
          label: 'Herald to Top of Deck',
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN023_REDIRECT_LEAVE', payload: { choice: 'DECK_TOP' } }],
        },
        {
          label: 'Herald to Bottom of Deck',
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN023_REDIRECT_LEAVE', payload: { choice: 'DECK_BOTTOM' } }],
        },
        {
          label: 'Obliterate normally',
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN023_REDIRECT_LEAVE', payload: { choice: 'OBLITERATE' } }],
        },
      ],
      remainingOps: [],
      context: { actor: owner, sourceCard: self.card, sourceInstanceId: self.instanceId },
    },
  };
}

function applySpellHunterBattleEffect(
  state: MatchState,
  self: BoardCardInstance,
  other: BoardCardInstance,
  api: EngineOpsApi
): MatchState {
  const latestOther = api.findBoardInstance(state, other.instanceId);
  if (!latestOther) return state;
  const tInst = latestOther.instance;
  const isSpellTarget =
    instIsSpell(tInst) || tInst.card.type.toLowerCase().includes('spell');
  if (!isSpellTarget) return state;
  const hpVal = tInst.currentDur !== null ? tInst.currentDur : 3;
  const gaveTempHpStat = tInst.card.hp === null && tInst.currentHp === null;
  let next = api.updateBoardInstance(state, tInst.instanceId, (inst) => ({
    ...inst,
    currentHp: hpVal,
    maxHp: gaveTempHpStat ? hpVal : Math.max(inst.maxHp ?? hpVal, hpVal),
    customFlags: gaveTempHpStat
      ? { ...inst.customFlags, tempSpellHpUntilEot: true }
      : inst.customFlags,
  }));
  next = api.pushEvent(
    next,
    self.controller,
    'EFFECT',
    `${self.card.name} (Auto): set ${tInst.card.name}'s HP to ${hpVal} (from DUR) before battle damage.`
  );
  if (hpVal <= 0) {
    next = destroyBoardCardByInstanceId(
      next,
      tInst.instanceId,
      self.controller,
      `${self.card.name} (Auto): spell had 0 DUR (0 HP)`,
      { destroyerInstanceId: self.instanceId }
    );
  }
  return next;
}

function checkTimeThiefSelfHerald(
  state: MatchState,
  instanceId: string,
  reason: string
): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found) return state;
  const inst = found.instance;
  const lowHp = inst.currentHp !== null && inst.currentHp <= 1;
  const lowDur = inst.currentDur !== null && inst.currentDur <= 1;
  if (!lowHp && !lowDur) return state;

  return heraldCard(state, inst.controller, inst.card, 'HAND', {
    actor: inst.controller,
    fromInstanceId: inst.instanceId,
    reason,
  });
}

function checkDimensionWeaverBuff(state: MatchState, instanceId: string): MatchState {
  if ((state.zoneTransitionCountThisTurn ?? 0) < 2) return state;
  const found = findBoardInstance(state, instanceId);
  if (!found || isBoardCardInactive(found.instance)) return state;
  if (found.instance.customCounters?.cn025BuffedTurn === state.turnNumber) return state;

  let next = updateBoardInstance(state, instanceId, (inst) => ({
    ...inst,
    currentAtk: (inst.currentAtk ?? 0) + 1,
    currentHp: (inst.currentHp ?? 0) + 1,
    maxHp: (inst.maxHp ?? 0) + 1,
    customCounters: {
      ...inst.customCounters,
      cn025BuffedTurn: state.turnNumber,
    },
  }));
  return pushEvent(
    next,
    found.instance.controller,
    'EFFECT',
    `${found.instance.card.name} (Auto): 2+ zone transitions this turn → gained +1 ATK / +1 HP!`
  );
}

function finalizePlanarWraithRfg(
  state: MatchState,
  inst: BoardCardInstance,
  reason: string
): MatchState {
  const found = findBoardInstance(state, inst.instanceId);
  if (!found) return state;
  const controller = found.instance.controller;
  const trueOwner = found.instance.owner ?? found.instance.card.originalOwner ?? controller;
  let next = removeFromFieldForHerald(state, found, reason);
  const ownerP = next.players[trueOwner];
  const rfgCard = revertCardToOriginalFace({ ...found.instance.card, originalOwner: trueOwner });
  next = {
    ...next,
    zoneTransitionCountThisTurn: (next.zoneTransitionCountThisTurn ?? 0) + 1,
    players: {
      ...next.players,
      [trueOwner]: {
        ...ownerP,
        removedFromGame: [...ownerP.removedFromGame, rfgCard],
      },
    },
  };
  next = pushEvent(
    next,
    controller,
    'EFFECT',
    `${found.instance.card.name}: removed from the game (${reason}).`
  );
  next = applyDamageToPlayer(
    next,
    controller,
    1,
    found.instance.card.name,
    controller
  ).state;
  return next;
}

function makeStandardBoardInstance(
  instanceId: string,
  card: CardDefinition,
  controller: PlayerId,
  row: BoardRow,
  slotIndex: number,
  exhausted: boolean,
  extras?: Partial<BoardCardInstance>
): BoardCardInstance {
  const trueOwner = extras?.owner ?? card.originalOwner ?? controller;
  return {
    instanceId,
    card: { ...card, isMpCard: false, originalOwner: trueOwner, revealedInHand: false },
    owner: trueOwner,
    controller: extras?.controller ?? controller,
    row,
    slotIndex,
    currentAtk: card.atk !== null ? card.atk + (card.permAtkBonus ?? 0) : null,
    currentHp: card.hp !== null ? card.hp + (card.permHpBonus ?? 0) : null,
    maxHp: card.hp !== null ? card.hp + (card.permHpBonus ?? 0) : null,
    currentDur: card.dur,
    exhausted,
    flippedFromId: null,
    flippedFromStats: null,
    tempAtkRestore: null,
    tempAtkDeltaUntilEot: 0,
    tempAtkDeltaUntilCombatEnd: 0,
    shelteredIds: [],
    attachedMp: [],
    absorbedCards: [],
    mergedCards: [],
    attachedActiveCards: [],
    copiedEffectCard: null,
    effectsDisabled: false,
    linkedTargetInstanceId: null,
    linkedTargetPlayerId: null,
    lockedExhaustedIds: [],
    lockedUntilStartOfPlayer: null,
    markedByInstanceIds: [],
    mimicOriginalCard: null,
    banishedUnder: [],
    autoRefilledEmptyMpThisTurn: false,
    damagePreventOptUsedThisTurn: false,
    preventDamageCharges: 0,
    deathtouchUntilEot: false,
    firestormSelfFinalHit: false,
    firestormDestroysThisTurn: 0,
    customCounters: {},
    customFlags: {},
    customStringFlags: {},
    ...extras,
  };
}

function applyStatDeltaToTarget(
  state: MatchState,
  targetId: string,
  stat: 'ATK' | 'HP' | 'DUR' | 'SPD',
  delta: number,
  sourceName: string,
  actor: PlayerId
): MatchState {
  const found = findBoardInstance(state, targetId);
  if (!found) return state;
  let next = state;
  if (stat === 'ATK' && found.instance.currentAtk !== null) {
    next = updateBoardInstance(next, targetId, (inst) => ({
      ...inst,
      currentAtk: Math.max(0, (inst.currentAtk ?? 0) + delta),
    }));
  } else if (stat === 'HP' && found.instance.currentHp !== null) {
    next = updateBoardInstance(next, targetId, (inst) => {
      const nextHp = Math.max(1, (inst.currentHp ?? 1) + delta);
      return {
        ...inst,
        currentHp: nextHp,
        maxHp: Math.max(inst.maxHp ?? nextHp, nextHp),
      };
    });
  } else if (stat === 'DUR' && found.instance.currentDur !== null) {
    next = updateBoardInstance(next, targetId, (inst) => ({
      ...inst,
      currentDur: Math.max(0, (inst.currentDur ?? 0) + delta),
    }));
  } else if (stat === 'SPD') {
    next = updateBoardInstance(next, targetId, (inst) => ({
      ...inst,
      customCounters: {
        ...inst.customCounters,
        statSpdDelta: (inst.customCounters?.statSpdDelta ?? 0) + delta,
      },
    }));
  }
  next = pushEvent(
    next,
    actor,
    'EFFECT',
    `${sourceName}: changed ${found.instance.card.name}'s ${stat} by ${delta >= 0 ? `+${delta}` : delta}.`
  );
  if (stat === 'DUR') {
    next = enforceZeroDurOverride(next, targetId);
  }
  return next;
}

function collectLegalHeraldFieldFaces(
  state: MatchState,
  fieldOwner: PlayerId,
  rawCard: CardDefinition,
  heraldOptions: HeraldOptions,
  extraPredicate?: (face: CardDefinition) => boolean,
  cardCatalog?: Map<string, CardDefinition>
): CardDefinition[] {
  const p = state.players[fieldOwner];
  const trueOwner = rawCard.originalOwner ?? fieldOwner;
  const baseCard = revertCardToOriginalFace({ ...rawCard, originalOwner: trueOwner });
  const isFree = Boolean(heraldOptions.forFree ?? heraldOptions.free);
  const fromOutsideField = !heraldOptions.fromInstanceId && !heraldOptions.fromOnField;

  let candidateFaces: CardDefinition[] = [baseCard];
  if (
    hasFactionAccess(p, 'Chronites', 2, undefined, state) &&
    cardHasFaction(baseCard, 'Chronites') &&
    baseCard.linkedCardId
  ) {
    const linked = resolveLinkedDef(baseCard, cardCatalog);
    if (linked) {
      const linkedWithOwner: CardDefinition = { ...linked, originalOwner: trueOwner };
      const pastFace = baseCard.region === 'Past' ? baseCard : linkedWithOwner;
      const futureFace = baseCard.region === 'Future' ? baseCard : linkedWithOwner;
      candidateFaces =
        pastFace.id === futureFace.id ? [baseCard] : [pastFace, futureFace];
    }
  }

  return candidateFaces.filter((face) => {
    if (extraPredicate && !extraPredicate(face)) return false;

    const destRow: BoardRow =
      heraldOptions.targetRow ??
      (face.region === 'Future' || face.region === 'Front'
        ? 'front'
        : face.region === 'Past' || face.region === 'Back'
          ? 'back'
          : p.frontSlots
                .slice(0, getRowSlotCapacity(state, p, 'front'))
                .some((s, i) => s === null && !isSlotLocked(state, fieldOwner, 'front', i))
            ? 'front'
            : 'back');

    const cardIgnoresLimit = doesCardIgnoreSlotLimit(face, destRow, heraldOptions.customFlags);
    if (
      destRow === 'front' &&
      !cardIgnoresLimit &&
      !heraldOptions.effectsDisabled &&
      cardHasFaction(face, 'Arena')
    ) {
      const arenaCap = hasFactionAccess(p, 'Arena', 3, undefined, state) ? 3 : 1;
      const activeArenaFront = p.frontSlots.filter(
        (s) =>
          s !== null &&
          s.instanceId !== heraldOptions.fromInstanceId &&
          !isBoardCardInactive(s) &&
          instHasFaction(s, 'Arena') &&
          !doesInstanceIgnoreSlotLimit(s, 'front')
      ).length;
      if (activeArenaFront >= arenaCap) return false;
    }

    const rowCap = getRowSlotCapacity(state, p, destRow);
    const rowSlots = destRow === 'front' ? p.frontSlots : p.backSlots;
    const openIdx = rowSlots
      .slice(0, rowCap)
      .findIndex(
        (s, i) =>
          (s === null || s.instanceId === heraldOptions.fromInstanceId) &&
          !isSlotLocked(state, fieldOwner, destRow, i)
      );
    const canAbsorbFreeSlotInRow =
      !isFree &&
      getEffectivePlayCost(state, p, face, {
        cnDiscount: heraldOptions.cnDiscount,
        fromOutsideField,
      }).geneAbsorb > 0 &&
      rowSlots.some(
        (s, idx) =>
          s !== null &&
          s.instanceId !== heraldOptions.fromInstanceId &&
          s.controller === fieldOwner &&
          !isBoardCardInactive(s) &&
          !isSlotLocked(state, fieldOwner, destRow, idx)
      );
    const canPlaceInRow =
      cardIgnoresLimit ||
      openIdx !== -1 ||
      canAbsorbFreeSlotInRow ||
      hasFactionAccess(p, 'Chronites', 2, undefined, state);
    if (!canPlaceInRow) return false;

    if (!isFree) {
      const check = validateCardPlay(face, p, destRow, Math.max(0, openIdx), {
        state,
        forHerald: true,
        cnDiscount: heraldOptions.cnDiscount,
        excludeAbsorbInstanceId: heraldOptions.fromInstanceId,
        ignoreLoyaltyCheck: trueOwner !== fieldOwner,
      });
      if (!check.legal) return false;
    } else if (
      fromOutsideField &&
      hasOutsideFieldPlayDiscardTax(state, fieldOwner) &&
      p.hand.length < 1
    ) {
      return false;
    }

    return true;
  });
}

function heraldToFieldWithFaceChoice(args: {
  state: MatchState;
  fieldOwner: PlayerId;
  chooserPlayer: PlayerId;
  rawCard: CardDefinition;
  heraldOptions: HeraldOptions;
  context: EffectContext;
  remainingOps?: EffectOp[];
  extraPredicate?: (face: CardDefinition) => boolean;
  cardCatalog?: Map<string, CardDefinition>;
}): { state: MatchState; heralded: boolean } {
  const {
    state,
    fieldOwner,
    chooserPlayer,
    rawCard,
    heraldOptions,
    context,
    remainingOps = [],
    extraPredicate,
    cardCatalog,
  } = args;

  const legalFaces = collectLegalHeraldFieldFaces(
    state,
    fieldOwner,
    rawCard,
    heraldOptions,
    extraPredicate,
    cardCatalog
  );

  if (legalFaces.length <= 1) {
    const chosen = legalFaces[0] ?? revertCardToOriginalFace(rawCard);
    return heraldCardWithResult(state, fieldOwner, chosen, 'FIELD', heraldOptions);
  }

  const [pastFace, futureFace] = legalFaces;
  const serializableOptions: HeraldOptions = {
    ...heraldOptions,
    cardCatalog: undefined,
  };
  return {
    state: {
      ...state,
      promptCancelSnapshot: null,
      pendingPrompt: {
        kind: 'CHOOSE_OPTION',
        player: chooserPlayer,
        title: `${context.sourceCard.name} — Herald Past or Future Face`,
        description: `Chronites [L2]+ allows Heralding either the Past or Future face of ${pastFace.name} / ${futureFace.name} onto ${state.players[fieldOwner].name}'s field.`,
        options: [
          {
            label: `Past: ${pastFace.name} (Cost ${pastFace.cost || '0'})`,
            ops: [
              {
                op: 'FACTION_CUSTOM',
                handlerId: 'CN_COMMIT_HERALD_FACE_CHOICE',
                payload: {
                  fieldOwner,
                  faceCard: pastFace,
                  heraldOptions: serializableOptions,
                },
              },
            ],
          },
          {
            label: `Future: ${futureFace.name} (Cost ${futureFace.cost || '0'})`,
            ops: [
              {
                op: 'FACTION_CUSTOM',
                handlerId: 'CN_COMMIT_HERALD_FACE_CHOICE',
                payload: {
                  fieldOwner,
                  faceCard: futureFace,
                  heraldOptions: serializableOptions,
                },
              },
            ],
          },
        ],
        remainingOps,
        context,
        canCancel: false,
      },
    },
    heralded: true,
  };
}

export const CHRONITES_CUSTOM_OPS: Record<string, CustomOpHandler> = {
  CN_COMMIT_HERALD_FACE_CHOICE: {
    run: ({ state, op, cardCatalog }) => {
      const fieldOwner = op.payload?.fieldOwner as PlayerId | undefined;
      const faceCard = op.payload?.faceCard as CardDefinition | undefined;
      const heraldOptions = (op.payload?.heraldOptions as HeraldOptions | undefined) ?? {};
      if (!fieldOwner || !faceCard) return state;
      return heraldCardWithResult(state, fieldOwner, faceCard, 'FIELD', {
        ...heraldOptions,
        cardCatalog,
      }).state;
    },
  },

  CHRONITES_L4_GS_SET_ASIDE_PICK: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates, cardCatalog }) => {
      const actor = continuation.context.actor;
      const candMap = new Map(candidates.map((c) => [c.id, c]));
      const indices = selectedIds
        .map((id) => {
          const c = candMap.get(id);
          return c?.ref.kind === 'HAND_INDEX' ? c.ref.index : -1;
        })
        .filter((i) => i >= 0);
      let next = applyChronitesGsSetAsideIndices(state, actor, indices);
      if (next.stage === 'GS_USE' && !next.pendingPrompt) {
        const remaining = hasPendingChronitesGsUse(next);
        if (remaining !== null) {
          return { ...next, priorityPlayer: remaining };
        }
        return enterStartPhase({ ...next, stage: 'ACTIVE' }, next.firstPlayer, 1, cardCatalog);
      }
      return next;
    },
  },

  CN_FULL_ROW_DESTROY: {
    run: ({ state, op, context }) => {
      const card = op.payload?.card as CardDefinition | undefined;
      const owner = (op.payload?.owner as PlayerId | undefined) ?? context.actor;
      const controller = (op.payload?.controller as PlayerId | undefined) ?? context.actor;
      if (!card) return state;
      let next = sendCardToDiscard(state, controller, {
        ...card,
        originalOwner: owner,
        destroyedBeforeDiscard: true,
      });
      return pushEvent(
        next,
        controller,
        'DUR',
        `Chronites L2: ${card.name} had no open slot after (Play) → destroyed to Discard.`
      );
    },
  },

  CN_RFG_INSTANCE: {
    run: ({ state, op }) => {
      const instanceId = op.payload?.instanceId as string | undefined;
      if (!instanceId) return state;
      const found = findBoardInstance(state, instanceId);
      if (!found) return state;
      const trueOwner =
        found.instance.owner ?? found.instance.card.originalOwner ?? found.instance.controller;
      let next = removeFromFieldForHerald(state, found, 'Removed from game after (Play)');
      const ownerP = next.players[trueOwner];
      const rfg = revertCardToOriginalFace({ ...found.instance.card, originalOwner: trueOwner });
      next = {
        ...next,
        zoneTransitionCountThisTurn: (next.zoneTransitionCountThisTurn ?? 0) + 1,
        players: {
          ...next.players,
          [trueOwner]: {
            ...ownerP,
            removedFromGame: [...ownerP.removedFromGame, rfg],
          },
        },
      };
      return pushEvent(
        next,
        found.instance.controller,
        'EFFECT',
        `${found.instance.card.name}: removed from the game after Play effects resolved.`
      );
    },
  },

  CN_LOCK_ATTACK_THIS_TURN: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      return updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, lockedAttackThisTurn: true },
      }));
    },
  },

  CN_OBLITERATE_SELF: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      return obliterateBoardCardByInstanceId(
        state,
        context.sourceInstanceId,
        context.actor,
        `${context.sourceCard.name} effect`,
        { fromCardOrFactionEffect: true }
      );
    },
  },

  CN_HERALD_SELF_TO_ZONE: {
    run: ({ state, op, context, cardCatalog }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const toZone = (op.payload?.toZone as HeraldDestination) ?? 'DECK_BOTTOM';
      return heraldCard(state, found.instance.owner, found.instance.card, toZone, {
        actor: context.actor,
        fromInstanceId: found.instance.instanceId,
        allowOpponentDeck: true,
        reason: context.sourceCard.name,
        cardCatalog,
      });
    },
  },

  CN_ADD_SELF_DUR: {
    run: ({ state, op, context }) => {
      if (!context.sourceInstanceId) return state;
      const amount = Number(op.payload?.amount ?? 1);
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.currentDur === null) return state;
      const after = Math.max(0, found.instance.currentDur + amount);
      let next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentDur: after,
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: gained +${amount} DUR (now ${after} DUR).`
      );
    },
  },

  CN_REDUCE_SELF_DUR: {
    run: ({ state, op, context }) => {
      if (!context.sourceInstanceId) return state;
      const amount = Number(op.payload?.amount ?? 1);
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.currentDur === null) return state;
      const after = Math.max(0, found.instance.currentDur - amount);
      let next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentDur: after,
      }));
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: reduced DUR by ${amount} (now ${after} DUR).`
      );
      return enforceZeroDurOverride(next, context.sourceInstanceId);
    },
  },

  CN_DRAW_THEN_DISCARD: {
    run: ({ state, context, api }) => {
      let next = api.drawCards(state, context.actor, 1, context.sourceCard.name);
      const p = next.players[context.actor];
      if (p.hand.length === 0) return next;
      const indices = p.hand.map((_, i) => i);
      return {
        ...next,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: context.actor,
          title: `${context.sourceCard.name} — Discard 1 Card`,
          description: 'Select 1 card from your hand to discard.',
          minTargets: 1,
          maxTargets: 1,
          candidates: buildHandCostCandidates(p, indices, 'cn-disc'),
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'CN_DRAW_THEN_DISCARD',
            context,
          },
        },
      };
    },
    completeCost: ({ state, continuation, selectedIds, candidates }) => {
      const actor = continuation.context.actor;
      const candMap = new Map(candidates.map((c) => [c.id, c]));
      const chosen = candMap.get(selectedIds[0]);
      if (!chosen || chosen.ref.kind !== 'HAND_INDEX') return state;
      const p = state.players[actor];
      const idx = chosen.ref.index;
      if (idx < 0 || idx >= p.hand.length) return state;
      const card = p.hand[idx];
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [actor]: {
            ...p,
            hand: p.hand.filter((_, i) => i !== idx),
          },
        },
      };
      next = sendCardToDiscard(next, actor, card, { fromHand: true });
      return pushEvent(
        next,
        actor,
        'EFFECT',
        `${continuation.context.sourceCard.name}: discarded ${card.name}.`
      );
    },
  },

  CN_REVERT_OWN_CARD: {
    run: ({ state, remainingOps, context, cardCatalog, api }) => {
      const cands: PromptCandidate[] = [];
      for (const entry of getAllControlledInstances(state, context.actor)) {
        if (
          entry.inst.card.region === 'Future' &&
          cardHasFaction(entry.inst.card, 'Chronites') &&
          entry.inst.card.linkedCardId
        ) {
          cands.push({
            id: `board:${entry.inst.instanceId}`,
            label: `${entry.inst.card.name} (Future #${entry.slotIndex + 1})`,
            sublabel: `Revert to Past face`,
            ref: { kind: 'BOARD_CARD', instanceId: entry.inst.instanceId },
          });
        }
      }
      const res = api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN_REVERT_OWN_CARD', label: 'Revert own card' },
        remainingOps,
        context,
        cands,
        'no Future Chronites card on your field to Revert.'
      );
      return res.state;
    },
    applyTargets: ({ state, refs, context, cardCatalog }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      const linked = resolveLinkedDef(found.instance.card, cardCatalog);
      if (!linked) return state;
      return ageOrRevertBoardInstance(
        state,
        found.playerId,
        found.row,
        found.slotIndex,
        found.instance,
        linked,
        makeStandardBoardInstance,
        { reasonLabel: `${context.sourceCard.name} Revert`, cardCatalog }
      );
    },
  },

  CN001_HERALD_BOTTOM: {
    run: ({ state, op, remainingOps, context, cardCatalog }) => {
      const mode = op.payload?.mode as 'DISCARD' | 'DECK' | undefined;
      const p = state.players[context.actor];
      if (mode === 'DISCARD') {
        if (p.discard.length === 0) return state;
        const bottom = p.discard[p.discard.length - 1];
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [context.actor]: { ...p, discard: p.discard.slice(0, -1) },
          },
        };
        return heraldCard(next, context.actor, bottom, 'HAND', {
          actor: context.actor,
          reason: context.sourceCard.name,
          cardCatalog,
        });
      }
      if (mode === 'DECK') {
        if (p.deck.length === 0) return state;
        const bottom = p.deck[p.deck.length - 1];
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [context.actor]: { ...p, deck: p.deck.slice(0, -1) },
          },
        };
        return heraldCard(next, context.actor, bottom, 'HAND', {
          actor: context.actor,
          reason: context.sourceCard.name,
          cardCatalog,
        });
      }

      if (p.discard.length === 0 && p.deck.length === 0) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: both Deck and Discard are empty.`
        );
      }
      if (p.discard.length > 0 && p.deck.length > 0) {
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: context.actor,
            title: `${context.sourceCard.name} — Herald Bottom Card to Hand`,
            description: 'Choose whether to Herald the bottom card of your Discard or your Deck.',
            options: [
              {
                label: `Bottom of Discard (${p.discard[p.discard.length - 1].name})`,
                ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN001_HERALD_BOTTOM', payload: { mode: 'DISCARD' } }],
              },
              {
                label: 'Bottom of Deck',
                ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN001_HERALD_BOTTOM', payload: { mode: 'DECK' } }],
              },
            ],
            remainingOps,
            context,
          },
        };
      }
      const chosenMode = p.discard.length > 0 ? 'DISCARD' : 'DECK';
      return CHRONITES_CUSTOM_OPS.CN001_HERALD_BOTTOM.run({
        state,
        op: { op: 'FACTION_CUSTOM', handlerId: 'CN001_HERALD_BOTTOM', payload: { mode: chosenMode } },
        remainingOps,
        context,
        cardCatalog,
        api: getEngineOpsApi(),
      });
    },
  },

  CN002_AGE_GAIN_ATK: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const fs = found.instance.flippedFromStats;
      if (fs?.reason !== 'AGE' || fs.atk === null || fs.atk <= 0) return state;
      const bonus = fs.atk;
      const next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentAtk: (inst.currentAtk ?? 0) + bonus,
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} (Play): Aged → gained +${bonus} ATK from previous face.`
      );
    },
  },

  CN008_AGE_DUR: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.flippedFromStats?.reason !== 'AGE') return state;
      const next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentDur: (inst.currentDur ?? 0) + 2,
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} (Play): Aged → gained +2 DUR.`
      );
    },
  },

  CN009_REVERT_SELF_BONUS: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.flippedFromStats?.reason !== 'REVERT') return state;
      const afterHp = (found.instance.currentHp ?? 0) - 2;
      let next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentAtk: (inst.currentAtk ?? 0) + 2,
        currentHp: afterHp,
      }));
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} (Play): Reverted → gained +2 ATK and lost 2 HP (now ${Math.max(0, afterHp)} HP).`
      );
      if (afterHp <= 0) {
        next = destroyBoardCardByInstanceId(
          next,
          context.sourceInstanceId,
          'SYSTEM',
          `${found.instance.card.name} Revert -2 HP`,
          { bypassSave: true }
        );
      }
      return next;
    },
  },

  CN009_S_AGE_SELF: {
    run: ({ state, context, cardCatalog, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      let next = api.dealDamageToPlayer(
        state,
        found.instance.owner,
        1,
        found.instance.card.name,
        context.actor
      ).state;
      if (next.stage === 'GAME_OVER') return next;
      const fresh = findBoardInstance(next, context.sourceInstanceId);
      if (!fresh) return next;
      const linked = resolveLinkedDef(fresh.instance.card, cardCatalog);
      if (!linked) return next;
      return ageOrRevertBoardInstance(
        next,
        fresh.playerId,
        fresh.row,
        fresh.slotIndex,
        fresh.instance,
        linked,
        makeStandardBoardInstance,
        { reasonLabel: `${found.instance.card.name} S (Exh) Age`, cardCatalog }
      );
    },
  },

  CN010_AGE_OR_REPLAY: {
    run: ({ state, remainingOps, context, api }) => {
      const cands: PromptCandidate[] = [];
      for (const entry of getAllControlledInstances(state, context.actor)) {
        if (entry.inst.instanceId === context.sourceInstanceId) continue;
        const isPastChronite =
          entry.inst.card.region === 'Past' &&
          cardHasFaction(entry.inst.card, 'Chronites') &&
          Boolean(entry.inst.card.linkedCardId);
        const isNonChronite = !cardHasFaction(entry.inst.card, 'Chronites');
        if (isPastChronite || isNonChronite) {
          cands.push({
            id: `board:${entry.inst.instanceId}`,
            label: `${entry.inst.card.name} (${entry.row === 'front' ? 'Future' : 'Past'} #${entry.slotIndex + 1})`,
            sublabel: isPastChronite ? 'Age to Future' : 'Replay for free',
            ref: { kind: 'BOARD_CARD', instanceId: entry.inst.instanceId },
          });
        }
      }
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN010_AGE_OR_REPLAY', label: 'Age or Replay' },
        remainingOps,
        context,
        cands,
        'no Past Chronite or non-Chronite card to Age/Replay.'
      ).state;
    },
    applyTargets: ({ state, refs, context, cardCatalog, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      if (
        found.instance.card.region === 'Past' &&
        cardHasFaction(found.instance.card, 'Chronites') &&
        found.instance.card.linkedCardId
      ) {
        const linked = resolveLinkedDef(found.instance.card, cardCatalog);
        if (!linked) return state;
        return ageOrRevertBoardInstance(
          state,
          found.playerId,
          found.row,
          found.slotIndex,
          found.instance,
          linked,
          makeStandardBoardInstance,
          { reasonLabel: `${context.sourceCard.name} Age`, cardCatalog }
        );
      }
      return api.replayBoardCardInstance(
        state,
        found,
        context.actor,
        context.sourceCard.name,
        false,
        cardCatalog
      );
    },
  },

  CN010_S_LOSE_HP: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.currentHp === null) return state;
      const nextHp = Math.max(1, found.instance.currentHp - 2);
      const next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentHp: nextHp,
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} S (Auto): lost 2 HP (min 1 → ${nextHp} HP).`
      );
    },
  },

  CN012_R_HERALD_TOP2: {
    run: ({ state, context, cardCatalog, api }) => {
      const p = state.players[context.actor];
      const count = Math.min(2, p.discard.length);
      const taken = p.discard.slice(0, count);
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: {
            ...p,
            discard: p.discard.slice(count),
          },
        },
      };
      for (const card of taken) {
        next = heraldCard(next, context.actor, card, 'HAND', {
          actor: context.actor,
          reason: context.sourceCard.name,
          cardCatalog,
        });
      }
      const afterP = next.players[context.actor];
      if (afterP.hand.length === 0) {
        const owner = context.sourceInstanceId
          ? findBoardInstance(next, context.sourceInstanceId)?.instance.owner ?? context.actor
          : context.actor;
        return api.dealDamageToPlayer(next, owner, 1, context.sourceCard.name, context.actor).state;
      }
      return {
        ...next,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: context.actor,
          title: `${context.sourceCard.name} — Discard 1 Card`,
          description: 'Select 1 card from your hand to discard, then take 1 damage.',
          minTargets: 1,
          maxTargets: 1,
          candidates: buildHandCostCandidates(
            afterP,
            afterP.hand.map((_, i) => i),
            'cn012-disc'
          ),
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'CN012_R_HERALD_TOP2',
            sourceInstanceId: context.sourceInstanceId,
            context,
          },
        },
      };
    },
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const actor = continuation.context.actor;
      const candMap = new Map(candidates.map((c) => [c.id, c]));
      const chosen = candMap.get(selectedIds[0]);
      let next = state;
      if (chosen?.ref.kind === 'HAND_INDEX') {
        const p = next.players[actor];
        const idx = chosen.ref.index;
        if (idx >= 0 && idx < p.hand.length) {
          const dc = p.hand[idx];
          next = {
            ...next,
            players: {
              ...next.players,
              [actor]: { ...p, hand: p.hand.filter((_, i) => i !== idx) },
            },
          };
          next = sendCardToDiscard(next, actor, dc, { fromHand: true });
        }
      }
      const owner = continuation.sourceInstanceId
        ? findBoardInstance(next, continuation.sourceInstanceId)?.instance.owner ?? actor
        : actor;
      return api.dealDamageToPlayer(
        next,
        owner,
        1,
        continuation.context.sourceCard.name,
        actor
      ).state;
    },
  },

  CN013_MOVE_PAST_TO_FUTURE: {
    run: ({ state, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'OWN_BACK_CARD', context, {
        bypassProtection: true,
      });
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN013_MOVE_PAST_TO_FUTURE', label: 'Move Past → Future' },
        remainingOps,
        context,
        cands,
        'no Past (Back) cards to move.',
        { minTargets: 0, maxTargets: Math.min(2, cands.length) }
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      let next = state;
      for (const r of refs) {
        if (r.kind === 'BOARD_CARD') {
          next = moveCardToRow(next, r.instanceId, 'front', context.actor, context.sourceCard.name);
        }
      }
      return next;
    },
  },

  CN014_MOVE_FUTURE_TO_PAST: {
    run: ({ state, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'OWN_FRONT_CARD', context, {
        bypassProtection: true,
      });
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN014_MOVE_FUTURE_TO_PAST', label: 'Move Future → Past' },
        remainingOps,
        context,
        cands,
        'no Future (Front) cards to move.',
        { minTargets: 0, maxTargets: Math.min(2, cands.length) }
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      let next = state;
      for (const r of refs) {
        if (r.kind === 'BOARD_CARD') {
          next = moveCardToRow(next, r.instanceId, 'back', context.actor, context.sourceCard.name);
        }
      }
      return next;
    },
  },

  CN015_SEARCH_AND_BANISH: {
    run: ({ state, remainingOps, context, api }) => {
      const p = state.players[context.actor];
      const cands: PromptCandidate[] = p.deck.map((c, index) => ({
        id: `deck:${index}`,
        label: `${c.name} (${c.id})`,
        sublabel: `${c.type} · Cost ${c.cost || '0'}`,
        ref: { kind: 'DECK_INDEX', index },
      }));
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN015_SEARCH_AND_BANISH', label: 'Search & Banish' },
        remainingOps,
        context,
        cands,
        'Deck is empty.'
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DECK_INDEX') return state;
      const p = state.players[context.actor];
      if (ref.index < 0 || ref.index >= p.deck.length) return state;
      const picked = { ...p.deck[ref.index], isMpCard: false };
      const remDeck = p.deck.filter((_, i) => i !== ref.index);
      const { shuffled, nextSeed } = shuffleCards(remDeck, state.rngSeed);
      let next: MatchState = {
        ...state,
        rngSeed: nextSeed,
        zoneTransitionCountThisTurn: (state.zoneTransitionCountThisTurn ?? 0) + 1,
        players: {
          ...state.players,
          [context.actor]: { ...p, deck: shuffled },
        },
      };
      if (context.sourceInstanceId && findBoardInstance(next, context.sourceInstanceId)) {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          customCounters: { ...inst.customCounters, warningChimeActive: 1 },
          customStringFlags: {
            ...inst.customStringFlags,
            warningChimeCard: JSON.stringify(picked),
            warningChimeOwner: picked.originalOwner ?? context.actor,
          },
        }));
      } else {
        // Full-row (Play)-then-destroy fallback: place searched card on bottom of deck
        const ownerP = next.players[picked.originalOwner ?? context.actor];
        next = {
          ...next,
          players: {
            ...next.players,
            [picked.originalOwner ?? context.actor]: {
              ...ownerP,
              deck: [...ownerP.deck, picked],
            },
          },
        };
      }
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: searched and revealed ${picked.name}, shuffled Deck, and banished it until start of next turn.`
      );
    },
  },

  CN015_S_RETURN_SEARCHED: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.customCounters?.warningChimeActive !== 1) return state;
      const json = found.instance.customStringFlags?.warningChimeCard;
      if (!json) return state;
      const card = JSON.parse(json) as CardDefinition;
      const owner =
        (found.instance.customStringFlags?.warningChimeOwner as PlayerId | undefined) ??
        card.originalOwner ??
        context.actor;
      const ownerP = state.players[owner];
      let next: MatchState = {
        ...state,
        zoneTransitionCountThisTurn: (state.zoneTransitionCountThisTurn ?? 0) + 1,
        players: {
          ...state.players,
          [owner]: {
            ...ownerP,
            deck: [...ownerP.deck, revertCardToOriginalFace({ ...card, originalOwner: owner })],
          },
        },
      };
      next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        customCounters: { ...inst.customCounters, warningChimeActive: 0 },
        customStringFlags: { ...inst.customStringFlags, warningChimeCard: '' },
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} S (Auto): placed banished ${card.name} on bottom of Deck.`
      );
    },
  },

  CN015_G_HERALD_OPP_DISCARD: {
    run: ({ state, remainingOps, context, api }) => {
      const oppId = otherPlayer(context.actor);
      const opp = state.players[oppId];
      const cands: PromptCandidate[] = opp.discard.map((c, index) => ({
        id: `disc:${oppId}:${index}`,
        label: c.isMpCard ? `MP (${c.name})` : c.name,
        sublabel: `${opp.name} Discard`,
        ref: { kind: 'DISCARD_INDEX', owner: oppId, index },
      }));
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN015_G_HERALD_OPP_DISCARD', label: 'Herald Opponent Discard' },
        remainingOps,
        context,
        cands,
        'opponent Discard is empty.'
      ).state;
    },
    applyTargets: ({ state, refs, context, cardCatalog }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DISCARD_INDEX') return state;
      const opp = state.players[ref.owner];
      if (ref.index < 0 || ref.index >= opp.discard.length) return state;
      const picked = opp.discard[ref.index];
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [ref.owner]: {
            ...opp,
            discard: opp.discard.filter((_, i) => i !== ref.index),
          },
        },
      };
      return heraldCard(next, ref.owner, picked, 'DECK_BOTTOM', {
        actor: context.actor,
        reason: context.sourceCard.name,
        allowOpponentDeck: true,
        cardCatalog,
      });
    },
  },

  CN016_PLAY: {
    run: ({ state, op, context, api }) => {
      const p = state.players[context.actor];
      const missing = Math.max(0, p.maxLife - p.life);
      const heal = Math.min(3, missing);
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: { ...p, life: p.life + heal },
        },
      };
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} (Play): healed ${heal} missing HP (${p.life} → ${p.life + heal}/${p.maxLife}).`
      );
      const flippedReason = context.sourceInstanceId
        ? findBoardInstance(next, context.sourceInstanceId)?.instance.flippedFromStats?.reason
        : (op.payload?.flippedFromStats as { reason?: string } | undefined)?.reason;
      if (flippedReason === 'AGE') {
        next = api.drawCards(next, context.actor, 1, `${context.sourceCard.name} (Aged)`);
      }
      return next;
    },
  },

  CN016_D_HERALD_DECK_BOTTOM: {
    run: ({ state, context, cardCatalog }) => {
      const p = state.players[context.actor];
      if (p.deck.length === 0) return state;
      const bottom = p.deck[p.deck.length - 1];
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: { ...p, deck: p.deck.slice(0, -1) },
        },
      };
      return heraldCard(next, context.actor, bottom, 'HAND', {
        actor: context.actor,
        reason: context.sourceCard.name,
        cardCatalog,
      });
    },
  },

  CN019_ARM: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      return updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, accelAbilityReady: true },
      }));
    },
  },

  CN019_ACCEL_USE: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const p = state.players[context.actor];
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: {
            ...p,
            pendingSpdModifier: (p.pendingSpdModifier ?? 0) + 2,
          },
        },
      };
      next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, accelAbilityReady: false },
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: next card played/activated gains +2 SPD.`
      );
    },
  },

  CN019_S_BOOST_SPD: {
    run: ({ state, remainingOps, context, api }) => {
      let next = state;
      if (context.sourceInstanceId) {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, accelAbilityReady: false },
        }));
      }
      const cands = api.collectTargetCandidates(next, 'ANY_BOARD_CARD', context, {});
      return api.promptZoneSelection(
        next,
        { op: 'FACTION_CUSTOM', handlerId: 'CN019_S_BOOST_SPD', label: '+1 SPD' },
        remainingOps,
        context,
        cands,
        'no board cards to increase SPD.'
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      return applyStatDeltaToTarget(state, ref.instanceId, 'SPD', 1, context.sourceCard.name, context.actor);
    },
  },

  CN020_ARM: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      return updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, decelAbilityReady: true },
      }));
    },
  },

  CN020_DISARM: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      return updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, decelAbilityReady: false },
      }));
    },
  },

  CN020_LOWER_PLAY_SPD: {
    run: ({ state, remainingOps, context, api }) => {
      const oppPlays = state.resolutionQueue.filter(
        (it): it is Extract<typeof it, { kind: 'PLAY_CARD' }> =>
          it.kind === 'PLAY_CARD' && it.actor !== context.actor
      );
      if (oppPlays.length === 0) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: no opponent card play on the stack.`
        );
      }
      if (oppPlays.length === 1) {
        return CHRONITES_CUSTOM_OPS.CN020_LOWER_PLAY_SPD.applyTargets!({
          state,
          op: { op: 'FACTION_CUSTOM', handlerId: 'CN020_LOWER_PLAY_SPD' },
          refs: [{ kind: 'STACK_ITEM', stackItemId: oppPlays[0].id }],
          remainingOps,
          context,
          api,
        });
      }
      const cands: PromptCandidate[] = oppPlays.map((it) => ({
        id: `stack:${it.id}`,
        label: `${it.card.name} (${it.actor})`,
        sublabel: `SPD ${it.spd}`,
        ref: { kind: 'STACK_ITEM', stackItemId: it.id },
      }));
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN020_LOWER_PLAY_SPD', label: 'Lower SPD by 2' },
        remainingOps,
        context,
        cands,
        'no opponent card play on the stack.'
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'STACK_ITEM') return state;
      const idx = state.resolutionQueue.findIndex((it) => it.id === ref.stackItemId);
      if (idx === -1) return state;
      const target = state.resolutionQueue[idx];
      if (target.kind !== 'PLAY_CARD') return state;

      const newSpd = Math.max(0, target.spd - 2);
      // Items pushed BEFORE `target` sit AFTER `target` in `resolutionQueue` (LIFO reversed)
      const priorFloor = state.resolutionQueue
        .slice(idx + 1)
        .reduce((max, it) => Math.max(max, 'spd' in it ? it.spd : 0), 0);

      if (target.isReply && newSpd < priorFloor) {
        let next: MatchState = {
          ...state,
          resolutionQueue: state.resolutionQueue.filter((_, i) => i !== idx),
          players: {
            ...state.players,
            [target.actor]: {
              ...state.players[target.actor],
              replyLockedForChain: true,
            },
          },
        };
        if (target.fromHand) {
          next = sendCardToDiscard(next, target.actor, target.card);
        }
        for (const mp of target.attachedMpOnPlay ?? []) {
          next = orphanCardsForPlayer(next, target.actor, [mp], { forceMp: true });
        }
        for (const abs of target.absorbedOnPlay ?? []) {
          next = orphanCardsForPlayer(next, abs.originalOwner, [abs.card]);
        }
        return pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: lowered ${target.card.name}'s SPD (${target.spd} → ${newSpd} < Floor ${priorFloor}), preventing Reply & locking ${next.players[target.actor].name} from Replying for this chain!`
        );
      }

      const nextQueue = state.resolutionQueue.map((it, i) =>
        i === idx ? { ...target, spd: newSpd } : it
      );
      return pushEvent(
        { ...state, resolutionQueue: nextQueue },
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: lowered ${target.card.name}'s SPD (${target.spd} → ${newSpd}).`
      );
    },
  },

  CN021_G_REDUCE_COST: {
    run: ({ state, op, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const durCost = Number(op.payload?.durCost ?? 2);
      const amount = Number(op.payload?.amount ?? 1);
      const filter = (op.payload?.filter as 'CHRONITES' | 'NON_CHRONITES') ?? 'CHRONITES';
      if ((found.instance.currentDur ?? 0) < durCost) return state;

      let next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentDur: Math.max(0, (inst.currentDur ?? 0) - durCost),
        customCounters: {
          ...inst.customCounters,
          cn021UsedTurn: state.turnNumber,
        },
      }));
      const p = next.players[context.actor];
      next = {
        ...next,
        players: {
          ...next.players,
          [context.actor]: {
            ...p,
            pendingCostReduction: { amount, filter },
          },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} G (Use): reduced DUR by ${durCost} to lower next ${filter === 'CHRONITES' ? 'Chronites' : 'non-Chronites'} card cost by ${amount}.`
      );
    },
  },

  CN022_CHECK_SELF_HERALD: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      return checkTimeThiefSelfHerald(state, context.sourceInstanceId, `${context.sourceCard.name} <= 1 HP/DUR`);
    },
  },

  CN022_E_STEAL_STATS: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || (found.instance.currentDur ?? 0) < 3) return state;
      let next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentDur: Math.max(0, (inst.currentDur ?? 0) - 3),
        currentAtk: (inst.currentAtk ?? 0) + 2,
        currentHp: (inst.currentHp ?? 0) + 4,
        maxHp: (inst.maxHp ?? 0) + 4,
      }));
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} E (Use): -3 DUR → +2 ATK / +4 HP.`
      );
      return checkTimeThiefSelfHerald(next, context.sourceInstanceId, `${found.instance.card.name} <= 1 DUR`);
    },
  },

  CN023_REDIRECT_LEAVE: {
    run: ({ state, op, context, cardCatalog }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const choice = (op.payload?.choice as string) ?? 'HAND';
      if (choice === 'OBLITERATE') {
        return obliterateBoardCard(
          state,
          found.playerId,
          found.row,
          found.slotIndex,
          'SYSTEM',
          `${found.instance.card.name} chose obliterate`,
          { bypassSave: true }
        );
      }
      return heraldCard(
        state,
        found.instance.owner,
        found.instance.card,
        choice as HeraldDestination,
        {
          actor: found.instance.controller,
          fromInstanceId: found.instance.instanceId,
          bypassLeaveReplacement: true,
          allowOpponentDeck: true,
          reason: found.instance.card.name,
          cardCatalog,
        }
      );
    },
  },

  CN023_DESTROYED_RFG_DRAW: {
    run: ({ state, context }) => {
      const p = state.players[context.actor];
      const selfIdx = p.discard.findIndex((c) => c.id === 'CN023' || c.linkedCardId === 'CN024');
      if (selfIdx === -1 || p.discard.length < 3) return state;
      const otherIndices = p.discard
        .map((_, idx) => idx)
        .filter((idx) => idx !== selfIdx);
      const candidates: PromptCandidate[] = otherIndices.map((idx) => ({
        id: `disc:${context.actor}:${idx}`,
        label: p.discard[idx].isMpCard ? `MP (${p.discard[idx].name})` : p.discard[idx].name,
        sublabel: 'Discard → Remove from game',
        ref: { kind: 'DISCARD_INDEX', owner: context.actor, index: idx },
      }));
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: context.actor,
          title: `${context.sourceCard.name} — Remove 2 More Discard Cards from Game`,
          description: 'Select 2 more cards from your discard to remove from the game with Planar Hopper, then draw 1.',
          minTargets: 2,
          maxTargets: 2,
          candidates,
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'CN023_DESTROYED_RFG_DRAW',
            context,
          },
        },
      };
    },
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const actor = continuation.context.actor;
      const p = state.players[actor];
      const candMap = new Map(candidates.map((c) => [c.id, c]));
      const chosenIndices = selectedIds
        .map((id) => {
          const c = candMap.get(id);
          return c?.ref.kind === 'DISCARD_INDEX' ? c.ref.index : -1;
        })
        .filter((i) => i >= 0);
      const selfIdx = p.discard.findIndex((c) => c.id === 'CN023' || c.linkedCardId === 'CN024');
      if (selfIdx === -1 || chosenIndices.length < 2) return state;

      const removeSet = new Set<number>([selfIdx, ...chosenIndices]);
      const removed = Array.from(removeSet).map((i) => revertCardToOriginalFace(p.discard[i]));
      let next: MatchState = {
        ...state,
        zoneTransitionCountThisTurn: (state.zoneTransitionCountThisTurn ?? 0) + removed.length,
        players: {
          ...state.players,
          [actor]: {
            ...p,
            discard: p.discard.filter((_, i) => !removeSet.has(i)),
            removedFromGame: [...p.removedFromGame, ...removed],
          },
        },
      };
      next = pushEvent(
        next,
        actor,
        'EFFECT',
        `${continuation.context.sourceCard.name}: removed ${removed.length} cards from the game.`
      );
      return api.drawCards(next, actor, 1, continuation.context.sourceCard.name);
    },
  },

  CN024_ATTACK_ANY_OPP: {
    run: ({ state, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: cannot attack because it is not on the field.`
        );
      }
      const opp = otherPlayer(context.actor);
      const cands: PromptCandidate[] = [];
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const p = state.players[pid];
        for (const row of ['front', 'back'] as BoardRow[]) {
          const slots = row === 'front' ? p.frontSlots : p.backSlots;
          slots.forEach((inst, idx) => {
            if (!inst || inst.controller !== opp) return;
            if (isBoardCardInactive(inst)) return;
            const hp = getEffectiveBoardHp(inst);
            if (hp === null) return;
            cands.push({
              id: `board:${inst.instanceId}`,
              label: `${inst.card.name} (${pid} ${row === 'front' ? 'Future' : 'Past'} #${idx + 1})`,
              sublabel: `HP ${hp}`,
              ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
            });
          });
        }
      }
      if (cands.length === 0) {
        const selfFound = findBoardInstance(state, context.sourceInstanceId);
        if (selfFound?.instance.customFlags?.rfgAfterPlayAndBattle) {
          return finalizePlanarWraithRfg(state, selfFound.instance, 'no opponent field target to battle');
        }
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} (Play): no opponent card with HP to attack.`
        );
      }
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN024_ATTACK_ANY_OPP', label: 'Attack opponent card' },
        remainingOps,
        context,
        cands,
        'no opponent field card with HP to attack.'
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const tgt = findBoardInstance(state, ref.instanceId);
      if (!tgt) return state;
      return api.enqueueAttackOnChain(
        state,
        context.actor,
        context.sourceInstanceId,
        tgt.playerId,
        ref.instanceId
      );
    },
  },

  CN024_CLEANUP_RFG: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId || state.replyChain.active) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || !found.instance.customFlags?.rfgAfterPlayAndBattle) return state;
      return finalizePlanarWraithRfg(state, found.instance, 'post-play cleanup');
    },
  },

  CN024_DIS_HERALD: {
    run: ({ state, context, cardCatalog }) => {
      const actorP = state.players[context.actor];
      const discIdx = actorP.discard.findIndex(
        (c) => !c.isMpCard && (c.id === 'CN024' || c.linkedCardId === 'CN024')
      );
      if (discIdx === -1) return state;
      const futureCard = getChronitesCardCatalog(cardCatalog).get('CN024');
      if (!futureCard) return state;

      const orig = actorP.discard[discIdx];
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: {
            ...actorP,
            discard: actorP.discard.filter((_, i) => i !== discIdx),
          },
        },
      };
      const res = heraldCardWithResult(
        next,
        context.actor,
        { ...futureCard, originalOwner: orig.originalOwner ?? context.actor },
        'FIELD',
        {
          actor: context.actor,
          forFree: false,
          cnDiscount: 1,
          originOverride: {
            zone: 'DISCARD',
            discardOwner: context.actor,
            rawCard: orig,
          },
          reason: 'Planar Wraith S (Dis)',
          cardCatalog,
        }
      );
      if (!res.heralded) {
        const failedP = res.state.players[context.actor];
        return {
          ...res.state,
          players: {
            ...res.state.players,
            [context.actor]: { ...failedP, discard: [orig, ...failedP.discard] },
          },
        };
      }
      return res.state;
    },
  },

  CN024_HAND_HERALD: {
    run: ({ state, context, cardCatalog }) => {
      const futureCard = getChronitesCardCatalog(cardCatalog).get('CN024');
      if (!futureCard) return state;
      const trueOwner = context.sourceCard.originalOwner ?? context.actor;
      return heraldCard(
        state,
        context.actor,
        { ...futureCard, originalOwner: trueOwner },
        'FIELD',
        {
          actor: context.actor,
          forFree: true,
          originOverride: {
            zone: 'HAND',
            handOwner: context.actor,
            originalHandCard: context.sourceCard,
          },
          reason: 'Planar Wraith G/R (Hand)',
          customFlags: { rfgAfterPlayAndBattle: true },
          cardCatalog,
        }
      );
    },
  },

  CN024_OBL_HERALD: {
    run: ({ state, context, cardCatalog }) => {
      const p = state.players[context.actor];
      const obIdx = p.oblivion.findIndex(
        (c) => c.id === 'CN024' || c.linkedCardId === 'CN024' || c.id === context.sourceCard.id
      );
      if (obIdx === -1) return state;
      const orig = p.oblivion[obIdx];
      const futureCard = getChronitesCardCatalog(cardCatalog).get('CN024');
      if (!futureCard) return state;
      const next: MatchState = {
        ...state,
        zoneTransitionCountThisTurn: (state.zoneTransitionCountThisTurn ?? 0) + 1,
        players: {
          ...state.players,
          [context.actor]: {
            ...p,
            oblivion: p.oblivion.filter((_, i) => i !== obIdx),
          },
        },
      };
      const res = heraldCardWithResult(
        next,
        context.actor,
        { ...futureCard, originalOwner: orig.originalOwner ?? context.actor },
        'FIELD',
        {
          actor: context.actor,
          forFree: true,
          originOverride: {
            zone: 'OBLIVION',
            oblivionOwner: context.actor,
            rawCard: orig,
          },
          reason: 'Planar Wraith G/R (Obl)',
          customFlags: { rfgAfterPlayAndBattle: true },
          cardCatalog,
        }
      );
      if (!res.heralded) {
        const failedP = res.state.players[context.actor];
        return {
          ...res.state,
          players: {
            ...res.state.players,
            [context.actor]: { ...failedP, oblivion: [orig, ...failedP.oblivion] },
          },
        };
      }
      return res.state;
    },
  },

  CN025_HERALD_BOTTOM_TO_FIELD: {
    run: ({ state, op, remainingOps, context, cardCatalog }) => {
      const mode = op.payload?.mode as 'DECK' | 'DISCARD' | undefined;
      const p = state.players[context.actor];

      const heraldChosen = (
        raw: CardDefinition,
        s: MatchState,
        sourceMode: 'DECK' | 'DISCARD'
      ): MatchState => {
        return heraldToFieldWithFaceChoice({
          state: s,
          fieldOwner: context.actor,
          chooserPlayer: context.actor,
          rawCard: raw,
          context,
          remainingOps,
          cardCatalog,
          heraldOptions: {
            actor: context.actor,
            forFree: true,
            reason: context.sourceCard.name,
            customFlags: { removeFromGameAfterPlay: true },
            originOverride:
              sourceMode === 'DECK'
                ? {
                    zone: 'DECK',
                    deckOwner: context.actor,
                    position: 'BOTTOM',
                    rawCard: raw,
                  }
                : {
                    zone: 'DISCARD',
                    discardOwner: context.actor,
                    position: 'BOTTOM',
                    rawCard: raw,
                  },
            cardCatalog,
          },
        }).state;
      };

      if (mode === 'DECK') {
        if (p.deck.length === 0) return state;
        const bottom = p.deck[p.deck.length - 1];
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [context.actor]: { ...p, deck: p.deck.slice(0, -1) },
          },
        };
        return heraldChosen(bottom, next, 'DECK');
      }
      if (mode === 'DISCARD') {
        if (p.discard.length === 0) return state;
        const bottom = p.discard[p.discard.length - 1];
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [context.actor]: { ...p, discard: p.discard.slice(0, -1) },
          },
        };
        return heraldChosen(bottom, next, 'DISCARD');
      }

      if (p.deck.length === 0 && p.discard.length === 0) return state;
      if (p.deck.length > 0 && p.discard.length > 0) {
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: context.actor,
            title: `${context.sourceCard.name} — Herald Bottom to Field`,
            description: 'Choose whether to Herald the bottom card of your Deck or Discard to the field for free.',
            options: [
              {
                label: 'Bottom of Deck',
                ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN025_HERALD_BOTTOM_TO_FIELD', payload: { mode: 'DECK' } }],
              },
              {
                label: `Bottom of Discard (${p.discard[p.discard.length - 1].name})`,
                ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN025_HERALD_BOTTOM_TO_FIELD', payload: { mode: 'DISCARD' } }],
              },
            ],
            remainingOps,
            context,
          },
        };
      }
      return CHRONITES_CUSTOM_OPS.CN025_HERALD_BOTTOM_TO_FIELD.run({
        state,
        op: {
          op: 'FACTION_CUSTOM',
          handlerId: 'CN025_HERALD_BOTTOM_TO_FIELD',
          payload: { mode: p.deck.length > 0 ? 'DECK' : 'DISCARD' },
        },
        remainingOps,
        context,
        cardCatalog,
        api: getEngineOpsApi(),
      });
    },
  },

  CN025_CHECK_TRANSITION_BUFF: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      return checkDimensionWeaverBuff(state, context.sourceInstanceId);
    },
  },

  CN026_AGE_GAIN_STATS: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      const fs = found?.instance.flippedFromStats;
      if (!found || fs?.reason !== 'AGE') return state;
      const next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentAtk: (inst.currentAtk ?? 0) + (fs.atk ?? 0),
        currentHp: (inst.currentHp ?? 0) + (fs.hp ?? 0),
        maxHp: (inst.maxHp ?? 0) + (fs.hp ?? 0),
        currentDur: (inst.currentDur ?? 0) + (fs.dur ?? 0),
        customCounters: {
          ...inst.customCounters,
          statSpdDelta: (inst.customCounters?.statSpdDelta ?? 0) + (fs.spd ?? 0),
        },
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} (Play): Aged → gained stats from previous face (+${fs.atk ?? 0}/+${fs.hp ?? 0}, +${fs.spd ?? 0} SPD, +${fs.dur ?? 0} DUR).`
      );
    },
  },

  CN026_BANISH_SET: {
    run: ({ state, op, remainingOps, context }) => {
      if (!context.sourceInstanceId) return state;
      const choice = op.payload?.choice as string | undefined;
      const actorP = state.players[context.actor];
      const oppId = otherPlayer(context.actor);
      const oppP = state.players[oppId];

      if (choice === 'OWN_OBL' || choice === 'OPP_OBL') {
        const targetPid = choice === 'OWN_OBL' ? context.actor : oppId;
        const targetP = state.players[targetPid];
        if (targetP.oblivion.length === 0) return state;
        const cards = [...targetP.oblivion];
        let next: MatchState = {
          ...state,
          zoneTransitionCountThisTurn: (state.zoneTransitionCountThisTurn ?? 0) + cards.length * 2,
          players: {
            ...state.players,
            [targetPid]: { ...targetP, oblivion: [] },
          },
        };
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          customStringFlags: {
            ...inst.customStringFlags,
            eraserCardsJson: JSON.stringify(cards),
            eraserKind: 'OBLIVION',
            eraserOwner: targetPid,
          },
        }));
        return pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: banished ${cards.length} card(s) from ${targetP.name}'s Oblivion under itself.`
        );
      }

      if (choice?.startsWith('BANISHED:')) {
        const holderId = choice.slice('BANISHED:'.length);
        const holder = findBoardInstance(state, holderId);
        if (!holder || holder.instance.customFlags?.lockBanishedUnder) return state;
        let cards: CardDefinition[] = [];
        if (holder.instance.banishedUnder.length > 0) {
          cards = holder.instance.banishedUnder.map((b) => b.card);
          let next = updateBoardInstance(state, holderId, (inst) => ({
            ...inst,
            banishedUnder: [],
          }));
          next = {
            ...next,
            zoneTransitionCountThisTurn: (next.zoneTransitionCountThisTurn ?? 0) + cards.length * 2,
          };
          next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
            ...inst,
            customStringFlags: {
              ...inst.customStringFlags,
              eraserCardsJson: JSON.stringify(cards),
              eraserKind: 'DISCARD_FALLBACK',
              eraserOwner: holder.instance.controller,
            },
          }));
          return pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: banished ${cards.length} card(s) from ${holder.instance.card.name}'s banishment.`
          );
        }
        return state;
      }

      const options: Array<{ label: string; ops: EffectOp[] }> = [];
      if (actorP.oblivion.length > 0) {
        options.push({
          label: `Your Oblivion (${actorP.oblivion.length} card${actorP.oblivion.length > 1 ? 's' : ''})`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN026_BANISH_SET', payload: { choice: 'OWN_OBL' } }],
        });
      }
      if (oppP.oblivion.length > 0) {
        options.push({
          label: `Opponent's Oblivion (${oppP.oblivion.length} card${oppP.oblivion.length > 1 ? 's' : ''})`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN026_BANISH_SET', payload: { choice: 'OPP_OBL' } }],
        });
      }
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        for (const inst of [...state.players[pid].frontSlots, ...state.players[pid].backSlots]) {
          if (
            inst &&
            inst.instanceId !== context.sourceInstanceId &&
            inst.banishedUnder.length > 0 &&
            !inst.customFlags?.lockBanishedUnder
          ) {
            options.push({
              label: `Banished under ${inst.card.name} (${inst.banishedUnder.length})`,
              ops: [
                {
                  op: 'FACTION_CUSTOM',
                  handlerId: 'CN026_BANISH_SET',
                  payload: { choice: `BANISHED:${inst.instanceId}` },
                },
              ],
            });
          }
        }
      }
      if (options.length === 0) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: no Oblivion or banished cards to banish.`
        );
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} — Choose Set to Banish`,
          description: 'Select Oblivion cards or a banished set to banish under Dimension Eraser.',
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  CN029_REVERT_OTHER_TO_DRAW: {
    run: ({ state, remainingOps, context, api }) => {
      const cands: PromptCandidate[] = [];
      for (const entry of getAllControlledInstances(state, context.actor)) {
        if (entry.inst.instanceId === context.sourceInstanceId) continue;
        if (
          entry.inst.card.region === 'Future' &&
          cardHasFaction(entry.inst.card, 'Chronites') &&
          entry.inst.card.linkedCardId
        ) {
          cands.push({
            id: `board:${entry.inst.instanceId}`,
            label: `${entry.inst.card.name} (Future #${entry.slotIndex + 1})`,
            sublabel: 'Revert → Draw 1',
            ref: { kind: 'BOARD_CARD', instanceId: entry.inst.instanceId },
          });
        }
      }
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN029_REVERT_OTHER_TO_DRAW', label: 'Revert & Draw' },
        remainingOps,
        context,
        cands,
        'no other Future Chronite card to Revert.'
      ).state;
    },
    applyTargets: ({ state, refs, context, cardCatalog, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      const linked = resolveLinkedDef(found.instance.card, cardCatalog);
      if (!linked) return state;
      const prevChainLen = state.replyChain.items.length;
      const wasChainActive = state.replyChain.active;
      const next = ageOrRevertBoardInstance(
        state,
        found.playerId,
        found.row,
        found.slotIndex,
        found.instance,
        linked,
        makeStandardBoardInstance,
        { reasonLabel: context.sourceCard.name, cardCatalog }
      );
      const openedFlipChain =
        (!wasChainActive && next.replyChain.active) ||
        (next.replyChain.active && next.replyChain.items.length > prevChainLen);
      if (openedFlipChain) {
        const contItem = {
          kind: 'ACTIVATE_CARD_EFFECT' as const,
          id: `cn029-draw-${next.nextEventSeq}`,
          actor: context.actor,
          sourceCard: context.sourceCard,
          sourceInstanceId: context.sourceInstanceId,
          abilityId: 'cn029-post-revert-draw',
          label: `${context.sourceCard.name} (Draw 1)`,
          spd: 0,
          ops: [{ op: 'DRAW_CARDS' as const, count: 1, target: 'actor' as const }],
          isOuterContinuation: true,
        };
        return {
          ...next,
          nextEventSeq: next.nextEventSeq + 1,
          resolutionQueue: [contItem, ...next.resolutionQueue],
        };
      }
      return api.drawCards(next, context.actor, 1, context.sourceCard.name);
    },
  },

  CN030_DISCARD_TO_AGE: {
    run: ({ state, remainingOps, context, api }) => {
      const p = state.players[context.actor];
      const hasPastTarget = getAllControlledInstances(state, context.actor).some(
        (e) => e.inst.card.region === 'Past' && cardHasFaction(e.inst.card, 'Chronites') && e.inst.card.linkedCardId
      );
      if (p.hand.length === 0 || !hasPastTarget) return state;
      const cands = buildHandCostCandidates(
        p,
        p.hand.map((_, i) => i),
        'cn030-disc'
      );
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: context.actor,
          title: `${context.sourceCard.name} — Discard 1 to Age`,
          description: 'Select 1 card from your hand to discard, then Age one of your cards.',
          minTargets: 1,
          maxTargets: 1,
          candidates: cands,
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'CN030_DISCARD_TO_AGE',
            context,
          },
        },
      };
    },
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const actor = continuation.context.actor;
      const candMap = new Map(candidates.map((c) => [c.id, c]));
      const chosen = candMap.get(selectedIds[0]);
      if (!chosen || chosen.ref.kind !== 'HAND_INDEX') return state;
      const p = state.players[actor];
      const idx = chosen.ref.index;
      if (idx < 0 || idx >= p.hand.length) return state;
      const dc = p.hand[idx];
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [actor]: { ...p, hand: p.hand.filter((_, i) => i !== idx) },
        },
      };
      next = sendCardToDiscard(next, actor, dc, { fromHand: true });

      const ageCands: PromptCandidate[] = [];
      for (const entry of getAllControlledInstances(next, actor)) {
        if (
          entry.inst.card.region === 'Past' &&
          cardHasFaction(entry.inst.card, 'Chronites') &&
          entry.inst.card.linkedCardId
        ) {
          ageCands.push({
            id: `board:${entry.inst.instanceId}`,
            label: `${entry.inst.card.name} (Past #${entry.slotIndex + 1})`,
            sublabel: 'Age to Future',
            ref: { kind: 'BOARD_CARD', instanceId: entry.inst.instanceId },
          });
        }
      }
      return api.promptZoneSelection(
        next,
        { op: 'FACTION_CUSTOM', handlerId: 'CN030_DISCARD_TO_AGE', label: 'Age own card' },
        [],
        continuation.context,
        ageCands,
        'no Past Chronite card to Age.'
      ).state;
    },
    applyTargets: ({ state, refs, context, cardCatalog }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      const linked = resolveLinkedDef(found.instance.card, cardCatalog);
      if (!linked) return state;
      return ageOrRevertBoardInstance(
        state,
        found.playerId,
        found.row,
        found.slotIndex,
        found.instance,
        linked,
        makeStandardBoardInstance,
        { reasonLabel: context.sourceCard.name, cardCatalog }
      );
    },
  },

  CN031_PRISM_DAMAGE: {
    run: ({ state, remainingOps, context, cardCatalog, api }) => {
      const x = Math.floor((state.cardsPlayedThisTurn ?? 0) / 3);
      if (x <= 0) return state;
      return api.runEffectOps(
        state,
        [
          {
            op: 'DEAL_DAMAGE',
            amount: 1,
            filter: 'ANY_TARGET',
            minTargets: 1,
            maxTargets: x,
          },
          ...remainingOps,
        ],
        context,
        cardCatalog
      );
    },
  },

  CN032_FOCUS_DAMAGE: {
    run: ({ state, remainingOps, context, cardCatalog, api }) => {
      const x = Math.floor((state.cardsPlayedThisTurn ?? 0) / 3);
      if (x <= 0) return state;
      return api.runEffectOps(
        state,
        [
          {
            op: 'DEAL_DAMAGE',
            amount: x,
            filter: 'ANY_BOARD_CARD',
            minTargets: 1,
            maxTargets: 1,
          },
          ...remainingOps,
        ],
        context,
        cardCatalog
      );
    },
  },

  CN033_S_GAIN_DUR: {
    run: ({ state, op, remainingOps, context }) => {
      if (!context.sourceInstanceId) return state;
      const step = op.payload?.step as string | undefined;
      if (step === 'DISCARD_EXTRA') {
        const p = state.players[context.actor];
        if (p.hand.length === 0) return state;
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_COST_CARDS',
            player: context.actor,
            title: `${context.sourceCard.name} — Discard 1 for +2 More DUR`,
            description: 'Select 1 card from hand to discard and gain +2 more DUR.',
            minTargets: 1,
            maxTargets: 1,
            candidates: buildHandCostCandidates(
              p,
              p.hand.map((_, i) => i),
              'cn033-disc'
            ),
            continuation: {
              kind: 'FACTION_CUSTOM',
              handlerId: 'CN033_S_GAIN_DUR',
              sourceInstanceId: context.sourceInstanceId,
              context,
            },
          },
        };
      }

      let next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentDur: (inst.currentDur ?? 0) + 2,
      }));
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} S (Use): gained +2 DUR.`
      );
      if (next.players[context.actor].hand.length === 0) return next;
      return {
        ...next,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} — Optional Discard for +2 DUR`,
          description: 'You may discard a card to gain 2 more DUR.',
          options: [
            {
              label: 'Discard 1 card → +2 more DUR',
              ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN033_S_GAIN_DUR', payload: { step: 'DISCARD_EXTRA' } }],
            },
            { label: 'Keep hand', ops: [] },
          ],
          remainingOps,
          context,
        },
      };
    },
    completeCost: ({ state, continuation, selectedIds, candidates }) => {
      const actor = continuation.context.actor;
      const p = state.players[actor];
      const candMap = new Map(candidates.map((c) => [c.id, c]));
      const chosen = candMap.get(selectedIds[0]);
      if (!chosen || chosen.ref.kind !== 'HAND_INDEX') return state;
      const idx = chosen.ref.index;
      if (idx < 0 || idx >= p.hand.length) return state;
      const dc = p.hand[idx];
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [actor]: { ...p, hand: p.hand.filter((_, i) => i !== idx) },
        },
      };
      next = sendCardToDiscard(next, actor, dc, { fromHand: true });
      if (continuation.sourceInstanceId) {
        next = updateBoardInstance(next, continuation.sourceInstanceId, (inst) => ({
          ...inst,
          currentDur: (inst.currentDur ?? 0) + 2,
        }));
      }
      return pushEvent(
        next,
        actor,
        'EFFECT',
        `${continuation.context.sourceCard.name}: discarded ${dc.name} → gained +2 more DUR.`
      );
    },
  },

  CN033_TRANSFER_DUR: {
    run: ({ state }) => state,
    applyTargets: ({ state, op, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const amt = Number(op.payload?.amount ?? 0);
      if (amt <= 0) return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found || found.instance.currentDur === null) return state;
      const next = updateBoardInstance(state, ref.instanceId, (inst) => ({
        ...inst,
        currentDur: (inst.currentDur ?? 0) + amt,
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: transferred ${amt} DUR to ${found.instance.card.name}.`
      );
    },
  },

  CN034_DRAIN_ALL_DUR: {
    run: ({ state, context }) => {
      let lostTotal = 0;
      let next = state;
      const drainedIds: string[] = [];
      for (const entry of getAllControlledInstances(state, context.actor)) {
        if (entry.inst.instanceId === context.sourceInstanceId) continue;
        if (entry.inst.currentDur !== null && entry.inst.currentDur > 0) {
          lostTotal += 1;
          drainedIds.push(entry.inst.instanceId);
          next = updateBoardInstance(next, entry.inst.instanceId, (inst) => ({
            ...inst,
            currentDur: Math.max(0, (inst.currentDur ?? 0) - 1),
          }));
        }
      }
      for (const id of drainedIds) {
        next = enforceZeroDurOverride(next, id);
      }
      if (context.sourceInstanceId && findBoardInstance(next, context.sourceInstanceId)) {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => {
          const newDur = (inst.currentDur ?? 0) + lostTotal;
          return {
            ...inst,
            currentDur: newDur,
            currentHp: newDur,
            maxHp: Math.max(inst.maxHp ?? newDur, newDur),
          };
        });
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} (Play): reduced DUR on ${lostTotal} own card(s) → gained +${lostTotal} DUR.`
        );
        const latest = findBoardInstance(next, context.sourceInstanceId);
        if (latest && (latest.instance.currentDur ?? 0) <= 0) {
          next = destroyBoardCardByInstanceId(
            next,
            context.sourceInstanceId,
            'SYSTEM',
            `${latest.instance.card.name} 0 DUR (0 HP)`
          );
        }
      }
      return next;
    },
  },

  CN034_CHECK_ZERO_DUR: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || (found.instance.currentDur ?? 0) > 0) return state;
      return destroyBoardCardByInstanceId(
        state,
        context.sourceInstanceId,
        'SYSTEM',
        `${found.instance.card.name} 0 DUR (0 HP)`
      );
    },
  },

  CN035_PLAY_ATTACK_BACK: {
    run: ({ state, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const opp = otherPlayer(context.actor);
      const cands: PromptCandidate[] = [];
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const p = state.players[pid];
        p.backSlots.forEach((inst, idx) => {
          if (!inst || inst.controller !== opp) return;
          if (isBoardCardInactive(inst)) return;
          const hp = getEffectiveBoardHp(inst);
          if (hp === null && !instIsSpell(inst)) return;
          cands.push({
            id: `board:${inst.instanceId}`,
            label: `${inst.card.name} (${pid} Past/Back #${idx + 1})`,
            sublabel: hp !== null ? `HP ${hp}` : `Spell (HP ${inst.currentDur ?? 3})`,
            ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
          });
        });
      }
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN035_PLAY_ATTACK_BACK', label: 'Attack Back card' },
        remainingOps,
        context,
        cands,
        'no opposing Back card available to attack.'
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const tgt = findBoardInstance(state, ref.instanceId);
      if (!tgt) return state;
      return api.enqueueAttackOnChain(
        state,
        context.actor,
        context.sourceInstanceId,
        tgt.playerId,
        ref.instanceId
      );
    },
  },

  CN035_E_CLEANUP: {
    run: ({ state }) => {
      let next = state;
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const p = next.players[pid];
        for (const inst of [...p.frontSlots, ...p.backSlots]) {
          if (inst && inst.customFlags?.tempSpellHpUntilEot) {
            next = updateBoardInstance(next, inst.instanceId, (b) => ({
              ...b,
              currentHp: b.card.hp ?? null,
              maxHp: b.card.hp ?? null,
              customFlags: { ...b.customFlags, tempSpellHpUntilEot: false },
            }));
          }
        }
      }
      return next;
    },
  },

  CN036_SET_SPD_ZERO: {
    run: ({ state, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'ANY_BOARD_CARD', context, {});
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN036_SET_SPD_ZERO', label: 'Set SPD to 0' },
        remainingOps,
        context,
        cands,
        'no card on field.'
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      let next = updateBoardInstance(state, ref.instanceId, (inst) => ({
        ...inst,
        customCounters: { ...inst.customCounters, forcedSpdZero: 1 },
      }));
      if (context.sourceInstanceId && findBoardInstance(next, context.sourceInstanceId)) {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          customStringFlags: {
            ...inst.customStringFlags,
            spdZeroCardId: found.instance.card.id,
            spdZeroOwner: found.instance.controller,
          },
        }));
      }
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: set ${found.instance.card.name}'s SPD to 0.`
      );
    },
  },

  CN036_LEAVE_BATTLE_DUR: {
    run: ({ state, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'OPPONENT_BOARD_CARD', context, {
        requireDurStat: true,
      });
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN036_LEAVE_BATTLE_DUR', label: '-2 DUR (destroy if 0)' },
        remainingOps,
        context,
        cands,
        'no opponent card with DUR.'
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found || found.instance.currentDur === null) return state;
      const after = Math.max(0, found.instance.currentDur - 2);
      let next = updateBoardInstance(state, ref.instanceId, (inst) => ({
        ...inst,
        currentDur: after,
      }));
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: lowered ${found.instance.card.name}'s DUR (${found.instance.currentDur} → ${after}).`
      );
      if (after === 0) {
        next = destroyBoardCardByInstanceId(
          next,
          ref.instanceId,
          context.actor,
          `destroyed by ${context.sourceCard.name} (0 DUR)`,
          { fromCardOrFactionEffect: true, destroyerInstanceId: context.sourceInstanceId ?? undefined }
        );
      }
      return next;
    },
  },

  CN036_E_OBLITERATE: {
    run: ({ state, remainingOps, context, cardCatalog, api }) => {
      if (!context.sourceInstanceId) return state;
      const next = obliterateBoardCardByInstanceId(
        state,
        context.sourceInstanceId,
        context.actor,
        `${context.sourceCard.name} E (Use)`,
        { fromCardOrFactionEffect: true }
      );
      return api.runEffectOps(
        next,
        [{ op: 'OBLITERATE_TARGET', filter: 'ANY_SPELL' }, ...remainingOps],
        context,
        cardCatalog
      );
    },
  },

  CN038_HERALD_STAT: {
    run: ({ state, op, remainingOps, context, api }) => {
      const stat = op.payload?.stat as 'ATK' | 'HP' | 'DUR' | 'SPD' | undefined;
      const delta = Number(op.payload?.delta ?? 1);
      const targetId = op.payload?.targetId as string | undefined;
      if (stat && targetId) {
        return applyStatDeltaToTarget(state, targetId, stat, delta, context.sourceCard.name, context.actor);
      }
      const cands = api.collectTargetCandidates(state, 'ANY_BOARD_CARD', context, {});
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN038_HERALD_STAT', label: 'Modify stat by 1' },
        remainingOps,
        context,
        cands,
        'no board card to modify.'
      ).state;
    },
    applyTargets: ({ state, refs, remainingOps, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      const options: Array<{ label: string; ops: EffectOp[] }> = [];
      if (found.instance.currentAtk !== null) {
        options.push({
          label: `${found.instance.card.name}: +1 ATK`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN038_HERALD_STAT', payload: { targetId: ref.instanceId, stat: 'ATK', delta: 1 } }],
        });
        options.push({
          label: `${found.instance.card.name}: -1 ATK`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN038_HERALD_STAT', payload: { targetId: ref.instanceId, stat: 'ATK', delta: -1 } }],
        });
      }
      if (found.instance.currentHp !== null) {
        options.push({
          label: `${found.instance.card.name}: +1 HP`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN038_HERALD_STAT', payload: { targetId: ref.instanceId, stat: 'HP', delta: 1 } }],
        });
        if (found.instance.currentHp > 1) {
          options.push({
            label: `${found.instance.card.name}: -1 HP (min 1)`,
            ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN038_HERALD_STAT', payload: { targetId: ref.instanceId, stat: 'HP', delta: -1 } }],
          });
        }
      }
      if (found.instance.currentDur !== null) {
        options.push({
          label: `${found.instance.card.name}: +1 DUR`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN038_HERALD_STAT', payload: { targetId: ref.instanceId, stat: 'DUR', delta: 1 } }],
        });
        options.push({
          label: `${found.instance.card.name}: -1 DUR`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN038_HERALD_STAT', payload: { targetId: ref.instanceId, stat: 'DUR', delta: -1 } }],
        });
      }
      options.push({
        label: `${found.instance.card.name}: +1 SPD`,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN038_HERALD_STAT', payload: { targetId: ref.instanceId, stat: 'SPD', delta: 1 } }],
      });
      options.push({
        label: `${found.instance.card.name}: -1 SPD`,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN038_HERALD_STAT', payload: { targetId: ref.instanceId, stat: 'SPD', delta: -1 } }],
      });
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} — Choose Stat (+/- 1)`,
          description: `Raise or lower a single stat of ${found.instance.card.name} by 1.`,
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  CN038_R_HERALD_DISCARD_TO_FIELD: {
    run: ({ state, remainingOps, context, cardCatalog, api }) => {
      const p = state.players[context.actor];
      const cands: PromptCandidate[] = [];
      p.discard.forEach((c, index) => {
        if (c.isMpCard || c.faceState === 'VOID') return;
        const legalFaces = collectLegalHeraldFieldFaces(
          state,
          context.actor,
          c,
          { actor: context.actor, forFree: true, setAtk: 1, setHp: 1 },
          (face) => face.hp !== null,
          cardCatalog
        );
        if (legalFaces.length === 0) return;
        const labelText =
          legalFaces.length === 2
            ? `${legalFaces[0].name} / ${legalFaces[1].name}`
            : legalFaces[0].name;
        const hpLabel =
          legalFaces.length === 2
            ? `Past ${legalFaces[0].hp} HP / Future ${legalFaces[1].hp} HP`
            : `${legalFaces[0].type} (${legalFaces[0].hp} HP)`;
        cands.push({
          id: `disc:${context.actor}:${index}`,
          label: labelText,
          sublabel: `${hpLabel} · Herald free as 1/1`,
          ref: { kind: 'DISCARD_INDEX', owner: context.actor, index },
        });
      });
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN038_R_HERALD_DISCARD_TO_FIELD', label: 'Herald Discard (with HP) to Field (1/1)' },
        remainingOps,
        context,
        cands,
        'No card with HP in Discard.'
      ).state;
    },
    applyTargets: ({ state, refs, context, cardCatalog }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DISCARD_INDEX') return state;
      const p = state.players[ref.owner];
      if (ref.index < 0 || ref.index >= p.discard.length) return state;
      const raw = p.discard[ref.index];
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [ref.owner]: { ...p, discard: p.discard.filter((_, i) => i !== ref.index) },
        },
      };
      const res = heraldToFieldWithFaceChoice({
        state: next,
        fieldOwner: context.actor,
        chooserPlayer: context.actor,
        rawCard: raw,
        context,
        cardCatalog,
        extraPredicate: (face) => face.hp !== null,
        heraldOptions: {
          actor: context.actor,
          forFree: true,
          setAtk: 1,
          setHp: 1,
          originOverride: {
            zone: 'DISCARD',
            discardOwner: ref.owner,
            rawCard: raw,
          },
          reason: `${context.sourceCard.name} R (Use) as 1/1`,
          cardCatalog,
        },
      });
      if (!res.heralded) {
        const failedP = res.state.players[ref.owner];
        return {
          ...res.state,
          players: {
            ...res.state.players,
            [ref.owner]: { ...failedP, discard: [raw, ...failedP.discard] },
          },
        };
      }
      return res.state;
    },
  },

  CN041_ARM_SHIELD: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      return updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, capsuleShieldActive: true },
      }));
    },
  },

  CN041_CLEAR_SHIELD: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      return updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, capsuleShieldActive: false },
      }));
    },
  },

  CN041_G_DECAY: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const afterDur = Math.max(0, (found.instance.currentDur ?? 0) - 1);
      const afterHp = (found.instance.currentHp ?? 0) - 2;
      let next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentDur: afterDur,
        currentHp: afterHp,
      }));
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} G (Auto): lost 1 DUR (${afterDur}) and 2 HP (${Math.max(0, afterHp)}).`
      );
      if (afterHp <= 0) {
        next = destroyBoardCardByInstanceId(
          next,
          context.sourceInstanceId,
          'SYSTEM',
          `${found.instance.card.name} G (Auto) 0 HP`,
          { bypassSave: true }
        );
      }
      return next;
    },
  },

  CN042_PLAY: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      let next = state;
      const fs = found.instance.flippedFromStats;
      if (fs?.reason === 'AGE' && fs.spd !== null && fs.spd > 0) {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          customCounters: {
            ...inst.customCounters,
            spdBonus: (inst.customCounters?.spdBonus ?? 0) + fs.spd!,
          },
        }));
      }
      const latest = findBoardInstance(next, context.sourceInstanceId)!;
      const effSpd = getEffectiveSpdInState(next, latest.instance.card, context.actor, latest.instance);
      if (effSpd > 0) {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          currentAtk: (inst.currentAtk ?? 0) + effSpd,
        }));
      }
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${latest.instance.card.name} (Play): SPD ${effSpd} → gained +${effSpd} ATK.`
      );
    },
  },

  CN044_PLAY_BUFF_TWO: {
    run: ({ state, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'OTHER_BOARD_CARD', context, {
        requireHpStat: true,
      });
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN044_PLAY_BUFF_TWO', label: '+1 HP to 2 others' },
        remainingOps,
        context,
        cands,
        'no other cards with HP.',
        { minTargets: Math.min(2, cands.length), maxTargets: Math.min(2, cands.length) }
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      let next = state;
      for (const r of refs) {
        if (r.kind === 'BOARD_CARD') {
          next = applyStatDeltaToTarget(next, r.instanceId, 'HP', 1, context.sourceCard.name, context.actor);
        }
      }
      return next;
    },
  },

  CN044_E_HEAL_TWO: {
    run: ({ state, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'ANY_BOARD_CARD', context, {
        requireHpStat: true,
      });
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN044_E_HEAL_TWO', label: 'Heal 2 cards (up to 2 HP)' },
        remainingOps,
        context,
        cands,
        'no cards with HP.',
        { minTargets: Math.min(2, cands.length), maxTargets: Math.min(2, cands.length) }
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      let next = state;
      for (const r of refs) {
        if (r.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, r.instanceId);
        if (!found || found.instance.currentHp === null) continue;
        const maxHp = found.instance.maxHp ?? found.instance.card.hp ?? found.instance.currentHp;
        const heal = Math.min(2, Math.max(0, maxHp - found.instance.currentHp));
        next = updateBoardInstance(next, r.instanceId, (inst) => ({
          ...inst,
          currentHp: (inst.currentHp ?? 0) + heal,
        }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: healed ${found.instance.card.name} for ${heal} HP.`
        );
      }
      return next;
    },
  },

  CN046_PLAY_STEAL: {
    run: ({ state, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const selfFound = findBoardInstance(state, context.sourceInstanceId);
      if (!selfFound || (selfFound.instance.currentDur ?? 0) < 3) return state;
      const p = state.players[context.actor];
      const frontCap = getRowSlotCapacity(state, p, 'front');
      const backCap = getRowSlotCapacity(state, p, 'back');
      const hasOpenFront = p.frontSlots
        .slice(0, frontCap)
        .some((s, idx) => s === null && !isSlotLocked(state, context.actor, 'front', idx));
      const hasOpenBack = p.backSlots
        .slice(0, backCap)
        .some((s, idx) => s === null && !isSlotLocked(state, context.actor, 'back', idx));
      if (!hasOpenFront && !hasOpenBack) return state;

      const oppId = otherPlayer(context.actor);
      const cands: PromptCandidate[] = [];
      for (const entry of getAllControlledInstances(state, oppId)) {
        if (!instIsMinion(entry.inst)) continue;
        const atk = getEffectiveBoardAtk(state, oppId, entry.inst) ?? 0;
        const hp = getEffectiveBoardHp(entry.inst) ?? 0;
        if (atk + hp <= 3) {
          cands.push({
            id: `board:${entry.inst.instanceId}`,
            label: `${entry.inst.card.name} (${atk}/${hp})`,
            sublabel: `ATK+HP = ${atk + hp} ≤ 3`,
            ref: { kind: 'BOARD_CARD', instanceId: entry.inst.instanceId },
          });
        }
      }
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN046_PLAY_STEAL', label: 'Steal minion (ATK+HP ≤ 3)' },
        remainingOps,
        context,
        cands,
        'no opponent minion with ATK + HP <= 3 to steal.'
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const selfFound = findBoardInstance(state, context.sourceInstanceId);
      if (!selfFound || (selfFound.instance.currentDur ?? 0) < 3) return state;

      const p = state.players[context.actor];
      const frontCap = getRowSlotCapacity(state, p, 'front');
      const backCap = getRowSlotCapacity(state, p, 'back');
      const openFront = p.frontSlots
        .slice(0, frontCap)
        .findIndex((s, idx) => s === null && !isSlotLocked(state, context.actor, 'front', idx));
      const openBack = p.backSlots
        .slice(0, backCap)
        .findIndex((s, idx) => s === null && !isSlotLocked(state, context.actor, 'back', idx));
      const targetRow: BoardRow = openFront !== -1 ? 'front' : 'back';
      const targetSlotIndex = openFront !== -1 ? openFront : openBack;
      if (targetSlotIndex === -1) return state;

      let next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentDur: Math.max(0, (inst.currentDur ?? 0) - 3),
      }));
      const res = api.transferBoardCardControl(next, ref.instanceId, context.actor, {
        targetRow,
        targetSlotIndex,
        reason: context.sourceCard.name,
      });
      return res.state;
    },
  },

  CN046_S_PURGE_FRONT: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const p = state.players[context.actor];
      const toObliterate: Array<{ row: BoardRow; slotIndex: number; instanceId: string }> = [];
      p.frontSlots.forEach((inst, slotIndex) => {
        if (!inst) return;
        if (!instHasFaction(inst, 'Chronites') || inst.owner !== context.actor) {
          toObliterate.push({ row: 'front', slotIndex, instanceId: inst.instanceId });
        }
      });
      if (toObliterate.length === 0) return state;
      let next = state;
      let oblCount = 0;
      for (const t of toObliterate) {
        const before = findBoardInstance(next, t.instanceId);
        if (!before) continue;
        next = obliterateBoardCardByInstanceId(
          next,
          t.instanceId,
          context.actor,
          `${context.sourceCard.name} S (Auto)`,
          { fromCardOrFactionEffect: true }
        );
        if (!findBoardInstance(next, t.instanceId)) oblCount += 1;
      }
      if (oblCount > 0 && findBoardInstance(next, context.sourceInstanceId)) {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          currentHp: (inst.currentHp ?? 0) + 2,
          maxHp: (inst.maxHp ?? 0) + 2,
          currentDur: (inst.currentDur ?? 0) + 2,
        }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} S (Auto): obliterated ${oblCount} card(s) from Front → gained +2 HP / +2 DUR.`
        );
      }
      return next;
    },
  },

  CN047_REVERT_ATK: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.flippedFromStats?.reason !== 'REVERT') return state;
      const next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentAtk: (inst.currentAtk ?? 0) + 2,
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name}: Reverted → gained +2 ATK.`
      );
    },
  },

  CN047_SNIPE_DAMAGE: {
    run: ({ state, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const atk = getEffectiveBoardAtk(state, context.actor, found.instance) ?? 0;
      const cands = api.collectTargetCandidates(state, 'OTHER_BOARD_CARD', context, {
        requireHpStat: true,
        isDamageEffect: true,
      });
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN047_SNIPE_DAMAGE', label: `Deal ${atk} DMG` },
        remainingOps,
        context,
        cands,
        'no other card with HP to target.'
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const atk = getEffectiveBoardAtk(state, context.actor, found.instance) ?? 0;
      const res = api.dealDamageToBoardCard(
        state,
        ref.instanceId,
        atk,
        found.instance.card.name,
        context.actor,
        {
          sourceInstanceId: context.sourceInstanceId,
          trackDestroySourceInstanceId: context.sourceInstanceId,
        }
      );
      let next = res.state;
      if (res.destroyed && findBoardInstance(next, context.sourceInstanceId)) {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, sniperDestroyedThisTurn: true },
        }));
      }
      return next;
    },
  },

  CN047_E_KILL_GROW: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || !found.instance.customFlags?.sniperDestroyedThisTurn) return state;
      let next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentAtk: (inst.currentAtk ?? 0) + 1,
        customFlags: { ...inst.customFlags, sniperDestroyedThisTurn: false },
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} E (Auto): destroyed a card this turn → gained +1 ATK.`
      );
    },
  },

  CN048_MARK_TARGET: {
    run: ({ state, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'ANY_BOARD_CARD', context, {});
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN048_MARK_TARGET', label: 'Mark card' },
        remainingOps,
        context,
        cands,
        'no card on field to Mark.'
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      let next = state;
      if (context.sourceInstanceId) {
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({
          ...inst,
          markedByInstanceIds: Array.from(
            new Set([...inst.markedByInstanceIds, context.sourceInstanceId!])
          ),
        }));
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          customStringFlags: { ...inst.customStringFlags, watcherMarkedId: ref.instanceId },
        }));
      }
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} (Play): Marked ${found.instance.card.name}.`
      );
    },
  },

  CN048_TRIGGER_OBLITERATE: {
    run: ({ state, op, context }) => {
      const watcherId = (op.payload?.watcherId as string | undefined) ?? context.sourceInstanceId;
      const markedId = op.payload?.markedId as string | undefined;
      if (!watcherId || !markedId) return state;
      const watcherFound = findBoardInstance(state, watcherId);
      if (!watcherFound) return state;
      let next = updateBoardInstance(state, watcherId, (inst) => ({
        ...inst,
        currentDur: (inst.currentDur ?? 0) + 2,
        customCounters: { ...inst.customCounters, watcherTriggerOptTurn: state.turnNumber },
      }));
      next = obliterateBoardCardByInstanceId(
        next,
        markedId,
        watcherFound.instance.controller,
        `${watcherFound.instance.card.name} (Use)`,
        { fromCardOrFactionEffect: true }
      );
      return next;
    },
  },

  CN049_HERALD_HAND_BOTTOM: {
    run: ({ state, op, remainingOps, context, cardCatalog, api }) => {
      const targetId = op.payload?.targetId as string | undefined;
      const handIdx = op.payload?.handIndex as number | undefined;
      const dest = op.payload?.dest as HeraldDestination | undefined;

      if (handIdx !== undefined && dest) {
        const p = state.players[context.actor];
        if (handIdx < 0 || handIdx >= p.hand.length) return state;
        const card = p.hand[handIdx];
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [context.actor]: {
              ...p,
              hand: p.hand.filter((_, i) => i !== handIdx),
            },
          },
        };
        return heraldCard(next, context.actor, card, dest, {
          actor: context.actor,
          reason: context.sourceCard.name,
          cardCatalog,
        });
      }

      if (targetId) return state;
      const p = state.players[context.actor];
      if (p.hand.length === 0) return state;
      const cands = buildHandCostCandidates(
        p,
        p.hand.map((_, i) => i),
        'cn049-hand'
      );
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: context.actor,
          title: `${context.sourceCard.name} — Herald Hand Card`,
          description: 'Select 1 card from your hand to Herald to the bottom of your Discard or Deck.',
          minTargets: 1,
          maxTargets: 1,
          candidates: cands,
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'CN049_HERALD_HAND_BOTTOM',
            context,
          },
        },
      };
    },
    completeCost: ({ state, continuation, selectedIds, candidates }) => {
      const actor = continuation.context.actor;
      const candMap = new Map(candidates.map((c) => [c.id, c]));
      const chosen = candMap.get(selectedIds[0]);
      if (!chosen || chosen.ref.kind !== 'HAND_INDEX') return state;
      const idx = chosen.ref.index;
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: actor,
          title: `${continuation.context.sourceCard.name} — Herald Destination`,
          description: 'Place the selected card on the bottom of your Discard or your Deck.',
          options: [
            {
              label: 'Bottom of Discard',
              ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN049_HERALD_HAND_BOTTOM', payload: { handIndex: idx, dest: 'DISCARD_BOTTOM' } }],
            },
            {
              label: 'Bottom of Deck',
              ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN049_HERALD_HAND_BOTTOM', payload: { handIndex: idx, dest: 'DECK_BOTTOM' } }],
            },
          ],
          remainingOps: [],
          context: continuation.context,
        },
      };
    },
  },

  CN049_E_HERALD_OWN_TO_HAND: {
    run: ({ state, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'OWN_BOARD_CARD', context, {
        bypassProtection: true,
      });
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN049_E_HERALD_OWN_TO_HAND', label: 'Herald own card to hand' },
        remainingOps,
        context,
        cands,
        'no card on your field to Herald.'
      ).state;
    },
    applyTargets: ({ state, refs, context, cardCatalog, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      const next = heraldCard(state, found.instance.owner, found.instance.card, 'HAND', {
        actor: context.actor,
        fromInstanceId: found.instance.instanceId,
        reason: context.sourceCard.name,
        cardCatalog,
      });
      const durOp: EffectOp = { op: 'MODIFY_DUR', delta: -1, filter: 'OWN_BOARD_CARD' };
      if (next.pendingPrompt && 'remainingOps' in next.pendingPrompt) {
        return {
          ...next,
          pendingPrompt: {
            ...next.pendingPrompt,
            remainingOps: [...next.pendingPrompt.remainingOps, durOp],
          },
        };
      }
      return api.runEffectOps(next, [durOp], context, cardCatalog);
    },
  },

  CN050_PLAY_BOUNCE: {
    run: ({ state, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'ANY_BOARD_CARD', context, {});
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN050_PLAY_BOUNCE', label: 'Herald field card to hand' },
        remainingOps,
        context,
        cands,
        'no card on field to Herald.'
      ).state;
    },
    applyTargets: ({ state, refs, context, cardCatalog }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      const effHp = getEffectiveBoardHp(found.instance);
      const effDur = found.instance.currentDur;
      const targetOwner = found.instance.owner ?? found.instance.card.originalOwner ?? found.playerId;

      let next = heraldCard(state, targetOwner, found.instance.card, 'HAND', {
        actor: context.actor,
        fromInstanceId: found.instance.instanceId,
        reason: context.sourceCard.name,
        cardCatalog,
      });

      const postOp: EffectOp = {
        op: 'FACTION_CUSTOM',
        handlerId: 'CN050_POST_BOUNCE_SELF_CHECK',
        payload: {
          sourceInstanceId: context.sourceInstanceId,
          sourceName: context.sourceCard.name,
          hasHp: effHp !== null,
          hpVal: effHp ?? 0,
          hasDur: effDur !== null,
          durVal: effDur ?? 0,
        },
      };
      if (next.pendingPrompt && 'remainingOps' in next.pendingPrompt) {
        return {
          ...next,
          pendingPrompt: {
            ...next.pendingPrompt,
            remainingOps: [...next.pendingPrompt.remainingOps, postOp],
          },
        };
      }

      if (context.sourceInstanceId && findBoardInstance(next, context.sourceInstanceId)) {
        if (effHp === null && effDur === null) {
          next = obliterateBoardCardByInstanceId(
            next,
            context.sourceInstanceId,
            'SYSTEM',
            `${context.sourceCard.name}: bounced card had neither HP nor DUR`,
            { fromCardOrFactionEffect: true }
          );
        } else if ((effHp !== null && effHp > 1) || (effDur !== null && effDur > 1)) {
          next = destroyBoardCardByInstanceId(
            next,
            context.sourceInstanceId,
            'SYSTEM',
            `${context.sourceCard.name}: bounced card had >1 HP or >1 DUR`,
            { fromCardOrFactionEffect: true }
          );
        }
      }
      return next;
    },
  },

  CN050_POST_BOUNCE_SELF_CHECK: {
    run: ({ state, op }) => {
      const srcId = op.payload?.sourceInstanceId as string | undefined;
      if (!srcId || !findBoardInstance(state, srcId)) return state;
      const sourceName = String(op.payload?.sourceName ?? 'Warp');
      const hasHp = Boolean(op.payload?.hasHp);
      const hpVal = Number(op.payload?.hpVal ?? 0);
      const hasDur = Boolean(op.payload?.hasDur);
      const durVal = Number(op.payload?.durVal ?? 0);
      if (!hasHp && !hasDur) {
        return obliterateBoardCardByInstanceId(
          state,
          srcId,
          'SYSTEM',
          `${sourceName}: bounced card had neither HP nor DUR`,
          { fromCardOrFactionEffect: true }
        );
      }
      if ((hasHp && hpVal > 1) || (hasDur && durVal > 1)) {
        return destroyBoardCardByInstanceId(
          state,
          srcId,
          'SYSTEM',
          `${sourceName}: bounced card had >1 HP or >1 DUR`,
          { fromCardOrFactionEffect: true }
        );
      }
      return state;
    },
  },

  CN050_E_HERALD_1HP_MINION: {
    run: ({ state, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'ANY_MINION', context, {
        maxHp: 1,
        requireHpStat: true,
      }).filter((c) => {
        if (c.ref.kind !== 'BOARD_CARD') return false;
        const f = findBoardInstance(state, c.ref.instanceId);
        return f ? getEffectiveBoardHp(f.instance) === 1 : false;
      });
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN050_E_HERALD_1HP_MINION', label: 'Herald 1-HP minion to deck bottom' },
        remainingOps,
        context,
        cands,
        'no 1-HP minion on the field.'
      ).state;
    },
    applyTargets: ({ state, refs, context, cardCatalog }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      const trueOwner = found.instance.owner ?? found.instance.card.originalOwner ?? found.playerId;
      return heraldCard(state, trueOwner, found.instance.card, 'DECK_BOTTOM', {
        actor: context.actor,
        fromInstanceId: found.instance.instanceId,
        reason: context.sourceCard.name,
        allowOpponentDeck: true,
        cardCatalog,
      });
    },
  },

  CN051_PURGE_OPP: {
    run: ({ state, op, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'OPPONENT_BOARD_CARD', context, {});
      return api.promptZoneSelection(
        state,
        {
          op: 'FACTION_CUSTOM',
          handlerId: 'CN051_PURGE_OPP',
          label: 'Banish & Herald opponent card',
          payload: op.payload,
        },
        remainingOps,
        context,
        cands,
        'no opponent card on the field.'
      ).state;
    },
    applyTargets: ({ state, op, refs, context, cardCatalog, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      const leaveRep = checkBeforeNonDestroyLeaveField(
        state,
        found.instance.instanceId,
        'BANISH',
        `${context.sourceCard.name} banish`,
        { api }
      );
      if (leaveRep.preventLeave) {
        return leaveRep.state;
      }
      const latestFound = findBoardInstance(leaveRep.state, ref.instanceId);
      if (!latestFound) return leaveRep.state;
      const srcFound = context.sourceInstanceId
        ? findBoardInstance(leaveRep.state, context.sourceInstanceId)
        : null;
      const flippedReason = srcFound
        ? srcFound.instance.flippedFromStats?.reason
        : (op.payload?.flippedFromStats as { reason?: string } | undefined)?.reason;
      const wasReverted = flippedReason === 'REVERT';
      const targetController = latestFound.instance.controller;
      const targetTrueOwner =
        latestFound.instance.owner ?? latestFound.instance.card.originalOwner ?? targetController;

      let next = removeFromFieldForHerald(
        leaveRep.state,
        latestFound,
        `${context.sourceCard.name} banish`
      );
      next = {
        ...next,
        zoneTransitionCountThisTurn: (next.zoneTransitionCountThisTurn ?? 0) + 2,
      };
      next = heraldToFieldWithFaceChoice({
        state: next,
        fieldOwner: targetController,
        chooserPlayer: context.actor,
        rawCard: { ...latestFound.instance.card, originalOwner: targetTrueOwner },
        context,
        cardCatalog,
        heraldOptions: {
          actor: context.actor,
          forFree: true,
          fromOnField: true,
          effectsDisabled: wasReverted,
          skipPlayEffects: wasReverted,
          originOverride: {
            zone: 'FIELD_BANISH',
            boardOwner: targetController,
          },
          reason: wasReverted
            ? `${context.sourceCard.name} (Reverted: effects disabled)`
            : context.sourceCard.name,
          cardCatalog,
        },
      }).state;
      return next;
    },
  },

  CN052_GIVE_STAT: {
    run: ({ state, op, remainingOps, context, api }) => {
      const targetId = op.payload?.targetId as string | undefined;
      const stat = op.payload?.stat as 'ATK' | 'HP' | 'DUR' | 'SPD' | undefined;
      if (targetId && stat) {
        return applyStatDeltaToTarget(state, targetId, stat, 1, context.sourceCard.name, context.actor);
      }
      const cands = api.collectTargetCandidates(state, 'ANY_BOARD_CARD', context, {});
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN052_GIVE_STAT', label: '+1 to any single stat' },
        remainingOps,
        context,
        cands,
        'no card on field.'
      ).state;
    },
    applyTargets: ({ state, refs, remainingOps, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      const options: Array<{ label: string; ops: EffectOp[] }> = [];
      if (found.instance.currentAtk !== null) {
        options.push({
          label: `${found.instance.card.name}: +1 ATK`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN052_GIVE_STAT', payload: { targetId: ref.instanceId, stat: 'ATK' } }],
        });
      }
      if (found.instance.currentHp !== null) {
        options.push({
          label: `${found.instance.card.name}: +1 HP`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN052_GIVE_STAT', payload: { targetId: ref.instanceId, stat: 'HP' } }],
        });
      }
      if (found.instance.currentDur !== null) {
        options.push({
          label: `${found.instance.card.name}: +1 DUR`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN052_GIVE_STAT', payload: { targetId: ref.instanceId, stat: 'DUR' } }],
        });
      }
      options.push({
        label: `${found.instance.card.name}: +1 SPD`,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN052_GIVE_STAT', payload: { targetId: ref.instanceId, stat: 'SPD' } }],
      });
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} — Choose Stat (+1)`,
          description: `Choose which stat on ${found.instance.card.name} to increase by 1.`,
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  CN052_GR_TEMP_HP: {
    run: ({ state, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'ANY_BOARD_CARD', context, {
        requireHpStat: true,
      });
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN052_GR_TEMP_HP', label: '+2 HP until next Start' },
        remainingOps,
        context,
        cands,
        'no card with HP.'
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found || found.instance.currentHp === null) return state;
      const next = updateBoardInstance(state, ref.instanceId, (inst) => ({
        ...inst,
        currentHp: (inst.currentHp ?? 0) + 2,
        maxHp: (inst.maxHp ?? 0) + 2,
        customCounters: {
          ...inst.customCounters,
          tempHpUntilStartAmount: (inst.customCounters?.tempHpUntilStartAmount ?? 0) + 2,
        },
        customStringFlags: {
          ...inst.customStringFlags,
          tempHpUntilStartPlayer: context.actor,
        },
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: gave ${found.instance.card.name} +2 HP until start of next turn.`
      );
    },
  },

  CN052_S_REVERT_TEMP_HP: {
    run: ({ state, context }) => {
      let next = state;
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const p = next.players[pid];
        for (const inst of [...p.frontSlots, ...p.backSlots]) {
          if (!inst) continue;
          const bonus = inst.customCounters?.tempHpUntilStartAmount ?? 0;
          if (bonus > 0 && inst.customStringFlags?.tempHpUntilStartPlayer === context.actor) {
            const printedHp = inst.card.hp !== null ? inst.card.hp + (inst.card.permHpBonus ?? 0) : 1;
            next = updateBoardInstance(next, inst.instanceId, (b) => ({
              ...b,
              currentHp: Math.max(printedHp, (b.currentHp ?? printedHp) - bonus),
              maxHp: Math.max(printedHp, (b.maxHp ?? printedHp) - bonus),
              customCounters: { ...b.customCounters, tempHpUntilStartAmount: 0 },
            }));
          }
        }
      }
      return next;
    },
  },

  CN053_SET_STATS_3: {
    run: ({ state, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'ANY_BOARD_CARD', context, {});
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN053_SET_STATS_3', label: 'Set stats to 3' },
        remainingOps,
        context,
        cands,
        'no card on field.'
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      const hasSpd = found.instance.card.spd !== null;
      let next = updateBoardInstance(state, ref.instanceId, (inst) => {
        const hasAtk = inst.card.atk !== null && inst.currentAtk !== null;
        const hasHp = inst.card.hp !== null && inst.currentHp !== null;
        const hasDur = inst.card.dur !== null && inst.currentDur !== null;
        const nextCounters = { ...inst.customCounters };
        if (inst.card.spd !== null) {
          const curSpd = getEffectiveSpdInState(state, inst.card, inst.controller, inst);
          const spdDelta = 3 - curSpd;
          nextCounters.statSpdDelta = (inst.customCounters?.statSpdDelta ?? 0) + spdDelta;
          nextCounters.forcedSpdOverride = 3;
        }
        return {
          ...inst,
          currentAtk: hasAtk ? 3 : inst.currentAtk,
          currentHp: hasHp ? 3 : inst.currentHp,
          maxHp: hasHp ? Math.max(3, inst.maxHp ?? 3) : inst.maxHp,
          currentDur: hasDur ? 3 : inst.currentDur,
          customCounters: nextCounters,
        };
      });
      if (hasSpd && context.sourceInstanceId && findBoardInstance(next, context.sourceInstanceId)) {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          customStringFlags: {
            ...inst.customStringFlags,
            spdThreeCardId: found.instance.card.id,
            spdThreeOwner: found.instance.controller,
          },
        }));
      }
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: set ${found.instance.card.name}'s existing stats to 3.`
      );
    },
  },

  CN054_SET_HP_1: {
    run: ({ state, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'ANY_BOARD_CARD', context, {
        requireHpStat: true,
      });
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN054_SET_HP_1', label: 'Set HP to 1' },
        remainingOps,
        context,
        cands,
        'no card with HP.'
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found || found.instance.currentHp === null) return state;
      const next = updateBoardInstance(state, ref.instanceId, (inst) => ({
        ...inst,
        currentHp: 1,
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: set ${found.instance.card.name}'s HP to 1.`
      );
    },
  },

  CN055_EXPAND: {
    run: ({ state, op, context }) => {
      const row = (op.payload?.row as BoardRow) ?? 'front';
      const p = state.players[context.actor];
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: {
            ...p,
            permanentFrontSlotDelta:
              row === 'front' ? (p.permanentFrontSlotDelta ?? 0) + 1 : p.permanentFrontSlotDelta,
            permanentBackSlotDelta:
              row === 'back' ? (p.permanentBackSlotDelta ?? 0) + 1 : p.permanentBackSlotDelta,
          },
        },
      };
      next = normalizePlayerBoardSlots(next, context.actor);
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: permanently gained +1 ${row === 'front' ? 'Future (Front)' : 'Past (Back)'} slot!`
      );
    },
  },

  CN056_COLLAPSE: {
    run: ({ state, op, remainingOps, context }) => {
      const removeEmptySlot = (s: MatchState, targetPid: PlayerId, row: BoardRow): MatchState => {
        const p = s.players[targetPid];
        const cap = getRowSlotCapacity(s, p, row);
        if (cap <= 1) return s;
        const slots = row === 'front' ? [...p.frontSlots] : [...p.backSlots];
        const emptyIdx = slots.slice(0, cap).findIndex((x) => x === null);
        if (emptyIdx === -1) return s;
        slots.splice(emptyIdx, 1);
        const reindexed = slots.map((inst, idx) =>
          inst ? { ...inst, slotIndex: idx } : null
        );
        const curRemoved = s.removedSlotCount?.[targetPid] ?? { front: 0, back: 0 };
        let next: MatchState = {
          ...s,
          removedSlotCount: {
            ...s.removedSlotCount,
            [targetPid]: {
              front: row === 'front' ? curRemoved.front + 1 : curRemoved.front,
              back: row === 'back' ? curRemoved.back + 1 : curRemoved.back,
            },
          },
          lockedSlots: s.lockedSlots
            .filter((m) => !(m.owner === targetPid && m.row === row && m.slotIndex === emptyIdx))
            .map((m) =>
              m.owner === targetPid && m.row === row && m.slotIndex > emptyIdx
                ? { ...m, slotIndex: m.slotIndex - 1 }
                : m
            ),
          players: {
            ...s.players,
            [targetPid]: {
              ...p,
              frontSlots: row === 'front' ? reindexed : p.frontSlots,
              backSlots: row === 'back' ? reindexed : p.backSlots,
            },
          },
        };
        next = normalizePlayerBoardSlots(next, targetPid);
        return pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: removed 1 empty ${p.name} ${row === 'front' ? 'Future' : 'Past'} slot (cap now ${cap - 1}).`
        );
      };

      const canRemoveRow = (s: MatchState, pid: PlayerId, row: BoardRow): boolean => {
        const p = s.players[pid];
        const cap = getRowSlotCapacity(s, p, row);
        if (cap <= 1) return false;
        const slots = row === 'front' ? p.frontSlots : p.backSlots;
        return slots.slice(0, cap).some((x) => x === null);
      };

      const opp = otherPlayer(context.actor);
      const step = (op.payload?.step as string) ?? 'OPP';

      if (step === 'OPP') {
        const oppRow = op.payload?.oppRow as BoardRow | undefined;
        if (oppRow) {
          const afterOpp = removeEmptySlot(state, opp, oppRow);
          return CHRONITES_CUSTOM_OPS.CN056_COLLAPSE.run({
            state: afterOpp,
            op: { op: 'FACTION_CUSTOM', handlerId: 'CN056_COLLAPSE', payload: { step: 'OWN' } },
            remainingOps,
            context,
            api: getEngineOpsApi(),
          });
        }
        const canOppFront = canRemoveRow(state, opp, 'front');
        const canOppBack = canRemoveRow(state, opp, 'back');
        if (canOppFront && canOppBack) {
          return {
            ...state,
            pendingPrompt: {
              kind: 'CHOOSE_OPTION',
              player: context.actor,
              title: `${context.sourceCard.name} — Remove Empty Opponent Slot`,
              description: 'Choose which row on your opponent’s field loses an empty slot.',
              options: [
                {
                  label: "Opponent's Future (Front) row",
                  ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN056_COLLAPSE', payload: { step: 'OPP', oppRow: 'front' } }],
                },
                {
                  label: "Opponent's Past (Back) row",
                  ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN056_COLLAPSE', payload: { step: 'OPP', oppRow: 'back' } }],
                },
              ],
              remainingOps,
              context,
            },
          };
        }
        const afterOpp = canOppFront
          ? removeEmptySlot(state, opp, 'front')
          : canOppBack
            ? removeEmptySlot(state, opp, 'back')
            : state;
        return CHRONITES_CUSTOM_OPS.CN056_COLLAPSE.run({
          state: afterOpp,
          op: { op: 'FACTION_CUSTOM', handlerId: 'CN056_COLLAPSE', payload: { step: 'OWN' } },
          remainingOps,
          context,
          api: getEngineOpsApi(),
        });
      }

      // OWN step
      const ownRow = op.payload?.ownRow as BoardRow | undefined;
      if (ownRow) {
        return removeEmptySlot(state, context.actor, ownRow);
      }
      const canOwnFront = canRemoveRow(state, context.actor, 'front');
      const canOwnBack = canRemoveRow(state, context.actor, 'back');
      if (canOwnFront && canOwnBack) {
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: context.actor,
            title: `${context.sourceCard.name} — Remove Your Empty Slot`,
            description: 'Choose which row on your field loses an empty slot.',
            options: [
              {
                label: 'Your Future (Front) row',
                ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN056_COLLAPSE', payload: { step: 'OWN', ownRow: 'front' } }],
              },
              {
                label: 'Your Past (Back) row',
                ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN056_COLLAPSE', payload: { step: 'OWN', ownRow: 'back' } }],
              },
            ],
            remainingOps,
            context,
          },
        };
      }
      return canOwnFront
        ? removeEmptySlot(state, context.actor, 'front')
        : canOwnBack
          ? removeEmptySlot(state, context.actor, 'back')
          : state;
    },
  },

  CN057_G_RESPAWN: {
    run: ({ state, context }) => {
      const p = state.players[context.actor];
      if (p.hand.length === 0) return state;
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: context.actor,
          title: `${context.sourceCard.name} G (Auto) — Discard 1`,
          description: 'Discard 1 card, then Herald a card in your discard with average cost <= 1 to your field exhausted.',
          minTargets: 1,
          maxTargets: 1,
          candidates: buildHandCostCandidates(
            p,
            p.hand.map((_, i) => i),
            'cn057-disc'
          ),
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'CN057_G_RESPAWN',
            context,
          },
        },
      };
    },
    completeCost: ({ state, continuation, selectedIds, candidates, cardCatalog, api }) => {
      const actor = continuation.context.actor;
      const p = state.players[actor];
      const candMap = new Map(candidates.map((c) => [c.id, c]));
      const chosen = candMap.get(selectedIds[0]);
      if (!chosen || chosen.ref.kind !== 'HAND_INDEX') return state;
      const idx = chosen.ref.index;
      if (idx < 0 || idx >= p.hand.length) return state;
      const dc = p.hand[idx];
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [actor]: { ...p, hand: p.hand.filter((_, i) => i !== idx) },
        },
      };
      next = sendCardToDiscard(next, actor, dc, { fromHand: true });

      const latestP = next.players[actor];
      const zalTax = validateLoyalty(latestP.loyalty).zalTax;
      const discCands: PromptCandidate[] = [];
      latestP.discard.forEach((c, dIdx) => {
        if (c.isMpCard || c.faceState === 'VOID') return;
        const legalFaces = collectLegalHeraldFieldFaces(
          next,
          actor,
          c,
          { actor, forFree: false, exhausted: true },
          (face) => computeCardAverageCost(face, zalTax) <= 1,
          cardCatalog
        );
        if (legalFaces.length === 0) return;
        const labelText =
          legalFaces.length === 2
            ? `${legalFaces[0].name} / ${legalFaces[1].name}`
            : legalFaces[0].name;
        const subText =
          legalFaces.length === 2
            ? `Past (${legalFaces[0].cost || '0'}) or Future (${legalFaces[1].cost || '0'}) · Herald exhausted`
            : `Avg Cost ${computeCardAverageCost(legalFaces[0], zalTax)} (${legalFaces[0].cost || '0'}) · Herald to field exhausted`;
        discCands.push({
          id: `disc:${actor}:${dIdx}`,
          label: labelText,
          sublabel: subText,
          ref: { kind: 'DISCARD_INDEX', owner: actor, index: dIdx },
        });
      });
      return api.promptZoneSelection(
        next,
        { op: 'FACTION_CUSTOM', handlerId: 'CN057_G_RESPAWN', label: 'Herald Discard (Avg Cost ≤ 1)' },
        [],
        continuation.context,
        discCands,
        'no payable card in Discard with average cost <= 1.'
      ).state;
    },
    applyTargets: ({ state, refs, context, cardCatalog }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DISCARD_INDEX') return state;
      const p = state.players[ref.owner];
      if (ref.index < 0 || ref.index >= p.discard.length) return state;
      const raw = p.discard[ref.index];
      const zalTax = validateLoyalty(state.players[context.actor].loyalty).zalTax;
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [ref.owner]: { ...p, discard: p.discard.filter((_, i) => i !== ref.index) },
        },
      };
      const res = heraldToFieldWithFaceChoice({
        state: next,
        fieldOwner: context.actor,
        chooserPlayer: context.actor,
        rawCard: raw,
        context,
        cardCatalog,
        extraPredicate: (face) => computeCardAverageCost(face, zalTax) <= 1,
        heraldOptions: {
          actor: context.actor,
          forFree: false,
          exhausted: true,
          originOverride: {
            zone: 'DISCARD',
            discardOwner: ref.owner,
            rawCard: raw,
          },
          reason: context.sourceCard.name,
          cardCatalog,
        },
      });
      if (!res.heralded) {
        const failedP = res.state.players[ref.owner];
        return {
          ...res.state,
          players: {
            ...res.state.players,
            [ref.owner]: {
              ...failedP,
              discard: [raw, ...failedP.discard],
            },
          },
        };
      }
      return res.state;
    },
  },

  CN058_PLAY_OBLITERATE: {
    run: ({ state, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'ANY_BOARD_CARD', context, {
        maxHp: 2,
        requireHpStat: true,
      });
      if (cands.length === 0) {
        if (context.sourceInstanceId) {
          return obliterateBoardCardByInstanceId(
            state,
            context.sourceInstanceId,
            'SYSTEM',
            `${context.sourceCard.name}: no target with <= 2 HP`,
            { fromCardOrFactionEffect: true }
          );
        }
        return state;
      }
      return api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'CN058_PLAY_OBLITERATE', label: 'Obliterate (≤ 2 HP)' },
        remainingOps,
        context,
        cands,
        'no card with <= 2 HP.'
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      return obliterateBoardCardByInstanceId(
        state,
        ref.instanceId,
        context.actor,
        `obliterated by ${context.sourceCard.name}`,
        { fromCardOrFactionEffect: true }
      );
    },
  },

  CN059_REVERT_BONUS: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.flippedFromStats?.reason !== 'REVERT') return state;
      const next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentHp: (inst.currentHp ?? 0) + 3,
        maxHp: (inst.maxHp ?? 0) + 3,
        currentDur: Math.max(0, (inst.currentDur ?? 0) - 3),
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} (Play): Reverted → +3 HP and -3 DUR.`
      );
    },
  },

  CN059_R_HATCH: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentHp: (inst.currentHp ?? 0) + 1,
        maxHp: (inst.maxHp ?? 0) + 1,
        currentDur: Math.max(0, (inst.currentDur ?? 0) - 1),
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} R (Auto): +1 HP and -1 DUR.`
      );
    },
  },

  CN060_PLAY: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const fs = found.instance.flippedFromStats;
      const hpBonus = fs?.reason === 'AGE' && fs.hp !== null ? fs.hp : 0;
      const next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentAtk: (inst.currentAtk ?? 0) + 2,
        currentHp: (inst.currentHp ?? 0) + hpBonus,
        maxHp: (inst.maxHp ?? 0) + hpBonus,
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} (Play): +2 ATK${hpBonus > 0 ? ` and +${hpBonus} HP from Aged face` : ''}.`
      );
    },
  },
};

export const CHRONITES_CARDS: Record<string, CardScriptDefinition> = {
  CN001: {
    cardId: 'CN001',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN001_HERALD_BOTTOM', label: 'Herald bottom to hand' }],
    hooks: {
      onCardHeralded: ({ state, self, owner, heraldActor, api }) => {
        if (heraldActor && heraldActor !== owner) return state;
        const next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentAtk: (inst.currentAtk ?? 0) + 1,
        }));
        return api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Auto): gained +1 ATK from Herald.`
        );
      },
    },
  },

  CN002: {
    cardId: 'CN002',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN002_AGE_GAIN_ATK', label: 'Gain Aged ATK' }],
    phaseAuto: {
      E: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
    },
  },

  CN003: {
    cardId: 'CN003',
    onPlay: [{ op: 'MODIFY_DUR', delta: 2, filter: 'OTHER_BOARD_CARD' }],
  },

  CN004: {
    cardId: 'CN004',
    onPlay: [{ op: 'MODIFY_DUR', delta: -2, filter: 'OTHER_BOARD_CARD' }],
    hooks: {
      onCardAgedOrReverted: ({ state, self, owner, targetInst, direction }) => {
        if (direction !== 'AGE' || targetInst.controller !== owner || targetInst.instanceId === self.instanceId) {
          return state;
        }
        const found = findBoardInstance(state, self.instanceId);
        if (!found) return state;
        const linked = resolveLinkedDef(found.instance.card);
        if (!linked) return state;
        return ageOrRevertBoardInstance(
          state,
          found.playerId,
          found.row,
          found.slotIndex,
          found.instance,
          linked,
          makeStandardBoardInstance,
          { reasonLabel: `${self.card.name} (Auto) Revert on ally Age` }
        );
      },
    },
  },

  CN005: {
    cardId: 'CN005',
    hooks: {
      modifyGlobalCardSpd: ({ selfOwner, cardOwner }) => (cardOwner !== selfOwner ? -1 : 0),
      suppressesReplyOnAge: true,
    },
  },

  CN006: {
    cardId: 'CN006',
    hooks: {
      canPlayFromHand: () => 'Broken Guidestone cannot be played while in a hand.',
      onAttackBegins: ({ state, self, target, api }) =>
        api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          customStringFlags: { ...inst.customStringFlags, lastBattleOpponentId: target.instanceId },
        })),
      onDefendedBattle: ({ state, self, attacker, api }) =>
        api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          customStringFlags: { ...inst.customStringFlags, lastBattleOpponentId: attacker.instanceId },
        })),
      onBeforeLeaveField: ({ state, self, owner, destroyerInstanceId, reason, api }) => {
        if (!reason || reason.includes('0 DUR') || reason.includes('Aged') || reason.includes('Reverted')) {
          return state;
        }
        let targetId: string | null =
          destroyerInstanceId && destroyerInstanceId !== self.instanceId
            ? destroyerInstanceId
            : null;
        if (!targetId && reason.toLowerCase().includes('battle') && self.customStringFlags?.lastBattleOpponentId) {
          targetId = self.customStringFlags.lastBattleOpponentId;
        } else if (!targetId) {
          const m = /(?:destroyed by|obliterated by|0 HP from|Banished by|Heralded by)\s+(.+)$/i.exec(reason);
          const sourceName = m?.[1]?.trim().toLowerCase();
          if (sourceName) {
            const oppId = otherPlayer(owner);
            for (const pid of [oppId, owner] as PlayerId[]) {
              const p = state.players[pid];
              const hit = [...p.frontSlots, ...p.backSlots].find(
                (b) =>
                  b !== null &&
                  b.instanceId !== self.instanceId &&
                  b.card.name.trim().toLowerCase() === sourceName
              );
              if (hit) {
                targetId = hit.instanceId;
                break;
              }
            }
          }
        }
        if (!targetId) return state;
        const found = findBoardInstance(state, targetId);
        if (!found) return state;
        let next = api.pushEvent(
          state,
          owner,
          'EFFECT',
          `${self.card.name} (Auto): destroying ${found.instance.card.name} for removing it from the field!`
        );
        return api.destroyBoardCard(
          next,
          found.playerId,
          found.row,
          found.slotIndex,
          owner,
          `destroyed by ${self.card.name}`,
          { destroyerInstanceId: self.instanceId }
        );
      },
    },
  },

  CN007: {
    cardId: 'CN007',
    onPlay: [{ op: 'UNEXHAUST_SELF' }],
    hooks: {
      onBattleComplete: ({ state, self, selfOwner, api }) => {
        const fresh = api.findBoardInstance(state, self.instanceId);
        if (!fresh || fresh.instance.currentDur === null) return state;
        const nextDur = Math.max(0, fresh.instance.currentDur - 1);
        const next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentDur: nextDur,
        }));
        return api.pushEvent(
          next,
          selfOwner,
          'EFFECT',
          `${self.card.name} (Auto): left battle → DUR ${fresh.instance.currentDur} → ${nextDur}.`
        );
      },
      onBattleDamageToPlayer: ({ state, self, attackerOwner, api }) => {
        const fresh = api.findBoardInstance(state, self.instanceId);
        if (!fresh || fresh.instance.currentDur === null) return state;
        const nextDur = Math.max(0, fresh.instance.currentDur - 1);
        const next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentDur: nextDur,
        }));
        return api.pushEvent(
          next,
          attackerOwner,
          'EFFECT',
          `${self.card.name} (Auto): left battle → DUR ${fresh.instance.currentDur} → ${nextDur}.`
        );
      },
    },
  },

  CN008: {
    cardId: 'CN008',
    onPlay: [
      { op: 'UNEXHAUST_SELF' },
      { op: 'FACTION_CUSTOM', handlerId: 'CN008_AGE_DUR', label: '+2 DUR if Aged' },
    ],
    hooks: {
      onIncomingDamage: ({ state, self, owner, amount, sourceLabel, actor, options, api }) => {
        if (state.phase !== 'C') return { state, handled: false, destroyed: false, dealt: 0 };
        const curDur = self.currentDur ?? 0;
        if (curDur < 1) return { state, handled: false, destroyed: false, dealt: 0 };
        const absorbable = curDur;
        const absorbed = Math.min(amount, absorbable);
        const remaining = amount - absorbed;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentDur: curDur - absorbed,
        }));
        next = api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} C (Auto): took ${absorbed} damage to DUR (${curDur} → ${curDur - absorbed}).`
        );
        if (remaining <= 0) {
          return { state: next, handled: true, destroyed: false, dealt: absorbed };
        }
        const hpRes = api.dealDamageToBoardCard(next, self.instanceId, remaining, sourceLabel, actor, {
          ...options,
          bypassBarrier: true,
          bypassDeconstructorPrompt: true,
        });
        return {
          state: hpRes.state,
          handled: true,
          destroyed: hpRes.destroyed,
          dealt: absorbed + hpRes.dealt,
        };
      },
    },
  },

  CN009: {
    cardId: 'CN009',
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'CN009_REVERT_SELF_BONUS', label: 'Revert bonus' },
      { op: 'FACTION_CUSTOM', handlerId: 'CN_REVERT_OWN_CARD', label: 'Revert own card' },
    ],
    abilities: [
      {
        abilityId: 'cn009-s-exh',
        label: 'S (Exh): 1 DMG to owner → Age self',
        activationType: 'EXH',
        allowedPhases: ['S'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN009_S_AGE_SELF', label: 'Age self' }],
      },
    ],
  },

  CN010: {
    cardId: 'CN010',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN010_AGE_OR_REPLAY', label: 'Age or Replay' }],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'CN010_S_LOSE_HP', label: 'Lose 2 HP (min 1)' }],
    },
    hooks: {
      onOwnerPlayedCard: ({ state, self, owner, api }) => {
        const fresh = api.findBoardInstance(state, self.instanceId);
        if (!fresh || fresh.instance.currentHp === null) return state;
        const next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentHp: (inst.currentHp ?? 0) + 1,
          maxHp: Math.max(inst.maxHp ?? 0, (inst.currentHp ?? 0) + 1),
        }));
        return api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Auto): gained +1 HP on card play.`
        );
      },
    },
  },

  CN011: {
    cardId: 'CN011',
    abilities: [
      {
        abilityId: 'cn011-g-use',
        label: 'G (Use): -1 DUR on own card → +1 DUR',
        activationType: 'USE',
        allowedPhases: ['G'],
        opt: true,
        preValidate: ({ state, playerId }) => {
          const hasDur = getAllControlledInstances(state, playerId).some(
            (e) => e.inst.currentDur !== null && e.inst.currentDur >= 1
          );
          return hasDur ? null : 'Requires a controlled card with >= 1 DUR.';
        },
        ops: [
          { op: 'MODIFY_DUR', delta: -1, filter: 'OWN_BOARD_CARD' },
          { op: 'FACTION_CUSTOM', handlerId: 'CN_ADD_SELF_DUR', payload: { amount: 1 } },
        ],
      },
      {
        abilityId: 'cn011-r-use',
        label: 'R (Use): -2 DUR → Draw 1',
        activationType: 'USE',
        allowedPhases: ['R'],
        opt: true,
        preValidate: ({ state, playerId, sourceInstanceId }) => {
          if (sourceInstanceId) {
            const self = findBoardInstance(state, sourceInstanceId)?.instance;
            return self && (self.currentDur ?? 0) >= 2 ? null : 'Time Siphon requires at least 2 DUR.';
          }
          const self = getAllControlledInstances(state, playerId).find(
            (e) => e.inst.card.id === 'CN011' && (e.inst.currentDur ?? 0) >= 2
          );
          return self ? null : 'Time Siphon requires at least 2 DUR.';
        },
        ops: [
          { op: 'FACTION_CUSTOM', handlerId: 'CN_REDUCE_SELF_DUR', payload: { amount: 2 } },
          { op: 'DRAW_CARDS', count: 1, target: 'actor' },
        ],
      },
    ],
  },

  CN012: {
    cardId: 'CN012',
    phaseAuto: {
      E: [
        { op: 'DRAW_CARDS', count: 1, target: 'actor' },
        { op: 'FACTION_CUSTOM', handlerId: 'CN_OBLITERATE_SELF', label: 'Obliterate self' },
      ],
    },
    abilities: [
      {
        abilityId: 'cn012-r-use',
        label: 'R (Use): Herald top 2 Discard → Discard 1 & 1 DMG',
        activationType: 'USE',
        allowedPhases: ['R'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          state.players[playerId].discard.length > 0
            ? null
            : 'Requires at least 1 card in Discard.',
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN012_R_HERALD_TOP2', label: 'Herald top 2' }],
      },
    ],
    hooks: {
      canPlayFromHand: () => 'Time Fracture cannot be played while in a hand.',
    },
  },

  CN013: {
    cardId: 'CN013',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN013_MOVE_PAST_TO_FUTURE', label: 'Move Past → Future' }],
    abilities: [
      {
        abilityId: 'cn013-e-use',
        label: 'E (Use): Herald self to bottom of Discard',
        activationType: 'USE',
        allowedPhases: ['E'],
        opt: true,
        ops: [
          {
            op: 'FACTION_CUSTOM',
            handlerId: 'CN_HERALD_SELF_TO_ZONE',
            payload: { toZone: 'DISCARD_BOTTOM' },
          },
        ],
      },
    ],
  },

  CN014: {
    cardId: 'CN014',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN014_MOVE_FUTURE_TO_PAST', label: 'Move Future → Past' }],
    abilities: [
      {
        abilityId: 'cn014-s-use',
        label: 'S (Use): Herald self to bottom of Deck',
        activationType: 'USE',
        allowedPhases: ['S'],
        opt: true,
        ops: [
          {
            op: 'FACTION_CUSTOM',
            handlerId: 'CN_HERALD_SELF_TO_ZONE',
            payload: { toZone: 'DECK_BOTTOM' },
          },
        ],
      },
    ],
  },

  CN015: {
    cardId: 'CN015',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN015_SEARCH_AND_BANISH', label: 'Search & Banish' }],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'CN015_S_RETURN_SEARCHED', label: 'Place searched on bottom' }],
    },
    abilities: [
      {
        abilityId: 'cn015-g-use',
        label: 'G (Use): Herald opp discard card to opp deck bottom',
        activationType: 'USE',
        allowedPhases: ['G'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          state.players[otherPlayer(playerId)].discard.length > 0
            ? null
            : 'Opponent discard is empty.',
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN015_G_HERALD_OPP_DISCARD', label: 'Herald opp discard' }],
      },
    ],
    hooks: {
      onBeforeLeaveField: ({ state, self, owner }) => {
        if (self.customCounters?.warningChimeActive !== 1 || !self.customStringFlags?.warningChimeCard) {
          return state;
        }
        const card = JSON.parse(self.customStringFlags.warningChimeCard) as CardDefinition;
        const deckOwner =
          (self.customStringFlags.warningChimeOwner as PlayerId | undefined) ??
          card.originalOwner ??
          owner;
        const ownerP = state.players[deckOwner];
        let next: MatchState = {
          ...state,
          zoneTransitionCountThisTurn: (state.zoneTransitionCountThisTurn ?? 0) + 1,
          players: {
            ...state.players,
            [deckOwner]: {
              ...ownerP,
              deck: [...ownerP.deck, revertCardToOriginalFace({ ...card, originalOwner: deckOwner })],
            },
          },
        };
        return updateBoardInstance(next, self.instanceId, (inst) => ({
          ...inst,
          customCounters: { ...inst.customCounters, warningChimeActive: 0 },
          customStringFlags: { ...inst.customStringFlags, warningChimeCard: '' },
        }));
      },
    },
  },

  CN016: {
    cardId: 'CN016',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN016_PLAY', label: 'Heal 3 (+Draw if Aged)' }],
    abilities: [
      {
        abilityId: 'cn016-d-use',
        label: 'D (Use): Herald bottom of Deck to Hand',
        activationType: 'USE',
        allowedPhases: ['D'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          state.players[playerId].deck.length > 0 ? null : 'Deck is empty.',
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN016_D_HERALD_DECK_BOTTOM', label: 'Herald deck bottom' }],
      },
    ],
  },

  CN017: {
    cardId: 'CN017',
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'CN_LOCK_ATTACK_THIS_TURN', label: 'Cannot attack this turn' },
      { op: 'FACTION_CUSTOM', handlerId: 'CN_DRAW_THEN_DISCARD', label: 'Draw 1, discard 1' },
    ],
    hooks: {
      onAttackBegins: ({ state, self, attackerOwner, api }) => {
        const next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentHp: (inst.currentHp ?? 0) + 1,
          maxHp: (inst.maxHp ?? 0) + 1,
        }));
        return api.pushEvent(next, attackerOwner, 'EFFECT', `${self.card.name} (Auto): +1 HP in battle.`);
      },
      onBattleDestroyedTarget: ({ state, self, attackerOwner, api }) => {
        if (!api.findBoardInstance(state, self.instanceId)) return state;
        return api.runEffectOps(
          state,
          [{ op: 'FACTION_CUSTOM', handlerId: 'CN_DRAW_THEN_DISCARD' }],
          { actor: attackerOwner, sourceCard: self.card, sourceInstanceId: self.instanceId }
        );
      },
      onBattleFailedToDestroyTarget: ({ state, self, attackerOwner, api }) => {
        if (!api.findBoardInstance(state, self.instanceId)) return state;
        return api.runEffectOps(
          state,
          [{ op: 'FACTION_CUSTOM', handlerId: 'CN_DRAW_THEN_DISCARD' }],
          { actor: attackerOwner, sourceCard: self.card, sourceInstanceId: self.instanceId }
        );
      },
      onDefendedBattle: ({ state, self, defenderOwner, api }) => {
        const fresh = api.findBoardInstance(state, self.instanceId);
        if (!fresh || fresh.instance.currentHp === null) return state;
        const afterHp = fresh.instance.currentHp + 1;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentHp: afterHp,
          maxHp: Math.max(inst.maxHp ?? afterHp, afterHp),
        }));
        next = api.pushEvent(next, defenderOwner, 'EFFECT', `${self.card.name} (Auto): +1 HP in battle.`);
        if (afterHp > 0) {
          next = api.runEffectOps(
            next,
            [{ op: 'FACTION_CUSTOM', handlerId: 'CN_DRAW_THEN_DISCARD' }],
            { actor: defenderOwner, sourceCard: self.card, sourceInstanceId: self.instanceId }
          );
        }
        return next;
      },
      onBattleDamageToPlayer: ({ state, self, attackerOwner, api }) => {
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentHp: (inst.currentHp ?? 0) + 1,
          maxHp: (inst.maxHp ?? 0) + 1,
        }));
        return api.runEffectOps(
          next,
          [{ op: 'FACTION_CUSTOM', handlerId: 'CN_DRAW_THEN_DISCARD' }],
          { actor: attackerOwner, sourceCard: self.card, sourceInstanceId: self.instanceId }
        );
      },
    },
  },

  CN018: {
    cardId: 'CN018',
    onPlay: [
      { op: 'DRAW_CARDS', count: 1, target: 'actor' },
      { op: 'FACTION_CUSTOM', handlerId: 'CN_LOCK_ATTACK_THIS_TURN', label: 'Cannot attack this turn' },
    ],
    hooks: {
      onAttackBegins: ({ state, self, attackerOwner, api }) =>
        api.drawCards(state, attackerOwner, 1, `${self.card.name} (Auto)`),
      onDefendedBattle: ({ state, self, defenderOwner, api }) =>
        api.drawCards(state, defenderOwner, 1, `${self.card.name} (Auto)`),
      onBattleDamageToPlayer: ({ state, self, attackerOwner, api }) =>
        api.drawCards(state, attackerOwner, 1, `${self.card.name} (Auto)`),
    },
  },

  CN019: {
    cardId: 'CN019',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN019_ARM', label: 'Arm Accelerate' }],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'CN019_S_BOOST_SPD', label: 'S (Auto): +1 SPD' }],
    },
    abilities: [
      {
        abilityId: 'cn019-use-spd',
        label: '(Use): +2 SPD to next card played/activated',
        activationType: 'USE',
        allowedPhases: ['S', 'D', 'G', 'C', 'R', 'E'],
        repliable: true,
        opt: true,
        preValidate: ({ state, playerId, sourceInstanceId }) => {
          if (sourceInstanceId) {
            const self = findBoardInstance(state, sourceInstanceId)?.instance;
            return self && Boolean(self.customFlags?.accelAbilityReady)
              ? null
              : 'Accelerate (Use) only available until start of next turn.';
          }
          const ready = getAllControlledInstances(state, playerId).some(
            (e) => e.inst.card.id === 'CN019' && Boolean(e.inst.customFlags?.accelAbilityReady)
          );
          return ready ? null : 'Accelerate (Use) only available until start of next turn.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN019_ACCEL_USE', label: '+2 SPD' }],
      },
    ],
    hooks: {
      onOwnerPlayedCard: ({ state, owner, playedInst }) => {
        const mod = state.players[owner].pendingSpdModifier ?? 0;
        if (mod === 0) return state;
        const next = updateBoardInstance(state, playedInst.instanceId, (inst) => ({
          ...inst,
          customCounters: {
            ...inst.customCounters,
            tempSpdDeltaUntilEot: (inst.customCounters?.tempSpdDeltaUntilEot ?? 0) + mod,
          },
        }));
        return {
          ...next,
          players: {
            ...next.players,
            [owner]: { ...next.players[owner], pendingSpdModifier: 0 },
          },
        };
      },
      onCardActivatedEffect: ({ state, self, owner, sourceInstanceId, actor }) => {
        if (sourceInstanceId === self.instanceId) return state;
        const mod = state.players[owner].pendingSpdModifier ?? 0;
        if (actor !== owner || mod === 0) return state;
        let next = state;
        if (sourceInstanceId) {
          next = updateBoardInstance(next, sourceInstanceId, (inst) => ({
            ...inst,
            customCounters: {
              ...inst.customCounters,
              tempSpdDeltaUntilEot: (inst.customCounters?.tempSpdDeltaUntilEot ?? 0) + mod,
            },
          }));
        }
        return {
          ...next,
          players: {
            ...next.players,
            [owner]: { ...next.players[owner], pendingSpdModifier: 0 },
          },
        };
      },
    },
  },

  CN020: {
    cardId: 'CN020',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN020_ARM', label: 'Arm Decelerate' }],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'CN020_DISARM' }],
    },
    abilities: [
      {
        abilityId: 'cn020-use-decel',
        label: '(Use) (Re): -2 SPD to opponent play (lock Reply if prevented)',
        activationType: 'USE',
        allowedPhases: ['S', 'D', 'G', 'C', 'R', 'E'],
        repliable: true,
        opt: true,
        preValidate: ({ state, playerId, sourceInstanceId }) => {
          const ready = sourceInstanceId
            ? Boolean(findBoardInstance(state, sourceInstanceId)?.instance.customFlags?.decelAbilityReady)
            : getAllControlledInstances(state, playerId).some(
                (e) => e.inst.card.id === 'CN020' && Boolean(e.inst.customFlags?.decelAbilityReady)
              );
          if (!ready) return 'Decelerate (Use) expired at start of turn.';
          return state.replyChain.active &&
            state.replyChain.items.some((it) => it.kind === 'PLAY_CARD' && it.actor !== playerId)
            ? null
            : 'Requires an opponent card play on the Reply Chain.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN020_LOWER_PLAY_SPD', label: '-2 SPD' }],
      },
    ],
  },

  CN021: {
    cardId: 'CN021',
    abilities: [
      {
        abilityId: 'cn021-g-chronites',
        label: 'G (Use): -2 DUR → -1 Chronites cost',
        activationType: 'USE',
        allowedPhases: ['G'],
        opt: true,
        preValidate: ({ state, playerId, sourceInstanceId }) => {
          if (sourceInstanceId) {
            const self = findBoardInstance(state, sourceInstanceId)?.instance;
            return self &&
              (self.currentDur ?? 0) >= 2 &&
              self.customCounters?.cn021UsedTurn !== state.turnNumber
              ? null
              : 'Requires >= 2 DUR (OPT).';
          }
          const valid = getAllControlledInstances(state, playerId).some(
            (e) =>
              e.inst.card.id === 'CN021' &&
              (e.inst.currentDur ?? 0) >= 2 &&
              e.inst.customCounters?.cn021UsedTurn !== state.turnNumber
          );
          return valid ? null : 'Requires >= 2 DUR (OPT).';
        },
        ops: [
          {
            op: 'FACTION_CUSTOM',
            handlerId: 'CN021_G_REDUCE_COST',
            payload: { durCost: 2, amount: 1, filter: 'CHRONITES' },
          },
        ],
      },
      {
        abilityId: 'cn021-g-non-chronites',
        label: 'G (Use): -3 DUR → -2 non-Chronites cost',
        activationType: 'USE',
        allowedPhases: ['G'],
        opt: true,
        preValidate: ({ state, playerId, sourceInstanceId }) => {
          if (sourceInstanceId) {
            const self = findBoardInstance(state, sourceInstanceId)?.instance;
            return self &&
              (self.currentDur ?? 0) >= 3 &&
              self.customCounters?.cn021UsedTurn !== state.turnNumber
              ? null
              : 'Requires >= 3 DUR (OPT).';
          }
          const valid = getAllControlledInstances(state, playerId).some(
            (e) =>
              e.inst.card.id === 'CN021' &&
              (e.inst.currentDur ?? 0) >= 3 &&
              e.inst.customCounters?.cn021UsedTurn !== state.turnNumber
          );
          return valid ? null : 'Requires >= 3 DUR (OPT).';
        },
        ops: [
          {
            op: 'FACTION_CUSTOM',
            handlerId: 'CN021_G_REDUCE_COST',
            payload: { durCost: 3, amount: 2, filter: 'NON_CHRONITES' },
          },
        ],
      },
    ],
    hooks: {
      onCardHeralded: ({ state, self, owner, heraldActor, api }) => {
        if (heraldActor && heraldActor !== owner) return state;
        const fresh = api.findBoardInstance(state, self.instanceId);
        if (!fresh || fresh.instance.currentDur === null) return state;
        const next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentDur: (inst.currentDur ?? 0) + 1,
        }));
        return api.pushEvent(next, owner, 'EFFECT', `${self.card.name} (Auto): +1 DUR from Herald.`);
      },
    },
  },

  CN022: {
    cardId: 'CN022',
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'CN022_CHECK_SELF_HERALD' }],
      D: [{ op: 'FACTION_CUSTOM', handlerId: 'CN022_CHECK_SELF_HERALD' }],
      G: [{ op: 'FACTION_CUSTOM', handlerId: 'CN022_CHECK_SELF_HERALD' }],
      C: [{ op: 'FACTION_CUSTOM', handlerId: 'CN022_CHECK_SELF_HERALD' }],
      R: [{ op: 'FACTION_CUSTOM', handlerId: 'CN022_CHECK_SELF_HERALD' }],
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'CN022_CHECK_SELF_HERALD' }],
    },
    abilities: [
      {
        abilityId: 'cn022-e-use',
        label: 'E (Use): -3 DUR → +2 ATK / +4 HP',
        activationType: 'USE',
        allowedPhases: ['E'],
        opt: true,
        preValidate: ({ state, playerId }) => {
          const self = getAllControlledInstances(state, playerId).find(
            (e) => e.inst.card.id === 'CN022' && (e.inst.currentDur ?? 0) >= 3
          );
          return self ? null : 'Time Thief requires >= 3 DUR.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN022_E_STEAL_STATS', label: '-3 DUR for +2/+4' }],
      },
    ],
    hooks: {
      onAfterDamaged: ({ state, self, hpAfter }) => {
        if (hpAfter <= 0 || hpAfter > 1) return { state, hpAfter };
        const next = checkTimeThiefSelfHerald(state, self.instanceId, `${self.card.name} <= 1 HP`);
        return { state: next, hpAfter };
      },
      onCardHeralded: ({ state, self, owner, heraldedCard, toZone, api }) => {
        if (toZone !== 'FIELD') return state;
        let next = state;
        const freshSelf = api.findBoardInstance(next, self.instanceId);
        if (!freshSelf) return next;
        if (freshSelf.instance.customCounters?.cn022StealTurn !== next.turnNumber) {
          const predictedId = `inst-${next.nextInstanceSeq - 1}`;
          const heraldedFound = api.findBoardInstance(next, predictedId);
          if (
            heraldedFound &&
            heraldedFound.instance.controller === owner &&
            heraldedFound.instance.card.id === heraldedCard.id &&
            heraldedFound.instance.instanceId !== self.instanceId &&
            heraldedFound.instance.currentDur !== null
          ) {
            const stolen = Math.min(3, heraldedFound.instance.currentDur);
            next = api.updateBoardInstance(next, heraldedFound.instance.instanceId, (inst) => ({
              ...inst,
              currentDur: Math.max(0, (inst.currentDur ?? 0) - 3),
            }));
            next = api.updateBoardInstance(next, self.instanceId, (inst) => ({
              ...inst,
              currentDur: (inst.currentDur ?? 0) + 3,
              customCounters: { ...inst.customCounters, cn022StealTurn: next.turnNumber },
            }));
            next = api.pushEvent(
              next,
              owner,
              'EFFECT',
              `${self.card.name} (Auto): lowered ${heraldedCard.name}'s DUR by 3 (stole ${stolen}) and gained +3 DUR!`
            );
            next = enforceZeroDurOverride(next, heraldedFound.instance.instanceId);
          }
        }
        return checkTimeThiefSelfHerald(next, self.instanceId, `${self.card.name} <= 1 HP/DUR`);
      },
    },
  },

  CN023: {
    cardId: 'CN023',
    hooks: {
      onBeforeDestroy: ({ state, self, owner, isObliterate, bypassSave }) => {
        if (!isObliterate || bypassSave || state.pendingPrompt) {
          return { state, preventDestroy: false };
        }
        return { state: promptPlanarHopperLeaveChoice(state, self, owner), preventDestroy: true };
      },
      onBeforeNonDestroyLeaveField: ({ state, self, owner }) => {
        if (state.pendingPrompt) return { state, preventLeave: false };
        return { state: promptPlanarHopperLeaveChoice(state, self, owner), preventLeave: true };
      },
      onDestroyed: ({ state, self, owner }) => {
        const p = state.players[owner];
        if (state.pendingPrompt || p.discard.length < 3) return state;
        const selfIdx = p.discard.findIndex((c) => c.id === 'CN023' || c.linkedCardId === 'CN024');
        if (selfIdx === -1) return state;
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: owner,
            title: `${self.card.name} — Remove 3 from Game to Draw 1?`,
            description: 'Remove Planar Hopper and 2 more cards in your discard from the game to draw 1 card?',
            options: [
              {
                label: 'Remove self + 2 discard cards from game → Draw 1',
                ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN023_DESTROYED_RFG_DRAW' }],
              },
              { label: 'Decline', ops: [] },
            ],
            remainingOps: [],
            context: { actor: owner, sourceCard: self.card, sourceInstanceId: null },
          },
        };
      },
    },
  },

  CN024: {
    cardId: 'CN024',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN024_ATTACK_ANY_OPP', label: 'Attack any opponent card' }],
    phaseAuto: {
      G: [{ op: 'FACTION_CUSTOM', handlerId: 'CN024_CLEANUP_RFG' }],
      C: [{ op: 'FACTION_CUSTOM', handlerId: 'CN024_CLEANUP_RFG' }],
      R: [{ op: 'FACTION_CUSTOM', handlerId: 'CN024_CLEANUP_RFG' }],
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'CN024_CLEANUP_RFG' }],
    },
    abilities: [
      {
        abilityId: 'cn024-s-dis',
        label: 'S (Dis): Herald to field (-1 CN)',
        activationType: 'DIS',
        allowedPhases: ['S'],
        preValidate: ({ state, playerId, card }) => {
          const p = state.players[playerId];
          const frontCap = getRowSlotCapacity(state, p, 'front');
          const hasOpen = p.frontSlots
            .slice(0, frontCap)
            .some((s, i) => s === null && !isSlotLocked(state, playerId, 'front', i));
          if (!hasOpen && !hasFactionAccess(p, 'Chronites', 2, undefined, state)) {
            return 'No open Future slot.';
          }
          const futureCard = getChronitesCardCatalog().get('CN024') ?? card;
          const leg = validateCardPlay(futureCard, p, 'front', 0, {
            state,
            forHerald: true,
            cnDiscount: 1,
            ignoreLoyaltyCheck: true,
          });
          return leg.legal ? null : leg.reason;
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN024_DIS_HERALD', label: 'Herald from Discard' }],
      },
      {
        abilityId: 'cn024-gr-hand',
        label: 'G/R (Hand): Herald to field free (RFG + 1 DMG)',
        activationType: 'HAND',
        allowedPhases: ['G', 'R'],
        handCost: 'NONE',
        preValidate: ({ state, playerId }) => {
          const p = state.players[playerId];
          const frontCap = getRowSlotCapacity(state, p, 'front');
          const hasOpen = p.frontSlots.slice(0, frontCap).some((s) => s === null);
          if (!hasOpen && !hasFactionAccess(p, 'Chronites', 2)) {
            return 'No open Future slot.';
          }
          return null;
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN024_HAND_HERALD', label: 'Herald from Hand free' }],
      },
      {
        abilityId: 'cn024-gr-obl',
        label: 'G/R (Obl): Herald to field free (RFG + 1 DMG)',
        activationType: 'OBL',
        allowedPhases: ['G', 'R'],
        preValidate: ({ state, playerId }) => {
          const p = state.players[playerId];
          const frontCap = getRowSlotCapacity(state, p, 'front');
          const hasOpen = p.frontSlots.slice(0, frontCap).some((s) => s === null);
          if (!hasOpen && !hasFactionAccess(p, 'Chronites', 2)) {
            return 'No open Future slot.';
          }
          return null;
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN024_OBL_HERALD', label: 'Herald from Oblivion free' }],
      },
    ],
    hooks: {
      onBeforeDestroy: ({ state, self, isObliterate }) => {
        if (!self.customFlags?.rfgAfterPlayAndBattle || isObliterate) {
          return { state, preventDestroy: false };
        }
        const next = finalizePlanarWraithRfg(state, self, 'after battle');
        return { state: next, preventDestroy: true };
      },
      onBattleDestroyedTarget: ({ state, self }) => {
        if (!self.customFlags?.rfgAfterPlayAndBattle) return state;
        return finalizePlanarWraithRfg(state, self, 'after battle');
      },
      onBattleFailedToDestroyTarget: ({ state, self }) => {
        if (!self.customFlags?.rfgAfterPlayAndBattle) return state;
        return finalizePlanarWraithRfg(state, self, 'after battle');
      },
    },
  },

  CN025: {
    cardId: 'CN025',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN025_HERALD_BOTTOM_TO_FIELD', label: 'Herald bottom to field' }],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'CN025_CHECK_TRANSITION_BUFF' }],
      D: [{ op: 'FACTION_CUSTOM', handlerId: 'CN025_CHECK_TRANSITION_BUFF' }],
      G: [{ op: 'FACTION_CUSTOM', handlerId: 'CN025_CHECK_TRANSITION_BUFF' }],
      C: [{ op: 'FACTION_CUSTOM', handlerId: 'CN025_CHECK_TRANSITION_BUFF' }],
      R: [{ op: 'FACTION_CUSTOM', handlerId: 'CN025_CHECK_TRANSITION_BUFF' }],
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'CN025_CHECK_TRANSITION_BUFF' }],
    },
    hooks: {
      onOwnerPlayedCard: ({ state, self }) => checkDimensionWeaverBuff(state, self.instanceId),
      onOpponentPlayedCard: ({ state, self }) => checkDimensionWeaverBuff(state, self.instanceId),
      onCardHeralded: ({ state, self }) => checkDimensionWeaverBuff(state, self.instanceId),
    },
  },

  CN026: {
    cardId: 'CN026',
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'CN026_AGE_GAIN_STATS', label: 'Gain Aged stats' },
      { op: 'FACTION_CUSTOM', handlerId: 'CN026_BANISH_SET', label: 'Banish set under self' },
    ],
    hooks: {
      getDynamicCardSpd: ({ card, self }) =>
        (card.spd ?? 0) + (self?.customCounters?.statSpdDelta ?? 0),
      onBeforeLeaveField: ({ state, self, owner }) => {
        const json = self.customStringFlags?.eraserCardsJson;
        if (!json) return state;
        const cards = JSON.parse(json) as CardDefinition[];
        if (cards.length === 0) return state;
        const kind = self.customStringFlags?.eraserKind;
        const targetOwner = (self.customStringFlags?.eraserOwner as PlayerId | undefined) ?? owner;
        let next: MatchState = {
          ...state,
          zoneTransitionCountThisTurn: (state.zoneTransitionCountThisTurn ?? 0) + cards.length,
        };
        if (kind === 'OBLIVION') {
          const tp = next.players[targetOwner];
          next = {
            ...next,
            players: {
              ...next.players,
              [targetOwner]: {
                ...tp,
                oblivion: [...cards, ...tp.oblivion],
              },
            },
          };
        } else {
          for (const c of cards) {
            next = sendCardToDiscard(next, owner, c);
          }
        }
        return updateBoardInstance(next, self.instanceId, (inst) => ({
          ...inst,
          customStringFlags: { ...inst.customStringFlags, eraserCardsJson: '' },
        }));
      },
    },
  },

  CN027: {
    cardId: 'CN027',
    onPlay: [{ op: 'DEAL_DAMAGE', amount: 1, filter: 'ANY_TARGET', maxTargets: 1 }],
    hooks: {
      onDestroyed: ({ state, self, owner }) => {
        const trueOwner = self.owner ?? self.card.originalOwner ?? owner;
        const p = state.players[trueOwner];
        const discIdx = p.discard.findIndex((c) => c.id === self.card.id);
        if (discIdx === -1) return state;
        const picked = p.discard[discIdx];
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [trueOwner]: {
              ...p,
              discard: p.discard.filter((_, i) => i !== discIdx),
            },
          },
        };
        return heraldCard(next, trueOwner, picked, 'DECK_TOP', {
          actor: owner,
          reason: `${self.card.name} destroyed`,
        });
      },
    },
  },

  CN028: {
    cardId: 'CN028',
    onPlay: [{ op: 'DEAL_DAMAGE', amount: 2, filter: 'ANY_BOARD_CARD', maxTargets: 1 }],
    hooks: {
      onDestroyed: ({ state, self, owner }) => {
        const trueOwner = self.owner ?? self.card.originalOwner ?? owner;
        const p = state.players[trueOwner];
        const discIdx = p.discard.findIndex((c) => c.id === self.card.id);
        if (discIdx === -1) return state;
        const picked = p.discard[discIdx];
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [trueOwner]: {
              ...p,
              discard: p.discard.filter((_, i) => i !== discIdx),
            },
          },
        };
        return heraldCard(next, trueOwner, picked, 'DECK_BOTTOM', {
          actor: owner,
          reason: `${self.card.name} destroyed`,
        });
      },
    },
  },

  CN029: {
    cardId: 'CN029',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN029_REVERT_OTHER_TO_DRAW', label: 'Revert other to draw 1' }],
  },

  CN030: {
    cardId: 'CN030',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN030_DISCARD_TO_AGE', label: 'Discard 1 to Age' }],
  },

  CN031: {
    cardId: 'CN031',
    phaseAuto: {
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'CN031_PRISM_DAMAGE', label: 'E (Auto): 1 DMG to X targets' }],
    },
  },

  CN032: {
    cardId: 'CN032',
    phaseAuto: {
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'CN032_FOCUS_DAMAGE', label: 'E (Auto): X DMG to a card' }],
    },
  },

  CN033: {
    cardId: 'CN033',
    abilities: [
      {
        abilityId: 'cn033-s-use',
        label: 'S (Use): +2 DUR (may discard 1 for +2 more)',
        activationType: 'USE',
        allowedPhases: ['S'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN033_S_GAIN_DUR', label: '+2 DUR' }],
      },
    ],
    hooks: {
      onBeforeLeaveField: ({ state, self, owner, api }) => {
        const remDur = self.currentDur ?? 0;
        if (remDur <= 0) return state;
        const allies = getAllControlledInstances(state, owner).filter(
          (e) =>
            e.inst.instanceId !== self.instanceId &&
            !isBoardCardInactive(e.inst) &&
            e.inst.currentDur !== null
        );
        if (allies.length === 0) return state;
        if (allies.length === 1 || state.pendingPrompt) {
          const tgt = allies[0].inst;
          const next = api.updateBoardInstance(state, tgt.instanceId, (inst) => ({
            ...inst,
            currentDur: (inst.currentDur ?? 0) + remDur,
          }));
          return api.pushEvent(
            next,
            owner,
            'EFFECT',
            `${self.card.name} (Auto): transferred ${remDur} DUR to ${tgt.card.name}.`
          );
        }
        const cands: PromptCandidate[] = allies.map((e) => ({
          id: `board:${e.inst.instanceId}`,
          label: `${e.inst.card.name} (${e.row === 'front' ? 'Future' : 'Past'} #${e.slotIndex + 1})`,
          sublabel: `DUR ${e.inst.currentDur}`,
          ref: { kind: 'BOARD_CARD', instanceId: e.inst.instanceId },
        }));
        return api.promptZoneSelection(
          state,
          { op: 'FACTION_CUSTOM', handlerId: 'CN033_TRANSFER_DUR', payload: { amount: remDur } },
          [],
          { actor: owner, sourceCard: self.card, sourceInstanceId: self.instanceId },
          cands,
          'no ally with DUR.'
        ).state;
      },
    },
  },

  CN034: {
    cardId: 'CN034',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN034_DRAIN_ALL_DUR', label: 'Drain own DUR' }],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'CN034_CHECK_ZERO_DUR' }],
      D: [{ op: 'FACTION_CUSTOM', handlerId: 'CN034_CHECK_ZERO_DUR' }],
      G: [{ op: 'FACTION_CUSTOM', handlerId: 'CN034_CHECK_ZERO_DUR' }],
      C: [{ op: 'FACTION_CUSTOM', handlerId: 'CN034_CHECK_ZERO_DUR' }],
      R: [{ op: 'FACTION_CUSTOM', handlerId: 'CN034_CHECK_ZERO_DUR' }],
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'CN034_CHECK_ZERO_DUR' }],
    },
    hooks: {
      getBaseStats: (inst) => {
        const spd = Math.max(0, (inst.card.spd ?? 1) + (inst.customCounters?.statSpdDelta ?? 0));
        const dur = inst.currentDur ?? 0;
        const hp = inst.currentHp !== null && inst.currentHp <= 0 ? inst.currentHp : dur;
        return { atk: spd, hp };
      },
      onZeroDurOverride: ({ state, self }) => {
        if ((self.currentDur ?? 0) > 0) return { state, handled: false };
        const next = destroyBoardCardByInstanceId(
          state,
          self.instanceId,
          'SYSTEM',
          `${self.card.name} 0 DUR (0 HP)`
        );
        return { state: next, handled: true };
      },
      onOwnerPlayedCard: ({ state, self }) => {
        if ((self.currentDur ?? 0) > 0) return state;
        return destroyBoardCardByInstanceId(
          state,
          self.instanceId,
          'SYSTEM',
          `${self.card.name} 0 DUR (0 HP)`
        );
      },
      onOpponentPlayedCard: ({ state, self }) => {
        if ((self.currentDur ?? 0) > 0) return state;
        return destroyBoardCardByInstanceId(
          state,
          self.instanceId,
          'SYSTEM',
          `${self.card.name} 0 DUR (0 HP)`
        );
      },
      onIncomingDamage: ({ state, self, owner, amount, sourceLabel, actor, options, api }) => {
        const curDur = self.currentDur ?? 0;
        if (curDur <= 1) {
          if (self.currentHp !== null && self.currentHp > curDur) {
            const synced = api.updateBoardInstance(state, self.instanceId, (inst) => ({
              ...inst,
              currentHp: curDur,
              maxHp: curDur,
            }));
            const hpRes = api.dealDamageToBoardCard(synced, self.instanceId, amount, sourceLabel, actor, {
              ...options,
              bypassBarrier: true,
              bypassDeconstructorPrompt: true,
            });
            return {
              state: hpRes.state,
              handled: true,
              destroyed: hpRes.destroyed,
              dealt: hpRes.dealt,
            };
          }
          return { state, handled: false, destroyed: false, dealt: 0 };
        }
        const absorbable = Math.max(0, curDur - 1);
        const absorbed = Math.min(amount, absorbable);
        const remaining = amount - absorbed;
        const nextDur = curDur - absorbed;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentDur: nextDur,
          currentHp: nextDur,
        }));
        next = api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Auto): took ${absorbed} damage to DUR (${curDur} → ${nextDur}).`
        );
        if (remaining <= 0) {
          return { state: next, handled: true, destroyed: false, dealt: absorbed };
        }
        const hpRes = api.dealDamageToBoardCard(next, self.instanceId, remaining, sourceLabel, actor, {
          ...options,
          bypassBarrier: true,
          bypassDeconstructorPrompt: true,
        });
        return {
          state: hpRes.state,
          handled: true,
          destroyed: hpRes.destroyed,
          dealt: absorbed + hpRes.dealt,
        };
      },
    },
  },

  CN035: {
    cardId: 'CN035',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN035_PLAY_ATTACK_BACK', label: 'Attack Back card' }],
    phaseAuto: {
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'CN035_E_CLEANUP' }],
    },
    hooks: {
      canAttackSpells: true,
      onBeforeJoinBattle: ({ state, self, attacker, target, api }) => {
        if (!target || target.instanceId !== self.instanceId) return state;
        if (attacker.instanceId === self.instanceId) return state;
        return applySpellHunterBattleEffect(state, self, attacker, api);
      },
      onAttackBegins: ({ state, self, target, api }) => {
        return applySpellHunterBattleEffect(state, self, target, api);
      },
    },
  },

  CN036: {
    cardId: 'CN036',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN036_SET_SPD_ZERO', label: 'Set SPD to 0' }],
    abilities: [
      {
        abilityId: 'cn036-e-use',
        label: 'E (Use): Obliterate self → Obliterate a Spell',
        activationType: 'USE',
        allowedPhases: ['E'],
        opt: true,
        preValidate: ({ state }) => {
          const hasSpell = [...state.players.P1.frontSlots, ...state.players.P1.backSlots, ...state.players.P2.frontSlots, ...state.players.P2.backSlots].some(
            (b) => b !== null && instIsSpell(b)
          );
          return hasSpell ? null : 'Requires a Spell on the field.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN036_E_OBLITERATE', label: 'Obliterate self & spell' }],
      },
    ],
    hooks: {
      onBattleComplete: ({ state, self, selfOwner, api }) => {
        if (state.pendingPrompt) return state;
        return api.runEffectOps(
          state,
          [{ op: 'FACTION_CUSTOM', handlerId: 'CN036_LEAVE_BATTLE_DUR' }],
          { actor: selfOwner, sourceCard: self.card, sourceInstanceId: self.instanceId }
        );
      },
    },
  },

  // CN037 Chronite Guide is Textless

  CN038: {
    cardId: 'CN038',
    abilities: [
      {
        abilityId: 'cn038-r-use',
        label: 'R (Use): Herald Discard to field free as 1/1',
        activationType: 'USE',
        allowedPhases: ['R'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          state.players[playerId].discard.some(
            (c) =>
              !c.isMpCard &&
              c.faceState !== 'VOID' &&
              collectLegalHeraldFieldFaces(
                state,
                playerId,
                c,
                { actor: playerId, forFree: true, setAtk: 1, setHp: 1 },
                (face) => face.hp !== null
              ).length > 0
          )
            ? null
            : 'No card with HP in Discard.',
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN038_R_HERALD_DISCARD_TO_FIELD', label: 'Herald discard as 1/1' }],
      },
    ],
    hooks: {
      onCardHeralded: ({ state, self, owner, heraldActor, api }) => {
        if (heraldActor && heraldActor !== owner) return state;
        if (state.pendingPrompt) return state;
        return api.runEffectOps(
          state,
          [{ op: 'FACTION_CUSTOM', handlerId: 'CN038_HERALD_STAT' }],
          { actor: owner, sourceCard: self.card, sourceInstanceId: self.instanceId }
        );
      },
    },
  },

  // CN039 Anomaly α & CN040 Anomaly β are Textless

  CN041: {
    cardId: 'CN041',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN041_ARM_SHIELD', label: 'Prevent next targeting effect' }],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'CN041_CLEAR_SHIELD' }],
      G: [{ op: 'FACTION_CUSTOM', handlerId: 'CN041_G_DECAY', label: 'Lose 1 DUR and 2 HP' }],
    },
    hooks: {
      onTargetedByEffect: ({ state, self, owner, remainingOps, originalContext }) => {
        if (!self.customFlags?.capsuleShieldActive) return null;
        let next = updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, capsuleShieldActive: false },
        }));
        next = pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Play): prevented targeting effect (${originalContext.sourceCard.name})!`
        );
        return remainingOps.length > 0
          ? runEffectOps(next, remainingOps, originalContext)
          : next;
      },
    },
  },

  CN042: {
    cardId: 'CN042',
    onPlay: [
      { op: 'UNEXHAUST_SELF' },
      { op: 'FACTION_CUSTOM', handlerId: 'CN042_PLAY', label: 'Gain SPD & ATK' },
    ],
    hooks: {
      getDynamicCardSpd: ({ card, self }) =>
        (card.spd ?? 0) + (self?.customCounters?.spdBonus ?? 0),
    },
  },

  CN043: {
    cardId: 'CN043',
    onPlay: [{ op: 'GAIN_PLAYER_HP', amount: 1, target: 'actor' }],
  },

  CN044: {
    cardId: 'CN044',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN044_PLAY_BUFF_TWO', label: '+1 HP to 2 others' }],
    phaseAuto: {
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'CN044_E_HEAL_TWO', label: 'Heal 2 cards' }],
    },
  },

  CN045: {
    cardId: 'CN045',
    hooks: {
      onAllyTargetedByAttack: ({ state, self, owner, targetInst, attackerInstanceId, attackerOwner, api }) => {
        if (state.phase !== 'C') return null;
        if (targetInst.row !== 'front' || !instIsMinion(targetInst)) return null;
        if (attackerOwner === owner) return null;
        let next = api.pushEvent(
          state,
          owner,
          'COMBAT',
          `${self.card.name} C (Auto): forced ${attackerOwner}'s attack onto ${self.card.name}!`
        );
        return api.enqueueAttackOnChain(next, attackerOwner, attackerInstanceId, owner, self.instanceId);
      },
    },
  },

  CN046: {
    cardId: 'CN046',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN046_PLAY_STEAL', label: 'Steal <= 3-stat minion' }],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'CN046_S_PURGE_FRONT', label: 'Obliterate non-Chronite/foreign Front' }],
    },
  },

  CN047: {
    cardId: 'CN047',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN047_REVERT_ATK', label: '+2 ATK if Reverted' }],
    phaseAuto: {
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'CN047_E_KILL_GROW', label: '+1 ATK if destroyed card' }],
    },
    abilities: [
      {
        abilityId: 'cn047-g-exh',
        label: 'G (Exh): Deal ATK damage to another card',
        activationType: 'EXH',
        allowedPhases: ['G'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN047_SNIPE_DAMAGE', label: 'Snipe for ATK' }],
      },
    ],
    hooks: {
      onOwnerDestroyedCard: ({ state, self, destroyerInstanceId, api }) => {
        if (destroyerInstanceId !== self.instanceId) return state;
        return api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, sniperDestroyedThisTurn: true },
        }));
      },
      onBattleDestroyedTarget: ({ state, self, api }) =>
        api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, sniperDestroyedThisTurn: true },
        })),
    },
  },

  CN048: {
    cardId: 'CN048',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN048_MARK_TARGET', label: 'Mark card on field' }],
    hooks: {
      onTargetedByAttack: ({ state, self, owner, attackerInstanceId }) => {
        if (self.customFlags?.watcherFirstAttackNegated) return null;
        let next = updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, watcherFirstAttackNegated: true },
        }));
        next = updateBoardInstance(next, attackerInstanceId, (inst) => ({
          ...inst,
          exhausted: true,
        }));
        return pushEvent(
          next,
          owner,
          'COMBAT',
          `${self.card.name} (Auto): negated first attack initiation before Reply Triggers!`
        );
      },
      onCardMoved: ({ state, self, owner, movedInst }) => {
        if (
          movedInst.instanceId !== self.customStringFlags?.watcherMarkedId ||
          self.customCounters?.watcherTriggerOptTurn === state.turnNumber ||
          state.pendingPrompt
        ) {
          return state;
        }
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: owner,
            title: `${self.card.name} — Marked Card Moved`,
            description: `${movedInst.card.name} moved! Use Ancient Watcher (+2 DUR, obliterate ${movedInst.card.name})?`,
            options: [
              {
                label: `+2 DUR & Obliterate ${movedInst.card.name}`,
                ops: [
                  {
                    op: 'FACTION_CUSTOM',
                    handlerId: 'CN048_TRIGGER_OBLITERATE',
                    payload: { watcherId: self.instanceId, markedId: movedInst.instanceId },
                  },
                ],
              },
              { label: 'Decline', ops: [] },
            ],
            remainingOps: [],
            context: { actor: owner, sourceCard: self.card, sourceInstanceId: self.instanceId },
          },
        };
      },
      onCardActivatedEffect: ({ state, self, owner, sourceInstanceId }) => {
        if (
          !sourceInstanceId ||
          sourceInstanceId !== self.customStringFlags?.watcherMarkedId ||
          self.customCounters?.watcherTriggerOptTurn === state.turnNumber ||
          state.pendingPrompt
        ) {
          return state;
        }
        const marked = findBoardInstance(state, sourceInstanceId);
        if (!marked) return state;
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: owner,
            title: `${self.card.name} — Marked Card Activated Effect`,
            description: `${marked.instance.card.name} activated an effect! Use Ancient Watcher (+2 DUR, obliterate ${marked.instance.card.name})?`,
            options: [
              {
                label: `+2 DUR & Obliterate ${marked.instance.card.name}`,
                ops: [
                  {
                    op: 'FACTION_CUSTOM',
                    handlerId: 'CN048_TRIGGER_OBLITERATE',
                    payload: { watcherId: self.instanceId, markedId: sourceInstanceId },
                  },
                ],
              },
              { label: 'Decline', ops: [] },
            ],
            remainingOps: [],
            context: { actor: owner, sourceCard: self.card, sourceInstanceId: self.instanceId },
          },
        };
      },
      onBeforeJoinBattle: ({ state, self, owner, attacker }) => {
        if (
          attacker.instanceId !== self.customStringFlags?.watcherMarkedId ||
          self.customCounters?.watcherTriggerOptTurn === state.turnNumber ||
          state.pendingPrompt
        ) {
          return state;
        }
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: owner,
            title: `${self.card.name} — Marked Card Attacked`,
            description: `${attacker.card.name} attacked! Use Ancient Watcher (+2 DUR, obliterate ${attacker.card.name})?`,
            options: [
              {
                label: `Gain 2 DUR & Obliterate ${attacker.card.name}`,
                ops: [
                  {
                    op: 'FACTION_CUSTOM',
                    handlerId: 'CN048_TRIGGER_OBLITERATE',
                    payload: { watcherId: self.instanceId, markedId: attacker.instanceId },
                  },
                ],
              },
              { label: 'Decline', ops: [] },
            ],
            remainingOps: [],
            context: { actor: owner, sourceCard: self.card, sourceInstanceId: self.instanceId },
          },
        };
      },
    },
  },

  CN049: {
    cardId: 'CN049',
    onPlay: [
      { op: 'DRAW_CARDS', count: 1, target: 'actor' },
      { op: 'FACTION_CUSTOM', handlerId: 'CN049_HERALD_HAND_BOTTOM', label: 'Herald hand to bottom' },
    ],
    abilities: [
      {
        abilityId: 'cn049-e-use',
        label: 'E (Use): Herald own field to hand & -1 DUR',
        activationType: 'USE',
        allowedPhases: ['E'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          getAllControlledInstances(state, playerId).length > 0
            ? null
            : 'Requires a card on your field.',
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN049_E_HERALD_OWN_TO_HAND', label: 'Herald own & -1 DUR' }],
      },
    ],
  },

  CN050: {
    cardId: 'CN050',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN050_PLAY_BOUNCE', label: 'Herald field card to owner hand' }],
    abilities: [
      {
        abilityId: 'cn050-e-use',
        label: 'E (Use): Herald 1-HP minion to bottom of owner deck',
        activationType: 'USE',
        allowedPhases: ['E'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN050_E_HERALD_1HP_MINION', label: 'Herald 1-HP minion' }],
      },
    ],
  },

  CN051: {
    cardId: 'CN051',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN051_PURGE_OPP', label: 'Banish & Herald opponent card' }],
  },

  CN052: {
    cardId: 'CN052',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN052_GIVE_STAT', label: '+1 to any stat' }],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'CN052_S_REVERT_TEMP_HP' }],
    },
    abilities: [
      {
        abilityId: 'cn052-gr-use',
        label: 'G/R (Use): +2 HP until start of next turn',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN052_GR_TEMP_HP', label: '+2 HP temp' }],
      },
    ],
  },

  CN053: {
    cardId: 'CN053',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN053_SET_STATS_3', label: 'Set stats to 3' }],
  },

  CN054: {
    cardId: 'CN054',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN054_SET_HP_1', label: 'Set HP to 1' }],
  },

  CN055: {
    cardId: 'CN055',
    onPlay: [
      {
        op: 'CHOOSE_ONE',
        promptTitle: 'Expand — Choose Permanent Slot Row',
        options: [
          {
            label: 'Permanently gain +1 Future (Front) slot',
            ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN055_EXPAND', payload: { row: 'front' } }],
          },
          {
            label: 'Permanently gain +1 Past (Back) slot',
            ops: [{ op: 'FACTION_CUSTOM', handlerId: 'CN055_EXPAND', payload: { row: 'back' } }],
          },
        ],
      },
    ],
  },

  CN056: {
    cardId: 'CN056',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN056_COLLAPSE', label: 'Remove empty slots' }],
  },

  CN057: {
    cardId: 'CN057',
    phaseAuto: {
      G: [{ op: 'FACTION_CUSTOM', handlerId: 'CN057_G_RESPAWN', label: 'Discard 1 → Herald <=1 avg cost' }],
    },
  },

  CN058: {
    cardId: 'CN058',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN058_PLAY_OBLITERATE', label: 'Obliterate <=2 HP or self' }],
    phaseAuto: {
      E: [{ op: 'OBLITERATE_ANY_DISCARD_CARD' }],
    },
  },

  CN059: {
    cardId: 'CN059',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN059_REVERT_BONUS', label: '+3 HP / -3 DUR if Reverted' }],
    phaseAuto: {
      R: [{ op: 'FACTION_CUSTOM', handlerId: 'CN059_R_HATCH', label: '+1 HP / -1 DUR' }],
    },
  },

  CN060: {
    cardId: 'CN060',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'CN060_PLAY', label: '+2 ATK (+Aged HP)' }],
    hooks: {
      onBeforeDestroy: ({ state, self, isObliterate }) => {
        if (isObliterate) return { state, preventDestroy: false };
        const found = findBoardInstance(state, self.instanceId);
        if (!found) return { state, preventDestroy: false };
        const linked = resolveLinkedDef(found.instance.card);
        if (!linked) return { state, preventDestroy: false };
        const next = ageOrRevertBoardInstance(
          state,
          found.playerId,
          found.row,
          found.slotIndex,
          found.instance,
          linked,
          makeStandardBoardInstance,
          { reasonLabel: `${self.card.name} (Auto) Revert instead of destroy` }
        );
        return { state: next, preventDestroy: true };
      },
    },
  },
};
