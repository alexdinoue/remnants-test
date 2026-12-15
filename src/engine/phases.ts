import { cleanupArenaEndPhase, isCrowdMember, notifyCardUnexhausted } from './arena';
import {
  OPENING_HAND_SIZE,
  PHASE_LABELS,
  PHASE_SEQUENCE,
  collectSortedActiveBoardInstances,
  drawCardsForPlayer,
  findBoardInstance,
  isBoardCardInactive,
  isBoardInstanceImmuneToCardEffects,
  makeBoardInstance,
  otherPlayer,
  pushEvent,
  revertTemporaryModifiers,
  sendCardToDiscard,
  updateBoardInstance,
} from './board';
import {
  getCardScript,
  getEffectiveHooksForInstance,
  getEffectivePhaseAutoForInstance,
} from './cards';
import { hasPendingChronitesGsUse, resolveChroniteZeroDurFlip } from './chronites';
import {
  checkAttachedMpEmptyHook,
  destroyBoardCard,
  destroyBoardCardByInstanceId,
  getEngineOpsApi,
  returnBanishedEntryToBoard,
} from './damage';
import { registerZeroDurEntryRunner, runEffectOps } from './effectRunner';
import {
  expireGrantedFactionRulesOnEnd,
  expireGrantedFactionRulesOnStart,
  hasFactionAccess,
} from './factionAccess';
import { getPlayerFactionEffects } from './factionEffects';
import {
  cardHasFaction,
  getEndPhaseHandLimit,
} from './factions';
import { runMachinesDrawPhaseAuto } from './machines';
import { applyZalGsDeckSetup, recomputeChimeraRuleSuppression } from './zal';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  EffectOp,
  FactionRuleActionId,
  MatchState,
  PlayerId,
  PromptCandidate,
  StackItem,
  TurnPhase,
} from './types';

// eslint-disable-next-line no-var
var registeredForcedRuleRunner:
  | ((
      state: MatchState,
      playerId: PlayerId,
      ruleId: FactionRuleActionId,
      cardCatalog?: Map<string, CardDefinition>
    ) => MatchState)
  | undefined;

export function registerForcedRuleRunner(
  runner: NonNullable<typeof registeredForcedRuleRunner>
): void {
  registeredForcedRuleRunner = runner;
}

function tryTriggerForcedOpponentRule(
  state: MatchState,
  playerId: PlayerId,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  if (
    state.mode !== 'MATCH' ||
    state.stage !== 'ACTIVE' ||
    state.pendingPrompt ||
    state.replyChain.active ||
    !registeredForcedRuleRunner
  ) {
    return state;
  }
  const p = state.players[playerId];
  const forced = p.forcedOpponentRuleActivation;
  if (!forced) return state;
  const ready = getPlayerFactionEffects(state, playerId).some(
    (e) => e.actionRuleId === forced.ruleId && e.status === 'READY'
  );
  if (!ready) return state;

  const cleared: MatchState = {
    ...state,
    players: {
      ...state.players,
      [playerId]: {
        ...p,
        forcedOpponentRuleActivation: null,
      },
    },
  };
  const logged = pushEvent(
    cleared,
    playerId,
    'EFFECT',
    `Manipulate: ${p.name} was forced to activate ${forced.ruleId}!`
  );
  return registeredForcedRuleRunner(logged, playerId, forced.ruleId, cardCatalog);
}

/**
 * Advances Game Start (GS) opening hand setup, pausing for any Sorcerers L2+ player
 * to pick 1 card from their deck before shuffling and drawing 1 less card (6 instead of 7).
 */
export function advanceGsOpeningSetup(state: MatchState): MatchState {
  let next = state;
  const order: PlayerId[] = [next.firstPlayer, otherPlayer(next.firstPlayer)];

  for (const pid of order) {
    const p = next.players[pid];
    if (p.gsStartChoiceDone) continue;

    if (hasFactionAccess(p, 'Sorcerers', 2, undefined, next) && p.deck.length > 0) {
      const grouped = new Map<string, { firstIndex: number; card: CardDefinition; count: number }>();
      p.deck.forEach((card, idx) => {
        const existing = grouped.get(card.id);
        if (existing) {
          existing.count += 1;
        } else {
          grouped.set(card.id, { firstIndex: idx, card, count: 1 });
        }
      });

      const candidates: PromptCandidate[] = Array.from(grouped.values())
        .sort((a, b) => a.card.id.localeCompare(b.card.id))
        .map(({ firstIndex, card, count }) => {
          const stats =
            card.atk !== null || card.hp !== null
              ? ` · ${card.atk ?? '—'}/${card.hp ?? '—'}`
              : '';
          return {
            id: `deck:${firstIndex}`,
            label: count > 1 ? `${card.name} (×${count})` : card.name,
            sublabel: `${card.id} · ${card.cost || '0'} · ${card.type}${stats}`,
            ref: { kind: 'DECK_INDEX', index: firstIndex },
          };
        });

      const hasL4 = Object.values(p.loyalty).some((v) => v >= 4);
      const zalPenalty = p.usesZal && hasL4 ? 1 : 0;
      const drawAfter = Math.max(0, OPENING_HAND_SIZE - 1 - zalPenalty);

      next = pushEvent(
        next,
        pid,
        'INFO',
        `Sorcerers [L2] GS (Auto): ${p.name} chooses 1 card from their deck to start in hand, then draws ${drawAfter} cards.`
      );
      return {
        ...next,
        stage: 'GS_SETUP',
        priorityPlayer: pid,
        pendingPrompt: {
          kind: 'SORCERERS_GS_CHOOSE_CARD',
          player: pid,
          title: 'Sorcerers [L2] GS (Auto) — Choose Starting Hand Card',
          description: `Choose 1 card from your deck to keep in your opening hand. Your deck will shuffle and you will draw ${drawAfter} more card${drawAfter === 1 ? '' : 's'} (1 less than normal).`,
          candidates,
        },
      };
    }

    const hasL4 = Object.values(p.loyalty).some((v) => v >= 4);
    const zalPenalty = p.usesZal && hasL4 ? 1 : 0;
    const openingDraw = Math.max(1, OPENING_HAND_SIZE - zalPenalty);
    next = {
      ...next,
      players: {
        ...next.players,
        [pid]: { ...p, gsStartChoiceDone: true },
      },
    };
    next = drawCardsForPlayer(
      next,
      pid,
      openingDraw,
      zalPenalty > 0 ? 'GS opening hand (Zal L4: -1 card)' : 'GS opening hand'
    );
  }

  // Run GS reveal hooks (e.g. Purity) and Zal GS setup once both players finished GS_SETUP draws
  for (const pid of order) {
    const p = next.players[pid];
    const seenIds = new Set<string>();
    for (const c of [...p.hand, ...p.deck]) {
      if (seenIds.has(c.id)) continue;
      seenIds.add(c.id);
      const hook = getCardScript(c)?.gsRevealHook;
      if (hook) {
        next = hook({ state: next, playerId: pid, card: c });
      }
    }
  }
  next = applyZalGsDeckSetup(next);

  next = {
    ...next,
    stage: 'MULLIGAN',
    priorityPlayer: next.firstPlayer,
    pendingPrompt: null,
  };
  next = pushEvent(
    next,
    next.firstPlayer,
    'INFO',
    `Mulligan (GS Use): ${next.players[next.firstPlayer].name} may select cards to shuffle back and redraw.`
  );
  return next;
}

