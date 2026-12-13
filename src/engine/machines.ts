import {
  checkDeckEmptiedHooks,
  findBoardInstance,
  findOrExpandOverflowSlot,
  getEffectiveBoardAtk,
  hasOutsideFieldPlayDiscardTax,
  isBoardCardInactive,
  isSlotLocked,
  makeBoardInstance,
  normalizePlayerBoardSlots,
  payOutsideFieldPlayDiscardTax,
  pushEvent,
  sendCardToDiscard,
  updateBoardInstance,
} from './board';
import { getEffectiveHooksForInstance } from './cards';
import { destroyBoardCardByInstanceId, getEngineOpsApi } from './damage';
import { hasFactionAccess } from './factionAccess';
import { cardHasFaction, instIsMinion, instIsSpell } from './factions';
import type {
  BoardCardInstance,
  CardDefinition,
  EffectContext,
  EffectOp,
  FactionRuleStackItem,
  MatchAction,
  MatchState,
  PlayerId,
  PlayerState,
  PromptCandidate,
} from './types';

function collectControlledInstances(state: MatchState, playerId: PlayerId): BoardCardInstance[] {
  const list: BoardCardInstance[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (const inst of [...p.frontSlots, ...p.backSlots]) {
      if (!inst) continue;
      if (inst.controller === playerId) list.push(inst);
      for (const att of inst.attachedActiveCards ?? []) {
        if (att.controller === playerId) list.push(att);
      }
    }
  }
  return list;
}

export function getStoredMachinePowerForPlayer(player: PlayerState): number {
  let total = 0;
  for (const inst of [...player.frontSlots, ...player.backSlots]) {
    if (!inst) continue;
    total += Math.max(0, inst.customCounters?.storedPower ?? 0);
  }
  return total;
}

export function getStoredMachinePowerInState(state: MatchState, playerId: PlayerId): number {
  let total = 0;
  for (const inst of collectControlledInstances(state, playerId)) {
    total += Math.max(0, inst.customCounters?.storedPower ?? 0);
  }
  return total;
}

export function getTotalAvailableMachinePower(player: PlayerState): number {
  return Math.max(0, player.resources.machinePower) + getStoredMachinePowerForPlayer(player);
}

export function getTotalAvailableMachinePowerInState(
  state: MatchState,
  playerId: PlayerId
): number {
  return (
    Math.max(0, state.players[playerId].resources.machinePower) +
    getStoredMachinePowerInState(state, playerId)
  );
}

export function getStoreCapacityForInstance(inst: BoardCardInstance): number {
  if (inst.effectsDisabled || isBoardCardInactive(inst)) return 0;
  let total = 0;
  for (const h of getEffectiveHooksForInstance(inst)) {
    if (h.getStoreCapacity) {
      total += Math.max(0, h.getStoreCapacity(inst));
    }
  }
  return total;
}

export function getRemainingStoreCapacity(inst: BoardCardInstance): number {
  const cap = getStoreCapacityForInstance(inst);
  const stored = Math.max(0, inst.customCounters?.storedPower ?? 0);
  return Math.max(0, cap - stored);
}

export function openMachineStoreWindow(state: MatchState, playerId: PlayerId): MatchState {
  const p = state.players[playerId];
  if (p.machineStoreWindowOpen) return state;
  return {
    ...state,
    players: {
      ...state.players,
      [playerId]: { ...p, machineStoreWindowOpen: true },
    },
  };
}

export function closeMachineStoreWindows(state: MatchState): MatchState {
  if (!state.players.P1.machineStoreWindowOpen && !state.players.P2.machineStoreWindowOpen) {
    return state;
  }
  return {
    ...state,
    players: {
      P1: state.players.P1.machineStoreWindowOpen
        ? { ...state.players.P1, machineStoreWindowOpen: false }
        : state.players.P1,
      P2: state.players.P2.machineStoreWindowOpen
        ? { ...state.players.P2, machineStoreWindowOpen: false }
        : state.players.P2,
    },
  };
}

