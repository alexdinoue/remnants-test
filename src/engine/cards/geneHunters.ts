import {
  describeUniqueConflict,
  findAllControlledUniqueConflicts,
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
  payOutsideFieldPlayDiscardTax,
  removeFromShelterLists,
  revertCardToOriginalFace,
  sendCardToDiscard,
} from '../board';
import { areInstanceGeneEffectsSuppressed, getCardScript, getEffectiveHooksForInstance } from './index';
import { releaseBanishedUnder } from '../damage';
import { shuffleCards } from '../decks';
import { hasFactionAccess } from '../factionAccess';
import {
  cardHasFaction,
  cardMatchesName,
  doesCardIgnoreSlotLimit,
  doesInstanceIgnoreSlotLimit,
  getEffectiveSpdInState,
  getRowSlotCapacity,
  instIsBuilding,
  instIsMinion,
  instIsSpell,
  isCardUnique,
  isMinionCard,
} from '../factions';
import {
  absorbTargetOntoHost,
  buildAbsorbedEntry,
  collectOpenUnlockedSlots,
  consumeAttachedCards,
  findOpenUnlockedSlot,
  fireOnCardAbsorbedHooks,
  fireOnCardMovedHooks,
  getAbsorbableUnitCountForInstance,
  makeHuskCardDefinition,
  notifyBoardCardPlayed,
  playCardAsHusk,
} from '../geneHunters';
import type {
  AbsorbedCardEntry,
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

function highestCardStat(card: CardDefinition): number {
  return Math.max(card.atk ?? 0, card.hp ?? 0, card.spd ?? 0, card.dur ?? 0);
}

function highestBoardInstanceStat(state: MatchState, inst: BoardCardInstance): number {
  const atk =
    inst.currentAtk !== null
      ? Math.max(0, getEffectiveBoardAtk(state, inst.controller, inst) ?? 0)
      : 0;
  const hp = inst.currentHp !== null ? Math.max(0, getEffectiveBoardHp(inst) ?? 0) : 0;
  const dur = inst.currentDur !== null ? Math.max(0, inst.currentDur) : 0;
  const spd =
    inst.card.spd !== null
      ? Math.max(0, getEffectiveSpdInState(state, inst.card, inst.controller, inst))
      : 0;
  return Math.max(atk, hp, dur, spd);
}

function tryTriggerGh003LeaveTransfer(
  state: MatchState,
  self: BoardCardInstance,
  owner: PlayerId,
  api: EngineOpsApi
): { state: MatchState; triggered: boolean } {
  if (self.customFlags?.latentObliteratingSelf || state.pendingPrompt) {
    return { state, triggered: false };
  }
  const optKey = `gh003:leave:${self.instanceId}`;
  if ((state.players[owner].optUsed[optKey] ?? 0) >= 1) {
    return { state, triggered: false };
  }
  const hasOtherOwn = getAllControlledInstances(state, owner).some(
    (b) => b.instanceId !== self.instanceId && !isBoardCardInactive(b)
  );
  if (!hasOtherOwn) return { state, triggered: false };
  const nextState: MatchState = {
    ...state,
    players: {
      ...state.players,
      [owner]: {
        ...state.players[owner],
        optUsed: { ...state.players[owner].optUsed, [optKey]: 1 },
      },
    },
  };
  const prompted = api.runEffectOps(
    nextState,
    [{ op: 'FACTION_CUSTOM', handlerId: 'GH003_LEAVE_TRANSFER', label: 'Transfer stats & obliterate' }],
    { actor: owner, sourceCard: self.card, sourceInstanceId: self.instanceId }
  );
  return {
    state: prompted,
    triggered: Boolean(prompted.pendingPrompt || !api.findBoardInstance(prompted, self.instanceId)),
  };
}

function promptGh006OrderNext(
  state: MatchState,
  remainingCards: CardDefinition[],
  orderedTopSoFar: CardDefinition[],
  context: EffectContext,
  api: EngineOpsApi
): MatchState {
  const pos = orderedTopSoFar.length + 1;
  const candidates: PromptCandidate[] = remainingCards.map((c, index) => ({
    id: `deck:${index}`,
    label: c.name,
    sublabel: `${c.type} · Cost ${c.cost || '0'} (place #${pos} from top)`,
    ref: { kind: 'DECK_INDEX', index },
  }));
  return api.promptZoneSelection(
    state,
    {
      op: 'FACTION_CUSTOM',
      handlerId: 'GH006_ORDER_REMAINING',
      payload: { remainingCards, orderedTopSoFar },
    },
    [],
    context,
    candidates,
    'no remaining cards to order.',
    {
      minTargets: 1,
      maxTargets: 1,
      title: `${context.sourceCard.name} — Order Top of Deck (#${pos} from top)`,
      description: `Choose which remaining card to place #${pos} from the top of your deck.`,
    }
  ).state;
}

const gh009OnAbsorbedOrphanedOrConsumed: NonNullable<
  CardScriptDefinition['hooks']
>['onAbsorbedCardOrphanedOrConsumed'] = ({ state, hostController, absorbedCard, api }) => {
  let next = state;
  for (let i = 0; i < 2; i++) {
    const p = next.players[hostController];
    if (p.deck.length === 0) break;
    if (hasOutsideFieldPlayDiscardTax(next, hostController) && p.hand.length === 0) break;
    const [top, ...rest] = p.deck;
    if (top.faceState === 'VOID') break;
    const open = findOpenUnlockedSlot(next, hostController, ['front', 'back']);
    if (!open) break;
    next = {
      ...next,
      players: { ...next.players, [hostController]: { ...p, deck: rest } },
    };
    if (rest.length === 0) {
      next = api.checkDeckEmptiedHooks(next, hostController);
    }
    next = playCardAsHusk(next, hostController, top, {
      row: open.row,
      slotIndex: open.slotIndex,
      reason: `${absorbedCard.name} (Failed Merge Gene)`,
      api,
    }).state;
  }
  return next;
};

function getAllControlledInstances(state: MatchState, controller: PlayerId): BoardCardInstance[] {
  const res: BoardCardInstance[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (const inst of [...p.frontSlots, ...p.backSlots]) {
      if (inst && inst.controller === controller) res.push(inst);
    }
  }
  return res;
}

function playCardFreeOntoBoard(
  state: MatchState,
  actor: PlayerId,
  rawCard: CardDefinition,
  preferredRow: BoardRow,
  slotIndex: number,
  api: Parameters<CustomOpHandler['run']>[0]['api'],
  cardCatalog?: Map<string, CardDefinition>,
  options?: {
    absorbedOnPlay?: AbsorbedCardEntry[];
    remainingOps?: EffectOp[];
    context?: Parameters<CustomOpHandler['run']>[0]['context'];
  }
): { state: MatchState; inst: BoardCardInstance | null } {
  const p = state.players[actor];
  const card: CardDefinition = { ...rawCard, isMpCard: false };
  const trueOwner = card.originalOwner ?? actor;
  const exhausted = isMinionCard(card);
  const customFlags: Record<string, boolean> = {
    playedForFree: true,
    ...(card.faceState === 'DRONE' ? { ignoreFrontCap: true } : {}),
  };

  // Keyword #66 (Unique): show standard Unique conflict prompt instead of silently placing/destroying
  const uniqueConflicts = isCardUnique(card)
    ? findAllControlledUniqueConflicts(state, actor, card)
    : [];
  if (uniqueConflicts.length > 0) {
    const lockedConflict = uniqueConflicts.find((c) =>
      isSlotLocked(state, c.playerId, c.row, c.slotIndex)
    );
    if (lockedConflict) {
      let destroyed = sendCardToDiscard(state, actor, {
        ...card,
        originalOwner: trueOwner,
        destroyedBeforeDiscard: true,
      });
      for (const abs of options?.absorbedOnPlay ?? []) {
        const orphanCard = abs.faceDownHusk
          ? {
              ...abs.card,
              originalFace: abs.card.originalFace ?? abs.card,
              faceState: 'HUSK' as const,
            }
          : abs.card;
        destroyed = orphanCardsForPlayer(destroyed, abs.originalOwner, [orphanCard], {
          reason: `${card.name} Unique conflict`,
        });
      }
      destroyed = api.pushEvent(
        destroyed,
        actor,
        'RESOLVE',
        `Unique rule: existing ${lockedConflict.instance.card.name} is in a locked slot — incoming ${card.name} was destroyed before (Play) effects.`
      );
      return { state: destroyed, inst: null };
    }
    const copy = describeUniqueConflict(card, uniqueConflicts, 'play');
    const baseDirectOp = {
      op: 'UNIQUE_RESOLVE_DIRECT' as const,
      existingInstanceId: uniqueConflicts[0].instance.instanceId,
      existingInstanceIds: uniqueConflicts.map((c) => c.instance.instanceId),
      placementKind: 'FREE_PLAY' as const,
      owner: actor,
      trueOwner,
      actor,
      card,
      destRow: preferredRow,
      exhausted,
      customFlags,
      absorbedOnPlay: options?.absorbedOnPlay,
    };
    return {
      state: {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: actor,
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
          remainingOps: options?.remainingOps ?? [],
          context: options?.context ?? {
            actor,
            sourceCard: card,
            sourceInstanceId: null,
          },
        },
      },
      inst: null,
    };
  }

  const ignoresLimit = doesCardIgnoreSlotLimit(card, preferredRow, customFlags);

  let nextSlots: Array<BoardCardInstance | null>;
  let resolvedSlotIndex = slotIndex;
  if (ignoresLimit) {
    const ov = findOrExpandOverflowSlot(state, actor, preferredRow);
    nextSlots = ov.nextSlots;
    resolvedSlotIndex = ov.slotIndex;
  } else {
    nextSlots = preferredRow === 'front' ? [...p.frontSlots] : [...p.backSlots];
    while (nextSlots.length <= resolvedSlotIndex) {
      nextSlots.push(null);
    }
  }

  const inst = api.makeBoardInstance(
    `inst-${state.nextInstanceSeq}`,
    card,
    actor,
    preferredRow,
    resolvedSlotIndex,
    exhausted,
    {
      owner: trueOwner,
      controller: actor,
      customFlags,
      absorbedCards: options?.absorbedOnPlay ? [...options.absorbedOnPlay] : [],
    }
  );
  nextSlots[resolvedSlotIndex] = inst;
  let next: MatchState = {
    ...state,
    nextInstanceSeq: state.nextInstanceSeq + 1,
    cardsPlayedThisTurn: (state.cardsPlayedThisTurn ?? 0) + 1,
    players: {
      ...state.players,
      [actor]: {
        ...p,
        frontSlots: preferredRow === 'front' ? nextSlots : p.frontSlots,
        backSlots: preferredRow === 'back' ? nextSlots : p.backSlots,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, actor);
  const liveInst = findBoardInstance(next, inst.instanceId)?.instance ?? inst;
  next = api.pushEvent(
    next,
    actor,
    'RESOLVE',
    `Played ${card.name} for free into ${preferredRow} Slot ${liveInst.slotIndex + 1}.`
  );
  for (const a of options?.absorbedOnPlay ?? []) {
    next = fireOnCardAbsorbedHooks(next, liveInst.instanceId, a.card, api);
  }
  next = notifyBoardCardPlayed(next, actor, liveInst, api);
  const script = getCardScript(card);
  if (script?.onPlay && script.onPlay.length > 0 && !next.pendingPrompt) {
    next = api.runEffectOps(
      next,
      script.onPlay,
      { actor, sourceCard: card, sourceInstanceId: liveInst.instanceId },
      cardCatalog
    );
  }
  return { state: next, inst: liveInst };
}

function pickBestRowForCard(state: MatchState, playerId: PlayerId, card: CardDefinition): { row: BoardRow; slotIndex: number } | null {
  const allowedRows: BoardRow[] =
    card.region === 'Front' || card.region === 'Future'
      ? ['front']
      : card.region === 'Back' || card.region === 'Past'
        ? ['back']
        : ['front', 'back'];
  for (const row of allowedRows) {
    if (doesCardIgnoreSlotLimit(card, row)) {
      const ov = findOrExpandOverflowSlot(state, playerId, row);
      return { row, slotIndex: ov.slotIndex };
    }
  }
  return findOpenUnlockedSlot(state, playerId, allowedRows);
}

function isContributingGeneEffect(host: BoardCardInstance, entry: AbsorbedCardEntry): boolean {
  if (entry.faceDownHusk) return false;
  if (areInstanceGeneEffectsSuppressed(host)) return false;
  const sc = getCardScript(entry.card);
  if (!sc) return false;
  if (sc.gene && (sc.gene.abilities?.length || sc.gene.phaseAuto || sc.gene.hooks)) return true;
  if (entry.allEffectsAsGene && (sc.abilities?.length || sc.phaseAuto || sc.hooks || sc.onPlay?.length)) {
    return true;
  }
  return false;
}

function hasActiveGeneFromCard(state: MatchState, controller: PlayerId, cardId: string): number {
  let count = 0;
  for (const inst of getAllControlledInstances(state, controller)) {
    if (inst.effectsDisabled || areInstanceGeneEffectsSuppressed(inst)) continue;
    for (const entry of inst.absorbedCards ?? []) {
      if (entry.faceDownHusk) continue;
      if (entry.card.id === cardId) count += 1;
    }
  }
  return count;
}

export const GENE_HUNTERS_CUSTOM_OPS: Record<string, CustomOpHandler> = {
  /* ---------------- Faction Rules ---------------- */
  GENE_RULE_HAND_TO_HUSK: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const cand = candidates.find((c) => c.id === selectedIds[0]);
      if (!cand || cand.ref.kind !== 'HAND_INDEX') return state;
      const actor = continuation.context.actor;
      const p = state.players[actor];
      const handIdx = cand.ref.index;
      if (handIdx < 0 || handIdx >= p.hand.length) return state;
      const card = p.hand[handIdx];
      if (card.faceState === 'VOID') {
        return api.pushEvent(state, actor, 'ERROR', 'Void Cards cannot be turned into Husks.');
      }
      const huskCard = makeHuskCardDefinition(card, card.originalOwner ?? actor);
      const nextHand = p.hand.map((c, i) => (i === handIdx ? huskCard : c));
      const next: MatchState = {
        ...state,
        players: { ...state.players, [actor]: { ...p, hand: nextHand } },
      };
      return api.pushEvent(
        next,
        actor,
        'EFFECT',
        `${p.name} flipped ${card.name} into a Husk in hand (0/1 DUR 1 HySpell, Cost 0).`
      );
    },
  },

  GENE_RULE_ABSORB_HOST: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates }) => {
      const cand = candidates.find((c) => c.id === selectedIds[0]);
      if (!cand || cand.ref.kind !== 'BOARD_CARD') return state;
      const hostId = cand.ref.instanceId;
      const actor = continuation.context.actor;
      const targetCands: PromptCandidate[] = [];
      for (const inst of getAllControlledInstances(state, actor)) {
        if (inst.instanceId === hostId) continue;
        targetCands.push({
          id: `board:${inst.instanceId}`,
          label: `${inst.card.name} (${inst.row} #${inst.slotIndex + 1})`,
          sublabel: `${inst.absorbedCards.length} absorbed`,
          ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
        });
      }
      if (targetCands.length === 0) return state;
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: actor,
          title: 'Gene Hunters G/R (Use) — Choose Card to Absorb',
          description: 'Select the controlled card (and its attached cards) to Absorb onto the chosen host.',
          minTargets: 1,
          maxTargets: 1,
          candidates: targetCands,
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'GENE_RULE_ABSORB_TARGET',
            sourceInstanceId: hostId,
            context: continuation.context,
          },
        },
      };
    },
  },

  GENE_RULE_ABSORB_TARGET: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const cand = candidates.find((c) => c.id === selectedIds[0]);
      const hostId = continuation.sourceInstanceId;
      if (!cand || cand.ref.kind !== 'BOARD_CARD' || !hostId) return state;
      return absorbTargetOntoHost(
        state,
        cand.ref.instanceId,
        hostId,
        { reason: 'Gene Hunters G/R (Use)' },
        api
      ).state;
    },
  },

  GENE_RULE_MOVE_CARD: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates }) => {
      const cand = candidates.find((c) => c.id === selectedIds[0]);
      if (!cand || cand.ref.kind !== 'BOARD_CARD') return state;
      const actor = continuation.context.actor;
      const openSlots = collectOpenUnlockedSlots(state, actor, ['front', 'back']);
      if (openSlots.length === 0) return state;
      const slotCands: PromptCandidate[] = openSlots.map((s) => ({
        id: `slot:${actor}:${s.row}:${s.slotIndex}`,
        label: `${s.row === 'front' ? 'Front' : 'Back'} Slot ${s.slotIndex + 1}`,
        sublabel: 'Open unlocked slot',
        ref: { kind: 'BOARD_SLOT', owner: actor, row: s.row, slotIndex: s.slotIndex },
      }));
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_COST_CARDS',
          player: actor,
          title: 'Gene Hunters L3 — Choose Destination Slot',
          description: 'Select an open Front or Back slot to move the card into.',
          minTargets: 1,
          maxTargets: 1,
          candidates: slotCands,
          continuation: {
            kind: 'FACTION_CUSTOM',
            handlerId: 'GENE_RULE_MOVE_DEST',
            sourceInstanceId: cand.ref.instanceId,
            context: continuation.context,
          },
        },
      };
    },
  },

  GENE_RULE_MOVE_DEST: {
    run: ({ state }) => state,
    completeCost: ({ state, continuation, selectedIds, candidates, api }) => {
      const cand = candidates.find((c) => c.id === selectedIds[0]);
      const movedId = continuation.sourceInstanceId;
      if (!cand || cand.ref.kind !== 'BOARD_SLOT' || !movedId) return state;
      const found = api.findBoardInstance(state, movedId);
      if (!found || found.playerId !== cand.ref.owner) return state;
      if (
        isSlotLocked(state, found.playerId, found.row, found.slotIndex) ||
        isSlotLocked(state, cand.ref.owner, cand.ref.row, cand.ref.slotIndex)
      ) {
        return state;
      }
      const p = state.players[cand.ref.owner];
      const nextFront = [...p.frontSlots];
      const nextBack = [...p.backSlots];
      if (found.row === 'front') nextFront[found.slotIndex] = null;
      else nextBack[found.slotIndex] = null;

      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [cand.ref.owner]: {
            ...p,
            frontSlots: nextFront,
            backSlots: nextBack,
          },
        },
      };
      next = normalizePlayerBoardSlots(next, cand.ref.owner);

      const destP = next.players[cand.ref.owner];
      const isNonSlot = doesInstanceIgnoreSlotLimit(found.instance, cand.ref.row);
      let destSlots: Array<BoardCardInstance | null>;
      let destSlotIdx = cand.ref.slotIndex;
      if (isNonSlot) {
        const ov = findOrExpandOverflowSlot(next, cand.ref.owner, cand.ref.row);
        destSlots = ov.nextSlots;
        destSlotIdx = ov.slotIndex;
      } else {
        destSlots = cand.ref.row === 'front' ? [...destP.frontSlots] : [...destP.backSlots];
        while (destSlots.length <= destSlotIdx) {
          destSlots.push(null);
        }
      }

      const movedInst: BoardCardInstance = {
        ...found.instance,
        row: cand.ref.row,
        slotIndex: destSlotIdx,
      };
      destSlots[destSlotIdx] = movedInst;

      next = {
        ...next,
        players: {
          ...next.players,
          [cand.ref.owner]: {
            ...destP,
            frontSlots: cand.ref.row === 'front' ? destSlots : destP.frontSlots,
            backSlots: cand.ref.row === 'back' ? destSlots : destP.backSlots,
            optUsed: { ...destP.optUsed, [`GENE_L3_MOVE:${movedId}`]: 1 },
          },
        },
      };
      next = normalizePlayerBoardSlots(next, cand.ref.owner);
      const liveMoved = findBoardInstance(next, movedId)?.instance ?? movedInst;
      next = api.pushEvent(
        next,
        continuation.context.actor,
        'EFFECT',
        `Gene Hunters L3 G/R (Use): moved ${liveMoved.card.name} to ${cand.ref.row} Slot ${liveMoved.slotIndex + 1}.`
      );
      return fireOnCardMovedHooks(next, movedId, api);
    },
  },

  /* ---------------- Shared Helpers ---------------- */
  GH_CONSUME_THEN: {
    run: ({ state, op, remainingOps, context, cardCatalog, api }) => {
      if (!context.sourceInstanceId) return state;
      const count = Number(op.payload?.count ?? 1);
      const thenOps = (op.payload?.thenOps as EffectOp[] | undefined) ?? [];
      const failOps = (op.payload?.failOps as EffectOp[] | undefined) ?? [];
      const res = consumeAttachedCards(state, context.sourceInstanceId, count, {
        reason: context.sourceCard.name,
        api,
      });
      if (!res.success) {
        if (failOps.length > 0) {
          return api.runEffectOps(res.state, [...failOps, ...remainingOps], context, cardCatalog);
        }
        return api.pushEvent(
          res.state,
          context.actor,
          'ERROR',
          `${context.sourceCard.name}: needed Consume ${count}, insufficient attached cards.`
        );
      }
      if (thenOps.length > 0) {
        return api.runEffectOps(res.state, [...thenOps, ...remainingOps], context, cardCatalog);
      }
      return res.state;
    },
  },

  GH_RAISE_TARGET_HP: {
    run: ({ state, op, remainingOps, context, api }) => {
      const amount = Number(op.payload?.amount ?? 1);
      const candidates = api.collectTargetCandidates(state, 'ANY_TARGET', context, {
        requireHpStat: true,
        isDamageEffect: false,
      });
      const res = api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no legal target with HP available.',
        {
          title: `${context.sourceCard.name} — Raise HP by +${amount}`,
          description: `Choose a card or player to gain +${amount} HP.`,
        }
      );
      return res.state;
    },
    applyTargets: ({ state, op, refs, context, api }) => {
      const amount = Number(op.payload?.amount ?? 1);
      const ref = refs[0];
      if (!ref) return state;
      if (ref.kind === 'PLAYER') {
        const tp = state.players[ref.playerId];
        const newLife = tp.life + amount;
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [ref.playerId]: { ...tp, life: newLife, maxLife: Math.max(tp.maxLife, newLife) },
          },
        };
        return api.pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: raised ${tp.name}'s HP by +${amount} (${tp.life} → ${newLife}).`
        );
      }
      if (ref.kind === 'BOARD_CARD') {
        const found = api.findBoardInstance(state, ref.instanceId);
        if (!found || found.instance.currentHp === null) return state;
        const newHp = found.instance.currentHp + amount;
        const newMax = Math.max(found.instance.maxHp ?? newHp, newHp);
        const next = api.updateBoardInstance(state, ref.instanceId, (inst) => ({
          ...inst,
          currentHp: newHp,
          maxHp: newMax,
        }));
        return api.pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: raised ${found.instance.card.name}'s HP by +${amount} (now ${newHp}).`
        );
      }
      return state;
    },
  },

  GH_SELF_HEAL: {
    run: ({ state, op, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.currentHp === null) return state;
      const amount = Number(op.payload?.amount ?? 1);
      const maxHp = found.instance.maxHp ?? found.instance.card.hp ?? found.instance.currentHp;
      const healed = Math.min(amount, Math.max(0, maxHp - found.instance.currentHp));
      if (healed <= 0) return state;
      const nextHp = found.instance.currentHp + healed;
      const next = api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentHp: nextHp,
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name}: healed ${healed} missing HP (${found.instance.currentHp} → ${nextHp}/${maxHp}).`
      );
    },
  },

  /* ---------------- Card-Specific Custom Ops ---------------- */
  GH002_E_ABSORB_DISCARD_HUSK: {
    run: ({ state, op, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const actor = state.players[context.actor];
      const candidates: PromptCandidate[] = [];
      actor.discard.forEach((c, index) => {
        if (c.faceState === 'VOID') return;
        candidates.push({
          id: `disc:${context.actor}:${index}`,
          label: c.name,
          sublabel: `${c.type} · Discard`,
          ref: { kind: 'DISCARD_INDEX', owner: context.actor, index },
        });
      });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no eligible card in discard to Absorb as Husk.',
        {
          title: `${context.sourceCard.name} — Absorb Discard Card as Husk`,
          description: 'Choose a card in your discard to Absorb as a facedown Husk.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DISCARD_INDEX' || !context.sourceInstanceId) return state;
      const p = state.players[ref.owner];
      if (ref.index < 0 || ref.index >= p.discard.length) return state;
      const picked = p.discard[ref.index];
      const remDiscard = p.discard.filter((_, i) => i !== ref.index);
      const huskCard = makeHuskCardDefinition(picked, picked.originalOwner ?? ref.owner);
      const entry = buildAbsorbedEntry(
        huskCard,
        picked.originalOwner ?? ref.owner,
        state.nextEventSeq,
        { faceDownHusk: true }
      );
      let next: MatchState = {
        ...state,
        players: { ...state.players, [ref.owner]: { ...p, discard: remDiscard } },
      };
      next = api.updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        absorbedCards: [...inst.absorbedCards, entry],
      }));
      next = api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: Absorbed ${picked.name} from discard as a Husk.`
      );
      return fireOnCardAbsorbedHooks(next, context.sourceInstanceId, huskCard, api);
    },
  },

  GH002_GENE_ADD_DUR: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const res = consumeAttachedCards(state, context.sourceInstanceId, 1, {
        reason: context.sourceCard.name,
        api,
      });
      if (!res.success) return res.state;
      const next = api.updateBoardInstance(res.state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentDur: (inst.currentDur ?? 0) + 2,
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} (Gene): Consumed 1 → +2 DUR.`
      );
    },
  },

  GH003_PLAY_CHOICE: {
    run: ({ state, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.absorbedCards.length < 2) return state;
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} — Disable Gene Prevention?`,
          description: 'Consume 2 attached cards to disable Gene prevention until Latent Potential leaves the field?',
          options: [
            {
              label: 'Consume 2 → Enable Gene effects',
              ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH003_ENABLE_GENES' }],
            },
            { label: 'Keep Gene effects prevented', ops: [] },
          ],
          remainingOps,
          context,
        },
      };
    },
  },

  GH003_ENABLE_GENES: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const res = consumeAttachedCards(state, context.sourceInstanceId, 2, {
        reason: context.sourceCard.name,
        api,
      });
      if (!res.success) return res.state;
      const next = api.updateBoardInstance(res.state, context.sourceInstanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, geneSuppressionDisabled: true },
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: Consumed 2 to allow Gene effects until leaving the field.`
      );
    },
  },

  GH003_LEAVE_TRANSFER: {
    run: ({ state, op, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'OWN_OTHER_BOARD_CARD', context);
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no other own board card to receive Latent Potential stats.'
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD' || !context.sourceInstanceId) return state;
      const selfFound = api.findBoardInstance(state, context.sourceInstanceId);
      const tgtFound = api.findBoardInstance(state, ref.instanceId);
      if (!selfFound || !tgtFound) return state;
      const s = selfFound.instance;
      const addAtk = Math.max(0, getEffectiveBoardAtk(state, s.controller, s) ?? 0);
      const addHp = Math.max(0, getEffectiveBoardHp(s) ?? 0);
      const addDur = Math.max(0, s.currentDur ?? 0);
      let next = api.updateBoardInstance(state, ref.instanceId, (inst) => ({
        ...inst,
        currentAtk: inst.currentAtk !== null ? inst.currentAtk + addAtk : null,
        currentHp: inst.currentHp !== null ? inst.currentHp + addHp : null,
        maxHp: inst.maxHp !== null ? inst.maxHp + addHp : null,
        currentDur: inst.currentDur !== null ? inst.currentDur + addDur : null,
      }));
      next = api.updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, latentObliteratingSelf: true },
      }));
      next = api.obliterateBoardCard(
        next,
        selfFound.playerId,
        selfFound.row,
        selfFound.slotIndex,
        context.actor,
        `${s.card.name} stat transfer`,
        { bypassSave: true }
      );
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${s.card.name} transferred +${addAtk}/+${addHp}/DUR+${addDur} to ${tgtFound.instance.card.name} and obliterated itself.`
      );
    },
  },

  GH001_GENE_SAVE_ACCEPT: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found || (found.instance.currentHp ?? 0) < 4) return state;
      const optKey = `gh001:gene:${found.instance.instanceId}`;
      let next = api.updateBoardInstance(state, found.instance.instanceId, (inst) => ({
        ...inst,
        currentHp: (inst.currentHp ?? 0) - 3,
      }));
      next = {
        ...next,
        players: {
          ...next.players,
          [context.actor]: {
            ...next.players[context.actor],
            optUsed: { ...next.players[context.actor].optUsed, [optKey]: 1 },
          },
        },
      };
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} (Infuseal Gene OPT): lowered HP by 3 to prevent destruction!`
      );
    },
  },

  GH001_GENE_SAVE_DECLINE: {
    run: ({ state, op, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const destroyer = (op.payload?.destroyer as PlayerId | 'SYSTEM' | undefined) ?? 'SYSTEM';
      const destroyerInstanceId = op.payload?.destroyerInstanceId as string | undefined;
      const reason = String(op.payload?.reason ?? 'Spell destruction');
      let next = api.updateBoardInstance(state, found.instance.instanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, gh001SaveDeclined: true },
      }));
      next = api.destroyBoardCard(
        next,
        found.playerId,
        found.row,
        found.slotIndex,
        destroyer,
        reason,
        { destroyerInstanceId }
      );
      if (api.findBoardInstance(next, found.instance.instanceId)) {
        next = api.updateBoardInstance(next, found.instance.instanceId, (inst) => {
          const nextFlags = { ...inst.customFlags };
          delete nextFlags.gh001SaveDeclined;
          return { ...inst, customFlags: nextFlags };
        });
      }
      return next;
    },
  },

  GH018_GENE_SAVE_ACCEPT: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.absorbedCards.length < 2) return state;
      const cons = consumeAttachedCards(state, found.instance.instanceId, 2, {
        reason: 'Raptortoise Gene',
        api,
      });
      if (!cons.success) return cons.state;
      return api.pushEvent(
        cons.state,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} (Raptortoise Gene): Consumed 2 to prevent opponent effect destruction!`
      );
    },
  },

  GH018_GENE_SAVE_DECLINE: {
    run: ({ state, op, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const destroyer = (op.payload?.destroyer as PlayerId | 'SYSTEM' | undefined) ?? 'SYSTEM';
      const destroyerInstanceId = op.payload?.destroyerInstanceId as string | undefined;
      const reason = String(op.payload?.reason ?? 'Opponent effect destruction');
      let next = api.updateBoardInstance(state, found.instance.instanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, gh018SaveDeclined: true },
      }));
      next = api.destroyBoardCard(
        next,
        found.playerId,
        found.row,
        found.slotIndex,
        destroyer,
        reason,
        { destroyerInstanceId }
      );
      if (api.findBoardInstance(next, found.instance.instanceId)) {
        next = api.updateBoardInstance(next, found.instance.instanceId, (inst) => {
          const nextFlags = { ...inst.customFlags };
          delete nextFlags.gh018SaveDeclined;
          return { ...inst, customFlags: nextFlags };
        });
      }
      return next;
    },
  },

  GH003_GENE_SET_STATS: {
    run: ({ state, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.exhausted || found.instance.absorbedCards.length < 1) return state;
      const maxConsume = found.instance.absorbedCards.length;
      const options: Array<{ label: string; ops: EffectOp[] }> = [];
      for (let x = 1; x <= maxConsume; x++) {
        options.push({
          label: `Exhaust & Consume ${x} → Set stats to ${x} until next Start`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH003_APPLY_SET_STATS', payload: { x } }],
        });
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${found.instance.card.name} — Gene S (Use)`,
          description: 'Exhaust this card and Consume X to set existing stats to X until your next Start phase.',
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  GH003_APPLY_SET_STATS: {
    run: ({ state, op, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const x = Number(op.payload?.x ?? 1);
      const foundBefore = api.findBoardInstance(state, context.sourceInstanceId);
      if (!foundBefore) return state;
      let next = api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        exhausted: true,
      }));
      const preferredIndices = foundBefore.instance.absorbedCards
        .map((e, i) => ({ e, i }))
        .sort((a, b) => {
          const rank = (entry: AbsorbedCardEntry) =>
            entry.faceDownHusk ? 0 : entry.card.id === 'GH003' ? 2 : 1;
          return rank(a.e) - rank(b.e);
        })
        .slice(0, x)
        .map((o) => o.i);
      const res = consumeAttachedCards(next, context.sourceInstanceId, x, {
        indices: preferredIndices,
        reason: 'Gene S (Use)',
        api,
      });
      if (!res.success) return res.state;
      next = api.updateBoardInstance(res.state, context.sourceInstanceId, (inst) => {
        const hasAtk = inst.card.atk !== null && inst.currentAtk !== null;
        const hasHp = inst.card.hp !== null && inst.currentHp !== null;
        const hasDur = inst.card.dur !== null && inst.currentDur !== null;
        const hasSpd = inst.card.spd !== null;
        const nextCounters: Record<string, number> = {
          ...inst.customCounters,
          gh003PrevAtk: inst.currentAtk ?? -999,
          gh003PrevHp: inst.currentHp ?? -999,
          gh003PrevMaxHp: inst.maxHp ?? -999,
          gh003PrevDur: inst.currentDur ?? -999,
          gh003SetActive: 1,
        };
        if (hasSpd) {
          nextCounters.gh003PrevSpdOverride = inst.customCounters?.forcedSpdOverride ?? -999;
          nextCounters.forcedSpdOverride = x;
        }
        return {
          ...inst,
          tempStatsUntilStartOf: {
            expiresOnStartOf: foundBefore.instance.controller,
            prevAtk: inst.currentAtk,
            prevHp: inst.currentHp,
            prevMaxHp: inst.maxHp,
            prevDur: inst.currentDur,
          },
          customCounters: nextCounters,
          currentAtk: hasAtk ? x : inst.currentAtk,
          currentHp: hasHp ? x : inst.currentHp,
          maxHp: hasHp ? Math.max(x, inst.maxHp ?? x) : inst.maxHp,
          currentDur: hasDur ? x : inst.currentDur,
        };
      });
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${foundBefore.instance.card.name}: Consumed ${x} → set existing stats to ${x} until next Start phase.`
      );
    },
  },

  GH003_GENE_S_REVERT: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found || !found.instance.customCounters?.gh003SetActive) return state;
      const cc = found.instance.customCounters;
      return api.updateBoardInstance(state, context.sourceInstanceId, (inst) => {
        const nextCc = { ...inst.customCounters };
        delete nextCc.gh003SetActive;
        const pAtk = cc.gh003PrevAtk === -999 ? null : cc.gh003PrevAtk;
        const pHp = cc.gh003PrevHp === -999 ? null : cc.gh003PrevHp;
        const pMax = cc.gh003PrevMaxHp === -999 ? null : cc.gh003PrevMaxHp;
        const pDur = cc.gh003PrevDur === -999 ? null : cc.gh003PrevDur;
        delete nextCc.gh003PrevAtk;
        delete nextCc.gh003PrevHp;
        delete nextCc.gh003PrevMaxHp;
        delete nextCc.gh003PrevDur;
        if (cc.gh003PrevSpdOverride !== undefined) {
          if (cc.gh003PrevSpdOverride === -999) {
            delete nextCc.forcedSpdOverride;
          } else {
            nextCc.forcedSpdOverride = cc.gh003PrevSpdOverride;
          }
          delete nextCc.gh003PrevSpdOverride;
        }
        if (!inst.tempStatsUntilStartOf) {
          return {
            ...inst,
            customCounters: nextCc,
          };
        }
        return {
          ...inst,
          currentAtk: pAtk,
          currentHp: pHp,
          maxHp: pMax,
          currentDur: pDur,
          tempStatsUntilStartOf: null,
          customCounters: nextCc,
        };
      });
    },
  },

  GH004_E_ABSORB_TOP_DECK_HUSK: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const p = state.players[context.actor];
      if (p.deck.length === 0) return state;
      const [top, ...rest] = p.deck;
      if (top.faceState === 'VOID') return state;
      const huskCard = makeHuskCardDefinition(top, top.originalOwner ?? context.actor);
      const entry = buildAbsorbedEntry(
        huskCard,
        top.originalOwner ?? context.actor,
        state.nextEventSeq,
        { faceDownHusk: true }
      );
      let next: MatchState = {
        ...state,
        players: { ...state.players, [context.actor]: { ...p, deck: rest } },
      };
      next = api.updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        absorbedCards: [...inst.absorbedCards, entry],
      }));
      next = api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} E (Auto): Absorbed top deck card (${top.name}) as a Husk.`
      );
      return fireOnCardAbsorbedHooks(next, context.sourceInstanceId, huskCard, api);
    },
  },

  GH004_GENE_PLAY_DISCARD_ZOMBLIGHT: {
    run: ({ state, context, api, cardCatalog }) => {
      if (!context.sourceInstanceId) return state;
      const actor = state.players[context.actor];
      const discIdx = actor.discard.findIndex(
        (c) => cardMatchesName(c, 'Zomblight') && c.faceState !== 'HUSK'
      );
      if (discIdx === -1) return state;
      const slot = findOpenUnlockedSlot(state, context.actor, ['front', 'back']);
      if (!slot) return state;
      const res = consumeAttachedCards(state, context.sourceInstanceId, 1, {
        reason: 'Gene G (Use): Zomblight',
        api,
      });
      if (!res.success) return res.state;
      const freshP = res.state.players[context.actor];
      const freshIdx = freshP.discard.findIndex(
        (c) => cardMatchesName(c, 'Zomblight') && c.faceState !== 'HUSK'
      );
      if (freshIdx === -1) return res.state;
      const zCard = freshP.discard[freshIdx];
      const taxPaid = payOutsideFieldPlayDiscardTax(
        res.state,
        context.actor,
        'Gene G (Use): Zomblight'
      );
      if (!taxPaid.paid) return res.state;
      const taxedP = taxPaid.state.players[context.actor];
      const taxedIdx = taxedP.discard.findIndex(
        (c) => cardMatchesName(c, 'Zomblight') && c.faceState !== 'HUSK'
      );
      if (taxedIdx === -1) return taxPaid.state;
      const nextDisc = taxedP.discard.filter((_, i) => i !== taxedIdx);
      const next: MatchState = {
        ...taxPaid.state,
        players: { ...taxPaid.state.players, [context.actor]: { ...taxedP, discard: nextDisc } },
      };
      const slot2 = findOpenUnlockedSlot(next, context.actor, ['front', 'back']);
      if (!slot2) return next;
      return playCardFreeOntoBoard(next, context.actor, zCard, slot2.row, slot2.slotIndex, api, cardCatalog).state;
    },
  },

  GH005_LAUNCH: {
    run: ({ state, op, remainingOps, context, api }) => {
      const cands = api.collectTargetCandidates(state, 'OWN_MINION', context, { requireHpStat: true });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no minion on your field to launch.',
        {
          title: `${context.sourceCard.name} — Destroy Own Minion to Launch`,
          description: 'Choose a minion on your field to destroy and deal its HP + 2 damage to another card.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = api.findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      const x = Math.max(0, getEffectiveBoardHp(found.instance) ?? 0);
      const next = api.destroyBoardCard(
        state,
        found.playerId,
        found.row,
        found.slotIndex,
        context.actor,
        `${context.sourceCard.name} G/R (Exh)`
      );
      if (api.findBoardInstance(next, ref.instanceId)) {
        return api.pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: ${found.instance.card.name} survived destruction — launch damage canceled.`
        );
      }
      return api.runEffectOps(
        next,
        [{ op: 'DEAL_DAMAGE', amount: x + 2, filter: 'OTHER_BOARD_CARD', maxTargets: 1 }],
        context
      );
    },
  },

  GH006_R_AUTO: {
    run: ({ state, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const p = state.players[context.actor];
      const maxX = Math.min(5, found.instance.absorbedCards.length, p.deck.length);
      if (maxX <= 0) return state;
      const options: Array<{ label: string; ops: EffectOp[] }> = [];
      for (let x = 1; x <= maxX; x++) {
        options.push({
          label: `Consume ${x}, mill ${x} → Destroy cards with total HP = ${x}`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH006_APPLY_X', payload: { x } }],
        });
      }
      options.push({ label: 'Consume 0 (Skip)', ops: [] });
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${found.instance.card.name} — R (Auto) Consume X`,
          description: `Choose X (1–${maxX}) to Consume and discard from top of deck.`,
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  GH006_APPLY_X: {
    run: ({ state, op, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const x = Number(op.payload?.x ?? 1);
      const cons = consumeAttachedCards(state, context.sourceInstanceId, x, {
        reason: `${context.sourceCard.name} R (Auto)`,
        api,
      });
      if (!cons.success) return cons.state;
      let next = cons.state;
      const p = next.players[context.actor];
      const milled = p.deck.slice(0, x);
      next = {
        ...next,
        players: { ...next.players, [context.actor]: { ...p, deck: p.deck.slice(x) } },
      };
      for (const m of milled) {
        next = api.sendCardToDiscard(next, context.actor, m);
      }
      const cands = api
        .collectTargetCandidates(next, 'ANY_BOARD_CARD', context, {
          requireHpStat: true,
          maxHp: x,
        });
      return api.promptZoneSelection(
        next,
        { op: 'FACTION_CUSTOM', handlerId: 'GH006_DESTROY_EXACT', payload: { x } },
        remainingOps,
        context,
        cands,
        `no board cards with HP <= ${x}.`,
        {
          minTargets: 0,
          maxTargets: Math.min(cands.length, x),
          title: `${context.sourceCard.name} — Destroy Cards (Total HP = ${x})`,
          description: `Select cards whose HP sums to ${x}.`,
        }
      ).state;
    },
  },

  GH006_DESTROY_EXACT: {
    run: ({ state }) => state,
    applyTargets: ({ state, op, refs, context, api }) => {
      const targetSum = Number(op.payload?.x ?? 0);
      let sum = 0;
      const validIds: string[] = [];
      for (const r of refs) {
        if (r.kind !== 'BOARD_CARD') continue;
        const f = api.findBoardInstance(state, r.instanceId);
        if (!f) continue;
        const hp = getEffectiveBoardHp(f.instance);
        if (hp === null) continue;
        sum += hp;
        validIds.push(r.instanceId);
      }
      if (sum !== targetSum) {
        return api.pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: selected HP sum (${sum}) did not equal ${targetSum} — no cards destroyed.`
        );
      }
      let next = state;
      for (const id of validIds) {
        const f = api.findBoardInstance(next, id);
        if (!f) continue;
        next = api.destroyBoardCard(
          next,
          f.playerId,
          f.row,
          f.slotIndex,
          context.actor,
          context.sourceCard.name
        );
      }
      return next;
    },
  },

  GH006_GENE_TOP5_DRAW1: {
    run: ({ state, op, remainingOps, context, api }) => {
      const p = state.players[context.actor];
      const topN = Math.min(5, p.deck.length);
      if (topN === 0) return state;
      const candidates: PromptCandidate[] = p.deck.slice(0, topN).map((c, index) => ({
        id: `deck:${index}`,
        label: c.name,
        sublabel: `${c.type} · Cost ${c.cost || '0'} (top #${index + 1})`,
        ref: { kind: 'DECK_INDEX', index },
      }));
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'deck is empty.',
        {
          title: `${context.sourceCard.name} — Look at Top ${topN} & Draw 1`,
          description: `Choose 1 of the top ${topN} cards of your deck to draw (rest stay on top).`,
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DECK_INDEX') return state;
      const p = state.players[context.actor];
      const topN = Math.min(5, p.deck.length);
      if (ref.index < 0 || ref.index >= topN) return state;
      const chosen = { ...p.deck[ref.index], isMpCard: false };
      const remaining = p.deck.slice(0, topN).filter((_, i) => i !== ref.index);
      const restOfDeck = p.deck.slice(topN);
      if (remaining.length <= 1) {
        const nextDeck = [...remaining, ...restOfDeck];
        let next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [context.actor]: { ...p, deck: nextDeck, hand: [...p.hand, chosen] },
          },
        };
        next = api.pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} (Gene G Exh): looked at top ${topN} and drew ${chosen.name}.`
        );
        if (nextDeck.length === 0) {
          next = api.checkDeckEmptiedHooks(next, context.actor);
        }
        return next;
      }
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: { ...p, deck: restOfDeck, hand: [...p.hand, chosen] },
        },
      };
      next = api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} (Gene G Exh): looked at top ${topN} and drew ${chosen.name}.`
      );
      return promptGh006OrderNext(next, remaining, [], context, api);
    },
  },

  GH006_ORDER_REMAINING: {
    run: ({ state }) => state,
    applyTargets: ({ state, op, refs, context, api }) => {
      const ref = refs[0];
      const remainingCards = (op.payload?.remainingCards as CardDefinition[] | undefined) ?? [];
      const orderedTopSoFar = (op.payload?.orderedTopSoFar as CardDefinition[] | undefined) ?? [];
      if (
        !ref ||
        ref.kind !== 'DECK_INDEX' ||
        ref.index < 0 ||
        ref.index >= remainingCards.length
      ) {
        return state;
      }
      const picked = remainingCards[ref.index];
      const leftAfter = remainingCards.filter((_, i) => i !== ref.index);
      const nextOrdered = [...orderedTopSoFar, picked];
      if (leftAfter.length <= 1) {
        const finalTop = [...nextOrdered, ...leftAfter];
        const actorP = state.players[context.actor];
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [context.actor]: { ...actorP, deck: [...finalTop, ...actorP.deck] },
          },
        };
        return api.pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: ordered ${finalTop.length} remaining card(s) onto top of deck.`
        );
      }
      return promptGh006OrderNext(state, leftAfter, nextOrdered, context, api);
    },
  },

  GH007_PLAY_ABSORB_ALL: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      let next = state;
      const targets = getAllControlledInstances(next, context.actor).filter(
        (b) => b.instanceId !== context.sourceInstanceId
      );
      for (const t of targets) {
        if (!api.findBoardInstance(next, context.sourceInstanceId)) break;
        if (!api.findBoardInstance(next, t.instanceId)) continue;
        next = absorbTargetOntoHost(
          next,
          t.instanceId,
          context.sourceInstanceId,
          { reason: `${context.sourceCard.name} (Play)` },
          api
        ).state;
      }
      return next;
    },
  },

  GH007_START_REVERT_TEMP: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const addAtk = found.instance.customCounters?.ulTempAtk ?? 0;
      const addHp = found.instance.customCounters?.ulTempHp ?? 0;
      if (addAtk === 0 && addHp === 0) return state;
      return api.updateBoardInstance(state, context.sourceInstanceId, (inst) => {
        const nextCc = { ...inst.customCounters };
        delete nextCc.ulTempAtk;
        delete nextCc.ulTempHp;
        const curAtk = inst.currentAtk !== null ? Math.max(0, inst.currentAtk - addAtk) : null;
        const curHp = inst.currentHp !== null ? Math.max(1, inst.currentHp - addHp) : null;
        const curMax = inst.maxHp !== null ? Math.max(1, inst.maxHp - addHp) : null;
        return {
          ...inst,
          currentAtk: curAtk,
          currentHp: curHp,
          maxHp: curMax,
          customCounters: nextCc,
        };
      });
    },
  },

  GH007_DIVIDE_OVERKILL: {
    run: ({ state, op, remainingOps, context, api }) => {
      const excess = Number(op.payload?.excess ?? 0);
      if (excess <= 0) return state;
      const cands = api.collectTargetCandidates(state, 'OTHER_BOARD_CARD', context, {
        requireHpStat: true,
        isDamageEffect: true,
      });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no other cards with HP for overkill damage.',
        {
          minTargets: 0,
          maxTargets: Math.min(2, excess),
          title: `${context.sourceCard.name} — Divide ${excess} Overkill Damage`,
          description: `Choose up to ${Math.min(2, excess)} other card(s) to take ${excess} remaining battle damage.`,
        }
      ).state;
    },
    applyTargets: ({ state, op, refs, context, api }) => {
      const excess = Number(op.payload?.excess ?? 0);
      const boardRefs = refs.filter(
        (r): r is { kind: 'BOARD_CARD'; instanceId: string } => r.kind === 'BOARD_CARD'
      );
      if (boardRefs.length === 0 || excess <= 0) return state;
      if (boardRefs.length === 1) {
        return api.dealDamageToBoardCard(
          state,
          boardRefs[0].instanceId,
          excess,
          `${context.sourceCard.name} C (Auto)`,
          context.actor,
          { isFrontSource: true, sourceInstanceId: context.sourceInstanceId ?? undefined }
        ).state;
      }
      const t1 = api.findBoardInstance(state, boardRefs[0].instanceId);
      const t2 = api.findBoardInstance(state, boardRefs[1].instanceId);
      if (!t1 && !t2) return state;
      if (!t2) {
        return api.dealDamageToBoardCard(
          state,
          boardRefs[0].instanceId,
          excess,
          `${context.sourceCard.name} C (Auto)`,
          context.actor,
          { isFrontSource: true, sourceInstanceId: context.sourceInstanceId ?? undefined }
        ).state;
      }
      if (!t1) {
        return api.dealDamageToBoardCard(
          state,
          boardRefs[1].instanceId,
          excess,
          `${context.sourceCard.name} C (Auto)`,
          context.actor,
          { isFrontSource: true, sourceInstanceId: context.sourceInstanceId ?? undefined }
        ).state;
      }
      if (excess >= 2) {
        const options: Array<{ label: string; ops: EffectOp[] }> = [];
        for (let firstAmt = excess - 1; firstAmt >= 1; firstAmt--) {
          const secondAmt = excess - firstAmt;
          options.push({
            label: `${firstAmt} DMG to ${t1.instance.card.name} & ${secondAmt} DMG to ${t2.instance.card.name}`,
            ops: [
              {
                op: 'FACTION_CUSTOM',
                handlerId: 'GH007_APPLY_OVERKILL_SPLIT',
                payload: {
                  id1: boardRefs[0].instanceId,
                  dmg1: firstAmt,
                  id2: boardRefs[1].instanceId,
                  dmg2: secondAmt,
                },
              },
            ],
          });
        }
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: context.actor,
            title: `${context.sourceCard.name} — Split ${excess} Overkill Damage`,
            description: `Choose how to divide ${excess} overkill damage between ${t1.instance.card.name} and ${t2.instance.card.name}.`,
            options,
            remainingOps: [],
            context,
          },
        };
      }
      return api.dealDamageToBoardCard(
        state,
        boardRefs[0].instanceId,
        excess,
        `${context.sourceCard.name} C (Auto)`,
        context.actor,
        { isFrontSource: true, sourceInstanceId: context.sourceInstanceId ?? undefined }
      ).state;
    },
  },

  GH007_APPLY_OVERKILL_SPLIT: {
    run: ({ state, op, context, api }) => {
      const id1 = op.payload?.id1 as string | undefined;
      const dmg1 = Number(op.payload?.dmg1 ?? 0);
      const id2 = op.payload?.id2 as string | undefined;
      const dmg2 = Number(op.payload?.dmg2 ?? 0);
      let next = state;
      if (id1 && dmg1 > 0) {
        next = api.dealDamageToBoardCard(
          next,
          id1,
          dmg1,
          `${context.sourceCard.name} C (Auto)`,
          context.actor,
          { isFrontSource: true, sourceInstanceId: context.sourceInstanceId ?? undefined }
        ).state;
      }
      if (id2 && dmg2 > 0) {
        next = api.dealDamageToBoardCard(
          next,
          id2,
          dmg2,
          `${context.sourceCard.name} C (Auto)`,
          context.actor,
          { isFrontSource: true, sourceInstanceId: context.sourceInstanceId ?? undefined }
        ).state;
      }
      return next;
    },
  },

  GH007_GENE_START: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      if (found.instance.absorbedCards.length < 3) {
        return api.destroyBoardCard(
          state,
          found.playerId,
          found.row,
          found.slotIndex,
          'SYSTEM',
          `${context.sourceCard.name} Gene S (Auto): could not Consume 3`
        );
      }
      const res = consumeAttachedCards(state, context.sourceInstanceId, 3, {
        reason: 'Gene S (Auto)',
        api,
      });
      if (!res.success) return res.state;
      const next = api.updateBoardInstance(res.state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentAtk: (inst.currentAtk ?? 0) + 2,
        currentHp: (inst.currentHp ?? 0) + 2,
        maxHp: (inst.maxHp ?? 0) + 2,
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name} (Gene S Auto): Consumed 3 → +2/+2!`
      );
    },
  },

  GH008_DESTROYED_ABSORB: {
    run: ({ state, op, remainingOps, context, api }) => {
      const ownFront = api.collectTargetCandidates(state, 'OWN_FRONT_CARD', context);
      const opp = api.otherPlayer(context.actor);
      const oppFront =
        ownFront.length === 0
          ? api.collectTargetCandidates(state, 'ANY_FRONT_CARD', {
              ...context,
              actor: opp,
            }).filter((c) => c.ref.kind === 'BOARD_CARD' && api.findBoardInstance(state, c.ref.instanceId)?.instance.controller === opp)
          : [];
      const cands = ownFront.length > 0 ? ownFront : oppFront;
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no Front card available to Absorb Persistent Plague.',
        {
          title: `${context.sourceCard.name} — Absorb Onto Front Card`,
          description: 'Choose a Front card to Absorb Persistent Plague onto.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const trueOwner = context.sourceCard.originalOwner ?? context.actor;
      const ownerP = state.players[trueOwner];
      const idx = ownerP.discard.findIndex((c) => c.id === 'GH008' && c.faceState !== 'HUSK');
      if (idx === -1) return state;
      const picked = ownerP.discard[idx];
      const remDisc = ownerP.discard.filter((_, i) => i !== idx);
      let next: MatchState = {
        ...state,
        players: { ...state.players, [trueOwner]: { ...ownerP, discard: remDisc } },
      };
      const entry = buildAbsorbedEntry(picked, trueOwner, next.nextEventSeq, { faceDownHusk: false });
      next = api.updateBoardInstance(next, ref.instanceId, (inst) => ({
        ...inst,
        absorbedCards: [...inst.absorbedCards, entry],
      }));
      next = api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${picked.name} (Auto): Absorbed itself onto ${api.findBoardInstance(next, ref.instanceId)?.instance.card.name ?? 'target'}!`
      );
      return fireOnCardAbsorbedHooks(next, ref.instanceId, picked, api);
    },
  },

  GH008_GENE_D_HUSK: {
    run: ({ state, op, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const fieldOwner = found.playerId;
      const ownerP = state.players[fieldOwner];
      const validHandCands: PromptCandidate[] = [];
      ownerP.hand.forEach((c, index) => {
        if (c.isMpCard || c.faceState === 'VOID') return;
        validHandCands.push({
          id: `hand:${fieldOwner}:${index}`,
          label: c.name,
          sublabel: `${c.type} · Play as Husk`,
          ref: { kind: 'HAND_INDEX', owner: fieldOwner, index },
        });
      });
      const openSlot = findOpenUnlockedSlot(state, fieldOwner, ['front', 'back']);
      if (
        validHandCands.length === 0 ||
        !openSlot ||
        (hasOutsideFieldPlayDiscardTax(state, fieldOwner) && ownerP.hand.length < 2)
      ) {
        // Cannot play a card as Husk -> obliterate GH008 gene source & destroy host!
        let next = state;
        const absIdx = found.instance.absorbedCards.findIndex((a) => !a.faceDownHusk && a.card.id === 'GH008');
        if (absIdx !== -1) {
          const absEntry = found.instance.absorbedCards[absIdx];
          next = api.updateBoardInstance(next, found.instance.instanceId, (inst) => ({
            ...inst,
            absorbedCards: inst.absorbedCards.filter((_, i) => i !== absIdx),
          }));
          const origP = next.players[absEntry.originalOwner];
          next = {
            ...next,
            players: {
              ...next.players,
              [absEntry.originalOwner]: {
                ...origP,
                oblivion: [revertCardToOriginalFace(absEntry.card), ...origP.oblivion],
              },
            },
          };
        }
        return api.destroyBoardCard(
          next,
          found.playerId,
          found.row,
          found.slotIndex,
          'SYSTEM',
          'Persistent Plague Gene D (Auto): could not play hand card as Husk'
        );
      }
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        validHandCands,
        'no hand card to play as Husk.',
        {
          player: fieldOwner,
          title: 'Persistent Plague (Gene D Auto) — Play Card as Husk',
          description: `${ownerP.name}: choose a card from your hand to play as a Husk.`,
        }
      ).state;
    },
    applyTargets: ({ state, refs, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'HAND_INDEX') return state;
      const p = state.players[ref.owner];
      if (ref.index < 0 || ref.index >= p.hand.length) return state;
      const card = p.hand[ref.index];
      const next: MatchState = {
        ...state,
        players: { ...state.players, [ref.owner]: { ...p, hand: p.hand.filter((_, i) => i !== ref.index) } },
      };
      return playCardAsHusk(next, ref.owner, card, { reason: 'Persistent Plague Gene D Auto', api }).state;
    },
  },

  GH010_R_ABSORB: {
    run: ({ state, op, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const attachedCount = found.instance.absorbedCards.length;
      const allOther = api.collectTargetCandidates(state, 'OTHER_BOARD_CARD', context);
      const legal = allOther.filter((c) => {
        if (c.ref.kind !== 'BOARD_CARD') return false;
        const f = api.findBoardInstance(state, c.ref.instanceId);
        if (!f) return false;
        const x = highestBoardInstanceStat(state, f.instance);
        return Math.max(0, x - 1) <= attachedCount;
      });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        legal,
        'no affordable board card to Absorb with Consumption Cube.',
        {
          title: `${context.sourceCard.name} — Consume (X-1) & Absorb`,
          description: 'Choose a field card (highest stat X) to Consume X-1 and Absorb it.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD' || !context.sourceInstanceId) return state;
      const targetFound = api.findBoardInstance(state, ref.instanceId);
      if (!targetFound) return state;
      const needConsume = Math.max(0, highestBoardInstanceStat(state, targetFound.instance) - 1);
      const cons = consumeAttachedCards(state, context.sourceInstanceId, needConsume, {
        reason: `${context.sourceCard.name} R (Exh)`,
        api,
      });
      if (!cons.success) return cons.state;
      return absorbTargetOntoHost(
        cons.state,
        ref.instanceId,
        context.sourceInstanceId,
        { reason: context.sourceCard.name },
        api
      ).state;
    },
  },

  GH010_GENE_E_RETURN: {
    run: ({ state, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const attached = found.instance.absorbedCards;
      const options: Array<{ label: string; ops: EffectOp[] }> = [];
      attached.forEach((entry, idx) => {
        const need = highestCardStat(entry.card);
        if (attached.length - 1 >= need) {
          options.push({
            label: `Consume ${need} → Put ${entry.card.name} in Hand`,
            ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH010_APPLY_RETURN', payload: { index: idx, need } }],
          });
        }
      });
      if (options.length === 0) return state;
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${found.instance.card.name} — Gene E (Use)`,
          description: 'Choose an Absorbed card to return to your hand by Consuming equal to its highest stat.',
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  GH010_APPLY_RETURN: {
    run: ({ state, op, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const index = Number(op.payload?.index ?? -1);
      const need = Number(op.payload?.need ?? 0);
      const attached = found.instance.absorbedCards;
      if (index < 0 || index >= attached.length || attached.length - 1 < need) return state;
      const pickedEntry = attached[index];
      // Choose `need` other indices to consume
      const otherIndices = attached
        .map((e, i) => ({ e, i }))
        .filter((o) => o.i !== index)
        .sort((a, b) => (a.e.faceDownHusk === b.e.faceDownHusk ? 0 : a.e.faceDownHusk ? -1 : 1))
        .slice(0, need)
        .map((o) => o.i);
      let next = state;
      if (need > 0) {
        const cons = consumeAttachedCards(next, context.sourceInstanceId, need, {
          indices: otherIndices,
          reason: 'Gene E (Use)',
          api,
        });
        if (!cons.success) return cons.state;
        next = cons.state;
      }
      // Remove pickedEntry from host's absorbedCards
      const freshHost = api.findBoardInstance(next, context.sourceInstanceId);
      if (!freshHost) return next;
      const remIdx = freshHost.instance.absorbedCards.findIndex(
        (e) => e.attachedAtSeq === pickedEntry.attachedAtSeq && e.card.id === pickedEntry.card.id
      );
      if (remIdx === -1) return next;
      next = api.updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        absorbedCards: inst.absorbedCards.filter((_, i) => i !== remIdx),
      }));
      const returnedCard = pickedEntry.faceDownHusk
        ? makeHuskCardDefinition(pickedEntry.card, pickedEntry.originalOwner)
        : pickedEntry.card;
      const actorP = next.players[context.actor];
      next = {
        ...next,
        players: {
          ...next.players,
          [context.actor]: { ...actorP, hand: [...actorP.hand, returnedCard] },
        },
      };
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${freshHost.instance.card.name} (Gene E Use): put ${returnedCard.name} into hand.`
      );
    },
  },

  GH011_GENE_S_DECAY: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const inst = found.instance;
      const newHp = inst.currentHp !== null ? Math.max(0, inst.currentHp - 1) : null;
      const newDur = inst.currentDur !== null ? Math.max(0, inst.currentDur - 1) : null;
      let next = api.updateBoardInstance(state, context.sourceInstanceId, (b) => ({
        ...b,
        currentHp: newHp,
        currentDur: newDur,
      }));
      if (newHp !== null && newHp <= 0) {
        next = api.destroyBoardCard(
          next,
          found.playerId,
          found.row,
          found.slotIndex,
          'SYSTEM',
          `${inst.card.name} Gene S (Auto) 0 HP`
        );
      }
      next = api.dealDamageToPlayer(
        next,
        inst.controller,
        1,
        `${inst.card.name} (Adapted Virus Gene)`,
        context.actor
      ).state;
      return next;
    },
  },

  GH011_GR_ABSORB_SELF: {
    run: ({ state, op, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.absorbedCards.length < 1) return state;
      const cands = api.collectTargetCandidates(state, 'OTHER_BOARD_CARD', context);
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no other card on the field to Absorb Adapted Virus onto.',
        {
          title: `${context.sourceCard.name} — Consume 1 & Absorb Self onto Card`,
          description: 'Choose any other card on the field to Absorb Adapted Virus onto.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD' || !context.sourceInstanceId) return state;
      const cons = consumeAttachedCards(state, context.sourceInstanceId, 1, {
        reason: `${context.sourceCard.name} G/R (Use)`,
        api,
      });
      if (!cons.success) return cons.state;
      return absorbTargetOntoHost(
        cons.state,
        context.sourceInstanceId,
        ref.instanceId,
        { reason: context.sourceCard.name },
        api
      ).state;
    },
  },

  GH012_GENE_D_CONSUME_DRAW: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.absorbedCards.length < 1) return state;
      const cons = consumeAttachedCards(state, context.sourceInstanceId, 1, {
        reason: `${found.instance.card.name} (Gene D Auto)`,
        api,
      });
      if (!cons.success) return cons.state;
      return api.drawCards(cons.state, context.actor, 1, `${found.instance.card.name} (Gene D Auto)`);
    },
  },

  GH013_NON_GH_COST: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const inst = found.instance;
      const hasDur = (inst.currentDur ?? 0) > 0;
      const hasHp = (inst.currentHp ?? 0) > 0;
      let next = state;
      if (hasDur && hasHp) {
        return {
          ...next,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: context.actor,
            title: `${inst.card.name} — Non-Gene Hunters Play`,
            description: 'Reduce Gene Converter DUR or HP by 1, then draw 1 card.',
            options: [
              {
                label: 'Reduce DUR by 1 & Draw 1',
                ops: [
                  { op: 'FACTION_CUSTOM', handlerId: 'GH013_REDUCE_AND_DRAW', payload: { stat: 'DUR' } },
                ],
              },
              {
                label: 'Reduce HP by 1 & Draw 1',
                ops: [
                  { op: 'FACTION_CUSTOM', handlerId: 'GH013_REDUCE_AND_DRAW', payload: { stat: 'HP' } },
                ],
              },
            ],
            remainingOps: [],
            context,
          },
        };
      }
      if (hasDur) {
        next = api.updateBoardInstance(next, inst.instanceId, (b) => ({
          ...b,
          currentDur: Math.max(0, (b.currentDur ?? 0) - 1),
        }));
      } else if (hasHp) {
        const hpAfter = Math.max(0, (inst.currentHp ?? 0) - 1);
        next = api.updateBoardInstance(next, inst.instanceId, (b) => ({ ...b, currentHp: hpAfter }));
        if (hpAfter <= 0) {
          next = api.destroyBoardCard(next, found.playerId, found.row, found.slotIndex, 'SYSTEM', 'Gene Converter 0 HP');
        }
      }
      return api.drawCards(next, context.actor, 1, `${inst.card.name} (Auto)`);
    },
  },

  GH013_REDUCE_AND_DRAW: {
    run: ({ state, op, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      let next = state;
      if (op.payload?.stat === 'DUR') {
        next = api.updateBoardInstance(next, found.instance.instanceId, (b) => ({
          ...b,
          currentDur: Math.max(0, (b.currentDur ?? 0) - 1),
        }));
      } else {
        const hpAfter = Math.max(0, (found.instance.currentHp ?? 0) - 1);
        next = api.updateBoardInstance(next, found.instance.instanceId, (b) => ({
          ...b,
          currentHp: hpAfter,
        }));
        if (hpAfter <= 0) {
          next = api.destroyBoardCard(
            next,
            found.playerId,
            found.row,
            found.slotIndex,
            'SYSTEM',
            'Gene Converter 0 HP'
          );
        }
      }
      return api.drawCards(next, context.actor, 1, `${found.instance.card.name} (Auto)`);
    },
  },

  GH014_PLAY_FLAG: {
    run: ({ state, context, api }) => {
      if (!context.sourceInstanceId) return state;
      return api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        customFlags: { ...inst.customFlags, rfgConsumedCards: true },
      }));
    },
  },

  GH014_GENE_CONSUME_DMG: {
    run: ({ state, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const maxX = Math.min(3, found.instance.absorbedCards.length);
      if (maxX <= 0) return state;
      const options: Array<{ label: string; ops: EffectOp[] }> = [];
      for (let x = 1; x <= maxX; x++) {
        options.push({
          label: `Consume ${x} → Deal ${x + 1} DMG to a card`,
          ops: [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'GH_CONSUME_THEN',
              payload: {
                count: x,
                thenOps: [{ op: 'DEAL_DAMAGE', amount: x + 1, filter: 'ANY_BOARD_CARD', maxTargets: 1 }],
              },
            },
          ],
        });
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${found.instance.card.name} — Gene G (Use)`,
          description: `Choose X (1–${maxX}) to Consume and deal X+1 damage to a non-Player target.`,
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  GH015_DRAW_OPT: {
    run: ({ state, op, remainingOps, context, api }) => {
      const cands: PromptCandidate[] = [];
      state.players[context.actor].hand.forEach((c, index) => {
        cands.push({
          id: `hand:${context.actor}:${index}`,
          label: c.isMpCard ? `MP (${c.name})` : c.name,
          sublabel: 'Discard to draw 1',
          ref: { kind: 'HAND_INDEX', owner: context.actor, index },
        });
      });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no card in hand to discard.',
        {
          minTargets: 0,
          maxTargets: 1,
          title: `${context.sourceCard.name} — Discard 1 to Draw 1?`,
          description: 'Optional OPT: choose a card from your hand to discard and draw 1 more (or skip).',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'HAND_INDEX') return state;
      const p = state.players[ref.owner];
      if (ref.index < 0 || ref.index >= p.hand.length) return state;
      const disc = p.hand[ref.index];
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [ref.owner]: { ...p, hand: p.hand.filter((_, i) => i !== ref.index) },
        },
      };
      next = api.sendCardToDiscard(next, ref.owner, disc);
      return api.drawCards(next, ref.owner, 1, `${context.sourceCard.name} OPT`);
    },
  },

  GH015_S_TUTOR_ABSORB: {
    run: ({ state, op, remainingOps, context, api }) => {
      const p = state.players[context.actor];
      if (p.deck.length === 0) return state;
      const cands: PromptCandidate[] = p.deck.map((c, index) => ({
        id: `deck:${index}`,
        label: c.name,
        sublabel: `${c.type} · Cost ${c.cost || '0'}`,
        ref: { kind: 'DECK_INDEX', index },
      }));
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'deck is empty.',
        {
          title: `${context.sourceCard.name} — Search Deck & Absorb`,
          description: 'Choose a card from your deck to Absorb underneath Roaming Researcher.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DECK_INDEX' || !context.sourceInstanceId) return state;
      const p = state.players[context.actor];
      if (ref.index < 0 || ref.index >= p.deck.length) return state;
      const picked = p.deck[ref.index];
      const remDeck = p.deck.filter((_, i) => i !== ref.index);
      const { shuffled, nextSeed } = shuffleCards(remDeck, state.rngSeed);
      const entry = buildAbsorbedEntry(picked, picked.originalOwner ?? context.actor, state.nextEventSeq, {
        faceDownHusk: false,
      });
      let next: MatchState = {
        ...state,
        rngSeed: nextSeed,
        players: { ...state.players, [context.actor]: { ...p, deck: shuffled } },
      };
      next = api.updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        absorbedCards: [...inst.absorbedCards, entry],
      }));
      next = api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} S (Auto): searched ${picked.name}, shuffled deck, and Absorbed it.`
      );
      return fireOnCardAbsorbedHooks(next, context.sourceInstanceId, picked, api);
    },
  },

  GH016_GR_ATTACK: {
    run: ({ state, op, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.absorbedCards.length < 3) return state;
      const canSelfAttack = hasFactionAccess(
        state.players[context.actor],
        'Arena',
        4,
        undefined,
        state
      );
      const targetFilter = canSelfAttack ? 'OTHER_BOARD_CARD' : 'OPPONENT_BOARD_CARD';
      const cands = api
        .collectTargetCandidates(state, targetFilter, context, {
          requireHpStat: true,
          bypassProtection: true,
        })
        .filter((c) => {
          if (c.ref.kind !== 'BOARD_CARD') return false;
          const tf = api.findBoardInstance(state, c.ref.instanceId);
          if (!tf) return false;
          if (getEffectiveHooksForInstance(tf.instance).some((h) => Boolean(h.cannotBeAttacked))) {
            return false;
          }
          const ownerBoard = state.players[tf.playerId];
          const isSheltered = [...ownerBoard.frontSlots, ...ownerBoard.backSlots].some(
            (b) => b !== null && !isBoardCardInactive(b) && b.shelteredIds.includes(tf.instance.instanceId)
          );
          return !isSheltered;
        });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        canSelfAttack ? 'no legal card with HP to attack.' : 'no opponent card with HP to attack.',
        {
          title: `${found.instance.card.name} — Consume 3 & Attack Anywhere`,
          description: canSelfAttack
            ? 'Choose any card with HP (Front or Back) to attack.'
            : 'Choose any opponent card with HP (Front or Back) to attack.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD' || !context.sourceInstanceId) return state;
      const tgtFound = api.findBoardInstance(state, ref.instanceId);
      if (!tgtFound) return state;
      const cons = consumeAttachedCards(state, context.sourceInstanceId, 3, {
        reason: `${context.sourceCard.name} G/R (Use)`,
        api,
      });
      if (!cons.success) return cons.state;
      return api.enqueueAttackOnChain(
        cons.state,
        context.actor,
        context.sourceInstanceId,
        tgtFound.playerId,
        tgtFound.instance.instanceId
      );
    },
  },

  GH017_GR_ABSORB_HAND: {
    run: ({ state, op, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const hostFaction = found.instance.card.faction;
      const p = state.players[context.actor];
      const cands: PromptCandidate[] = [];
      p.hand.forEach((c, index) => {
        if (c.isMpCard || c.faceState === 'VOID') return;
        // Zal is not a faction (ZLR01/ZLR02), so Zal cards do not qualify as "a different faction"
        if (c.faction === 'Zal' || cardHasFaction(c, hostFaction)) return;
        cands.push({
          id: `hand:${context.actor}:${index}`,
          label: c.name,
          sublabel: `${c.faction} · ${c.type}`,
          ref: { kind: 'HAND_INDEX', owner: context.actor, index },
        });
      });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no different-faction card in hand to Absorb.',
        {
          title: `${found.instance.card.name} — Absorb From Hand`,
          description: `Choose a card from your hand of a different faction than ${hostFaction}.`,
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'HAND_INDEX' || !context.sourceInstanceId) return state;
      const p = state.players[ref.owner];
      if (ref.index < 0 || ref.index >= p.hand.length) return state;
      const picked = p.hand[ref.index];
      const entry = buildAbsorbedEntry(picked, picked.originalOwner ?? ref.owner, state.nextEventSeq, {
        faceDownHusk: false,
      });
      let next: MatchState = {
        ...state,
        players: { ...state.players, [ref.owner]: { ...p, hand: p.hand.filter((_, i) => i !== ref.index) } },
      };
      next = api.updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        absorbedCards: [...inst.absorbedCards, entry],
      }));
      next = api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: Absorbed ${picked.name} from hand.`
      );
      return fireOnCardAbsorbedHooks(next, context.sourceInstanceId, picked, api);
    },
  },

  GH017_GENE_S_PLAY_ABSORBED: {
    run: ({ state, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const eligibleControlled = getAllControlledInstances(state, context.actor).filter((b) => {
        if (isBoardCardInactive(b)) return false;
        const bf = api.findBoardInstance(state, b.instanceId);
        return Boolean(bf && !isSlotLocked(state, bf.playerId, bf.row, bf.slotIndex));
      });
      const totalUnitsAfterDetach = eligibleControlled.reduce(
        (acc, b) =>
          acc +
          Math.max(
            0,
            getAbsorbableUnitCountForInstance(b) -
              (b.instanceId === context.sourceInstanceId ? 1 : 0)
          ),
        0
      );
      const options: Array<{ label: string; ops: EffectOp[] }> = [];
      found.instance.absorbedCards.forEach((entry, idx) => {
        if (entry.faceDownHusk || entry.card.faceState === 'VOID') return;
        const need = Math.max(entry.card.hp ?? 0, entry.card.dur ?? 0);
        if (need > totalUnitsAfterDetach) return;
        if (!pickBestRowForCard(state, context.actor, entry.card)) return;
        options.push({
          label: `Play ${entry.card.name} (Absorb ${need})`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH017_EXEC_PLAY', payload: { idx, need } }],
        });
      });
      if (options.length === 0) return state;
      options.push({ label: 'Skip', ops: [] });
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${found.instance.card.name} — Gene S (Auto) Play Absorbed Card`,
          description: 'Optionally play an Absorbed card by Absorbing X board units (X = max(HP, DUR)).',
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  GH017_EXEC_PLAY: {
    run: ({ state, op, remainingOps, context, api, cardCatalog }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const idx = Number(op.payload?.idx ?? -1);
      const need = Number(op.payload?.need ?? 0);
      const chosenIds = Array.isArray(op.payload?.chosenIds)
        ? (op.payload.chosenIds as string[])
        : null;
      const entry = found.instance.absorbedCards[idx];
      if (!entry) return state;
      const openSlot = pickBestRowForCard(state, context.actor, entry.card);
      if (!openSlot) return state;

      const eligibleBefore = getAllControlledInstances(state, context.actor)
        .filter((b) => {
          if (isBoardCardInactive(b)) return false;
          const bf = api.findBoardInstance(state, b.instanceId);
          return Boolean(bf && !isSlotLocked(state, bf.playerId, bf.row, bf.slotIndex));
        })
        .sort((a, b) =>
          a.instanceId === context.sourceInstanceId
            ? 1
            : b.instanceId === context.sourceInstanceId
              ? -1
              : 0
        );

      if (need > 0 && chosenIds === null && eligibleBefore.length >= 2 && eligibleBefore.length > need) {
        const cands: PromptCandidate[] = eligibleBefore.map((b) => {
          const bf = api.findBoardInstance(state, b.instanceId)!;
          const effUnits = Math.max(
            1,
            getAbsorbableUnitCountForInstance(b) -
              (b.instanceId === context.sourceInstanceId ? 1 : 0)
          );
          return {
            id: `board:${b.instanceId}`,
            label: `${b.card.name} (${bf.playerId} ${bf.row === 'front' ? 'Front' : 'Back'} #${bf.slotIndex + 1})`,
            sublabel: effUnits > 1 ? `Provides ${effUnits} Absorb units` : 'Provides 1 Absorb unit',
            ref: { kind: 'BOARD_CARD', instanceId: b.instanceId },
          };
        });
        const anyMulti = eligibleBefore.some(
          (b) =>
            getAbsorbableUnitCountForInstance(b) -
              (b.instanceId === context.sourceInstanceId ? 1 : 0) >
            1
        );
        const minPick = anyMulti ? 1 : need;
        return api.promptZoneSelection(
          state,
          {
            op: 'FACTION_CUSTOM',
            handlerId: 'GH017_PICK_ABSORB',
            payload: { idx, need },
          },
          remainingOps,
          context,
          cands,
          'no controlled cards available to Absorb.',
          {
            minTargets: minPick,
            maxTargets: Math.min(need, eligibleBefore.length),
            title: `${found.instance.card.name} — Choose Card(s) to Absorb (${need})`,
            description: `Choose controlled board card(s) to Absorb (${need} unit(s)) to play ${entry.card.name}.`,
          }
        ).state;
      }

      // Remove entry from host's absorbedCards first
      let next = api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        absorbedCards: inst.absorbedCards.filter((_, i) => i !== idx),
      }));

      const chosenSet = chosenIds ? new Set(chosenIds) : null;
      const defaultSorted = getAllControlledInstances(next, context.actor).sort((a, b) =>
        a.instanceId === context.sourceInstanceId
          ? 1
          : b.instanceId === context.sourceInstanceId
            ? -1
            : 0
      );
      const controlled = chosenSet
        ? [
            ...defaultSorted.filter((b) => chosenSet.has(b.instanceId)),
            ...defaultSorted.filter((b) => !chosenSet.has(b.instanceId)),
          ]
        : defaultSorted;

      const absorbedForPlay: AbsorbedCardEntry[] = [];
      let unitsPaid = 0;
      for (const b of controlled) {
        if (unitsPaid >= need) break;
        const fInitial = api.findBoardInstance(next, b.instanceId);
        if (
          !fInitial ||
          isBoardCardInactive(fInitial.instance) ||
          isSlotLocked(next, fInitial.playerId, fInitial.row, fInitial.slotIndex)
        ) {
          continue;
        }
        for (const h of getEffectiveHooksForInstance(fInitial.instance)) {
          if (h.onBeforeLeaveField) {
            const latestSelf =
              api.findBoardInstance(next, b.instanceId)?.instance ?? fInitial.instance;
            next = h.onBeforeLeaveField({
              state: next,
              self: latestSelf,
              owner: latestSelf.controller,
              reason: `${context.sourceCard.name} Absorb`,
              api,
            });
          }
        }
        const f = api.findBoardInstance(next, b.instanceId);
        if (!f || isSlotLocked(next, f.playerId, f.row, f.slotIndex)) continue;
        const pBoard = next.players[f.playerId];
        const nextFront =
          f.row === 'front'
            ? pBoard.frontSlots.map((s, i) => (i === f.slotIndex ? null : s))
            : pBoard.frontSlots;
        const nextBack =
          f.row === 'back'
            ? pBoard.backSlots.map((s, i) => (i === f.slotIndex ? null : s))
            : pBoard.backSlots;
        next = {
          ...next,
          players: {
            ...next.players,
            [f.playerId]: { ...pBoard, frontSlots: nextFront, backSlots: nextBack },
          },
        };
        next = removeFromShelterLists(next, f.playerId, f.instance.instanceId);
        if (f.instance.attachedMp.length > 0) {
          next = orphanCardsForPlayer(next, f.instance.owner, f.instance.attachedMp, {
            forceMp: true,
            reason: `${f.instance.card.name} Absorbed`,
          });
        }
        for (const att of f.instance.attachedActiveCards ?? []) {
          next = sendCardToDiscard(next, att.controller, {
            ...att.card,
            originalOwner: att.owner ?? att.controller,
          });
        }
        if ((f.instance.banishedUnder?.length ?? 0) > 0) {
          next = releaseBanishedUnder(next, f.instance, `${f.instance.card.name} Absorbed`);
        }
        const rawAbs = f.instance.mimicOriginalCard ?? f.instance.card;
        const absEntry = buildAbsorbedEntry(rawAbs, f.instance.owner, next.nextEventSeq);
        absorbedForPlay.push(absEntry, ...(f.instance.absorbedCards ?? []));
        unitsPaid += getAbsorbableUnitCountForInstance(f.instance);
      }

      if (unitsPaid < need) return state;
      const finalSlot = pickBestRowForCard(next, context.actor, entry.card);
      if (!finalSlot) return state;
      const played = playCardFreeOntoBoard(
        next,
        context.actor,
        entry.card,
        finalSlot.row,
        finalSlot.slotIndex,
        api,
        cardCatalog,
        { absorbedOnPlay: absorbedForPlay, remainingOps, context }
      );
      next = played.state;
      if (remainingOps.length > 0 && !next.pendingPrompt) {
        next = api.runEffectOps(next, remainingOps, context, cardCatalog);
      }
      return next;
    },
  },

  GH017_PICK_ABSORB: {
    run: ({ state }) => state,
    applyTargets: ({ state, op, refs, remainingOps, context, api, cardCatalog }) => {
      const idx = Number(op.payload?.idx ?? -1);
      const need = Number(op.payload?.need ?? 0);
      const chosenIds = refs
        .filter((r): r is { kind: 'BOARD_CARD'; instanceId: string } => r.kind === 'BOARD_CARD')
        .map((r) => r.instanceId);
      return GENE_HUNTERS_CUSTOM_OPS.GH017_EXEC_PLAY.run({
        state,
        op: {
          op: 'FACTION_CUSTOM',
          handlerId: 'GH017_EXEC_PLAY',
          payload: { idx, need, chosenIds },
        },
        remainingOps,
        context,
        api,
        cardCatalog,
      });
    },
  },

  GH025_RECOVER_ORPHAN: {
    run: ({ state }) => state,
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DISCARD_INDEX') return state;
      const origP = state.players[ref.owner];
      if (ref.index < 0 || ref.index >= origP.orphans.length) return state;
      const taken = origP.orphans[ref.index];
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [ref.owner]: {
            ...origP,
            orphans: origP.orphans.filter((_, i) => i !== ref.index),
          },
        },
      };
      const destP = next.players[context.actor];
      next = {
        ...next,
        players: {
          ...next.players,
          [context.actor]: { ...destP, hand: [...destP.hand, taken] },
        },
      };
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} (Repurposer Gene): put Absorbed ${taken.name} into hand on destroy!`
      );
    },
  },

  GH019_G_HUSKS: {
    run: ({ state, remainingOps, context, api }) => {
      const p = state.players[context.actor];
      const maxSlots = ['front', 'back'].reduce((acc, row) => {
        const slots = row === 'front' ? p.frontSlots : p.backSlots;
        const cap = getRowSlotCapacity(state, p, row as BoardRow);
        let open = 0;
        for (let i = 0; i < Math.min(slots.length, cap); i++) {
          if (slots[i] === null && !isSlotLocked(state, context.actor, row as BoardRow, i)) {
            open += 1;
          }
        }
        return acc + open;
      }, 0);
      const maxPlay = Math.min(
        2,
        p.deck.length,
        maxSlots,
        hasOutsideFieldPlayDiscardTax(state, context.actor) ? p.hand.length : 2
      );
      if (maxPlay <= 0) return state;
      const options: Array<{ label: string; ops: EffectOp[] }> = [];
      for (let n = maxPlay; n >= 0; n--) {
        options.push({
          label: n === 0 ? 'Play 0 Husks (Skip)' : `Play ${n} Husk${n > 1 ? 's' : ''} from deck top`,
          ops:
            n === 0
              ? []
              : [{ op: 'FACTION_CUSTOM', handlerId: 'GH019_G_HUSKS_EXEC', payload: { count: n } }],
        });
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} — Play up to ${maxPlay} Husk(s)`,
          description: 'Choose how many cards from the top of your deck to play as Husks.',
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  GH019_G_HUSKS_EXEC: {
    run: ({ state, op, context, api }) => {
      const count = Number(op.payload?.count ?? 0);
      let next = state;
      for (let i = 0; i < count; i++) {
        const p = next.players[context.actor];
        if (p.deck.length === 0) break;
        if (hasOutsideFieldPlayDiscardTax(next, context.actor) && p.hand.length === 0) break;
        const [top, ...rest] = p.deck;
        if (top.faceState === 'VOID') break;
        const open = findOpenUnlockedSlot(next, context.actor, ['front', 'back']);
        if (!open) break;
        next = {
          ...next,
          players: { ...next.players, [context.actor]: { ...p, deck: rest } },
        };
        next = playCardAsHusk(next, context.actor, top, {
          row: open.row,
          slotIndex: open.slotIndex,
          reason: context.sourceCard.name,
          api,
        }).state;
      }
      return next;
    },
  },

  GH020_E_OBLITERATE_ABSORBED: {
    run: ({ state, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.absorbedCards.length === 0) return state;
      const options: Array<{ label: string; ops: EffectOp[] }> = found.instance.absorbedCards.map(
        (entry, index) => {
          const isGene = isContributingGeneEffect(found.instance, entry);
          return {
            label: `Obliterate ${entry.card.name} → +1 HP${isGene ? ' & +1 ATK (Gene)' : ''}`,
            ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH020_APPLY_OBL', payload: { index } }],
          };
        }
      );
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${found.instance.card.name} — E (Use) Obliterate Absorbed`,
          description: 'Obliterate 1 Absorbed card to gain +1 HP (+1 ATK if it contributed a Gene effect).',
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  GH020_APPLY_OBL: {
    run: ({ state, op, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const index = Number(op.payload?.index ?? -1);
      const entry = found.instance.absorbedCards[index];
      if (!entry) return state;
      const isGene = isContributingGeneEffect(found.instance, entry);
      const origP = state.players[entry.originalOwner];
      const reverted = revertCardToOriginalFace({ ...entry.card, originalOwner: entry.originalOwner });
      let next: MatchState = {
        ...state,
        zoneTransitionCountThisTurn: (state.zoneTransitionCountThisTurn ?? 0) + 1,
        players: {
          ...state.players,
          [entry.originalOwner]: { ...origP, oblivion: [reverted, ...origP.oblivion] },
        },
      };
      next = api.updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        absorbedCards: inst.absorbedCards.filter((_, i) => i !== index),
        currentHp: (inst.currentHp ?? 0) + 1,
        maxHp: (inst.maxHp ?? 0) + 1,
        currentAtk: isGene ? (inst.currentAtk ?? 0) + 1 : inst.currentAtk,
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${found.instance.card.name}: obliterated absorbed ${entry.card.name} → +1 HP${isGene ? ' & +1 ATK' : ''}!`
      );
    },
  },

  GH022_PLAY_PREV_ABSORBED: {
    run: ({ state, op, remainingOps, context, api }) => {
      const absorberId = String(op.payload?.absorberInstanceId ?? '');
      const absorber = api.findBoardInstance(state, absorberId)?.instance;
      if (!absorber) return state;
      const options: Array<{ label: string; ops: EffectOp[] }> = [];
      absorber.absorbedCards.forEach((entry, index) => {
        if (entry.card.id === 'GH022') return;
        if (!isMinionCard(entry.card) || entry.card.faceState === 'VOID') return;
        if (!pickBestRowForCard(state, context.actor, entry.card)) return;
        options.push({
          label: `Play ${entry.card.name} free`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH022_EXEC_PLAY', payload: { absorberId, index } }],
        });
      });
      if (options.length === 0) return state;
      options.push({ label: 'Skip', ops: [] });
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: 'Amorphous Mass — Play Previously Absorbed Minion Free?',
          description: `Choose a previously Absorbed minion under ${absorber.card.name} to play for free.`,
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  GH022_EXEC_PLAY: {
    run: ({ state, op, context, api, cardCatalog }) => {
      const absorberId = String(op.payload?.absorberId ?? '');
      const index = Number(op.payload?.index ?? -1);
      const absorberFound = api.findBoardInstance(state, absorberId);
      if (!absorberFound) return state;
      const entry = absorberFound.instance.absorbedCards[index];
      if (!entry) return state;
      const slot = pickBestRowForCard(state, context.actor, entry.card);
      if (!slot) return state;
      const next = api.updateBoardInstance(state, absorberId, (inst) => ({
        ...inst,
        absorbedCards: inst.absorbedCards.filter((_, i) => i !== index),
      }));
      if (entry.faceDownHusk) {
        return playCardAsHusk(next, context.actor, entry.card, {
          row: slot.row,
          slotIndex: slot.slotIndex,
          reason: 'Amorphous Mass',
          api,
        }).state;
      }
      return playCardFreeOntoBoard(next, context.actor, entry.card, slot.row, slot.slotIndex, api, cardCatalog).state;
    },
  },

  GH022_GENE_E_HUSK_FRONT: {
    run: ({ state, op, remainingOps, context, api }) => {
      const cands = api
        .collectTargetCandidates(state, 'OWN_FRONT_CARD', context, { bypassProtection: true })
        .filter((c) => {
          if (c.ref.kind !== 'BOARD_CARD') return false;
          const f = api.findBoardInstance(state, c.ref.instanceId);
          return Boolean(f && instIsMinion(f.instance) && f.instance.card.faceState !== 'VOID');
        });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'no Front minion to turn into a Husk.',
        {
          title: `${context.sourceCard.name} — Turn Own Front Minion into Husk`,
          description: 'Choose a minion in your Front row to turn into a 0/1 DUR 1 Husk.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = api.findBoardInstance(state, ref.instanceId);
      if (!found || found.instance.card.faceState === 'VOID') return state;
      const huskCard = makeHuskCardDefinition(found.instance.card, found.instance.owner);
      const next = api.updateBoardInstance(state, ref.instanceId, (inst) => ({
        ...inst,
        card: huskCard,
        currentAtk: 0,
        currentHp: 1,
        maxHp: 1,
        currentDur: 1,
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} (Gene E Auto): turned ${found.instance.card.name} into a Husk.`
      );
    },
  },

  GH025_GR_REDUCE_COSTS: {
    run: ({ state, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const maxX = Math.min(3, found.instance.absorbedCards.length);
      if (maxX <= 0) return state;
      const options: Array<{ label: string; ops: EffectOp[] }> = [];
      for (let x = 1; x <= maxX; x++) {
        options.push({
          label: `Consume ${x} → Reduce next card's costs by ${x}`,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH025_APPLY_REDUCE', payload: { x } }],
        });
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${found.instance.card.name} — G/R (Use) Consume X`,
          description: `Choose X (1–${maxX}) to Consume and reduce all costs of your next play by X.`,
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  GH025_APPLY_REDUCE: {
    run: ({ state, op, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const x = Number(op.payload?.x ?? 1);
      const cons = consumeAttachedCards(state, context.sourceInstanceId, x, {
        reason: `${context.sourceCard.name} G/R (Use)`,
        api,
      });
      if (!cons.success) return cons.state;
      const p = cons.state.players[context.actor];
      const next: MatchState = {
        ...cons.state,
        players: {
          ...cons.state.players,
          [context.actor]: {
            ...p,
            pendingCostReduction: { amount: (p.pendingCostReduction?.amount ?? 0) + x, filter: 'ANY' },
          },
        },
      };
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: Consumed ${x} → next card play costs reduced by ${x}!`
      );
    },
  },

  GH026_GENE_S_BURN: {
    run: ({ state, context, api }) => {
      let next = state;
      const p = next.players[context.actor];
      const targets = p.frontSlots.filter(
        (b): b is BoardCardInstance => b !== null && b.instanceId !== context.sourceInstanceId
      );
      for (const t of targets) {
        next = api.dealDamageToBoardCard(
          next,
          t.instanceId,
          1,
          `${context.sourceCard.name} (Gene S Auto)`,
          context.actor,
          { sourceInstanceId: context.sourceInstanceId ?? undefined }
        ).state;
      }
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        if (next.stage === 'GAME_OVER') break;
        next = api.dealDamageToPlayer(
          next,
          pid,
          1,
          `${context.sourceCard.name} (Gene S Auto)`,
          context.actor
        ).state;
      }
      return next;
    },
  },

  GH027_C_DISCARD_UNEXHAUST: {
    run: ({ state, op, remainingOps, context, api }) => {
      const p = state.players[context.actor];
      if (p.hand.length < 2) return state;
      const cands: PromptCandidate[] = p.hand.map((c, index) => ({
        id: `hand:${context.actor}:${index}`,
        label: c.isMpCard ? `MP (${c.name})` : c.name,
        sublabel: 'Discard',
        ref: { kind: 'HAND_INDEX', owner: context.actor, index },
      }));
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        cands,
        'requires 2 cards in hand to discard.',
        {
          minTargets: 2,
          maxTargets: 2,
          title: `${context.sourceCard.name} — Discard 2 to Unexhaust`,
          description: 'Select 2 cards from your hand to discard and unexhaust Gene Wrangler.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const indices = refs
        .filter((r): r is { kind: 'HAND_INDEX'; owner: PlayerId; index: number } => r.kind === 'HAND_INDEX')
        .map((r) => r.index)
        .sort((a, b) => b - a);
      if (indices.length !== 2) return state;
      const p = state.players[context.actor];
      const discarded = indices.map((i) => p.hand[i]);
      const remSet = new Set(indices);
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: { ...p, hand: p.hand.filter((_, i) => !remSet.has(i)) },
        },
      };
      for (const dc of discarded) {
        next = api.sendCardToDiscard(next, context.actor, dc);
      }
      next = api.updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
        ...inst,
        exhausted: false,
      }));
      return api.pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} C (Use): discarded 2 and unexhausted itself.`
      );
    },
  },

  GH027_GR_CONSUME_ALL_ABSORB: {
    run: ({ state, op, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.exhausted) return state;
      const maxHpAllowed = found.instance.absorbedCards.length;
      const allMinions = api.collectTargetCandidates(state, 'OTHER_MINION', context, {
        requireHpStat: true,
        bypassProtection: true,
      });
      const eligible = allMinions.filter((c) => {
        if (c.ref.kind !== 'BOARD_CARD') return false;
        const f = api.findBoardInstance(state, c.ref.instanceId);
        if (!f || !f.instance.exhausted) return false;
        const hp = getEffectiveBoardHp(f.instance);
        return hp !== null && hp <= maxHpAllowed;
      });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        eligible,
        'no exhausted minion with HP <= attached count.',
        {
          title: `${found.instance.card.name} — Consume All & Absorb Exhausted Minion`,
          description: `Exhaust self & Consume all (${maxHpAllowed}) attached cards to Absorb an exhausted minion with HP <= ${maxHpAllowed}.`,
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD' || !context.sourceInstanceId) return state;
      const found = api.findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      let next = api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        exhausted: true,
        lockedExhaustedIds: Array.from(new Set([...inst.lockedExhaustedIds, inst.instanceId])),
      }));
      const count = found.instance.absorbedCards.length;
      if (count > 0) {
        const cons = consumeAttachedCards(next, context.sourceInstanceId, count, {
          reason: `${found.instance.card.name} G/R (Use)`,
          api,
        });
        next = cons.state;
      }
      return absorbTargetOntoHost(
        next,
        ref.instanceId,
        context.sourceInstanceId,
        { reason: `${found.instance.card.name} (locked exhausted)` },
        api
      ).state;
    },
  },
};

export const GENE_HUNTERS_CARDS: Record<string, CardScriptDefinition> = {
  HUSK_TOKEN: {
    cardId: 'HUSK_TOKEN',
    hooks: {
      getDynamicAttackDamageBonus: ({ state, owner, target }) => {
        if (!instIsBuilding(target)) return 0;
        const count = hasActiveGeneFromCard(state, owner, 'GH019');
        return count * 2;
      },
    },
  },

  GH001: {
    cardId: 'GH001',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'GH_RAISE_TARGET_HP', label: 'Raise target HP by 1', payload: { amount: 1 } }],
    gene: {
      abilities: [
        {
          abilityId: 'gh001-gene-gr-use',
          label: 'Gene G/R (Use): Consume 2 → +2 HP to minion',
          activationType: 'USE',
          allowedPhases: ['G', 'R'],
          opt: true,
          preValidate: ({ state, playerId, sourceInstanceId }) => {
            if (sourceInstanceId) {
              const self = findBoardInstance(state, sourceInstanceId)?.instance;
              return self && self.absorbedCards.length >= 2
                ? null
                : 'Requires at least 2 Absorbed cards to Consume.';
            }
            const hasHost = getAllControlledInstances(state, playerId).some(
              (b) => b.absorbedCards.length >= 2
            );
            return hasHost ? null : 'Requires at least 2 Absorbed cards to Consume.';
          },
          ops: [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'GH_CONSUME_THEN',
              payload: {
                count: 2,
                thenOps: [{ op: 'GAIN_TARGET_HP', amount: 2, filter: 'ANY_MINION' }],
              },
            },
          ],
        },
      ],
      hooks: {
        onBeforeDestroy: ({
          state,
          self,
          owner,
          destroyer,
          destroyerInstanceId,
          reason,
          bypassSave,
          isObliterate,
          api,
        }) => {
          if (bypassSave || isObliterate || self.customFlags?.gh001SaveDeclined) {
            return { state, preventDestroy: false };
          }
          if (reason.includes('battle') || reason.includes('DUR reached 0')) {
            return { state, preventDestroy: false };
          }
          // Infuseal Gene only prevents destruction by a Spell
          let fromSpell = /spell/i.test(reason);
          if (!fromSpell && destroyerInstanceId) {
            const srcInst = api.findBoardInstance(state, destroyerInstanceId)?.instance;
            if (srcInst && instIsSpell(srcInst)) fromSpell = true;
          }
          if (!fromSpell) {
            // Also check active stack item or top discard if a spell resolved from hand/back
            const rLower = reason.toLowerCase();
            const isSpellCardByName = (c: CardDefinition) =>
              /\bspell\b/i.test(c.type) && rLower.includes(c.name.toLowerCase());
            const anySpellOnFieldOrDiscard = (['P1', 'P2'] as PlayerId[]).some((pid) => {
              const p = state.players[pid];
              return (
                [...p.frontSlots, ...p.backSlots].some((b) => b && isSpellCardByName(b.card)) ||
                p.discard.slice(0, 3).some(isSpellCardByName)
              );
            });
            if (anySpellOnFieldOrDiscard) fromSpell = true;
          }
          if (!fromSpell) return { state, preventDestroy: false };
          const optKey = `gh001:gene:${self.instanceId}`;
          if ((state.players[owner].optUsed[optKey] ?? 0) >= 1) {
            return { state, preventDestroy: false };
          }
          const curHp = self.currentHp ?? 0;
          if (curHp < 4) return { state, preventDestroy: false };
          if (!state.pendingPrompt) {
            return {
              state: {
                ...state,
                pendingPrompt: {
                  kind: 'CHOOSE_OPTION',
                  player: owner,
                  title: `${self.card.name} — Prevent Spell Destruction?`,
                  description: `Lower ${self.card.name}'s HP by 3 to prevent destruction (${reason})?`,
                  options: [
                    {
                      label: 'Lower HP by 3 → Prevent destruction',
                      ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH001_GENE_SAVE_ACCEPT' }],
                    },
                    {
                      label: 'Decline (Allow destruction)',
                      ops: [
                        {
                          op: 'FACTION_CUSTOM',
                          handlerId: 'GH001_GENE_SAVE_DECLINE',
                          payload: { destroyer, destroyerInstanceId, reason },
                        },
                      ],
                    },
                  ],
                  remainingOps: [],
                  context: {
                    actor: owner,
                    sourceCard: self.card,
                    sourceInstanceId: self.instanceId,
                  },
                },
              },
              preventDestroy: true,
            };
          }
          let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
            ...inst,
            currentHp: (inst.currentHp ?? 0) - 3,
          }));
          next = {
            ...next,
            players: {
              ...next.players,
              [owner]: {
                ...next.players[owner],
                optUsed: { ...next.players[owner].optUsed, [optKey]: 1 },
              },
            },
          };
          next = api.pushEvent(
            next,
            owner,
            'EFFECT',
            `${self.card.name} (Infuseal Gene OPT): lowered HP by 3 to prevent destruction!`
          );
          return { state: next, preventDestroy: true };
        },
      },
    },
  },

  GH002: {
    cardId: 'GH002',
    phaseAuto: {
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'GH002_E_ABSORB_DISCARD_HUSK', label: 'Absorb discard card as Husk' }],
    },
    gene: {
      abilities: [
        {
          abilityId: 'gh002-gene-gr-use',
          label: 'Gene G/R (Use): Consume 1 → +2 DUR',
          activationType: 'USE',
          allowedPhases: ['G', 'R'],
          opt: true,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH002_GENE_ADD_DUR' }],
        },
      ],
      hooks: {
        onBeforeDestroy: ({ state, self, owner, reason, bypassSave, api }) => {
          if (bypassSave || reason.includes('battle') || reason.includes('0 HP') || reason.includes('DUR reached 0')) {
            return { state, preventDestroy: false };
          }
          if ((self.currentDur ?? 0) < 4) return { state, preventDestroy: false };
          const next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
            ...inst,
            currentDur: 1,
          }));
          return {
            state: api.pushEvent(
              next,
              owner,
              'EFFECT',
              `${self.card.name} (Dinomoss Gene): set DUR to 1 instead of being destroyed/obliterated!`
            ),
            preventDestroy: true,
          };
        },
      },
    },
  },

  GH003: {
    cardId: 'GH003',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'GH003_PLAY_CHOICE', label: 'Consume 2 to enable Gene effects' }],
    hooks: {
      suppressesGeneEffects: (inst) => !inst.customFlags?.geneSuppressionDisabled,
      onBeforeDestroy: ({ state, self, owner, bypassSave, api }) => {
        if (bypassSave) return { state, preventDestroy: false };
        const res = tryTriggerGh003LeaveTransfer(state, self, owner, api);
        return { state: res.state, preventDestroy: res.triggered };
      },
      onBeforeNonDestroyLeaveField: ({ state, self, owner, api }) => {
        const res = tryTriggerGh003LeaveTransfer(state, self, owner, api);
        return { state: res.state, preventLeave: res.triggered };
      },
    },
    gene: {
      phaseAuto: {
        S: [{ op: 'FACTION_CUSTOM', handlerId: 'GH003_GENE_S_REVERT' }],
      },
      abilities: [
        {
          abilityId: 'gh003-gene-s-use',
          label: 'Gene S (Use): Exhaust, Consume X → Set stats to X',
          activationType: 'USE',
          allowedPhases: ['S'],
          opt: true,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH003_GENE_SET_STATS' }],
        },
      ],
    },
  },

  GH004: {
    cardId: 'GH004',
    phaseAuto: {
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'GH004_E_ABSORB_TOP_DECK_HUSK', label: 'Absorb top of deck as Husk' }],
    },
    gene: {
      abilities: [
        {
          abilityId: 'gh004-gene-g-use',
          label: 'Gene G (Use): Consume 1 → Play Zomblight from discard free',
          activationType: 'USE',
          allowedPhases: ['G'],
          opt: true,
          preValidate: ({ state, playerId }) => {
            const p = state.players[playerId];
            if (!p.discard.some((c) => c.id === 'GH004' && c.faceState !== 'HUSK')) {
              return 'Requires a Zomblight in your discard.';
            }
            if (!findOpenUnlockedSlot(state, playerId, ['front', 'back'])) {
              return 'Requires an open Front or Back slot.';
            }
            return null;
          },
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH004_GENE_PLAY_DISCARD_ZOMBLIGHT' }],
        },
      ],
    },
  },

  GH005: {
    cardId: 'GH005',
    abilities: [
      {
        abilityId: 'gh005-gr-exh',
        label: 'G/R (Exh): Destroy own minion → Deal X+2 DMG',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH005_LAUNCH', label: 'Launch own minion' }],
      },
    ],
  },

  GH006: {
    cardId: 'GH006',
    phaseAuto: {
      R: [{ op: 'FACTION_CUSTOM', handlerId: 'GH006_R_AUTO', label: 'Consume X, mill X, destroy total HP = X' }],
    },
    gene: {
      abilities: [
        {
          abilityId: 'gh006-gene-g-exh',
          label: 'Gene G (Exh): Look at top 5, draw 1',
          activationType: 'EXH',
          allowedPhases: ['G'],
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH006_GENE_TOP5_DRAW1' }],
        },
      ],
    },
  },

  GH007: {
    cardId: 'GH007',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'GH007_PLAY_ABSORB_ALL', label: 'Absorb all own field cards' }],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'GH007_START_REVERT_TEMP' }],
    },
    hooks: {
      onCardAbsorbed: ({ state, self, owner, absorberInst, api }) => {
        if (absorberInst.instanceId !== self.instanceId) return state;
        const next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentAtk: (inst.currentAtk ?? 0) + 1,
          currentHp: (inst.currentHp ?? 0) + 1,
          maxHp: (inst.maxHp ?? 0) + 1,
          customCounters: {
            ...inst.customCounters,
            ulTempAtk: (inst.customCounters?.ulTempAtk ?? 0) + 1,
            ulTempHp: (inst.customCounters?.ulTempHp ?? 0) + 1,
          },
        }));
        return api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Auto): +1/+1 until next Start phase from Absorbing.`
        );
      },
      onBattleDestroyedTarget: ({ state, self, attackerOwner, target, api }) => {
        if (state.phase !== 'C') return state;
        const excess = target.currentHp !== null && target.currentHp < 0 ? -target.currentHp : 0;
        if (excess <= 0) return state;
        return api.runEffectOps(
          state,
          [{ op: 'FACTION_CUSTOM', handlerId: 'GH007_DIVIDE_OVERKILL', payload: { excess } }],
          { actor: attackerOwner, sourceCard: self.card, sourceInstanceId: self.instanceId }
        );
      },
    },
    gene: {
      phaseAuto: {
        S: [{ op: 'FACTION_CUSTOM', handlerId: 'GH007_GENE_START' }],
      },
    },
  },

  GH008: {
    cardId: 'GH008',
    hooks: {
      onDestroyed: ({ state, self, owner, api }) => {
        const trueOwner = self.owner ?? owner;
        if (!state.players[trueOwner].discard.some((c) => c.id === 'GH008' && c.faceState !== 'HUSK')) {
          return state;
        }
        return api.runEffectOps(
          state,
          [{ op: 'FACTION_CUSTOM', handlerId: 'GH008_DESTROYED_ABSORB' }],
          { actor: owner, sourceCard: self.card, sourceInstanceId: null }
        );
      },
    },
    gene: {
      phaseAuto: {
        D: [{ op: 'FACTION_CUSTOM', handlerId: 'GH008_GENE_D_HUSK' }],
      },
    },
  },

  GH009: {
    cardId: 'GH009',
    hooks: {
      onAbsorbedCardOrphanedOrConsumed: gh009OnAbsorbedOrphanedOrConsumed,
    },
    gene: {
      hooks: {
        onAbsorbedCardOrphanedOrConsumed: gh009OnAbsorbedOrphanedOrConsumed,
      },
    },
  },

  GH010: {
    cardId: 'GH010',
    onPlay: [{ op: 'UNEXHAUST_SELF' }],
    abilities: [
      {
        abilityId: 'gh010-r-exh',
        label: 'R (Exh): Consume X-1 & Absorb target',
        activationType: 'EXH',
        allowedPhases: ['R'],
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH010_R_ABSORB', label: 'Consume X-1 & Absorb' }],
      },
    ],
    gene: {
      abilities: [
        {
          abilityId: 'gh010-gene-e-use',
          label: 'Gene E (Use): Consume highest stat → Return Absorbed to Hand',
          activationType: 'USE',
          allowedPhases: ['E'],
          opt: true,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH010_GENE_E_RETURN' }],
        },
      ],
    },
  },

  GH011: {
    cardId: 'GH011',
    abilities: [
      {
        abilityId: 'gh011-gr-use',
        label: 'G/R (Use): Consume 1 → Absorb self onto another card',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH011_GR_ABSORB_SELF' }],
      },
    ],
    gene: {
      phaseAuto: {
        S: [{ op: 'FACTION_CUSTOM', handlerId: 'GH011_GENE_S_DECAY' }],
      },
    },
  },

  GH012: {
    cardId: 'GH012',
    onPlay: [{ op: 'DRAW_CARDS', count: 1, target: 'actor' }],
    gene: {
      phaseAuto: {
        D: [{ op: 'FACTION_CUSTOM', handlerId: 'GH012_GENE_D_CONSUME_DRAW' }],
      },
    },
  },

  GH013: {
    cardId: 'GH013',
    hooks: {
      convertsAllControlledCostsToAbsorb: true,
      onOwnerPlayedCard: ({ state, self, owner, playedInst, api }) => {
        if (cardHasFaction(playedInst.card, 'Gene Hunters')) return state;
        return api.runEffectOps(
          state,
          [{ op: 'FACTION_CUSTOM', handlerId: 'GH013_NON_GH_COST' }],
          { actor: owner, sourceCard: self.card, sourceInstanceId: self.instanceId }
        );
      },
    },
    gene: {
      hooks: {
        onOwnerPlayedCard: ({ state, self, owner, playedInst, api }) => {
          // Canon ruling: opponent-owned cards only
          if (playedInst.owner === owner) return state;
          const next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
            ...inst,
            currentHp: (inst.currentHp ?? 0) + 2,
            maxHp: (inst.maxHp ?? 0) + 2,
          }));
          return api.pushEvent(
            next,
            owner,
            'EFFECT',
            `${self.card.name} (Gene Converter Gene): +2 HP from playing an opponent-owned card!`
          );
        },
      },
    },
  },

  GH014: {
    cardId: 'GH014',
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'GH014_PLAY_FLAG' }],
    hooks: {
      onOwnerDestroyedCard: ({ state, self, owner, destroyerInstanceId, api }) => {
        if (destroyerInstanceId !== self.instanceId) return state;
        const opp = api.otherPlayer(owner);
        // Check top of opp or own discard for newly destroyed card
        for (const pid of [opp, owner] as PlayerId[]) {
          const d = state.players[pid].discard;
          if (d.length > 0 && d[0].destroyedBeforeDiscard && d[0].faceState !== 'VOID') {
            const top = d[0];
            const husk = makeHuskCardDefinition(top, top.originalOwner ?? pid);
            const entry = buildAbsorbedEntry(husk, top.originalOwner ?? pid, state.nextEventSeq, {
              faceDownHusk: true,
            });
            let next: MatchState = {
              ...state,
              players: { ...state.players, [pid]: { ...state.players[pid], discard: d.slice(1) } },
            };
            next = api.updateBoardInstance(next, self.instanceId, (inst) => ({
              ...inst,
              absorbedCards: [...inst.absorbedCards, entry],
            }));
            next = api.pushEvent(
              next,
              owner,
              'EFFECT',
              `${self.card.name} (Auto): Absorbed destroyed ${top.name} as a Husk.`
            );
            return fireOnCardAbsorbedHooks(next, self.instanceId, husk, api);
          }
        }
        return state;
      },
    },
    gene: {
      abilities: [
        {
          abilityId: 'gh014-gene-g-use',
          label: 'Gene G (Use): Consume X (<=3) → X+1 DMG to card',
          activationType: 'USE',
          allowedPhases: ['G'],
          opt: true,
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH014_GENE_CONSUME_DMG' }],
        },
      ],
    },
  },

  GH015: {
    cardId: 'GH015',
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'GH015_S_TUTOR_ABSORB', label: 'Search deck & Absorb' }],
    },
    hooks: {
      onOwnerDrewCard: ({ state, self, owner, api }) => {
        if (state.pendingPrompt) return state;
        const optKey = `gh015:draw:${self.instanceId}`;
        const p = state.players[owner];
        if ((p.optUsed[optKey] ?? 0) >= 1) return state;
        if (p.hand.length === 0 || p.deck.length + p.discard.length === 0) return state;
        const withOpt: MatchState = {
          ...state,
          players: {
            ...state.players,
            [owner]: { ...p, optUsed: { ...p.optUsed, [optKey]: 1 } },
          },
        };
        return api.runEffectOps(
          withOpt,
          [{ op: 'FACTION_CUSTOM', handlerId: 'GH015_DRAW_OPT' }],
          { actor: owner, sourceCard: self.card, sourceInstanceId: self.instanceId }
        );
      },
    },
    gene: {
      abilities: [
        {
          abilityId: 'gh015-gene-gr-use',
          label: 'Gene G/R (Use): Consume 1 → +2 HP',
          activationType: 'USE',
          allowedPhases: ['G', 'R'],
          opt: true,
          ops: [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'GH_CONSUME_THEN',
              payload: { count: 1, thenOps: [{ op: 'GAIN_SELF_HP', amount: 2 }] },
            },
          ],
        },
      ],
    },
  },

  GH016: {
    cardId: 'GH016',
    abilities: [
      {
        abilityId: 'gh016-gr-use',
        label: 'G/R (Use): Consume 3 → Attack any card with HP',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        preValidate: ({ state, playerId, card }) => {
          const ownMatches = getAllControlledInstances(state, playerId).filter(
            (b) =>
              b.card.id === card.id ||
              b.copiedEffectCard?.id === card.id ||
              b.absorbedCards.some((a) => a.allEffectsAsGene && a.card.id === card.id)
          );
          const readyInstances = ownMatches.filter(
            (b) => !isBoardCardInactive(b) && b.absorbedCards.length >= 3
          );
          if (readyInstances.length === 0) {
            return 'Requires an active instance with at least 3 Absorbed cards.';
          }
          const opp = otherPlayer(playerId);
          const canSelfAttack = hasFactionAccess(
            state.players[playerId],
            'Arena',
            4,
            undefined,
            state
          );
          const hasTarget = (['P1', 'P2'] as PlayerId[]).some((pid) => {
            const pBoard = state.players[pid];
            return [...pBoard.frontSlots, ...pBoard.backSlots].some((b) => {
              if (!b || isBoardCardInactive(b) || getEffectiveBoardHp(b) === null) return false;
              if (getEffectiveHooksForInstance(b).some((h) => Boolean(h.cannotBeAttacked))) {
                return false;
              }
              const isSheltered = [...pBoard.frontSlots, ...pBoard.backSlots].some(
                (s) => s !== null && !isBoardCardInactive(s) && s.shelteredIds.includes(b.instanceId)
              );
              if (isSheltered) return false;
              if (b.controller === opp) return true;
              if (canSelfAttack && b.controller === playerId) {
                return readyInstances.some((r) => r.instanceId !== b.instanceId);
              }
              return false;
            });
          });
          return hasTarget ? null : 'Requires an attackable card with an HP stat.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH016_GR_ATTACK' }],
      },
    ],
    hooks: {
      cannotAttackNaturally: true,
    },
    gene: {
      hooks: {
        getDynamicAttackDamageBonus: ({ state, self, owner }) => {
          return getEffectiveBoardAtk(state, owner, self) ?? 0;
        },
      },
    },
  },

  GH017: {
    cardId: 'GH017',
    abilities: [
      {
        abilityId: 'gh017-gr-use',
        label: 'G/R (Use): Absorb different-faction card from hand',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH017_GR_ABSORB_HAND' }],
      },
    ],
    gene: {
      phaseAuto: {
        S: [{ op: 'FACTION_CUSTOM', handlerId: 'GH017_GENE_S_PLAY_ABSORBED' }],
      },
    },
  },

  GH018: {
    cardId: 'GH018',
    hooks: {
      getIncomingDamageReduction: ({ options }) => {
        if (options?.isBackSource === true) return 2;
        if (options?.isBattleDamage && options?.isFrontSource === true) return 1;
        return 0;
      },
    },
    gene: {
      hooks: {
        onBeforeDestroy: ({
          state,
          self,
          owner,
          destroyer,
          destroyerInstanceId,
          reason,
          bypassSave,
          api,
        }) => {
          if (
            bypassSave ||
            destroyer === 'SYSTEM' ||
            destroyer === owner ||
            self.customFlags?.gh018SaveDeclined
          ) {
            return { state, preventDestroy: false };
          }
          if (reason.includes('battle') || reason.includes('DUR reached 0')) {
            return { state, preventDestroy: false };
          }
          if (self.absorbedCards.length < 2 || (self.currentHp ?? 1) <= 0) {
            return { state, preventDestroy: false };
          }
          if (!state.pendingPrompt) {
            return {
              state: {
                ...state,
                pendingPrompt: {
                  kind: 'CHOOSE_OPTION',
                  player: owner,
                  title: `${self.card.name} — Prevent Destruction?`,
                  description: `Consume 2 Absorbed cards to prevent opponent effect destruction (${reason})?`,
                  options: [
                    {
                      label: 'Consume 2 → Prevent destruction',
                      ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH018_GENE_SAVE_ACCEPT' }],
                    },
                    {
                      label: 'Decline (Allow destruction)',
                      ops: [
                        {
                          op: 'FACTION_CUSTOM',
                          handlerId: 'GH018_GENE_SAVE_DECLINE',
                          payload: { destroyer, destroyerInstanceId, reason },
                        },
                      ],
                    },
                  ],
                  remainingOps: [],
                  context: {
                    actor: owner,
                    sourceCard: self.card,
                    sourceInstanceId: self.instanceId,
                  },
                },
              },
              preventDestroy: true,
            };
          }
          const cons = consumeAttachedCards(state, self.instanceId, 2, {
            reason: 'Raptortoise Gene',
            api,
          });
          if (!cons.success) return { state: cons.state, preventDestroy: false };
          return {
            state: api.pushEvent(
              cons.state,
              owner,
              'EFFECT',
              `${self.card.name} (Raptortoise Gene): Consumed 2 to prevent opponent effect destruction!`
            ),
            preventDestroy: true,
          };
        },
      },
    },
  },

  GH019: {
    cardId: 'GH019',
    abilities: [
      {
        abilityId: 'gh019-g-use',
        label: 'G (Use): Play up to 2 from deck top as Husks',
        activationType: 'USE',
        allowedPhases: ['G'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH019_G_HUSKS' }],
      },
    ],
    gene: {
      // Passive Husk +2 ATK vs Buildings is evaluated dynamically on HUSK_TOKEN via hasActiveGeneFromCard('GH019')
      hooks: {},
    },
  },

  GH020: {
    cardId: 'GH020',
    onPlay: [
      {
        op: 'FACTION_CUSTOM',
        handlerId: 'GH020_CHECK_FREE_PLAY',
      },
    ],
    abilities: [
      {
        abilityId: 'gh020-e-use',
        label: 'E (Use): Obliterate 1 Absorbed → +1 HP (+1 ATK if Gene)',
        activationType: 'USE',
        allowedPhases: ['E'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH020_E_OBLITERATE_ABSORBED' }],
      },
    ],
    hooks: {
      onCardAbsorbed: ({ state, self, owner, absorberInst, api }) => {
        if (absorberInst.instanceId !== self.instanceId) return state;
        return api.dealDamageToBoardCard(
          state,
          self.instanceId,
          1,
          `${self.card.name} (Auto)`,
          owner,
          { sourceInstanceId: self.instanceId }
        ).state;
      },
    },
  },

  GH021: {
    cardId: 'GH021',
    hooks: {
      onBattleDestroyedTarget: ({ state, self, attackerOwner, target, targetOwner, api }) => {
        const discardOwner = target.card.originalOwner ?? target.owner ?? targetOwner;
        const d = state.players[discardOwner].discard;
        const idx = d.findIndex((c) => c.id === target.card.id || c.originalFace?.id === target.card.id);
        if (idx === -1) return state;
        const picked = d[idx];
        const isHusk = target.card.faceState === 'HUSK';
        const storedCard = isHusk ? makeHuskCardDefinition(picked, target.owner) : picked;
        const entry = buildAbsorbedEntry(storedCard, target.owner, state.nextEventSeq, {
          faceDownHusk: isHusk,
        });
        let next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [discardOwner]: { ...state.players[discardOwner], discard: d.filter((_, i) => i !== idx) },
          },
        };
        next = api.updateBoardInstance(next, self.instanceId, (inst) => ({
          ...inst,
          absorbedCards: [...inst.absorbedCards, entry],
        }));
        next = api.pushEvent(
          next,
          attackerOwner,
          'EFFECT',
          `${self.card.name} (Auto): Absorbed ${target.card.name} destroyed in battle!`
        );
        return fireOnCardAbsorbedHooks(next, self.instanceId, storedCard, api);
      },
    },
    gene: {
      hooks: {
        modifyAllyAtk: ({ self, ally }) => {
          if (self.instanceId !== ally.instanceId) return 0;
          return self.absorbedCards.length >= 5 ? 2 : 0;
        },
      },
    },
  },

  GH022: {
    cardId: 'GH022',
    hooks: {
      onCardAbsorbed: ({ state, self, owner, absorberInst, absorbedCard, api }) => {
        if (absorbedCard.id !== 'GH022') return state;
        // Only fires when `self` just left the field because it was Absorbed onto absorberInst
        if (api.findBoardInstance(state, self.instanceId) !== null) return state;
        return api.runEffectOps(
          state,
          [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'GH022_PLAY_PREV_ABSORBED',
              payload: { absorberInstanceId: absorberInst.instanceId },
            },
          ],
          { actor: owner, sourceCard: absorbedCard, sourceInstanceId: absorberInst.instanceId }
        );
      },
    },
    gene: {
      phaseAuto: {
        E: [{ op: 'FACTION_CUSTOM', handlerId: 'GH022_GENE_E_HUSK_FRONT' }],
      },
    },
  },

  GH023: {
    cardId: 'GH023',
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'GH_SELF_HEAL', payload: { amount: 3 } }],
    },
    gene: {
      hooks: {
        onDefendedBattle: ({ state, self, defenderOwner, attacker, api }) => {
          if (!api.findBoardInstance(state, attacker.instanceId)) return state;
          return api.dealDamageToBoardCard(
            state,
            attacker.instanceId,
            1,
            `${self.card.name} (Cacupine Gene)`,
            defenderOwner,
            { sourceInstanceId: self.instanceId }
          ).state;
        },
      },
    },
  },

  GH024: {
    cardId: 'GH024',
    hooks: {
      onBattleComplete: ({ state, self, opponent, api }) => {
        const freshSelf = api.findBoardInstance(state, self.instanceId);
        const freshOpp = api.findBoardInstance(state, opponent.instanceId);
        if (!freshSelf || !freshOpp) return state;
        const sHp = getEffectiveBoardHp(freshSelf.instance);
        const oHp = getEffectiveBoardHp(freshOpp.instance);
        if ((sHp !== null && sHp <= 0) || (oHp !== null && oHp <= 0)) return state;
        return absorbTargetOntoHost(
          state,
          freshOpp.instance.instanceId,
          freshSelf.instance.instanceId,
          { allEffectsAsGene: true, reason: `${freshSelf.instance.card.name} (Auto)` },
          api
        ).state;
      },
    },
    gene: {
      hooks: {
        onCardAbsorbed: ({ state, self, owner, absorberInst, api }) => {
          if (absorberInst.instanceId !== self.instanceId) return state;
          const next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
            ...inst,
            currentHp: (inst.currentHp ?? 0) + 1,
            maxHp: (inst.maxHp ?? 0) + 1,
          }));
          return api.pushEvent(
            next,
            owner,
            'EFFECT',
            `${self.card.name} (Amoeba Gene): +1 HP on Absorbing.`
          );
        },
      },
    },
  },

  GH025: {
    cardId: 'GH025',
    abilities: [
      {
        abilityId: 'gh025-gr-use',
        label: 'G/R (Use): Consume X (<=3) → Reduce next play costs by X',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH025_GR_REDUCE_COSTS' }],
      },
    ],
    gene: {
      hooks: {
        onDestroyed: ({ state, self, owner, api }) => {
          // Zal is not a faction (ZLR01/ZLR02), so Zal cards do not qualify as "a different faction"
          const usedByOwner: Record<PlayerId, Set<number>> = {
            P1: new Set<number>(),
            P2: new Set<number>(),
          };
          const matches: Array<{
            card: CardDefinition;
            originalOwner: PlayerId;
            orphanIdx: number;
          }> = [];
          for (const e of self.absorbedCards) {
            if (e.faceDownHusk || e.card.faction === 'Zal' || cardHasFaction(e.card, self.card.faction)) {
              continue;
            }
            const origP = state.players[e.originalOwner];
            const orphanIdx = origP.orphans.findIndex(
              (o, idx) => o.id === e.card.id && !usedByOwner[e.originalOwner].has(idx)
            );
            if (orphanIdx !== -1) {
              usedByOwner[e.originalOwner].add(orphanIdx);
              matches.push({
                card: origP.orphans[orphanIdx],
                originalOwner: e.originalOwner,
                orphanIdx,
              });
            }
          }
          if (matches.length === 0) return state;
          if (matches.length >= 2 && !state.pendingPrompt) {
            const cands: PromptCandidate[] = matches.map((m) => ({
              id: `orphan:${m.originalOwner}:${m.orphanIdx}`,
              label: m.card.name,
              sublabel: `${m.card.faction} · ${m.card.type}`,
              ref: { kind: 'DISCARD_INDEX', owner: m.originalOwner, index: m.orphanIdx },
            }));
            return api.promptZoneSelection(
              state,
              { op: 'FACTION_CUSTOM', handlerId: 'GH025_RECOVER_ORPHAN' },
              [],
              { actor: owner, sourceCard: self.card, sourceInstanceId: self.instanceId },
              cands,
              'no different-faction Absorbed card available.',
              {
                minTargets: 1,
                maxTargets: 1,
                title: `${self.card.name} — Recover Absorbed Card`,
                description: 'Choose an Absorbed card of a different faction to put into your hand.',
              }
            ).state;
          }
          const chosen = matches[0];
          const origP = state.players[chosen.originalOwner];
          const taken = origP.orphans[chosen.orphanIdx];
          let next: MatchState = {
            ...state,
            players: {
              ...state.players,
              [chosen.originalOwner]: {
                ...origP,
                orphans: origP.orphans.filter((_, i) => i !== chosen.orphanIdx),
              },
            },
          };
          const destP = next.players[owner];
          next = {
            ...next,
            players: {
              ...next.players,
              [owner]: { ...destP, hand: [...destP.hand, taken] },
            },
          };
          return api.pushEvent(
            next,
            owner,
            'EFFECT',
            `${self.card.name} (Repurposer Gene): put Absorbed ${taken.name} into hand on destroy!`
          );
        },
      },
    },
  },

  GH026: {
    cardId: 'GH026',
    phaseAuto: {
      E: [{ op: 'DEAL_DAMAGE', amount: 1, filter: 'ANY_TARGET', maxTargets: 1 }],
    },
    hooks: {
      onDefendedBattle: ({ state, self, defenderOwner, attacker, attackerOwner, api }) => {
        if (attackerOwner === defenderOwner) return state;
        const fresh = api.findBoardInstance(state, attacker.instanceId);
        if (!fresh) return state;
        const hpAfter = fresh.instance.currentHp !== null ? Math.max(0, fresh.instance.currentHp - 1) : null;
        const durAfter = fresh.instance.currentDur !== null ? Math.max(0, fresh.instance.currentDur - 1) : null;
        return api.updateBoardInstance(state, attacker.instanceId, (inst) => ({
          ...inst,
          currentHp: hpAfter,
          currentDur: durAfter,
        }));
      },
      onBattleComplete: ({ state, self, selfOwner, opponent, opponentOwner, isAttacker, api }) => {
        if (!isAttacker || opponentOwner === selfOwner) return state;
        const fresh = api.findBoardInstance(state, opponent.instanceId);
        if (!fresh) return state;
        const hpAfter = fresh.instance.currentHp !== null ? Math.max(0, fresh.instance.currentHp - 1) : null;
        const durAfter = fresh.instance.currentDur !== null ? Math.max(0, fresh.instance.currentDur - 1) : null;
        return api.updateBoardInstance(state, opponent.instanceId, (inst) => ({
          ...inst,
          currentHp: hpAfter,
          currentDur: durAfter,
        }));
      },
      onAffectedByEffect: ({ state, self, owner, actor, sourceInstanceId, api }) => {
        if (actor === owner || !sourceInstanceId) return state;
        const fresh = api.findBoardInstance(state, sourceInstanceId);
        if (!fresh || fresh.instance.controller === owner) return state;
        const prevHp = fresh.instance.currentHp;
        const hpAfter = prevHp !== null ? Math.max(0, prevHp - 1) : null;
        const durAfter = fresh.instance.currentDur !== null ? Math.max(0, fresh.instance.currentDur - 1) : null;
        let next = api.updateBoardInstance(state, sourceInstanceId, (inst) => ({
          ...inst,
          currentHp: hpAfter,
          currentDur: durAfter,
        }));
        next = api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Auto): lowered ${fresh.instance.card.name}'s HP and DUR by 1.`
        );
        if (prevHp !== null && prevHp > 0 && hpAfter === 0) {
          const latest = api.findBoardInstance(next, sourceInstanceId);
          if (latest) {
            next = api.destroyBoardCard(
              next,
              latest.playerId,
              latest.row,
              latest.slotIndex,
              owner,
              `${self.card.name} (Auto)`
            );
          }
        }
        return next;
      },
    },
    gene: {
      phaseAuto: {
        S: [{ op: 'FACTION_CUSTOM', handlerId: 'GH026_GENE_S_BURN' }],
      },
    },
  },

  GH027: {
    cardId: 'GH027',
    abilities: [
      {
        abilityId: 'gh027-c-use',
        label: 'C (Use): Discard 2 → Unexhaust self',
        activationType: 'USE',
        allowedPhases: ['C'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          state.players[playerId].hand.length >= 2 ? null : 'Requires 2 cards in hand to discard.',
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH027_C_DISCARD_UNEXHAUST' }],
      },
      {
        abilityId: 'gh027-gr-use',
        label: 'G/R (Use): Exhaust, Consume all → Absorb exhausted minion',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'GH027_GR_CONSUME_ALL_ABSORB' }],
      },
    ],
    gene: {
      hooks: {
        suppressesGeneEffects: () => true,
      },
    },
  },
};

GENE_HUNTERS_CUSTOM_OPS.GH020_CHECK_FREE_PLAY = {
  run: ({ state, context, api }) => {
    if (!context.sourceInstanceId) return state;
    const found = api.findBoardInstance(state, context.sourceInstanceId);
    if (!found || !found.instance.customFlags?.playedForFree) return state;
    const next = api.updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
      ...inst,
      currentAtk: (inst.currentAtk ?? 0) + 1,
    }));
    return api.pushEvent(
      next,
      context.actor,
      'EFFECT',
      `${found.instance.card.name} (Play): gained +1 ATK because it was played for free!`
    );
  },
};