export function decrementDurForPlayer(
  state: MatchState,
  targetPlayerId: PlayerId
): MatchState {
  let tickedCount = 0;
  const zeroReachedIds: string[] = [];

  const tickInst = (inst: BoardCardInstance): BoardCardInstance => {
    let updated = inst;
    if (inst.controller === targetPlayerId && inst.currentDur !== null && inst.currentDur > 0) {
      tickedCount += 1;
      const nextDur = Math.max(0, inst.currentDur - 1);
      if (nextDur === 0) zeroReachedIds.push(inst.instanceId);
      updated = { ...updated, currentDur: nextDur };
    }
    if ((updated.attachedActiveCards ?? []).length > 0) {
      updated = {
        ...updated,
        attachedActiveCards: updated.attachedActiveCards.map(tickInst),
      };
    }
    return updated;
  };

  const tickRow = (slots: Array<BoardCardInstance | null>) =>
    slots.map((inst) => (inst ? tickInst(inst) : null));

  let next: MatchState = {
    ...state,
    players: {
      P1: {
        ...state.players.P1,
        frontSlots: tickRow(state.players.P1.frontSlots),
        backSlots: tickRow(state.players.P1.backSlots),
      },
      P2: {
        ...state.players.P2,
        frontSlots: tickRow(state.players.P2.frontSlots),
        backSlots: tickRow(state.players.P2.backSlots),
      },
    },
  };

  if (tickedCount === 0) return state;

  next = pushEvent(
    next,
    targetPlayerId,
    'DUR',
    `Start phase DUR tick: reduced DUR by 1 on ${tickedCount} card${tickedCount > 1 ? 's' : ''} controlled by ${state.players[targetPlayerId].name}.`
  );

  // Immediate onZeroDurOverride check (e.g. Altar of Desire loses game at 0 DUR)
  if (zeroReachedIds.length > 0) {
    const api = getEngineOpsApi();
    for (const id of zeroReachedIds) {
      if (next.stage === 'GAME_OVER') break;
      const found = findBoardInstance(next, id);
      if (!found) continue;
      for (const h of getEffectiveHooksForInstance(found.instance)) {
        if (h.onZeroDurOverride) {
          const res = h.onZeroDurOverride({
            state: next,
            self: found.instance,
            owner: found.instance.controller,
            api,
          });
          next = res.state;
        }
      }
    }
  }

  return next;
}

export function resolveSingleZeroDurEntry(
  state: MatchState,
  instanceId: string,
  targetPlayerId: PlayerId,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  if (state.stage === 'GAME_OVER') return state;
  const found = findBoardInstance(state, instanceId);
  if (!found) return state;
  const current = found.instance;
  if (current.controller !== targetPlayerId) return state;
  if (current.currentDur === null || current.currentDur > 0) return state;

  let next = state;
  const api = getEngineOpsApi();
  let overridden = false;
  for (const h of getEffectiveHooksForInstance(current)) {
    if (h.onZeroDurOverride) {
      const res = h.onZeroDurOverride({
        state: next,
        self: current,
        owner: current.controller,
        api,
      });
      next = res.state;
      if (res.handled) {
        overridden = true;
        break;
      }
    }
  }
  if (overridden) return next;

  const p = next.players[found.playerId];
  const slotInst = (found.row === 'front' ? p.frontSlots : p.backSlots)[found.slotIndex];
  const isAttached = !slotInst || slotInst.instanceId !== current.instanceId;

  if (
    !isAttached &&
    cardHasFaction(current.card, 'Chronites') &&
    current.card.linkedCardId &&
    cardCatalog?.has(current.card.linkedCardId)
  ) {
    const flippedDef = cardCatalog.get(current.card.linkedCardId)!;
    return resolveChroniteZeroDurFlip(
      next,
      found.playerId,
      { row: found.row, slotIndex: found.slotIndex, inst: current },
      flippedDef,
      makeBoardInstance,
      cardCatalog
    );
  }
  return destroyBoardCardByInstanceId(
    next,
    current.instanceId,
    'SYSTEM',
    'DUR reached 0'
  );
}

registerZeroDurEntryRunner(resolveSingleZeroDurEntry);

