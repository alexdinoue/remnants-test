import {
  PHASE_LABELS,
  findBoardInstance,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  getShelterProvider,
  isBoardCardInactive,
  isSlotLocked,
  pushEvent,
} from './board';
import { getCardHooks } from './cards';
import {
  applyDamageToBoardCard,
  applyDamageToPlayer,
  destroyBoardCard,
  getEngineOpsApi,
} from './damage';
import { hasFactionAccess } from './factionAccess';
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
  targetInstanceId: string | null
): AttackLegalityResult {
  if (state.stage !== 'ACTIVE') {
    return { legal: false, reason: 'Battles can only be initiated during an active match.' };
  }
  if (state.pendingPrompt) {
    return { legal: false, reason: 'Resolve the pending prompt before initiating a battle.' };
  }

  // Check global battle-blocking auras (e.g. Halftime Show)
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const blocker = [...state.players[pid].frontSlots, ...state.players[pid].backSlots].find(
      (b) => b !== null && !isBoardCardInactive(b) && Boolean(getCardHooks(b.card)?.blocksAllBattles)
    );
    if (blocker) {
      return {
        legal: false,
        reason: `${blocker.card.name} prevents all battles while active.`,
      };
    }
  }

  if (state.mode === 'MATCH') {
    if (state.phase !== 'C') {
      return {
        legal: false,
        reason: `Battles can only be initiated during Combat phase (current: ${PHASE_LABELS[state.phase]}).`,
      };
    }
    if (actor !== state.activePlayer) {
      return { legal: false, reason: 'Only the Active Player can initiate battles during Combat.' };
    }
    if (state.players[actor].kingdomSkippedBattleAndDraw) {
      return {
        legal: false,
        reason: 'Blocked by Kingdom L2 S (Use): cannot start battles this turn.',
      };
    }
    if (state.replyChain.items.some((item) => item.kind === 'DECLARE_ATTACK')) {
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
  if (foundAttacker.playerId !== actor) {
    return { legal: false, reason: 'You can only declare attacks with your own cards.' };
  }
  if (foundAttacker.row !== 'front') {
    const chroniteL2PastAttack =
      hasFactionAccess(state.players[actor], 'Chronites', 2) &&
      foundAttacker.instance.card.faction === 'Chronites';
    if (!chroniteL2PastAttack) {
      return {
        legal: false,
        reason: 'Only Front cards can initiate normal battles (Chronites L2+ can attack from Past).',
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
  const attackerShelter = getShelterProvider(state, actor, attackerInstanceId);
  if (attackerShelter && getCardHooks(attackerShelter.card)?.shelteredCannotAttack) {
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
  if (foundAttacker.instance.exhausted) {
    return { legal: false, reason: `${foundAttacker.instance.card.name} is exhausted.` };
  }
  if (foundAttacker.instance.customFlags?.lockedAttackThisTurn) {
    return {
      legal: false,
      reason: `${foundAttacker.instance.card.name} cannot attack the turn it was played.`,
    };
  }

  const arenaL4SelfFront = hasFactionAccess(state.players[actor], 'Arena', 4);
  if (targetPlayer === actor && !arenaL4SelfFront) {
    return {
      legal: false,
      reason: 'You cannot attack your own side (requires Arena L4 hook for self-Front attacks).',
    };
  }

  const defender = state.players[targetPlayer];
  // Ruling #3 & Keyword #36: Inactive Front cards, Back-sheltered Front cards, and doesNotBlockFront cards do NOT block Back/Player
  const hasBlockingFront = defender.frontSlots.some((slot) => {
    if (!slot) return false;
    if (isBoardCardInactive(slot)) return false;
    if (getCardHooks(slot.card)?.doesNotBlockFront) return false;
    const shelter = getShelterProvider(state, targetPlayer, slot.instanceId);
    if (shelter && shelter.row === 'back') return false;
    return true;
  });

  if (targetInstanceId === null) {
    if (targetPlayer === actor) {
      return { legal: false, reason: 'You cannot directly attack yourself.' };
    }
    if (
      getCardHooks(foundAttacker.instance.card)?.blocksDirectAttackWhileDefenderHasHpCards
    ) {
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
    if (state.mode === 'MATCH' && state.turnNumber === 1 && actor === state.firstPlayer) {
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
  if (!foundTarget || foundTarget.playerId !== targetPlayer) {
    return { legal: false, reason: 'Target card is not on the opposing field.' };
  }
  if (foundTarget.instance.instanceId === attackerInstanceId) {
    return { legal: false, reason: 'A card cannot attack itself.' };
  }
  if (isBoardCardInactive(foundTarget.instance)) {
    return {
      legal: false,
      reason: `${foundTarget.instance.card.name} is Inactive and cannot be joined into battle.`,
    };
  }
  // Kingdom Shelter: sheltered minions cannot be targeted in battle!
  const targetShelter = getShelterProvider(state, targetPlayer, targetInstanceId);
  if (targetShelter) {
    return {
      legal: false,
      reason: `${foundTarget.instance.card.name} is Sheltered by ${targetShelter.card.name} and cannot be targeted in battle.`,
    };
  }

  // Attacker front-bypass hook (e.g. Sapper may attack Buildings in Back directly)
  const bypassHook = getCardHooks(foundAttacker.instance.card)?.canBypassFrontToAttack;
  const bypassFront = bypassHook
    ? bypassHook({ self: foundAttacker.instance, target: foundTarget.instance })
    : false;

  if (foundTarget.row === 'back' && hasBlockingFront && !bypassFront) {
    return {
      legal: false,
      reason: `Front row physically protects Back slot ${foundTarget.slotIndex + 1} (${foundTarget.instance.card.name}).`,
    };
  }

  const targetEffHp = getEffectiveBoardHp(foundTarget.instance);
  if (targetEffHp === null && !(arenaL4SelfFront && foundTarget.row === 'front')) {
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
          next = destroyBoardCard(
            next,
            tFound.playerId,
            tFound.row,
            tFound.slotIndex,
            item.actor,
            'Step 6: 0 HP in battle',
            { destroyerInstanceId: item.attackerInstanceId }
          );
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
          next = destroyBoardCard(
            next,
            aFound.playerId,
            aFound.row,
            aFound.slotIndex,
            item.targetPlayer,
            'Step 6: 0 HP in battle',
            { destroyerInstanceId: item.targetInstanceId }
          );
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
  const targetWasDestroyed = !targetStillOnBoard;
  const attackerHooks = getCardHooks(item.attackerSnapshot.card);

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

  if (attackerHooks?.onBattleDestroyedTarget && targetWasDestroyed) {
    next = attackerHooks.onBattleDestroyedTarget({
      state: next,
      self: item.attackerSnapshot,
      attackerOwner: item.actor,
      target: item.targetSnapshot,
      targetOwner: item.targetPlayer,
      api,
    });
  }

  // Failed-to-destroy battle hook (e.g. Whirling Golem C Auto: Drain all attached cards for X*2 DMG)
  if (
    attackerHooks?.onBattleFailedToDestroyTarget &&
    !targetWasDestroyed &&
    targetStillOnBoard &&
    (item.targetSnapshot.card.type.toLowerCase().includes('minion') ||
      item.targetSnapshot.card.type.toLowerCase().includes('building'))
  ) {
    const latestAttacker = findBoardInstance(next, item.attackerInstanceId);
    if (latestAttacker) {
      next = attackerHooks.onBattleFailedToDestroyTarget({
        state: next,
        self: latestAttacker.instance,
        attackerOwner: item.actor,
        target: targetStillOnBoard.instance,
        targetOwner: item.targetPlayer,
        api,
      });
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

  return next;
}

export function resolveAttackStackItem(state: MatchState, item: AttackStackItem): MatchState {
  // Battle Order Step 3: Premature battle end check before Step 4 begins
  const foundAttacker = findBoardInstance(state, item.attackerInstanceId);
  if (!foundAttacker) {
    return pushEvent(
      state,
      item.actor,
      'COMBAT',
      `[Step 3] Battle ended prematurely: attacker ${item.attackerName} left the board.`
    );
  }

  const attackerInst = foundAttacker.instance;
  const attackerEffHp = getEffectiveBoardHp(attackerInst);
  if (attackerEffHp !== null && attackerEffHp <= 0) {
    return pushEvent(
      state,
      item.actor,
      'COMBAT',
      `[Step 3] Battle ended prematurely: attacker ${item.attackerName} reached 0 HP.`
    );
  }

  const api = getEngineOpsApi();
  const attackerHooks = getCardHooks(attackerInst.card);
  const baseAttackerAtk = getEffectiveBoardAtk(state, foundAttacker.playerId, attackerInst) ?? 0;

  let next = state;

  // Direct Player Battle
  if (item.targetInstanceId === null) {
    const bonus = attackerHooks?.getAttackDamageBonus
      ? attackerHooks.getAttackDamageBonus({ self: attackerInst, target: null })
      : 0;
    const totalAtk = baseAttackerAtk + bonus;
    const targetP = next.players[item.targetPlayer];
    next = pushEvent(
      next,
      item.actor,
      'COMBAT',
      `[Step 4] Battle begins: ${attackerInst.card.name} (${totalAtk} ATK) attacks ${targetP.name} (${targetP.life} HP) directly.`
    );
    const playerDmg = applyDamageToPlayer(
      next,
      item.targetPlayer,
      totalAtk,
      attackerInst.card.name,
      item.actor,
      { isBattleDamage: true }
    );
    next = playerDmg.state;
    if (attackerHooks?.onBattleDamageDealt && playerDmg.dealt > 0) {
      next = attackerHooks.onBattleDamageDealt({
        state: next,
        self: attackerInst,
        attackerOwner: item.actor,
        target: attackerInst,
        targetOwner: item.targetPlayer,
        dealt: playerDmg.dealt,
        api,
      });
    }
    return next;
  }

  // Card-vs-Card Battle — Step 3 target check
  const foundTarget = findBoardInstance(next, item.targetInstanceId);
  if (!foundTarget) {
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
    return pushEvent(
      next,
      item.actor,
      'COMBAT',
      `[Step 3] Battle ended prematurely: target ${item.targetName} reached 0 HP (attacker stays exhausted).`
    );
  }

  // Pre-battle attacker hook (e.g. Cheap Shotter sets target HP to 1 until end of Combat)
  if (attackerHooks?.onAttackBegins) {
    next = attackerHooks.onAttackBegins({
      state: next,
      self: attackerInst,
      attackerOwner: item.actor,
      target: targetInst,
      targetOwner: foundTarget.playerId,
      api,
    });
  }

  const latestTarget = findBoardInstance(next, item.targetInstanceId)?.instance ?? targetInst;
  const targetHooks = getCardHooks(latestTarget.card);
  const staticBonus = attackerHooks?.getAttackDamageBonus
    ? attackerHooks.getAttackDamageBonus({ self: attackerInst, target: latestTarget })
    : 0;
  const dynamicBonus = attackerHooks?.getDynamicAttackDamageBonus
    ? attackerHooks.getDynamicAttackDamageBonus({
        state: next,
        self: attackerInst,
        owner: item.actor,
        target: latestTarget,
        targetOwner: foundTarget.playerId,
      })
    : 0;
  const attackerAtk = baseAttackerAtk + staticBonus + dynamicBonus;
  const targetCounterAtk = getEffectiveBoardAtk(next, foundTarget.playerId, latestTarget) ?? 0;

  // Battle Order Step 4: Battle starts after all Replies resolve
  next = pushEvent(
    next,
    item.actor,
    'COMBAT',
    `[Step 4] Battle begins: ${attackerInst.card.name} (${attackerAtk} ATK / ${attackerEffHp ?? '—'} HP) vs ${targetInst.card.name} (${targetCounterAtk} ATK / ${targetEffHp ?? '—'} HP).`
  );

  // Battle Order Step 5: Simultaneous ATK battle damage (0-HP destruction deferred to Step 6!)
  const allowArenaFrontNoHp =
    hasFactionAccess(next.players[item.actor], 'Arena', 4) && foundTarget.row === 'front';
  const dmgToTarget = applyDamageToBoardCard(
    next,
    targetInst.instanceId,
    attackerAtk,
    attackerInst.card.name,
    item.actor,
    {
      isFrontSource: foundAttacker.row === 'front',
      isBattleDamage: true,
      deferZeroHpDestroy: true,
      allowTemporaryArenaHp: allowArenaFrontNoHp,
      sourceInstanceId: attackerInst.instanceId,
    }
  );
  next = dmgToTarget.state;

  if (targetCounterAtk > 0 && findBoardInstance(next, attackerInst.instanceId)) {
    next = applyDamageToBoardCard(
      next,
      attackerInst.instanceId,
      targetCounterAtk,
      targetInst.card.name,
      foundTarget.playerId,
      {
        isFrontSource: foundTarget.row === 'front',
        isBattleDamage: true,
        deferZeroHpDestroy: true,
        sourceInstanceId: targetInst.instanceId,
      }
    ).state;
  }

  // Battle Order Step 5 Triggers (run BEFORE Step 6 sends 0-HP cards to Discard!):
  // 1) Battle damage triggers (e.g. Mana Leech — triggers before defeated target hits Discard)
  if (attackerHooks?.onBattleDamageDealt && dmgToTarget.dealt > 0) {
    next = attackerHooks.onBattleDamageDealt({
      state: next,
      self: attackerInst,
      attackerOwner: item.actor,
      target: targetInst,
      targetOwner: foundTarget.playerId,
      dealt: dmgToTarget.dealt,
      api,
    });
  }

  // 2) Defended-battle & battle-effect triggers (Castle/Stone Wall/Palisade retaliation, Inhibitor, Mage)
  if (targetHooks?.onDefendedBattle) {
    next = targetHooks.onDefendedBattle({
      state: next,
      self: targetInst,
      defenderOwner: foundTarget.playerId,
      attacker: attackerInst,
      attackerOwner: item.actor,
      api,
    });
  }

  if (attackerHooks?.onBattleComplete) {
    next = attackerHooks.onBattleComplete({
      state: next,
      self: attackerInst,
      selfOwner: item.actor,
      opponent: targetInst,
      opponentOwner: foundTarget.playerId,
      isAttacker: true,
      api,
    });
  }

  if (targetHooks?.onBattleComplete) {
    next = targetHooks.onBattleComplete({
      state: next,
      self: targetInst,
      selfOwner: foundTarget.playerId,
      opponent: attackerInst,
      opponentOwner: item.actor,
      isAttacker: false,
      api,
    });
  }

  // Queue or immediately execute Battle Order Step 6 (0-HP destruction) & Step 7 (post-battle hooks)
  const finalizeItem: FinalizeBattleStackItem = {
    kind: 'FINALIZE_BATTLE',
    id: `finalize-${item.id}`,
    actor: item.actor,
    stage: 'STEP6_DESTROY',
    attackerInstanceId: attackerInst.instanceId,
    attackerName: attackerInst.card.name,
    attackerSnapshot: attackerInst,
    targetInstanceId: targetInst.instanceId,
    targetPlayer: foundTarget.playerId,
    targetName: targetInst.card.name,
    targetSnapshot: targetInst,
    deathtouchUntilEot: attackerInst.deathtouchUntilEot,
    targetDeathtouchUntilEot: targetInst.deathtouchUntilEot,
  };

  if (next.pendingPrompt) {
    return {
      ...next,
      resolutionQueue: [finalizeItem, ...next.resolutionQueue],
    };
  }

  return resolveFinalizeBattleItem(next, finalizeItem);
}