export function allocatePowerToStores(
  state: MatchState,
  playerId: PlayerId,
  preferredInstanceId?: string
): MatchState {
  let next = openMachineStoreWindow(state, playerId);
  const p = next.players[playerId];
  let pool = Math.max(0, p.resources.machinePower);
  if (pool <= 0) return next;

  const controlled = collectControlledInstances(next, playerId);
  const ordered: BoardCardInstance[] = [];
  if (preferredInstanceId) {
    const pref = controlled.find((c) => c.instanceId === preferredInstanceId);
    if (pref) ordered.push(pref);
  }
  for (const inst of controlled) {
    if (inst.instanceId !== preferredInstanceId) ordered.push(inst);
  }

  let movedTotal = 0;
  for (const inst of ordered) {
    if (pool <= 0) break;
    const remCap = getRemainingStoreCapacity(inst);
    if (remCap <= 0) continue;
    const add = Math.min(pool, remCap);
    pool -= add;
    movedTotal += add;
    const prevStored = Math.max(0, inst.customCounters?.storedPower ?? 0);
    next = updateBoardInstance(next, inst.instanceId, (cur) => ({
      ...cur,
      customCounters: { ...cur.customCounters, storedPower: prevStored + add },
    }));
  }

  if (movedTotal === 0) return next;

  const latestP = next.players[playerId];
  next = {
    ...next,
    players: {
      ...next.players,
      [playerId]: {
        ...latestP,
        resources: { ...latestP.resources, machinePower: pool },
      },
    },
  };
  return pushEvent(
    next,
    playerId,
    'EFFECT',
    `${latestP.name} stored ${movedTotal} Power into Store card(s) (unstored pool: ${pool}P).`
  );
}

export function grantMachinePower(
  state: MatchState,
  playerId: PlayerId,
  amount: number,
  sourceLabel?: string,
  options?: { autoStore?: boolean; preferredStoreId?: string }
): MatchState {
  if (amount <= 0) return state;
  const p = state.players[playerId];
  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [playerId]: {
        ...p,
        resources: {
          ...p.resources,
          machinePower: p.resources.machinePower + amount,
        },
      },
    },
  };
  if (sourceLabel) {
    next = pushEvent(
      next,
      playerId,
      'EFFECT',
      `${sourceLabel}: ${p.name} created +${amount} Power.`
    );
  }
  if (options?.autoStore !== false) {
    next = allocatePowerToStores(next, playerId, options?.preferredStoreId);
  } else {
    next = openMachineStoreWindow(next, playerId);
  }
  return next;
}

export function rescueStorePowerOnLeave(
  state: MatchState,
  self: BoardCardInstance,
  owner: PlayerId,
  reason: string
): MatchState {
  let next = openMachineStoreWindow(state, owner);
  const stored = Math.max(0, self.customCounters?.storedPower ?? 0);
  if (stored <= 0) return next;

  next = updateBoardInstance(next, self.instanceId, (inst) => ({
    ...inst,
    customCounters: { ...inst.customCounters, storedPower: 0 },
  }));

  let remaining = stored;
  const otherControlled = collectControlledInstances(next, owner).filter(
    (inst) => inst.instanceId !== self.instanceId
  );
  for (const target of otherControlled) {
    if (remaining <= 0) break;
    const remCap = getRemainingStoreCapacity(target);
    if (remCap <= 0) continue;
    const add = Math.min(remaining, remCap);
    remaining -= add;
    const curStored = Math.max(0, target.customCounters?.storedPower ?? 0);
    next = updateBoardInstance(next, target.instanceId, (inst) => ({
      ...inst,
      customCounters: { ...inst.customCounters, storedPower: curStored + add },
    }));
  }

  if (remaining > 0) {
    const p = next.players[owner];
    next = {
      ...next,
      players: {
        ...next.players,
        [owner]: {
          ...p,
          resources: {
            ...p.resources,
            machinePower: p.resources.machinePower + remaining,
          },
        },
      },
    };
  }

  return pushEvent(
    next,
    owner,
    'EFFECT',
    `${self.card.name} left the field (${reason}) — moved ${stored} stored Power out (${stored - remaining} to other Store(s), ${remaining} to pool).`
  );
}