export function resolveZeroDurForPlayer(
  state: MatchState,
  targetPlayerId: PlayerId,
  cardCatalog?: Map<string, CardDefinition>,
  options?: {
    promptOnMultipleChronites?: boolean;
    orderInstanceIds?: string[];
    skipOrderPrompt?: boolean;
    remainingCandidateIds?: string[];
  }
): MatchState {
  if (options?.remainingCandidateIds !== undefined && options.remainingCandidateIds.length === 0) {
    return state;
  }
  const allowedCandidateSet =
    options?.remainingCandidateIds !== undefined ? new Set(options.remainingCandidateIds) : null;

  let next = state;
  const zeroList: Array<{
    boardOwner: PlayerId;
    row: BoardRow;
    slotIndex: number;
    inst: BoardCardInstance;
    isAttached: boolean;
  }> = [];

  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = next.players[pid];
    for (const row of ['front', 'back'] as BoardRow[]) {
      const slots = row === 'front' ? p.frontSlots : p.backSlots;
      slots.forEach((inst, idx) => {
        if (!inst) return;
        if (
          inst.controller === targetPlayerId &&
          inst.currentDur !== null &&
          inst.currentDur <= 0 &&
          (!allowedCandidateSet || allowedCandidateSet.has(inst.instanceId))
        ) {
          zeroList.push({ boardOwner: pid, row, slotIndex: idx, inst, isAttached: false });
        }
        for (const att of inst.attachedActiveCards ?? []) {
          if (
            att.controller === targetPlayerId &&
            att.currentDur !== null &&
            att.currentDur <= 0 &&
            (!allowedCandidateSet || allowedCandidateSet.has(att.instanceId))
          ) {
            zeroList.push({ boardOwner: pid, row, slotIndex: idx, inst: att, isAttached: true });
          }
        }
      });
    }
  }

  const explicitOrderIds =
    options?.orderInstanceIds && options.orderInstanceIds.length > 0
      ? options.orderInstanceIds
      : options?.remainingCandidateIds;
  if (explicitOrderIds && explicitOrderIds.length > 0) {
    const orderMap = new Map(explicitOrderIds.map((id, i) => [id, i]));
    zeroList.sort((a, b) => {
      const ia = orderMap.get(a.inst.instanceId) ?? Number.MAX_SAFE_INTEGER;
      const ib = orderMap.get(b.inst.instanceId) ?? Number.MAX_SAFE_INTEGER;
      return ia - ib;
    });
  }

  if (
    !(options?.orderInstanceIds && options.orderInstanceIds.length > 0) &&
    options?.promptOnMultipleChronites &&
    !options?.skipOrderPrompt &&
    !next.pendingPrompt
  ) {
    const chroniteFlips = zeroList.filter(
      (entry) =>
        !entry.isAttached &&
        cardHasFaction(entry.inst.card, 'Chronites') &&
        entry.inst.card.linkedCardId &&
        cardCatalog?.has(entry.inst.card.linkedCardId)
    );
    if (chroniteFlips.length >= 2) {
      const candidateSnapshotIds = zeroList.map((entry) => entry.inst.instanceId);
      const contItem: StackItem = {
        kind: 'CONTINUE_ZERO_DUR',
        id: `zero-dur-cont-${next.nextEventSeq}`,
        actor: targetPlayerId,
        targetPlayerId,
        remainingCandidateIds: candidateSnapshotIds,
      };
      return {
        ...next,
        nextEventSeq: next.nextEventSeq + 1,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: targetPlayerId,
          title: '0-DUR Chronites Flip Order',
          description: `Choose which 0-DUR Chronites card controlled by ${next.players[targetPlayerId].name} flips next.`,
          options: chroniteFlips.map((entry) => ({
            label: `Flip ${entry.inst.card.name} (${entry.row === 'front' ? 'Future' : 'Past'} #${entry.slotIndex + 1})`,
            ops: [
              {
                op: 'RESOLVE_ZERO_DUR_ENTRY',
                instanceId: entry.inst.instanceId,
                targetPlayerId,
              },
            ],
          })),
          remainingOps: [],
          context: {
            actor: targetPlayerId,
            sourceCard: chroniteFlips[0].inst.card,
            sourceInstanceId: chroniteFlips[0].inst.instanceId,
          },
        },
        resolutionQueue: [contItem, ...next.resolutionQueue],
      };
    }
  }

  for (let i = 0; i < zeroList.length; i++) {
    const entry = zeroList[i];
    if (next.stage === 'GAME_OVER') break;
    const outerQueueIds = new Set(next.resolutionQueue.map((q) => q.id));
    next = resolveSingleZeroDurEntry(next, entry.inst.instanceId, targetPlayerId, cardCatalog);
    if (next.pendingPrompt || next.replyChain.active) {
      const remainingIds = zeroList
        .slice(i + 1)
        .map((rem) => rem.inst.instanceId)
        .filter((id) => {
          const f = findBoardInstance(next, id);
          return Boolean(
            f &&
              f.instance.controller === targetPlayerId &&
              f.instance.currentDur !== null &&
              f.instance.currentDur <= 0
          );
        });
      if (remainingIds.length > 0) {
        const innerItems = next.resolutionQueue.filter((q) => !outerQueueIds.has(q.id));
        const outerItems = next.resolutionQueue.filter((q) => outerQueueIds.has(q.id));
        const contItem: StackItem = {
          kind: 'CONTINUE_ZERO_DUR',
          id: `zero-dur-cont-${next.nextEventSeq}`,
          actor: targetPlayerId,
          targetPlayerId,
          skipOrderPrompt: !options?.promptOnMultipleChronites,
          remainingCandidateIds: remainingIds,
        };
        return {
          ...next,
          nextEventSeq: next.nextEventSeq + 1,
          resolutionQueue: [...innerItems, contItem, ...outerItems],
        };
      }
      return next;
    }
  }

  return next;
}

export function tickDurationForPlayer(
  state: MatchState,
  targetPlayerId: PlayerId,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  const playerBefore = state.players[targetPlayerId];
  const hasAnyDur = [
    ...state.players.P1.frontSlots,
    ...state.players.P1.backSlots,
    ...state.players.P2.frontSlots,
    ...state.players.P2.backSlots,
  ].some(
    (inst) =>
      inst !== null &&
      ((inst.controller === targetPlayerId && inst.currentDur !== null) ||
        (inst.attachedActiveCards ?? []).some(
          (a) => a.controller === targetPlayerId && a.currentDur !== null
        ))
  );
  if (!hasAnyDur) {
    return pushEvent(
      state,
      targetPlayerId,
      'DUR',
      `DUR tick for ${playerBefore.name}: no cards with a DUR clock on board.`
    );
  }
  const afterDecrement = decrementDurForPlayer(state, targetPlayerId);
  return resolveZeroDurForPlayer(afterDecrement, targetPlayerId, cardCatalog);
}

export function runPhaseAutoEntries(
  state: MatchState,
  playerId: PlayerId,
  phase: TurnPhase,
  boardEntries: Array<{ instanceId: string; sourceCard: CardDefinition; ops: EffectOp[] }>,
  discardEntries: Array<{ sourceCard: CardDefinition; ops: EffectOp[] }>,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = state;

  for (let i = 0; i < boardEntries.length; i++) {
    if (next.stage === 'GAME_OVER') return next;
    if (next.pendingPrompt || next.replyChain.active) {
      const contItem: StackItem = {
        kind: 'CONTINUE_PHASE_AUTOS',
        id: `phase-auto-cont-${next.nextEventSeq}`,
        actor: playerId,
        phase,
        label: `${PHASE_LABELS[phase]} Auto Continuation`,
        spd: 0,
        remainingBoardEntries: boardEntries.slice(i),
        remainingDiscardEntries: discardEntries,
      };
      return {
        ...next,
        nextEventSeq: next.nextEventSeq + 1,
        resolutionQueue: [...next.resolutionQueue, contItem],
      };
    }
    const entry = boardEntries[i];
    const fresh = findBoardInstance(next, entry.instanceId);
    if (!fresh || fresh.instance.controller !== playerId || isBoardCardInactive(fresh.instance)) {
      continue;
    }
    next = runEffectOps(
      next,
      entry.ops,
      { actor: playerId, sourceCard: entry.sourceCard, sourceInstanceId: entry.instanceId },
      cardCatalog
    );
  }

  for (let j = 0; j < discardEntries.length; j++) {
    if (next.stage === 'GAME_OVER') return next;
    if (next.pendingPrompt || next.replyChain.active) {
      const contItem: StackItem = {
        kind: 'CONTINUE_PHASE_AUTOS',
        id: `phase-auto-cont-${next.nextEventSeq}`,
        actor: playerId,
        phase,
        label: `${PHASE_LABELS[phase]} Auto Continuation`,
        spd: 0,
        remainingBoardEntries: [],
        remainingDiscardEntries: discardEntries.slice(j),
      };
      return {
        ...next,
        nextEventSeq: next.nextEventSeq + 1,
        resolutionQueue: [...next.resolutionQueue, contItem],
      };
    }
    const entry = discardEntries[j];
    next = runEffectOps(
      next,
      entry.ops,
      { actor: playerId, sourceCard: entry.sourceCard, sourceInstanceId: null },
      cardCatalog
    );
  }

  return next;
}

