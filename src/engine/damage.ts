import {
  gainArenaResource as gainArenaResourceImpl,
  headlineBoardCard as headlineBoardCardImpl,
  isCrowdMember,
  sidelineBoardCard as sidelineBoardCardImpl,
  sidelineFromHand as sidelineFromHandImpl,
} from './arena';
import {
  checkDeckEmptiedHooks,
  collectSortedActiveBoardInstances,
  drawCardsForPlayer,
  findBoardInstance,
  findOrExpandOverflowSlot,
  isBoardCardInactive,
  isBoardInstanceImmuneToCardEffects,
  isSlotLocked,
  makeBoardInstance,
  markPlayerDefeated,
  normalizePlayerBoardSlots,
  orphanCardsForPlayer,
  otherPlayer,
  pushEvent,
  registerEngineOpsApiProvider,
  removeFromShelterLists,
  revertCardToOriginalFace,
  sendCardToDiscard,
  stealCardToHand,
  transferBoardCardControl,
  updateBoardInstance,
} from './board';
import { getCardHooks, getEffectiveHooksForInstance } from './cards';
import { drainAttachedMp as drainAttachedMpWithApi } from './costs';
import {
  enqueueAttackOnChain,
  promptZoneSelection,
  replayBoardCardInstance,
} from './effectHelpers';
import { runEffectOps } from './effectRunner';
import { collectTargetCandidates } from './effects';
import { hasFactionAccess } from './factionAccess';
import {
  doesCardIgnoreSlotLimit,
  getRowSlotCapacity,
  instHasFaction,
  instIsMinion,
  instIsSpell,
  isMinionCard,
} from './factions';
import { detachOrphanedAbsorbedCardsFromHost } from './geneHunters';
import { getStoreCapacityForInstance, openMachineStoreWindow } from './machines';
import type {
  AbsorbedCardEntry,
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  DamageOptions,
  EngineOpsApi,
  MatchState,
  PlayerId,
} from './types';

let cachedOpsApi: EngineOpsApi | null = null;
const activeAffectedByEffectKeys = new Set<string>();

export function markAffectedByEffectNotified(
  sourceKey: string,
  targetInstanceId: string
): () => void {
  const key = `${sourceKey}:${targetInstanceId}`;
  if (activeAffectedByEffectKeys.has(key)) {
    return () => {};
  }
  activeAffectedByEffectKeys.add(key);
  return () => {
    activeAffectedByEffectKeys.delete(key);
  };
}

/**
 * Shared EngineOpsApi passed into card hooks so card modules stay 100% pure
 * and never need runtime imports from core engine files.
 */
export function getEngineOpsApi(): EngineOpsApi {
  if (!cachedOpsApi) {
    cachedOpsApi = {
      otherPlayer,
      pushEvent,
      findBoardInstance,
      updateBoardInstance,
      makeBoardInstance,
      drawCards: drawCardsForPlayer,
      sendCardToDiscard,
      drainAttachedMp: (state, sourceInstanceId, count) =>
        drainAttachedMpWithApi(state, sourceInstanceId, count, getEngineOpsApi()),
      dealDamageToPlayer: applyDamageToPlayer,
      dealDamageToBoardCard: applyDamageToBoardCard,
      destroyBoardCard,
      convertBoardCardToMp,
      gainArenaResource: (state, playerId, kind, amount, reason) =>
        gainArenaResourceImpl(state, playerId, kind, amount, reason, getEngineOpsApi()),
      sidelineBoardCard: (state, instanceId, options) =>
        sidelineBoardCardImpl(state, instanceId, options, getEngineOpsApi()),
      headlineBoardCard: (state, instanceId, options) =>
        headlineBoardCardImpl(state, instanceId, options, getEngineOpsApi()),
      sidelineFromHand: (state, playerId, handIndex, options) =>
        sidelineFromHandImpl(state, playerId, handIndex, options, getEngineOpsApi()),
      runEffectOps,
      promptZoneSelection,
      collectTargetCandidates,
      obliterateBoardCard,
      transferBoardCardControl,
      stealCardToHand,
      orphanCardsForPlayer,
      enqueueAttackOnChain,
      replayBoardCardInstance,
      checkDeckEmptiedHooks,
    };
  }
  return cachedOpsApi;
}

registerEngineOpsApiProvider(getEngineOpsApi);

export type NonDestroyLeaveKind =
  | 'BOUNCE_HAND'
  | 'TUCK_DECK'
  | 'BANISH'
  | 'BURY';

export function checkBeforeNonDestroyLeaveField(
  state: MatchState,
  instanceId: string,
  leaveKind: NonDestroyLeaveKind,
  reason: string,
  options?: { bypassLeaveReplacement?: boolean; api?: EngineOpsApi }
): { state: MatchState; preventLeave: boolean } {
  if (options?.bypassLeaveReplacement) {
    return { state, preventLeave: false };
  }
  const found = findBoardInstance(state, instanceId);
  if (!found || isBoardCardInactive(found.instance)) {
    return { state, preventLeave: false };
  }
  let next = state;
  const api = options?.api ?? getEngineOpsApi();
  for (const h of getEffectiveHooksForInstance(found.instance)) {
    if (h.onBeforeNonDestroyLeaveField) {
      const latest = findBoardInstance(next, instanceId)?.instance ?? found.instance;
      const res = h.onBeforeNonDestroyLeaveField({
        state: next,
        self: latest,
        owner: latest.controller,
        leaveKind,
        reason,
        api,
      });
      next = res.state;
      if (res.preventLeave) {
        return { state: next, preventLeave: true };
      }
    }
  }
  return { state: next, preventLeave: false };
}

export function awardArenaCrowdOnDestruction(
  state: MatchState,
  destroyedOwner: PlayerId,
  destroyer: PlayerId | 'SYSTEM',
  destroyedInst?: BoardCardInstance,
  options?: { isDestroy?: boolean }
): MatchState {
  if (destroyedInst && isBoardCardInactive(destroyedInst)) {
    return state;
  }
  const isDestroy = options?.isDestroy ?? true;
  const effectiveOwner = destroyedInst?.controller ?? destroyedOwner;
  let next = state;
  const api = getEngineOpsApi();
  const isMinion = !destroyedInst || instIsMinion(destroyedInst);
  const isClownCheer = Boolean(destroyedInst?.customFlags?.cheerInsteadOfBooOnLeave);

  // Mark sidelinedOrRemovedThisTurn for both players involved
  next = {
    ...next,
    players: {
      ...next.players,
      [effectiveOwner]: {
        ...next.players[effectiveOwner],
        sidelinedOrRemovedThisTurn: true,
      },
      ...(destroyer !== 'SYSTEM' && destroyer !== effectiveOwner
        ? {
            [destroyer]: {
              ...next.players[destroyer],
              sidelinedOrRemovedThisTurn: true,
            },
          }
        : {}),
    },
  };

  const ownerPlayer = next.players[effectiveOwner];
  const ownerQualifies =
    hasFactionAccess(ownerPlayer, 'Arena', 2, undefined, next) ||
    (isDestroy && hasFactionAccess(ownerPlayer, 'Arena', 0, undefined, next) && isMinion);
  if (ownerQualifies) {
    next = gainArenaResourceImpl(
      next,
      effectiveOwner,
      isClownCheer ? 'CHEER' : 'BOO',
      1,
      isClownCheer ? 'Clown left the field' : 'Arena Crowd: lost a card',
      api
    );
  }

  if (destroyer !== 'SYSTEM' && destroyer !== effectiveOwner) {
    const killer = next.players[destroyer];
    const killerQualifies =
      hasFactionAccess(killer, 'Arena', 2, undefined, next) ||
      (isDestroy && hasFactionAccess(killer, 'Arena', 0, undefined, next) && isMinion);
    if (killerQualifies) {
      next = gainArenaResourceImpl(
        next,
        destroyer,
        'CHEER',
        1,
        'Arena Crowd: removed enemy card',
        api
      );
    }
  }
  return next;
}

