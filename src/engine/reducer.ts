import {
  DEFAULT_SLOTS_PER_ROW,
  createEmptyLoyalty,
  getEffectiveSpd,
  parseKingdomLevelCost,
  validateCardPlay,
  validateLoyalty,
} from './factions';
import type {
  AttackLegalityResult,
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  EngineEvent,
  LoyaltyAllocation,
  MatchAction,
  MatchState,
  PlayerId,
  PlayerResources,
  PlayerState,
  StackItem,
  TurnPhase,
} from './types';

export const PHASE_SEQUENCE: TurnPhase[] = ['S', 'D', 'G', 'C', 'R', 'E'];

export const PHASE_LABELS: Record<TurnPhase, string> = {
  S: 'Start (S)',
  D: 'Draw (D)',
  G: 'Group (G)',
  C: 'Combat (C)',
  R: 'Regroup (R)',
  E: 'End (E)',
};

export const STARTING_PLAYER_LIFE = 20;

function otherPlayer(player: PlayerId): PlayerId {
  return player === 'P1' ? 'P2' : 'P1';
}

function createInitialResources(loyalty: LoyaltyAllocation): PlayerResources {
  return {
    kingdomLv: 1,
    sorcererMp: 0,
    machineMaterial: (loyalty.Machines ?? 0) >= 1 ? 2 : 0,
    machinePower: 0,
    arenaCheers: 0,
    arenaBoos: 0,
    chroniteCn: 0,
  };
}

function createPlayerState(
  id: PlayerId,
  name: string,
  loyalty: LoyaltyAllocation
): PlayerState {
  return {
    id,
    name,
    life: STARTING_PLAYER_LIFE,
    loyalty: { ...loyalty },
    frontSlots: Array.from({ length: DEFAULT_SLOTS_PER_ROW }, () => null),
    backSlots: Array.from({ length: DEFAULT_SLOTS_PER_ROW }, () => null),
    discard: [],
    resources: createInitialResources(loyalty),
    playedMaxKingdomLvThisTurn: 0,
  };
}

function cloneWithoutHistory(state: MatchState): Omit<MatchState, 'history'> {
  const { history: _history, ...rest } = state;
  return structuredClone(rest);
}

function pushEvent(
  state: MatchState,
  actor: PlayerId | 'SYSTEM',
  kind: EngineEvent['kind'],
  message: string
): MatchState {
  const event: EngineEvent = {
    id: state.nextEventSeq,
    turn: state.turnNumber,
    phase: state.phase,
    actor,
    kind,
    message,
  };
  return {
    ...state,
    nextEventSeq: state.nextEventSeq + 1,
    actionLog: [event, ...state.actionLog].slice(0, 120),
  };
}

function snapshotHistory(state: MatchState): Array<Omit<MatchState, 'history'>> {
  return [...state.history, cloneWithoutHistory(state)].slice(-40);
}

export function createInitialMatchState(
  p1Loyalty?: LoyaltyAllocation,
  p2Loyalty?: LoyaltyAllocation
): MatchState {
  const l1: LoyaltyAllocation = p1Loyalty
    ? { ...p1Loyalty }
    : { ...createEmptyLoyalty(), Kingdom: 4 };
  const l2: LoyaltyAllocation = p2Loyalty
    ? { ...p2Loyalty }
    : { ...createEmptyLoyalty(), Chronites: 4 };

  const base: MatchState = {
    turnNumber: 1,
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: 'G',
    players: {
      P1: createPlayerState('P1', 'Player 1', l1),
      P2: createPlayerState('P2', 'Player 2', l2),
    },
    replyChain: {
      active: false,
      speedFloor: 0,
      items: [],
      passedBy: [],
    },
    actionLog: [],
    lastError: null,
    nextInstanceSeq: 1,
    nextEventSeq: 1,
    history: [],
  };

  return pushEvent(
    base,
    'SYSTEM',
    'INFO',
    'Match initialized (Turn 1 · Group phase). P1 starts with Kingdom L4 (LV 1); P2 starts with Chronites L4.'
  );
}