export function runBoardPhaseAutoEffects(
  state: MatchState,
  playerId: PlayerId,
  phase: TurnPhase,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  if (state.stage === 'GAME_OVER') return state;

  // If a prompt is already open before phase autos begin (e.g. Chronites 0-DUR flip or Turn-1 discard),
  // defer snapshotting and executing all phase autos until after the prompt resolves.
  if (state.pendingPrompt || state.replyChain.active) {
    const contItem: StackItem = {
      kind: 'CONTINUE_PHASE_AUTOS',
      id: `phase-auto-cont-${state.nextEventSeq}`,
      actor: playerId,
      phase,
      label: `${PHASE_LABELS[phase]} Auto Continuation`,
      spd: 0,
      collectFresh: true,
      remainingBoardEntries: [],
      remainingDiscardEntries: [],
    };
    return {
      ...state,
      nextEventSeq: state.nextEventSeq + 1,
      resolutionQueue: [...state.resolutionQueue, contItem],
    };
  }

  // Collect active board instances controlled by playerId sorted in GA #15 priority order
  const boardEntries: Array<{ instanceId: string; sourceCard: CardDefinition; ops: EffectOp[] }> = [];
  for (const item of collectSortedActiveBoardInstances(state)) {
    if (item.controller !== playerId) continue;
    const autoList = getEffectivePhaseAutoForInstance(item, phase);
    for (const entry of autoList) {
      boardEntries.push({
        instanceId: item.instanceId,
        sourceCard: entry.sourceCard,
        ops: entry.ops,
      });
    }
  }

  const discardEntries: Array<{ sourceCard: CardDefinition; ops: EffectOp[] }> = [];
  for (const dCard of state.players[playerId].discard) {
    if (dCard.isMpCard || dCard.faceState === 'VOID') continue;
    const autoOps = getCardScript(dCard)?.phaseAutoInDiscard?.[phase];
    if (autoOps && autoOps.length > 0) {
      discardEntries.push({ sourceCard: dCard, ops: autoOps });
    }
  }

  return runPhaseAutoEntries(state, playerId, phase, boardEntries, discardEntries, cardCatalog);
}