export function applyDamageToPlayer(
  state: MatchState,
  targetPlayerId: PlayerId,
  amount: number,
  sourceLabel: string,
  actor: PlayerId,
  options?: { isBattleDamage?: boolean; bypassBarrier?: boolean }
): { state: MatchState; dealt: number } {
  if (amount <= 0 || state.stage === 'GAME_OVER') return { state, dealt: 0 };
  const targetP = state.players[targetPlayerId];

  // Prevent battle damage flag (e.g. Enshroud until next Start phase)
  if (options?.isBattleDamage && targetP.preventBattleDamageUntilStart) {
    const logged = pushEvent(
      state,
      targetPlayerId,
      'EFFECT',
      `Battle damage prevention blocked ${amount} battle damage to ${targetP.name} from ${sourceLabel}.`
    );
    return { state: logged, dealt: 0 };
  }

  // Damage redirection hook (e.g. Barrier protecting a player)
  if (!options?.bypassBarrier) {
    let redirector: BoardCardInstance | null | undefined;
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const bp = state.players[pid];
      redirector = [...bp.frontSlots, ...bp.backSlots].find((b) => {
        if (!b || b.controller !== targetPlayerId || isBoardCardInactive(b)) return false;
        return getEffectiveHooksForInstance(b).some(
          (h) => h.redirectsDamageFor && h.redirectsDamageFor({ self: b, targetPlayerId, targetInstanceId: null })
        );
      });
      if (redirector) break;
    }
    if (redirector) {
      const redirected = pushEvent(
        state,
        targetPlayerId,
        'EFFECT',
        `${redirector.card.name} redirected ${amount} damage from ${targetP.name} onto itself!`
      );
      const res = applyDamageToBoardCard(
        redirected,
        redirector.instanceId,
        amount,
        sourceLabel,
        actor,
        { bypassBarrier: true }
      );
      return { state: res.state, dealt: 0 };
    }
  }

  const newLife = Math.max(0, targetP.life - amount);
  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [targetPlayerId]: { ...targetP, life: newLife },
    },
  };
  next = pushEvent(
    next,
    actor,
    options?.isBattleDamage ? 'COMBAT' : 'EFFECT',
    `${options?.isBattleDamage ? '[Step 5] ' : ''}${sourceLabel} dealt ${amount}${options?.isBattleDamage ? ' battle' : ''} damage to ${targetP.name} (HP: ${targetP.life} → ${newLife}).`
  );
  if (newLife <= 0) {
    next = markPlayerDefeated(
      next,
      targetPlayerId,
      `${targetP.name}'s HP reached 0 from ${sourceLabel}.`
    );
    return { state: next, dealt: amount };
  }

  // Trigger onPlayerTookDamage hooks across both boards (e.g. Desecrated Grounds)
  const api = getEngineOpsApi();
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const watchers = [...next.players[pid].frontSlots, ...next.players[pid].backSlots].filter(
      (b): b is BoardCardInstance => b !== null && !isBoardCardInactive(b)
    );
    for (const w of watchers) {
      if (next.stage === 'GAME_OVER') break;
      const fresh = findBoardInstance(next, w.instanceId);
      if (!fresh) continue;
      for (const h of getEffectiveHooksForInstance(fresh.instance)) {
        if (h.onPlayerTookDamage) {
          next = h.onPlayerTookDamage({
            state: next,
            self: fresh.instance,
            owner: fresh.instance.controller,
            damagedPlayer: targetPlayerId,
            amount,
            api,
          });
        }
      }
    }
  }
  return { state: next, dealt: amount };
}