export function findBoardInstance(
  state: MatchState,
  instanceId: string
): { playerId: PlayerId; row: BoardRow; slotIndex: number; instance: BoardCardInstance } | null {
  for (const playerId of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[playerId];
    for (const row of ['front', 'back'] as BoardRow[]) {
      const slots = row === 'front' ? p.frontSlots : p.backSlots;
      for (let i = 0; i < slots.length; i++) {
        const inst = slots[i];
        if (inst && inst.instanceId === instanceId) {
          return { playerId, row, slotIndex: i, instance: inst };
        }
      }
    }
  }
  return null;
}

export function canReplyWithSpeed(
  state: MatchState,
  spd: number
): { legal: boolean; reason: string | null } {
  if (!state.replyChain.active) {
    return { legal: true, reason: null };
  }
  if (spd < state.replyChain.speedFloor) {
    return {
      legal: false,
      reason: `Blocked by Speed Floor: SPD ${spd} is below current Speed Floor ${state.replyChain.speedFloor}.`,
    };
  }
  return { legal: true, reason: null };
}

export function getAttackLegality(
  state: MatchState,
  actor: PlayerId,
  attackerInstanceId: string,
  targetPlayer: PlayerId,
  targetInstanceId: string | null
): AttackLegalityResult {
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
  if (foundAttacker.instance.exhausted) {
    return { legal: false, reason: `${foundAttacker.instance.card.name} is exhausted.` };
  }
  const atk = foundAttacker.instance.currentAtk ?? 0;
  if (atk <= 0) {
    return {
      legal: false,
      reason: `${foundAttacker.instance.card.name} has no ATK stat (> 0 required to attack).`,
    };
  }

  const arenaL4SelfFront = (state.players[actor].loyalty.Arena ?? 0) >= 4;
  if (targetPlayer === actor && !arenaL4SelfFront) {
    return {
      legal: false,
      reason: 'You cannot attack your own side (requires Arena L4 hook for self-Front attacks).',
    };
  }

  const defender = state.players[targetPlayer];
  const hasBlockingFront = defender.frontSlots.some(
    (slot) => slot !== null && slot.card.id !== 'ZL015' // Zal Cell explicitly doesn't block attacks
  );

  if (targetInstanceId === null) {
    if (targetPlayer === actor) {
      return { legal: false, reason: 'You cannot directly attack yourself.' };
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
  if (foundTarget.row === 'back' && hasBlockingFront) {
    return {
      legal: false,
      reason: `Front row physically protects Back slot ${foundTarget.slotIndex + 1} (${foundTarget.instance.card.name}).`,
    };
  }
  if (foundTarget.instance.currentHp === null && !arenaL4SelfFront) {
    return {
      legal: false,
      reason: `${foundTarget.instance.card.name} has no HP stat and cannot be attacked normally.`,
    };
  }

  return { legal: true, reason: null };
}

function awardArenaCrowdOnDestruction(
  state: MatchState,
  destroyedOwner: PlayerId,
  destroyer: PlayerId | 'SYSTEM'
): MatchState {
  let next = state;
  const ownerPlayer = next.players[destroyedOwner];
  if ((ownerPlayer.loyalty.Arena ?? 0) >= 1) {
    next = {
      ...next,
      players: {
        ...next.players,
        [destroyedOwner]: {
          ...ownerPlayer,
          resources: {
            ...ownerPlayer.resources,
            arenaBoos: ownerPlayer.resources.arenaBoos + 1,
          },
        },
      },
    };
    next = pushEvent(
      next,
      destroyedOwner,
      'INFO',
      `Arena Crowd hook: ${ownerPlayer.name} gained +1 Boo from losing a unit.`
    );
  }

  if (destroyer !== 'SYSTEM' && destroyer !== destroyedOwner) {
    const killer = next.players[destroyer];
    if ((killer.loyalty.Arena ?? 0) >= 1) {
      next = {
        ...next,
        players: {
          ...next.players,
          [destroyer]: {
            ...killer,
            resources: {
              ...killer.resources,
              arenaCheers: killer.resources.arenaCheers + 1,
            },
          },
        },
      };
      next = pushEvent(
        next,
        destroyer,
        'INFO',
        `Arena Crowd hook: ${killer.name} gained +1 Cheer from destroying an enemy unit.`
      );
    }
  }
  return next;
}

function destroyBoardCard(
  state: MatchState,
  owner: PlayerId,
  row: BoardRow,
  slotIndex: number,
  destroyer: PlayerId | 'SYSTEM',
  reason: string
): MatchState {
  const player = state.players[owner];
  const slots = row === 'front' ? [...player.frontSlots] : [...player.backSlots];
  const inst = slots[slotIndex];
  if (!inst) return state;

  slots[slotIndex] = null;
  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [owner]: {
        ...player,
        frontSlots: row === 'front' ? slots : player.frontSlots,
        backSlots: row === 'back' ? slots : player.backSlots,
        discard: [inst.card, ...player.discard],
      },
    },
  };

  next = pushEvent(next, owner, 'DUR', `${inst.card.name} destroyed (${reason}) → sent to Discard.`);
  next = awardArenaCrowdOnDestruction(next, owner, destroyer);
  return next;
}