export function enterStartPhase(
  state: MatchState,
  nextActive: PlayerId,
  nextTurn: number,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  const incoming = state.players[nextActive];
  const prevActive = otherPlayer(nextActive);

  // Rotate Lockdown slot marks owned by nextActive into lastTurnLockedSlots
  const expiringLocks = state.lockedSlots.filter((m) => m.controller === nextActive);
  const remainingLocks = state.lockedSlots.filter((m) => m.controller !== nextActive);
  const nextLastTurnLocks = [
    ...state.lastTurnLockedSlots.filter((m) => m.controller !== nextActive),
    ...expiringLocks,
  ];

  // Collect any minions locked exhausted by active cards (Mudslide etc.)
  const lockedIds = new Set<string>();
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (const inst of [...p.frontSlots, ...p.backSlots]) {
      if (inst && !isBoardCardInactive(inst)) {
        inst.lockedExhaustedIds.forEach((id) => lockedIds.add(id));
      }
    }
  }

  // Track cards marked by an active marker with onMarkedCardWouldUnexhaust (e.g. Numb)
  const pendingMarkChecks: Array<{ targetId: string; markerId: string; markerOwner: PlayerId }> =
    [];

  const unexhaustInst = (raw: BoardCardInstance): BoardCardInstance => {
    let s =
      raw.lockedUntilStartOfPlayer === nextActive
        ? { ...raw, lockedUntilStartOfPlayer: null }
        : raw;
    if (s.customStringFlags?.effectsDisabledUntilStartOf === nextActive) {
      const nextStrFlags = { ...s.customStringFlags };
      delete nextStrFlags.effectsDisabledUntilStartOf;
      s = {
        ...s,
        effectsDisabled: false,
        customStringFlags: nextStrFlags,
      };
    }
    if (s.tempStatsUntilStartOf?.expiresOnStartOf === nextActive) {
      s = {
        ...s,
        currentAtk: s.tempStatsUntilStartOf.prevAtk,
        currentHp: s.tempStatsUntilStartOf.prevHp,
        maxHp: s.tempStatsUntilStartOf.prevMaxHp,
        currentDur: s.tempStatsUntilStartOf.prevDur,
        tempStatsUntilStartOf: null,
      };
    }
    if ((s.attachedActiveCards ?? []).length > 0) {
      s = {
        ...s,
        attachedActiveCards: s.attachedActiveCards.map(unexhaustInst),
      };
    }
    if (!s.exhausted || s.controller !== nextActive) return s;
    if (
      !isBoardInstanceImmuneToCardEffects(s) &&
      (lockedIds.has(s.instanceId) ||
        s.lockedUntilStartOfPlayer !== null ||
        (s.lockedUntilEndOfPlayer !== null && s.lockedUntilEndOfPlayer !== undefined))
    ) {
      return s;
    }
    for (const markerId of s.markedByInstanceIds) {
      const markerFound = findBoardInstance(state, markerId);
      if (
        markerFound &&
        !isBoardCardInactive(markerFound.instance) &&
        getEffectiveHooksForInstance(markerFound.instance).some((h) =>
          Boolean(h.onMarkedCardWouldUnexhaust)
        )
      ) {
        pendingMarkChecks.push({
          targetId: s.instanceId,
          markerId,
          markerOwner: markerFound.instance.controller,
        });
        return s;
      }
    }
    return { ...s, exhausted: false };
  };

  const expireTempHpAtStart = (s: BoardCardInstance): BoardCardInstance => {
    let updated = s;
    if ((updated.attachedActiveCards ?? []).length > 0) {
      updated = {
        ...updated,
        attachedActiveCards: updated.attachedActiveCards.map(expireTempHpAtStart),
      };
    }
    const bonus = updated.customCounters?.tempHpUntilStartAmount ?? 0;
    if (bonus > 0 && updated.customStringFlags?.tempHpUntilStartPlayer === nextActive) {
      const baseFloor =
        updated.card.hp !== null
          ? Math.max(1, updated.card.hp + (updated.card.permHpBonus ?? 0))
          : 1;
      const newMaxHp = updated.maxHp !== null ? Math.max(1, updated.maxHp - bonus) : baseFloor;
      const newCurrentHp =
        updated.currentHp !== null ? Math.min(updated.currentHp, newMaxHp) : newMaxHp;
      return {
        ...updated,
        currentHp: newCurrentHp,
        maxHp: newMaxHp,
        customCounters: { ...updated.customCounters, tempHpUntilStartAmount: 0 },
      };
    }
    return updated;
  };

  const unexhaust = (slots: Array<BoardCardInstance | null>) =>
    slots.map((raw) => (raw ? expireTempHpAtStart(unexhaustInst(raw)) : null));

  const clearHandLocksFor = (slots: Array<BoardCardInstance | null>) =>
    slots.map((raw) => {
      if (!raw) return null;
      const s = expireTempHpAtStart(unexhaustInst(raw));
      return s.lockedUntilStartOfPlayer === nextActive
        ? { ...s, lockedUntilStartOfPlayer: null }
        : s;
    });

  const expireHandCostDeltas = (hand: CardDefinition[]): CardDefinition[] =>
    hand.map((c) =>
      c.tempAvgCostDeltaUntilStartOf?.expiresOnStartOf === nextActive
        ? { ...c, tempAvgCostDeltaUntilStartOf: null }
        : c
    );

  const hadPower = incoming.resources.machinePower;
  const prevState = state.players[prevActive];
  let next: MatchState = {
    ...state,
    turnNumber: nextTurn,
    activePlayer: nextActive,
    priorityPlayer: nextActive,
    phase: 'S',
    cardsPlayedThisTurn: 0,
    zoneTransitionCountThisTurn: 0,
    lockedSlots: remainingLocks,
    lastTurnLockedSlots: nextLastTurnLocks,
    players: {
      ...state.players,
      [prevActive]: {
        ...prevState,
        hand: expireHandCostDeltas(prevState.hand),
        frontSlots: clearHandLocksFor(prevState.frontSlots),
        backSlots: clearHandLocksFor(prevState.backSlots),
        playedMaxKingdomLvThisTurn: 0,
        kingdomLeveledThisTurn: false,
        kingdomSkippedBattleAndDraw: false,
        activePayDiscount: null,
        pendingCostReduction: null,
        reanimatorHandPlaysThisTurn: 0,
        livingBuryDrawsThisTurn: 0,
        extraDiscardCostUntilStartOf:
          prevState.extraDiscardCostUntilStartOf === nextActive
            ? null
            : prevState.extraDiscardCostUntilStartOf,
        blockCostReductionUntilStartOf:
          prevState.blockCostReductionUntilStartOf === nextActive
            ? null
            : prevState.blockCostReductionUntilStartOf,
        cannotAttackUntilStartOf:
          prevState.cannotAttackUntilStartOf === nextActive
            ? null
            : prevState.cannotAttackUntilStartOf,
        cannotAttackTargetPlayerUntilStartOf:
          prevState.cannotAttackTargetPlayerUntilStartOf?.expiresOnStartOf === nextActive
            ? null
            : prevState.cannotAttackTargetPlayerUntilStartOf,
        buildingCostReductionUntilStartOf:
          prevState.buildingCostReductionUntilStartOf?.expiresOnStartOf === nextActive
            ? null
            : prevState.buildingCostReductionUntilStartOf,
        optUsed: {},
        gainedCheersThisTurn: false,
        sidelinedOrRemovedThisTurn: false,
        destroyedInBattleInstanceIdsThisTurn: [],
        extraCombatPhasesQueued: 0,
      },
      [nextActive]: {
        ...incoming,
        hand: expireHandCostDeltas(incoming.hand),
        frontSlots: unexhaust(incoming.frontSlots),
        backSlots: unexhaust(incoming.backSlots),
        playedMaxKingdomLvThisTurn: nextActive === prevActive ? 0 : incoming.playedMaxKingdomLvThisTurn,
        kingdomLeveledThisTurn: false,
        kingdomSkippedBattleAndDraw: false,
        activePayDiscount: null,
        preventBattleDamageUntilStart: false,
        reanimatorHandPlaysThisTurn: 0,
        reanimatorHandPlayBonusThisTurn: Math.floor(incoming.discard.length / 8),
        livingBuryDrawsThisTurn: 0,
        extraDiscardCostUntilStartOf:
          incoming.extraDiscardCostUntilStartOf === nextActive
            ? null
            : incoming.extraDiscardCostUntilStartOf,
        blockCostReductionUntilStartOf:
          incoming.blockCostReductionUntilStartOf === nextActive
            ? null
            : incoming.blockCostReductionUntilStartOf,
        cannotAttackUntilStartOf:
          incoming.cannotAttackUntilStartOf === nextActive
            ? null
            : incoming.cannotAttackUntilStartOf,
        cannotAttackTargetPlayerUntilStartOf:
          incoming.cannotAttackTargetPlayerUntilStartOf?.expiresOnStartOf === nextActive
            ? null
            : incoming.cannotAttackTargetPlayerUntilStartOf,
        buildingCostReductionUntilStartOf:
          incoming.buildingCostReductionUntilStartOf?.expiresOnStartOf === nextActive
            ? null
            : incoming.buildingCostReductionUntilStartOf,
        optUsed: {},
        gainedCheersThisTurn: false,
        sidelinedOrRemovedThisTurn: false,
        destroyedInBattleInstanceIdsThisTurn: [],
        extraCombatPhasesQueued: 0,
        resources: {
          ...incoming.resources,
          machinePower: 0,
        },
      },
    },
  };

  next = recomputeChimeraRuleSuppression(next, 'P1');
  next = recomputeChimeraRuleSuppression(next, 'P2');
  next = decrementDurForPlayer(next, nextActive);

  next = pushEvent(
    next,
    nextActive,
    'INFO',
    `Turn ${nextTurn} — ${incoming.name} Start phase (S). Unexhausted board cards.${
      hadPower > 0 ? ` Cleared ${hadPower} unstored Machine Power.` : ''
    }${lockedIds.size > 0 ? ` (${lockedIds.size} locked exhausted)` : ''}`
  );

  // Notify unexhaust triggers (e.g. Beverage Distributor +2 Cheers for Tired cards)
  const startUnexhaustApi = getEngineOpsApi();
  for (const rawPrev of [...incoming.frontSlots, ...incoming.backSlots]) {
    if (!rawPrev || !rawPrev.exhausted || rawPrev.controller !== nextActive) continue;
    const nowInst = findBoardInstance(next, rawPrev.instanceId)?.instance;
    if (nowInst && !nowInst.exhausted) {
      next = notifyCardUnexhausted(next, nextActive, nowInst.card, startUnexhaustApi);
    }
  }

  // Trigger any onAttachedMpEmpty hooks on active board cards for BOTH players (e.g. Starved Wraith "each turn")
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    for (const inst of [
      ...next.players[pid].frontSlots,
      ...next.players[pid].backSlots,
    ]) {
      if (inst) {
        next = checkAttachedMpEmptyHook(next, inst.instanceId);
      }
    }
  }

  next = expireGrantedFactionRulesOnStart(next, nextActive);

  // Trigger opponent-side onOpponentPhaseStart hooks for Start phase (e.g. Spoilsport +1 Boo)
  const oppOfNext = otherPlayer(nextActive);
  const startOppWatcherIds: string[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    for (const inst of [...next.players[pid].frontSlots, ...next.players[pid].backSlots]) {
      if (!inst) continue;
      if (inst.controller === oppOfNext && !isCrowdMember(inst) && !isBoardCardInactive(inst)) {
        startOppWatcherIds.push(inst.instanceId);
      }
      for (const att of inst.attachedActiveCards ?? []) {
        if (att.controller === oppOfNext && !isCrowdMember(att) && !isBoardCardInactive(att)) {
          startOppWatcherIds.push(att.instanceId);
        }
      }
    }
  }
  for (const wId of startOppWatcherIds) {
    const fresh = findBoardInstance(next, wId);
    if (!fresh) continue;
    for (const h of getEffectiveHooksForInstance(fresh.instance)) {
      if (h.onOpponentPhaseStart) {
        next = h.onOpponentPhaseStart({
          state: next,
          self: fresh.instance,
          owner: oppOfNext,
          phase: 'S',
          api: getEngineOpsApi(),
        });
      }
    }
  }

  if (next.mode === 'MATCH') {
    if (hasFactionAccess(next.players[nextActive], 'Kingdom', 4, undefined, next)) {
      next = drawCardsForPlayer(next, nextActive, 1, 'Kingdom L4 S (Auto)');
    }
    next = runBoardPhaseAutoEffects(next, nextActive, 'S', cardCatalog);
  }

  // Resolve any marked-card unexhaust hooks (e.g. Numb Drain 3 to prevent unexhausting)
  if (!next.pendingPrompt && pendingMarkChecks.length > 0) {
    const api = getEngineOpsApi();
    for (const check of pendingMarkChecks) {
      const targetFound = findBoardInstance(next, check.targetId);
      const markerFound = findBoardInstance(next, check.markerId);
      if (!targetFound) continue;
      if (!markerFound || isBoardCardInactive(markerFound.instance)) {
        next = updateBoardInstance(next, check.targetId, (inst) => ({ ...inst, exhausted: false }));
        continue;
      }
      const markHooks = getEffectiveHooksForInstance(markerFound.instance).filter((h) =>
        Boolean(h.onMarkedCardWouldUnexhaust)
      );
      if (markHooks.length === 0) {
        next = updateBoardInstance(next, check.targetId, (inst) => ({ ...inst, exhausted: false }));
        continue;
      }
      let promptedState: MatchState | null = null;
      for (const h of markHooks) {
        const res = h.onMarkedCardWouldUnexhaust!({
          state: next,
          self: markerFound.instance,
          owner: markerFound.instance.controller,
          markedTarget: targetFound.instance,
          api,
        });
        if (res) {
          promptedState = res;
          break;
        }
      }
      if (promptedState) {
        next = promptedState;
        break;
      } else {
        // Marker couldn't pay Drain 3 — unexhaust the target normally
        next = updateBoardInstance(next, check.targetId, (inst) => ({ ...inst, exhausted: false }));
      }
    }
  }

  return tryTriggerForcedOpponentRule(next, next.activePlayer, cardCatalog);
}

