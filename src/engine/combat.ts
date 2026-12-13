import {
  PHASE_LABELS,
  applyLivingOnNonDrawHandEntry,
  collectSortedActiveBoardInstances,
  findBoardInstance,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  getShelterProvider,
  isBoardCardInactive,
  isSlotLocked,
  makeBoardInstance,
  pushEvent,
  revertCardToOriginalFace,
  updateBoardInstance,
} from './board';
import { getEffectiveHooksForInstance } from './cards';
import {
  applyDamageToBoardCard,
  applyDamageToPlayer,
  destroyBoardCard,
  getEngineOpsApi,
} from './damage';
import { hasFactionAccess } from './factionAccess';
import { instIsBuilding, instIsMinion, instIsSpell } from './factions';
import type {
  AttackLegalityResult,
  AttackStackItem,
  FinalizeBattleStackItem,
  MatchState,
  PlayerId,
} from './types';

export function getAttackLegality(
  state: MatchState,
  actor: PlayerId,
  attackerInstanceId: string,
  targetPlayer: PlayerId,
  targetInstanceId: string | null,
  options?: { fromEffect?: boolean }
): AttackLegalityResult {
  const fromEffect = Boolean(options?.fromEffect);
  if (state.stage !== 'ACTIVE') {
    return { legal: false, reason: 'Battles can only be initiated during an active match.' };
  }
  if (state.pendingPrompt) {
    return { legal: false, reason: 'Resolve the pending prompt before initiating a battle.' };
  }

  // Check global battle-blocking auras (e.g. Halftime Show)
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const blocker = [...state.players[pid].frontSlots, ...state.players[pid].backSlots].find(
      (b) =>
        b !== null &&
        !isBoardCardInactive(b) &&
        getEffectiveHooksForInstance(b).some((h) => h.blocksAllBattles)
    );
    if (blocker) {
      return {
        legal: false,
        reason: `${blocker.card.name} prevents all battles while active.`,
      };
    }
  }

  if (state.players[actor].cannotAttackUntilStartOf !== null) {
    return {
      legal: false,
      reason: `${state.players[actor].name} cannot declare attacks until their next Start phase.`,
    };
  }
  const blockedTarget = state.players[actor].cannotAttackTargetPlayerUntilStartOf;
  if (blockedTarget && blockedTarget.blockedTargetPlayer === targetPlayer) {
    return {
      legal: false,
      reason: `${state.players[actor].name} cannot attack ${state.players[targetPlayer].name} or their cards until ${state.players[blockedTarget.expiresOnStartOf].name}'s next Start phase.`,
    };
  }

  // Check controller-wide natural attack blocker (e.g. Zal Arena)
  if (!fromEffect) {
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const ownBlocker = [...state.players[pid].frontSlots, ...state.players[pid].backSlots].find(
        (b) =>
          b !== null &&
          b.controller === actor &&
          !isBoardCardInactive(b) &&
          getEffectiveHooksForInstance(b).some((h) => h.blocksOwnNaturalAttacks)
      );
      if (ownBlocker) {
        return {
          legal: false,
          reason: `${ownBlocker.card.name} prevents your cards from declaring natural attacks.`,
        };
      }
    }
  }

  if (state.mode === 'MATCH') {
    if (!fromEffect && state.phase !== 'C') {
      return {
        legal: false,
        reason: `Battles can only be initiated during Combat phase (current: ${PHASE_LABELS[state.phase]}).`,
      };
    }
    if (!fromEffect && actor !== state.activePlayer) {
      return { legal: false, reason: 'Only the Active Player can initiate battles during Combat.' };
    }
    if (state.players[actor].kingdomSkippedBattleAndDraw) {
      return {
        legal: false,
        reason: 'Blocked by Kingdom L2 S (Use): cannot start battles this turn.',
      };
    }
    if (!fromEffect && state.replyChain.items.some((item) => item.kind === 'DECLARE_ATTACK')) {
      return {
        legal: false,
        reason: 'Only one battle may occur at a time (resolve current battle first).',
      };
    }
  }

  const foundAttacker = findBoardInstance(state, attackerInstanceId);
  if (!foundAttacker) {
    return { legal: false, reason: 'Attacker card is no longer on the board.' };
  }
  if (foundAttacker.instance.controller !== actor) {
    return { legal: false, reason: 'You can only declare attacks with your own cards.' };
  }
  const attackerEffectiveHooks = getEffectiveHooksForInstance(foundAttacker.instance);
  if (!fromEffect && attackerEffectiveHooks.some((h) => h.cannotAttackNaturally)) {
    return {
      legal: false,
      reason: `${foundAttacker.instance.card.name} cannot attack naturally.`,
    };
  }
  if (foundAttacker.row !== 'front') {
    const chroniteL2PastAttack = hasFactionAccess(
      state.players[actor],
      'Chronites',
      2,
      'CHRONITES_C_PAST_ATTACK',
      state
    );
    if (!chroniteL2PastAttack) {
      return {
        legal: false,
        reason: 'Only Front cards can initiate normal battles (Chronites L2+ can attack from Past).',
      };
    }
    if ((state.players[actor].optUsed['CHRONITES_L2_PAST_ATTACK'] ?? 0) >= 1) {
      return {
        legal: false,
        reason: 'Chronites L2 C (Use) Past attack is Once Per Turn (OPT).',
      };
    }
  }
  if (isSlotLocked(state, foundAttacker.playerId, foundAttacker.row, foundAttacker.slotIndex)) {
    return {
      legal: false,
      reason: `${foundAttacker.instance.card.name} is in a Locked slot and cannot attack.`,
    };
  }
  if (isBoardCardInactive(foundAttacker.instance)) {
    return {
      legal: false,
      reason: `${foundAttacker.instance.card.name} is Inactive and cannot attack.`,
    };
  }
  const attackerShelter = getShelterProvider(state, foundAttacker.playerId, attackerInstanceId);
  if (attackerShelter && getEffectiveHooksForInstance(attackerShelter).some((h) => h.shelteredCannotAttack)) {
    return {
      legal: false,
      reason: `${foundAttacker.instance.card.name} is Sheltered by ${attackerShelter.card.name} and cannot initiate battle.`,
    };
  }
  const attackerEffAtk = getEffectiveBoardAtk(state, actor, foundAttacker.instance);
  if (attackerEffAtk === null) {
    return {
      legal: false,
      reason: `${foundAttacker.instance.card.name} has no ATK stat (-) and cannot initiate battle.`,
    };
  }
  if (!fromEffect && foundAttacker.instance.exhausted) {
    return { legal: false, reason: `${foundAttacker.instance.card.name} is exhausted.` };
  }
  if (foundAttacker.instance.customFlags?.lockedAttackThisTurn) {
    return {
      legal: false,
      reason: `${foundAttacker.instance.card.name} cannot attack the turn it was played.`,
    };
  }

  const arenaL4SelfFront = hasFactionAccess(state.players[actor], 'Arena', 4, undefined, state);
  if (targetPlayer === actor && !arenaL4SelfFront) {
    return {
      legal: false,
      reason: 'You cannot attack your own side (requires Arena L4 hook for self-Front attacks).',
    };
  }

  const defender = state.players[targetPlayer];
  // Ruling #3 & Keyword #36: Inactive Front cards, Back-sheltered Front cards, — HP Front cards, and doesNotBlockFront cards do NOT block Back/Player
  const hasBlockingFront = defender.frontSlots.some((slot) => {
    if (!slot) return false;
    if (isBoardCardInactive(slot)) return false;
    if (getEffectiveBoardHp(slot) === null) return false;
    if (getEffectiveHooksForInstance(slot).some((h) => h.doesNotBlockFront)) return false;
    const shelter = getShelterProvider(state, targetPlayer, slot.instanceId);
    if (shelter && shelter.row === 'back') return false;
    return true;
  });

  if (targetInstanceId === null) {
    if (foundAttacker.row === 'back') {
      return {
        legal: false,
        reason: 'Chronites L2 C (Use) Past attacks can only target opponent cards with HP, not players.',
      };
    }
    if (targetPlayer === actor) {
      return { legal: false, reason: 'You cannot directly attack yourself.' };
    }
    if (attackerEffectiveHooks.some((h) => h.blocksDirectAttackWhileDefenderHasHpCards)) {
      const defenderHasHpCard = [...defender.frontSlots, ...defender.backSlots].some(
        (slot) => slot !== null && getEffectiveBoardHp(slot) !== null
      );
      if (defenderHasHpCard) {
        return {
          legal: false,
          reason: `${foundAttacker.instance.card.name} cannot attack players directly while they have cards with HP on the field.`,
        };
      }
    }
    if (
      state.mode === 'MATCH' &&
      state.turnNumber === 1 &&
      state.activePlayer === state.firstPlayer &&
      actor === state.firstPlayer
    ) {
      return {
        legal: false,
        reason: 'First-turn rule: the player who goes first cannot battle opponent players on Turn 1.',
      };
    }
    if (hasBlockingFront) {
      return {
        legal: false,
        reason: `${defender.name}'s Front row physically protects them from direct attacks.`,
      };
    }
    return { legal: true, reason: null };
  }

  const foundTarget = findBoardInstance(state, targetInstanceId);
  if (!foundTarget || foundTarget.instance.controller !== targetPlayer) {
    return { legal: false, reason: 'Target card is not on the opposing field.' };
  }
  if (foundTarget.instance.controller === actor && (!arenaL4SelfFront || foundTarget.row !== 'front')) {
    return { legal: false, reason: 'You can only attack your own Front cards with Arena L4.' };
  }
  if (foundTarget.instance.instanceId === attackerInstanceId) {
    return { legal: false, reason: 'A card cannot attack itself.' };
  }
  if (foundTarget.instance.card.isMpCard || foundTarget.instance.card.faceState === 'VOID') {
    return {
      legal: false,
      reason: `${foundTarget.instance.card.name} is facedown MP or Void and cannot be joined into battle.`,
    };
  }
  if (getEffectiveHooksForInstance(foundTarget.instance).some((h) => h.cannotBeAttacked)) {
    return {
      legal: false,
      reason: `${foundTarget.instance.card.name} cannot be attacked.`,
    };
  }
  // Kingdom Shelter: sheltered minions cannot be targeted in battle!
  const targetShelter = getShelterProvider(state, foundTarget.playerId, targetInstanceId);
  if (targetShelter) {
    return {
      legal: false,
      reason: `${foundTarget.instance.card.name} is Sheltered by ${targetShelter.card.name} and cannot be targeted in battle.`,
    };
  }

  // Attacker front-bypass hook (e.g. Sapper may attack Buildings in Back directly, or Chronites L2 Past attack "from anywhere")
  const bypassFront =
    foundAttacker.row === 'back' ||
    attackerEffectiveHooks.some(
      (h) =>
        h.canBypassFrontToAttack &&
        h.canBypassFrontToAttack({ self: foundAttacker.instance, target: foundTarget.instance })
    );

  if (foundTarget.row === 'back' && hasBlockingFront && !bypassFront) {
    return {
      legal: false,
      reason: `Front row physically protects Back slot ${foundTarget.slotIndex + 1} (${foundTarget.instance.card.name}).`,
    };
  }

  const targetEffHp = getEffectiveBoardHp(foundTarget.instance);
  const canAttackTargetSpell =
    attackerEffectiveHooks.some((h) => h.canAttackSpells) && instIsSpell(foundTarget.instance);
  if (
    targetEffHp === null &&
    !(arenaL4SelfFront && foundTarget.row === 'front') &&
    !canAttackTargetSpell
  ) {
    return {
      legal: false,
      reason: `${foundTarget.instance.card.name} has no HP stat (-) and cannot be attacked (requires Arena L4 targeting a Front card).`,
    };
  }

  return { legal: true, reason: null };
}