function resolveSingleStackItem(
  state: MatchState,
  item: StackItem,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  if (item.kind === 'PLAY_CARD') {
    const actorState = state.players[item.actor];
    const targetSlots = item.targetRow === 'front' ? [...actorState.frontSlots] : [...actorState.backSlots];

    if (targetSlots[item.targetSlotIndex] !== null) {
      return pushEvent(
        state,
        item.actor,
        'ERROR',
        `${item.card.name} fizzled on resolution: ${item.targetRow} slot ${item.targetSlotIndex + 1} is no longer open.`
      );
    }

    const arenaL2Unexhausted =
      item.card.faction === 'Arena' && (actorState.loyalty.Arena ?? 0) >= 2;

    const instance: BoardCardInstance = {
      instanceId: `inst-${state.nextInstanceSeq}`,
      card: item.card,
      owner: item.actor,
      row: item.targetRow,
      slotIndex: item.targetSlotIndex,
      currentAtk: item.card.atk,
      currentHp: item.card.hp,
      currentDur: item.card.dur,
      exhausted: item.card.type.toLowerCase().includes('minion') ? !arenaL2Unexhausted : false,
      flippedFromId: null,
    };

    targetSlots[item.targetSlotIndex] = instance;

    const kingdomLv =
      item.card.faction === 'Kingdom' ? parseKingdomLevelCost(item.card.cost) ?? 0 : 0;

    let next: MatchState = {
      ...state,
      nextInstanceSeq: state.nextInstanceSeq + 1,
      players: {
        ...state.players,
        [item.actor]: {
          ...actorState,
          frontSlots: item.targetRow === 'front' ? targetSlots : actorState.frontSlots,
          backSlots: item.targetRow === 'back' ? targetSlots : actorState.backSlots,
          playedMaxKingdomLvThisTurn: Math.max(
            actorState.playedMaxKingdomLvThisTurn,
            kingdomLv
          ),
        },
      },
    };

    const rowLabel = item.targetRow === 'front' ? 'Front' : 'Back';
    next = pushEvent(
      next,
      item.actor,
      'RESOLVE',
      `Resolved ${item.card.name} (SPD ${item.spd}) into ${actorState.name} ${rowLabel} Slot ${item.targetSlotIndex + 1}.`
    );

    // Explicitly demonstrate Counter / Dispel-style spells when resolved on top of another Play item?
    // Keep pure placement clean and deterministic for the core harness!
    void cardCatalog;
    return next;
  }

  // DECLARE_ATTACK resolution
  const foundAttacker = findBoardInstance(state, item.attackerInstanceId);
  if (!foundAttacker) {
    return pushEvent(
      state,
      item.actor,
      'COMBAT',
      `Attack by ${item.attackerName} fizzled: attacker left the board.`
    );
  }

  const attackerInst = foundAttacker.instance;
  const attackerAtk = attackerInst.currentAtk ?? 0;

  // Exhaust attacker
  const actorState = state.players[item.actor];
  const actorSlots =
    foundAttacker.row === 'front' ? [...actorState.frontSlots] : [...actorState.backSlots];
  actorSlots[foundAttacker.slotIndex] = { ...attackerInst, exhausted: true };

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [item.actor]: {
        ...actorState,
        frontSlots: foundAttacker.row === 'front' ? actorSlots : actorState.frontSlots,
        backSlots: foundAttacker.row === 'back' ? actorSlots : actorState.backSlots,
      },
    },
  };

  if (item.targetInstanceId === null) {
    const defender = next.players[item.targetPlayer];
    const newLife = Math.max(0, defender.life - attackerAtk);
    next = {
      ...next,
      players: {
        ...next.players,
        [item.targetPlayer]: {
          ...defender,
          life: newLife,
        },
      },
    };
    return pushEvent(
      next,
      item.actor,
      'COMBAT',
      `${attackerInst.card.name} attacked ${defender.name} directly for ${attackerAtk} DMG (Life: ${defender.life} → ${newLife}).`
    );
  }

  const foundTarget = findBoardInstance(next, item.targetInstanceId);
  if (!foundTarget) {
    return pushEvent(
      next,
      item.actor,
      'COMBAT',
      `Attack by ${attackerInst.card.name} fizzled: target ${item.targetName} left the board.`
    );
  }

  const targetInst = foundTarget.instance;
  const targetHpBefore = targetInst.currentHp ?? 1;
  const targetHpAfter = targetHpBefore - attackerAtk;
  const targetCounterAtk = targetInst.currentAtk ?? 0;
  const attackerHpBefore = attackerInst.currentHp;
  const attackerHpAfter =
    attackerHpBefore !== null ? attackerHpBefore - targetCounterAtk : null;

  // Apply damage to target
  const defPlayer = next.players[foundTarget.playerId];
  const defSlots =
    foundTarget.row === 'front' ? [...defPlayer.frontSlots] : [...defPlayer.backSlots];
  defSlots[foundTarget.slotIndex] = {
    ...targetInst,
    currentHp: targetHpAfter,
  };
  next = {
    ...next,
    players: {
      ...next.players,
      [foundTarget.playerId]: {
        ...defPlayer,
        frontSlots: foundTarget.row === 'front' ? defSlots : defPlayer.frontSlots,
        backSlots: foundTarget.row === 'back' ? defSlots : defPlayer.backSlots,
      },
    },
  };

  // Apply counter-damage to attacker if defender has ATK
  if (targetCounterAtk > 0 && attackerHpAfter !== null) {
    const updatedActor = next.players[item.actor];
    const updatedSlots =
      foundAttacker.row === 'front'
        ? [...updatedActor.frontSlots]
        : [...updatedActor.backSlots];
    const currentAttacker = updatedSlots[foundAttacker.slotIndex];
    if (currentAttacker) {
      updatedSlots[foundAttacker.slotIndex] = {
        ...currentAttacker,
        currentHp: attackerHpAfter,
      };
      next = {
        ...next,
        players: {
          ...next.players,
          [item.actor]: {
            ...updatedActor,
            frontSlots:
              foundAttacker.row === 'front' ? updatedSlots : updatedActor.frontSlots,
            backSlots:
              foundAttacker.row === 'back' ? updatedSlots : updatedActor.backSlots,
          },
        },
      };
    }
  }

  next = pushEvent(
    next,
    item.actor,
    'COMBAT',
    `${attackerInst.card.name} (${attackerAtk} ATK) battled ${targetInst.card.name} (${targetHpBefore}→${Math.max(0, targetHpAfter)} HP${
      targetCounterAtk > 0 ? `, counter ${targetCounterAtk} DMG` : ''
    }).`
  );

  if (targetHpAfter <= 0) {
    next = destroyBoardCard(
      next,
      foundTarget.playerId,
      foundTarget.row,
      foundTarget.slotIndex,
      item.actor,
      '0 HP in battle'
    );
  }
  if (attackerHpAfter !== null && attackerHpAfter <= 0) {
    next = destroyBoardCard(
      next,
      foundAttacker.playerId,
      foundAttacker.row,
      foundAttacker.slotIndex,
      foundTarget.playerId,
      '0 HP from counter-damage'
    );
  }

  return next;
}

