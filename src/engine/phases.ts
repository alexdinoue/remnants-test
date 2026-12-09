import { cleanupArenaEndPhase, isCrowdMember } from './arena';
import {
  OPENING_HAND_SIZE,
  PHASE_LABELS,
  PHASE_SEQUENCE,
  drawCardsForPlayer,
  findBoardInstance,
  isBoardCardInactive,
  makeBoardInstance,
  orphanCardsForPlayer,
  otherPlayer,
  pushEvent,
  revertTemporaryModifiers,
  sendCardToDiscard,
  updateBoardInstance,
} from './board';
import { getCardHooks, getCardScript } from './cards';
import { checkAttachedMpEmptyHook, destroyBoardCard, getEngineOpsApi } from './damage';
import { runEffectOps } from './effectRunner';
import { expireGrantedFactionRulesOnStart, hasFactionAccess } from './factionAccess';
import { getEndPhaseHandLimit } from './factions';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  MatchState,
  PlayerId,
  PromptCandidate,
  TurnPhase,
} from './types';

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

    if (hasFactionAccess(p, 'Sorcerers', 2) && p.deck.length > 0) {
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
  const player = state.players[targetPlayerId];
  let tickedCount = 0;

  const tickRow = (slots: Array<BoardCardInstance | null>) =>
    slots.map((inst) => {
      if (!inst || inst.currentDur === null || inst.currentDur <= 0) return inst;
      tickedCount += 1;
      return { ...inst, currentDur: Math.max(0, inst.currentDur - 1) };
    });

  const nextFront = tickRow(player.frontSlots);
  const nextBack = tickRow(player.backSlots);

  if (tickedCount === 0) return state;

  const next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [targetPlayerId]: {
        ...player,
        frontSlots: nextFront,
        backSlots: nextBack,
      },
    },
  };

  return pushEvent(
    next,
    targetPlayerId,
    'DUR',
    `Start phase DUR tick: reduced DUR by 1 on ${tickedCount} card${tickedCount > 1 ? 's' : ''} controlled by ${player.name}.`
  );
}

