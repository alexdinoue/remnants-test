import { shuffleCards } from './decks';
import {
  collectTargetCandidates,
  describeEffectOp,
  getBoardAbilitiesForCard,
  getCardScript,
  getHandAbilitiesForCard,
} from './effects';
import {
  DEFAULT_SLOTS_PER_ROW,
  createEmptyLoyalty,
  getEffectiveSpd,
  getEndPhaseHandLimit,
  isCardRepliable,
  normalizeLeadingOrder,
  parseCardCost,
  parseKingdomLevelCost,
  validateCardPlay,
  validateLoyalty,
} from './factions';
import type {
  AttackLegalityResult,
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  DeckList,
  EffectContext,
  EffectOp,
  EngineEvent,
  FactionRuleActionId,
  LoyaltyAllocation,
  MatchAction,
  MatchMode,
  MatchState,
  PlayerId,
  PlayerResources,
  PlayerState,
  PromptCandidate,
  StackItem,
  TargetRef,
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

/** Official starting HP from General Game Order Step 10 & Core Concepts #2 */
export const STARTING_PLAYER_LIFE = 10;

/** Official opening hand size from General Game Order Step 13 */
export const OPENING_HAND_SIZE = 7;

export function otherPlayer(player: PlayerId): PlayerId {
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
  loyalty: LoyaltyAllocation,
  options?: {
    deckName?: string;
    leadingOrder?: PlayerState['leadingLoyaltyOrder'];
    usesZal?: boolean;
    deck?: CardDefinition[];
  }
): PlayerState {
  return {
    id,
    name,
    deckName: options?.deckName ?? 'Sandbox Deck',
    life: STARTING_PLAYER_LIFE,
    maxLife: STARTING_PLAYER_LIFE,
    loyalty: { ...loyalty },
    leadingLoyaltyOrder: normalizeLeadingOrder(loyalty, options?.leadingOrder),
    usesZal: options?.usesZal ?? false,
    deck: options?.deck ? [...options.deck] : [],
    hand: [],
    frontSlots: Array.from({ length: DEFAULT_SLOTS_PER_ROW }, () => null),
    backSlots: Array.from({ length: DEFAULT_SLOTS_PER_ROW }, () => null),
    discard: [],
    oblivion: [],
    resources: createInitialResources(loyalty),
    playedMaxKingdomLvThisTurn: 0,
    kingdomLeveledThisTurn: false,
    kingdomSkippedBattleAndDraw: false,
    reanimatorHandPlaysThisTurn: 0,
    optUsed: {},
    mulliganDone: false,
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
    actionLog: [event, ...state.actionLog].slice(0, 150),
  };
}

function snapshotHistory(state: MatchState): Array<Omit<MatchState, 'history'>> {
  return [...state.history, cloneWithoutHistory(state)].slice(-40);
}

function markPlayerDefeated(
  state: MatchState,
  loser: PlayerId,
  reason: string
): MatchState {
  if (state.stage === 'GAME_OVER') return state;
  const winner = otherPlayer(loser);
  const next: MatchState = {
    ...state,
    stage: 'GAME_OVER',
    winner,
    winReason: reason,
    pendingPrompt: null,
    resolutionQueue: [],
    replyChain: {
      active: false,
      speedFloor: 0,
      items: [],
      passedBy: [],
    },
  };
  return pushEvent(
    next,
    'SYSTEM',
    'COMBAT',
    `GAME OVER — ${state.players[winner].name} wins! (${reason})`
  );
}

export function createInitialMatchState(
  p1Loyalty?: LoyaltyAllocation,
  p2Loyalty?: LoyaltyAllocation,
  mode: MatchMode = 'SANDBOX'
): MatchState {
  const l1: LoyaltyAllocation = p1Loyalty
    ? { ...p1Loyalty }
    : { ...createEmptyLoyalty(), Kingdom: 4 };
  const l2: LoyaltyAllocation = p2Loyalty
    ? { ...p2Loyalty }
    : { ...createEmptyLoyalty(), Chronites: 4 };

  const base: MatchState = {
    mode,
    stage: mode === 'MATCH' ? 'PRE_GAME' : 'ACTIVE',
    firstPlayer: 'P1',
    winner: null,
    winReason: null,
    rngSeed: 20261204,
    turnNumber: 1,
    activePlayer: 'P1',
    priorityPlayer: 'P1',
    phase: mode === 'MATCH' ? 'S' : 'G',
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
    resolutionQueue: [],
    pendingPrompt: null,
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
    mode === 'MATCH'
      ? 'Match workbench ready (Pre-Game). Select two validated decks and start the match.'
      : 'Sandbox initialized (Turn 1 · Group · 10 HP). P1: Kingdom L4 (LV 1); P2: Chronites L4.'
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

function updateBoardInstance(
  state: MatchState,
  instanceId: string,
  updater: (inst: BoardCardInstance) => BoardCardInstance
): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found) return state;
  const p = state.players[found.playerId];
  const slots = found.row === 'front' ? [...p.frontSlots] : [...p.backSlots];
  slots[found.slotIndex] = updater(found.instance);
  return {
    ...state,
    players: {
      ...state.players,
      [found.playerId]: {
        ...p,
        frontSlots: found.row === 'front' ? slots : p.frontSlots,
        backSlots: found.row === 'back' ? slots : p.backSlots,
      },
    },
  };
}

function revertTemporaryModifiers(
  state: MatchState,
  phaseBoundary: TurnPhase | 'END_OF_TURN'
): MatchState {
  let next = state;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = next.players[pid];
    let changed = false;
    const mapRow = (slots: Array<BoardCardInstance | null>) =>
      slots.map((inst) => {
        if (!inst?.tempAtkRestore) return inst;
        if (
          phaseBoundary === 'END_OF_TURN' ||
          inst.tempAtkRestore.untilPhase === phaseBoundary
        ) {
          changed = true;
          return {
            ...inst,
            currentAtk: inst.tempAtkRestore.prevAtk,
            tempAtkRestore: null,
          };
        }
        return inst;
      });
    const nextFront = mapRow(p.frontSlots);
    const nextBack = mapRow(p.backSlots);
    if (changed) {
      next = {
        ...next,
        players: {
          ...next.players,
          [pid]: {
            ...p,
            frontSlots: nextFront,
            backSlots: nextBack,
          },
        },
      };
    }
  }
  return next;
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

export function drawCardsForPlayer(
  state: MatchState,
  playerId: PlayerId,
  count: number,
  reason?: string
): MatchState {
  if (count <= 0 || state.stage === 'GAME_OVER') return state;
  let next = state;
  let drawn = 0;
  let extraMachinesDraws = 0;

  for (let i = 0; i < count; i++) {
    if (next.stage === 'GAME_OVER') break;
    const player = next.players[playerId];

    if (player.deck.length === 0) {
      if ((player.loyalty.Sorcerers ?? 0) >= 3) {
        return markPlayerDefeated(
          next,
          playerId,
          `${player.name} attempted to draw from an empty deck (Sorcerers L3 forbids discard reshuffle).`
        );
      }

      if (player.discard.length === 0) {
        return markPlayerDefeated(
          next,
          playerId,
          `${player.name} attempted to draw with an empty deck and empty discard.`
        );
      }

      const { shuffled, nextSeed } = shuffleCards(player.discard, next.rngSeed);
      const machinesL4Bonus =
        (player.loyalty.Machines ?? 0) >= 4 && (player.optUsed['MACHINES_L4_RESHUFFLE'] ?? 0) < 1;

      next = {
        ...next,
        rngSeed: nextSeed,
        players: {
          ...next.players,
          [playerId]: {
            ...player,
            deck: shuffled,
            discard: [],
            optUsed: machinesL4Bonus
              ? { ...player.optUsed, MACHINES_L4_RESHUFFLE: 1 }
              : player.optUsed,
          },
        },
      };

      next = pushEvent(
        next,
        playerId,
        'INFO',
        `${player.name} shuffled ${shuffled.length} card(s) from Discard into a new Deck.${
          machinesL4Bonus ? ' Machines L4 (OPT): drawing 4 extra cards!' : ''
        }`
      );

      if (machinesL4Bonus) {
        extraMachinesDraws += 4;
      }
    }

    const latest = next.players[playerId];
    if (latest.deck.length === 0) {
      return markPlayerDefeated(
        next,
        playerId,
        `${latest.name} could not draw from an empty deck.`
      );
    }

    const [topCard, ...restDeck] = latest.deck;
    next = {
      ...next,
      players: {
        ...next.players,
        [playerId]: {
          ...latest,
          deck: restDeck,
          hand: [...latest.hand, topCard],
        },
      },
    };
    drawn += 1;
  }

  if (drawn > 0 && next.stage !== 'GAME_OVER') {
    next = pushEvent(
      next,
      playerId,
      'INFO',
      `${next.players[playerId].name} drew ${drawn} card${drawn > 1 ? 's' : ''}${
        reason ? ` (${reason})` : ''
      }. Hand: ${next.players[playerId].hand.length} · Deck: ${next.players[playerId].deck.length}.`
    );
  }

  if (extraMachinesDraws > 0 && next.stage !== 'GAME_OVER') {
    next = drawCardsForPlayer(next, playerId, extraMachinesDraws, 'Machines L4 reshuffle bonus');
  }

  return next;
}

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
  if (foundAttacker.instance.exhausted) {
    return { legal: false, reason: `${foundAttacker.instance.card.name} is exhausted.` };
  }
  if (foundAttacker.instance.currentAtk === null) {
    return {
      legal: false,
      reason: `${foundAttacker.instance.card.name} has no ATK stat and cannot initiate battle.`,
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
    (slot) => slot !== null && slot.card.id !== 'ZL015'
  );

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

/* ============================================================================
 * Step #2: Continuation-Passing EffectOp Executor & Prompt Queue
 * ========================================================================== */

function applyTargetedEffectOp(
  state: MatchState,
  op: EffectOp,
  refs: TargetRef[],
  context: EffectContext
): MatchState {
  let next = state;

  switch (op.op) {
    case 'DEAL_DAMAGE': {
      for (const ref of refs) {
        if (next.stage === 'GAME_OVER') break;
        if (ref.kind === 'PLAYER') {
          const targetP = next.players[ref.playerId];
          const newLife = Math.max(0, targetP.life - op.amount);
          next = {
            ...next,
            players: {
              ...next.players,
              [ref.playerId]: { ...targetP, life: newLife },
            },
          };
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name} dealt ${op.amount} damage to ${targetP.name} (HP: ${targetP.life} → ${newLife}).`
          );
          if (newLife <= 0) {
            next = markPlayerDefeated(
              next,
              ref.playerId,
              `${targetP.name}'s HP reached 0 from ${context.sourceCard.name}.`
            );
          }
        } else if (ref.kind === 'BOARD_CARD') {
          const found = findBoardInstance(next, ref.instanceId);
          if (!found) continue;
          const hpBefore = found.instance.currentHp ?? 1;
          const hpAfter = hpBefore - op.amount;
          next = updateBoardInstance(next, ref.instanceId, (inst) => ({
            ...inst,
            currentHp: hpAfter,
          }));
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name} dealt ${op.amount} damage to ${found.instance.card.name} (${hpBefore}→${Math.max(0, hpAfter)} HP).`
          );
          if (hpAfter <= 0) {
            next = destroyBoardCard(
              next,
              found.playerId,
              found.row,
              found.slotIndex,
              context.actor,
              `0 HP from ${context.sourceCard.name}`
            );
          }
        }
      }
      return next;
    }

    case 'EXHAUST_TARGET': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found) continue;
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({ ...inst, exhausted: true }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} exhausted ${found.instance.card.name}.`
        );
      }
      return next;
    }

    case 'UNEXHAUST_TARGET': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found) continue;
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({ ...inst, exhausted: false }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} unexhausted ${found.instance.card.name}.`
        );
      }
      return next;
    }

    case 'HEAL_TARGET_FULL': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found || found.instance.currentHp === null) continue;
        const maxHp = found.instance.maxHp ?? found.instance.card.hp ?? found.instance.currentHp;
        const healed = Math.max(0, maxHp - found.instance.currentHp);
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({
          ...inst,
          currentHp: maxHp,
        }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} healed ${found.instance.card.name} for ${healed} HP (now ${maxHp} HP).`
        );
      }
      return next;
    }

    case 'GAIN_TARGET_HP': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found || found.instance.currentHp === null) continue;
        const newHp = found.instance.currentHp + op.amount;
        const newMax = Math.max(found.instance.maxHp ?? newHp, newHp);
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({
          ...inst,
          currentHp: newHp,
          maxHp: newMax,
        }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} raised ${found.instance.card.name}'s HP by +${op.amount} (now ${newHp} HP).`
        );
      }
      return next;
    }

    case 'MODIFY_DUR': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found || found.instance.currentDur === null) continue;
        const before = found.instance.currentDur;
        const after = Math.max(0, before + op.delta);
        next = updateBoardInstance(next, ref.instanceId, (inst) => ({
          ...inst,
          currentDur: after,
        }));
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} changed ${found.instance.card.name}'s DUR (${before} → ${after}).`
        );
      }
      return next;
    }

    case 'DESTROY_TARGET': {
      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found) continue;
        next = destroyBoardCard(
          next,
          found.playerId,
          found.row,
          found.slotIndex,
          context.actor,
          `destroyed by ${context.sourceCard.name}`
        );
      }
      return next;
    }

    case 'CANCEL_STACK_PLAY': {
      for (const ref of refs) {
        if (ref.kind !== 'STACK_ITEM') continue;
        const idx = next.resolutionQueue.findIndex((it) => it.id === ref.stackItemId);
        if (idx === -1) continue;
        const canceled = next.resolutionQueue[idx];
        const remainingQueue = next.resolutionQueue.filter((_, i) => i !== idx);
        next = { ...next, resolutionQueue: remainingQueue };
        if (canceled.kind === 'PLAY_CARD') {
          const owner = next.players[canceled.actor];
          next = {
            ...next,
            players: {
              ...next.players,
              [canceled.actor]: {
                ...owner,
                discard: [canceled.card, ...owner.discard],
              },
            },
          };
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name} canceled ${canceled.card.name} on the Reply Chain → sent to Discard!`
          );
        }
      }
      return next;
    }

    case 'SEARCH_DECK_TO_HAND': {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DECK_INDEX') return next;
      const actor = next.players[context.actor];
      if (ref.index < 0 || ref.index >= actor.deck.length) return next;
      const picked = actor.deck[ref.index];
      const remainingDeck = actor.deck.filter((_, i) => i !== ref.index);
      const { shuffled, nextSeed } = shuffleCards(remainingDeck, next.rngSeed);
      next = {
        ...next,
        rngSeed: nextSeed,
        players: {
          ...next.players,
          [context.actor]: {
            ...actor,
            deck: shuffled,
            hand: [...actor.hand, picked],
          },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: searched Deck for ${picked.name} → added to Hand & shuffled Deck.`
      );
    }

    default:
      return next;
  }
}