export function applyDamageToBoardCard(
  state: MatchState,
  targetInstanceId: string,
  amount: number,
  sourceLabel: string,
  actor: PlayerId,
  options?: DamageOptions
): { state: MatchState; destroyed: boolean; dealt: number } {
  if (amount <= 0 || state.stage === 'GAME_OVER') {
    return { state, destroyed: false, dealt: 0 };
  }
  const found = findBoardInstance(state, targetInstanceId);
  if (!found) return { state, destroyed: false, dealt: 0 };

  let next = state;
  if (!options?.isBattleDamage && isBoardInstanceImmuneToCardEffects(found.instance)) {
    next = pushEvent(
      next,
      found.playerId,
      'EFFECT',
      `${found.instance.card.name} is immune to card effects and took 0 damage from ${sourceLabel}.`
    );
    return { state: next, destroyed: false, dealt: 0 };
  }
  const api = getEngineOpsApi();

  // Pre-damage hook on the source board card (e.g. Deconstructor Drain 1 for +3 building DMG)
  let workingAmount = amount;
  if (options?.sourceInstanceId && !options.bypassDeconstructorPrompt) {
    const srcFound = findBoardInstance(next, options.sourceInstanceId);
    if (srcFound) {
      for (const srcHook of getEffectiveHooksForInstance(srcFound.instance)) {
        if (srcHook.onBeforeDealDamageToBoard) {
          const pre = srcHook.onBeforeDealDamageToBoard({
            state: next,
            self: srcFound.instance,
            owner: srcFound.instance.controller,
            target: found.instance,
            amount: workingAmount,
            sourceLabel,
            actor,
            options,
            api,
          });
          next = pre.state;
          if (pre.intercepted) {
            return { state: next, destroyed: false, dealt: 0 };
          }
          if (pre.newAmount !== undefined) {
            workingAmount = pre.newAmount;
          }
        }
      }
    }
  }

  const targetOwnerState = next.players[found.playerId];

  // Damage redirection hook (e.g. Barrier protecting a board card)
  if (!options?.bypassBarrier) {
    const redirector = [...targetOwnerState.frontSlots, ...targetOwnerState.backSlots].find((b) => {
      if (!b || b.effectsDisabled) return false;
      return getEffectiveHooksForInstance(b).some(
        (h) => h.redirectsDamageFor && h.redirectsDamageFor({ self: b, targetPlayerId: found.playerId, targetInstanceId })
      );
    });
    if (redirector) {
      next = pushEvent(
        next,
        found.playerId,
        'EFFECT',
        `${redirector.card.name} redirected ${workingAmount} damage from ${found.instance.card.name} onto itself!`
      );
      return applyDamageToBoardCard(next, redirector.instanceId, workingAmount, sourceLabel, actor, {
        ...options,
        bypassBarrier: true,
      });
    }
  }

  // Non-intercepting hook when an opponent card's effect damages/affects this card
  const preEffectFound = findBoardInstance(next, targetInstanceId);
  const dedupSourceKey = options?.sourceInstanceId ?? options?.sourceCard?.id ?? '';
  const dedupKey = `${dedupSourceKey}:${targetInstanceId}`;
  if (
    preEffectFound &&
    !options?.isBattleDamage &&
    actor !== preEffectFound.instance.controller &&
    !isBoardCardInactive(preEffectFound.instance) &&
    (options?.sourceCard || options?.sourceInstanceId) &&
    !activeAffectedByEffectKeys.has(dedupKey)
  ) {
    const srcCard =
      options.sourceCard ??
      (options.sourceInstanceId ? findBoardInstance(next, options.sourceInstanceId)?.instance.card : undefined);
    if (srcCard) {
      for (const h of getEffectiveHooksForInstance(preEffectFound.instance)) {
        if (h.onAffectedByEffect) {
          const latestSelf = findBoardInstance(next, targetInstanceId)?.instance;
          if (!latestSelf) break;
          next = h.onAffectedByEffect({
            state: next,
            self: latestSelf,
            owner: latestSelf.controller,
            actor,
            sourceCard: srcCard,
            sourceInstanceId: options.sourceInstanceId ?? null,
            api,
          });
        }
      }
    }
  }
  const activeFound = findBoardInstance(next, targetInstanceId);
  if (!activeFound) return { state: next, destroyed: false, dealt: 0 };

  // Prevent-next-damage charges
  if (activeFound.instance.preventDamageCharges > 0) {
    next = updateBoardInstance(next, targetInstanceId, (inst) => ({
      ...inst,
      preventDamageCharges: Math.max(0, inst.preventDamageCharges - 1),
    }));
    next = pushEvent(
      next,
      found.playerId,
      'EFFECT',
      `${found.instance.card.name} prevented ${workingAmount} damage from ${sourceLabel}!`
    );
    return { state: next, destroyed: false, dealt: 0 };
  }

  // Passive incoming damage reduction hook (self + active allies)
  const targetEffectiveHooks = getEffectiveHooksForInstance(found.instance);
  let reduction = 0;
  for (const h of targetEffectiveHooks) {
    if (h.getIncomingDamageReduction) {
      reduction += h.getIncomingDamageReduction({ self: found.instance, options });
    }
  }
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const bp = next.players[pid];
    for (const ally of [...bp.frontSlots, ...bp.backSlots]) {
      if (!ally || ally.controller !== found.instance.controller || isBoardCardInactive(ally)) continue;
      for (const h of getEffectiveHooksForInstance(ally)) {
        if (h.getAllyIncomingDamageReduction) {
          reduction += h.getAllyIncomingDamageReduction({
            state: next,
            self: ally,
            owner: ally.controller,
            target: found.instance,
            options,
          });
        }
      }
      for (const att of ally.attachedActiveCards ?? []) {
        if (att.controller !== found.instance.controller || isBoardCardInactive(att)) continue;
        for (const h of getEffectiveHooksForInstance(att)) {
          if (h.getAllyIncomingDamageReduction) {
            reduction += h.getAllyIncomingDamageReduction({
              state: next,
              self: att,
              owner: att.controller,
              target: found.instance,
              options,
            });
          }
        }
      }
    }
  }

  const actual = Math.max(0, workingAmount - reduction);
  if (actual <= 0) {
    next = pushEvent(
      next,
      found.playerId,
      'EFFECT',
      `${found.instance.card.name} reduced ${workingAmount} damage from ${sourceLabel} to 0.`
    );
    return { state: next, destroyed: false, dealt: 0 };
  }

  // Custom incoming damage interception hook (e.g. Immortal Construct, Puppeted Golem)
  for (const h of targetEffectiveHooks) {
    if (h.onIncomingDamage) {
      const intercepted = h.onIncomingDamage({
        state: next,
        self: found.instance,
        owner: found.instance.controller,
        amount: actual,
        sourceLabel,
        actor,
        options,
        api,
      });
      if (intercepted.handled) {
        return {
          state: intercepted.state,
          destroyed: intercepted.destroyed,
          dealt: intercepted.dealt,
        };
      }
      next = intercepted.state;
    }
  }

  // "-" (null) means NO HP stat — cannot take damage unless Arena L4 battle attack grants temporary 1 HP
  if (found.instance.currentHp === null && !options?.allowTemporaryArenaHp) {
    next = pushEvent(
      next,
      actor,
      'EFFECT',
      `${found.instance.card.name} has no HP stat (—) and cannot take damage from ${sourceLabel}.`
    );
    return { state: next, destroyed: false, dealt: 0 };
  }

  const hpBefore = found.instance.currentHp ?? 1;
  let hpAfter = hpBefore - actual;

  next = updateBoardInstance(next, targetInstanceId, (inst) => ({
    ...inst,
    currentHp: hpAfter,
  }));

  next = pushEvent(
    next,
    actor,
    options?.isBattleDamage ? 'COMBAT' : 'EFFECT',
    `${options?.isBattleDamage ? '[Step 5] ' : ''}${sourceLabel} dealt ${actual}${options?.isBattleDamage ? ' battle' : ''} damage to ${found.instance.card.name} (${hpBefore}→${Math.max(0, hpAfter)} HP).`
  );

  // Post-actual-damage hook on the damaging card (only fires when actual > 0, never on prevented/reduced-to-0 damage)
  if (options?.sourceInstanceId) {
    const srcFound = findBoardInstance(next, options.sourceInstanceId);
    const curTarget = findBoardInstance(next, targetInstanceId);
    if (srcFound && curTarget && !isBoardCardInactive(srcFound.instance)) {
      for (const h of getEffectiveHooksForInstance(srcFound.instance)) {
        if (h.onAfterDealDamageToBoard) {
          const latestSrc = findBoardInstance(next, options.sourceInstanceId);
          const latestTgt = findBoardInstance(next, targetInstanceId);
          if (!latestSrc || !latestTgt) break;
          next = h.onAfterDealDamageToBoard({
            state: next,
            self: latestSrc.instance,
            owner: latestSrc.instance.controller,
            target: latestTgt.instance,
            dealt: actual,
            sourceLabel,
            actor,
            options,
            api,
          });
        }
      }
    }
  }

  // Ruling #10: onAfterDamaged hook runs BEFORE the <= 0 destruction check
  const latestAfterDmg = findBoardInstance(next, targetInstanceId);
  if (latestAfterDmg) {
    for (const h of getEffectiveHooksForInstance(latestAfterDmg.instance)) {
      if (h.onAfterDamaged) {
        const post = h.onAfterDamaged({
          state: next,
          self: latestAfterDmg.instance,
          owner: latestAfterDmg.instance.controller,
          hpAfter,
          api,
        });
        next = post.state;
        hpAfter = post.hpAfter;
      }
    }
  }

  // Battle Order Step 5: defer 0-HP destruction until Step 6 so Step 5 battle triggers
  // (like Mana Leech) resolve before defeated cards enter Discard.
  if (hpAfter <= 0 && !options?.deferZeroHpDestroy) {
    const stillThere = findBoardInstance(next, targetInstanceId);
    if (stillThere) {
      next = destroyBoardCardByInstanceId(
        next,
        targetInstanceId,
        actor,
        `0 HP from ${sourceLabel}`,
        { destroyerInstanceId: options?.sourceInstanceId }
      );
      const survived = findBoardInstance(next, targetInstanceId) !== null;
      if (!survived && options?.trackDestroySourceInstanceId) {
        next = updateBoardInstance(next, options.trackDestroySourceInstanceId, (inst) => ({
          ...inst,
          firestormDestroysThisTurn: inst.firestormDestroysThisTurn + 1,
        }));
      }
      return { state: next, destroyed: !survived, dealt: actual };
    }
  }

  // Check if any card's attached MP dropped to 0 and triggers an auto-refill hook (e.g. Starved Wraith)
  next = checkAttachedMpEmptyHook(next, targetInstanceId);
  return { state: next, destroyed: false, dealt: actual };
}

/**
 * Unified Banish return helper (General Keywords #17):
 * - If banished from Discard, returns to originalOwner's Discard.
 * - If the card ignores row slot limits (Drones, Crowd Members, Arena Back, etc.),
 *   places it into the row's non-slot overflow partition via `findOrExpandOverflowSlot`,
 *   preserving Drone `ignoreFrontCap` and Machines L3 unexhausted status.
 * - Otherwise, returns to `originalSlotIndex` if open & unlocked, else falls back to the
 *   first open unlocked regular slot in `originalRow`; only orphans if no open unlocked slot
 *   exists anywhere in `originalRow`.
 */