export function spendAvailableMachinePower(
  state: MatchState,
  playerId: PlayerId,
  amount: number
): { state: MatchState; spent: number } {
  if (amount <= 0) return { state, spent: 0 };
  let remaining = amount;
  let p = state.players[playerId];
  const fromPool = Math.min(Math.max(0, p.resources.machinePower), remaining);
  remaining -= fromPool;
  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [playerId]: {
        ...p,
        resources: { ...p.resources, machinePower: Math.max(0, p.resources.machinePower - fromPool) },
      },
    },
  };

  if (remaining > 0) {
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      if (remaining <= 0) break;
      const bp = next.players[pid];
      const drainInst = (inst: BoardCardInstance): BoardCardInstance => {
        if (remaining <= 0) return inst;
        let updated = inst;
        if (updated.controller === playerId) {
          const stored = Math.max(0, updated.customCounters?.storedPower ?? 0);
          if (stored > 0) {
            const take = Math.min(stored, remaining);
            remaining -= take;
            updated = {
              ...updated,
              customCounters: { ...updated.customCounters, storedPower: stored - take },
            };
          }
        }
        if (remaining > 0 && (updated.attachedActiveCards ?? []).length > 0) {
          updated = {
            ...updated,
            attachedActiveCards: updated.attachedActiveCards.map(drainInst),
          };
        }
        return updated;
      };
      const nextFront = bp.frontSlots.map((inst) => (inst ? drainInst(inst) : null));
      const nextBack = bp.backSlots.map((inst) => (inst ? drainInst(inst) : null));
      next = {
        ...next,
        players: {
          ...next.players,
          [pid]: {
            ...bp,
            frontSlots: nextFront,
            backSlots: nextBack,
          },
        },
      };
    }
  }

  return { state: next, spent: amount - remaining };
}

export function canConvertCardToDrone(card: CardDefinition): boolean {
  return !card.isMpCard && card.faceState !== 'VOID';
}

export function makeDroneCardDefinition(baseCard: CardDefinition, owner: PlayerId): CardDefinition {
  return {
    ...baseCard,
    id: 'DRONE_TOKEN',
    name: 'Drone',
    isMpCard: false,
    faceState: 'DRONE',
    originalFace: baseCard.originalFace ?? { ...baseCard },
    originalOwner: baseCard.originalOwner ?? owner,
    faction: 'Machines',
    region: 'Front',
    type: 'Minion',
    loyaltyLevel: 0,
    cost: '0',
    atk: 1,
    hp: 1,
    spd: 0,
    dur: null,
    effects: '',
  };
}

export function deployDroneFromCard(
  state: MatchState,
  playerId: PlayerId,
  baseCard: CardDefinition,
  options?: {
    exhausted?: boolean;
    lockedUntilStartOfPlayer?: PlayerId | null;
    lockedUntilEndOfPlayer?: PlayerId | null;
    reason?: string;
  }
): { state: MatchState; instance: BoardCardInstance | null } {
  if (!canConvertCardToDrone(baseCard)) {
    return {
      state: pushEvent(
        state,
        playerId,
        'ERROR',
        `GA #67: ${baseCard.name} cannot be turned into a Drone.`
      ),
      instance: null,
    };
  }

  const taxPaid = payOutsideFieldPlayDiscardTax(
    state,
    playerId,
    options?.reason ?? 'play as Drone'
  );
  if (!taxPaid.paid) {
    return {
      state: pushEvent(
        state,
        playerId,
        'INFO',
        `${state.players[playerId].name} has no cards in hand to discard — could not play ${baseCard.name} as a Drone.`
      ),
      instance: null,
    };
  }

  const baseState = taxPaid.state;
  const p = baseState.players[playerId];
  const { nextSlots, slotIndex } = findOrExpandOverflowSlot(baseState, playerId, 'front');
  const machinesL3 = hasFactionAccess(p, 'Machines', 3);
  const exhausted = options?.exhausted !== undefined ? options.exhausted : !machinesL3;
  const droneCard = makeDroneCardDefinition(baseCard, baseCard.originalOwner ?? playerId);

  const inst = makeBoardInstance(
    `inst-${baseState.nextInstanceSeq}`,
    droneCard,
    playerId,
    'front',
    slotIndex,
    exhausted,
    {
      lockedUntilStartOfPlayer: options?.lockedUntilStartOfPlayer ?? null,
      lockedUntilEndOfPlayer: options?.lockedUntilEndOfPlayer ?? null,
      customFlags: { ignoreFrontCap: true },
    } as Partial<BoardCardInstance>
  );
  nextSlots[slotIndex] = inst;

  let next: MatchState = {
    ...baseState,
    nextInstanceSeq: baseState.nextInstanceSeq + 1,
    players: {
      ...baseState.players,
      [playerId]: {
        ...p,
        frontSlots: nextSlots,
      },
    },
  };
  next = normalizePlayerBoardSlots(next, playerId);
  const liveInst = findBoardInstance(next, inst.instanceId)?.instance ?? inst;
  next = pushEvent(
    next,
    playerId,
    'EFFECT',
    `${p.name} deployed ${droneCard.originalFace?.name ?? baseCard.name} as a 1/1 Drone in Front #${liveInst.slotIndex + 1} (${exhausted ? 'exhausted' : 'unexhausted'}${options?.reason ? ` — ${options.reason}` : ''}).`
  );
  return { state: next, instance: liveInst };
}