/**
 * Battle Order Step 6 (destroy 0-HP battle participants → battle ends) and
 * Step 7 (post-battle effects after surviving participants return from battle).
 * Runs synchronously when Step 5 finishes without prompts, or resumes automatically
 * via `resolutionQueue` right after a Step 5 / Step 6 prompt resolves.
 */
export function resolveFinalizeBattleItem(
  state: MatchState,
  item: FinalizeBattleStackItem
): MatchState {
  if (state.stage === 'GAME_OVER') return state;
  const api = getEngineOpsApi();
  let next = state;

  if (item.stage === 'STEP6_DESTROY') {
    // Step 6a: Destroy target if it is still on board at <= 0 HP
    if (!item.targetCheckedStep6) {
      const tFound = findBoardInstance(next, item.targetInstanceId);
      if (tFound) {
        const tHp = getEffectiveBoardHp(tFound.instance);
        if (tHp !== null && tHp <= 0) {
          const tOwner =
            tFound.instance.owner ?? tFound.instance.card.originalOwner ?? tFound.instance.controller;
          const expectedRet = revertCardToOriginalFace(tFound.instance.card);
          const beforeMatchCount = next.players[tOwner].discard.filter(
            (c) => c.id === expectedRet.id
          ).length;
          next = destroyBoardCard(
            next,
            tFound.playerId,
            tFound.row,
            tFound.slotIndex,
            item.actor,
            'Step 6: 0 HP in battle',
            { destroyerInstanceId: item.attackerInstanceId }
          );
          if (item.returnDestroyedToHand && !findBoardInstance(next, item.targetInstanceId)) {
            const ownerP = next.players[tOwner];
            const afterMatchCount = ownerP.discard.filter((c) => c.id === expectedRet.id).length;
            if (afterMatchCount > beforeMatchCount) {
              const matchIdx = ownerP.discard.findIndex((c) => c.id === expectedRet.id);
              if (matchIdx !== -1) {
                const picked = ownerP.discard[matchIdx];
                const restDiscard = ownerP.discard.filter((_, i) => i !== matchIdx);
                const retCard = applyLivingOnNonDrawHandEntry(
                  {
                    ...revertCardToOriginalFace(picked),
                    isMpCard: false,
                    originalOwner: tOwner,
                  },
                  ownerP
                );
                next = {
                  ...next,
                  players: {
                    ...next.players,
                    [tOwner]: {
                      ...ownerP,
                      discard: restDiscard,
                      hand: [...ownerP.hand, retCard],
                    },
                  },
                };
                next = pushEvent(
                  next,
                  tOwner,
                  'EFFECT',
                  `${retCard.name} was returned to ${ownerP.name}'s hand instead of Discard.`
                );
              }
            }
          }
          if (next.pendingPrompt) {
            return {
              ...next,
              resolutionQueue: [
                { ...item, targetCheckedStep6: true },
                ...next.resolutionQueue,
              ],
            };
          }
        }
      }
    }

    // Step 6b: Destroy attacker if it is still on board at <= 0 HP
    if (!item.attackerCheckedStep6) {
      const aFound = findBoardInstance(next, item.attackerInstanceId);
      if (aFound) {
        const aHp = getEffectiveBoardHp(aFound.instance);
        if (aHp !== null && aHp <= 0) {
          const aOwner =
            aFound.instance.owner ?? aFound.instance.card.originalOwner ?? aFound.instance.controller;
          const expectedRet = revertCardToOriginalFace(aFound.instance.card);
          const beforeMatchCount = next.players[aOwner].discard.filter(
            (c) => c.id === expectedRet.id
          ).length;
          next = destroyBoardCard(
            next,
            aFound.playerId,
            aFound.row,
            aFound.slotIndex,
            item.targetPlayer,
            'Step 6: 0 HP in battle',
            { destroyerInstanceId: item.targetInstanceId }
          );
          if (item.returnDestroyedToHand && !findBoardInstance(next, item.attackerInstanceId)) {
            const ownerP = next.players[aOwner];
            const afterMatchCount = ownerP.discard.filter((c) => c.id === expectedRet.id).length;
            if (afterMatchCount > beforeMatchCount) {
              const matchIdx = ownerP.discard.findIndex((c) => c.id === expectedRet.id);
              if (matchIdx !== -1) {
                const picked = ownerP.discard[matchIdx];
                const restDiscard = ownerP.discard.filter((_, i) => i !== matchIdx);
                const retCard = applyLivingOnNonDrawHandEntry(
                  {
                    ...revertCardToOriginalFace(picked),
                    isMpCard: false,
                    originalOwner: aOwner,
                  },
                  ownerP
                );
                next = {
                  ...next,
                  players: {
                    ...next.players,
                    [aOwner]: {
                      ...ownerP,
                      discard: restDiscard,
                      hand: [...ownerP.hand, retCard],
                    },
                  },
                };
                next = pushEvent(
                  next,
                  aOwner,
                  'EFFECT',
                  `${retCard.name} was returned to ${ownerP.name}'s hand instead of Discard.`
                );
              }
            }
          }
          if (next.pendingPrompt) {
            return {
              ...next,
              resolutionQueue: [
                {
                  ...item,
                  stage: 'STEP7_POST_BATTLE',
                  targetCheckedStep6: true,
                  attackerCheckedStep6: true,
                },
                ...next.resolutionQueue,
              ],
            };
          }
        }
      }
    }

    // Fall straight into Step 7 once Step 6 finishes without prompts
    return resolveFinalizeBattleItem(next, {
      ...item,
      stage: 'STEP7_POST_BATTLE',
      targetCheckedStep6: true,
      attackerCheckedStep6: true,
    });
  }

  // Step 7: Post-battle hooks after 0-HP destruction has resolved
  const targetStillOnBoard = findBoardInstance(next, item.targetInstanceId);
  const attackerStillOnBoard = findBoardInstance(next, item.attackerInstanceId);
  const targetWasDestroyed = !targetStillOnBoard;
  const attackerWasDestroyed = !attackerStillOnBoard;
  const attackerHooks = getEffectiveHooksForInstance(item.attackerSnapshot);
  const targetHooks = getEffectiveHooksForInstance(item.targetSnapshot);

  if (targetWasDestroyed) {
    const actorP = next.players[item.actor];
    if (!actorP.destroyedInBattleInstanceIdsThisTurn.includes(item.attackerInstanceId)) {
      next = {
        ...next,
        players: {
          ...next.players,
          [item.actor]: {
            ...actorP,
            destroyedInBattleInstanceIdsThisTurn: [
              ...actorP.destroyedInBattleInstanceIdsThisTurn,
              item.attackerInstanceId,
            ],
          },
        },
      };
    }
  }
  if (attackerWasDestroyed) {
    const defP = next.players[item.targetPlayer];
    if (!defP.destroyedInBattleInstanceIdsThisTurn.includes(item.targetInstanceId)) {
      next = {
        ...next,
        players: {
          ...next.players,
          [item.targetPlayer]: {
            ...defP,
            destroyedInBattleInstanceIdsThisTurn: [
              ...defP.destroyedInBattleInstanceIdsThisTurn,
              item.targetInstanceId,
            ],
          },
        },
      };
    }
  }

  if (targetWasDestroyed) {
    for (const h of attackerHooks) {
      if (h.onBattleDestroyedTarget) {
        next = h.onBattleDestroyedTarget({
          state: next,
          self: item.attackerSnapshot,
          attackerOwner: item.actor,
          target: item.targetSnapshot,
          targetOwner: item.targetPlayer,
          api,
        });
      }
    }
  }
  if (attackerWasDestroyed) {
    for (const h of targetHooks) {
      if (h.onBattleDestroyedTarget) {
        next = h.onBattleDestroyedTarget({
          state: next,
          self: item.targetSnapshot,
          attackerOwner: item.targetPlayer,
          target: item.attackerSnapshot,
          targetOwner: item.actor,
          api,
        });
      }
    }
  }

  // Failed-to-destroy battle hook (e.g. Whirling Golem / Knockout Killjoy)
  if (
    !targetWasDestroyed &&
    targetStillOnBoard &&
    (instIsMinion(item.targetSnapshot) || instIsBuilding(item.targetSnapshot) || hasFactionAccess(next.players[item.actor], 'Arena', 4, undefined, next))
  ) {
    const latestAttacker = findBoardInstance(next, item.attackerInstanceId);
    if (latestAttacker) {
      for (const h of attackerHooks) {
        if (h.onBattleFailedToDestroyTarget) {
          next = h.onBattleFailedToDestroyTarget({
            state: next,
            self: latestAttacker.instance,
            attackerOwner: item.actor,
            target: targetStillOnBoard.instance,
            targetOwner: item.targetPlayer,
            api,
          });
        }
      }
    }
  }
  if (
    !attackerWasDestroyed &&
    attackerStillOnBoard &&
    (instIsMinion(item.attackerSnapshot) || instIsBuilding(item.attackerSnapshot))
  ) {
    const latestDef = findBoardInstance(next, item.targetInstanceId);
    if (latestDef) {
      for (const h of targetHooks) {
        if (h.onBattleFailedToDestroyTarget) {
          next = h.onBattleFailedToDestroyTarget({
            state: next,
            self: latestDef.instance,
            attackerOwner: item.targetPlayer,
            target: attackerStillOnBoard.instance,
            targetOwner: item.actor,
            api,
          });
        }
      }
    }
  }

  // Deathtouch until EOT (e.g. Sapper demolition charge): destroy battle opponent and destroy self
  // Applies whether the armed card was attacking OR defending in this battle (even if it hit 0 HP in Step 6).
  if (item.deathtouchUntilEot) {
    const tgtAfter = findBoardInstance(next, item.targetInstanceId);
    if (tgtAfter) {
      next = destroyBoardCard(
        next,
        tgtAfter.playerId,
        tgtAfter.row,
        tgtAfter.slotIndex,
        item.actor,
        `${item.attackerName} demolition charge`,
        { destroyerInstanceId: item.attackerInstanceId, fromCardOrFactionEffect: true }
      );
    }
    const selfAfter = findBoardInstance(next, item.attackerInstanceId);
    if (selfAfter) {
      next = destroyBoardCard(
        next,
        selfAfter.playerId,
        selfAfter.row,
        selfAfter.slotIndex,
        'SYSTEM',
        `${item.attackerName} self-demolition`,
        { fromCardOrFactionEffect: true }
      );
    }
  }

  if (item.targetDeathtouchUntilEot) {
    const atkAfter = findBoardInstance(next, item.attackerInstanceId);
    if (atkAfter) {
      next = destroyBoardCard(
        next,
        atkAfter.playerId,
        atkAfter.row,
        atkAfter.slotIndex,
        item.targetPlayer,
        `${item.targetName} demolition charge`,
        { destroyerInstanceId: item.targetInstanceId, fromCardOrFactionEffect: true }
      );
    }
    const selfAfter = findBoardInstance(next, item.targetInstanceId);
    if (selfAfter) {
      next = destroyBoardCard(
        next,
        selfAfter.playerId,
        selfAfter.row,
        selfAfter.slotIndex,
        'SYSTEM',
        `${item.targetName} self-demolition`,
        { fromCardOrFactionEffect: true }
      );
    }
  }

  // Clear battle-scoped ATK modifiers (e.g. Confident Combatant +2 ATK or temporary 1 ATK on no-ATK duelers)
  next = clearBattleScopedModifiers(next, [item.attackerInstanceId, item.targetInstanceId]);

  return next;
}