/**
 * Runs Reanimators [L2] GS (Auto): "Discard 1 from your hand" in turn order [firstPlayer, secondPlayer]
 * immediately after both players complete Mulligan and before GS_USE / Turn 1 Start.
 * Always performs a normal discard via `sendCardToDiscard` (never Bury, so Living does not draw).
 */
export function enqueueOrRunReanimatorsGsDiscard(
  state: MatchState,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = state;
  const order: PlayerId[] = [next.firstPlayer, otherPlayer(next.firstPlayer)];

  for (const pid of order) {
    const p = next.players[pid];
    if (p.gsReanimatorsDiscardDone) continue;

    next = {
      ...next,
      players: {
        ...next.players,
        [pid]: {
          ...p,
          gsReanimatorsDiscardDone: true,
        },
      },
    };

    const latestP = next.players[pid];
    if (
      !hasFactionAccess(latestP, 'Reanimators', 2, undefined, next) ||
      latestP.hand.length === 0
    ) {
      continue;
    }

    if (latestP.hand.length === 1) {
      const discarded = latestP.hand[0];
      next = {
        ...next,
        players: {
          ...next.players,
          [pid]: {
            ...latestP,
            hand: [],
          },
        },
      };
      next = sendCardToDiscard(next, pid, discarded, { fromHand: true });
      next = pushEvent(
        next,
        pid,
        'INFO',
        `Reanimators [L2] GS (Auto): ${latestP.name} discarded ${discarded.name} to Discard.`
      );
      continue;
    }

    const reanimRuleCard: CardDefinition = {
      num: '',
      id: 'REANIMATORS_RULE',
      linkedCardId: null,
      layout: 'Rules',
      name: 'Reanimators [L2] GS (Auto)',
      faction: 'Reanimators',
      region: 'None',
      type: 'Rules',
      loyaltyLevel: 2,
      cost: '0',
      atk: null,
      hp: null,
      spd: null,
      dur: null,
      effects: '',
      source: 'seed',
    };
    const staged: MatchState = {
      ...next,
      stage: 'GS_USE',
      priorityPlayer: pid,
    };
    return runEffectOps(
      staged,
      [{ op: 'GS_REANIMATORS_DISCARD_HAND' }],
      { actor: pid, sourceCard: reanimRuleCard, sourceInstanceId: null },
      cardCatalog
    );
  }

  return next;
}

/**
 * Transitions out of post-Mulligan GS: runs any pending Reanimators [L2] GS (Auto) discard(s),
 * then enters GS_USE if any player has a post-Mulligan GS (Use) rule, else starts Turn 1 S.
 */
export function advancePostMulliganGs(
  state: MatchState,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = enqueueOrRunReanimatorsGsDiscard(state, cardCatalog);
  if (next.pendingPrompt || next.stage === 'GAME_OVER') {
    return next;
  }
  const pendingGsUsePlayer = hasPendingChronitesGsUse(next);
  if (pendingGsUsePlayer !== null) {
    const wasGsUse = state.stage === 'GS_USE';
    next = {
      ...next,
      stage: 'GS_USE',
      priorityPlayer: pendingGsUsePlayer,
    };
    return wasGsUse
      ? next
      : pushEvent(
          next,
          pendingGsUsePlayer,
          'INFO',
          `GS (Use): ${next.players[pendingGsUsePlayer].name} may activate Game Start (Use) faction rules or pass into Turn 1.`
        );
  }
  return enterStartPhase({ ...next, stage: 'ACTIVE' }, next.firstPlayer, 1, cardCatalog);
}

export function resolveOrphansForPlayer(state: MatchState, playerId: PlayerId): MatchState {
  const player = state.players[playerId];
  if (player.orphans.length === 0) return state;

  const orphaned = [...player.orphans];
  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [playerId]: {
        ...player,
        orphans: [],
      },
    },
  };
  for (const card of orphaned) {
    next = sendCardToDiscard(
      next,
      playerId,
      { ...card, destroyedBeforeDiscard: true },
      { forceMp: Boolean(card.isMpCard), destroyedBeforeDiscard: true }
    );
  }
  return pushEvent(
    next,
    playerId,
    'DUR',
    `End phase Step 31: Destroyed ${orphaned.length} orphaned card${orphaned.length === 1 ? '' : 's'} for ${player.name}.`
  );
}

export function finalizeEndPhaseAndStartNextTurn(
  state: MatchState,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = revertTemporaryModifiers(state, 'END_OF_TURN');
  const active = next.activePlayer;
  const opp = otherPlayer(active);

  // Chronites L2+ resolves its own 0-DUR cards during its Draw phase instead of its End phase
  if (!hasFactionAccess(next.players[active], 'Chronites', 2, undefined, next)) {
    next = resolveZeroDurForPlayer(next, active, cardCatalog, { promptOnMultipleChronites: true });
  }
  if (next.pendingPrompt || next.replyChain.active) {
    return {
      ...next,
      resolutionQueue: [
        ...next.resolutionQueue,
        {
          kind: 'CONTINUE_END_PHASE',
          id: `end-cont-${next.nextEventSeq}`,
          actor: active,
          step: 'OPP_ZERO_DUR',
        },
      ],
    };
  }
  if (!hasFactionAccess(next.players[opp], 'Chronites', 4, undefined, next)) {
    next = resolveZeroDurForPlayer(next, opp, cardCatalog, { promptOnMultipleChronites: true });
    if (next.pendingPrompt || next.replyChain.active) {
      return {
        ...next,
        resolutionQueue: [
          ...next.resolutionQueue,
          {
            kind: 'CONTINUE_END_PHASE',
            id: `end-cont-${next.nextEventSeq}`,
            actor: active,
            step: 'ORPHANS_AND_NEXT_TURN',
          },
        ],
      };
    }
  } else {
    const oppHasZero = [...next.players[opp].frontSlots, ...next.players[opp].backSlots].some(
      (s) => s !== null && s.currentDur !== null && s.currentDur <= 0
    );
    if (oppHasZero) {
      next = pushEvent(
        next,
        opp,
        'DUR',
        `Chronites L4: ${next.players[opp].name}'s 0 DUR cards are protected during opponent's End phase.`
      );
    }
  }

  // End phase Step 31: Destroy all orphaned cards set aside this turn (including any orphaned by 0-DUR cleanup)
  next = resolveOrphansForPlayer(next, active);
  next = resolveOrphansForPlayer(next, opp);

  // Reset per-turn Living Bury draw OPT counters on both players at turn transition
  next = {
    ...next,
    players: {
      ...next.players,
      [active]: { ...next.players[active], livingBuryDrawsThisTurn: 0 },
      [opp]: { ...next.players[opp], livingBuryDrawsThisTurn: 0 },
    },
  };

  const nextActive = opp;
  const nextTurn = nextActive === next.firstPlayer ? next.turnNumber + 1 : next.turnNumber;
  return enterStartPhase(next, nextActive, nextTurn, cardCatalog);
}

