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
import type {
  AttackLegalityResult,
  AttackStackItem,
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
      (state.players[actor].loyalty.Chronites ?? 0) >= 2 &&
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
      reason: `${foundAttacker.instance.card.name} is Inactive (0 attached MP) and cannot attack.`,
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

  const arenaL4SelfFront = (state.players[actor].loyalty.Arena ?? 0) >= 4;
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

export function resolveAttackStackItem(state: MatchState, item: AttackStackItem): MatchState {
  const foundAttacker = findBoardInstance(state, item.attackerInstanceId);
  if (!foundAttacker) {
    return pushEvent(
      state,
      item.actor,
      'COMBAT',
      `Battle ended prematurely: attacker ${item.attackerName} left the board.`
    );
  }

  const attackerInst = foundAttacker.instance;
  const attackerEffHp = getEffectiveBoardHp(attackerInst);
  if (attackerEffHp !== null && attackerEffHp <= 0) {
    return pushEvent(
      state,
      item.actor,
      'COMBAT',
      `Battle ended prematurely: attacker ${item.attackerName} reached 0 HP.`
    );
  }

  const api = getEngineOpsApi();
  const attackerHooks = getCardHooks(attackerInst.card);
  const baseAttackerAtk = getEffectiveBoardAtk(state, foundAttacker.playerId, attackerInst) ?? 0;

  let next = state;

  if (item.targetInstanceId === null) {
    const bonus = attackerHooks?.getAttackDamageBonus
      ? attackerHooks.getAttackDamageBonus({ self: attackerInst, target: null })
      : 0;
    const playerDmg = applyDamageToPlayer(
      next,
      item.targetPlayer,
      baseAttackerAtk + bonus,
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

  const foundTarget = findBoardInstance(next, item.targetInstanceId);
  if (!foundTarget) {
    return pushEvent(
      next,
      item.actor,
      'COMBAT',
      `Battle ended prematurely: target ${item.targetName} left the board (attacker stays exhausted).`
    );
  }

  const targetInst = foundTarget.instance;
  const targetHooks = getCardHooks(targetInst.card);
  const bonus = attackerHooks?.getAttackDamageBonus
    ? attackerHooks.getAttackDamageBonus({ self: attackerInst, target: targetInst })
    : 0;
  const attackerAtk = baseAttackerAtk + bonus;

  const targetCounterAtk = getEffectiveBoardAtk(next, foundTarget.playerId, targetInst) ?? 0;

  // Apply simultaneous battle damage through centralized pipeline
  const allowArenaFrontNoHp =
    (next.players[item.actor].loyalty.Arena ?? 0) >= 4 && foundTarget.row === 'front';
  const dmgToTarget = applyDamageToBoardCard(
    next,
    targetInst.instanceId,
    attackerAtk,
    attackerInst.card.name,
    item.actor,
    {
      isFrontSource: foundAttacker.row === 'front',
      isBattleDamage: true,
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
        sourceInstanceId: targetInst.instanceId,
      }
    ).state;
  }

  // Post-battle card hooks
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

  if (attackerHooks?.onBattleDestroyedTarget && dmgToTarget.destroyed) {
    next = attackerHooks.onBattleDestroyedTarget({
      state: next,
      self: attackerInst,
      attackerOwner: item.actor,
      target: targetInst,
      targetOwner: foundTarget.playerId,
      api,
    });
  }

  // Failed-to-destroy battle hook (e.g. Whirling Golem C Auto: Drain all attached cards for X*2 DMG)
  if (
    attackerHooks?.onBattleFailedToDestroyTarget &&
    !dmgToTarget.destroyed &&
    findBoardInstance(next, targetInst.instanceId) &&
    (targetInst.card.type.toLowerCase().includes('minion') ||
      targetInst.card.type.toLowerCase().includes('building'))
  ) {
    const latestAttacker = findBoardInstance(next, attackerInst.instanceId);
    if (latestAttacker) {
      next = attackerHooks.onBattleFailedToDestroyTarget({
        state: next,
        self: latestAttacker.instance,
        attackerOwner: item.actor,
        target: findBoardInstance(next, targetInst.instanceId)!.instance,
        targetOwner: foundTarget.playerId,
        api,
      });
    }
  }

  // Deathtouch until EOT (e.g. Sapper demolition charge): destroy battle opponent and destroy self
  if (attackerInst.deathtouchUntilEot) {
    const tgtAfter = findBoardInstance(next, targetInst.instanceId);
    if (tgtAfter) {
      next = destroyBoardCard(
        next,
        tgtAfter.playerId,
        tgtAfter.row,
        tgtAfter.slotIndex,
        item.actor,
        `${attackerInst.card.name} demolition charge`
      );
    }
    const selfAfter = findBoardInstance(next, attackerInst.instanceId);
    if (selfAfter) {
      next = destroyBoardCard(
        next,
        selfAfter.playerId,
        selfAfter.row,
        selfAfter.slotIndex,
        'SYSTEM',
        `${attackerInst.card.name} self-demolition`
      );
    }
  }

  return next;
}