export function returnBanishedEntryToBoard(
  state: MatchState,
  entry: BoardCardInstance['banishedUnder'][number],
  reason: string
): { state: MatchState; returnedInstance: BoardCardInstance | null } {
  if (entry.originalZone === 'discard') {
    let next = sendCardToDiscard(state, entry.originalOwner, {
      ...entry.card,
      originalOwner: entry.card.originalOwner ?? entry.originalOwner,
    });
    next = pushEvent(
      next,
      entry.originalOwner,
      'EFFECT',
      `${entry.card.name} returned from banishment (${reason}) to ${next.players[entry.originalOwner].name}'s Discard.`
    );
    return { state: next, returnedInstance: null };
  }

  const ownerState = state.players[entry.originalOwner];
  const rowCap = getRowSlotCapacity(state, ownerState, entry.originalRow);
  const isDrone = entry.card.faceState === 'DRONE';
  const isClownOverlay = entry.card.name === 'Clown' && Boolean(entry.card.originalFace);
  const isBarracksOverlay =
    entry.card.name === 'Barracks Recruit' && Boolean(entry.card.originalFace);
  const isPurityOverlay =
    Boolean(entry.card.originalFace) &&
    !isDrone &&
    !isClownOverlay &&
    !isBarracksOverlay &&
    entry.card.faceState === 'NORMAL' &&
    entry.card.effects === '' &&
    (entry.card.atk === 1 || entry.card.atk === 2) &&
    entry.card.hp === entry.card.atk;
  const customFlags: Record<string, boolean> = {
    ...(isDrone ? { ignoreFrontCap: true } : {}),
    ...(isClownOverlay
      ? {
          isClownToken: true,
          isClown: true,
          ignoreFrontCap: true,
          cheerInsteadOfBooOnLeave: true,
        }
      : {}),
    ...(isBarracksOverlay ? { isBarracksToken: true } : {}),
    ...(isPurityOverlay ? { isPurityToken: true } : {}),
  };
  const ignoresLimit = doesCardIgnoreSlotLimit(entry.card, entry.originalRow, customFlags);

  let slots =
    entry.originalRow === 'front' ? [...ownerState.frontSlots] : [...ownerState.backSlots];
  let destSlotIdx = -1;

  if (ignoresLimit) {
    const ov = findOrExpandOverflowSlot(state, entry.originalOwner, entry.originalRow);
    slots = ov.nextSlots;
    destSlotIdx = ov.slotIndex;
  } else if (
    entry.originalSlotIndex >= 0 &&
    entry.originalSlotIndex < rowCap &&
    (slots[entry.originalSlotIndex] ?? null) === null &&
    !isSlotLocked(state, entry.originalOwner, entry.originalRow, entry.originalSlotIndex)
  ) {
    destSlotIdx = entry.originalSlotIndex;
  } else {
    for (let i = 0; i < rowCap; i++) {
      if (
        (slots[i] ?? null) === null &&
        !isSlotLocked(state, entry.originalOwner, entry.originalRow, i)
      ) {
        destSlotIdx = i;
        break;
      }
    }
  }

  if (destSlotIdx !== -1) {
    while (slots.length <= destSlotIdx) {
      slots.push(null);
    }
    const droneL3Unexhausted =
      isDrone && hasFactionAccess(ownerState, 'Machines', 3, undefined, state);
    const exhausted = isDrone ? !droneL3Unexhausted : isMinionCard(entry.card);
    const returned = makeBoardInstance(
      `inst-${state.nextInstanceSeq}`,
      entry.card,
      entry.originalOwner,
      entry.originalRow,
      destSlotIdx,
      exhausted,
      {
        owner: entry.card.originalOwner ?? entry.originalOwner,
        controller: entry.originalOwner,
        effectsDisabled: isBarracksOverlay || isPurityOverlay,
        customFlags,
      }
    );
    slots[destSlotIdx] = returned;
    let next: MatchState = {
      ...state,
      nextInstanceSeq: state.nextInstanceSeq + 1,
      players: {
        ...state.players,
        [entry.originalOwner]: {
          ...ownerState,
          frontSlots: entry.originalRow === 'front' ? slots : ownerState.frontSlots,
          backSlots: entry.originalRow === 'back' ? slots : ownerState.backSlots,
        },
      },
    };
    next = normalizePlayerBoardSlots(next, entry.originalOwner);
    const liveReturned = findBoardInstance(next, returned.instanceId)?.instance ?? returned;
    if (!isBoardCardInactive(liveReturned) && getStoreCapacityForInstance(liveReturned) > 0) {
      next = openMachineStoreWindow(next, liveReturned.controller);
    }
    next = pushEvent(
      next,
      entry.originalOwner,
      'EFFECT',
      `${entry.card.name} returned from banishment (${reason}) into ${entry.originalRow} Slot ${liveReturned.slotIndex + 1}.`
    );
    return { state: next, returnedInstance: liveReturned };
  }

  const trueOwner = entry.card.originalOwner ?? entry.originalOwner;
  const orphaned = orphanCardsForPlayer(state, trueOwner, [entry.card], {
    reason: `${entry.card.name} could not return — no open unlocked slot in ${entry.originalRow}`,
  });
  return { state: orphaned, returnedInstance: null };
}

/**
 * Releases any cards banished underneath a board card back to their original row/zone
 * (or orphans them if no open unlocked slot exists in their original row).
 */
export function releaseBanishedUnder(
  state: MatchState,
  sourceInst: BoardCardInstance,
  reason: string
): MatchState {
  if (!sourceInst.banishedUnder || sourceInst.banishedUnder.length === 0) return state;
  let next = state;
  for (const entry of sourceInst.banishedUnder) {
    next = returnBanishedEntryToBoard(next, entry, reason).state;
  }
  return next;
}

/**
 * Triggers a board card's `onAttachedMpDepleted` hook strictly when attached MP transitions from > 0 to 0.
 */
export function notifyAttachedMpDepleted(state: MatchState, instanceId: string): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found || found.instance.attachedMp.length > 0) return state;
  let next = state;
  const api = getEngineOpsApi();
  for (const h of getEffectiveHooksForInstance(found.instance)) {
    if (h.onAttachedMpDepleted) {
      const latest = findBoardInstance(next, instanceId);
      if (!latest || latest.instance.attachedMp.length > 0) break;
      next = h.onAttachedMpDepleted({
        state: next,
        self: latest.instance,
        owner: latest.instance.controller,
        api,
      });
    }
  }
  return next;
}

/**
 * Triggers a board card's `onAttachedMpEmpty` hook (e.g. Starved Wraith first time each turn at 0 MP).
 */
export function checkAttachedMpEmptyHook(state: MatchState, instanceId: string): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found || found.instance.attachedMp.length > 0) return state;
  let next = state;
  const api = getEngineOpsApi();
  for (const h of getEffectiveHooksForInstance(found.instance)) {
    if (h.onAttachedMpEmpty) {
      const latest = findBoardInstance(next, instanceId);
      if (!latest || latest.instance.attachedMp.length > 0) break;
      next = h.onAttachedMpEmpty({
        state: next,
        self: latest.instance,
        owner: latest.instance.controller,
        api,
      });
    }
  }
  return next;
}