export function playTopDeckAsDrone(
  state: MatchState,
  playerId: PlayerId,
  options?: {
    exhausted?: boolean;
    lockedUntilStartOfPlayer?: PlayerId | null;
    lockedUntilEndOfPlayer?: PlayerId | null;
    reason?: string;
  }
): { state: MatchState; instance: BoardCardInstance | null } {
  const p = state.players[playerId];
  if (p.deck.length === 0) {
    return {
      state: pushEvent(
        state,
        playerId,
        'INFO',
        `${p.name} has an empty deck — could not create a Drone from the top of deck.`
      ),
      instance: null,
    };
  }
  if (hasOutsideFieldPlayDiscardTax(state, playerId) && p.hand.length === 0) {
    return {
      state: pushEvent(
        state,
        playerId,
        'INFO',
        `${p.name} has no cards in hand to discard — could not play deck top as a Drone.`
      ),
      instance: null,
    };
  }
  const [topCard, ...restDeck] = p.deck;
  if (!canConvertCardToDrone(topCard)) {
    return {
      state: pushEvent(
        state,
        playerId,
        'INFO',
        `Top card of ${p.name}'s deck (${topCard.name}) cannot be turned into a Drone (GA #67).`
      ),
      instance: null,
    };
  }
  const popped: MatchState = {
    ...state,
    players: {
      ...state.players,
      [playerId]: {
        ...p,
        deck: restDeck,
      },
    },
  };
  const deployed = deployDroneFromCard(popped, playerId, topCard, options);
  if (restDeck.length === 0 && deployed.state.players[playerId].deck.length === 0) {
    return {
      state: checkDeckEmptiedHooks(deployed.state, playerId),
      instance: deployed.instance,
    };
  }
  return deployed;
}

/**
 * Machines L3 D (Auto): Play the top card of your deck as a Drone.
 * Invoked at the start of Draw (D) phase before Draw-phase draws (or right after reshuffle if deck was empty with non-empty discard).
 */
export function runMachinesDrawPhaseAuto(state: MatchState, playerId: PlayerId): MatchState {
  if (state.mode !== 'MATCH' || state.stage !== 'ACTIVE') return state;
  const p = state.players[playerId];
  if (!hasFactionAccess(p, 'Machines', 3, undefined, state)) return state;
  if (p.deck.length === 0) return state;
  return playTopDeckAsDrone(state, playerId, { reason: 'Machines L3 D (Auto)' }).state;
}

export function canExhaustForMachinesPower(
  state: MatchState,
  playerId: PlayerId,
  inst: BoardCardInstance
): boolean {
  if (inst.controller !== playerId) return false;
  if (!instIsMinion(inst)) return false;
  if (inst.exhausted) return false;
  if (isBoardCardInactive(inst)) return false;
  if (inst.customFlags?.lockedAttackThisTurn) return false;
  const hooks = getEffectiveHooksForInstance(inst);
  if (hooks.some((h) => h.cannotAttackNaturally)) return false;
  const actor = state.players[playerId];
  if (actor.cannotAttackUntilStartOf !== null) return false;
  if (inst.row !== 'front' && !hasFactionAccess(actor, 'Chronites', 2)) return false;
  const found = findBoardInstance(state, inst.instanceId);
  if (!found || isSlotLocked(state, found.playerId, found.row, found.slotIndex)) return false;

  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    for (const s of [...state.players[pid].frontSlots, ...state.players[pid].backSlots]) {
      if (!s || isBoardCardInactive(s)) continue;
      const shHooks = getEffectiveHooksForInstance(s);
      if (shHooks.some((h) => h.blocksAllBattles)) return false;
      if (s.controller === playerId && shHooks.some((h) => h.blocksOwnNaturalAttacks)) return false;
      if (
        found.playerId === pid &&
        s.shelteredIds.includes(inst.instanceId) &&
        shHooks.some((h) => h.shelteredCannotAttack)
      ) {
        return false;
      }
    }
  }

  const effAtk = getEffectiveBoardAtk(state, playerId, inst);
  return effAtk !== null && effAtk >= 1;
}