function runEffectOps(
  state: MatchState,
  ops: EffectOp[],
  context: EffectContext,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = state;

  for (let i = 0; i < ops.length; i++) {
    if (next.stage === 'GAME_OVER') return next;
    const op = ops[i];
    const remainingOps = ops.slice(i + 1);

    switch (op.op) {
      case 'UNEXHAUST_SELF': {
        if (context.sourceInstanceId) {
          next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
            ...inst,
            exhausted: false,
          }));
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name} (Play): entered play unexhausted.`
          );
        }
        break;
      }

      case 'GAIN_SELF_HP': {
        if (context.sourceInstanceId) {
          const found = findBoardInstance(next, context.sourceInstanceId);
          if (found && found.instance.currentHp !== null) {
            const newHp = found.instance.currentHp + op.amount;
            const newMax = Math.max(found.instance.maxHp ?? newHp, newHp);
            next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
              ...inst,
              currentHp: newHp,
              maxHp: newMax,
            }));
            next = pushEvent(
              next,
              context.actor,
              'EFFECT',
              `${context.sourceCard.name} gained +${op.amount} HP (now ${newHp} HP).`
            );
          }
        }
        break;
      }

      case 'GAIN_PLAYER_HP': {
        const pid = op.target === 'actor' ? context.actor : otherPlayer(context.actor);
        const targetP = next.players[pid];
        const newLife = targetP.life + op.amount;
        next = {
          ...next,
          players: {
            ...next.players,
            [pid]: {
              ...targetP,
              life: newLife,
              maxLife: Math.max(targetP.maxLife, newLife),
            },
          },
        };
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name} raised ${targetP.name}'s HP by +${op.amount} (${targetP.life} → ${newLife}).`
        );
        break;
      }

      case 'SET_SELF_ATK_TEMP': {
        if (context.sourceInstanceId) {
          const found = findBoardInstance(next, context.sourceInstanceId);
          if (found) {
            const prevAtk = found.instance.tempAtkRestore
              ? found.instance.tempAtkRestore.prevAtk
              : found.instance.currentAtk;
            next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
              ...inst,
              currentAtk: op.value,
              tempAtkRestore: { prevAtk, untilPhase: op.untilPhase },
            }));
            next = pushEvent(
              next,
              context.actor,
              'EFFECT',
              `${context.sourceCard.name} temporarily set ATK to ${op.value} (until ${op.untilPhase === 'END_OF_TURN' ? 'End of Turn' : PHASE_LABELS[op.untilPhase]}).`
            );
          }
        }
        break;
      }

      case 'DRAW_CARDS': {
        if (op.ifSelfHpAtLeast !== undefined && context.sourceInstanceId) {
          const found = findBoardInstance(next, context.sourceInstanceId);
          if (!found || (found.instance.currentHp ?? 0) < op.ifSelfHpAtLeast) {
            break;
          }
        }
        const pid = op.target === 'actor' ? context.actor : otherPlayer(context.actor);
        next = drawCardsForPlayer(next, pid, op.count, context.sourceCard.name);
        break;
      }

      case 'ADJUST_RESOURCE': {
        const actor = next.players[context.actor];
        const minVal = op.key === 'kingdomLv' ? 1 : 0;
        const nextVal = Math.max(minVal, actor.resources[op.key] + op.delta);
        next = {
          ...next,
          players: {
            ...next.players,
            [context.actor]: {
              ...actor,
              kingdomLeveledThisTurn:
                op.key === 'kingdomLv' && op.delta > 0 ? true : actor.kingdomLeveledThisTurn,
              resources: {
                ...actor.resources,
                [op.key]: nextVal,
              },
            },
          },
        };
        next = pushEvent(
          next,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: ${op.key} ${op.delta >= 0 ? `+${op.delta}` : op.delta} (now ${nextVal}).`
        );
        break;
      }

      case 'RETURN_BOTTOM_DISCARD_TO_HAND': {
        const actor = next.players[context.actor];
        if (actor.discard.length > 0) {
          const bottomCard = actor.discard[actor.discard.length - 1];
          next = {
            ...next,
            players: {
              ...next.players,
              [context.actor]: {
                ...actor,
                discard: actor.discard.slice(0, -1),
                hand: [...actor.hand, bottomCard],
              },
            },
          };
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: returned bottom Discard card (${bottomCard.name}) to Hand.`
          );
        }
        break;
      }

      case 'CHOOSE_ONE': {
        return {
          ...next,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: context.actor,
            title: op.promptTitle,
            description: `Choose one effect for ${context.sourceCard.name}.`,
            options: op.options,
            remainingOps,
            context,
          },
        };
      }

      case 'SEARCH_DECK_TO_HAND': {
        const actor = next.players[context.actor];
        const kw = op.typeKeyword.toLowerCase();
        const candidates: PromptCandidate[] = [];
        actor.deck.forEach((card, index) => {
          if (card.type.toLowerCase().includes(kw)) {
            candidates.push({
              id: `deck:${index}`,
              label: `${card.name} (${card.id})`,
              sublabel: `${card.type} · Cost ${card.cost || '0'} · ${card.region}`,
              ref: { kind: 'DECK_INDEX', index },
            });
          }
        });
        if (candidates.length === 0) {
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: no ${op.typeKeyword} cards found in Deck.`
          );
          break;
        }
        const meta = describeEffectOp(op, context.sourceCard.name);
        return {
          ...next,
          pendingPrompt: {
            kind: 'CHOOSE_TARGETS',
            player: context.actor,
            title: meta.title,
            description: meta.description,
            minTargets: 1,
            maxTargets: 1,
            candidates,
            activeOp: op,
            remainingOps,
            context,
          },
        };
      }

      case 'DEAL_DAMAGE':
      case 'EXHAUST_TARGET':
      case 'UNEXHAUST_TARGET':
      case 'HEAL_TARGET_FULL':
      case 'GAIN_TARGET_HP':
      case 'MODIFY_DUR':
      case 'DESTROY_TARGET':
      case 'CANCEL_STACK_PLAY': {
        const filter =
          op.op === 'CANCEL_STACK_PLAY'
            ? op.spellsOnly
              ? 'STACK_SPELL_PLAY'
              : 'STACK_CARD_PLAY'
            : op.filter;

        const candidates = collectTargetCandidates(next, filter, context, {
          maxHp: op.op === 'DESTROY_TARGET' ? op.maxHp : undefined,
          requireDurStat: op.op === 'MODIFY_DUR',
        });

        if (candidates.length === 0) {
          next = pushEvent(
            next,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name}: no legal targets available — effect skipped.`
          );
          break;
        }

        const requestedMax =
          op.op === 'DEAL_DAMAGE' || op.op === 'EXHAUST_TARGET' || op.op === 'DESTROY_TARGET'
            ? op.maxTargets ?? 1
            : 1;
        const maxTargets = Math.min(requestedMax, candidates.length);
        const meta = describeEffectOp(op, context.sourceCard.name);

        return {
          ...next,
          pendingPrompt: {
            kind: 'CHOOSE_TARGETS',
            player: context.actor,
            title: meta.title,
            description: meta.description,
            minTargets: 1,
            maxTargets,
            candidates,
            activeOp: op,
            remainingOps,
            context,
          },
        };
      }
    }
  }

  // All ops finished without pausing -> continue draining any remaining Reply Chain items!
  return drainResolutionQueue(next, cardCatalog);
}

