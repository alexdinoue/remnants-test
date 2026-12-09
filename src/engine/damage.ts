import {
  gainArenaResource as gainArenaResourceImpl,
  headlineBoardCard as headlineBoardCardImpl,
  isCrowdMember,
  sidelineBoardCard as sidelineBoardCardImpl,
  sidelineFromHand as sidelineFromHandImpl,
} from './arena';
import {
  drawCardsForPlayer,
  findBoardInstance,
  isSlotLocked,
  makeBoardInstance,
  markPlayerDefeated,
  orphanCardsForPlayer,
  otherPlayer,
  pushEvent,
  removeFromShelterLists,
  sendCardToDiscard,
  updateBoardInstance,
} from './board';
import { getCardHooks } from './cards';
import { drainAttachedMp as drainAttachedMpWithApi } from './costs';
import { hasFactionAccess } from './factionAccess';
import type {
  BoardCardInstance,
  BoardRow,
  DamageOptions,
  EngineOpsApi,
  MatchState,
  PlayerId,
} from './types';

let cachedOpsApi: EngineOpsApi | null = null;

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
    };
  }
  return cachedOpsApi;
}

export function awardArenaCrowdOnDestruction(
  state: MatchState,
  destroyedOwner: PlayerId,
  destroyer: PlayerId | 'SYSTEM',
  destroyedInst?: BoardCardInstance
): MatchState {
  let next = state;
  const api = getEngineOpsApi();
  const isMinion = !destroyedInst || destroyedInst.card.type.toLowerCase().includes('minion');
  const isClownCheer = Boolean(destroyedInst?.customFlags?.cheerInsteadOfBooOnLeave);

  // Mark sidelinedOrRemovedThisTurn for both players involved
  next = {
    ...next,
    players: {
      ...next.players,
      [destroyedOwner]: {
        ...next.players[destroyedOwner],
        sidelinedOrRemovedThisTurn: true,
      },
      ...(destroyer !== 'SYSTEM' && destroyer !== destroyedOwner
        ? {
            [destroyer]: {
              ...next.players[destroyer],
              sidelinedOrRemovedThisTurn: true,
            },
          }
        : {}),
    },
  };

  const ownerPlayer = next.players[destroyedOwner];
  const ownerQualifies =
    hasFactionAccess(ownerPlayer, 'Arena', 2) ||
    (hasFactionAccess(ownerPlayer, 'Arena', 0) && isMinion);
  if (ownerQualifies && (!destroyedInst || !isCrowdMember(destroyedInst))) {
    next = gainArenaResourceImpl(
      next,
      destroyedOwner,
      isClownCheer ? 'CHEER' : 'BOO',
      1,
      isClownCheer ? 'Clown left the field' : 'Arena Crowd: lost a card',
      api
    );
  }

  if (destroyer !== 'SYSTEM' && destroyer !== destroyedOwner) {
    const killer = next.players[destroyer];
    const killerQualifies =
      hasFactionAccess(killer, 'Arena', 2) ||
      (hasFactionAccess(killer, 'Arena', 0) && isMinion);
    if (killerQualifies && (!destroyedInst || !isCrowdMember(destroyedInst))) {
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
    const redirector = [...targetP.frontSlots, ...targetP.backSlots].find((b) => {
      if (!b) return false;
      const hook = getCardHooks(b.card)?.redirectsDamageFor;
      return hook ? hook({ self: b, targetPlayerId, targetInstanceId: null }) : false;
    });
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
  const api = getEngineOpsApi();

  // Pre-damage hook on the source board card (e.g. Deconstructor Drain 1 for +3 building DMG)
  let workingAmount = amount;
  if (options?.sourceInstanceId && !options.bypassDeconstructorPrompt) {
    const srcFound = findBoardInstance(next, options.sourceInstanceId);
    if (srcFound) {
      const srcHooks = getCardHooks(srcFound.instance.card);
      if (srcHooks?.onBeforeDealDamageToBoard) {
        const pre = srcHooks.onBeforeDealDamageToBoard({
          state: next,
          self: srcFound.instance,
          owner: srcFound.playerId,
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

  const targetOwnerState = next.players[found.playerId];

  // Damage redirection hook (e.g. Barrier protecting a board card)
  if (!options?.bypassBarrier) {
    const redirector = [...targetOwnerState.frontSlots, ...targetOwnerState.backSlots].find((b) => {
      if (!b) return false;
      const hook = getCardHooks(b.card)?.redirectsDamageFor;
      return hook ? hook({ self: b, targetPlayerId: found.playerId, targetInstanceId }) : false;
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

  // Prevent-next-damage charges
  if (found.instance.preventDamageCharges > 0) {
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

  // Passive incoming damage reduction hook
  const targetHooks = getCardHooks(found.instance.card);
  const reduction = targetHooks?.getIncomingDamageReduction
    ? targetHooks.getIncomingDamageReduction({ self: found.instance, options })
    : 0;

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
  if (targetHooks?.onIncomingDamage) {
    const intercepted = targetHooks.onIncomingDamage({
      state: next,
      self: found.instance,
      owner: found.playerId,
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

  // Ruling #10: onAfterDamaged hook runs BEFORE the <= 0 destruction check
  const latestAfterDmg = findBoardInstance(next, targetInstanceId);
  if (latestAfterDmg && targetHooks?.onAfterDamaged) {
    const post = targetHooks.onAfterDamaged({
      state: next,
      self: latestAfterDmg.instance,
      owner: latestAfterDmg.playerId,
      hpAfter,
      api,
    });
    next = post.state;
    hpAfter = post.hpAfter;
  }

  // Battle Order Step 5: defer 0-HP destruction until Step 6 so Step 5 battle triggers
  // (like Mana Leech) resolve before defeated cards enter Discard.
  if (hpAfter <= 0 && !options?.deferZeroHpDestroy) {
    const stillThere = findBoardInstance(next, targetInstanceId);
    if (stillThere) {
      next = destroyBoardCard(
        next,
        stillThere.playerId,
        stillThere.row,
        stillThere.slotIndex,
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
 * Releases any cards banished underneath a board card (e.g. Enshroud) back to their
 * original slot (or orphans to discard if the slot is occupied).
 */
export function releaseBanishedUnder(
  state: MatchState,
  sourceInst: BoardCardInstance,
  reason: string
): MatchState {
  if (!sourceInst.banishedUnder || sourceInst.banishedUnder.length === 0) return state;
  let next = state;
  for (const entry of sourceInst.banishedUnder) {
    const ownerState = next.players[entry.originalOwner];
    const slots =
      entry.originalRow === 'front' ? [...ownerState.frontSlots] : [...ownerState.backSlots];
    if (slots[entry.originalSlotIndex] === null) {
      const isMinion = entry.card.type.toLowerCase().includes('minion');
      const returned = makeBoardInstance(
        `inst-${next.nextInstanceSeq}`,
        entry.card,
        entry.originalOwner,
        entry.originalRow,
        entry.originalSlotIndex,
        isMinion
      );
      slots[entry.originalSlotIndex] = returned;
      next = {
        ...next,
        nextInstanceSeq: next.nextInstanceSeq + 1,
        players: {
          ...next.players,
          [entry.originalOwner]: {
            ...ownerState,
            frontSlots: entry.originalRow === 'front' ? slots : ownerState.frontSlots,
            backSlots: entry.originalRow === 'back' ? slots : ownerState.backSlots,
          },
        },
      };
      next = pushEvent(
        next,
        entry.originalOwner,
        'EFFECT',
        `${entry.card.name} returned from banishment (${reason}) into ${entry.originalRow} Slot ${entry.originalSlotIndex + 1}.`
      );
    } else {
      next = orphanCardsForPlayer(next, entry.originalOwner, [entry.card], {
        reason: `${entry.card.name} could not return to occupied ${entry.originalRow} Slot ${entry.originalSlotIndex + 1}`,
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
  const hook = getCardHooks(found.instance.card)?.onAttachedMpEmpty;
  if (!hook) return state;
  return hook({
    state,
    self: found.instance,
    owner: found.playerId,
    api: getEngineOpsApi(),
  });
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
  }
): MatchState {
  const player = state.players[owner];
  const slots = row === 'front' ? [...player.frontSlots] : [...player.backSlots];
  const inst = slots[slotIndex];
  if (!inst) return state;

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

  const instHooks = getCardHooks(inst.card);

  // Immunity to destroy effects (e.g. Desperation Dinosaur; does not prevent 0-HP battle/damage death or 0-DUR)
  if (
    instHooks?.immuneToDestroyEffects &&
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
  if (instHooks?.onBeforeDestroy) {
    const res = instHooks.onBeforeDestroy({
      state,
      self: inst,
      owner,
      destroyer,
      reason,
      bypassSave: options?.bypassSave,
      api,
    });
    if (res.preventDestroy) {
      return res.state;
    }
    state = res.state;
  }

  // Capture any active linked watchers on owner's board BEFORE removing the destroyed card
  const linkedWatchers = [...state.players[owner].frontSlots, ...state.players[owner].backSlots].filter(
    (b) =>
      b !== null &&
      b.instanceId !== inst.instanceId &&
      Boolean(getCardHooks(b.card)?.onLinkedTargetDestroyed)
  );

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

  next = removeFromShelterLists(next, owner, inst.instanceId);
  if (inst.attachedMp.length > 0) {
    next = orphanCardsForPlayer(next, owner, inst.attachedMp, {
      forceMp: true,
      reason: `${inst.card.name} destroyed`,
    });
  }
  const cardToDiscard = inst.mimicOriginalCard ?? inst.card;
  const trueOwner = cardToDiscard.originalOwner ?? inst.owner ?? owner;
  next = sendCardToDiscard(next, owner, { ...cardToDiscard, originalOwner: trueOwner });

  const ownerNote =
    trueOwner !== owner ? ` → returned to ${next.players[trueOwner].name}'s Discard` : ' → sent to Discard';
  next = pushEvent(next, owner, 'DUR', `${inst.card.name} destroyed (${reason})${ownerNote}.`);

  // Release any cards banished underneath this card
  next = releaseBanishedUnder(next, inst, `${inst.card.name} left the field`);

  // Linked-target destroyed hooks (e.g. Repair auto-replays destroyed building)
  for (const watcher of linkedWatchers) {
    const currentWatcher = findBoardInstance(next, watcher!.instanceId);
    if (!currentWatcher) continue;
    const hook = getCardHooks(currentWatcher.instance.card)?.onLinkedTargetDestroyed;
    if (hook) {
      next = hook({
        state: next,
        self: currentWatcher.instance,
        owner,
        destroyedInst: inst,
        row,
        slotIndex,
        api,
      });
    }
  }

  // On-destroyed hook on the destroyed card itself (e.g. Assistant draws 1)
  if (instHooks?.onDestroyed) {
    next = instHooks.onDestroyed({
      state: next,
      self: inst,
      owner,
      destroyer,
      reason,
      api,
    });
  }

  // Sorcerers [L4] (Auto): when opponent destroys your Back Sorcerer spell, draw 1!
  if (
    destroyer !== 'SYSTEM' &&
    destroyer !== owner &&
    row === 'back' &&
    cardToDiscard.faction === 'Sorcerers' &&
    cardToDiscard.type.toLowerCase().includes('spell') &&
    hasFactionAccess(next.players[owner], 'Sorcerers', 4)
  ) {
    next = drawCardsForPlayer(next, owner, 1, 'Sorcerers L4 Back spell destroyed');
  }

  // Destroyer's active board hooks for destroying a card (e.g. Efficient Scholar recovers 1 MP)
  if (destroyer !== 'SYSTEM') {
    const killerBoard = [
      ...next.players[destroyer].frontSlots,
      ...next.players[destroyer].backSlots,
    ].filter((b) => b !== null && Boolean(getCardHooks(b.card)?.onOwnerDestroyedCard));
    for (const watcher of killerBoard) {
      const stillActive = findBoardInstance(next, watcher!.instanceId);
      if (!stillActive) continue;
      const hook = getCardHooks(stillActive.instance.card)?.onOwnerDestroyedCard;
      if (hook) {
        next = hook({
          state: next,
          self: stillActive.instance,
          owner: destroyer,
          destroyerInstanceId: options?.destroyerInstanceId,
          api,
        });
      }
    }
  }

  next = awardArenaCrowdOnDestruction(next, owner, destroyer, inst);
  return next;
}

export function obliterateBoardCard(
  state: MatchState,
  owner: PlayerId,
  row: BoardRow,
  slotIndex: number,
  destroyer: PlayerId | 'SYSTEM',
  reason: string,
  options?: { bypassSave?: boolean; fromCardOrFactionEffect?: boolean }
): MatchState {
  const player = state.players[owner];
  const slots = row === 'front' ? [...player.frontSlots] : [...player.backSlots];
  const inst = slots[slotIndex];
  if (!inst) return state;

  if (options?.fromCardOrFactionEffect && isSlotLocked(state, owner, row, slotIndex)) {
    return pushEvent(
      state,
      owner,
      'EFFECT',
      `Locked slot prevented ${inst.card.name} from being obliterated (${reason}).`
    );
  }

  // Allow leaving-the-field prevention hooks (e.g. Mercenary -2 LV to prevent leaving the field)
  const instHooks = getCardHooks(inst.card);

  // Immunity to destroy effects (e.g. Desperation Dinosaur; does not prevent 0-HP battle/damage death or 0-DUR)
  if (
    instHooks?.immuneToDestroyEffects &&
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
  if (instHooks?.onBeforeDestroy) {
    const res = instHooks.onBeforeDestroy({
      state,
      self: inst,
      owner,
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

  const latestP = state.players[owner];
  const latestSlots = row === 'front' ? [...latestP.frontSlots] : [...latestP.backSlots];
  latestSlots[slotIndex] = null;
  const cardToObl = inst.mimicOriginalCard ?? inst.card;
  const trueOwner = cardToObl.originalOwner ?? inst.owner ?? owner;
  let next: MatchState = {
    ...state,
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
        oblivion: [{ ...cardToObl, isMpCard: false, originalOwner: trueOwner }, ...destOblOwner.oblivion],
      },
    },
  };

  next = removeFromShelterLists(next, owner, inst.instanceId);
  if (inst.attachedMp.length > 0) {
    next = orphanCardsForPlayer(next, owner, inst.attachedMp, {
      forceMp: true,
      reason: `${inst.card.name} obliterated`,
    });
  }
  next = releaseBanishedUnder(next, inst, `${inst.card.name} obliterated`);

  next = pushEvent(
    next,
    owner,
    'EFFECT',
    `${inst.card.name} obliterated (${reason}) → sent to Oblivion.`
  );

  // Sorcerers [L4] (Auto): when opponent obliterates your Back Sorcerer spell, draw 1!
  if (
    destroyer !== 'SYSTEM' &&
    destroyer !== owner &&
    row === 'back' &&
    inst.card.faction === 'Sorcerers' &&
    inst.card.type.toLowerCase().includes('spell') &&
    hasFactionAccess(next.players[owner], 'Sorcerers', 4)
  ) {
    next = drawCardsForPlayer(next, owner, 1, 'Sorcerers L4 Back spell obliterated');
  }

  return next;
}

/**
 * Converts a board card into a facedown Hand MP card and invokes any onConvertedToMp card hook.
 */
export function convertBoardCardToMp(
  state: MatchState,
  owner: PlayerId,
  instanceId: string,
  options?: { fromEffect?: boolean }
): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found || found.playerId !== owner) return state;

  // Lockdown slot check: cards cannot leave a locked slot via card or faction rule effects
  if (isSlotLocked(state, found.playerId, found.row, found.slotIndex)) {
    return pushEvent(
      state,
      owner,
      'EFFECT',
      `Locked slot prevented ${found.instance.card.name} from being converted into MP.`
    );
  }

  const actor = state.players[owner];
  const slots = found.row === 'front' ? [...actor.frontSlots] : [...actor.backSlots];
  slots[found.slotIndex] = null;
  const optKey = 'SORCERERS_FIELD_TO_MP';
  const cardAsMp = found.instance.mimicOriginalCard ?? found.instance.card;
  const trueOwner = cardAsMp.originalOwner ?? found.instance.owner ?? owner;

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [owner]: {
        ...actor,
        frontSlots: found.row === 'front' ? slots : actor.frontSlots,
        backSlots: found.row === 'back' ? slots : actor.backSlots,
        hand: [...actor.hand, { ...cardAsMp, isMpCard: true, originalOwner: trueOwner }],
        optUsed: options?.fromEffect
          ? actor.optUsed
          : { ...actor.optUsed, [optKey]: (actor.optUsed[optKey] ?? 0) + 1 },
      },
    },
  };

  next = removeFromShelterLists(next, owner, found.instance.instanceId);
  if (found.instance.attachedMp.length > 0) {
    next = orphanCardsForPlayer(next, owner, found.instance.attachedMp, {
      forceMp: true,
      reason: `${found.instance.card.name} turned into MP`,
    });
  }
  next = releaseBanishedUnder(next, found.instance, `${found.instance.card.name} turned into MP`);

  next = pushEvent(
    next,
    owner,
    'EFFECT',
    options?.fromEffect
      ? `${found.instance.card.name} was turned into Hand MP on the field.`
      : `Sorcerers G/R (Use): ${actor.name} converted field card ${found.instance.card.name} into Hand MP (returned to hand).`
  );

  const convertHook = getCardHooks(found.instance.card)?.onConvertedToMp;
  if (convertHook) {
    next = convertHook({
      state: next,
      self: found.instance,
      owner,
      api: getEngineOpsApi(),
    });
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
  if (!found || found.playerId !== owner) return state;
  const hook = getCardHooks(found.instance.card)?.onBeforeBecomeInactive;
  if (!hook) return state;
  const updated = hook({
    state,
    self: found.instance,
    owner,
    api: getEngineOpsApi(),
  });
  return updated ?? state;
}