export function destroyBoardCard(
  state: MatchState,
  owner: PlayerId,
  row: BoardRow,
  slotIndex: number,
  destroyer: PlayerId | 'SYSTEM',
  reason: string,
  options?: {
    bypassSave?: boolean;
    destroyerInstanceId?: string;
    fromCardOrFactionEffect?: boolean;
    fromFactionRule?: boolean;
    skipBeforeLeaveField?: boolean;
  }
): MatchState {
  const player = state.players[owner];
  const slots = row === 'front' ? [...player.frontSlots] : [...player.backSlots];
  const inst = slots[slotIndex];
  if (!inst) return state;

  if (isBoardInstanceImmuneToCardEffects(inst)) {
    const allowedByGeneralOrFactionRule = Boolean(
      options?.fromFactionRule ||
        (inst.currentHp !== null && inst.currentHp <= 0) ||
        (inst.currentDur !== null && inst.currentDur <= 0 && reason === 'DUR reached 0') ||
        reason.startsWith('Unique')
    );
    if (!allowedByGeneralOrFactionRule) {
      return pushEvent(
        state,
        owner,
        'EFFECT',
        `${inst.card.name} is immune to card effects (${reason}).`
      );
    }
  }

  // Locked slot enforcement (Lockdown): cards cannot leave a marked slot via card or faction rule effects
  if (options?.fromCardOrFactionEffect && isSlotLocked(state, owner, row, slotIndex)) {
    return pushEvent(
      state,
      owner,
      'EFFECT',
      `Locked slot prevented ${inst.card.name} from leaving the field (${reason}).`
    );
  }

  const api = getEngineOpsApi();
  // If mimicking another card, check the original card's onBeforeDestroy first (e.g. Mimic revert-to-Back!)
  const mimicOrigHooks = inst.mimicOriginalCard ? getCardHooks(inst.mimicOriginalCard) : null;
  if (mimicOrigHooks?.onBeforeDestroy) {
    const mimicRes = mimicOrigHooks.onBeforeDestroy({
      state,
      self: inst,
      owner,
      destroyer,
      reason,
      bypassSave: options?.bypassSave,
      api,
    });
    if (mimicRes.preventDestroy) {
      return mimicRes.state;
    }
    state = mimicRes.state;
  }

  const instEffectiveHooks = getEffectiveHooksForInstance(inst);

  // Immunity to destroy effects (e.g. Desperation Dinosaur; does not prevent 0-HP battle/damage death or 0-DUR)
  if (
    instEffectiveHooks.some((h) => h.immuneToDestroyEffects) &&
    options?.fromCardOrFactionEffect &&
    !options?.bypassSave
  ) {
    return pushEvent(
      state,
      owner,
      'EFFECT',
      `${inst.card.name} is immune to destroy effects (${reason}).`
    );
  }

  // Pre-destroy survival/prevention hook (e.g. Immortal Construct drain-all-MP, Mercenary -2 LV prompt)
  for (const h of instEffectiveHooks) {
    if (h.onBeforeDestroy) {
      const res = h.onBeforeDestroy({
        state,
        self: inst,
        owner: inst.controller,
        destroyer,
        destroyerInstanceId: options?.destroyerInstanceId,
        reason,
        bypassSave: options?.bypassSave,
        api,
      });
      if (res.preventDestroy) {
        return res.state;
      }
      state = res.state;
    }
  }

  // Pre-leave-field hook (e.g. Machines Store Power release, Infiltrator leave damage, Chronites banishment)
  if (!options?.skipBeforeLeaveField) {
    for (const h of instEffectiveHooks) {
      if (h.onBeforeLeaveField) {
        const latestSelf = findBoardInstance(state, inst.instanceId)?.instance ?? inst;
        state = h.onBeforeLeaveField({
          state,
          self: latestSelf,
          owner: latestSelf.controller,
          destroyerInstanceId: options?.destroyerInstanceId,
          reason,
          isDestroy: true,
          api,
        });
      }
    }
  }

  const latestInst = findBoardInstance(state, inst.instanceId)?.instance ?? inst;

  // Capture any active linked watchers across both boards BEFORE removing the destroyed card
  const linkedWatchers: BoardCardInstance[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    for (const b of [...state.players[pid].frontSlots, ...state.players[pid].backSlots]) {
      if (
        b !== null &&
        b.instanceId !== inst.instanceId &&
        b.controller === latestInst.controller &&
        !isBoardCardInactive(b) &&
        getEffectiveHooksForInstance(b).some((h) => Boolean(h.onLinkedTargetDestroyed))
      ) {
        linkedWatchers.push(b);
      }
    }
  }

  const freshPlayer = state.players[owner];
  const nextSlots = row === 'front' ? [...freshPlayer.frontSlots] : [...freshPlayer.backSlots];
  nextSlots[slotIndex] = null;

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [owner]: {
        ...freshPlayer,
        frontSlots: row === 'front' ? nextSlots : freshPlayer.frontSlots,
        backSlots: row === 'back' ? nextSlots : freshPlayer.backSlots,
      },
    },
  };

  next = removeFromShelterLists(next, owner, latestInst.instanceId);
  next = normalizePlayerBoardSlots(next, owner);
  if (latestInst.attachedMp.length > 0) {
    next = orphanCardsForPlayer(next, latestInst.controller, latestInst.attachedMp, {
      forceMp: true,
      reason: `${latestInst.card.name} destroyed`,
    });
  }
  if ((latestInst.absorbedCards ?? []).length > 0) {
    next = detachOrphanedAbsorbedCardsFromHost(
      next,
      latestInst,
      `${latestInst.card.name} destroyed (absorbed)`,
      'HOST_DESTROYED',
      api
    );
  }
  if ((latestInst.attachedActiveCards ?? []).length > 0) {
    for (const att of latestInst.attachedActiveCards) {
      const attOwner = att.owner ?? att.controller;
      next = sendCardToDiscard(next, att.controller, {
        ...att.card,
        originalOwner: attOwner,
        destroyedBeforeDiscard: true,
      });
      for (const h of getEffectiveHooksForInstance(att)) {
        if (h.onDestroyed) {
          next = h.onDestroyed({
            state: next,
            self: att,
            owner: att.controller,
            destroyer,
            destroyerInstanceId: options?.destroyerInstanceId,
            reason: `host ${latestInst.card.name} destroyed`,
            api,
          });
        }
      }
    }
  }
  const cardToDiscard = latestInst.mimicOriginalCard ?? latestInst.card;
  const trueOwner = cardToDiscard.originalOwner ?? latestInst.owner ?? owner;
  next = sendCardToDiscard(next, latestInst.controller, {
    ...cardToDiscard,
    originalOwner: trueOwner,
    destroyedBeforeDiscard: true,
  });

  const ownerNote =
    trueOwner !== owner ? ` → returned to ${next.players[trueOwner].name}'s Discard` : ' → sent to Discard';
  next = pushEvent(next, owner, 'DUR', `${latestInst.card.name} destroyed (${reason})${ownerNote}.`);

  // Release any cards banished underneath this card
  next = releaseBanishedUnder(next, latestInst, `${latestInst.card.name} left the field`);

  // Linked-target destroyed hooks (e.g. Repair auto-replays destroyed building)
  for (const watcher of linkedWatchers) {
    const currentWatcher = findBoardInstance(next, watcher.instanceId);
    if (!currentWatcher) continue;
    for (const h of getEffectiveHooksForInstance(currentWatcher.instance)) {
      if (h.onLinkedTargetDestroyed) {
        next = h.onLinkedTargetDestroyed({
          state: next,
          self: currentWatcher.instance,
          owner: currentWatcher.instance.controller,
          destroyedInst: inst,
          row,
          slotIndex,
          api,
        });
      }
    }
  }

  // On-destroyed hook on the destroyed card itself (e.g. Assistant draws 1)
  for (const h of instEffectiveHooks) {
    if (h.onDestroyed) {
      next = h.onDestroyed({
        state: next,
        self: latestInst,
        owner: latestInst.controller,
        destroyer,
        destroyerInstanceId: options?.destroyerInstanceId,
        reason,
        api,
      });
    }
  }

  // Controlled/any card destroyed watchers across both boards (sorted in GA #15 priority order)
  const destroyWatcherIds = collectSortedActiveBoardInstances(next).map((b) => b.instanceId);
  for (const wId of destroyWatcherIds) {
    if (next.stage === 'GAME_OVER') break;
    const freshW = findBoardInstance(next, wId);
    if (!freshW) continue;
    for (const h of getEffectiveHooksForInstance(freshW.instance)) {
      if (freshW.instance.controller === latestInst.controller && h.onControlledCardDestroyed) {
        next = h.onControlledCardDestroyed({
          state: next,
          self: freshW.instance,
          owner: freshW.instance.controller,
          destroyedInst: latestInst,
          destroyer,
          destroyerInstanceId: options?.destroyerInstanceId,
          reason,
          api,
        });
      }
      if (h.onAnyCardDestroyed) {
        const latestW = findBoardInstance(next, wId);
        if (!latestW) break;
        next = h.onAnyCardDestroyed({
          state: next,
          self: latestW.instance,
          owner: latestW.instance.controller,
          destroyedInst: latestInst,
          fieldOwner: owner,
          destroyer,
          destroyerInstanceId: options?.destroyerInstanceId,
          reason,
          api,
        });
      }
    }
  }

  // Sorcerers [L4] (Auto): when opponent destroys your Back Sorcerer spell, draw 1!
  if (
    destroyer !== 'SYSTEM' &&
    destroyer !== inst.controller &&
    row === 'back' &&
    instHasFaction(inst, 'Sorcerers') &&
    instIsSpell(inst) &&
    hasFactionAccess(next.players[inst.controller], 'Sorcerers', 4, undefined, next)
  ) {
    next = drawCardsForPlayer(next, inst.controller, 1, 'Sorcerers L4 Back spell destroyed');
  }

  // Destroyer's active board hooks for destroying a card (e.g. Efficient Scholar recovers 1 MP)
  if (destroyer !== 'SYSTEM') {
    const killerWatcherIds = collectSortedActiveBoardInstances(next)
      .filter((b) => b.controller === destroyer)
      .map((b) => b.instanceId);
    for (const wId of killerWatcherIds) {
      const stillActive = findBoardInstance(next, wId);
      if (!stillActive) continue;
      for (const h of getEffectiveHooksForInstance(stillActive.instance)) {
        if (h.onOwnerDestroyedCard) {
          next = h.onOwnerDestroyedCard({
            state: next,
            self: stillActive.instance,
            owner: destroyer,
            destroyerInstanceId: options?.destroyerInstanceId,
            api,
          });
        }
      }
    }
  }

  next = awardArenaCrowdOnDestruction(next, owner, destroyer, inst);
  return next;
}