export function resolveZeroDurForPlayer(
  state: MatchState,
  targetPlayerId: PlayerId,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = state;
  const zeroList: Array<{ row: BoardRow; slotIndex: number; inst: BoardCardInstance }> = [];
  const playerBefore = next.players[targetPlayerId];

  for (const row of ['front', 'back'] as BoardRow[]) {
    const slots = row === 'front' ? playerBefore.frontSlots : playerBefore.backSlots;
    slots.forEach((inst, idx) => {
      if (inst && inst.currentDur !== null && inst.currentDur <= 0) {
        zeroList.push({ row, slotIndex: idx, inst });
      }
    });
  }

  for (const entry of zeroList) {
    const latestPlayer = next.players[targetPlayerId];
    const sourceSlots =
      entry.row === 'front' ? [...latestPlayer.frontSlots] : [...latestPlayer.backSlots];
    const current = sourceSlots[entry.slotIndex];
    if (!current || current.currentDur === null || current.currentDur > 0) continue;

    if (
      current.card.faction === 'Chronites' &&
      current.card.linkedCardId &&
      cardCatalog?.has(current.card.linkedCardId)
    ) {
      const flippedDef = cardCatalog.get(current.card.linkedCardId)!;
      const destRow: BoardRow =
        flippedDef.region === 'Future' || flippedDef.region === 'Front'
          ? 'front'
          : 'back';
      const actionVerb = destRow === 'front' ? 'Aged (Past → Future)' : 'Reverted (Future → Past)';

      sourceSlots[entry.slotIndex] = null;

      const destSlots =
        destRow === entry.row
          ? sourceSlots
          : destRow === 'front'
            ? [...latestPlayer.frontSlots]
            : [...latestPlayer.backSlots];

      const openIdx = destSlots.findIndex((s) => s === null);
      if (openIdx === -1) {
        next = {
          ...next,
          players: {
            ...next.players,
            [targetPlayerId]: {
              ...latestPlayer,
              frontSlots: entry.row === 'front' ? sourceSlots : latestPlayer.frontSlots,
              backSlots: entry.row === 'back' ? sourceSlots : latestPlayer.backSlots,
              discard: [current.card, ...latestPlayer.discard],
            },
          },
        };
        next = pushEvent(
          next,
          targetPlayerId,
          'DUR',
          `${current.card.name} hit 0 DUR to flip into ${flippedDef.name}, but no open ${destRow === 'front' ? 'Future' : 'Past'} slot remained → destroyed.`
        );
      } else {
        const flippedInstance = makeBoardInstance(
          `inst-${next.nextInstanceSeq}`,
          flippedDef,
          targetPlayerId,
          destRow,
          openIdx,
          false,
          { flippedFromId: current.card.id }
        );
        destSlots[openIdx] = flippedInstance;

        next = {
          ...next,
          nextInstanceSeq: next.nextInstanceSeq + 1,
          players: {
            ...next.players,
            [targetPlayerId]: {
              ...latestPlayer,
              frontSlots:
                destRow === 'front'
                  ? destSlots
                  : entry.row === 'front'
                    ? sourceSlots
                    : latestPlayer.frontSlots,
              backSlots:
                destRow === 'back'
                  ? destSlots
                  : entry.row === 'back'
                    ? sourceSlots
                    : latestPlayer.backSlots,
            },
          },
        };
        next = pushEvent(
          next,
          targetPlayerId,
          'DUR',
          `Chronites hook: ${current.card.name} at 0 DUR ${actionVerb} into ${flippedDef.name} (${flippedDef.id}, Slot ${openIdx + 1}).`
        );
      }
    } else {
      next = destroyBoardCard(
        next,
        targetPlayerId,
        entry.row,
        entry.slotIndex,
        'SYSTEM',
        'DUR reached 0'
      );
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
  const hasAnyDur = [...playerBefore.frontSlots, ...playerBefore.backSlots].some(
    (inst) => inst !== null && inst.currentDur !== null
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

export function runBoardPhaseAutoEffects(
  state: MatchState,
  playerId: PlayerId,
  phase: TurnPhase,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = state;
  const p = next.players[playerId];
  const instances = [...p.frontSlots, ...p.backSlots].filter(
    (inst): inst is BoardCardInstance => inst !== null
  );
  for (const inst of instances) {
    if (next.stage === 'GAME_OVER' || next.pendingPrompt) break;
    if (isBoardCardInactive(inst)) continue;
    const script = getCardScript(inst.card);
    const autoOps = script?.phaseAuto?.[phase];
    if (autoOps && autoOps.length > 0) {
      next = runEffectOps(
        next,
        autoOps,
        { actor: playerId, sourceCard: inst.card, sourceInstanceId: inst.instanceId },
        cardCatalog
      );
    }
  }
  return next;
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

  // Clear Numb-Hand locks that expire at nextActive's Start phase across BOTH boards
  const clearHandLocksFor = (slots: Array<BoardCardInstance | null>) =>
    slots.map((s) =>
      s && s.lockedUntilStartOfPlayer === nextActive
        ? { ...s, lockedUntilStartOfPlayer: null }
        : s
    );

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

  const unexhaust = (slots: Array<BoardCardInstance | null>) =>
    slots.map((raw) => {
      if (!raw) return null;
      const s =
        raw.lockedUntilStartOfPlayer === nextActive
          ? { ...raw, lockedUntilStartOfPlayer: null }
          : raw;
      if (!s.exhausted) return s;
      if (lockedIds.has(s.instanceId) || s.lockedUntilStartOfPlayer !== null) return s;
      // Check if an active board card marks this card with an unexhaust-intercept hook (e.g. Numb)
      for (const markerId of s.markedByInstanceIds) {
        const markerFound = findBoardInstance(state, markerId);
        if (
          markerFound &&
          !isBoardCardInactive(markerFound.instance) &&
          getCardHooks(markerFound.instance.card)?.onMarkedCardWouldUnexhaust
        ) {
          pendingMarkChecks.push({
            targetId: s.instanceId,
            markerId,
            markerOwner: markerFound.playerId,
          });
          // Leave exhausted while prompt decides whether to Drain 3 to keep it exhausted
          return s;
        }
      }
      return { ...s, exhausted: false };
    });

  const hadPower = incoming.resources.machinePower;
  let next: MatchState = {
    ...state,
    turnNumber: nextTurn,
    activePlayer: nextActive,
    priorityPlayer: nextActive,
    phase: 'S',
    lockedSlots: remainingLocks,
    lastTurnLockedSlots: nextLastTurnLocks,
    players: {
      ...state.players,
      [prevActive]: {
        ...state.players[prevActive],
        frontSlots: clearHandLocksFor(state.players[prevActive].frontSlots),
        backSlots: clearHandLocksFor(state.players[prevActive].backSlots),
        playedMaxKingdomLvThisTurn: 0,
        kingdomLeveledThisTurn: false,
        kingdomSkippedBattleAndDraw: false,
        activePayDiscount: null,
        reanimatorHandPlaysThisTurn: 0,
        optUsed: {},
        gainedCheersThisTurn: false,
        sidelinedOrRemovedThisTurn: false,
        destroyedInBattleInstanceIdsThisTurn: [],
        extraCombatPhasesQueued: 0,
      },
      [nextActive]: {
        ...incoming,
        frontSlots: unexhaust(incoming.frontSlots),
        backSlots: unexhaust(incoming.backSlots),
        playedMaxKingdomLvThisTurn: 0,
        kingdomLeveledThisTurn: false,
        kingdomSkippedBattleAndDraw: false,
        activePayDiscount: null,
        preventBattleDamageUntilStart: false,
        reanimatorHandPlaysThisTurn: 0,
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

  next = decrementDurForPlayer(next, nextActive);

  next = pushEvent(
    next,
    nextActive,
    'INFO',
    `Turn ${nextTurn} — ${incoming.name} Start phase (S). Unexhausted board cards.${
      hadPower > 0 ? ` Cleared ${hadPower} unstored Machine Power.` : ''
    }${lockedIds.size > 0 ? ` (${lockedIds.size} locked exhausted)` : ''}`
  );

  // Trigger any onAttachedMpEmpty hooks on active board cards (e.g. Starved Wraith)
  for (const inst of [
    ...next.players[nextActive].frontSlots,
    ...next.players[nextActive].backSlots,
  ]) {
    if (inst) {
      next = checkAttachedMpEmptyHook(next, inst.instanceId);
    }
  }

  next = expireGrantedFactionRulesOnStart(next, nextActive);

  // Trigger opponent-side onOpponentPhaseStart hooks for Start phase (e.g. Spoilsport +1 Boo)
  const oppOfNext = otherPlayer(nextActive);
  for (const inst of [...next.players[oppOfNext].frontSlots, ...next.players[oppOfNext].backSlots]) {
    if (!inst || isCrowdMember(inst)) continue;
    const hook = getCardHooks(inst.card)?.onOpponentPhaseStart;
    if (hook) {
      next = hook({
        state: next,
        self: inst,
        owner: oppOfNext,
        phase: 'S',
        api: getEngineOpsApi(),
      });
    }
  }

  if (next.mode === 'MATCH') {
    if (hasFactionAccess(next.players[nextActive], 'Kingdom', 4)) {
      next = drawCardsForPlayer(next, nextActive, 1, 'Kingdom L4 S (Auto)');
    }
    if (
      nextTurn === 1 &&
      hasFactionAccess(next.players[nextActive], 'Reanimators', 2) &&
      next.players[nextActive].hand.length > 0
    ) {
      const p = next.players[nextActive];
      const discarded = p.hand[p.hand.length - 1];
      next = {
        ...next,
        players: {
          ...next.players,
          [nextActive]: {
            ...p,
            hand: p.hand.slice(0, -1),
            discard: [discarded, ...p.discard],
          },
        },
      };
      next = pushEvent(
        next,
        nextActive,
        'INFO',
        `Reanimators L2 Turn 1 (Auto): ${p.name} discarded ${discarded.name} to Discard.`
      );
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
      const hook = getCardHooks(markerFound.instance.card)?.onMarkedCardWouldUnexhaust;
      if (!hook) {
        next = updateBoardInstance(next, check.targetId, (inst) => ({ ...inst, exhausted: false }));
        continue;
      }
      const prompted = hook({
        state: next,
        self: markerFound.instance,
        owner: markerFound.playerId,
        markedTarget: targetFound.instance,
        api,
      });
      if (prompted) {
        next = prompted;
        break;
      } else {
        // Marker couldn't pay Drain 3 — unexhaust the target normally
        next = updateBoardInstance(next, check.targetId, (inst) => ({ ...inst, exhausted: false }));
      }
    }
  }

  return next;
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
    next = sendCardToDiscard(next, playerId, card, { forceMp: Boolean(card.isMpCard) });
  }
  return pushEvent(
    next,
    playerId,
    'DUR',
    `End phase Step 31: Discarded ${orphaned.length} orphaned card${orphaned.length === 1 ? '' : 's'} for ${player.name}.`
  );
}

export function finalizeEndPhaseAndStartNextTurn(
  state: MatchState,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = revertTemporaryModifiers(state, 'END_OF_TURN');
  const active = next.activePlayer;
  const opp = otherPlayer(active);

  next = resolveZeroDurForPlayer(next, active, cardCatalog);
  if (!hasFactionAccess(next.players[opp], 'Chronites', 4)) {
    next = resolveZeroDurForPlayer(next, opp, cardCatalog);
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

  // End phase Step 31: Discard all orphaned cards set aside this turn (including any orphaned by 0-DUR cleanup)
  next = resolveOrphansForPlayer(next, active);
  next = resolveOrphansForPlayer(next, opp);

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
          if (hasFactionAccess(ap, 'Machines', 3)) drawCount += 1;
          if (hasFactionAccess(ap, 'Arena', 3)) drawCount += 1;
          if (hasFactionAccess(ap, 'Chronites', 2)) drawCount += 1;
          if (hasFactionAccess(ap, 'Sorcerers', 3)) drawCount -= 1;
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

      // Sorcerers [L1] D (Auto): return ALL MP cards from Discard to Hand!
      if (
        next.stage !== 'GAME_OVER' &&
        hasFactionAccess(next.players[state.activePlayer], 'Sorcerers', 1)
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
        hasFactionAccess(next.players[state.activePlayer], 'Chronites', 2)
      ) {
        next = resolveZeroDurForPlayer(next, state.activePlayer, cardCatalog);
      }
    }

    if (nextPhase === 'E') {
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
            const ownerState = next.players[entry.originalOwner];
            const rowSlots =
              entry.originalRow === 'front'
                ? [...ownerState.frontSlots]
                : [...ownerState.backSlots];
            if (rowSlots[entry.originalSlotIndex] === null) {
              const isMinion = entry.card.type.toLowerCase().includes('minion');
              const replayed = makeBoardInstance(
                `inst-${next.nextInstanceSeq}`,
                entry.card,
                entry.originalOwner,
                entry.originalRow,
                entry.originalSlotIndex,
                isMinion
              );
              rowSlots[entry.originalSlotIndex] = replayed;
              next = {
                ...next,
                nextInstanceSeq: next.nextInstanceSeq + 1,
                players: {
                  ...next.players,
                  [entry.originalOwner]: {
                    ...ownerState,
                    frontSlots:
                      entry.originalRow === 'front' ? rowSlots : ownerState.frontSlots,
                    backSlots: entry.originalRow === 'back' ? rowSlots : ownerState.backSlots,
                  },
                },
              };
              next = pushEvent(
                next,
                entry.originalOwner,
                'EFFECT',
                `Start of End phase: replayed banished ${entry.card.name} for free into ${entry.originalRow} Slot ${entry.originalSlotIndex + 1}!`
              );
              next = checkAttachedMpEmptyHook(next, replayed.instanceId);
              const script = getCardScript(entry.card);
              if (script?.onPlay && script.onPlay.length > 0 && !next.pendingPrompt) {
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
            } else {
              next = orphanCardsForPlayer(next, entry.originalOwner, [entry.card], {
                reason: `Start of End phase: ${entry.card.name} could not return to occupied ${entry.originalRow} Slot ${entry.originalSlotIndex + 1}`,
              });
            }
          }
        }
      }

      const ap = next.players[state.activePlayer];
      if (
        hasFactionAccess(ap, 'Kingdom', 0) &&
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
      for (const inst of [
        ...next.players[oppOfActive].frontSlots,
        ...next.players[oppOfActive].backSlots,
      ]) {
        if (!inst || isCrowdMember(inst)) continue;
        const hook = getCardHooks(inst.card)?.onOpponentPhaseStart;
        if (hook) {
          next = hook({
            state: next,
            self: inst,
            owner: oppOfActive,
            phase: 'E',
            api: getEngineOpsApi(),
          });
        }
      }

      next = cleanupArenaEndPhase(next, state.activePlayer, destroyBoardCard);
    }

    if (next.stage !== 'GAME_OVER') {
      next = runBoardPhaseAutoEffects(next, state.activePlayer, nextPhase, cardCatalog);
    }

    return next;
  }

  // Ending End phase (E): Step 30 Hand Size Limit check before Step 31 0-DUR cleanup
  const ap = next.players[state.activePlayer];
  const handLimit = getEndPhaseHandLimit(ap);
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