export function findControlledDrones(state: MatchState, playerId: PlayerId): BoardCardInstance[] {
  return collectControlledInstances(state, playerId).filter(
    (inst) => inst.card.faceState === 'DRONE'
  );
}

export function findZeroDurControlledBackSpells(
  state: MatchState,
  playerId: PlayerId
): BoardCardInstance[] {
  const list: BoardCardInstance[] = [];
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = state.players[pid];
    for (let i = 0; i < p.backSlots.length; i++) {
      const inst = p.backSlots[i];
      if (!inst || inst.controller !== playerId) continue;
      if (!instIsSpell(inst)) continue;
      if (inst.currentDur !== 0) continue;
      if (isSlotLocked(state, pid, 'back', i)) continue;
      list.push(inst);
    }
  }
  return list;
}

export function validateMachinesFactionRule(
  state: MatchState,
  action: Extract<MatchAction, { type: 'ACTIVATE_FACTION_RULE' }>
): { state: MatchState; label: string; error: string | null } {
  const actor = state.players[action.player];
  const usedCount = actor.optUsed[action.ruleId] ?? 0;

  switch (action.ruleId) {
    case 'MACHINES_D_RECYCLE': {
      if (state.phase !== 'D') {
        return { state, label: '', error: 'Machines L2 D (Use) is only legal during Draw (D) phase.' };
      }
      if (!hasFactionAccess(actor, 'Machines', 2, action.ruleId)) {
        return { state, label: '', error: 'Requires Machines Loyalty 2+.' };
      }
      if (usedCount >= 1) {
        return { state, label: '', error: 'Machines L2 D (Use) is Once Per Turn (OPT).' };
      }
      const canDiscardHand = actor.hand.length > 0;
      const canDestroyDrone = findControlledDrones(state, action.player).length > 0;
      const canMatToDrone =
        actor.resources.machineMaterial >= 1 &&
        actor.deck.length > 0 &&
        canConvertCardToDrone(actor.deck[0]);
      if (!canDiscardHand && !canDestroyDrone && !canMatToDrone) {
        return {
          state,
          label: '',
          error: 'Machines L2 D (Use) requires a hand card to discard, a Drone to destroy, or 1 Material with a non-empty deck.',
        };
      }
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [action.player]: {
            ...actor,
            optUsed: { ...actor.optUsed, [action.ruleId]: usedCount + 1 },
          },
        },
      };
      return { state: next, label: 'Machines L2 D (Use): Recycle / Drone', error: null };
    }

    case 'MACHINES_G_EXHAUST_FOR_POWER': {
      if (state.phase !== 'G') {
        return { state, label: '', error: 'Machines L2 G (Use) is only legal during Group (G) phase.' };
      }
      if (!hasFactionAccess(actor, 'Machines', 2, action.ruleId)) {
        return { state, label: '', error: 'Requires Machines Loyalty 2+.' };
      }
      const eligible = collectControlledInstances(state, action.player).filter((inst) =>
        canExhaustForMachinesPower(state, action.player, inst)
      );
      if (eligible.length === 0) {
        return {
          state,
          label: '',
          error: 'Machines L2 G (Use) requires an unexhausted minion with >= 1 ATK that could initiate battle.',
        };
      }
      return { state, label: 'Machines L2 G (Use): Exhaust Minion → +1P', error: null };
    }

    case 'MACHINES_R_DISCHARGE_SPELL': {
      if (state.phase !== 'R') {
        return { state, label: '', error: 'Machines L2 R (Use) is only legal during Regroup (R) phase.' };
      }
      if (!hasFactionAccess(actor, 'Machines', 2, action.ruleId)) {
        return { state, label: '', error: 'Requires Machines Loyalty 2+.' };
      }
      if (getTotalAvailableMachinePowerInState(state, action.player) < 1) {
        return { state, label: '', error: 'Machines L2 R (Use) requires at least 1 Power to Discharge.' };
      }
      if (findZeroDurControlledBackSpells(state, action.player).length === 0) {
        return {
          state,
          label: '',
          error: 'Machines L2 R (Use) requires a controlled 0-DUR Spell in Back.',
        };
      }
      return { state, label: 'Machines L2 R (Use): Discharge 1 → Destroy 0-DUR Spell', error: null };
    }

    case 'MACHINES_E_DISCARD_DRONE': {
      if (state.phase !== 'E') {
        return { state, label: '', error: 'Machines L4 E (Use) is only legal during End (E) phase.' };
      }
      if (!hasFactionAccess(actor, 'Machines', 4, action.ruleId)) {
        return { state, label: '', error: 'Requires Machines Loyalty 4.' };
      }
      if (usedCount >= 1) {
        return { state, label: '', error: 'Machines L4 E (Use) is Once Per Turn (OPT).' };
      }
      if (!actor.discard.some((c) => canConvertCardToDrone(c))) {
        return { state, label: '', error: 'Machines L4 E (Use) requires an eligible card in Discard.' };
      }
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [action.player]: {
            ...actor,
            optUsed: { ...actor.optUsed, [action.ruleId]: usedCount + 1 },
          },
        },
      };
      return { state: next, label: 'Machines L4 E (Use): Play Discard as Drone', error: null };
    }

    default:
      return { state, label: '', error: 'Unsupported Machines faction rule.' };
  }
}