/**
 * Destroys an unplaced board candidate (e.g. Chronites full-row Herald/Age/Revert or Unique-conflict
 * DESTROY_NEW) by routing a temporary board instance through `destroyBoardCard` so all destruction
 * hooks (`onBeforeDestroy`, `onDestroyed`, `onControlledCardDestroyed`, `onAnyCardDestroyed`,
 * `awardArenaCrowdOnDestruction` +1 Boo, `destroyedBeforeDiscard: true`, and orphaned MP/Husk cleanup)
 * fire consistently without triggering `(Play)` effects or permitting illegal in-place slot survival.
 */
export function destroyUnplacedBoardCandidate(
  state: MatchState,
  owner: PlayerId,
  controller: PlayerId,
  card: CardDefinition,
  row: BoardRow,
  reason: string,
  options?: {
    destroyer?: PlayerId | 'SYSTEM';
    destroyerInstanceId?: string;
    attachedMp?: CardDefinition[];
    absorbedCards?: AbsorbedCardEntry[];
    effectsDisabled?: boolean;
    flippedFromId?: string | null;
    flippedFromStats?: BoardCardInstance['flippedFromStats'];
    customFlags?: Record<string, boolean>;
    customCounters?: Record<string, number>;
    bypassSave?: boolean;
    skipBeforeLeaveField?: boolean;
  }
): MatchState {
  const controllerState = state.players[controller];
  const baseSlots = row === 'front' ? [...controllerState.frontSlots] : [...controllerState.backSlots];
  const tempSlotIndex = baseSlots.length;
  const tempInstId = `inst-${state.nextInstanceSeq}`;
  const candidateInst = makeBoardInstance(
    tempInstId,
    { ...card, originalOwner: owner },
    controller,
    row,
    tempSlotIndex,
    isMinionCard(card),
    {
      owner,
      controller,
      attachedMp: options?.attachedMp ? [...options.attachedMp] : [],
      absorbedCards: options?.absorbedCards ? [...options.absorbedCards] : [],
      effectsDisabled: Boolean(options?.effectsDisabled),
      flippedFromId: options?.flippedFromId ?? null,
      flippedFromStats: options?.flippedFromStats ?? null,
      customFlags: options?.customFlags ? { ...options.customFlags } : {},
      customCounters: options?.customCounters ? { ...options.customCounters } : {},
    }
  );
  baseSlots.push(candidateInst);

  const withTemp: MatchState = {
    ...state,
    nextInstanceSeq: state.nextInstanceSeq + 1,
    players: {
      ...state.players,
      [controller]: {
        ...controllerState,
        frontSlots: row === 'front' ? baseSlots : controllerState.frontSlots,
        backSlots: row === 'back' ? baseSlots : controllerState.backSlots,
      },
    },
  };

  const destroyer = options?.destroyer ?? 'SYSTEM';
  if (!options?.bypassSave) {
    const attempted = destroyBoardCard(withTemp, controller, row, tempSlotIndex, destroyer, reason, {
      destroyerInstanceId: options?.destroyerInstanceId,
      skipBeforeLeaveField: options?.skipBeforeLeaveField,
    });
    const stillAtTemp = findBoardInstance(attempted, tempInstId);
    if (!stillAtTemp && !attempted.pendingPrompt) {
      return attempted;
    }
    if (!stillAtTemp && attempted.pendingPrompt) {
      return attempted;
    }
  }

  return destroyBoardCard(withTemp, controller, row, tempSlotIndex, destroyer, reason, {
    bypassSave: true,
    destroyerInstanceId: options?.destroyerInstanceId,
    skipBeforeLeaveField: options?.skipBeforeLeaveField,
  });
}