export function resolveReplyChain(
  state: MatchState,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  if (!state.replyChain.active || state.replyChain.items.length === 0) {
    return state;
  }

  // LIFO resolution: top of stack resolves first
  const stackTopDown = [...state.replyChain.items].reverse();
  let next: MatchState = {
    ...state,
    replyChain: {
      active: false,
      speedFloor: 0,
      items: [],
      passedBy: [],
    },
    priorityPlayer: state.activePlayer,
  };

  next = pushEvent(
    next,
    'SYSTEM',
    'RESOLVE',
    `Both players passed — resolving ${stackTopDown.length} item${stackTopDown.length > 1 ? 's' : ''} in LIFO order.`
  );

  for (const item of stackTopDown) {
    next = resolveSingleStackItem(next, item, cardCatalog);
  }

  return next;
}

export function tickDurationForPlayer(
  state: MatchState,
  targetPlayerId: PlayerId,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = state;

  const processList: Array<{ row: BoardRow; slotIndex: number; inst: BoardCardInstance }> = [];
  const playerBefore = next.players[targetPlayerId];

  for (const row of ['front', 'back'] as BoardRow[]) {
    const slots = row === 'front' ? playerBefore.frontSlots : playerBefore.backSlots;
    slots.forEach((inst, idx) => {
      if (inst && inst.currentDur !== null) {
        processList.push({ row, slotIndex: idx, inst });
      }
    });
  }

  if (processList.length === 0) {
    return pushEvent(
      next,
      targetPlayerId,
      'DUR',
      `DUR tick for ${playerBefore.name}: no cards with a DUR clock on board.`
    );
  }

  for (const entry of processList) {
    const p = next.players[targetPlayerId];
    const slots = entry.row === 'front' ? [...p.frontSlots] : [...p.backSlots];
    const current = slots[entry.slotIndex];
    if (!current || current.currentDur === null) continue;

    const newDur = Math.max(0, current.currentDur - 1);
    slots[entry.slotIndex] = { ...current, currentDur: newDur };

    next = {
      ...next,
      players: {
        ...next.players,
        [targetPlayerId]: {
          ...p,
          frontSlots: entry.row === 'front' ? slots : p.frontSlots,
          backSlots: entry.row === 'back' ? slots : p.backSlots,
        },
      },
    };

    if (newDur > 0) {
      next = pushEvent(
        next,
        targetPlayerId,
        'DUR',
        `${current.card.name} DUR ticked ${current.currentDur} → ${newDur}.`
      );
      continue;
    }

    // DUR hit 0: check Chronites Age / Revert hook!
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

      const latestPlayer = next.players[targetPlayerId];
      const sourceSlots =
        entry.row === 'front' ? [...latestPlayer.frontSlots] : [...latestPlayer.backSlots];
      sourceSlots[entry.slotIndex] = null;

      const destSlots =
        destRow === entry.row
          ? sourceSlots
          : destRow === 'front'
            ? [...latestPlayer.frontSlots]
            : [...latestPlayer.backSlots];

      const openIdx = destSlots.findIndex((s) => s === null);
      if (openIdx === -1) {
        // Chronites L2+: no open slot -> trigger Play and destroy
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
        const flippedInstance: BoardCardInstance = {
          instanceId: `inst-${next.nextInstanceSeq}`,
          card: flippedDef,
          owner: targetPlayerId,
          row: destRow,
          slotIndex: openIdx,
          currentAtk: flippedDef.atk,
          currentHp: flippedDef.hp,
          currentDur: flippedDef.dur,
          exhausted: false,
          flippedFromId: current.card.id,
        };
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
          `Chronites hook: ${current.card.name} hit 0 DUR and ${actionVerb} into ${flippedDef.name} (${flippedDef.id}, Slot ${openIdx + 1}).`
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

export function dispatchMatchAction(
  state: MatchState,
  action: MatchAction,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  switch (action.type) {
    case 'RESET':
      return createInitialMatchState(action.p1Loyalty, action.p2Loyalty);

    case 'UNDO': {
      if (state.history.length === 0) {
        return { ...state, lastError: 'Nothing to undo.' };
      }
      const prev = state.history[state.history.length - 1];
      return {
        ...structuredClone(prev),
        history: state.history.slice(0, -1),
        lastError: null,
      };
    }

    case 'SET_PRIORITY_PLAYER': {
      return {
        ...state,
        priorityPlayer: action.player,
        lastError: null,
      };
    }

    case 'SET_LOYALTY': {
      const target = state.players[action.player];
      const clamped = Math.max(0, Math.min(4, Math.floor(action.level)));
      const candidate: LoyaltyAllocation = {
        ...target.loyalty,
        [action.faction]: clamped,
      };
      const check = validateLoyalty(candidate);
      if (!check.valid) {
        const msg = check.errors[0] ?? 'Invalid Loyalty allocation.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const nextResources: PlayerResources = {
        ...target.resources,
        machineMaterial:
          action.faction === 'Machines' && clamped >= 1 && target.loyalty.Machines === 0
            ? Math.max(target.resources.machineMaterial, 2)
            : target.resources.machineMaterial,
      };

      const updated: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: {
            ...target,
            loyalty: candidate,
            resources: nextResources,
          },
        },
      };

      return pushEvent(
        updated,
        action.player,
        'LOYALTY',
        `${target.name} set ${action.faction} Loyalty to L${clamped} (${check.totalPoints}/4 pts · Zal Tax T=${check.zalTax}).`
      );
    }

    case 'ADJUST_RESOURCE': {
      const target = state.players[action.player];
      const currentVal = target.resources[action.key];
      const minVal = action.key === 'kingdomLv' ? 1 : 0;
      const nextVal = Math.max(minVal, currentVal + action.delta);
      return {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: {
            ...target,
            resources: {
              ...target.resources,
              [action.key]: nextVal,
            },
          },
        },
      };
    }

    case 'TOGGLE_EXHAUST': {
      const target = state.players[action.player];
      const slots = action.row === 'front' ? [...target.frontSlots] : [...target.backSlots];
      const inst = slots[action.slotIndex];
      if (!inst) return state;
      slots[action.slotIndex] = { ...inst, exhausted: !inst.exhausted };
      const updated: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: {
            ...target,
            frontSlots: action.row === 'front' ? slots : target.frontSlots,
            backSlots: action.row === 'back' ? slots : target.backSlots,
          },
        },
      };
      return pushEvent(
        updated,
        action.player,
        'INFO',
        `${inst.card.name} ${inst.exhausted ? 'unexhausted' : 'exhausted'}.`
      );
    }

    case 'REMOVE_BOARD_CARD': {
      const withHistory: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
      };
      return destroyBoardCard(
        withHistory,
        action.player,
        action.row,
        action.slotIndex,
        'SYSTEM',
        'manually destroyed in harness'
      );
    }

    case 'PLAY_CARD': {
      const actorState = state.players[action.player];
      const cardLegality = validateCardPlay(
        action.card,
        actorState,
        action.row,
        action.slotIndex,
        { bypassCostChecks: action.bypassCostChecks }
      );
      if (!cardLegality.legal) {
        const reason = cardLegality.reason ?? 'Card play is illegal.';
        return pushEvent({ ...state, lastError: reason }, action.player, 'ERROR', reason);
      }

      const spd = getEffectiveSpd(action.card, actorState.loyalty);
      const speedCheck = canReplyWithSpeed(state, spd);
      if (!speedCheck.legal) {
        const reason = speedCheck.reason ?? 'Speed Floor violation.';
        return pushEvent({ ...state, lastError: reason }, action.player, 'ERROR', reason);
      }

      // Prevent two stacked plays targeting the exact same slot
      const slotPending = state.replyChain.items.some(
        (it) =>
          it.kind === 'PLAY_CARD' &&
          it.actor === action.player &&
          it.targetRow === action.row &&
          it.targetSlotIndex === action.slotIndex
      );
      if (slotPending) {
        const reason = `Another card on the Reply Chain is already targeting ${action.row} Slot ${action.slotIndex + 1}.`;
        return pushEvent({ ...state, lastError: reason }, action.player, 'ERROR', reason);
      }

      const isReply = state.replyChain.active;
      const newSpeedFloor = isReply ? Math.max(state.replyChain.speedFloor, spd) : spd;
      const stackItem: StackItem = {
        kind: 'PLAY_CARD',
        id: `stack-${state.nextEventSeq}`,
        actor: action.player,
        card: action.card,
        targetRow: action.row,
        targetSlotIndex: action.slotIndex,
        spd,
        isReply,
      };

      const next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        priorityPlayer: otherPlayer(action.player),
        replyChain: {
          active: true,
          speedFloor: newSpeedFloor,
          items: [...state.replyChain.items, stackItem],
          passedBy: [],
        },
      };

      return pushEvent(
        next,
        action.player,
        isReply ? 'REPLY' : 'PLAY',
        isReply
          ? `${actorState.name} Replied with ${action.card.name} (SPD ${spd} → Speed Floor ${newSpeedFloor}). Priority passed to ${otherPlayer(action.player)}.`
          : `${actorState.name} played ${action.card.name} (SPD ${spd}) targeting ${action.row === 'front' ? 'Front' : 'Back'} Slot ${action.slotIndex + 1}. Speed Floor set to ${newSpeedFloor}.`
      );
    }

    case 'DECLARE_ATTACK': {
      const legality = getAttackLegality(
        state,
        action.player,
        action.attackerInstanceId,
        action.targetPlayer,
        action.targetInstanceId
      );
      if (!legality.legal) {
        const reason = legality.reason ?? 'Attack is not legal.';
        return pushEvent({ ...state, lastError: reason }, action.player, 'ERROR', reason);
      }

      const foundAttacker = findBoardInstance(state, action.attackerInstanceId)!;
      const spd = getEffectiveSpd(foundAttacker.instance.card, state.players[action.player].loyalty);
      const speedCheck = canReplyWithSpeed(state, spd);
      if (!speedCheck.legal) {
        const reason = speedCheck.reason ?? 'Speed Floor violation.';
        return pushEvent({ ...state, lastError: reason }, action.player, 'ERROR', reason);
      }

      const targetName =
        action.targetInstanceId === null
          ? state.players[action.targetPlayer].name
          : findBoardInstance(state, action.targetInstanceId)?.instance.card.name ?? 'Target';

      const newFloor = state.replyChain.active
        ? Math.max(state.replyChain.speedFloor, spd)
        : spd;

      const stackItem: StackItem = {
        kind: 'DECLARE_ATTACK',
        id: `stack-${state.nextEventSeq}`,
        actor: action.player,
        attackerInstanceId: action.attackerInstanceId,
        attackerName: foundAttacker.instance.card.name,
        targetPlayer: action.targetPlayer,
        targetInstanceId: action.targetInstanceId,
        targetName,
        spd,
      };

      const next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        priorityPlayer: otherPlayer(action.player),
        replyChain: {
          active: true,
          speedFloor: newFloor,
          items: [...state.replyChain.items, stackItem],
          passedBy: [],
        },
      };

      return pushEvent(
        next,
        action.player,
        'COMBAT',
        `${state.players[action.player].name} declared attack: ${foundAttacker.instance.card.name} → ${targetName} (SPD ${spd}, Speed Floor ${newFloor}).`
      );
    }

    case 'PASS_PRIORITY': {
      if (!state.replyChain.active) {
        const nextPriority = otherPlayer(action.player);
        return pushEvent(
          {
            ...state,
            history: snapshotHistory(state),
            priorityPlayer: nextPriority,
            lastError: null,
          },
          action.player,
          'INFO',
          `${state.players[action.player].name} passed priority to ${state.players[nextPriority].name}.`
        );
      }

      const passedSet = new Set(state.replyChain.passedBy);
      passedSet.add(action.player);
      const withHistory: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
      };

      if (passedSet.size >= 2) {
        return resolveReplyChain(withHistory, cardCatalog);
      }

      const nextPriority = otherPlayer(action.player);
      const next: MatchState = {
        ...withHistory,
        priorityPlayer: nextPriority,
        replyChain: {
          ...state.replyChain,
          passedBy: Array.from(passedSet),
        },
      };
      return pushEvent(
        next,
        action.player,
        'INFO',
        `${state.players[action.player].name} passed Reply opportunity. Waiting on ${state.players[nextPriority].name}.`
      );
    }

    case 'TICK_DUR': {
      const target = action.player ?? state.activePlayer;
      const withHistory: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
      };
      return tickDurationForPlayer(withHistory, target, cardCatalog);
    }

    case 'ADVANCE_PHASE': {
      if (state.replyChain.active) {
        const msg = 'Resolve the active Reply Chain before advancing the phase.';
        return pushEvent({ ...state, lastError: msg }, 'SYSTEM', 'ERROR', msg);
      }

      let next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
      };

      const currentIdx = PHASE_SEQUENCE.indexOf(state.phase);
      const isEndingTurn = state.phase === 'E';

      if (!isEndingTurn) {
        const nextPhase = PHASE_SEQUENCE[currentIdx + 1];
        next = { ...next, phase: nextPhase, priorityPlayer: state.activePlayer };
        next = pushEvent(
          next,
          state.activePlayer,
          'INFO',
          `Advanced to ${PHASE_LABELS[nextPhase]} (${next.players[state.activePlayer].name}).`
        );

        // End phase entry hooks: DUR countdown + Kingdom LV check + Arena unused Cheers/Boos clear
        if (nextPhase === 'E') {
          const ap = next.players[state.activePlayer];
          // Kingdom E (Auto): Level up if played card >= current LV
          if (
            (ap.loyalty.Kingdom ?? 0) >= 1 &&
            ap.playedMaxKingdomLvThisTurn >= ap.resources.kingdomLv
          ) {
            const newLv = ap.resources.kingdomLv + 1;
            next = {
              ...next,
              players: {
                ...next.players,
                [state.activePlayer]: {
                  ...ap,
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

          // DUR tick on active player's cards
          next = tickDurationForPlayer(next, state.activePlayer, cardCatalog);

          // Arena E (Auto): Clear unused Cheers & Boos
          const apAfterDur = next.players[state.activePlayer];
          if (
            (apAfterDur.loyalty.Arena ?? 0) >= 1 &&
            (apAfterDur.resources.arenaCheers > 0 || apAfterDur.resources.arenaBoos > 0)
          ) {
            next = {
              ...next,
              players: {
                ...next.players,
                [state.activePlayer]: {
                  ...apAfterDur,
                  resources: {
                    ...apAfterDur.resources,
                    arenaCheers: 0,
                    arenaBoos: 0,
                  },
                },
              },
            };
            next = pushEvent(
              next,
              state.activePlayer,
              'INFO',
              `Arena E (Auto): Cleared unused Cheers & Boos for ${apAfterDur.name}.`
            );
          }
        }
        return next;
      }

      // Ending turn E -> next player's Start phase (S)
      const nextActive = otherPlayer(state.activePlayer);
      const nextTurn = nextActive === 'P1' ? state.turnNumber + 1 : state.turnNumber;
      const incoming = next.players[nextActive];

      // Unexhaust incoming player's board cards & clear unstored Machine Power on Start
      const unexhaust = (slots: Array<BoardCardInstance | null>) =>
        slots.map((s) => (s ? { ...s, exhausted: false } : null));

      const hadPower = incoming.resources.machinePower;
      next = {
        ...next,
        turnNumber: nextTurn,
        activePlayer: nextActive,
        priorityPlayer: nextActive,
        phase: 'S',
        players: {
          ...next.players,
          [state.activePlayer]: {
            ...next.players[state.activePlayer],
            playedMaxKingdomLvThisTurn: 0,
          },
          [nextActive]: {
            ...incoming,
            frontSlots: unexhaust(incoming.frontSlots),
            backSlots: unexhaust(incoming.backSlots),
            playedMaxKingdomLvThisTurn: 0,
            resources: {
              ...incoming.resources,
              machinePower: 0,
            },
          },
        },
      };

      next = pushEvent(
        next,
        nextActive,
        'INFO',
        `Turn ${nextTurn} — ${incoming.name} Start phase (S). Unexhausted board cards.${
          hadPower > 0 ? ` Cleared ${hadPower} unstored Machine Power.` : ''
        }`
      );
      return next;
    }
  }
}