export function advancePhase(
  state: MatchState,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = state;
  const currentIdx = PHASE_SEQUENCE.indexOf(state.phase);
  const isEndingTurn = state.phase === 'E';

  if (!isEndingTurn) {
    const activeP = next.players[state.activePlayer];
    const takingExtraCombat =
      state.phase === 'R' && activeP.extraCombatPhasesQueued > 0;
    const nextPhase: TurnPhase = takingExtraCombat ? 'C' : PHASE_SEQUENCE[currentIdx + 1];
    if (takingExtraCombat) {
      next = {
        ...next,
        players: {
          ...next.players,
          [state.activePlayer]: {
            ...activeP,
            extraCombatPhasesQueued: activeP.extraCombatPhasesQueued - 1,
          },
        },
      };
    }
    next = revertTemporaryModifiers(next, nextPhase);
    // Clear any staged Pay lock-in on phase transition
    if (
      next.players.P1.activePayDiscount?.lockedIn ||
      next.players.P2.activePayDiscount?.lockedIn
    ) {
      next = {
        ...next,
        players: {
          P1: next.players.P1.activePayDiscount?.lockedIn
            ? { ...next.players.P1, activePayDiscount: null }
            : next.players.P1,
          P2: next.players.P2.activePayDiscount?.lockedIn
            ? { ...next.players.P2, activePayDiscount: null }
            : next.players.P2,
        },
      };
    }
    next = { ...next, phase: nextPhase, priorityPlayer: state.activePlayer };
    next = pushEvent(
      next,
      state.activePlayer,
      'INFO',
      takingExtraCombat
        ? `Encore! Taking an extra Combat phase (C) (${next.players[state.activePlayer].name}).`
        : `Advanced to ${PHASE_LABELS[nextPhase]} (${next.players[state.activePlayer].name}).`
    );

    if (nextPhase === 'D') {
      const preDrawAp = next.players[state.activePlayer];
      const deferMachinesDroneUntilAfterReshuffle =
        next.mode === 'MATCH' &&
        preDrawAp.deck.length === 0 &&
        preDrawAp.discard.length > 0 &&
        !preDrawAp.kingdomSkippedBattleAndDraw &&
        !hasFactionAccess(preDrawAp, 'Sorcerers', 3, undefined, next);

      if (!deferMachinesDroneUntilAfterReshuffle) {
        next = runMachinesDrawPhaseAuto(next, state.activePlayer);
      }
      const ap = next.players[state.activePlayer];
      if (next.mode === 'MATCH') {
        if (ap.kingdomSkippedBattleAndDraw) {
          next = pushEvent(
            next,
            state.activePlayer,
            'INFO',
            `${ap.name} skipped Draw phase draw (Kingdom L2 S Use active).`
          );
        } else {
          let drawCount = 1;
          if (hasFactionAccess(ap, 'Machines', 3, undefined, next)) drawCount += 1;
          if (hasFactionAccess(ap, 'Arena', 3, undefined, next)) drawCount += 1;
          if (hasFactionAccess(ap, 'Chronites', 2, undefined, next)) drawCount += 1;
          if (hasFactionAccess(ap, 'Sorcerers', 3, undefined, next)) drawCount -= 1;
          if (drawCount > 0) {
            next = drawCardsForPlayer(next, state.activePlayer, drawCount, 'Draw phase');
          } else {
            next = pushEvent(
              next,
              state.activePlayer,
              'INFO',
              `${ap.name} drew 0 cards in Draw phase (Sorcerers L3 -1 draw).`
            );
          }
        }
      }
      if (deferMachinesDroneUntilAfterReshuffle && next.stage !== 'GAME_OVER') {
        next = runMachinesDrawPhaseAuto(next, state.activePlayer);
      }

      // Sorcerers [L1] D (Auto): return ALL MP cards from Discard to Hand!
      if (
        next.stage !== 'GAME_OVER' &&
        hasFactionAccess(next.players[state.activePlayer], 'Sorcerers', 1, undefined, next)
      ) {
        const pCur = next.players[state.activePlayer];
        const mpInDiscard = pCur.discard.filter((c) => Boolean(c.isMpCard));
        if (mpInDiscard.length > 0) {
          const remDiscard = pCur.discard.filter((c) => !c.isMpCard);
          next = {
            ...next,
            players: {
              ...next.players,
              [state.activePlayer]: {
                ...pCur,
                discard: remDiscard,
                hand: [...pCur.hand, ...mpInDiscard.map((c) => ({ ...c, isMpCard: true }))],
              },
            },
          };
          next = pushEvent(
            next,
            state.activePlayer,
            'EFFECT',
            `Sorcerers [L1] D (Auto): returned ${mpInDiscard.length} MP card${
              mpInDiscard.length > 1 ? 's' : ''
            } from Discard back into ${pCur.name}'s Hand.`
          );
        }
      }

      if (
        next.stage !== 'GAME_OVER' &&
        hasFactionAccess(next.players[state.activePlayer], 'Chronites', 2, undefined, next)
      ) {
        next = resolveZeroDurForPlayer(next, state.activePlayer, cardCatalog, {
          promptOnMultipleChronites: true,
        });
      }
    }

    if (nextPhase === 'E') {
      // Expire temporarily granted faction rules & forced activations scheduled to end at start of activePlayer's End phase
      next = expireGrantedFactionRulesOnEnd(next, state.activePlayer);

      // Clear Emergency Protocol end-of-turn unexhaust locks & advance consecutive-End selection locks for activePlayer
      const clearEndLockInst = (inst: BoardCardInstance): BoardCardInstance => {
        let updated =
          inst.lockedUntilEndOfPlayer === state.activePlayer
            ? { ...inst, lockedUntilEndOfPlayer: null }
            : inst;
        if (
          updated.controller === state.activePlayer &&
          updated.customCounters?.manipulateLockEndsRemaining !== undefined
        ) {
          const remEnds = updated.customCounters.manipulateLockEndsRemaining;
          const nextCounters = { ...updated.customCounters };
          const nextStrFlags = { ...updated.customStringFlags };
          if (remEnds > 0) {
            nextCounters.manipulateLockEndsRemaining = remEnds - 1;
          } else {
            delete nextCounters.manipulateLockEndsRemaining;
            delete nextCounters.manipulateLastTurn;
            delete nextStrFlags.manipulateLastRuleKey;
          }
          updated = {
            ...updated,
            customCounters: nextCounters,
            customStringFlags: nextStrFlags,
          };
        }
        if ((updated.attachedActiveCards ?? []).length > 0) {
          updated = {
            ...updated,
            attachedActiveCards: updated.attachedActiveCards.map(clearEndLockInst),
          };
        }
        return updated;
      };
      next = {
        ...next,
        players: {
          P1: {
            ...next.players.P1,
            frontSlots: next.players.P1.frontSlots.map((s) => (s ? clearEndLockInst(s) : null)),
            backSlots: next.players.P1.backSlots.map((s) => (s ? clearEndLockInst(s) : null)),
          },
          P2: {
            ...next.players.P2,
            frontSlots: next.players.P2.frontSlots.map((s) => (s ? clearEndLockInst(s) : null)),
            backSlots: next.players.P2.backSlots.map((s) => (s ? clearEndLockInst(s) : null)),
          },
        },
      };

      // Expire Void Anchor Discard-to-Oblivion auras scheduled to end at start of activePlayer's End phase
      if (next.discardToOblivionAuras.some((a) => a.expiresOnEndOf === state.activePlayer)) {
        next = {
          ...next,
          discardToOblivionAuras: next.discardToOblivionAuras.filter(
            (a) => a.expiresOnEndOf !== state.activePlayer
          ),
        };
        next = pushEvent(
          next,
          state.activePlayer,
          'EFFECT',
          `Discard-to-Oblivion aura expired at start of ${next.players[state.activePlayer].name}'s End phase.`
        );
      }

      // Replay any cards banished under a card until start of next End phase (e.g. Enshroud)
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const slotsAll = [...next.players[pid].frontSlots, ...next.players[pid].backSlots];
        for (const holder of slotsAll) {
          if (!holder || holder.banishedUnder.length === 0) continue;
          const returning = holder.banishedUnder.filter((b) => b.returnAtNextEnd);
          if (returning.length === 0) continue;
          const staying = holder.banishedUnder.filter((b) => !b.returnAtNextEnd);
          next = updateBoardInstance(next, holder.instanceId, (inst) => ({
            ...inst,
            banishedUnder: staying,
          }));
          for (const entry of returning) {
            const ret = returnBanishedEntryToBoard(next, entry, 'Start of End phase');
            next = ret.state;
            if (ret.returnedInstance) {
              const replayed = ret.returnedInstance;
              next = checkAttachedMpEmptyHook(next, replayed.instanceId);
              const script = getCardScript(entry.card);
              if (script?.onPlay && script.onPlay.length > 0) {
                if (next.pendingPrompt) {
                  const queuedPlay: StackItem = {
                    kind: 'ACTIVATE_CARD_EFFECT',
                    id: `banish-play-q-${next.nextEventSeq}`,
                    actor: entry.originalOwner,
                    sourceCard: entry.card,
                    sourceInstanceId: replayed.instanceId,
                    abilityId: `onPlay-${entry.card.id}`,
                    label: `${entry.card.name} (Play)`,
                    spd: 0,
                    ops: script.onPlay,
                  };
                  next = {
                    ...next,
                    nextEventSeq: next.nextEventSeq + 1,
                    resolutionQueue: [...next.resolutionQueue, queuedPlay],
                  };
                } else {
                  next = runEffectOps(
                    next,
                    script.onPlay,
                    {
                      actor: entry.originalOwner,
                      sourceCard: entry.card,
                      sourceInstanceId: replayed.instanceId,
                    },
                    cardCatalog
                  );
                }
              }
            }
          }
        }
      }

      const ap = next.players[state.activePlayer];
      if (
        hasFactionAccess(ap, 'Kingdom', 0, undefined, next) &&
        ap.playedMaxKingdomLvThisTurn >= ap.resources.kingdomLv
      ) {
        const newLv = ap.resources.kingdomLv + 1;
        next = {
          ...next,
          players: {
            ...next.players,
            [state.activePlayer]: {
              ...ap,
              kingdomLeveledThisTurn: true,
              resources: { ...ap.resources, kingdomLv: newLv },
            },
          },
        };
        next = pushEvent(
          next,
          state.activePlayer,
          'INFO',
          `Kingdom E (Auto): ${ap.name} leveled up LV ${ap.resources.kingdomLv} → ${newLv}.`
        );
      }

      // Trigger opponent-side onOpponentPhaseStart hooks for End phase (e.g. Spoilsport +1 Boo)
      const oppOfActive = otherPlayer(state.activePlayer);
      const endOppWatcherIds: string[] = [];
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        for (const inst of [...next.players[pid].frontSlots, ...next.players[pid].backSlots]) {
          if (!inst) continue;
          if (inst.controller === oppOfActive && !isCrowdMember(inst) && !isBoardCardInactive(inst)) {
            endOppWatcherIds.push(inst.instanceId);
          }
          for (const att of inst.attachedActiveCards ?? []) {
            if (att.controller === oppOfActive && !isCrowdMember(att) && !isBoardCardInactive(att)) {
              endOppWatcherIds.push(att.instanceId);
            }
          }
        }
      }
      for (const wId of endOppWatcherIds) {
        const fresh = findBoardInstance(next, wId);
        if (!fresh) continue;
        for (const h of getEffectiveHooksForInstance(fresh.instance)) {
          if (h.onOpponentPhaseStart) {
            next = h.onOpponentPhaseStart({
              state: next,
              self: fresh.instance,
              owner: oppOfActive,
              phase: 'E',
              api: getEngineOpsApi(),
            });
          }
        }
      }

      next = cleanupArenaEndPhase(next, state.activePlayer, destroyBoardCard);
    }

    if (next.stage !== 'GAME_OVER') {
      next = runBoardPhaseAutoEffects(next, state.activePlayer, nextPhase, cardCatalog);
    }

    if (next.stage !== 'GAME_OVER') {
      next = tryTriggerForcedOpponentRule(next, next.activePlayer, cardCatalog);
    }

    return next;
  }

  // Ending End phase (E): Step 30 Hand Size Limit check before Step 31 0-DUR cleanup
  const ap = next.players[state.activePlayer];
  const handLimit = getEndPhaseHandLimit(ap, next);
  if (next.mode === 'MATCH' && ap.hand.length > handLimit) {
    const requiredCount = ap.hand.length - handLimit;
    next = {
      ...next,
      pendingPrompt: {
        kind: 'DISCARD_TO_HAND_LIMIT',
        player: state.activePlayer,
        handLimit,
        requiredCount,
      },
    };
    return pushEvent(
      next,
      state.activePlayer,
      'INFO',
      `End phase Step 30: ${ap.name} has ${ap.hand.length} cards (limit ${handLimit}). Select ${requiredCount} card${requiredCount > 1 ? 's' : ''} to discard.`
    );
  }

  return finalizeEndPhaseAndStartNextTurn(next, cardCatalog);
}