export function obliterateBoardCard(
  state: MatchState,
  owner: PlayerId,
  row: BoardRow,
  slotIndex: number,
  destroyer: PlayerId | 'SYSTEM',
  reason: string,
  options?: { bypassSave?: boolean; fromCardOrFactionEffect?: boolean; fromFactionRule?: boolean }
): MatchState {
  const player = state.players[owner];
  const slots = row === 'front' ? [...player.frontSlots] : [...player.backSlots];
  const inst = slots[slotIndex];
  if (!inst) return state;

  if (!options?.fromFactionRule && isBoardInstanceImmuneToCardEffects(inst)) {
    return pushEvent(
      state,
      owner,
      'EFFECT',
      `${inst.card.name} is immune to card effects (${reason}).`
    );
  }

  if (options?.fromCardOrFactionEffect && isSlotLocked(state, owner, row, slotIndex)) {
    return pushEvent(
      state,
      owner,
      'EFFECT',
      `Locked slot prevented ${inst.card.name} from being obliterated (${reason}).`
    );
  }

  // Allow leaving-the-field prevention hooks (e.g. Mercenary -2 LV to prevent leaving the field)
  // Note: immuneToDestroyEffects does NOT block Obliterate (only immuneToObliterate / onBeforeDestroy).
  const instEffectiveHooks = getEffectiveHooksForInstance(inst);
  for (const h of instEffectiveHooks) {
    if (h.onBeforeDestroy) {
      const res = h.onBeforeDestroy({
        state,
        self: inst,
        owner: inst.controller,
        destroyer,
        reason,
        bypassSave: options?.bypassSave,
        isObliterate: true,
        api: getEngineOpsApi(),
      });
      if (res.preventDestroy) {
        return res.state;
      }
      state = res.state;
    }
  }
  for (const h of instEffectiveHooks) {
    if (h.onBeforeLeaveField) {
      const latestSelf = findBoardInstance(state, inst.instanceId)?.instance ?? inst;
      state = h.onBeforeLeaveField({
        state,
        self: latestSelf,
        owner: latestSelf.controller,
        reason,
        api: getEngineOpsApi(),
      });
    }
  }
  const latestOblInst = findBoardInstance(state, inst.instanceId)?.instance ?? inst;

  const latestP = state.players[owner];
  const latestSlots = row === 'front' ? [...latestP.frontSlots] : [...latestP.backSlots];
  latestSlots[slotIndex] = null;
  const rawCardToObl = inst.mimicOriginalCard ?? inst.card;
  const trueOwner = rawCardToObl.originalOwner ?? inst.owner ?? owner;
  const cardToObl = revertCardToOriginalFace({ ...rawCardToObl, originalOwner: trueOwner });
  let next: MatchState = {
    ...state,
    zoneTransitionCountThisTurn: (state.zoneTransitionCountThisTurn ?? 0) + 1,
    players: {
      ...state.players,
      [owner]: {
        ...latestP,
        frontSlots: row === 'front' ? latestSlots : latestP.frontSlots,
        backSlots: row === 'back' ? latestSlots : latestP.backSlots,
      },
    },
  };
  const destOblOwner = next.players[trueOwner];
  next = {
    ...next,
    players: {
      ...next.players,
      [trueOwner]: {
        ...destOblOwner,
        oblivion: [cardToObl, ...destOblOwner.oblivion],
      },
    },
  };

  next = removeFromShelterLists(next, owner, latestOblInst.instanceId);
  next = normalizePlayerBoardSlots(next, owner);
  if (latestOblInst.attachedMp.length > 0) {
    next = orphanCardsForPlayer(next, latestOblInst.controller, latestOblInst.attachedMp, {
      forceMp: true,
      reason: `${latestOblInst.card.name} obliterated`,
    });
  }
  if ((latestOblInst.absorbedCards ?? []).length > 0) {
    next = detachOrphanedAbsorbedCardsFromHost(
      next,
      latestOblInst,
      `${latestOblInst.card.name} obliterated (absorbed)`,
      'ORPHANED',
      getEngineOpsApi()
    );
  }
  if ((latestOblInst.attachedActiveCards ?? []).length > 0) {
    for (const att of latestOblInst.attachedActiveCards) {
      const attOwner = att.owner ?? att.controller;
      const attCard = revertCardToOriginalFace({ ...att.card, originalOwner: attOwner });
      const attDest = next.players[attOwner];
      next = {
        ...next,
        players: {
          ...next.players,
          [attOwner]: {
            ...attDest,
            oblivion: [attCard, ...attDest.oblivion],
          },
        },
      };
    }
  }
  next = releaseBanishedUnder(next, latestOblInst, `${latestOblInst.card.name} obliterated`);

  next = pushEvent(
    next,
    owner,
    'EFFECT',
    `${inst.card.name} obliterated (${reason}) → sent to Oblivion.`
  );

  // Sorcerers [L4] (Auto): when opponent obliterates your Back Sorcerer spell, draw 1!
  if (
    destroyer !== 'SYSTEM' &&
    destroyer !== inst.controller &&
    row === 'back' &&
    instHasFaction(inst, 'Sorcerers') &&
    instIsSpell(inst) &&
    hasFactionAccess(next.players[inst.controller], 'Sorcerers', 4, undefined, next)
  ) {
    next = drawCardsForPlayer(next, inst.controller, 1, 'Sorcerers L4 Back spell obliterated');
  }

  next = awardArenaCrowdOnDestruction(next, inst.controller, destroyer, inst, { isDestroy: false });
  return next;
}

export function destroyBoardCardByInstanceId(
  state: MatchState,
  instanceId: string,
  destroyer: PlayerId | 'SYSTEM',
  reason: string,
  options?: {
    bypassSave?: boolean;
    destroyerInstanceId?: string;
    fromCardOrFactionEffect?: boolean;
    fromFactionRule?: boolean;
  }
): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found) return state;
  const p = state.players[found.playerId];
  const slotInst = (found.row === 'front' ? p.frontSlots : p.backSlots)[found.slotIndex];
  if (slotInst && slotInst.instanceId === instanceId) {
    return destroyBoardCard(
      state,
      found.playerId,
      found.row,
      found.slotIndex,
      destroyer,
      reason,
      options
    );
  }
  if (!slotInst) return state;
  const att = (slotInst.attachedActiveCards ?? []).find((a) => a.instanceId === instanceId);
  if (!att) return state;
  const api = getEngineOpsApi();
  let next = state;
  const attHooks = getEffectiveHooksForInstance(att);
  if (attHooks.some((h) => h.immuneToDestroyEffects) && options?.fromCardOrFactionEffect && !options?.bypassSave) {
    return pushEvent(next, found.playerId, 'EFFECT', `${att.card.name} is immune to destroy effects (${reason}).`);
  }
  for (const h of attHooks) {
    if (h.onBeforeDestroy) {
      const res = h.onBeforeDestroy({
        state: next,
        self: att,
        owner: att.controller,
        destroyer,
        destroyerInstanceId: options?.destroyerInstanceId,
        reason,
        bypassSave: options?.bypassSave,
        api,
      });
      if (res.preventDestroy) return res.state;
      next = res.state;
    }
  }
  for (const h of attHooks) {
    if (h.onBeforeLeaveField) {
      next = h.onBeforeLeaveField({
        state: next,
        self: att,
        owner: att.controller,
        destroyerInstanceId: options?.destroyerInstanceId,
        reason,
        api,
      });
    }
  }
  next = updateBoardInstance(next, slotInst.instanceId, (host) => ({
    ...host,
    attachedActiveCards: (host.attachedActiveCards ?? []).filter((a) => a.instanceId !== instanceId),
  }));
  const trueOwner = att.owner ?? att.card.originalOwner ?? found.playerId;
  next = sendCardToDiscard(next, att.controller, {
    ...att.card,
    originalOwner: trueOwner,
    destroyedBeforeDiscard: true,
  });
  next = pushEvent(next, att.controller, 'DUR', `${att.card.name} (attached) destroyed (${reason}).`);
  for (const h of attHooks) {
    if (h.onDestroyed) {
      next = h.onDestroyed({
        state: next,
        self: att,
        owner: att.controller,
        destroyer,
        destroyerInstanceId: options?.destroyerInstanceId,
        reason,
        api,
      });
    }
  }
  const attWatcherIds = collectSortedActiveBoardInstances(next).map((b) => b.instanceId);
  for (const wId of attWatcherIds) {
    if (next.stage === 'GAME_OVER') break;
    const freshW = findBoardInstance(next, wId);
    if (!freshW) continue;
    for (const h of getEffectiveHooksForInstance(freshW.instance)) {
      if (freshW.instance.controller === att.controller && h.onControlledCardDestroyed) {
        next = h.onControlledCardDestroyed({
          state: next,
          self: freshW.instance,
          owner: freshW.instance.controller,
          destroyedInst: att,
          destroyer,
          destroyerInstanceId: options?.destroyerInstanceId,
          reason,
          api,
        });
      }
      if (h.onAnyCardDestroyed) {
        const latestW = findBoardInstance(next, wId);
        if (!latestW) break;
        next = h.onAnyCardDestroyed({
          state: next,
          self: latestW.instance,
          owner: latestW.instance.controller,
          destroyedInst: att,
          destroyer,
          destroyerInstanceId: options?.destroyerInstanceId,
          reason,
          api,
        });
      }
    }
  }
  return next;
}

