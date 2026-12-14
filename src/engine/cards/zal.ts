import { createSeedDataset } from '../../data/tabs';
import {
  applyLivingOnHandEntry,
  describeUniqueConflict,
  findAllControlledUniqueConflicts,
  findOrExpandOverflowSlot,
  getEffectiveBoardHp,
  hasOutsideFieldPlayDiscardTax,
  isBoardCardInactive,
  isSlotLocked,
  normalizePlayerBoardSlots,
  payOutsideFieldPlayDiscardTax,
  revertCardToOriginalFace,
} from '../board';
import { applyNonHandMpSpend, collectMpCostCandidates, parseMpCostSourceIds } from '../costs';
import { returnBanishedEntryToBoard } from '../damage';
import { nextRandomFloat, shuffleCards } from '../decks';
import {
  grantTemporaryFactionRule,
  hasFactionAccess,
} from '../factionAccess';
import {
  NON_ZAL_FACTIONS,
  cardHasFaction,
  cardMatchesName,
  cardMatchesNameSubstring,
  computeCardAverageCost,
  doesCardIgnoreSlotLimit,
  doesCardMatchPayFilter,
  doesInstanceIgnoreSlotLimit,
  getEffectivePlayCost,
  getRowSlotCapacity,
  instHasFaction,
  isCardUnique,
  isMinionCard,
  isSpellCard,
} from '../factions';
import {
  absorbTargetOntoHost,
  getAbsorbableUnitCountForInstance,
  notifyBoardCardPlayed,
} from '../geneHunters';
import { spendAvailableMachinePower } from '../machines';
import { buryCard } from '../reanimators';
import {
  ZAL_GENERATOR_SPELL_CARD_ID,
  applySubjugateLock,
  clearSuppressedFactionTiersBySource,
  getDeclaredFactionCount,
  getOpponentActivatableFactionRules,
  getOpponentPassiveOrAutoFactionTiers,
  moveBoardCardToEmptySlot,
  recomputeChimeraRuleSuppression,
  removeBoardCardForNonDestroyLeave,
  suppressFactionTierForBothPlayers,
} from '../zal';
import type {
  BoardRow,
  CardDefinition,
  CardScriptDefinition,
  CustomOpHandler,
  EffectContext,
  EngineOpsApi,
  FactionRuleActionId,
  MatchState,
  NonZalFactionId,
  PlayerId,
  PromptCandidate,
} from '../types';

function chooseDiscardIndicesAndRun(
  state: MatchState,
  count: number,
  title: string,
  description: string,
  handlerId: string,
  sourceInstanceId: string | null,
  context: Parameters<CustomOpHandler['run']>[0]['context'],
  payload?: Record<string, unknown>
): MatchState {
  const p = state.players[context.actor];
  if (p.hand.length < count) return state;
  const cands: PromptCandidate[] = p.hand.map((c, index) => ({
    id: `hand:${context.actor}:${index}`,
    label: c.isMpCard ? `MP (${c.name})` : c.name,
    sublabel: 'Discard',
    ref: { kind: 'HAND_INDEX', owner: context.actor, index },
  }));
  return {
    ...state,
    pendingPrompt: {
      kind: 'CHOOSE_COST_CARDS',
      player: context.actor,
      title,
      description,
      minTargets: count,
      maxTargets: count,
      candidates: cands,
      continuation: {
        kind: 'FACTION_CUSTOM',
        handlerId,
        sourceInstanceId,
        payload,
        context,
      },
    },
  };
}

function performDiscardFromCandidates(
  state: MatchState,
  actor: PlayerId,
  selectedIds: string[],
  candidates: PromptCandidate[],
  api: Parameters<CustomOpHandler['run']>[0]['api']
): MatchState {
  const indices: number[] = [];
  for (const id of selectedIds) {
    const c = candidates.find((cand) => cand.id === id);
    if (c && c.ref.kind === 'HAND_INDEX' && c.ref.owner === actor) {
      indices.push(c.ref.index);
    }
  }
  indices.sort((a, b) => b - a);
  const p = state.players[actor];
  const discarded = indices.map((i) => p.hand[i]).filter(Boolean);
  const removeSet = new Set(indices);
  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [actor]: { ...p, hand: p.hand.filter((_, i) => !removeSet.has(i)) },
    },
  };
  for (const dc of discarded) {
    next = api.sendCardToDiscard(next, actor, dc, { fromHand: true });
  }
  return next;
}

function findOpenSlotForCard(
  state: MatchState,
  owner: PlayerId,
  card: CardDefinition
): { row: BoardRow; slotIndex: number } | null {
  const p = state.players[owner];
  const allowedRows: BoardRow[] =
    card.region === 'Front' || card.region === 'Future'
      ? ['front']
      : card.region === 'Back' || card.region === 'Past'
        ? ['back']
        : ['front', 'back'];
  for (const row of allowedRows) {
    if (doesCardIgnoreSlotLimit(card, row)) {
      const { slotIndex } = findOrExpandOverflowSlot(state, owner, row);
      return { row, slotIndex };
    }
    const slots = row === 'front' ? p.frontSlots : p.backSlots;
    const cap = getRowSlotCapacity(state, p, row);
    const nonIgnoredOccupied = slots.filter(
      (s) => s !== null && !doesInstanceIgnoreSlotLimit(s, row)
    ).length;
    if (nonIgnoredOccupied >= cap) continue;
    for (let i = 0; i < cap; i++) {
      if ((slots[i] ?? null) === null && !isSlotLocked(state, owner, row, i)) {
        return { row, slotIndex: i };
      }
    }
  }
  return null;
}

let cachedZalSeedCatalog: Map<string, CardDefinition> | null = null;

function getZalCardCatalog(
  cardCatalog?: Map<string, CardDefinition>
): Map<string, CardDefinition> {
  if (cardCatalog && cardCatalog.size > 0) return cardCatalog;
  if (!cachedZalSeedCatalog) {
    const ds = createSeedDataset();
    cachedZalSeedCatalog = new Map(ds.cards.map((c) => [c.id, c]));
  }
  return cachedZalSeedCatalog;
}

function resolveDualChroniteFaces(
  card: CardDefinition,
  handOwner: PlayerId,
  cardCatalog?: Map<string, CardDefinition>
): { pastCard: CardDefinition; futureCard: CardDefinition } | null {
  if (!cardHasFaction(card, 'Chronites') || !card.linkedCardId) return null;
  const linked = getZalCardCatalog(cardCatalog).get(card.linkedCardId);
  if (!linked) return null;
  const trueOwner = card.originalOwner ?? handOwner;
  const toHandFace = (def: CardDefinition): CardDefinition => ({
    ...def,
    isMpCard: false,
    originalOwner: trueOwner,
    revealedInHand: Boolean(card.revealedInHand),
  });
  if (card.region === 'Past' || linked.region === 'Future') {
    return {
      pastCard: toHandFace(card),
      futureCard: toHandFace(linked),
    };
  }
  if (card.region === 'Future' || linked.region === 'Past') {
    return {
      pastCard: toHandFace(linked),
      futureCard: toHandFace(card),
    };
  }
  return null;
}

interface ZalMerchantControlledAbsorbUnit {
  instanceId: string;
  units: number;
  boardOwner: PlayerId;
  row: BoardRow;
  slotIndex: number;
  name: string;
}

type ZalMerchantFaceInspection =
  | {
      ok: false;
      failureMessage: string;
    }
  | {
      ok: true;
      slot: { row: BoardRow; slotIndex: number };
      effCost: ReturnType<typeof getEffectivePlayCost>;
      reducedAvg: number;
      needMat: number;
      needPow: number;
      needCheers: number;
      needBoos: number;
      needEither: number;
      mpHandIndices: number[];
      mpPoolCount: number;
      mpReserveSpend: Map<string, number>;
      setAsideUsed: number;
      cnFromPool: number;
      needAbsorb: number;
      controlledUnits: ZalMerchantControlledAbsorbUnit[];
      handDiscardCount: number;
      needBury: number;
      totalHandCostCount: number;
      availableCostHandIndices: number[];
    };

function inspectZalMerchantFacePlay(
  state: MatchState,
  handOwner: PlayerId,
  handIndex: number,
  chosen: CardDefinition,
  context: EffectContext
): ZalMerchantFaceInspection {
  const ownerP = state.players[handOwner];
  const slot = findOpenSlotForCard(state, handOwner, chosen);
  if (!slot) {
    return {
      ok: false,
      failureMessage: `${context.sourceCard.name}: revealed ${chosen.name}, but ${ownerP.name} has no open legal slot.`,
    };
  }

  const actorP = state.players[context.actor];
  const effCost = getEffectivePlayCost(state, actorP, chosen);
  const avgReduction = effCost.costReductionBlocked ? 0 : 1;
  const reducedAvg = Math.max(
    0,
    computeCardAverageCost(chosen, getDeclaredFactionCount(actorP)) - avgReduction
  );
  const needLv =
    effCost.kingdomLv !== null ? Math.max(0, effCost.kingdomLv - avgReduction) : null;
  const needMat =
    effCost.machineMaterial > 0 ? Math.max(0, effCost.machineMaterial - avgReduction) : 0;
  const needPow =
    effCost.machinePower > 0 ? Math.max(0, effCost.machinePower - avgReduction) : 0;
  const needCheers =
    effCost.arenaCheers > 0 ? Math.max(0, effCost.arenaCheers - avgReduction) : 0;
  const needBoos =
    effCost.arenaBoos > 0 ? Math.max(0, effCost.arenaBoos - avgReduction) : 0;
  const needEither =
    effCost.arenaEitherCheerOrBoo > 0
      ? Math.max(0, effCost.arenaEitherCheerOrBoo - avgReduction)
      : 0;
  const needMp =
    effCost.sorcererMp > 0 ? Math.max(0, effCost.sorcererMp - avgReduction) : 0;
  const needObl =
    effCost.sorcererObliterate > 0
      ? Math.max(0, effCost.sorcererObliterate - avgReduction)
      : 0;
  const needCn =
    effCost.chroniteCn > 0 ? Math.max(0, effCost.chroniteCn - avgReduction) : 0;
  const needBury =
    effCost.reanimatorBury > 0 ? Math.max(0, effCost.reanimatorBury - avgReduction) : 0;
  const needAbsorb =
    effCost.geneAbsorb > 0 ? Math.max(0, effCost.geneAbsorb - avgReduction) : 0;
  const needTax =
    effCost.zalTax !== null ? Math.max(0, effCost.zalTax - avgReduction) : 0;
  const needExtraDiscard = effCost.extraDiscard;

  const storedPow = [...actorP.frontSlots, ...actorP.backSlots].reduce(
    (sum, s) => sum + (s ? Math.max(0, s.customCounters?.storedPower ?? 0) : 0),
    0
  );
  const totalPow = actorP.resources.machinePower + storedPow;
  const canPayEither =
    needEither === 0 ||
    actorP.resources.arenaCheers >= needEither ||
    actorP.resources.arenaBoos >= needEither;

  if (
    actorP.resources.machineMaterial < needMat ||
    totalPow < needPow ||
    (needLv !== null && actorP.resources.kingdomLv < needLv) ||
    actorP.resources.arenaCheers < needCheers ||
    actorP.resources.arenaBoos < needBoos ||
    !canPayEither
  ) {
    return {
      ok: false,
      failureMessage: `${context.sourceCard.name}: revealed ${chosen.name} (avg cost reduced to ${reducedAvg}), but ${actorP.name} cannot pay remaining cost.`,
    };
  }

  let mpHandIndices: number[] = [];
  let mpPoolCount = 0;
  let mpReserveSpend = new Map<string, number>();
  if (needMp > 0) {
    const excludePlayed =
      handOwner === context.actor ? new Set<number>([handIndex]) : undefined;
    const mpCandidates = collectMpCostCandidates(actorP, excludePlayed);
    if (mpCandidates.length < needMp) {
      return {
        ok: false,
        failureMessage: `${context.sourceCard.name}: revealed ${chosen.name} (avg cost reduced to ${reducedAvg}), but ${actorP.name} lacks ${needMp} MP.`,
      };
    }
    const sortedMp = [...mpCandidates].sort((a, b) => {
      const rank = (id: string) => (id.startsWith('mp-hand:') ? 1 : 0);
      return rank(a.id) - rank(b.id);
    });
    const parsedMp = parseMpCostSourceIds(
      sortedMp.slice(0, needMp).map((c) => c.id),
      mpCandidates
    );
    if (!parsedMp.valid) {
      return {
        ok: false,
        failureMessage: `${context.sourceCard.name}: revealed ${chosen.name}, but ${actorP.name} cannot pay remaining MP cost.`,
      };
    }
    mpHandIndices = parsedMp.handIndices;
    mpPoolCount = parsedMp.poolCount;
    mpReserveSpend = parsedMp.reserveSpend;
  }

  let setAsideUsed = 0;
  let cnFromPool = 0;
  let cnUnpaid = 0;
  if (needCn > 0) {
    setAsideUsed = Math.min(actorP.chroniteSetAsideCards.length, needCn);
    const remCn = needCn - setAsideUsed;
    cnFromPool = Math.min(actorP.resources.chroniteCn, remCn);
    cnUnpaid = remCn - cnFromPool;
  }

  const controlledUnits: ZalMerchantControlledAbsorbUnit[] = [];
  if (needAbsorb > 0) {
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const bp = state.players[pid];
      for (const b of [...bp.frontSlots, ...bp.backSlots]) {
        if (!b || b.controller !== context.actor || isBoardCardInactive(b)) continue;
        if (isSlotLocked(state, pid, b.row, b.slotIndex)) continue;
        controlledUnits.push({
          instanceId: b.instanceId,
          units: getAbsorbableUnitCountForInstance(b),
          boardOwner: pid,
          row: b.row,
          slotIndex: b.slotIndex,
          name: b.card.name,
        });
      }
    }
    controlledUnits.sort((a, b) =>
      a.instanceId === context.sourceInstanceId
        ? 1
        : b.instanceId === context.sourceInstanceId
          ? -1
          : 0
    );
    const totalUnits = controlledUnits.reduce((acc, u) => acc + u.units, 0);
    if (totalUnits < needAbsorb) {
      return {
        ok: false,
        failureMessage: `${context.sourceCard.name}: revealed ${chosen.name}, but ${actorP.name} lacks ${needAbsorb} Absorb unit(s).`,
      };
    }
  }

  const handDiscardCount = cnUnpaid + needTax + needExtraDiscard;
  const totalHandCostCount = handDiscardCount + needBury + needObl;
  const reservedHandSet = new Set<number>(mpHandIndices);
  if (handOwner === context.actor) reservedHandSet.add(handIndex);
  const availableCostHandIndices = actorP.hand
    .map((_, idx) => idx)
    .filter((idx) => !reservedHandSet.has(idx));
  if (availableCostHandIndices.length < totalHandCostCount) {
    return {
      ok: false,
      failureMessage: `${context.sourceCard.name}: revealed ${chosen.name}, but ${actorP.name} lacks hand cards for remaining cost.`,
    };
  }

  return {
    ok: true,
    slot,
    effCost,
    reducedAvg,
    needMat,
    needPow,
    needCheers,
    needBoos,
    needEither,
    mpHandIndices,
    mpPoolCount,
    mpReserveSpend,
    setAsideUsed,
    cnFromPool,
    needAbsorb,
    controlledUnits,
    handDiscardCount,
    needBury,
    totalHandCostCount,
    availableCostHandIndices,
  };
}