function makeMachinesRuleCard(name: string, loyaltyLevel: number): CardDefinition {
  return {
    num: '',
    id: 'MACHINES_RULE',
    linkedCardId: null,
    layout: 'Rules',
    name,
    faction: 'Machines',
    region: 'None',
    type: 'Rules',
    loyaltyLevel,
    cost: '0',
    atk: null,
    hp: null,
    spd: null,
    dur: null,
    effects: '',
    source: 'seed',
  };
}

export function resolveMachinesFactionRule(
  state: MatchState,
  item: FactionRuleStackItem,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  const actor = state.players[item.actor];
  const api = getEngineOpsApi();

  switch (item.ruleId) {
    case 'MACHINES_D_RECYCLE': {
      const ruleCard = makeMachinesRuleCard('Machines L2 D (Use)', 2);
      const context: EffectContext = { actor: item.actor, sourceCard: ruleCard, sourceInstanceId: null };
      const options: Array<{ label: string; ops: EffectOp[] }> = [];

      if (actor.hand.length > 0) {
        options.push({
          label: 'Discard 1 card from hand → +1 Material',
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_rule_d_discard_for_mat', label: 'Discard 1 for +1M' }],
        });
      }
      if (findControlledDrones(state, item.actor).length > 0) {
        options.push({
          label: 'Destroy 1 Drone → +1 Material',
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_rule_d_drone_for_mat', label: 'Destroy Drone for +1M' }],
        });
      }
      if (
        actor.resources.machineMaterial >= 1 &&
        actor.deck.length > 0 &&
        canConvertCardToDrone(actor.deck[0])
      ) {
        options.push({
          label: 'Destroy 1 Material → Play top of deck as Drone',
          ops: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_rule_d_mat_for_drone', label: 'Spend 1M for Drone' }],
        });
      }

      if (options.length === 0) return state;
      if (options.length === 1) {
        return api.runEffectOps(state, options[0].ops, context, cardCatalog);
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: item.actor,
          title: 'Machines L2 D (Use) — Choose Mode',
          description: 'Discard 1 / destroy 1 Drone for +1 Material, or spend 1 Material to play top of deck as a Drone.',
          options,
          remainingOps: [],
          context,
        },
      };
    }

    case 'MACHINES_G_EXHAUST_FOR_POWER': {
      const ruleCard = makeMachinesRuleCard('Machines L2 G (Use)', 2);
      const context: EffectContext = { actor: item.actor, sourceCard: ruleCard, sourceInstanceId: null };
      const eligible = collectControlledInstances(state, item.actor).filter((inst) =>
        canExhaustForMachinesPower(state, item.actor, inst)
      );
      const candidates: PromptCandidate[] = eligible.map((inst) => ({
        id: `board:${inst.instanceId}`,
        label: `${inst.card.name} (${inst.row} #${inst.slotIndex + 1})`,
        sublabel: `ATK ${getEffectiveBoardAtk(state, item.actor, inst) ?? 0} → Exhaust for +1 Power`,
        ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
      }));
      const res = api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'mc_rule_g_exhaust_for_power', label: 'Exhaust Minion → +1P' },
        [],
        context,
        candidates,
        'no eligible minion to exhaust for Power.'
      );
      return res.state;
    }

    case 'MACHINES_R_DISCHARGE_SPELL': {
      const ruleCard = makeMachinesRuleCard('Machines L2 R (Use)', 2);
      const context: EffectContext = { actor: item.actor, sourceCard: ruleCard, sourceInstanceId: null };
      if (getTotalAvailableMachinePowerInState(state, item.actor) < 1) return state;
      const spells = findZeroDurControlledBackSpells(state, item.actor);
      const candidates: PromptCandidate[] = spells.map((inst) => ({
        id: `board:${inst.instanceId}`,
        label: `${inst.card.name} (Back #${inst.slotIndex + 1})`,
        sublabel: '0 DUR Spell — Discharge 1P to destroy',
        ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
      }));
      const res = api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'mc_rule_r_discharge_spell', label: 'Discharge 1P → Destroy 0-DUR Spell' },
        [],
        context,
        candidates,
        'no controlled 0-DUR Back Spell to destroy.'
      );
      return res.state;
    }

    case 'MACHINES_E_DISCARD_DRONE': {
      const ruleCard = makeMachinesRuleCard('Machines L4 E (Use)', 4);
      const context: EffectContext = { actor: item.actor, sourceCard: ruleCard, sourceInstanceId: null };
      const candidates: PromptCandidate[] = [];
      actor.discard.forEach((c, index) => {
        if (!canConvertCardToDrone(c)) return;
        candidates.push({
          id: `disc:${item.actor}:${index}`,
          label: `${c.name}`,
          sublabel: 'Play from Discard as 1/1 Drone',
          ref: { kind: 'DISCARD_INDEX', owner: item.actor, index },
        });
      });
      const res = api.promptZoneSelection(
        state,
        { op: 'FACTION_CUSTOM', handlerId: 'mc_rule_e_discard_drone', label: 'Play Discard as Drone' },
        [],
        context,
        candidates,
        'no eligible card in Discard to play as a Drone.'
      );
      return res.state;
    }

    default:
      return state;
  }
}