export function obliterateBoardCardByInstanceId(
  state: MatchState,
  instanceId: string,
  destroyer: PlayerId | 'SYSTEM',
  reason: string,
  options?: { bypassSave?: boolean; fromCardOrFactionEffect?: boolean }
): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found) return state;
  const p = state.players[found.playerId];
  const slotInst = (found.row === 'front' ? p.frontSlots : p.backSlots)[found.slotIndex];
  if (slotInst && slotInst.instanceId === instanceId) {
    return obliterateBoardCard(
      state,
      found.playerId,
      found.row,
      found.slotIndex,
      destroyer,
      reason,
      options
    );
  }
  if (!slotInst) return state;
  const att = (slotInst.attachedActiveCards ?? []).find((a) => a.instanceId === instanceId);
  if (!att) return state;
  let next = state;
  const api = getEngineOpsApi();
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
  const nextRemoved = updateBoardInstance(next, slotInst.instanceId, (host) => ({
    ...host,
    attachedActiveCards: (host.attachedActiveCards ?? []).filter((a) => a.instanceId !== instanceId),
  }));
  const trueOwner = att.owner ?? att.card.originalOwner ?? found.playerId;
  const cardToObl = revertCardToOriginalFace({ ...att.card, originalOwner: trueOwner });
  const destP = nextRemoved.players[trueOwner];
  next = {
    ...nextRemoved,
    zoneTransitionCountThisTurn: (nextRemoved.zoneTransitionCountThisTurn ?? 0) + 1,
    players: {
      ...nextRemoved.players,
      [trueOwner]: {
        ...destP,
        oblivion: [cardToObl, ...destP.oblivion],
      },
    },
  };
  return pushEvent(next, att.controller, 'EFFECT', `${att.card.name} (attached) obliterated (${reason}).`);
}

/**
 * Converts a board card into a facedown Hand MP card and invokes any onConvertedToMp card hook.
 */
export function convertBoardCardToMp(
  state: MatchState,
  owner: PlayerId,
  instanceId: string,
  options?: { fromEffect?: boolean; bypassLeaveReplacement?: boolean }
): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found || found.instance.controller !== owner) return state;

  if (found.instance.card.faceState === 'VOID') {
    return pushEvent(
      state,
      owner,
      'ERROR',
      `GA #67: ${found.instance.card.name} is a Void Card and cannot be turned into MP.`
    );
  }

  // Lockdown slot check: cards cannot leave a locked slot via card or faction rule effects
  if (isSlotLocked(state, found.playerId, found.row, found.slotIndex)) {
    return pushEvent(
      state,
      owner,
      'EFFECT',
      `Locked slot prevented ${found.instance.card.name} from being converted into MP.`
    );
  }

  // Field-to-MP conversion order is [convert in place] -> [put into hand], so "would leave the field"
  // replacement hooks on the active face do not fire before conversion.
  const api = getEngineOpsApi();
  let next = state;
  for (const h of getEffectiveHooksForInstance(found.instance)) {
    if (h.onBeforeLeaveField) {
      const latestSelf = findBoardInstance(next, instanceId)?.instance ?? found.instance;
      next = h.onBeforeLeaveField({
        state: next,
        self: latestSelf,
        owner: latestSelf.controller,
        reason: `${found.instance.card.name} converted to MP`,
        api,
      });
    }
  }
  const latestFound = findBoardInstance(next, instanceId);
  if (!latestFound) return next;

  const fieldOwner = latestFound.playerId;
  const fieldOwnerState = next.players[fieldOwner];
  const actor = next.players[owner];
  const slots = latestFound.row === 'front' ? [...fieldOwnerState.frontSlots] : [...fieldOwnerState.backSlots];
  slots[latestFound.slotIndex] = null;
  const optKey = 'SORCERERS_FIELD_TO_MP';
  const rawCardAsMp = latestFound.instance.mimicOriginalCard ?? latestFound.instance.card;
  const trueOwner = rawCardAsMp.originalOwner ?? latestFound.instance.owner ?? owner;
  const cardAsMp = revertCardToOriginalFace({ ...rawCardAsMp, originalOwner: trueOwner });

  next = {
    ...next,
    players: {
      ...next.players,
      [fieldOwner]: {
        ...fieldOwnerState,
        frontSlots: latestFound.row === 'front' ? slots : fieldOwnerState.frontSlots,
        backSlots: latestFound.row === 'back' ? slots : fieldOwnerState.backSlots,
        ...(fieldOwner === owner
          ? {
              hand: [...actor.hand, { ...cardAsMp, isMpCard: true, originalOwner: trueOwner }],
              optUsed: options?.fromEffect
                ? actor.optUsed
                : { ...actor.optUsed, [optKey]: (actor.optUsed[optKey] ?? 0) + 1 },
            }
          : {}),
      },
      ...(fieldOwner !== owner
        ? {
            [owner]: {
              ...actor,
              hand: [...actor.hand, { ...cardAsMp, isMpCard: true, originalOwner: trueOwner }],
              optUsed: options?.fromEffect
                ? actor.optUsed
                : { ...actor.optUsed, [optKey]: (actor.optUsed[optKey] ?? 0) + 1 },
            },
          }
        : {}),
    },
  };

  next = removeFromShelterLists(next, fieldOwner, latestFound.instance.instanceId);
  next = normalizePlayerBoardSlots(next, fieldOwner);
  if (latestFound.instance.attachedMp.length > 0) {
    next = orphanCardsForPlayer(next, owner, latestFound.instance.attachedMp, {
      forceMp: true,
      reason: `${latestFound.instance.card.name} turned into MP`,
    });
  }
  if ((latestFound.instance.absorbedCards ?? []).length > 0) {
    next = detachOrphanedAbsorbedCardsFromHost(
      next,
      latestFound.instance,
      `${latestFound.instance.card.name} turned into MP (absorbed)`,
      'ORPHANED',
      api
    );
  }
  if ((latestFound.instance.attachedActiveCards ?? []).length > 0) {
    for (const att of latestFound.instance.attachedActiveCards) {
      for (const h of getEffectiveHooksForInstance(att)) {
        if (h.onBeforeLeaveField) {
          next = h.onBeforeLeaveField({
            state: next,
            self: att,
            owner: att.controller,
            reason: `host ${latestFound.instance.card.name} converted to MP`,
            api,
          });
        }
      }
      const attOwner = att.owner ?? att.controller;
      next = orphanCardsForPlayer(next, attOwner, [{ ...att.card, originalOwner: attOwner }], {
        reason: `host ${latestFound.instance.card.name} turned into MP`,
      });
    }
  }
  next = releaseBanishedUnder(next, latestFound.instance, `${latestFound.instance.card.name} turned into MP`);
  next = awardArenaCrowdOnDestruction(
    next,
    latestFound.instance.controller,
    options?.fromEffect ? owner : latestFound.instance.controller,
    latestFound.instance,
    { isDestroy: false }
  );

  next = pushEvent(
    next,
    owner,
    'EFFECT',
    options?.fromEffect
      ? `${latestFound.instance.card.name} was turned into Hand MP on the field.`
      : `Sorcerers G/R (Use): ${actor.name} converted field card ${latestFound.instance.card.name} into Hand MP (returned to hand).`
  );

  for (const h of getEffectiveHooksForInstance(latestFound.instance)) {
    if (h.onConvertedToMp) {
      next = h.onConvertedToMp({
        state: next,
        self: latestFound.instance,
        owner,
        api,
      });
    }
  }

  return next;
}

/**
 * Invokes any card's `onBeforeBecomeInactive` hook right before it would become Inactive
 * (for example, Assistant offering its controller the choice to turn into Hand MP first).
 */
export function checkBeforeBecomeInactive(
  state: MatchState,
  owner: PlayerId,
  instanceId: string
): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found || found.instance.controller !== owner) return state;
  let next = state;
  const api = getEngineOpsApi();
  for (const h of getEffectiveHooksForInstance(found.instance)) {
    if (h.onBeforeBecomeInactive) {
      const latest = findBoardInstance(next, instanceId)?.instance ?? found.instance;
      const updated = h.onBeforeBecomeInactive({
        state: next,
        self: latest,
        owner: latest.controller,
        api,
      });
      if (updated) {
        next = updated;
      }
    }
  }
  return next;
}