function resolveSingleStackItem(
  state: MatchState,
  item: StackItem,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  if (state.stage === 'GAME_OVER') return state;

  if (item.kind === 'ACTIVATE_CARD_EFFECT') {
    const next = pushEvent(
      state,
      item.actor,
      'RESOLVE',
      `Resolving ${item.sourceCard.name} — ${item.label}.`
    );
    return runEffectOps(
      next,
      item.ops,
      {
        actor: item.actor,
        sourceCard: item.sourceCard,
        sourceInstanceId: item.sourceInstanceId,
      },
      cardCatalog
    );
  }

  if (item.kind === 'ACTIVATE_FACTION_RULE') {
    const actor = state.players[item.actor];
    switch (item.ruleId) {
      case 'KINGDOM_S_LEVEL_UP': {
        const newLv = actor.resources.kingdomLv + 1;
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [item.actor]: {
              ...actor,
              kingdomLeveledThisTurn: true,
              kingdomSkippedBattleAndDraw: true,
              resources: { ...actor.resources, kingdomLv: newLv },
            },
          },
        };
        return pushEvent(
          next,
          item.actor,
          'RESOLVE',
          `Resolved Kingdom L2 S (Use): LV ${actor.resources.kingdomLv} → ${newLv} (skipping Draw & Battles this turn).`
        );
      }
      case 'KINGDOM_E_DISCARD_LEVEL': {
        const newLv = actor.resources.kingdomLv + 1;
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [item.actor]: {
              ...actor,
              kingdomLeveledThisTurn: true,
              resources: { ...actor.resources, kingdomLv: newLv },
            },
          },
        };
        return pushEvent(
          next,
          item.actor,
          'RESOLVE',
          `Resolved Kingdom E (Use): LV ${actor.resources.kingdomLv} → ${newLv}.`
        );
      }
      case 'MACHINES_S_GENERATE': {
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [item.actor]: {
              ...actor,
              resources: {
                ...actor.resources,
                machineMaterial: actor.resources.machineMaterial + 1,
                machinePower: actor.resources.machinePower + 4,
              },
            },
          },
        };
        return pushEvent(
          next,
          item.actor,
          'RESOLVE',
          `Resolved Machines S (Use): +1 Material (${actor.resources.machineMaterial + 1}M) & +4 Power (${actor.resources.machinePower + 4}P).`
        );
      }
      case 'ARENA_GR_BOOS_TO_CHEER': {
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [item.actor]: {
              ...actor,
              resources: {
                ...actor.resources,
                arenaCheers: actor.resources.arenaCheers + 1,
              },
            },
          },
        };
        return pushEvent(
          next,
          item.actor,
          'RESOLVE',
          `Resolved Arena G/R (Use): +1 Cheer (${actor.resources.arenaCheers + 1}C).`
        );
      }
      case 'ARENA_GR_CHEERS_TO_BOO': {
        const next: MatchState = {
          ...state,
          players: {
            ...state.players,
            [item.actor]: {
              ...actor,
              resources: {
                ...actor.resources,
                arenaBoos: actor.resources.arenaBoos + 1,
              },
            },
          },
        };
        return pushEvent(
          next,
          item.actor,
          'RESOLVE',
          `Resolved Arena G/R (Use): +1 Boo (${actor.resources.arenaBoos + 1}B).`
        );
      }
    }
  }

  if (item.kind === 'PLAY_CARD') {
    const actorState = state.players[item.actor];
    const targetSlots =
      item.targetRow === 'front' ? [...actorState.frontSlots] : [...actorState.backSlots];

    if (targetSlots[item.targetSlotIndex] !== null) {
      let fizzled = state;
      if (item.fromHand) {
        fizzled = {
          ...state,
          players: {
            ...state.players,
            [item.actor]: {
              ...actorState,
              discard: [item.card, ...actorState.discard],
            },
          },
        };
      }
      return pushEvent(
        fizzled,
        item.actor,
        'ERROR',
        `${item.card.name} fizzled on resolution: ${item.targetRow} slot ${item.targetSlotIndex + 1} is no longer open${item.fromHand ? ' → sent to Discard' : ''}.`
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
      maxHp: item.card.hp,
      currentDur: item.card.dur,
      exhausted: item.card.type.toLowerCase().includes('minion') ? !arenaL2Unexhausted : false,
      flippedFromId: null,
      tempAtkRestore: null,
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

    // Step #2: Fire declarative (Play) EffectOps if registered for this card!
    const script = getCardScript(item.card);
    if (script?.onPlay && script.onPlay.length > 0) {
      next = runEffectOps(
        next,
        script.onPlay,
        {
          actor: item.actor,
          sourceCard: item.card,
          sourceInstanceId: instance.instanceId,
        },
        cardCatalog
      );
    }

    return next;
  }

  // DECLARE_ATTACK resolution (Battle Order Steps 3–8)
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
  if (attackerInst.currentHp !== null && attackerInst.currentHp <= 0) {
    return pushEvent(
      state,
      item.actor,
      'COMBAT',
      `Battle ended prematurely: attacker ${item.attackerName} reached 0 HP.`
    );
  }

  const attackerAtk = attackerInst.currentAtk ?? 0;
  let next = state;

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
    next = pushEvent(
      next,
      item.actor,
      'COMBAT',
      `${attackerInst.card.name} attacked ${defender.name} directly for ${attackerAtk} DMG (HP: ${defender.life} → ${newLife}).`
    );
    if (newLife <= 0) {
      next = markPlayerDefeated(
        next,
        item.targetPlayer,
        `${defender.name}'s HP reached 0 from ${attackerInst.card.name}'s attack.`
      );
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
  const targetHpBefore = targetInst.currentHp ?? 1;
  const targetHpAfter = targetHpBefore - attackerAtk;
  const targetCounterAtk = targetInst.currentAtk ?? 0;
  const attackerHpBefore = attackerInst.currentHp;
  const attackerHpAfter =
    attackerHpBefore !== null ? attackerHpBefore - targetCounterAtk : null;

  next = updateBoardInstance(next, foundTarget.instance.instanceId, (inst) => ({
    ...inst,
    currentHp: targetHpAfter,
  }));

  if (targetCounterAtk > 0 && attackerHpAfter !== null) {
    next = updateBoardInstance(next, foundAttacker.instance.instanceId, (inst) => ({
      ...inst,
      currentHp: attackerHpAfter,
    }));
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

function drainResolutionQueue(
  state: MatchState,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = state;
  while (
    next.resolutionQueue.length > 0 &&
    !next.pendingPrompt &&
    next.stage !== 'GAME_OVER'
  ) {
    const [head, ...rest] = next.resolutionQueue;
    next = { ...next, resolutionQueue: rest };
    next = resolveSingleStackItem(next, head, cardCatalog);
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

  const stackTopDown = [...state.replyChain.items].reverse();
  let next: MatchState = {
    ...state,
    replyChain: {
      active: false,
      speedFloor: 0,
      items: [],
      passedBy: [],
    },
    resolutionQueue: stackTopDown,
    priorityPlayer: state.activePlayer,
  };

  next = pushEvent(
    next,
    'SYSTEM',
    'RESOLVE',
    `Both players passed consecutively — resolving ${stackTopDown.length} item${stackTopDown.length > 1 ? 's' : ''} in LIFO order.`
  );

  return drainResolutionQueue(next, cardCatalog);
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
        const flippedInstance: BoardCardInstance = {
          instanceId: `inst-${next.nextInstanceSeq}`,
          card: flippedDef,
          owner: targetPlayerId,
          row: destRow,
          slotIndex: openIdx,
          currentAtk: flippedDef.atk,
          currentHp: flippedDef.hp,
          maxHp: flippedDef.hp,
          currentDur: flippedDef.dur,
          exhausted: false,
          flippedFromId: current.card.id,
          tempAtkRestore: null,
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

function runBoardPhaseAutoEffects(
  state: MatchState,
  playerId: PlayerId,
  phase: 'S' | 'D' | 'E',
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = state;
  const p = next.players[playerId];
  const instances = [...p.frontSlots, ...p.backSlots].filter(
    (inst): inst is BoardCardInstance => inst !== null
  );
  for (const inst of instances) {
    if (next.stage === 'GAME_OVER' || next.pendingPrompt) break;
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

function enterStartPhase(
  state: MatchState,
  nextActive: PlayerId,
  nextTurn: number,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  const incoming = state.players[nextActive];
  const prevActive = otherPlayer(nextActive);
  const unexhaust = (slots: Array<BoardCardInstance | null>) =>
    slots.map((s) => (s ? { ...s, exhausted: false } : null));

  const hadPower = incoming.resources.machinePower;
  let next: MatchState = {
    ...state,
    turnNumber: nextTurn,
    activePlayer: nextActive,
    priorityPlayer: nextActive,
    phase: 'S',
    players: {
      ...state.players,
      [prevActive]: {
        ...state.players[prevActive],
        playedMaxKingdomLvThisTurn: 0,
        kingdomLeveledThisTurn: false,
        kingdomSkippedBattleAndDraw: false,
        reanimatorHandPlaysThisTurn: 0,
        optUsed: {},
      },
      [nextActive]: {
        ...incoming,
        frontSlots: unexhaust(incoming.frontSlots),
        backSlots: unexhaust(incoming.backSlots),
        playedMaxKingdomLvThisTurn: 0,
        kingdomLeveledThisTurn: false,
        kingdomSkippedBattleAndDraw: false,
        reanimatorHandPlaysThisTurn: 0,
        optUsed: {},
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
    }`
  );

  if (next.mode === 'MATCH') {
    if ((next.players[nextActive].loyalty.Kingdom ?? 0) >= 4) {
      next = drawCardsForPlayer(next, nextActive, 1, 'Kingdom L4 S (Auto)');
    }
    if (
      nextTurn === 1 &&
      (next.players[nextActive].loyalty.Reanimators ?? 0) >= 2 &&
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
    // Fire board cards' S (Auto) triggers
    next = runBoardPhaseAutoEffects(next, nextActive, 'S', cardCatalog);
  }

  return next;
}

function finalizeEndPhaseAndStartNextTurn(
  state: MatchState,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  let next = revertTemporaryModifiers(state, 'END_OF_TURN');
  const active = next.activePlayer;
  const opp = otherPlayer(active);

  next = resolveZeroDurForPlayer(next, active, cardCatalog);
  if ((next.players[opp].loyalty.Chronites ?? 0) < 4) {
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

  const nextActive = opp;
  const nextTurn = nextActive === next.firstPlayer ? next.turnNumber + 1 : next.turnNumber;
  return enterStartPhase(next, nextActive, nextTurn, cardCatalog);
}

function buildDeckCards(
  deckList: DeckList,
  cardCatalog?: Map<string, CardDefinition>
): CardDefinition[] {
  if (!cardCatalog) return [];
  const cards: CardDefinition[] = [];
  for (const id of deckList.cardIds) {
    const def = cardCatalog.get(id);
    if (def) cards.push(def);
  }
  return cards;
}

function pushStackItem(
  state: MatchState,
  actor: PlayerId,
  item: StackItem,
  newSpeedFloor: number
): MatchState {
  const wasActive = state.replyChain.active;
  const nextPriority = wasActive ? otherPlayer(actor) : actor;

  return {
    ...state,
    lastError: null,
    priorityPlayer: nextPriority,
    replyChain: {
      active: true,
      speedFloor: newSpeedFloor,
      items: [...state.replyChain.items, item],
      passedBy: [],
    },
  };
}

export function dispatchMatchAction(
  state: MatchState,
  action: MatchAction,
  cardCatalog?: Map<string, CardDefinition>
): MatchState {
  switch (action.type) {
    case 'RESET':
      return createInitialMatchState(
        action.p1Loyalty,
        action.p2Loyalty,
        action.mode ?? state.mode
      );

    case 'SET_MODE': {
      if (action.mode === state.mode) return state;
      return createInitialMatchState(
        state.players.P1.loyalty,
        state.players.P2.loyalty,
        action.mode
      );
    }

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

    case 'START_MATCH': {
      const firstPlayer: PlayerId = action.firstPlayer ?? 'P1';
      const initialSeed = action.seed ?? 20261204;

      const p1Cards = buildDeckCards(action.p1Deck, cardCatalog);
      const p2Cards = buildDeckCards(action.p2Deck, cardCatalog);
      if (p1Cards.length === 0 || p2Cards.length === 0) {
        const msg = 'Both players need a non-empty deck from the loaded Card List to start a match.';
        return pushEvent({ ...state, lastError: msg }, 'SYSTEM', 'ERROR', msg);
      }

      const shuf1 = shuffleCards(p1Cards, initialSeed);
      const shuf2 = shuffleCards(p2Cards, shuf1.nextSeed);

      const p1 = createPlayerState('P1', 'Player 1', action.p1Deck.loyalty, {
        deckName: action.p1Deck.name,
        leadingOrder: action.p1Deck.leadingOrder,
        usesZal: action.p1Deck.usesZal,
        deck: shuf1.shuffled,
      });
      const p2 = createPlayerState('P2', 'Player 2', action.p2Deck.loyalty, {
        deckName: action.p2Deck.name,
        leadingOrder: action.p2Deck.leadingOrder,
        usesZal: action.p2Deck.usesZal,
        deck: shuf2.shuffled,
      });

      let next: MatchState = {
        mode: 'MATCH',
        stage: 'MULLIGAN',
        firstPlayer,
        winner: null,
        winReason: null,
        rngSeed: shuf2.nextSeed,
        turnNumber: 1,
        activePlayer: firstPlayer,
        priorityPlayer: firstPlayer,
        phase: 'S',
        players: { P1: p1, P2: p2 },
        replyChain: {
          active: false,
          speedFloor: 0,
          items: [],
          passedBy: [],
        },
        resolutionQueue: [],
        pendingPrompt: null,
        actionLog: [],
        lastError: null,
        nextInstanceSeq: 1,
        nextEventSeq: 1,
        history: [],
      };

      next = pushEvent(
        next,
        'SYSTEM',
        'INFO',
        `Game Start (GS): Both players set to ${STARTING_PLAYER_LIFE} HP. ${next.players[firstPlayer].name} goes first.`
      );

      const order: PlayerId[] = [firstPlayer, otherPlayer(firstPlayer)];
      for (const pid of order) {
        const p = next.players[pid];
        const hasL4 = Object.values(p.loyalty).some((v) => v >= 4);
        const zalPenalty = p.usesZal && hasL4 ? 1 : 0;
        const openingDraw = Math.max(1, OPENING_HAND_SIZE - zalPenalty);
        next = drawCardsForPlayer(
          next,
          pid,
          openingDraw,
          zalPenalty > 0 ? 'GS opening hand (Zal L4: -1 card)' : 'GS opening hand'
        );
      }

      next = pushEvent(
        next,
        firstPlayer,
        'INFO',
        `Mulligan (GS Use): ${next.players[firstPlayer].name} may select cards to shuffle back and redraw.`
      );

      return next;
    }

    case 'SUBMIT_MULLIGAN': {
      if (state.stage !== 'MULLIGAN') {
        const msg = 'Mulligans can only be submitted during the Game Start Mulligan stage.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }
      if (action.player !== state.priorityPlayer) {
        const msg = `Waiting on ${state.players[state.priorityPlayer].name} to submit their Mulligan first.`;
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const player = state.players[action.player];
      const uniqueIndices = Array.from(new Set(action.handIndices))
        .filter((idx) => Number.isInteger(idx) && idx >= 0 && idx < player.hand.length)
        .sort((a, b) => b - a);

      let next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
      };

      if (uniqueIndices.length > 0) {
        const keptHand = [...player.hand];
        const returned: CardDefinition[] = [];
        for (const idx of uniqueIndices) {
          returned.push(keptHand.splice(idx, 1)[0]);
        }
        const { shuffled, nextSeed } = shuffleCards([...player.deck, ...returned], next.rngSeed);
        next = {
          ...next,
          rngSeed: nextSeed,
          players: {
            ...next.players,
            [action.player]: {
              ...player,
              hand: keptHand,
              deck: shuffled,
              mulliganDone: true,
            },
          },
        };
        next = pushEvent(
          next,
          action.player,
          'INFO',
          `${player.name} mulliganed ${returned.length} card${returned.length > 1 ? 's' : ''} back into Deck.`
        );
        next = drawCardsForPlayer(next, action.player, returned.length, 'Mulligan redraw');
      } else {
        next = {
          ...next,
          players: {
            ...next.players,
            [action.player]: {
              ...player,
              mulliganDone: true,
            },
          },
        };
        next = pushEvent(
          next,
          action.player,
          'INFO',
          `${player.name} kept their opening hand of ${player.hand.length} cards.`
        );
      }

      const opp = otherPlayer(action.player);
      if (!next.players[opp].mulliganDone) {
        next = {
          ...next,
          priorityPlayer: opp,
        };
        return pushEvent(
          next,
          opp,
          'INFO',
          `Mulligan (GS Use): ${next.players[opp].name} may now select cards to mulligan.`
        );
      }

      next = {
        ...next,
        stage: 'ACTIVE',
      };
      return enterStartPhase(next, next.firstPlayer, 1, cardCatalog);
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
            leadingLoyaltyOrder: normalizeLeadingOrder(candidate, target.leadingLoyaltyOrder),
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

    case 'SET_LEADING_ORDER': {
      const target = state.players[action.player];
      const normalized = normalizeLeadingOrder(target.loyalty, action.order);
      return pushEvent(
        {
          ...state,
          history: snapshotHistory(state),
          lastError: null,
          players: {
            ...state.players,
            [action.player]: {
              ...target,
              leadingLoyaltyOrder: normalized,
            },
          },
        },
        action.player,
        'LOYALTY',
        `${target.name} set Leading Loyalty order: ${normalized.join(' > ') || 'None'}.`
      );
    }

    case 'SET_USES_ZAL': {
      const target = state.players[action.player];
      return {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: {
            ...target,
            usesZal: action.usesZal,
          },
        },
      };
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

    case 'ADJUST_LIFE': {
      if (state.stage === 'GAME_OVER') return state;
      const target = state.players[action.player];
      const nextLife = Math.max(0, target.life + action.delta);
      const nextMax = Math.max(target.maxLife, nextLife);
      let next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        players: {
          ...state.players,
          [action.player]: {
            ...target,
            life: nextLife,
            maxLife: nextMax,
          },
        },
      };
      next = pushEvent(
        next,
        action.player,
        'INFO',
        `${target.name} HP adjusted ${target.life} → ${nextLife}.`
      );
      if (nextLife <= 0) {
        next = markPlayerDefeated(next, action.player, `${target.name}'s HP reached 0.`);
      }
      return next;
    }

    case 'DRAW_CARD': {
      if (state.stage === 'GAME_OVER') return state;
      const withHistory: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
      };
      return drawCardsForPlayer(withHistory, action.player, action.count ?? 1, 'manual draw');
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
      if (state.stage === 'GAME_OVER') {
        const msg = 'Match is already over. Start a new match or Undo.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }
      if (state.pendingPrompt) {
        const msg = 'Resolve the pending effect prompt first.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }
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
        fromHand: false,
      };

      const withHistory: MatchState = {
        ...state,
        history: snapshotHistory(state),
      };
      const next = pushStackItem(withHistory, action.player, stackItem, newSpeedFloor);

      return pushEvent(
        next,
        action.player,
        isReply ? 'REPLY' : 'PLAY',
        isReply
          ? `${actorState.name} Replied with ${action.card.name} (SPD ${spd} → Speed Floor ${newSpeedFloor}). Priority passed to ${next.players[next.priorityPlayer].name}.`
          : `${actorState.name} played ${action.card.name} (SPD ${spd}) targeting ${action.row === 'front' ? 'Front' : 'Back'} Slot ${action.slotIndex + 1}. Speed Floor ${newSpeedFloor} (${actorState.name} may Reply first or Pass).`
      );
    }

    case 'PLAY_FROM_HAND': {
      if (state.stage !== 'ACTIVE') {
        const msg = 'Cards can only be played from hand during an active match.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }
      if (state.pendingPrompt) {
        const msg = 'Resolve the pending prompt before playing cards.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const actorState = state.players[action.player];
      if (action.handIndex < 0 || action.handIndex >= actorState.hand.length) {
        const msg = 'Selected hand card is no longer in hand.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const handCard = actorState.hand[action.handIndex];
      let cardToPlay = handCard;

      if (action.playFutureSide) {
        if ((actorState.loyalty.Chronites ?? 0) < 2) {
          const msg = 'Chronites L2+ is required to play the Future side of a card from hand.';
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
        if (
          handCard.faction !== 'Chronites' ||
          !handCard.linkedCardId ||
          !cardCatalog?.has(handCard.linkedCardId)
        ) {
          const msg = `${handCard.name} does not have a linked Chronites Future face.`;
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
        cardToPlay = cardCatalog.get(handCard.linkedCardId)!;
      }

      const isReply = state.replyChain.active;
      const isNormalTiming =
        !isReply &&
        action.player === state.activePlayer &&
        (state.phase === 'G' || state.phase === 'R');

      if (!isNormalTiming) {
        if (action.player !== state.priorityPlayer) {
          const msg = `Priority belongs to ${state.players[state.priorityPlayer].name}.`;
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
        if (!isCardRepliable(cardToPlay)) {
          const msg = isReply
            ? `${cardToPlay.name} is not a Repliable/(Re) card and cannot be played onto a Reply Chain.`
            : `${cardToPlay.name} can only be played during your Group (G) or Regroup (R) phase (requires Repliable/(Re) to play now).`;
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
      }

      const cardLegality = validateCardPlay(
        cardToPlay,
        actorState,
        action.row,
        action.slotIndex,
        { fromHand: true }
      );
      if (!cardLegality.legal) {
        const reason = cardLegality.reason ?? 'Card play is illegal.';
        return pushEvent({ ...state, lastError: reason }, action.player, 'ERROR', reason);
      }

      const spd = getEffectiveSpd(cardToPlay, actorState.loyalty);
      const speedCheck = canReplyWithSpeed(state, spd);
      if (!speedCheck.legal) {
        const reason = speedCheck.reason ?? 'Speed Floor violation.';
        return pushEvent({ ...state, lastError: reason }, action.player, 'ERROR', reason);
      }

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

      const loyaltyInfo = validateLoyalty(actorState.loyalty);
      const parsedCost = parseCardCost(cardToPlay, loyaltyInfo.zalTax);

      let cnFromPool = 0;
      let requiredHandDiscards = 0;
      if (cardToPlay.faction === 'Chronites' && parsedCost.chroniteCn > 0) {
        cnFromPool = Math.min(actorState.resources.chroniteCn, parsedCost.chroniteCn);
        requiredHandDiscards = parsedCost.chroniteCn - cnFromPool;
      } else if (cardToPlay.faction === 'Zal' && (parsedCost.zalTax ?? 0) > 0) {
        requiredHandDiscards = parsedCost.zalTax!;
      }

      const availableOtherIndices = actorState.hand
        .map((_, idx) => idx)
        .filter((idx) => idx !== action.handIndex);

      let discardIndices: number[] = [];
      if (requiredHandDiscards > 0) {
        if (action.discardCostIndices) {
          const cleaned = Array.from(new Set(action.discardCostIndices)).filter(
            (idx) => idx !== action.handIndex && idx >= 0 && idx < actorState.hand.length
          );
          if (cleaned.length !== requiredHandDiscards) {
            const msg = `${cardToPlay.name} requires discarding ${requiredHandDiscards} other card${requiredHandDiscards > 1 ? 's' : ''} from hand as cost.`;
            return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
          }
          discardIndices = cleaned;
        } else {
          if (availableOtherIndices.length < requiredHandDiscards) {
            const msg = `${cardToPlay.name} requires discarding ${requiredHandDiscards} card${requiredHandDiscards > 1 ? 's' : ''} from hand (only ${availableOtherIndices.length} other card${availableOtherIndices.length === 1 ? '' : 's'} available).`;
            return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
          }
          discardIndices = availableOtherIndices.slice(-requiredHandDiscards);
        }
      }

      const removeSet = new Set<number>([action.handIndex, ...discardIndices]);
      const nextHand = actorState.hand.filter((_, idx) => !removeSet.has(idx));
      const costDiscardedCards = discardIndices.map((idx) => actorState.hand[idx]);
      const nextDiscard = [...costDiscardedCards.reverse(), ...actorState.discard];

      const nextResources: PlayerResources = {
        ...actorState.resources,
        machinePower: Math.max(0, actorState.resources.machinePower - parsedCost.machinePower),
        arenaCheers: Math.max(0, actorState.resources.arenaCheers - parsedCost.arenaCheers),
        arenaBoos: Math.max(0, actorState.resources.arenaBoos - parsedCost.arenaBoos),
        sorcererMp: Math.max(0, actorState.resources.sorcererMp - parsedCost.sorcererMp),
        chroniteCn: Math.max(0, actorState.resources.chroniteCn - cnFromPool),
      };

      const newSpeedFloor = isReply ? Math.max(state.replyChain.speedFloor, spd) : spd;
      const stackItem: StackItem = {
        kind: 'PLAY_CARD',
        id: `stack-${state.nextEventSeq}`,
        actor: action.player,
        card: cardToPlay,
        targetRow: action.row,
        targetSlotIndex: action.slotIndex,
        spd,
        isReply,
        fromHand: true,
      };

      const withUpdatedPlayer: MatchState = {
        ...state,
        history: snapshotHistory(state),
        players: {
          ...state.players,
          [action.player]: {
            ...actorState,
            hand: nextHand,
            discard: nextDiscard,
            resources: nextResources,
            reanimatorHandPlaysThisTurn:
              cardToPlay.faction === 'Reanimators'
                ? actorState.reanimatorHandPlaysThisTurn + 1
                : actorState.reanimatorHandPlaysThisTurn,
          },
        },
      };

      const next = pushStackItem(withUpdatedPlayer, action.player, stackItem, newSpeedFloor);
      const costNote =
        costDiscardedCards.length > 0
          ? ` (discarded ${costDiscardedCards.map((c) => c.name).join(', ')} to pay ${cardToPlay.cost})`
          : '';

      return pushEvent(
        next,
        action.player,
        isReply ? 'REPLY' : 'PLAY',
        isReply
          ? `${actorState.name} Replied from hand with ${cardToPlay.name}${costNote} (SPD ${spd} → Speed Floor ${newSpeedFloor}). Priority passed to ${next.players[next.priorityPlayer].name}.`
          : `${actorState.name} played ${cardToPlay.name} from hand${costNote} (SPD ${spd}) targeting ${action.row === 'front' ? 'Front' : 'Back'} Slot ${action.slotIndex + 1}. Speed Floor ${newSpeedFloor} (${actorState.name} may Reply first or Pass).`
      );
    }

    case 'ACTIVATE_BOARD_ABILITY': {
      if (state.stage !== 'ACTIVE') {
        const msg = 'Card abilities can only be activated during an active match.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }
      if (state.pendingPrompt) {
        const msg = 'Resolve the pending prompt before activating card abilities.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const found = findBoardInstance(state, action.instanceId);
      if (!found || found.playerId !== action.player) {
        const msg = 'You can only activate abilities on cards you control.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const abilities = getBoardAbilitiesForCard(found.instance.card);
      const ability = abilities.find((a) => a.abilityId === action.abilityId);
      if (!ability) {
        const msg = `Ability "${action.abilityId}" not found on ${found.instance.card.name}.`;
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const isReply = state.replyChain.active;
      if (isReply) {
        if (action.player !== state.priorityPlayer) {
          const msg = `Priority belongs to ${state.players[state.priorityPlayer].name}.`;
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
        if (!ability.repliable) {
          const msg = `${found.instance.card.name} (${ability.label}) is not Repliable.`;
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
      } else if (state.mode === 'MATCH') {
        if (action.player !== state.activePlayer && !ability.repliable) {
          const msg = 'Non-Repliable abilities can only be activated during your own turn.';
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
        if (!ability.allowedPhases.includes(state.phase)) {
          const msg = `${ability.label} is only legal during phase(s): ${ability.allowedPhases.join('/')}.`;
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
      }

      const actor = state.players[action.player];
      const spd = getEffectiveSpd(found.instance.card, actor.loyalty);
      const speedCheck = canReplyWithSpeed(state, spd);
      if (!speedCheck.legal) {
        const msg = speedCheck.reason ?? 'Speed Floor violation.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      if (ability.activationType === 'EXH' && found.instance.exhausted) {
        const msg = `${found.instance.card.name} is already exhausted.`;
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const optKey = `ability:${found.instance.instanceId}:${ability.abilityId}`;
      if (ability.opt && (actor.optUsed[optKey] ?? 0) >= 1) {
        const msg = `${found.instance.card.name} (${ability.label}) is Once Per Turn (OPT).`;
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      let next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
      };

      if (ability.activationType === 'EXH') {
        next = updateBoardInstance(next, found.instance.instanceId, (inst) => ({
          ...inst,
          exhausted: true,
        }));
      }

      if (ability.opt) {
        const latestActor = next.players[action.player];
        next = {
          ...next,
          players: {
            ...next.players,
            [action.player]: {
              ...latestActor,
              optUsed: { ...latestActor.optUsed, [optKey]: 1 },
            },
          },
        };
      }

      const newFloor = isReply ? Math.max(state.replyChain.speedFloor, spd) : spd;
      const stackItem: StackItem = {
        kind: 'ACTIVATE_CARD_EFFECT',
        id: `stack-${state.nextEventSeq}`,
        actor: action.player,
        sourceCard: found.instance.card,
        sourceInstanceId: found.instance.instanceId,
        abilityId: ability.abilityId,
        label: ability.label,
        spd,
        ops: ability.ops,
      };

      next = pushStackItem(next, action.player, stackItem, newFloor);
      return pushEvent(
        next,
        action.player,
        isReply ? 'REPLY' : 'PLAY',
        `${actor.name} activated ${found.instance.card.name} — ${ability.label} (SPD ${spd}, Speed Floor ${newFloor}).`
      );
    }

    case 'ACTIVATE_HAND_ABILITY': {
      if (state.stage !== 'ACTIVE') {
        const msg = 'Hand abilities can only be activated during an active match.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }
      if (state.pendingPrompt) {
        const msg = 'Resolve the pending prompt before activating hand abilities.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const actor = state.players[action.player];
      if (action.handIndex < 0 || action.handIndex >= actor.hand.length) {
        const msg = 'Selected card is no longer in hand.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const card = actor.hand[action.handIndex];
      const abilities = getHandAbilitiesForCard(card);
      const ability = abilities.find((a) => a.abilityId === action.abilityId);
      if (!ability) {
        const msg = `Hand ability "${action.abilityId}" not found on ${card.name}.`;
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      // Loyalty check for hand card activation
      if (card.faction !== 'Zal') {
        const declared = actor.loyalty[card.faction] ?? 0;
        const req = card.loyaltyLevel ?? 0;
        if (req > declared) {
          const msg = `Requires ${card.faction} Loyalty ${req} (declared: ${declared}).`;
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
      }

      const isReply = state.replyChain.active;
      if (isReply) {
        if (action.player !== state.priorityPlayer) {
          const msg = `Priority belongs to ${state.players[state.priorityPlayer].name}.`;
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
        if (!ability.repliable) {
          const msg = `${card.name} (${ability.label}) is not Repliable.`;
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
      } else if (state.mode === 'MATCH') {
        if (action.player !== state.activePlayer && !ability.repliable) {
          const msg = `${card.name} (${ability.label}) requires your turn.`;
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
        if (!ability.allowedPhases.includes(state.phase)) {
          const msg = `${ability.label} is only legal during phase(s): ${ability.allowedPhases.join('/')}.`;
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
      }

      const spd = getEffectiveSpd(card, actor.loyalty);
      const speedCheck = canReplyWithSpeed(state, spd);
      if (!speedCheck.legal) {
        const msg = speedCheck.reason ?? 'Speed Floor violation.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const nextHand = actor.hand.filter((_, i) => i !== action.handIndex);
      let nextDiscard = actor.discard;
      let nextOblivion = actor.oblivion;
      let nextDeck = actor.deck;

      if (ability.handCost === 'DISCARD_SELF') {
        nextDiscard = [card, ...actor.discard];
      } else if (ability.handCost === 'OBLITERATE_SELF') {
        nextOblivion = [card, ...actor.oblivion];
      } else if (ability.handCost === 'OBLITERATE_SELF_AND_MILL_1') {
        if (actor.deck.length === 0) {
          const msg = `${card.name} requires obliterating the top card of your deck, but your deck is empty.`;
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
        const [topCard, ...restDeck] = actor.deck;
        nextDeck = restDeck;
        nextOblivion = [topCard, card, ...actor.oblivion];
      }

      const newFloor = isReply ? Math.max(state.replyChain.speedFloor, spd) : spd;
      const stackItem: StackItem = {
        kind: 'ACTIVATE_CARD_EFFECT',
        id: `stack-${state.nextEventSeq}`,
        actor: action.player,
        sourceCard: card,
        sourceInstanceId: null,
        abilityId: ability.abilityId,
        label: ability.label,
        spd,
        ops: ability.ops,
      };

      const withCostPaid: MatchState = {
        ...state,
        history: snapshotHistory(state),
        players: {
          ...state.players,
          [action.player]: {
            ...actor,
            hand: nextHand,
            deck: nextDeck,
            discard: nextDiscard,
            oblivion: nextOblivion,
          },
        },
      };

      const next = pushStackItem(withCostPaid, action.player, stackItem, newFloor);
      return pushEvent(
        next,
        action.player,
        isReply ? 'REPLY' : 'PLAY',
        `${actor.name} activated ${card.name} from hand — ${ability.label} (SPD ${spd}, Speed Floor ${newFloor}).`
      );
    }

    case 'RESOLVE_EFFECT_PROMPT': {
      const prompt = state.pendingPrompt;
      if (!prompt || prompt.kind === 'DISCARD_TO_HAND_LIMIT') {
        const msg = 'No card effect prompt is currently active.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }
      if (action.player !== prompt.player) {
        const msg = `Waiting on ${state.players[prompt.player].name} to respond to the effect prompt.`;
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      if (prompt.kind === 'CHOOSE_OPTION') {
        const idx = action.selectedOptionIndex ?? -1;
        if (idx < 0 || idx >= prompt.options.length) {
          const msg = 'Select a valid option.';
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
        const chosen = prompt.options[idx];
        const cleared: MatchState = {
          ...state,
          history: snapshotHistory(state),
          lastError: null,
          pendingPrompt: null,
        };
        const logged = pushEvent(
          cleared,
          action.player,
          'EFFECT',
          `${prompt.context.sourceCard.name}: chose "${chosen.label}".`
        );
        return runEffectOps(
          logged,
          [...chosen.ops, ...prompt.remainingOps],
          prompt.context,
          cardCatalog
        );
      }

      // CHOOSE_TARGETS
      const ids = Array.from(new Set(action.selectedTargetIds ?? []));
      if (ids.length < prompt.minTargets || ids.length > prompt.maxTargets) {
        const msg =
          prompt.minTargets === prompt.maxTargets
            ? `Select exactly ${prompt.minTargets} target${prompt.minTargets > 1 ? 's' : ''}.`
            : `Select between ${prompt.minTargets} and ${prompt.maxTargets} targets.`;
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const candidateMap = new Map(prompt.candidates.map((c) => [c.id, c]));
      const refs: TargetRef[] = [];
      for (const id of ids) {
        const cand = candidateMap.get(id);
        if (!cand) {
          const msg = `Invalid target selection "${id}".`;
          return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
        }
        refs.push(cand.ref);
      }

      const cleared: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        pendingPrompt: null,
      };
      const applied = applyTargetedEffectOp(cleared, prompt.activeOp, refs, prompt.context);
      return runEffectOps(applied, prompt.remainingOps, prompt.context, cardCatalog);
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

      const actorState = state.players[action.player];
      const actorSlots =
        foundAttacker.row === 'front' ? [...actorState.frontSlots] : [...actorState.backSlots];
      actorSlots[foundAttacker.slotIndex] = { ...foundAttacker.instance, exhausted: true };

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

      const withExhausted: MatchState = {
        ...state,
        history: snapshotHistory(state),
        players: {
          ...state.players,
          [action.player]: {
            ...actorState,
            frontSlots: foundAttacker.row === 'front' ? actorSlots : actorState.frontSlots,
            backSlots: foundAttacker.row === 'back' ? actorSlots : actorState.backSlots,
          },
        },
      };

      const next = pushStackItem(withExhausted, action.player, stackItem, newFloor);

      return pushEvent(
        next,
        action.player,
        'COMBAT',
        `${actorState.name} exhausted ${foundAttacker.instance.card.name} to attack ${targetName} (SPD ${spd}, Speed Floor ${newFloor}). ${next.players[next.priorityPlayer].name} has Reply priority.`
      );
    }

    case 'ACTIVATE_FACTION_RULE': {
      if (state.stage !== 'ACTIVE') {
        const msg = 'Faction rules can only be activated during an active match.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }
      if (state.pendingPrompt) {
        const msg = 'Resolve the pending prompt first.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }
      if (state.replyChain.active) {
        const msg = 'Faction (Use) rules cannot be activated during an active Reply Chain.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }
      if (action.player !== state.activePlayer) {
        const msg = 'Faction phase (Use) rules can only be activated during your own turn.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const actor = state.players[action.player];
      const usedCount = actor.optUsed[action.ruleId] ?? 0;
      const nextActor = { ...actor };
      let label = '';

      switch (action.ruleId) {
        case 'KINGDOM_S_LEVEL_UP': {
          if (state.phase !== 'S') {
            return pushEvent({ ...state, lastError: 'Kingdom L2 S (Use) is only legal during Start (S) phase.' }, action.player, 'ERROR', 'Kingdom L2 S (Use) is only legal during Start (S) phase.');
          }
          if ((actor.loyalty.Kingdom ?? 0) < 2) {
            return pushEvent({ ...state, lastError: 'Requires Kingdom Loyalty 2+.' }, action.player, 'ERROR', 'Requires Kingdom Loyalty 2+.');
          }
          if (usedCount >= 1) {
            return pushEvent({ ...state, lastError: 'Kingdom L2 S (Use) is Once Per Turn (OPT).' }, action.player, 'ERROR', 'Kingdom L2 S (Use) is Once Per Turn (OPT).');
          }
          nextActor.optUsed = { ...actor.optUsed, [action.ruleId]: usedCount + 1 };
          label = 'Kingdom L2 S (Use): +1 LV (skip Draw & Battles)';
          break;
        }
        case 'KINGDOM_E_DISCARD_LEVEL': {
          if (state.phase !== 'E') {
            return pushEvent({ ...state, lastError: 'Kingdom E (Use) is only legal during End (E) phase.' }, action.player, 'ERROR', 'Kingdom E (Use) is only legal during End (E) phase.');
          }
          if ((actor.loyalty.Kingdom ?? 0) < 1) {
            return pushEvent({ ...state, lastError: 'Requires Kingdom Loyalty 1+.' }, action.player, 'ERROR', 'Requires Kingdom Loyalty 1+.');
          }
          if (actor.kingdomLeveledThisTurn) {
            return pushEvent({ ...state, lastError: 'You already increased your Kingdom LV this turn.' }, action.player, 'ERROR', 'You already increased your Kingdom LV this turn.');
          }
          if (usedCount >= 1) {
            return pushEvent({ ...state, lastError: 'Kingdom E (Use) is Once Per Turn (OPT).' }, action.player, 'ERROR', 'Kingdom E (Use) is Once Per Turn (OPT).');
          }
          const idx =
            action.discardHandIndex ??
            actor.hand.findIndex(
              (c) =>
                c.faction === 'Kingdom' &&
                (parseKingdomLevelCost(c.cost) ?? 0) >= actor.resources.kingdomLv
            );
          if (idx < 0 || idx >= actor.hand.length) {
            const msg = `Requires discarding a Kingdom card with LV >= ${actor.resources.kingdomLv} from hand.`;
            return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
          }
          const card = actor.hand[idx];
          const cardLv = card.faction === 'Kingdom' ? parseKingdomLevelCost(card.cost) ?? 0 : 0;
          if (cardLv < actor.resources.kingdomLv) {
            const msg = `${card.name} does not have LV >= ${actor.resources.kingdomLv}.`;
            return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
          }
          nextActor.hand = actor.hand.filter((_, i) => i !== idx);
          nextActor.discard = [card, ...actor.discard];
          nextActor.optUsed = { ...actor.optUsed, [action.ruleId]: usedCount + 1 };
          label = `Kingdom E (Use): Discard ${card.name} → +1 LV`;
          break;
        }
        case 'MACHINES_S_GENERATE': {
          if (state.phase !== 'S') {
            return pushEvent({ ...state, lastError: 'Machines S (Use) is only legal during Start (S) phase.' }, action.player, 'ERROR', 'Machines S (Use) is only legal during Start (S) phase.');
          }
          if ((actor.loyalty.Machines ?? 0) < 1) {
            return pushEvent({ ...state, lastError: 'Requires Machines Loyalty 1+.' }, action.player, 'ERROR', 'Requires Machines Loyalty 1+.');
          }
          if (usedCount >= 1) {
            return pushEvent({ ...state, lastError: 'Machines S (Use) is Once Per Turn (OPT).' }, action.player, 'ERROR', 'Machines S (Use) is Once Per Turn (OPT).');
          }
          nextActor.optUsed = { ...actor.optUsed, [action.ruleId]: usedCount + 1 };
          label = 'Machines S (Use): +1 Material & +4 Power';
          break;
        }
        case 'ARENA_GR_BOOS_TO_CHEER': {
          if (state.phase !== 'G' && state.phase !== 'R') {
            return pushEvent({ ...state, lastError: 'Arena G/R (Use) is only legal during Group or Regroup.' }, action.player, 'ERROR', 'Arena G/R (Use) is only legal during Group or Regroup.');
          }
          if ((actor.loyalty.Arena ?? 0) < 1) {
            return pushEvent({ ...state, lastError: 'Requires Arena Loyalty 1+.' }, action.player, 'ERROR', 'Requires Arena Loyalty 1+.');
          }
          const maxUses = (actor.loyalty.Arena ?? 0) >= 2 ? 2 : 1;
          const totalConversions =
            (actor.optUsed['ARENA_GR_BOOS_TO_CHEER'] ?? 0) +
            (actor.optUsed['ARENA_GR_CHEERS_TO_BOO'] ?? 0);
          if (totalConversions >= maxUses) {
            return pushEvent({ ...state, lastError: `Arena G/R conversion limit reached (${maxUses}/turn).` }, action.player, 'ERROR', `Arena G/R conversion limit reached (${maxUses}/turn).`);
          }
          if (actor.resources.arenaBoos < 2) {
            return pushEvent({ ...state, lastError: 'Requires 2 Boos to convert into 1 Cheer.' }, action.player, 'ERROR', 'Requires 2 Boos to convert into 1 Cheer.');
          }
          nextActor.resources = { ...actor.resources, arenaBoos: actor.resources.arenaBoos - 2 };
          nextActor.optUsed = { ...actor.optUsed, [action.ruleId]: usedCount + 1 };
          label = 'Arena G/R (Use): 2 Boos → +1 Cheer';
          break;
        }
        case 'ARENA_GR_CHEERS_TO_BOO': {
          if (state.phase !== 'G' && state.phase !== 'R') {
            return pushEvent({ ...state, lastError: 'Arena G/R (Use) is only legal during Group or Regroup.' }, action.player, 'ERROR', 'Arena G/R (Use) is only legal during Group or Regroup.');
          }
          if ((actor.loyalty.Arena ?? 0) < 1) {
            return pushEvent({ ...state, lastError: 'Requires Arena Loyalty 1+.' }, action.player, 'ERROR', 'Requires Arena Loyalty 1+.');
          }
          const maxUses = (actor.loyalty.Arena ?? 0) >= 2 ? 2 : 1;
          const totalConversions =
            (actor.optUsed['ARENA_GR_BOOS_TO_CHEER'] ?? 0) +
            (actor.optUsed['ARENA_GR_CHEERS_TO_BOO'] ?? 0);
          if (totalConversions >= maxUses) {
            return pushEvent({ ...state, lastError: `Arena G/R conversion limit reached (${maxUses}/turn).` }, action.player, 'ERROR', `Arena G/R conversion limit reached (${maxUses}/turn).`);
          }
          if (actor.resources.arenaCheers < 2) {
            return pushEvent({ ...state, lastError: 'Requires 2 Cheers to convert into 1 Boo.' }, action.player, 'ERROR', 'Requires 2 Cheers to convert into 1 Boo.');
          }
          nextActor.resources = { ...actor.resources, arenaCheers: actor.resources.arenaCheers - 2 };
          nextActor.optUsed = { ...actor.optUsed, [action.ruleId]: usedCount + 1 };
          label = 'Arena G/R (Use): 2 Cheers → +1 Boo';
          break;
        }
      }

      const stackItem: StackItem = {
        kind: 'ACTIVATE_FACTION_RULE',
        id: `stack-${state.nextEventSeq}`,
        actor: action.player,
        ruleId: action.ruleId,
        label,
        spd: 0,
      };

      const withUpdated: MatchState = {
        ...state,
        history: snapshotHistory(state),
        players: {
          ...state.players,
          [action.player]: nextActor,
        },
      };

      const next = pushStackItem(withUpdated, action.player, stackItem, 0);
      return pushEvent(
        next,
        action.player,
        'PLAY',
        `${actor.name} activated ${label} (SPD 0). ${actor.name} may Reply first or Pass.`
      );
    }

    case 'RESOLVE_HAND_LIMIT_DISCARD': {
      if (!state.pendingPrompt || state.pendingPrompt.kind !== 'DISCARD_TO_HAND_LIMIT') {
        const msg = 'No hand-limit discard is currently required.';
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }
      if (action.player !== state.pendingPrompt.player) {
        const msg = `Waiting on ${state.players[state.pendingPrompt.player].name} to discard down to hand limit.`;
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const player = state.players[action.player];
      const uniqueIndices = Array.from(new Set(action.handIndices)).filter(
        (idx) => Number.isInteger(idx) && idx >= 0 && idx < player.hand.length
      );

      if (uniqueIndices.length !== state.pendingPrompt.requiredCount) {
        const msg = `Select exactly ${state.pendingPrompt.requiredCount} card${state.pendingPrompt.requiredCount > 1 ? 's' : ''} to discard down to ${state.pendingPrompt.handLimit}.`;
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
      }

      const removeSet = new Set(uniqueIndices);
      const discarded = uniqueIndices.map((idx) => player.hand[idx]);
      const keptHand = player.hand.filter((_, idx) => !removeSet.has(idx));

      let next: MatchState = {
        ...state,
        history: snapshotHistory(state),
        lastError: null,
        pendingPrompt: null,
        players: {
          ...state.players,
          [action.player]: {
            ...player,
            hand: keptHand,
            discard: [...discarded.reverse(), ...player.discard],
          },
        },
      };

      next = pushEvent(
        next,
        action.player,
        'INFO',
        `End phase Step 30: ${player.name} discarded ${discarded.map((c) => c.name).join(', ')} down to ${keptHand.length} cards.`
      );

      return finalizeEndPhaseAndStartNextTurn(next, cardCatalog);
    }

    case 'PASS_PRIORITY': {
      if (state.stage !== 'ACTIVE' || state.pendingPrompt) return state;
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

      if (action.player !== state.priorityPlayer) {
        const msg = `Priority currently belongs to ${state.players[state.priorityPlayer].name}.`;
        return pushEvent({ ...state, lastError: msg }, action.player, 'ERROR', msg);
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
      if (state.stage !== 'ACTIVE') {
        const msg = 'Cannot advance phase outside an active match.';
        return pushEvent({ ...state, lastError: msg }, 'SYSTEM', 'ERROR', msg);
      }
      if (state.pendingPrompt) {
        const msg = 'Resolve the pending prompt before advancing.';
        return pushEvent({ ...state, lastError: msg }, 'SYSTEM', 'ERROR', msg);
      }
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
        next = revertTemporaryModifiers(next, nextPhase);
        next = { ...next, phase: nextPhase, priorityPlayer: state.activePlayer };
        next = pushEvent(
          next,
          state.activePlayer,
          'INFO',
          `Advanced to ${PHASE_LABELS[nextPhase]} (${next.players[state.activePlayer].name}).`
        );

        // Draw phase (D) entry hooks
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
              if ((ap.loyalty.Machines ?? 0) >= 3) drawCount += 1;
              if ((ap.loyalty.Arena ?? 0) >= 3) drawCount += 1;
              if ((ap.loyalty.Chronites ?? 0) >= 2) drawCount += 1;
              if ((ap.loyalty.Sorcerers ?? 0) >= 3) drawCount -= 1;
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

          if (
            next.stage !== 'GAME_OVER' &&
            (next.players[state.activePlayer].loyalty.Chronites ?? 0) >= 2
          ) {
            next = resolveZeroDurForPlayer(next, state.activePlayer, cardCatalog);
          }

          // Fire board cards' D (Auto) triggers (e.g. Wealth)
          if (next.stage !== 'GAME_OVER') {
            next = runBoardPhaseAutoEffects(next, state.activePlayer, 'D', cardCatalog);
          }
        }

        // End phase (E) entry hooks: Step 27 E (Auto)
        if (nextPhase === 'E') {
          const ap = next.players[state.activePlayer];
          // Kingdom E (Auto): Level up if played card >= current LV (stacks with S Use double-level!)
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

          const apLatest = next.players[state.activePlayer];
          if (
            (apLatest.loyalty.Arena ?? 0) >= 1 &&
            (apLatest.resources.arenaCheers > 0 || apLatest.resources.arenaBoos > 0)
          ) {
            next = {
              ...next,
              players: {
                ...next.players,
                [state.activePlayer]: {
                  ...apLatest,
                  resources: {
                    ...apLatest.resources,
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
              `Arena E (Auto): Cleared unused Cheers & Boos for ${apLatest.name}.`
            );
          }

          // Fire board cards' E (Auto) triggers (e.g. Farmstead, Elder Chronite)
          if (next.stage !== 'GAME_OVER') {
            next = runBoardPhaseAutoEffects(next, state.activePlayer, 'E', cardCatalog);
          }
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
  }
}