export function resolveTransferMachinePower(
  state: MatchState,
  action: Extract<MatchAction, { type: 'TRANSFER_MACHINE_POWER' }>
): MatchState {
  const actor = state.players[action.player];
  if (!hasFactionAccess(actor, 'Machines', 0)) {
    const msg = 'Requires Machines access (LR0+) to move Power.';
    return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
  }
  if (state.mode === 'MATCH' && !actor.machineStoreWindowOpen) {
    const msg =
      'Power transfers are only legal immediately when a Store card enters/leaves the field or Power is created.';
    return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
  }
  const amount = Math.floor(action.amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    const msg = 'Transfer amount must be a positive integer.';
    return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
  }
  if (action.fromInstanceId === action.toInstanceId) {
    const msg = 'Source and destination for Power transfer must differ.';
    return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
  }

  let availableFrom = 0;
  if (action.fromInstanceId === 'POOL') {
    availableFrom = Math.max(0, actor.resources.machinePower);
  } else {
    const fromFound = findBoardInstance(state, action.fromInstanceId);
    if (!fromFound || fromFound.instance.controller !== action.player) {
      const msg = 'Source card is not controlled by you.';
      return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
    }
    availableFrom = Math.max(0, fromFound.instance.customCounters?.storedPower ?? 0);
  }

  if (availableFrom <= 0) {
    const msg = 'No Power available at the chosen source.';
    return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
  }

  let destCap = Infinity;
  let destLabel = 'Power Pool';
  if (action.toInstanceId !== 'POOL') {
    const toFound = findBoardInstance(state, action.toInstanceId);
    if (!toFound || toFound.instance.controller !== action.player) {
      const msg = 'Destination Store card is not controlled by you.';
      return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
    }
    destCap = getRemainingStoreCapacity(toFound.instance);
    destLabel = toFound.instance.card.name;
    if (destCap <= 0) {
      const msg = `${destLabel} has no remaining Store capacity.`;
      return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
    }
  }

  const moved = Math.min(amount, availableFrom, destCap);
  if (moved <= 0) {
    const msg = 'Could not transfer any Power.';
    return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
  }

  let next = state;
  let sourceLabel = 'Power Pool';

  if (action.fromInstanceId === 'POOL') {
    const p = next.players[action.player];
    next = {
      ...next,
      players: {
        ...next.players,
        [action.player]: {
          ...p,
          resources: { ...p.resources, machinePower: p.resources.machinePower - moved },
        },
      },
    };
  } else {
    const fromInst = findBoardInstance(next, action.fromInstanceId)!.instance;
    sourceLabel = fromInst.card.name;
    const prevStored = Math.max(0, fromInst.customCounters?.storedPower ?? 0);
    next = updateBoardInstance(next, action.fromInstanceId, (inst) => ({
      ...inst,
      customCounters: { ...inst.customCounters, storedPower: prevStored - moved },
    }));
  }

  if (action.toInstanceId === 'POOL') {
    const p = next.players[action.player];
    next = {
      ...next,
      players: {
        ...next.players,
        [action.player]: {
          ...p,
          resources: { ...p.resources, machinePower: p.resources.machinePower + moved },
        },
      },
    };
  } else {
    const toInst = findBoardInstance(next, action.toInstanceId)!.instance;
    const prevStored = Math.max(0, toInst.customCounters?.storedPower ?? 0);
    next = updateBoardInstance(next, action.toInstanceId, (inst) => ({
      ...inst,
      customCounters: { ...inst.customCounters, storedPower: prevStored + moved },
    }));
  }

  return pushEvent(
    next,
    action.player,
    'EFFECT',
    `${actor.name} transferred ${moved}P from ${sourceLabel} to ${destLabel}.`
  );
}