function executeZalMerchantPlay(
  state: MatchState,
  handOwner: PlayerId,
  handIndex: number,
  chosenAbsorbIds: string[] | null,
  context: EffectContext,
  api: EngineOpsApi,
  chosenCardOverride?: CardDefinition
): MatchState {
  const ownerP = state.players[handOwner];
  if (handIndex < 0 || handIndex >= ownerP.hand.length) return state;
  const rawHandCard = ownerP.hand[handIndex];
  const chosen: CardDefinition = chosenCardOverride
    ? {
        ...chosenCardOverride,
        originalOwner:
          chosenCardOverride.originalOwner ?? rawHandCard.originalOwner ?? handOwner,
      }
    : rawHandCard;

  const inspected = inspectZalMerchantFacePlay(state, handOwner, handIndex, chosen, context);
  if (!inspected.ok) {
    return api.pushEvent(state, context.actor, 'EFFECT', inspected.failureMessage);
  }

  let next = state;
  const actorP = next.players[context.actor];
  const {
    slot,
    effCost,
    needMat,
    needPow,
    needCheers,
    needBoos,
    needEither,
    mpHandIndices,
    mpPoolCount,
    mpReserveSpend,
    setAsideUsed,
    cnFromPool,
    needAbsorb,
    controlledUnits,
    handDiscardCount,
    needBury,
    totalHandCostCount,
    availableCostHandIndices,
  } = inspected;

  // Prompt controller to choose which board cards to Absorb when > X eligible controlled cards exist
  const absorbPool: string[] = [];
  if (needAbsorb > 0) {
    if (chosenAbsorbIds === null && controlledUnits.length > needAbsorb) {
      const absorbCands: PromptCandidate[] = controlledUnits.map((u) => ({
        id: `board:${u.instanceId}`,
        label: `${u.name} (${u.boardOwner} ${u.row === 'front' ? 'Front' : 'Back'} #${u.slotIndex + 1})`,
        sublabel: u.units > 1 ? `Provides ${u.units} Absorb units` : 'Provides 1 Absorb unit',
        ref: { kind: 'BOARD_CARD', instanceId: u.instanceId },
      }));
      const minPick = controlledUnits.some((u) => u.units > 1) ? 1 : needAbsorb;
      return api.promptZoneSelection(
        next,
        {
          op: 'FACTION_CUSTOM',
          handlerId: 'ZL005_MERCHANT_ABSORB_PICK',
          payload: {
            handOwner,
            handIndex,
            needAbsorb,
            chosenSide:
              chosen.region === 'Future'
                ? 'FUTURE'
                : chosen.region === 'Past'
                  ? 'PAST'
                  : undefined,
          },
        },
        [],
        context,
        absorbCands,
        'no controlled cards available to Absorb.',
        {
          minTargets: minPick,
          maxTargets: needAbsorb,
          title: `${context.sourceCard.name} — Choose ${needAbsorb} Card(s) to Absorb`,
          description: `Choose ${minPick === needAbsorb ? needAbsorb : `up to ${needAbsorb}`} controlled board card(s) to Absorb for ${chosen.name}.`,
        }
      ).state;
    }

    const chosenSet = chosenAbsorbIds ? new Set(chosenAbsorbIds) : null;
    const orderedUnits = chosenSet
      ? [
          ...controlledUnits.filter((u) => chosenSet.has(u.instanceId)),
          ...controlledUnits.filter((u) => !chosenSet.has(u.instanceId)),
        ]
      : controlledUnits;
    let accUnits = 0;
    for (const u of orderedUnits) {
      if (accUnits >= needAbsorb) break;
      absorbPool.push(u.instanceId);
      accUnits += u.units;
    }
  }

  const discardIndices = availableCostHandIndices.slice(0, handDiscardCount);
  const buryIndices = availableCostHandIndices.slice(
    handDiscardCount,
    handDiscardCount + needBury
  );
  const oblIndices = availableCostHandIndices.slice(
    handDiscardCount + needBury,
    totalHandCostCount
  );

  let reqArenaC = needCheers;
  let reqArenaB = needBoos;
  if (needEither > 0) {
    if (
      actorP.resources.arenaCheers >= needEither &&
      actorP.resources.arenaCheers >= actorP.resources.arenaBoos
    ) {
      reqArenaC += needEither;
    } else {
      reqArenaB += needEither;
    }
  }

  const freshActor = next.players[context.actor];
  const discardCards = discardIndices.map((i) => freshActor.hand[i]);
  const buryCards = buryIndices.map((i) => freshActor.hand[i]);
  const oblCards = oblIndices.map((i) => ({ ...freshActor.hand[i], isMpCard: false }));
  const mpHandCards = mpHandIndices.map((i) => freshActor.hand[i]);

  const allSpentIndices = new Set<number>([
    ...discardIndices,
    ...buryIndices,
    ...oblIndices,
    ...mpHandIndices,
    ...(handOwner === context.actor ? [handIndex] : []),
  ]);
  const actorHandAfter = freshActor.hand.filter((_, i) => !allSpentIndices.has(i));
  const usedSetAside =
    setAsideUsed > 0 ? freshActor.chroniteSetAsideCards.slice(0, setAsideUsed) : [];
  const remSetAside =
    setAsideUsed > 0
      ? freshActor.chroniteSetAsideCards.slice(setAsideUsed)
      : freshActor.chroniteSetAsideCards;

  const consumedActivePay =
    !effCost.costReductionBlocked &&
    freshActor.activePayDiscount !== null &&
    doesCardMatchPayFilter(chosen, freshActor.activePayDiscount.filter);
  const consumedPendingCostRed =
    !effCost.costReductionBlocked &&
    freshActor.pendingCostReduction !== null &&
    freshActor.pendingCostReduction.remainingTurns === undefined &&
    (freshActor.pendingCostReduction.filter === 'ANY' ||
      (freshActor.pendingCostReduction.filter === 'CHRONITES' &&
        cardHasFaction(chosen, 'Chronites')) ||
      (freshActor.pendingCostReduction.filter === 'NON_CHRONITES' &&
        !cardHasFaction(chosen, 'Chronites')));

  next = {
    ...next,
    players: {
      ...next.players,
      [context.actor]: {
        ...freshActor,
        hand: actorHandAfter,
        oblivion: [...oblCards.reverse(), ...freshActor.oblivion],
        chroniteSetAsideCards: remSetAside,
        removedFromGame: [...freshActor.removedFromGame, ...usedSetAside],
        activePayDiscount: consumedActivePay ? null : freshActor.activePayDiscount,
        pendingCostReduction: consumedPendingCostRed
          ? null
          : freshActor.pendingCostReduction,
        resources: {
          ...freshActor.resources,
          machineMaterial: Math.max(0, freshActor.resources.machineMaterial - needMat),
          arenaCheers: Math.max(0, freshActor.resources.arenaCheers - reqArenaC),
          arenaBoos: Math.max(0, freshActor.resources.arenaBoos - reqArenaB),
          chroniteCn: Math.max(0, freshActor.resources.chroniteCn - cnFromPool),
        },
      },
    },
  };

  if (needPow > 0) {
    next = spendAvailableMachinePower(next, context.actor, needPow).state;
  }
  for (const dc of discardCards) {
    next = api.sendCardToDiscard(next, context.actor, dc, { fromHand: true });
  }
  for (const bc of buryCards) {
    next = buryCard(next, context.actor, bc, 'HAND', api);
  }
  for (const mpCard of mpHandCards) {
    next = api.sendCardToDiscard(next, context.actor, mpCard, {
      forceMp: true,
      fromHand: true,
    });
  }
  if (mpPoolCount > 0 || mpReserveSpend.size > 0) {
    next = applyNonHandMpSpend(next, context.actor, mpPoolCount, mpReserveSpend, api).state;
  }

  // Remove chosen from handOwner's hand (if not actor) and play onto handOwner's field without (Play) effects
  const freshOwner = next.players[handOwner];
  const remHand =
    handOwner === context.actor
      ? freshOwner.hand
      : freshOwner.hand.filter((_, i) => i !== handIndex);

  const uniqueConflicts = isCardUnique(chosen)
    ? findAllControlledUniqueConflicts(next, handOwner, chosen)
    : [];
  if (uniqueConflicts.length > 0) {
    next = {
      ...next,
      players: {
        ...next.players,
        [handOwner]: { ...freshOwner, hand: remHand },
      },
    };
    const lockedConflict = uniqueConflicts.find((c) =>
      isSlotLocked(next, c.playerId, c.row, c.slotIndex)
    );
    if (lockedConflict) {
      next = api.sendCardToDiscard(next, handOwner, {
        ...chosen,
        originalOwner: chosen.originalOwner ?? handOwner,
        destroyedBeforeDiscard: true,
      }, { fromHand: true });
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: Unique conflict destroyed incoming ${chosen.name} because existing ${lockedConflict.instance.card.name} is in a locked slot.`
      );
    }
    const playSlot = findOpenSlotForCard(next, handOwner, chosen) ?? slot;
    const copy = describeUniqueConflict(chosen, uniqueConflicts, 'play');
    const baseDirectOp = {
      op: 'UNIQUE_RESOLVE_DIRECT' as const,
      existingInstanceId: uniqueConflicts[0].instance.instanceId,
      existingInstanceIds: uniqueConflicts.map((c) => c.instance.instanceId),
      placementKind: 'FREE_PLAY' as const,
      owner: handOwner,
      trueOwner: chosen.originalOwner ?? handOwner,
      actor: context.actor,
      card: chosen,
      destRow: playSlot.row,
      exhausted: isMinionCard(chosen),
      skipPlayEffects: true,
      absorbSourceInstanceIds: absorbPool,
      reason: context.sourceCard.name,
    };
    return {
      ...next,
      pendingPrompt: {
        kind: 'CHOOSE_OPTION',
        player: handOwner,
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
        context,
      },
    };
  }

  const playSlot =
    findOpenSlotForCard(next, handOwner, chosen) ?? slot;
  const exhausted = isMinionCard(chosen);
  const inst = api.makeBoardInstance(
    `inst-${next.nextInstanceSeq}`,
    chosen,
    handOwner,
    playSlot.row,
    playSlot.slotIndex,
    exhausted,
    { owner: chosen.originalOwner ?? handOwner, controller: handOwner }
  );
  const nextSlots =
    playSlot.row === 'front' ? [...freshOwner.frontSlots] : [...freshOwner.backSlots];
  while (nextSlots.length <= playSlot.slotIndex) {
    nextSlots.push(null);
  }
  nextSlots[playSlot.slotIndex] = inst;
  next = {
    ...next,
    nextInstanceSeq: next.nextInstanceSeq + 1,
    cardsPlayedThisTurn: (next.cardsPlayedThisTurn ?? 0) + 1,
    players: {
      ...next.players,
      [handOwner]: {
        ...freshOwner,
        hand: remHand,
        frontSlots: playSlot.row === 'front' ? nextSlots : freshOwner.frontSlots,
        backSlots: playSlot.row === 'back' ? nextSlots : freshOwner.backSlots,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, handOwner);
  for (const absId of absorbPool) {
    next = absorbTargetOntoHost(
      next,
      absId,
      inst.instanceId,
      { reason: `${context.sourceCard.name} Absorb cost` },
      api
    ).state;
  }
  next = api.pushEvent(
    next,
    context.actor,
    'RESOLVE',
    `${context.sourceCard.name}: ${freshOwner.name} played ${chosen.name} without (Play) effects into ${playSlot.row} #${playSlot.slotIndex + 1}!`
  );
  return notifyBoardCardPlayed(next, handOwner, inst, api);
}

function computeDistinctFieldFactionMatchCount(
  state: MatchState,
  controller: PlayerId
): number {
  const controlledActive = [
    ...state.players.P1.frontSlots,
    ...state.players.P1.backSlots,
    ...state.players.P2.frontSlots,
    ...state.players.P2.backSlots,
  ].filter(
    (b): b is NonNullable<typeof b> =>
      b !== null && b.controller === controller && !isBoardCardInactive(b)
  );
  const adj: NonZalFactionId[][] = controlledActive.map((inst) =>
    NON_ZAL_FACTIONS.filter((f) => instHasFaction(inst, f))
  );
  const matchForFaction = new Map<NonZalFactionId, number>();
  const tryMatch = (instIdx: number, visited: Set<NonZalFactionId>): boolean => {
    for (const fac of adj[instIdx]) {
      if (visited.has(fac)) continue;
      visited.add(fac);
      const existing = matchForFaction.get(fac);
      if (existing === undefined || tryMatch(existing, visited)) {
        matchForFaction.set(fac, instIdx);
        return true;
      }
    }
    return false;
  };
  let matched = 0;
  for (let i = 0; i < controlledActive.length; i++) {
    if (tryMatch(i, new Set())) {
      matched += 1;
    }
  }
  return matched;
}

function isManipulateRuleBlockedConsecutiveTurn(
  state: MatchState,
  sourceInstanceId: string | null | undefined,
  ruleKey: string,
  api: EngineOpsApi
): boolean {
  if (!sourceInstanceId) return false;
  const found = api.findBoardInstance(state, sourceInstanceId);
  if (!found) return false;
  const lastKey = found.instance.customStringFlags?.manipulateLastRuleKey;
  if (!lastKey || lastKey !== ruleKey) return false;
  const remEnds = found.instance.customCounters?.manipulateLockEndsRemaining;
  const lastTurn = found.instance.customCounters?.manipulateLastTurn;
  if (remEnds === 0) return true;
  if (
    remEnds === 1 &&
    lastTurn !== undefined &&
    (state.turnNumber === lastTurn + 1 || state.turnNumber === lastTurn + 2)
  ) {
    return true;
  }
  return false;
}

function recordManipulateSelectedRule(
  state: MatchState,
  sourceInstanceId: string | null | undefined,
  ruleKey: string,
  api: EngineOpsApi
): MatchState {
  if (!sourceInstanceId || !api.findBoardInstance(state, sourceInstanceId)) return state;
  return api.updateBoardInstance(state, sourceInstanceId, (inst) => ({
    ...inst,
    customStringFlags: {
      ...inst.customStringFlags,
      manipulateLastRuleKey: ruleKey,
    },
    customCounters: {
      ...inst.customCounters,
      manipulateLastTurn: state.turnNumber,
      manipulateLockEndsRemaining: 1,
    },
  }));
}

export const ZAL_CUSTOM_OPS: Record<string, CustomOpHandler> = {
  ZL001_COPY_ALLY: {
    run: ({ state, op, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'OWN_OTHER_BOARD_CARD', context, {
        bypassProtection: true,
      });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no other card on your field for Mirror to copy.',
        {
          title: `${context.sourceCard.name} — Copy Own Field Card Effect`,
          description: 'Choose another card on your field whose card effects Mirror gains.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD' || !context.sourceInstanceId) return state;
      const tgt = api.findBoardInstance(state, ref.instanceId);
      if (!tgt) return state;
      const next = api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        copiedEffectCard: { ...tgt.instance.card },
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} gained ${tgt.instance.card.name}'s card effects.`
      );
    },
  },

  ZL002_PLAY_CHIMERA: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      let next = api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        card: {
          ...inst.card,
          l0Override: true,
          allFactionsL0Permanent: true,
        },
        customFlags: { ...inst.customFlags, allFactionsL0: true },
      }));
      const matchedFactions = computeDistinctFieldFactionMatchCount(next, context.actor);
      const x = Math.min(4, Math.max(1, matchedFactions));
      next = api.updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentAtk: x,
        currentHp: x,
        maxHp: x,
        currentDur: x,
        customCounters: {
          ...inst.customCounters,
          forcedSpdOverride: x,
        },
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} permanently became an L0 card for all factions and set all stats (ATK/HP/SPD/DUR) to ${x}!`
      );
    },
  },

  ZL003_HAND_REVEAL: {
    run: ({ state, context, api }) => {
      const actorId = context.actor;
      const actorP = state.players[actorId];
      if (!Object.values(actorP.loyalty).every((v) => v <= 1)) {
        return state;
      }
      let restoredCount = 0;
      const restoreOwnedL1Void = (
        c: CardDefinition,
        zoneOwner: PlayerId,
        inActorHand: boolean
      ): CardDefinition => {
        const cardOwner = c.originalOwner ?? zoneOwner;
        if (cardOwner !== actorId || c.faceState !== 'VOID') return c;
        const orig = c.originalFace;
        if (!orig || orig.faction === 'Zal' || (orig.loyaltyLevel ?? 0) > 1) return c;
        restoredCount += 1;
        const baseRestored: CardDefinition = {
          ...revertCardToOriginalFace(c, { restoreVoid: true }),
          originalOwner: actorId,
          l0Override: true,
        };
        return inActorHand ? applyLivingOnHandEntry(baseRestored, actorP) : baseRestored;
      };

      const oppId = api.otherPlayer(actorId);
      const oppP = state.players[oppId];
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [actorId]: {
            ...actorP,
            usedOncePerGameAbilityIds: {
              ...actorP.usedOncePerGameAbilityIds,
              'zl003-hand-purity': true,
            },
            hand: actorP.hand.map((c) => restoreOwnedL1Void(c, actorId, true)),
            deck: actorP.deck.map((c) => restoreOwnedL1Void(c, actorId, false)),
            discard: actorP.discard.map((c) => restoreOwnedL1Void(c, actorId, false)),
            oblivion: actorP.oblivion.map((c) => restoreOwnedL1Void(c, actorId, false)),
          },
          [oppId]: {
            ...oppP,
            hand: oppP.hand.map((c) => restoreOwnedL1Void(c, oppId, false)),
            deck: oppP.deck.map((c) => restoreOwnedL1Void(c, oppId, false)),
            discard: oppP.discard.map((c) => restoreOwnedL1Void(c, oppId, false)),
            oblivion: oppP.oblivion.map((c) => restoreOwnedL1Void(c, oppId, false)),
          },
        },
      };
      return api.pushEvent(
        next,
        actorId,
        'EFFECT',
        `${context.sourceCard.name} (Hand): revealed to restore ${restoredCount} L0/L1 Void Card(s) as L0 for the rest of the game!`
      );
    },
  },

  ZL003_PLAY_PURITY: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      return api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, grantsPurityTokenPlay: true },
      }));
    },
  },

  ZL004_GUARD_PLAY: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const opp = state.players[api.otherPlayer(context.actor)];
      const bonus = getDeclaredFactionCount(opp);
      if (bonus <= 0) return state;
      const next = api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentHp: (inst.currentHp ?? 0) + bonus,
        maxHp: (inst.maxHp ?? 0) + bonus,
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} (Play): gained +${bonus} HP (${bonus} opponent declared factions).`
      );
    },
  },

  ZL005_MERCHANT_USE: {
    run: ({ state, op, remainingOps, context, cardCatalog, api }) => {
      const cands: PromptCandidate[] = [];
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const p = state.players[pid];
        const isHiddenOppHand = pid !== context.actor;
        p.hand.forEach((c, index) => {
          if (c.isMpCard || c.faceState === 'VOID') return;
          const visible = !isHiddenOppHand || Boolean(c.revealedInHand);
          const dual = visible ? resolveDualChroniteFaces(c, pid, cardCatalog) : null;
          cands.push({
            id: `hand:${pid}:${index}`,
            label: visible
              ? `${dual ? dual.pastCard.name : c.name} (${p.name})`
              : `Hidden Card #${index + 1} (${p.name})`,
            sublabel: visible
              ? dual
                ? `Past: ${dual.pastCard.name} (${dual.pastCard.type} · Cost ${dual.pastCard.cost || '0'}) // Future: ${dual.futureCard.name} (${dual.futureCard.type} · Cost ${dual.futureCard.cost || '0'})`
                : `${c.type} · Cost ${c.cost || '0'}`
              : `${p.name} Hand`,
            ref: { kind: 'HAND_INDEX', owner: pid, index },
          });
        });
      }
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no non-MP, non-Void card in either hand.',
        {
          title: `${context.sourceCard.name} — Reveal & Play Card`,
          description: 'Choose a card in a hand to reveal and play onto its owner field at -1 avg cost.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, cardCatalog, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'HAND_INDEX') return state;
      const handOwner = ref.owner;
      const ownerP = state.players[handOwner];
      if (ref.index < 0 || ref.index >= ownerP.hand.length) return state;
      const rawCard = ownerP.hand[ref.index];
      const dual = resolveDualChroniteFaces(rawCard, handOwner, cardCatalog);
      // Reveal it in hand (outside the field, Chronites cards sit on their default Past face with both sides public)
      const revealedHandCard: CardDefinition = dual
        ? { ...dual.pastCard, revealedInHand: true }
        : { ...rawCard, revealedInHand: true };
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [handOwner]: {
            ...ownerP,
            hand: ownerP.hand.map((c, i) => (i === ref.index ? revealedHandCard : c)),
          },
        },
      };

      if (!dual) {
        return executeZalMerchantPlay(next, handOwner, ref.index, null, context, api);
      }

      const pastFace: CardDefinition = { ...dual.pastCard, revealedInHand: true };
      const futureFace: CardDefinition = { ...dual.futureCard, revealedInHand: true };
      const ownerHasChronitesL2 = hasFactionAccess(
        next.players[handOwner],
        'Chronites',
        2,
        undefined,
        next
      );

      if (!ownerHasChronitesL2) {
        return executeZalMerchantPlay(next, handOwner, ref.index, null, context, api, pastFace);
      }

      const pastInspect = inspectZalMerchantFacePlay(next, handOwner, ref.index, pastFace, context);
      const futureInspect = inspectZalMerchantFacePlay(
        next,
        handOwner,
        ref.index,
        futureFace,
        context
      );

      if (pastInspect.ok && futureInspect.ok) {
        return {
          ...next,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: context.actor,
            title: `${context.sourceCard.name} — Choose Chronites Side to Play`,
            description: `${next.players[handOwner].name} has Chronites [L2]+ access. Revealed ${pastFace.name} // ${futureFace.name} — choose which side ${next.players[handOwner].name} plays without (Play) effects.`,
            options: [
              {
                label: `Play Past side: ${pastFace.name} (Back · Cost ${pastFace.cost || '0'})`,
                ops: [
                  {
                    op: 'FACTION_CUSTOM',
                    handlerId: 'ZL005_MERCHANT_CHOOSE_FACE',
                    payload: {
                      handOwner,
                      handIndex: ref.index,
                      chosenSide: 'PAST',
                    },
                  },
                ],
              },
              {
                label: `Play Future side: ${futureFace.name} (Front · Cost ${futureFace.cost || '0'})`,
                ops: [
                  {
                    op: 'FACTION_CUSTOM',
                    handlerId: 'ZL005_MERCHANT_CHOOSE_FACE',
                    payload: {
                      handOwner,
                      handIndex: ref.index,
                      chosenSide: 'FUTURE',
                    },
                  },
                ],
              },
            ],
            remainingOps: [],
            context,
          },
        };
      }

      if (pastInspect.ok) {
        return executeZalMerchantPlay(next, handOwner, ref.index, null, context, api, pastFace);
      }
      if (futureInspect.ok) {
        return executeZalMerchantPlay(next, handOwner, ref.index, null, context, api, futureFace);
      }

      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: revealed ${pastFace.name} // ${futureFace.name}, but neither side can be played (${pastInspect.failureMessage} / ${futureInspect.failureMessage}).`
      );
    },
  },

  ZL005_MERCHANT_CHOOSE_FACE: {
    run: ({ state, op, context, cardCatalog, api }) => {
      const handOwner = op.payload?.handOwner as PlayerId | undefined;
      const handIndex = Number(op.payload?.handIndex ?? -1);
      const chosenSide = op.payload?.chosenSide as 'PAST' | 'FUTURE' | undefined;
      if (!handOwner || handIndex < 0) return state;
      const ownerP = state.players[handOwner];
      if (handIndex >= ownerP.hand.length) return state;
      const rawCard = ownerP.hand[handIndex];
      const dual = resolveDualChroniteFaces(rawCard, handOwner, cardCatalog);
      const faceOverride =
        dual && chosenSide === 'FUTURE'
          ? { ...dual.futureCard, revealedInHand: true }
          : dual && chosenSide === 'PAST'
            ? { ...dual.pastCard, revealedInHand: true }
            : undefined;
      return executeZalMerchantPlay(
        state,
        handOwner,
        handIndex,
        null,
        context,
        api,
        faceOverride
      );
    },
  },

  ZL005_MERCHANT_ABSORB_PICK: {
    run: ({ state }) => state,
    applyTargets: ({ state, op, refs, context, cardCatalog, api }) => {
      const handOwner = op.payload?.handOwner as PlayerId | undefined;
      const handIndex = Number(op.payload?.handIndex ?? -1);
      const chosenSide = op.payload?.chosenSide as 'PAST' | 'FUTURE' | undefined;
      if (!handOwner || handIndex < 0) return state;
      const ownerP = state.players[handOwner];
      if (handIndex >= ownerP.hand.length) return state;
      const rawCard = ownerP.hand[handIndex];
      const dual = resolveDualChroniteFaces(rawCard, handOwner, cardCatalog);
      const faceOverride =
        dual && chosenSide === 'FUTURE'
          ? { ...dual.futureCard, revealedInHand: true }
          : dual && chosenSide === 'PAST'
            ? { ...dual.pastCard, revealedInHand: true }
            : undefined;
      const chosenIds = refs
        .filter((r): r is { kind: 'BOARD_CARD'; instanceId: string } => r.kind === 'BOARD_CARD')
        .map((r) => r.instanceId);
      return executeZalMerchantPlay(
        state,
        handOwner,
        handIndex,
        chosenIds,
        context,
        api,
        faceOverride
      );
    },
  },

  ZL006_GUIDE_SEARCH: {
    run: ({ state, op, remainingOps, context, api }) => {
      const p = state.players[context.actor];
      const cands: PromptCandidate[] = [];
      p.deck.forEach((c, index) => {
        if (isMinionCard(c) && cardMatchesNameSubstring(c, 'zal')) {
          cands.push({
            id: `deck:${index}`,
            label: c.name,
            sublabel: `${c.type} · Cost ${c.cost || '0'}`,
            ref: { kind: 'DECK_INDEX', index },
          });
        }
      });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no minion with "Zal" in its name found in deck.'
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DECK_INDEX') return state;
      const p = state.players[context.actor];
      if (ref.index < 0 || ref.index >= p.deck.length) return state;
      const picked = { ...p.deck[ref.index], isMpCard: false };
      const rem = p.deck.filter((_, i) => i !== ref.index);
      const shuf = shuffleCards(rem, state.rngSeed);
      const next: MatchState = {
        ...state,
        rngSeed: shuf.nextSeed,
        players: {
          ...state.players,
          [context.actor]: { ...p, deck: shuf.shuffled, hand: [...p.hand, picked] },
        },
      };
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: searched ${picked.name} to hand.`
      );
    },
  },

  ZL008_BANISH_L0_L1: {
    run: ({ state, op, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'OTHER_BOARD_CARD', context).filter((c) => {
        if (c.ref.kind !== 'BOARD_CARD') return false;
        const f = api.findBoardInstance(state, c.ref.instanceId);
        return Boolean(
          f &&
            f.instance.card.faceState !== 'VOID' &&
            (Boolean(f.instance.card.l0Override) ||
              (f.instance.card.faction !== 'Zal' &&
                f.instance.card.loyaltyLevel !== null &&
                f.instance.card.loyaltyLevel <= 1)) &&
            !isSlotLocked(state, f.playerId, f.row, f.slotIndex)
        );
      });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no L0 or L1 card on the field to banish.'
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD' || !context.sourceInstanceId) return state;
      const res = removeBoardCardForNonDestroyLeave(
        state,
        ref.instanceId,
        `${context.sourceCard.name} banish`,
        api,
        { destroyerInstanceId: context.sourceInstanceId }
      );
      if (!res.removed) return res.state;
      const found = res.removed;
      const rawCard = found.instance.mimicOriginalCard ?? found.instance.card;
      const baseCard: CardDefinition = {
        ...rawCard,
        originalOwner: rawCard.originalOwner ?? found.instance.owner,
      };
      const next = api.updateBoardInstance(res.state, context.sourceInstanceId, (inst) => ({
        ...inst,
        banishedUnder: [
          ...inst.banishedUnder,
          {
            card: baseCard,
            originalOwner: found.playerId,
            originalRow: found.row,
            originalSlotIndex: found.slotIndex,
            returnAtNextEnd: false,
          },
        ],
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: banished ${baseCard.name} until next Start phase.`
      );
    },
  },

  ZL_RETURN_BANISHED_ON_START: {
    run: ({ state, op, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.banishedUnder.length === 0) return state;
      const entries = [...found.instance.banishedUnder];
      let next = api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        banishedUnder: [],
        exhausted: op.payload?.exhaustSelf ? true : inst.exhausted,
      }));
      for (const entry of entries) {
        next = returnBanishedEntryToBoard(next, entry, `${found.instance.card.name} Start`).state;
      }
      return next;
    },
  },

  ZL009_SYMPATHIZER_PLAY: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const declared = Math.min(3, getDeclaredFactionCount(state.players[context.actor]));
      if (declared <= 0) return state;
      const next = api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentAtk: (inst.currentAtk ?? 0) + declared,
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} (Play): gained +${declared} ATK (${declared} declared factions).`
      );
    },
  },

  ZL010_NOBLE_PLAY: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      if (getDeclaredFactionCount(state.players[context.actor]) !== 0) return state;
      const next = api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentAtk: (inst.currentAtk ?? 0) + 3,
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} (Play): 0 declared factions → +3 ATK!`
      );
    },
  },

  ZL011_ERASER_PLAY: {
    run: ({ state, op, remainingOps, context, api }) => {
      const opp = api.otherPlayer(context.actor);
      const cands: PromptCandidate[] = [];
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const p = state.players[pid];
        for (const inst of [...p.frontSlots, ...p.backSlots]) {
          if (!inst || inst.controller !== opp) continue;
          if (isSlotLocked(state, pid, inst.row, inst.slotIndex)) continue;
          if (cardHasFaction(inst.card, 'Zal') && !inst.card.l0Override) continue;
          cands.push({
            id: `board:${inst.instanceId}`,
            label: `${inst.card.name} (${pid} ${inst.row} #${inst.slotIndex + 1})`,
            sublabel: inst.card.faction,
            ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
          });
        }
      }
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no non-Zal card on opponent field.'
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const res = removeBoardCardForNonDestroyLeave(
        state,
        ref.instanceId,
        `${context.sourceCard.name} (Play)`,
        api,
        { destroyerInstanceId: context.sourceInstanceId ?? undefined }
      );
      if (!res.removed) return res.state;
      const found = res.removed;
      let next = res.state;
      const opp = api.otherPlayer(context.actor);
      const oppDeclared = getDeclaredFactionCount(next.players[opp]);
      const reverted = revertCardToOriginalFace(found.instance.mimicOriginalCard ?? found.instance.card);
      const cardOwner = found.instance.owner;
      if (oppDeclared >= 2) {
        if (cardOwner !== opp) {
          next = api.sendCardToDiscard(next, opp, reverted, { forceRevert: true });
        } else {
          const destP = next.players[opp];
          next = {
            ...next,
            players: { ...next.players, [opp]: { ...destP, deck: [...destP.deck, reverted] } },
          };
        }
        return api.pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} (Play): put ${reverted.name} on bottom of ${next.players[opp].name}'s deck.`
        );
      }
      const destOwner = cardOwner !== opp ? cardOwner : opp;
      const oppP = next.players[destOwner];
      next = {
        ...next,
        players: { ...next.players, [destOwner]: { ...oppP, hand: [...oppP.hand, reverted] } },
      };
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} (Play): returned ${reverted.name} to ${oppP.name}'s hand.`
      );
    },
  },

  ZL011_ERASER_E_AUTO: {
    run: ({ state, op, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const cands: PromptCandidate[] = [];
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const p = state.players[pid];
        for (const inst of [...p.frontSlots, ...p.backSlots]) {
          if (!inst || inst.controller !== context.actor) continue;
          if (inst.instanceId === context.sourceInstanceId) continue;
          if (isSlotLocked(state, pid, inst.row, inst.slotIndex)) continue;
          if (cardHasFaction(inst.card, 'Zal') && !inst.card.l0Override) continue;
          cands.push({
            id: `board:${inst.instanceId}`,
            label: `${inst.card.name} (${pid} ${inst.row} #${inst.slotIndex + 1})`,
            sublabel: inst.card.faction,
            ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
          });
        }
      }
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no non-Zal card on your field to tuck.'
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD' || !context.sourceInstanceId) return state;
      const res = removeBoardCardForNonDestroyLeave(
        state,
        ref.instanceId,
        `${context.sourceCard.name} E (Auto)`,
        api,
        { destroyerInstanceId: context.sourceInstanceId }
      );
      if (!res.removed) return res.state;
      const found = res.removed;
      let next = res.state;
      const reverted = revertCardToOriginalFace(found.instance.mimicOriginalCard ?? found.instance.card);
      const cardOwner = found.instance.owner;
      if (cardOwner !== context.actor) {
        next = api.sendCardToDiscard(next, context.actor, reverted, { forceRevert: true });
      } else {
        const destP = next.players[context.actor];
        next = {
          ...next,
          players: { ...next.players, [context.actor]: { ...destP, deck: [...destP.deck, reverted] } },
        };
      }
      next = api.updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentAtk: (inst.currentAtk ?? 0) + 1,
        currentHp: (inst.currentHp ?? 0) + 2,
        maxHp: (inst.maxHp ?? 0) + 2,
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} E (Auto): tucked ${reverted.name} to deck bottom and gained +1 ATK / +2 HP!`
      );
    },
  },

  ZL012_MYSTIC_PLAY: {
    run: ({ state, context, api }) => {
      const prevHandLen = state.players[context.actor].hand.length;
      let next = api.drawCards(state, context.actor, 1, `${context.sourceCard.name} (Play)`);
      const p = next.players[context.actor];
      if (p.hand.length > prevHandLen) {
        const drawnIdx = p.hand.length - 1;
        const drawn = p.hand[drawnIdx];
        const isNonZal = !cardHasFaction(drawn, 'Zal');
        next = {
          ...next,
          players: {
            ...next.players,
            [context.actor]: {
              ...p,
              hand: p.hand.map((c, i) =>
                i === drawnIdx
                  ? {
                      ...c,
                      revealedInHand: true,
                      tempAvgCostDeltaUntilStartOf: isNonZal
                        ? { delta: 1, expiresOnStartOf: context.actor }
                        : c.tempAvgCostDeltaUntilStartOf,
                    }
                  : c
              ),
            },
          },
        };
        if (isNonZal) {
          next = api.pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name} (Play): revealed ${drawn.name} (non-Zal) → +1 average cost until your next Start phase.`
          );
        }
      }
      const curP = next.players[context.actor];
      const prevBldgRed = curP.buildingCostReductionUntilStartOf;
      const prevAmount =
        prevBldgRed && prevBldgRed.expiresOnStartOf === context.actor ? prevBldgRed.amount : 0;
      next = {
        ...next,
        players: {
          ...next.players,
          [context.actor]: {
            ...curP,
            buildingCostReductionUntilStartOf: {
              amount: prevAmount + 1,
              requiresNoNonZalOnOwnField: true,
              expiresOnStartOf: context.actor,
            },
          },
        },
      };
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} (Play): buildings cost 1 less average cost while you control no non-Zal cards until your next Start phase.`
      );
    },
  },

  ZL013_BARRACKS_PLAY: {
    run: ({ state, context, api }) => {
      const p = state.players[context.actor];
      if (p.discard.length === 0) return state;
      const openFront = p.frontSlots.findIndex(
        (s, idx) => s === null && !isSlotLocked(state, context.actor, 'front', idx)
      );
      if (openFront === -1) return state;
      const top = p.discard[0];
      if (top.faceState === 'VOID') return state;
      if (hasOutsideFieldPlayDiscardTax(state, context.actor) && p.hand.length === 0) {
        return api.pushEvent(
          state,
          context.actor,
          'INFO',
          `${context.sourceCard.name}: ${p.name} has no cards in hand to discard — could not play discard top onto the field.`
        );
      }
      const afterPop: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: { ...p, discard: p.discard.slice(1) },
        },
      };
      const taxPaid = payOutsideFieldPlayDiscardTax(afterPop, context.actor, context.sourceCard.name);
      if (!taxPaid.paid) return state;
      const taxedP = taxPaid.state.players[context.actor];
      const tokenCard: CardDefinition = {
        ...top,
        name: 'Barracks Recruit',
        originalFace: top.originalFace ?? { ...top },
        originalOwner: top.originalOwner ?? context.actor,
        isMpCard: false,
        faceState: 'NORMAL',
        type: 'Minion',
        region: 'Front',
        cost: '0',
        atk: 1,
        hp: 2,
        spd: 0,
        dur: null,
        effects: '',
      };
      const inst = api.makeBoardInstance(
        `inst-${taxPaid.state.nextInstanceSeq}`,
        tokenCard,
        context.actor,
        'front',
        openFront,
        true,
        {
          owner: tokenCard.originalOwner ?? context.actor,
          controller: context.actor,
          effectsDisabled: true,
          customFlags: { isBarracksToken: true },
        }
      );
      const nextFront = [...taxedP.frontSlots];
      nextFront[openFront] = inst;
      let next: MatchState = {
        ...taxPaid.state,
        nextInstanceSeq: taxPaid.state.nextInstanceSeq + 1,
        cardsPlayedThisTurn: (taxPaid.state.cardsPlayedThisTurn ?? 0) + 1,
        players: {
          ...taxPaid.state.players,
          [context.actor]: { ...taxedP, frontSlots: nextFront },
        },
      };
      next = api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: played discard top (${top.name}) as effectless 1/2 Front Minion in Slot ${openFront + 1}.`
      );
      return notifyBoardCardPlayed(next, context.actor, inst, api);
    },
  },

  ZL016_MONUMENT_G: {
    run: ({ state, context }) => {
      const p = state.players[context.actor];
      if (p.hand.length === 0) return state;
      return chooseDiscardIndicesAndRun(
        state,
        1,
        `${context.sourceCard.name} — Discard 1, Then Draw 1`,
        'Choose 1 card from your hand to discard, then draw 1 card.',
        'ZL016_G_COMPLETE',
        context.sourceInstanceId,
        context
      );
    },
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const next = performDiscardFromCandidates(
        state,
        continuation.context.actor,
        selectedIds,
        candidates,
        api
      );
      return api.drawCards(next, continuation.context.actor, 1, `${continuation.context.sourceCard.name} G (Exh)`);
    },
  },

  ZL016_G_COMPLETE: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const next = performDiscardFromCandidates(
        state,
        continuation.context.actor,
        selectedIds,
        candidates,
        api
      );
      return api.drawCards(next, continuation.context.actor, 1, `${continuation.context.sourceCard.name} G (Exh)`);
    },
  },

  ZL016_MONUMENT_C: {
    run: ({ state, remainingOps, context, api }) => {
      const actorP = state.players[context.actor];
      const boardCands = api.collectTargetCandidates(state, 'ANY_BOARD_CARD', context, {
        isDamageEffect: true,
      });
      const playerCands = api.collectTargetCandidates(state, 'PLAYER_ONLY', context, {
        isDamageEffect: true,
      });
      const canDiscardForPlayer = actorP.hand.length >= 1 && playerCands.length > 0;

      if (!canDiscardForPlayer) {
        return api.runEffectOps(
          state,
          [{ op: 'DEAL_DAMAGE', amount: 1, filter: 'ANY_BOARD_CARD', maxTargets: 1 }, ...remainingOps],
          context
        );
      }

      const options: Array<{
        label: string;
        ops: Array<
          | { op: 'DEAL_DAMAGE'; amount: number; filter: 'ANY_BOARD_CARD'; maxTargets: number }
          | { op: 'FACTION_CUSTOM'; handlerId: string }
        >;
      }> = [];
      if (boardCands.length > 0) {
        options.push({
          label: 'Deal 1 damage to a card',
          ops: [{ op: 'DEAL_DAMAGE', amount: 1, filter: 'ANY_BOARD_CARD', maxTargets: 1 }],
        });
      }
      options.push({
        label: 'Discard 1 → Deal 1 damage to a player',
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL016_C_DISCARD_FOR_PLAYER' }],
      });
      if (boardCands.length === 0) {
        options.push({
          label: 'Do not discard (no legal card targets)',
          ops: [],
        });
      }

      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} C (Exh) — Deal 1 Damage`,
          description:
            'Deal 1 damage to a card, or discard 1 card from your hand to deal 1 damage to a player instead.',
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  ZL016_C_DISCARD_FOR_PLAYER: {
    run: ({ state, context }) => {
      if (state.players[context.actor].hand.length < 1) return state;
      return chooseDiscardIndicesAndRun(
        state,
        1,
        `${context.sourceCard.name} C (Exh) — Discard 1 for Player Damage`,
        'Choose 1 card from your hand to discard to deal 1 damage to a player.',
        'ZL016_C_DISCARD_COMPLETE',
        context.sourceInstanceId,
        context
      );
    },
  },

  ZL016_C_DISCARD_COMPLETE: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const next = performDiscardFromCandidates(
        state,
        continuation.context.actor,
        selectedIds,
        candidates,
        api
      );
      return api.runEffectOps(
        next,
        [{ op: 'DEAL_DAMAGE', amount: 1, filter: 'PLAYER_ONLY', maxTargets: 1 }],
        continuation.context
      );
    },
  },

  ZL016_MONUMENT_R: {
    run: ({ state, context, api }) => {
      const p = state.players[context.actor];
      if (p.discard.length === 0) return state;
      const bottom = revertCardToOriginalFace(p.discard[p.discard.length - 1]);
      const remDiscard = p.discard.slice(0, -1);
      if (bottom.originalOwner && bottom.originalOwner !== context.actor) {
        let next: MatchState = {
          ...state,
          players: { ...state.players, [context.actor]: { ...p, discard: remDiscard } },
        };
        return api.sendCardToDiscard(next, context.actor, bottom, { forceRevert: true });
      }
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: { ...p, discard: remDiscard, deck: [...p.deck, bottom] },
        },
      };
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} R (Exh): put ${bottom.name} from bottom of discard onto bottom of deck.`
      );
    },
  },

  ZL018_GENERATOR_D_AUTO: {
    run: ({ state, context, api }) => {
      const p = state.players[context.actor];
      if (p.deck.length === 0) return state;
      const [top, ...rest] = p.deck;
      if (top.faceState === 'VOID') return state;
      const taxPaid = payOutsideFieldPlayDiscardTax(state, context.actor, context.sourceCard.name);
      if (!taxPaid.paid) {
        return api.pushEvent(
          state,
          context.actor,
          'INFO',
          `${context.sourceCard.name} D (Auto): ${p.name} has no cards in hand to discard — could not play deck top onto the field.`
        );
      }
      const taxedP = taxPaid.state.players[context.actor];
      const { nextSlots: nextBack, slotIndex } = findOrExpandOverflowSlot(
        taxPaid.state,
        context.actor,
        'back'
      );
      const tokenCard: CardDefinition = {
        ...top,
        id: ZAL_GENERATOR_SPELL_CARD_ID,
        name: 'Generator Spell',
        originalFace: top.originalFace ?? { ...top },
        originalOwner: top.originalOwner ?? context.actor,
        isMpCard: false,
        faceState: 'NORMAL',
        type: 'Spell',
        region: 'Back',
        cost: '0',
        atk: null,
        hp: null,
        spd: 3,
        dur: null,
        effects: '(Auto): Does not count toward slot limit. G/R (Use): Destroy self → -1 avg cost next play.',
      };
      const inst = api.makeBoardInstance(
        `inst-${taxPaid.state.nextInstanceSeq}`,
        tokenCard,
        context.actor,
        'back',
        slotIndex,
        false,
        { owner: tokenCard.originalOwner ?? context.actor, controller: context.actor }
      );
      nextBack[slotIndex] = inst;
      let next: MatchState = {
        ...taxPaid.state,
        nextInstanceSeq: taxPaid.state.nextInstanceSeq + 1,
        cardsPlayedThisTurn: (taxPaid.state.cardsPlayedThisTurn ?? 0) + 1,
        players: {
          ...taxPaid.state.players,
          [context.actor]: { ...taxedP, deck: rest, backSlots: nextBack },
        },
      };
      next = normalizePlayerBoardSlots(next, context.actor);
      next = api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} D (Auto): played ${top.name} as a 3-SPD Back spell in Slot ${slotIndex + 1}!`
      );
      return notifyBoardCardPlayed(next, context.actor, inst, api);
    },
  },

  ZL_GEN_TOKEN_REDUCE: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      let next = api.destroyBoardCard(
        state,
        found.playerId,
        found.row,
        found.slotIndex,
        context.actor,
        'Generator Spell G/R (Use)'
      );
      const p = next.players[context.actor];
      next = {
        ...next,
        players: {
          ...next.players,
          [context.actor]: {
            ...p,
            pendingCostReduction: { amount: (p.pendingCostReduction?.amount ?? 0) + 1, filter: 'ANY' },
          },
        },
      };
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `Generator Spell: destroyed self to reduce average cost of next play this turn by 1.`
      );
    },
  },

  ZL019_ARENA_DUEL: {
    run: ({ state, op, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'ANY_BOARD_CARD', context, {
        requireHpStat: true,
        bypassProtection: true,
      });
      if (cands.length < 2) return state;
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'requires 2 cards with HP on the field.',
        {
          minTargets: 2,
          maxTargets: 2,
          title: `${context.sourceCard.name} — Choose 2 Cards to Duel`,
          description: 'Select 2 cards with HP: the first attacks the second (both unexhausted, 1 ATK if no ATK).',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const boardRefs = refs.filter((r): r is { kind: 'BOARD_CARD'; instanceId: string } => r.kind === 'BOARD_CARD');
      if (boardRefs.length !== 2) return state;
      const aFound = api.findBoardInstance(state, boardRefs[0].instanceId);
      const bFound = api.findBoardInstance(state, boardRefs[1].instanceId);
      if (!aFound || !bFound) return state;

      let next = state;
      for (const f of [aFound, bFound]) {
        next = api.updateBoardInstance(next, f.instance.instanceId, (inst) => {
          const grantedTempNullAtk = inst.currentAtk === null;
          return {
            ...inst,
            exhausted: false,
            currentAtk: grantedTempNullAtk ? 1 : inst.currentAtk,
            customFlags: grantedTempNullAtk
              ? { ...inst.customFlags, tempNullAtkGrantedForBattle: true }
              : inst.customFlags,
          };
        });
      }
      next = api.enqueueAttackOnChain(
        next,
        aFound.instance.controller,
        aFound.instance.instanceId,
        bFound.playerId,
        bFound.instance.instanceId
      );
      // Zal Arena: "choose one to attack the other and exhaust them" -> also exhaust the defender
      next = api.updateBoardInstance(next, bFound.instance.instanceId, (inst) => ({
        ...inst,
        exhausted: true,
      }));
      // Mark the newly pushed attack item with returnDestroyedToHand: true
      const items = [...next.replyChain.items];
      if (items.length > 0) {
        const last = items[items.length - 1];
        if (last.kind === 'DECLARE_ATTACK') {
          items[items.length - 1] = { ...last, returnDestroyedToHand: true };
          next = { ...next, replyChain: { ...next.replyChain, items } };
        }
      }
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} C (Exh): forced ${aFound.instance.card.name} to attack ${bFound.instance.card.name}!`
      );
    },
  },

  ZL020_WATCHTOWER_S_REVEAL: {
    run: ({ state, context, api }) => {
      const oppId = api.otherPlayer(context.actor);
      const opp = state.players[oppId];
      const x = getDeclaredFactionCount(opp);
      if (x <= 0 || opp.hand.length === 0) return state;
      const unrevealedIndices: number[] = [];
      opp.hand.forEach((c, idx) => {
        if (!c.revealedInHand) unrevealedIndices.push(idx);
      });
      if (unrevealedIndices.length === 0) return state;
      const take = Math.min(x, unrevealedIndices.length);
      let currentSeed = state.rngSeed;
      const pool = [...unrevealedIndices];
      for (let i = 0; i < take; i++) {
        const { value, nextSeed } = nextRandomFloat(currentSeed);
        currentSeed = nextSeed;
        const pickOffset = Math.floor(value * (pool.length - i));
        const swapIdx = i + pickOffset;
        const tmp = pool[i];
        pool[i] = pool[swapIdx];
        pool[swapIdx] = tmp;
      }
      const chosenIndices = new Set(pool.slice(0, take));
      const nextHand = opp.hand.map((c, idx) =>
        chosenIndices.has(idx) ? { ...c, revealedInHand: true } : c
      );
      const next: MatchState = {
        ...state,
        rngSeed: currentSeed,
        players: { ...state.players, [oppId]: { ...opp, hand: nextHand } },
      };
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} S (Exh): revealed ${take} card(s) in ${opp.name}'s hand until EOT.`
      );
    },
  },

  ZL020_WATCHTOWER_E_DMG: {
    run: ({ state, remainingOps, context, api }) => {
      const dmg = Math.max(0, 2 - getDeclaredFactionCount(state.players[context.actor]));
      if (dmg <= 0) return state;
      return api.runEffectOps(
        state,
        [{ op: 'DEAL_DAMAGE', amount: dmg, filter: 'ANY_BOARD_CARD', maxTargets: 1 }, ...remainingOps],
        context
      );
    },
  },

  ZL021_TELEPORTER_MOVE: {
    run: ({ state, op, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'ANY_BOARD_CARD', context, {
        bypassProtection: true,
      });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no card on the field to teleport.'
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = api.findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      const p = state.players[found.playerId];
      const slotCands: PromptCandidate[] = [];
      for (const row of ['front', 'back'] as BoardRow[]) {
        const slots = row === 'front' ? p.frontSlots : p.backSlots;
        const cap = getRowSlotCapacity(state, p, row);
        for (let i = 0; i < Math.min(slots.length, cap); i++) {
          if (slots[i] === null) {
            slotCands.push({
              id: `slot:${found.playerId}:${row}:${i}`,
              label: `${row === 'front' ? 'Front' : 'Back'} Slot ${i + 1}`,
              sublabel: `${p.name} empty slot`,
              ref: { kind: 'BOARD_SLOT', owner: found.playerId, row, slotIndex: i },
            });
          }
        }
      }
      if (slotCands.length === 0) return state;
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: context.actor,
          title: `${context.sourceCard.name} — Choose Empty Slot`,
          description: `Choose an empty slot on ${p.name}'s field for ${found.instance.card.name}.`,
          minTargets: 1,
          maxTargets: 1,
          candidates: slotCands,
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'ZL021_TELEPORT_DEST',
            sourceInstanceId: found.instance.instanceId,
            context,
          },
        },
      };
    },
  },

  ZL021_TELEPORT_DEST: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const cand = candidates.find((c) => c.id === selectedIds[0]);
      const targetId = continuation.sourceInstanceId;
      if (!cand || cand.ref.kind !== 'BOARD_SLOT' || !targetId) return state;
      return moveBoardCardToEmptySlot(state, targetId, cand.ref.row, cand.ref.slotIndex, api).state;
    },
  },

  ZL023_SUMMON_PLAY: {
    run: ({ state, op, remainingOps, context, api }) => {
      const cands: PromptCandidate[] = [];
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        state.players[pid].discard.forEach((c, index) => {
          if (!c.isMpCard && isMinionCard(c)) {
            cands.push({
              id: `disc:${pid}:${index}`,
              label: `${c.name} (${state.players[pid].name})`,
              sublabel: `${c.faction} · ${c.type}`,
              ref: { kind: 'DISCARD_INDEX', owner: pid, index },
            });
          }
        });
      }
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no minion in either discard.',
        {
          minTargets: 0,
          maxTargets: 1,
          title: `${context.sourceCard.name} — Return Up to 1 Minion from Discard`,
          description: 'Choose up to 1 minion in either discard to put into its owner hand.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DISCARD_INDEX') return state;
      const p = state.players[ref.owner];
      if (ref.index < 0 || ref.index >= p.discard.length) return state;
      const picked = p.discard[ref.index];
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [ref.owner]: {
            ...p,
            discard: p.discard.filter((_, i) => i !== ref.index),
            hand: [...p.hand, picked],
          },
        },
      };
      const logged = api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: returned ${picked.name} from ${p.name}'s discard to hand.`
      );
      if (ref.owner === context.actor && !cardHasFaction(picked, 'Zal') && logged.players[context.actor].hand.length > 0) {
        return chooseDiscardIndicesAndRun(
          logged,
          1,
          `${context.sourceCard.name} — Discard 1`,
          'Non-Zal minion added to your hand — discard 1 card.',
          'ZL023_DISCARD_ONE',
          context.sourceInstanceId,
          context
        );
      }
      return logged;
    },
  },

  ZL023_DISCARD_ONE: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates, api }) =>
      performDiscardFromCandidates(state, continuation.context.actor, selectedIds, candidates, api),
  },

  ZL024_SEAL_PLAY: {
    run: ({ state, op, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'OTHER_SPELL', context).filter((c) => {
        if (c.ref.kind !== 'BOARD_CARD') return false;
        const f = api.findBoardInstance(state, c.ref.instanceId);
        return Boolean(f && !isSlotLocked(state, f.playerId, f.row, f.slotIndex));
      });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no spell on the field to Seal.'
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD' || !context.sourceInstanceId) return state;
      const res = removeBoardCardForNonDestroyLeave(
        state,
        ref.instanceId,
        `${context.sourceCard.name} banish`,
        api,
        { destroyerInstanceId: context.sourceInstanceId }
      );
      if (!res.removed) return res.state;
      const found = res.removed;
      const rawCard = found.instance.mimicOriginalCard ?? found.instance.card;
      const baseCard: CardDefinition = {
        ...rawCard,
        originalOwner: rawCard.originalOwner ?? found.instance.owner,
      };
      const next = api.updateBoardInstance(res.state, context.sourceInstanceId, (inst) => ({
        ...inst,
        banishedUnder: [
          ...inst.banishedUnder,
          {
            card: baseCard,
            originalOwner: found.playerId,
            originalRow: found.row,
            originalSlotIndex: found.slotIndex,
            returnAtNextEnd: false,
          },
        ],
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: banished ${baseCard.name} until Seal leaves the field.`
      );
    },
  },

  ZL024_SEAL_SWAP: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.banishedUnder.length === 0) return state;
      if (state.players[context.actor].hand.length < 1) return state;
      const otherSpells = api.collectTargetCandidates(state, 'OTHER_SPELL', context).filter((c) => {
        if (c.ref.kind !== 'BOARD_CARD') return false;
        const f = api.findBoardInstance(state, c.ref.instanceId);
        return Boolean(
          f &&
            f.instance.card.id !== 'ZL024' &&
            !isSlotLocked(state, f.playerId, f.row, f.slotIndex)
        );
      });
      if (otherSpells.length === 0) return state;
      return chooseDiscardIndicesAndRun(
        state,
        1,
        `${context.sourceCard.name} — Discard 1 to Swap Sealed Spell`,
        'Discard 1 card to swap the spell banished under Seal with a different spell.',
        'ZL024_DISCARD_THEN_SWAP',
        context.sourceInstanceId,
        context
      );
    },
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const afterDiscard = performDiscardFromCandidates(
        state,
        continuation.context.actor,
        selectedIds,
        candidates,
        api
      );
      const otherSpells = api.collectTargetCandidates(afterDiscard, 'OTHER_SPELL', continuation.context).filter((c) => {
        if (c.ref.kind !== 'BOARD_CARD') return false;
        const f = api.findBoardInstance(afterDiscard, c.ref.instanceId);
        return Boolean(
          f &&
            f.instance.card.id !== 'ZL024' &&
            !isSlotLocked(afterDiscard, f.playerId, f.row, f.slotIndex)
        );
      });
      return api.promptZoneSelection(
        afterDiscard,
        { op: 'FACTION_CUSTOM', handlerId: 'ZL024_EXEC_SWAP' },
        [],
        continuation.context,
        otherSpells,
        'no eligible spell to swap.'
      ).state;
    },
  },

  ZL024_DISCARD_THEN_SWAP: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const afterDiscard = performDiscardFromCandidates(
        state,
        continuation.context.actor,
        selectedIds,
        candidates,
        api
      );
      const otherSpells = api.collectTargetCandidates(afterDiscard, 'OTHER_SPELL', continuation.context).filter((c) => {
        if (c.ref.kind !== 'BOARD_CARD') return false;
        const f = api.findBoardInstance(afterDiscard, c.ref.instanceId);
        return Boolean(
          f &&
            f.instance.card.id !== 'ZL024' &&
            !isSlotLocked(afterDiscard, f.playerId, f.row, f.slotIndex)
        );
      });
      return api.promptZoneSelection(
        afterDiscard,
        { op: 'FACTION_CUSTOM', handlerId: 'ZL024_EXEC_SWAP' },
        [],
        continuation.context,
        otherSpells,
        'no eligible spell to swap.'
      ).state;
    },
  },

  ZL024_EXEC_SWAP: {
    run: ({ state }) => state,
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD' || !context.sourceInstanceId) return state;
      const sealFound = api.findBoardInstance(state, context.sourceInstanceId);
      if (!sealFound || sealFound.instance.banishedUnder.length === 0) return state;
      const prevBanished = sealFound.instance.banishedUnder[0];
      const res = removeBoardCardForNonDestroyLeave(
        state,
        ref.instanceId,
        `${context.sourceCard.name} swap`,
        api,
        { destroyerInstanceId: context.sourceInstanceId }
      );
      if (!res.removed) return res.state;
      const newFound = res.removed;
      let next = res.state;
      const rawNew = newFound.instance.mimicOriginalCard ?? newFound.instance.card;
      const newEntry = {
        card: {
          ...rawNew,
          originalOwner: rawNew.originalOwner ?? newFound.instance.owner,
        },
        originalOwner: newFound.playerId,
        originalRow: newFound.row,
        originalSlotIndex: newFound.slotIndex,
        returnAtNextEnd: false,
      };
      next = api.updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        banishedUnder: [newEntry],
      }));
      // Return previous banished spell via unified banish return helper
      next = returnBanishedEntryToBoard(next, prevBanished, `${context.sourceCard.name} swap`).state;
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: swapped ${prevBanished.card.name} with ${newEntry.card.name}.`
      );
    },
  },

  ZL026_STALL_PLAY: {
    run: ({ state, context, api }) => {
      const oppId = api.otherPlayer(context.actor);
      const opp = state.players[oppId];
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [oppId]: {
            ...opp,
            cannotAttackTargetPlayerUntilStartOf: {
              blockedTargetPlayer: context.actor,
              expiresOnStartOf: context.actor,
            },
          },
        },
      };
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: ${opp.name} cannot attack ${state.players[context.actor].name} or their cards until ${state.players[context.actor].name}'s next Start phase.`
      );
    },
  },

  ZL026_STALL_D_AUTO: {
    run: ({ state, remainingOps, context, api }) => {
      const selfFound = context.sourceInstanceId
        ? api.findBoardInstance(state, context.sourceInstanceId)
        : null;
      if (state.players[context.actor].hand.length < 2) {
        if (!selfFound) return state;
        return api.destroyBoardCard(
          state,
          selfFound.playerId,
          selfFound.row,
          selfFound.slotIndex,
          context.actor,
          `${context.sourceCard.name} D (Auto) (< 2 cards in hand)`,
          { fromCardOrFactionEffect: true }
        );
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} D (Auto) — Discard 2 or Destroy Stall`,
          description:
            'Discard 2 cards to trigger Stall (Play) effects, or destroy Stall instead.',
          options: [
            {
              label: 'Discard 2 → Trigger Stall (Play)',
              ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL026_D_PAY_DISCARD' }],
            },
            {
              label: 'Destroy Stall',
              ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL026_D_DESTROY_SELF' }],
            },
          ],
          remainingOps,
          context,
        },
      };
    },
  },

  ZL026_D_PAY_DISCARD: {
    run: ({ state, context }) => {
      if (state.players[context.actor].hand.length < 2) return state;
      return chooseDiscardIndicesAndRun(
        state,
        2,
        `${context.sourceCard.name} D (Auto) — Discard 2`,
        'Discard 2 cards to trigger Stall (Play) effect.',
        'ZL026_D_DISCARD',
        context.sourceInstanceId,
        context
      );
    },
  },

  ZL026_D_DESTROY_SELF: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      return api.destroyBoardCard(
        state,
        found.playerId,
        found.row,
        found.slotIndex,
        context.actor,
        `${context.sourceCard.name} D (Auto)`,
        { fromCardOrFactionEffect: true }
      );
    },
  },

  ZL026_D_DISCARD: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const next = performDiscardFromCandidates(
        state,
        continuation.context.actor,
        selectedIds,
        candidates,
        api
      );
      return ZAL_CUSTOM_OPS.ZL026_STALL_PLAY.run({
        state: next,
        op: { op: 'FACTION_CUSTOM', handlerId: 'ZL026_STALL_PLAY' },
        remainingOps: [],
        context: continuation.context,
        api,
      });
    },
  },

  ZL026_STALL_E_AUTO: {
    run: ({ state, remainingOps, context, api }) => {
      const oppId = api.otherPlayer(context.actor);
      const opp = state.players[oppId];
      if (!opp.cannotAttackTargetPlayerUntilStartOf || opp.hand.length < 2) return state;
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: oppId,
          title: `${context.sourceCard.name} E (Auto) — Lift Attack Lock?`,
          description: `${opp.name}: discard 2 cards to regain ability to attack?`,
          options: [
            {
              label: 'Discard 2 → Regain ability to attack',
              ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL026_OPP_LIFT' }],
            },
            { label: 'Decline', ops: [] },
          ],
          remainingOps,
          context,
        },
      };
    },
  },

  ZL026_OPP_LIFT: {
    run: ({ state, context, api }) => {
      const oppId = api.otherPlayer(context.actor);
      return chooseDiscardIndicesAndRun(
        state,
        2,
        `${context.sourceCard.name} — Discard 2 to Regain Attacks`,
        'Select 2 cards from your hand to discard.',
        'ZL026_OPP_LIFT_COMPLETE',
        context.sourceInstanceId,
        { ...context, actor: oppId }
      );
    },
  },

  ZL026_OPP_LIFT_COMPLETE: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const oppId = continuation.context.actor;
      const afterDiscard = performDiscardFromCandidates(state, oppId, selectedIds, candidates, api);
      const opp = afterDiscard.players[oppId];
      const next: MatchState = {
        ...afterDiscard,
        players: {
          ...afterDiscard.players,
          [oppId]: { ...opp, cannotAttackTargetPlayerUntilStartOf: null },
        },
      };
      return api.pushEvent(
        next,
        oppId,
        'EFFECT',
        `${opp.name} discarded 2 to lift Stall attack lock.`
      );
    },
  },

  ZL027_ACQUIRE_PLAY: {
    run: ({ state, op, remainingOps, context, api }) => {
      const oppId = api.otherPlayer(context.actor);
      const opp = state.players[oppId];
      if (opp.hand.length === 0) return state;
      const cands: PromptCandidate[] = opp.hand.map((c, index) => ({
        id: `hand:${oppId}:${index}`,
        label: c.isMpCard
          ? `MP (${opp.name} Hand #${index + 1})`
          : c.revealedInHand
            ? c.name
            : `Hidden Card #${index + 1} (${opp.name})`,
        sublabel: `${opp.name} Hand`,
        ref: { kind: 'HAND_INDEX', owner: oppId, index },
      }));
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'opponent hand is empty.',
        {
          title: `${context.sourceCard.name} — Take Opponent Hand Card`,
          description: `Choose a card from ${opp.name}'s hand to put into your hand.`,
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'HAND_INDEX') return state;
      const stolen = api.stealCardToHand(state, ref.owner, 'hand', ref.index, context.actor, context.sourceCard.name);
      if (!stolen.stolenCard) return stolen.state;
      const oppId = ref.owner;
      const opp = stolen.state.players[oppId];
      if (opp.deck.length + opp.discard.length === 0) return stolen.state;
      return {
        ...stolen.state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: oppId,
          title: `${context.sourceCard.name} — Draw 1 Card?`,
          description: `${opp.name}: you lost a card to Acquire. Draw 1 card?`,
          options: [
            { label: 'Draw 1 card', ops: [{ op: 'DRAW_CARDS', count: 1, target: oppId === context.actor ? 'actor' : 'opponent' }] },
            { label: 'Decline', ops: [] },
          ],
          remainingOps: [],
          context,
        },
      };
    },
  },

  ZL027_D_USE: {
    run: ({ state, context }) => {
      if (state.players[context.actor].hand.length < 1) return state;
      return chooseDiscardIndicesAndRun(
        state,
        1,
        `${context.sourceCard.name} D (Use) — Discard 1`,
        'Discard 1 card to trigger Acquire (Play) effects.',
        'ZL027_D_DISCARD',
        context.sourceInstanceId,
        context
      );
    },
  },

  ZL027_D_DISCARD: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const next = performDiscardFromCandidates(
        state,
        continuation.context.actor,
        selectedIds,
        candidates,
        api
      );
      return api.runEffectOps(
        next,
        [{ op: 'FACTION_CUSTOM', handlerId: 'ZL027_ACQUIRE_PLAY' }],
        continuation.context
      );
    },
  },

  ZL028_OUTLAW_PLAY: {
    run: ({ state, remainingOps, context }) => {
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} — Name a Faction`,
          description: 'Name a faction to prevent all L4 faction rules of that faction while Outlaw is active.',
          options: NON_ZAL_FACTIONS.map((faction) => ({
            label: faction,
            ops: [
              {
                op: 'FACTION_CUSTOM',
                handlerId: 'ZL028_SET_FACTION',
                payload: { faction },
              },
            ],
          })),
          remainingOps,
          context,
        },
      };
    },
  },

  ZL028_SET_FACTION: {
    run: ({ state, op, context, api }) => {
      const faction = op.payload?.faction as NonZalFactionId | undefined;
      if (!faction || !context.sourceInstanceId) return state;
      let next = api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        customStringFlags: { ...inst.customStringFlags, outlawFaction: faction },
      }));
      next = suppressFactionTierForBothPlayers(next, faction, 4, context.sourceInstanceId);
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: named ${faction} — all ${faction} L4 faction rules are prevented while active!`
      );
    },
  },

  ZL028_OUTLAW_R_EXH: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId || state.players[context.actor].hand.length < 1) return state;
      return chooseDiscardIndicesAndRun(
        state,
        1,
        `${context.sourceCard.name} R (Exh) — Discard 1`,
        'Discard 1 card to prevent L3 faction rules of the named faction until your next Start phase.',
        'ZL028_R_DISCARD',
        context.sourceInstanceId,
        context
      );
    },
  },

  ZL028_R_DISCARD: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const next = performDiscardFromCandidates(
        state,
        continuation.context.actor,
        selectedIds,
        candidates,
        api
      );
      const srcId = continuation.sourceInstanceId;
      if (!srcId) return next;
      const found = api.findBoardInstance(next, srcId);
      const faction = found?.instance.customStringFlags?.outlawFaction as NonZalFactionId | undefined;
      if (!faction) return next;
      const suppressed = suppressFactionTierForBothPlayers(
        next,
        faction,
        3,
        `${srcId}:L3`,
        continuation.context.actor
      );
      return api.pushEvent(
        suppressed,
        continuation.context.actor,
        'EFFECT',
        `${continuation.context.sourceCard.name} R (Exh): ${faction} L3 faction rules prevented until next Start phase!`
      );
    },
  },

  ZL029_SUBJUGATE_PLAY: {
    run: ({ state, context, api }) => {
      const oppId = api.otherPlayer(context.actor);
      const next = applySubjugateLock(state, oppId, context.actor);
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: ${state.players[oppId].name} must discard 1 card in addition to any other costs each time they play a card from outside the field until next Start phase!`
      );
    },
  },

  ZL030_MANIPULATE_GAIN_E_EXH: {
    run: ({ state, remainingOps, context, api }) => {
      const oppId = api.otherPlayer(context.actor);
      const activatable = getOpponentActivatableFactionRules(state.players[oppId], state);
      const tiers = getOpponentPassiveOrAutoFactionTiers(state, oppId);
      const seen = new Set<string>();
      const options: Array<{
        label: string;
        ops: Array<{ op: 'FACTION_CUSTOM'; handlerId: string; payload: Record<string, unknown> }>;
      }> = [];

      for (const r of activatable) {
        const ruleKey = `RULE:${r.ruleId}`;
        if (seen.has(ruleKey)) continue;
        seen.add(ruleKey);
        if (isManipulateRuleBlockedConsecutiveTurn(state, context.sourceInstanceId, ruleKey, api)) {
          continue;
        }
        options.push({
          label: r.label,
          ops: [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'ZL030_APPLY_GAIN',
              payload: {
                ruleKey,
                ruleId: r.ruleId,
                faction: r.faction,
                minTier: r.minTier,
                label: r.label,
              },
            },
          ],
        });
      }

      for (const t of tiers) {
        const ruleKey = `TIER:${t.faction}:${t.tier}`;
        if (seen.has(ruleKey)) continue;
        seen.add(ruleKey);
        if (isManipulateRuleBlockedConsecutiveTurn(state, context.sourceInstanceId, ruleKey, api)) {
          continue;
        }
        options.push({
          label: t.label,
          ops: [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'ZL030_APPLY_GAIN',
              payload: {
                ruleKey,
                faction: t.faction,
                minTier: t.tier,
                ruleIds: t.ruleIds,
                label: t.label,
              },
            },
          ],
        });
      }

      if (options.length === 0) return state;
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} E (Exh) — Gain Opponent Faction Rule`,
          description: `Choose an opponent faction rule effect to gain until ${state.players[context.actor].name}'s next End phase.`,
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  ZL030_APPLY_GAIN: {
    run: ({ state, op, context, api }) => {
      const ruleId = op.payload?.ruleId as FactionRuleActionId | undefined;
      const faction = op.payload?.faction as NonZalFactionId | undefined;
      const minTier = Number(op.payload?.minTier ?? 0);
      const ruleIds = Array.isArray(op.payload?.ruleIds)
        ? (op.payload.ruleIds as FactionRuleActionId[])
        : [];
      if (!faction) return state;
      const ruleKey =
        (op.payload?.ruleKey as string | undefined) ??
        (ruleId ? `RULE:${ruleId}` : `TIER:${faction}:${minTier}`);
      let next = recordManipulateSelectedRule(state, context.sourceInstanceId, ruleKey, api);
      if (ruleId) {
        next = grantTemporaryFactionRule(next, context.actor, {
          ruleId,
          faction,
          minTier,
          expiresOnEndOf: context.actor,
        });
      } else {
        next = grantTemporaryFactionRule(next, context.actor, {
          ruleId: `TIER:${faction}:${minTier}`,
          faction,
          minTier,
          expiresOnEndOf: context.actor,
        });
        for (const rid of ruleIds) {
          next = grantTemporaryFactionRule(next, context.actor, {
            ruleId: rid,
            faction,
            minTier,
            expiresOnEndOf: context.actor,
          });
        }
      }
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} E (Exh): gained ${String(op.payload?.label ?? ruleId ?? `${faction} [L${minTier}]`)} until next End phase!`
      );
    },
  },

  ZL030_MANIPULATE_E_EXH: {
    run: ({ state, remainingOps, context, api }) => {
      const oppId = api.otherPlayer(context.actor);
      const rules = getOpponentActivatableFactionRules(state.players[oppId], state).filter(
        (r) =>
          !isManipulateRuleBlockedConsecutiveTurn(
            state,
            context.sourceInstanceId,
            `RULE:${r.ruleId}`,
            api
          )
      );
      if (rules.length === 0) return state;
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} E (Exh) — Select Opponent Rule to Force`,
          description: `Choose an opponent activatable faction rule to force-activate when first available until ${state.players[context.actor].name}'s next End phase.`,
          options: rules.map((r) => ({
            label: r.label,
            ops: [
              {
                op: 'FACTION_CUSTOM',
                handlerId: 'ZL030_APPLY_FORCE',
                payload: { ruleId: r.ruleId, ruleKey: `RULE:${r.ruleId}`, label: r.label },
              },
            ],
          })),
          remainingOps,
          context,
        },
      };
    },
  },

  ZL030_APPLY_FORCE: {
    run: ({ state, op, context, api }) => {
      const ruleId = op.payload?.ruleId as FactionRuleActionId | undefined;
      if (!ruleId) return state;
      const ruleKey = (op.payload?.ruleKey as string | undefined) ?? `RULE:${ruleId}`;
      const withLock = recordManipulateSelectedRule(state, context.sourceInstanceId, ruleKey, api);
      const oppId = api.otherPlayer(context.actor);
      const opp = withLock.players[oppId];
      const next: MatchState = {
        ...withLock,
        players: {
          ...withLock.players,
          [oppId]: {
            ...opp,
            forcedOpponentRuleActivation: {
              ruleId,
              controller: context.actor,
              expiresOnEndOf: context.actor,
            },
          },
        },
      };
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} E (Exh): armed force-activation of ${String(op.payload?.label ?? ruleId)} on ${opp.name} until next End phase.`
      );
    },
  },
};

export const ZAL_CARDS: Record<string, CardScriptDefinition> = {
  [ZAL_GENERATOR_SPELL_CARD_ID]: {
    cardId: ZAL_GENERATOR_SPELL_CARD_ID,
    abilities: [
      {
        abilityId: 'zl-gen-spell-gr-use',
        label: 'G/R (Use): Destroy self → -1 Avg Cost on next play',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL_GEN_TOKEN_REDUCE' }],
      },
    ],
    hooks: {
      ignoreSlotLimit: () => true,
    },
  },

  ZL001: {
    cardId: 'ZL001',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL001_COPY_ALLY' }],
    hooks: {
      matchesAllNames: true,
    },
  },

  ZL002: {
    cardId: 'ZL002',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL002_PLAY_CHIMERA' }],
    hooks: {
      immuneToAllCardEffects: true,
    },
  },

  ZL003: {
    cardId: 'ZL003',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL003_PLAY_PURITY' }],
    hooks: {
      grantsPurityTokenPlay: true,
    },
    abilities: [
      {
        abilityId: 'zl003-hand-purity',
        label: '(Hand): Reveal to restore L1/L0 Void Cards as L0',
        activationType: 'HAND',
        allowedPhases: [],
        repliable: false,
        handCost: 'REVEAL_SELF',
        preValidate: ({ state, playerId }) => {
          const p = state.players[playerId];
          if (p.usedOncePerGameAbilityIds?.['zl003-hand-purity']) {
            return 'Experiment: Purity (Hand) has already been revealed this game.';
          }
          if (!Object.values(p.loyalty).every((v) => v <= 1)) {
            return 'Requires declaring no L2 or higher Loyalties.';
          }
          return null;
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL003_HAND_REVEAL' }],
      },
    ],
  },

  ZL004: {
    cardId: 'ZL004',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL004_GUARD_PLAY' }],
  },

  ZL005: {
    cardId: 'ZL005',
    abilities: [
      {
        abilityId: 'zl005-gr-use',
        label: 'G/R (Use): Reveal hand card & play without (Play) at -1 avg cost',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL005_MERCHANT_USE' }],
      },
    ],
  },

  ZL006: {
    cardId: 'ZL006',
    abilities: [
      {
        abilityId: 'zl006-gr-use',
        label: 'G/R (Use): Search deck for "Zal" minion → Hand',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          state.players[playerId].deck.some(
            (c) => isMinionCard(c) && cardMatchesNameSubstring(c, 'zal')
          )
            ? null
            : 'No minion with "Zal" in its name in deck.',
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL006_GUIDE_SEARCH' }],
      },
    ],
  },

  ZL007: {
    cardId: 'ZL007',
    abilities: [
      {
        abilityId: 'zl007-gr-use',
        label: 'G/R (Use): Heal target 2 missing HP',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'HEAL_TARGET_FULL', filter: 'ANY_TARGET', amount: 2 }],
      },
    ],
  },

  ZL008: {
    cardId: 'ZL008',
    abilities: [
      {
        abilityId: 'zl008-gr-use',
        label: 'G/R (Use): Banish L1/L0 card until next Start',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL008_BANISH_L0_L1' }],
      },
    ],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL_RETURN_BANISHED_ON_START' }],
    },
  },

  ZL009: {
    cardId: 'ZL009',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL009_SYMPATHIZER_PLAY' }],
  },

  ZL010: {
    cardId: 'ZL010',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL010_NOBLE_PLAY' }],
    abilities: [
      {
        abilityId: 'zl010-d-exh',
        label: 'D (Exh): Gain 3 HP',
        activationType: 'EXH',
        allowedPhases: ['D'],
        ops: [{ op: 'GAIN_SELF_HP', amount: 3 }],
      },
    ],
  },

  ZL011: {
    cardId: 'ZL011',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL011_ERASER_PLAY' }],
    phaseAuto: {
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL011_ERASER_E_AUTO' }],
    },
  },

  ZL012: {
    cardId: 'ZL012',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL012_MYSTIC_PLAY' }],
  },

  ZL013: {
    cardId: 'ZL013',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL013_BARRACKS_PLAY' }],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL013_BARRACKS_PLAY' }],
    },
  },

  ZL014: {
    cardId: 'ZL014',
    hooks: {
      getSlotGrantDelta: () => ({ front: 1, back: 1 }),
    },
  },

  ZL015: {
    cardId: 'ZL015',
    abilities: [
      {
        abilityId: 'zl015-e-exh',
        label: 'E (Exh): Banish a minion until next Start',
        activationType: 'EXH',
        allowedPhases: ['E'],
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL015_BANISH_MINION' }],
      },
    ],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL_RETURN_BANISHED_ON_START', payload: { exhaustSelf: true } }],
    },
    hooks: {
      doesNotBlockFront: true,
      cannotBeAttacked: true,
    },
  },

  ZL016: {
    cardId: 'ZL016',
    phaseAuto: {
      S: [{ op: 'GAIN_PLAYER_HP', amount: 1, target: 'actor' }],
    },
    abilities: [
      {
        abilityId: 'zl016-g-exh',
        label: 'G (Exh): Discard 1, then Draw 1',
        activationType: 'EXH',
        allowedPhases: ['G'],
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL016_MONUMENT_G' }],
      },
      {
        abilityId: 'zl016-c-exh',
        label: 'C (Exh): Deal 1 DMG to card (or Discard 1 → 1 DMG to player)',
        activationType: 'EXH',
        allowedPhases: ['C'],
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL016_MONUMENT_C' }],
      },
      {
        abilityId: 'zl016-r-exh',
        label: 'R (Exh): Bottom of discard → bottom of deck',
        activationType: 'EXH',
        allowedPhases: ['R'],
        preValidate: ({ state, playerId }) =>
          state.players[playerId].discard.length > 0 ? null : 'Discard pile is empty.',
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL016_MONUMENT_R' }],
      },
    ],
  },

  ZL017: {
    cardId: 'ZL017',
    hooks: {
      modifyGlobalBoardAtk: ({ self, target }) => {
        if (self.row !== 'front') return 0;
        return cardHasFaction(target.card, 'Zal') ? 0 : -1;
      },
      modifyGlobalCardSpd: ({ self, card }) => {
        if (self.row !== 'back') return 0;
        return cardHasFaction(card, 'Zal') ? 0 : -1;
      },
    },
  },

  ZL018: {
    cardId: 'ZL018',
    phaseAuto: {
      D: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL018_GENERATOR_D_AUTO' }],
    },
  },

  ZL019: {
    cardId: 'ZL019',
    abilities: [
      {
        abilityId: 'zl019-c-exh',
        label: 'C (Exh): Unexhaust 2 HP cards & force duel',
        activationType: 'EXH',
        allowedPhases: ['C'],
        preValidate: ({ state }) => {
          let hpCards = 0;
          for (const pid of ['P1', 'P2'] as PlayerId[]) {
            for (const b of [...state.players[pid].frontSlots, ...state.players[pid].backSlots]) {
              if (b && getEffectiveBoardHp(b) !== null) hpCards += 1;
            }
          }
          return hpCards >= 2 ? null : 'Requires at least 2 cards with HP on the field.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL019_ARENA_DUEL' }],
      },
    ],
  },

  ZL020: {
    cardId: 'ZL020',
    abilities: [
      {
        abilityId: 'zl020-s-exh',
        label: 'S (Exh): Reveal X opp hand cards until EOT',
        activationType: 'EXH',
        allowedPhases: ['S'],
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL020_WATCHTOWER_S_REVEAL' }],
      },
      {
        abilityId: 'zl020-e-exh',
        label: 'E (Exh): Deal 2-X DMG to a card',
        activationType: 'EXH',
        allowedPhases: ['E'],
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL020_WATCHTOWER_E_DMG' }],
      },
    ],
    hooks: {
      onIncomingDamage: ({ state, self, options }) => {
        if (options?.isBackSource === true && options?.sourceInstanceId !== self.instanceId) {
          return { state, handled: true, destroyed: false, dealt: 0 };
        }
        return { state, handled: false, destroyed: false, dealt: 0 };
      },
    },
  },

  ZL021: {
    cardId: 'ZL021',
    abilities: [
      {
        abilityId: 'zl021-e-exh',
        label: 'E (Exh): Move card to empty slot on same field',
        activationType: 'EXH',
        allowedPhases: ['E'],
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL021_TELEPORTER_MOVE' }],
      },
    ],
  },

  ZL022: {
    cardId: 'ZL022',
    onPlay: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
    phaseAuto: {
      D: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
    },
  },

  ZL023: {
    cardId: 'ZL023',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL023_SUMMON_PLAY' }],
    phaseAuto: {
      D: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL023_SUMMON_PLAY' }],
    },
  },

  ZL024: {
    cardId: 'ZL024',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL024_SEAL_PLAY' }],
    abilities: [
      {
        abilityId: 'zl024-d-use',
        label: 'D (Use): Discard 1 → Swap banished spell',
        activationType: 'USE',
        allowedPhases: ['D'],
        opt: true,
        preValidate: ({ state, playerId, card }) => {
          if (state.players[playerId].hand.length < 1) {
            return 'Requires 1 card in hand to discard.';
          }
          const allBoard = [
            ...state.players.P1.frontSlots,
            ...state.players.P1.backSlots,
            ...state.players.P2.frontSlots,
            ...state.players.P2.backSlots,
          ];
          const hasBanished = allBoard.some(
            (b) =>
              b !== null &&
              b.controller === playerId &&
              !isBoardCardInactive(b) &&
              (b.card.id === card.id ||
                b.copiedEffectCard?.id === card.id ||
                b.absorbedCards.some((a) => a.allEffectsAsGene && a.card.id === card.id)) &&
              b.banishedUnder.length > 0
          );
          if (!hasBanished) {
            return 'Seal has no banished spell underneath to swap.';
          }
          const hasOtherSpell = (['P1', 'P2'] as PlayerId[]).some((pid) =>
            [...state.players[pid].frontSlots, ...state.players[pid].backSlots].some(
              (b) =>
                b !== null &&
                !isBoardCardInactive(b) &&
                isSpellCard(b.card) &&
                b.card.id !== 'ZL024' &&
                !isSlotLocked(state, pid, b.row, b.slotIndex)
            )
          );
          return hasOtherSpell ? null : 'No other eligible spell on the field to swap with.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL024_SEAL_SWAP' }],
      },
    ],
  },

  ZL025: {
    cardId: 'ZL025',
    onPlay: [
      {
        op: 'CHOOSE_ONE',
        promptTitle: 'Strengthen — +1 ATK or +1 HP',
        options: [
          {
            label: 'Increase ATK of a card by 1',
            ops: [{ op: 'MODIFY_TARGET_ATK', delta: 1, filter: 'ANY_BOARD_CARD', maxTargets: 1 }],
          },
          {
            label: 'Increase HP of a card by 1',
            ops: [{ op: 'GAIN_TARGET_HP', amount: 1, filter: 'ANY_BOARD_CARD' }],
          },
        ],
      },
    ],
    phaseAuto: {
      D: [
        {
          op: 'CHOOSE_ONE',
          promptTitle: 'Strengthen D (Auto) — +1 ATK or +1 HP',
          options: [
            {
              label: 'Increase ATK of a card by 1',
              ops: [{ op: 'MODIFY_TARGET_ATK', delta: 1, filter: 'ANY_BOARD_CARD', maxTargets: 1 }],
            },
            {
              label: 'Increase HP of a card by 1',
              ops: [{ op: 'GAIN_TARGET_HP', amount: 1, filter: 'ANY_BOARD_CARD' }],
            },
          ],
        },
      ],
    },
  },

  ZL026: {
    cardId: 'ZL026',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL026_STALL_PLAY' }],
    phaseAuto: {
      D: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL026_STALL_D_AUTO' }],
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL026_STALL_E_AUTO' }],
    },
  },

  ZL027: {
    cardId: 'ZL027',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL027_ACQUIRE_PLAY' }],
    abilities: [
      {
        abilityId: 'zl027-d-use',
        label: 'D (Use): Discard 1 → Trigger Acquire (Play)',
        activationType: 'USE',
        allowedPhases: ['D'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          state.players[playerId].hand.length >= 1 ? null : 'Requires 1 card in hand to discard.',
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL027_D_USE' }],
      },
    ],
  },

  ZL028: {
    cardId: 'ZL028',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL028_OUTLAW_PLAY' }],
    abilities: [
      {
        abilityId: 'zl028-r-exh',
        label: 'R (Exh): Discard 1 → Prevent L3 rules of named faction',
        activationType: 'EXH',
        allowedPhases: ['R'],
        preValidate: ({ state, playerId }) =>
          state.players[playerId].hand.length >= 1 ? null : 'Requires 1 card in hand to discard.',
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL028_OUTLAW_R_EXH' }],
      },
    ],
    hooks: {
      onBeforeLeaveField: ({ state, self }) => clearSuppressedFactionTiersBySource(state, self.instanceId),
    },
  },

  ZL029: {
    cardId: 'ZL029',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL029_SUBJUGATE_PLAY' }],
  },

  ZL030: {
    cardId: 'ZL030',
    abilities: [
      {
        abilityId: 'zl030-e-exh',
        label: 'E (Exh): Select opponent rule to force-activate until next End',
        activationType: 'EXH',
        allowedPhases: ['E'],
        preValidate: ({ state, playerId, sourceInstanceId }) => {
          const oppId = playerId === 'P1' ? 'P2' : 'P1';
          const rules = getOpponentActivatableFactionRules(state.players[oppId], state);
          if (rules.length === 0) {
            return 'Opponent has no activatable faction rules.';
          }
          if (sourceInstanceId) {
            const found = state.players.P1.frontSlots
              .concat(state.players.P1.backSlots, state.players.P2.frontSlots, state.players.P2.backSlots)
              .find((b) => b?.instanceId === sourceInstanceId);
            const lastKey = found?.customStringFlags?.manipulateLastRuleKey;
            const remEnds = found?.customCounters?.manipulateLockEndsRemaining;
            const lastTurn = found?.customCounters?.manipulateLastTurn;
            const lockActive =
              Boolean(lastKey) &&
              (remEnds === 0 ||
                (remEnds === 1 &&
                  lastTurn !== undefined &&
                  (state.turnNumber === lastTurn + 1 || state.turnNumber === lastTurn + 2)));
            if (lockActive && rules.every((r) => `RULE:${r.ruleId}` === lastKey)) {
              return 'Cannot select the same faction rule effect two turns in a row.';
            }
          }
          return null;
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL030_MANIPULATE_E_EXH' }],
      },
      {
        abilityId: 'zl030-e-gain-exh',
        label: 'E (Exh): Gain an opponent faction rule until next End',
        activationType: 'EXH',
        allowedPhases: ['E'],
        preValidate: ({ state, playerId, sourceInstanceId }) => {
          const oppId = playerId === 'P1' ? 'P2' : 'P1';
          const activatable = getOpponentActivatableFactionRules(state.players[oppId], state);
          const tiers = getOpponentPassiveOrAutoFactionTiers(state, oppId);
          const allKeys = [
            ...activatable.map((r) => `RULE:${r.ruleId}`),
            ...tiers.map((t) => `TIER:${t.faction}:${t.tier}`),
          ];
          if (allKeys.length === 0) {
            return 'Opponent has no faction rules to gain.';
          }
          if (sourceInstanceId) {
            const found = state.players.P1.frontSlots
              .concat(state.players.P1.backSlots, state.players.P2.frontSlots, state.players.P2.backSlots)
              .find((b) => b?.instanceId === sourceInstanceId);
            const lastKey = found?.customStringFlags?.manipulateLastRuleKey;
            const remEnds = found?.customCounters?.manipulateLockEndsRemaining;
            const lastTurn = found?.customCounters?.manipulateLastTurn;
            const lockActive =
              Boolean(lastKey) &&
              (remEnds === 0 ||
                (remEnds === 1 &&
                  lastTurn !== undefined &&
                  (state.turnNumber === lastTurn + 1 || state.turnNumber === lastTurn + 2)));
            if (lockActive && allKeys.every((k) => k === lastKey)) {
              return 'Cannot select the same faction rule effect two turns in a row.';
            }
          }
          return null;
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'ZL030_MANIPULATE_GAIN_E_EXH' }],
      },
    ],
  },
};

ZAL_CUSTOM_OPS.ZL015_BANISH_MINION = {
  run: ({ state, op, remainingOps, context, api }) => {
    const cands = api.collectTargetCandidates(state, 'ANY_MINION', context).filter((c) => {
      if (c.ref.kind !== 'BOARD_CARD') return false;
      const f = api.findBoardInstance(state, c.ref.instanceId);
      return Boolean(f && !isSlotLocked(state, f.playerId, f.row, f.slotIndex));
    });
    return api.promptZoneSelection(
      state,
      op,
      remainingOps,
      context,
      cands,
      'no minion on the field to banish.'
    ).state;
  },
  applyTargets: ({ state, refs, context, api }) => {
    const ref = refs[0];
    if (!ref || ref.kind !== 'BOARD_CARD' || !context.sourceInstanceId) return state;
    const res = removeBoardCardForNonDestroyLeave(
      state,
      ref.instanceId,
      `${context.sourceCard.name} E (Exh) banish`,
      api,
      { destroyerInstanceId: context.sourceInstanceId }
    );
    if (!res.removed) return res.state;
    const found = res.removed;
    const rawCard = found.instance.mimicOriginalCard ?? found.instance.card;
    const baseCard: CardDefinition = {
      ...rawCard,
      originalOwner: rawCard.originalOwner ?? found.instance.owner,
    };
    const next = api.updateBoardInstance(res.state, context.sourceInstanceId, (inst) => ({
      ...inst,
      banishedUnder: [
        ...inst.banishedUnder,
        {
          card: baseCard,
          originalOwner: found.playerId,
          originalRow: found.row,
          originalSlotIndex: found.slotIndex,
          returnAtNextEnd: false,
        },
      ],
    }));
    return api.pushEvent(
      next,
      context.actor,
      'EFFECT',
      `${context.sourceCard.name} E (Exh): banished ${baseCard.name} until next Start phase.`
    );
  },
};