function clearBattleScopedModifiers(
  state: MatchState,
  instanceIds: Array<string | null | undefined>
): MatchState {
  let next = state;
  for (const bid of instanceIds) {
    if (!bid) continue;
    const f = findBoardInstance(next, bid);
    if (!f) continue;
    const hasTempDelta = (f.instance.customCounters?.tempAtkDeltaUntilBattleEnd ?? 0) !== 0;
    const hasTempNullAtk = Boolean(f.instance.customFlags?.tempNullAtkGrantedForBattle);
    if (!hasTempDelta && !hasTempNullAtk) continue;
    next = updateBoardInstance(next, bid, (inst) => {
      const nextCounters = { ...inst.customCounters };
      if (hasTempDelta) {
        delete nextCounters.tempAtkDeltaUntilBattleEnd;
      }
      const nextFlags = { ...inst.customFlags };
      if (hasTempNullAtk) {
        delete nextFlags.tempNullAtkGrantedForBattle;
      }
      return {
        ...inst,
        currentAtk: hasTempNullAtk ? null : inst.currentAtk,
        customCounters: nextCounters,
        customFlags: nextFlags,
      };
    });
  }
  return next;
}

export function resolveAttackStackItem(state: MatchState, item: AttackStackItem): MatchState {
  // Battle Order Step 3: Premature battle end check before Step 4 begins
  const foundAttacker = findBoardInstance(state, item.attackerInstanceId);
  if (!foundAttacker) {
    const cleaned = clearBattleScopedModifiers(state, [item.attackerInstanceId, item.targetInstanceId]);
    return pushEvent(
      cleaned,
      item.actor,
      'COMBAT',
      `[Step 3] Battle ended prematurely: attacker ${item.attackerName} left the board.`
    );
  }

  const attackerInst = foundAttacker.instance;
  if (isBoardCardInactive(attackerInst)) {
    const cleaned = clearBattleScopedModifiers(state, [item.attackerInstanceId, item.targetInstanceId]);
    return pushEvent(
      cleaned,
      item.actor,
      'COMBAT',
      `[Step 3] Battle ended prematurely: attacker ${item.attackerName} became Inactive.`
    );
  }
  const attackerEffHp = getEffectiveBoardHp(attackerInst);
  if (attackerEffHp !== null && attackerEffHp <= 0) {
    const cleaned = clearBattleScopedModifiers(state, [item.attackerInstanceId, item.targetInstanceId]);
    return pushEvent(
      cleaned,
      item.actor,
      'COMBAT',
      `[Step 3] Battle ended prematurely: attacker ${item.attackerName} reached 0 HP.`
    );
  }

  const api = getEngineOpsApi();
  const attackerHooksList = getEffectiveHooksForInstance(attackerInst);

  let next = state;

  // Optional post-Reply, pre-Battle attacker hook (e.g. Tag Partner C Auto -> Use swap)
  if (!item.tagSwapResolved) {
    for (const h of attackerHooksList) {
      if (h.onAfterAttackReply) {
        const latestAtk = findBoardInstance(next, item.attackerInstanceId)?.instance ?? attackerInst;
        const res = h.onAfterAttackReply({
          state: next,
          self: latestAtk,
          owner: item.actor,
          attackItem: item,
          api,
        });
        next = res.state;
        if (res.paused) {
          return next;
        }
      }
    }
  }

  // Direct Player Battle
  if (item.targetInstanceId === null) {
    for (const h of attackerHooksList) {
      if (h.onDirectAttackBegins) {
        const curAttacker = findBoardInstance(next, item.attackerInstanceId)?.instance ?? attackerInst;
        next = h.onDirectAttackBegins({
          state: next,
          self: curAttacker,
          owner: item.actor,
          attacker: curAttacker,
          attackerOwner: item.actor,
          api,
        });
      }
    }
    const postBeginsFound = findBoardInstance(next, item.attackerInstanceId);
    if (!postBeginsFound) {
      return pushEvent(
        next,
        item.actor,
        'COMBAT',
        `[Step 3] Battle ended prematurely: attacker ${item.attackerName} left the board.`
      );
    }
    const curAttacker = postBeginsFound.instance;
    const curAtkHooks = getEffectiveHooksForInstance(curAttacker);
    const battleView: MatchState = { ...next, inActiveBattle: true };
    const curBaseAtk = getEffectiveBoardAtk(battleView, curAttacker.controller, curAttacker) ?? 0;
    const targetP = next.players[item.targetPlayer];
    const syntheticPlayerTarget = makeBoardInstance(
      `__player_target_${item.targetPlayer}`,
      {
        num: '',
        id: '__PLAYER__',
        linkedCardId: null,
        layout: 'Other',
        name: targetP.name,
        faction: 'None' as never,
        region: 'None',
        type: 'Player',
        loyaltyLevel: null,
        cost: '0',
        atk: null,
        hp: targetP.life,
        spd: null,
        dur: null,
        effects: '',
        source: 'seed',
      },
      item.targetPlayer,
      'front',
      -1,
      false
    );
    let bonus = 0;
    for (const h of curAtkHooks) {
      if (h.getAttackDamageBonus) {
        bonus += h.getAttackDamageBonus({ self: curAttacker, target: null });
      }
      if (h.getDynamicAttackDamageBonus) {
        bonus += h.getDynamicAttackDamageBonus({
          state: next,
          self: curAttacker,
          owner: curAttacker.controller,
          target: syntheticPlayerTarget,
          targetOwner: item.targetPlayer,
        });
      }
    }
    const totalAtk = curBaseAtk + bonus;
    next = pushEvent(
      next,
      item.actor,
      'COMBAT',
      `[Step 4] Battle begins: ${curAttacker.card.name} (${totalAtk} ATK) attacks ${targetP.name} (${targetP.life} HP) directly.`
    );
    const playerDmg = applyDamageToPlayer(
      next,
      item.targetPlayer,
      totalAtk,
      curAttacker.card.name,
      item.actor,
      { isBattleDamage: true }
    );
    next = playerDmg.state;
    if (playerDmg.dealt > 0) {
      for (const h of curAtkHooks) {
        if (h.onBattleDamageToPlayer) {
          next = h.onBattleDamageToPlayer({
            state: next,
            self: curAttacker,
            attackerOwner: item.actor,
            targetPlayer: item.targetPlayer,
            dealt: playerDmg.dealt,
            api,
          });
        }
        if (h.onBattleDamageDealt) {
          next = h.onBattleDamageDealt({
            state: next,
            self: curAttacker,
            attackerOwner: item.actor,
            target: curAttacker,
            targetOwner: item.targetPlayer,
            dealt: playerDmg.dealt,
            api,
          });
        }
      }
    }
    next = clearBattleScopedModifiers(next, [item.attackerInstanceId, item.targetInstanceId]);
    return next;
  }

  // Card-vs-Card Battle — Step 3 target check
  const foundTarget = findBoardInstance(next, item.targetInstanceId);
  if (!foundTarget) {
    next = clearBattleScopedModifiers(next, [item.attackerInstanceId, item.targetInstanceId]);
    return pushEvent(
      next,
      item.actor,
      'COMBAT',
      `[Step 3] Battle ended prematurely: target ${item.targetName} left the board (attacker stays exhausted).`
    );
  }

  const targetInst = foundTarget.instance;
  const targetEffHp = getEffectiveBoardHp(targetInst);
  if (targetEffHp !== null && targetEffHp <= 0) {
    next = clearBattleScopedModifiers(next, [item.attackerInstanceId, item.targetInstanceId]);
    return pushEvent(
      next,
      item.actor,
      'COMBAT',
      `[Step 3] Battle ended prematurely: target ${item.targetName} reached 0 HP (attacker stays exhausted).`
    );
  }

  // onBeforeJoinBattle hooks (sorted per GA #15 and including active attachments)
  const doneWatcherIds = new Set(item.completedJoinBattleWatcherIds ?? []);
  const watcherIds = collectSortedActiveBoardInstances(next).map((b) => b.instanceId);
  for (const wId of watcherIds) {
    if (doneWatcherIds.has(wId)) continue;
    const fresh = findBoardInstance(next, wId);
    const curAttacker = findBoardInstance(next, attackerInst.instanceId)?.instance;
    const curTarget = findBoardInstance(next, targetInst.instanceId)?.instance;
    if (!fresh || !curAttacker || !curTarget) {
      doneWatcherIds.add(wId);
      continue;
    }
    for (const h of getEffectiveHooksForInstance(fresh.instance)) {
      if (h.onBeforeJoinBattle) {
        next = h.onBeforeJoinBattle({
          state: next,
          self: fresh.instance,
          owner: fresh.instance.controller,
          attacker: curAttacker,
          attackerOwner: item.actor,
          target: curTarget,
          targetOwner: curTarget.controller,
          api,
        });
        if (next.pendingPrompt) {
          doneWatcherIds.add(wId);
          return {
            ...next,
            resolutionQueue: [
              { ...item, completedJoinBattleWatcherIds: Array.from(doneWatcherIds) },
              ...next.resolutionQueue,
            ],
          };
        }
      }
    }
    doneWatcherIds.add(wId);
  }

  const postJoinAttackerFound = findBoardInstance(next, item.attackerInstanceId);
  const postJoinAttackerHp = postJoinAttackerFound
    ? getEffectiveBoardHp(postJoinAttackerFound.instance)
    : null;
  if (
    !postJoinAttackerFound ||
    isBoardCardInactive(postJoinAttackerFound.instance) ||
    (postJoinAttackerHp !== null && postJoinAttackerHp <= 0)
  ) {
    next = clearBattleScopedModifiers(next, [item.attackerInstanceId, item.targetInstanceId]);
    return pushEvent(
      next,
      item.actor,
      'COMBAT',
      `[Step 3] Battle ended prematurely: attacker ${item.attackerName} left the board, became Inactive, or reached 0 HP before joining battle.`
    );
  }
  const postJoinTargetFound = findBoardInstance(next, item.targetInstanceId);
  const postJoinTargetHp = postJoinTargetFound
    ? getEffectiveBoardHp(postJoinTargetFound.instance)
    : null;
  if (!postJoinTargetFound || (postJoinTargetHp !== null && postJoinTargetHp <= 0)) {
    next = clearBattleScopedModifiers(next, [item.attackerInstanceId, item.targetInstanceId]);
    return pushEvent(
      next,
      item.actor,
      'COMBAT',
      `[Step 3] Battle ended prematurely: target ${item.targetName} left the board or reached 0 HP before joining battle.`
    );
  }

  // Pre-battle attacker hook (e.g. Cheap Shotter sets target HP to 1 until end of Combat)
  for (const h of getEffectiveHooksForInstance(postJoinAttackerFound.instance)) {
    if (h.onAttackBegins) {
      const curAtk = findBoardInstance(next, item.attackerInstanceId)?.instance;
      const curTgt = findBoardInstance(next, item.targetInstanceId)?.instance;
      if (!curAtk || !curTgt) break;
      next = h.onAttackBegins({
        state: next,
        self: curAtk,
        attackerOwner: item.actor,
        target: curTgt,
        targetOwner: curTgt.controller,
        api,
      });
    }
  }

  const latestAttackerFound = findBoardInstance(next, item.attackerInstanceId);
  const latestTargetFound = findBoardInstance(next, item.targetInstanceId);
  if (!latestAttackerFound || !latestTargetFound) {
    return pushEvent(
      next,
      item.actor,
      'COMBAT',
      `[Step 3] Battle ended prematurely: participant left the board before battle damage.`
    );
  }

  const latestAttacker = latestAttackerFound.instance;
  const latestAttackerHooks = getEffectiveHooksForInstance(latestAttacker);
  const latestAttackerHp = getEffectiveBoardHp(latestAttacker);
  const battleView: MatchState = { ...next, inActiveBattle: true };
  const latestBaseAttackerAtk =
    getEffectiveBoardAtk(battleView, latestAttacker.controller, latestAttacker) ?? 0;

  const latestTarget = latestTargetFound.instance;
  const latestTargetHooks = getEffectiveHooksForInstance(latestTarget);
  const latestTargetHp = getEffectiveBoardHp(latestTarget);
  const targetController = latestTarget.controller;

  let staticBonus = 0;
  let dynamicBonus = 0;
  for (const h of latestAttackerHooks) {
    if (h.getAttackDamageBonus) {
      staticBonus += h.getAttackDamageBonus({ self: latestAttacker, target: latestTarget });
    }
    if (h.getDynamicAttackDamageBonus) {
      dynamicBonus += h.getDynamicAttackDamageBonus({
        state: next,
        self: latestAttacker,
        owner: latestAttacker.controller,
        target: latestTarget,
        targetOwner: targetController,
      });
    }
  }
  const attackerAtk = latestBaseAttackerAtk + staticBonus + dynamicBonus;
  const targetCounterAtk = getEffectiveBoardAtk(battleView, targetController, latestTarget) ?? 0;

  // Battle Order Step 4: Battle starts after all Replies resolve
  next = pushEvent(
    next,
    item.actor,
    'COMBAT',
    `[Step 4] Battle begins: ${latestAttacker.card.name} (${attackerAtk} ATK / ${latestAttackerHp ?? '—'} HP) vs ${latestTarget.card.name} (${targetCounterAtk} ATK / ${latestTargetHp ?? '—'} HP).`
  );

  // Battle Order Step 5: Simultaneous ATK battle damage (0-HP destruction deferred to Step 6!)
  const allowArenaFrontNoHp =
    hasFactionAccess(next.players[item.actor], 'Arena', 4, undefined, next) &&
    latestTargetFound.row === 'front';
  const allowSpellAttackHp =
    latestAttackerHooks.some((h) => h.canAttackSpells) && instIsSpell(latestTarget);
  const dmgToTarget = applyDamageToBoardCard(
    next,
    latestTarget.instanceId,
    attackerAtk,
    latestAttacker.card.name,
    item.actor,
    {
      isFrontSource: latestAttackerFound.row === 'front',
      isBackSource: latestAttackerFound.row === 'back',
      isBattleDamage: true,
      deferZeroHpDestroy: true,
      allowTemporaryArenaHp: allowArenaFrontNoHp || allowSpellAttackHp,
      sourceInstanceId: latestAttacker.instanceId,
    }
  );
  next = dmgToTarget.state;

  let dmgToAttackerDealt = 0;
  if (targetCounterAtk > 0 && findBoardInstance(next, latestAttacker.instanceId)) {
    const counterRes = applyDamageToBoardCard(
      next,
      latestAttacker.instanceId,
      targetCounterAtk,
      latestTarget.card.name,
      targetController,
      {
        isFrontSource: latestTargetFound.row === 'front',
        isBackSource: latestTargetFound.row === 'back',
        isBattleDamage: true,
        deferZeroHpDestroy: true,
        sourceInstanceId: latestTarget.instanceId,
      }
    );
    next = counterRes.state;
    dmgToAttackerDealt = counterRes.dealt;
  }

  // Battle Order Step 5 Triggers (run BEFORE Step 6 sends 0-HP cards to Discard!):
  // 1) Battle damage triggers (e.g. Mana Leech — triggers before defeated target hits Discard)
  if (dmgToTarget.dealt > 0) {
    for (const h of latestAttackerHooks) {
      if (h.onBattleDamageDealt) {
        next = h.onBattleDamageDealt({
          state: next,
          self: latestAttacker,
          attackerOwner: item.actor,
          target: latestTarget,
          targetOwner: targetController,
          dealt: dmgToTarget.dealt,
          api,
        });
      }
    }
  }
  if (dmgToAttackerDealt > 0) {
    for (const h of latestTargetHooks) {
      if (h.onBattleDamageDealt) {
        next = h.onBattleDamageDealt({
          state: next,
          self: latestTarget,
          attackerOwner: targetController,
          target: latestAttacker,
          targetOwner: item.actor,
          dealt: dmgToAttackerDealt,
          api,
        });
      }
    }
  }

  // 2) Defended-battle & battle-effect triggers (Castle/Stone Wall/Palisade retaliation, Inhibitor, Mage)
  for (const h of latestTargetHooks) {
    if (h.onDefendedBattle) {
      next = h.onDefendedBattle({
        state: next,
        self: latestTarget,
        defenderOwner: targetController,
        attacker: latestAttacker,
        attackerOwner: item.actor,
        api,
      });
    }
  }

  for (const h of latestAttackerHooks) {
    if (h.onBattleComplete) {
      next = h.onBattleComplete({
        state: next,
        self: latestAttacker,
        selfOwner: item.actor,
        opponent: latestTarget,
        opponentOwner: targetController,
        isAttacker: true,
        api,
      });
    }
  }

  for (const h of latestTargetHooks) {
    if (h.onBattleComplete) {
      next = h.onBattleComplete({
        state: next,
        self: latestTarget,
        selfOwner: targetController,
        opponent: latestAttacker,
        opponentOwner: item.actor,
        isAttacker: false,
        api,
      });
    }
  }

  const finalAttackerSnap = findBoardInstance(next, latestAttacker.instanceId)?.instance ?? latestAttacker;
  const finalTargetSnap = findBoardInstance(next, latestTarget.instanceId)?.instance ?? latestTarget;

  // Queue or immediately execute Battle Order Step 6 (0-HP destruction) & Step 7 (post-battle hooks)
  const finalizeItem: FinalizeBattleStackItem = {
    kind: 'FINALIZE_BATTLE',
    id: `finalize-${item.id}`,
    actor: item.actor,
    stage: 'STEP6_DESTROY',
    attackerInstanceId: finalAttackerSnap.instanceId,
    attackerName: finalAttackerSnap.card.name,
    attackerSnapshot: finalAttackerSnap,
    targetInstanceId: finalTargetSnap.instanceId,
    targetPlayer: targetController,
    targetName: finalTargetSnap.card.name,
    targetSnapshot: finalTargetSnap,
    deathtouchUntilEot: finalAttackerSnap.deathtouchUntilEot,
    targetDeathtouchUntilEot: finalTargetSnap.deathtouchUntilEot,
    returnDestroyedToHand: item.returnDestroyedToHand,
  };

  if (next.pendingPrompt) {
    return {
      ...next,
      resolutionQueue: [finalizeItem, ...next.resolutionQueue],
    };
  }

  return resolveFinalizeBattleItem(next, finalizeItem);
}