/**
 * Helper used by Machines faction-rule custom ops to execute Discard-as-Drone or Destroy-Drone.
 */
export function resolveDiscardCardAsDroneAtIndex(
  state: MatchState,
  playerId: PlayerId,
  discardIndex: number,
  reason?: string
): MatchState {
  const p = state.players[playerId];
  if (discardIndex < 0 || discardIndex >= p.discard.length) return state;
  const target = p.discard[discardIndex];
  if (!canConvertCardToDrone(target)) {
    return pushEvent(state, playerId, 'ERROR', `GA #67: ${target.name} cannot become a Drone.`);
  }
  if (hasOutsideFieldPlayDiscardTax(state, playerId) && p.hand.length === 0) {
    return pushEvent(
      state,
      playerId,
      'INFO',
      `${p.name} has no cards in hand to discard — could not play ${target.name} from Discard as a Drone.`
    );
  }
  const nextDiscard = p.discard.filter((_, i) => i !== discardIndex);
  const popped: MatchState = {
    ...state,
    players: {
      ...state.players,
      [playerId]: { ...p, discard: nextDiscard },
    },
  };
  return deployDroneFromCard(popped, playerId, target, { reason }).state;
}

export function destroyBoardCardByIdForMachines(
  state: MatchState,
  instanceId: string,
  actor: PlayerId,
  reason: string
): MatchState {
  return destroyBoardCardByInstanceId(state, instanceId, actor, reason, {
    fromCardOrFactionEffect: true,
    fromFactionRule: true,
  });
}

export function clearCardToDiscard(
  state: MatchState,
  controller: PlayerId,
  card: CardDefinition
): MatchState {
  return sendCardToDiscard(state, controller, card);
}

export function hasMachinesAccessForRule(player: PlayerState, minTier: number, ruleId?: string): boolean {
  return hasFactionAccess(player, 'Machines', minTier, ruleId);
}

export function isMachinesFactionCard(card: CardDefinition): boolean {
  return cardHasFaction(card, 'Machines');
}
