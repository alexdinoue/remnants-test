import {
  findBoardInstance,
  findOrExpandOverflowSlot,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  hasOutsideFieldPlayDiscardTax,
  isBoardCardInactive,
  isSlotLocked,
  makeBoardInstance,
  normalizePlayerBoardSlots,
  orphanCardsForPlayer,
  otherPlayer,
  payOutsideFieldPlayDiscardTax,
  pushEvent,
  removeFromShelterLists,
  revertCardToOriginalFace,
  sendCardToDiscard,
  updateBoardInstance,
} from '../board';
import { getCardScript, getEffectiveHooksForInstance } from './index';
import {
  applyDamageToBoardCard,
  applyDamageToPlayer,
  awardArenaCrowdOnDestruction,
  checkAttachedMpEmptyHook,
  destroyBoardCardByInstanceId,
  obliterateBoardCardByInstanceId,
  releaseBanishedUnder,
} from '../damage';
import { collectTargetCandidates } from '../effects';
import { runEffectOps } from '../effectRunner';
import { applyTargetedEffectOp } from '../targetedEffects';
import { getEffectiveFactionTier, hasFactionAccess } from '../factionAccess';
import {
  cardHasFaction,
  cardMatchesName,
  doesCardIgnoreSlotLimit,
  doesInstanceIgnoreSlotLimit,
  getRowSlotCapacity,
  instIsBuilding,
  instIsMinion,
  instIsSpell,
  isMinionCard,
} from '../factions';
import {
  allocatePowerToStores,
  canConvertCardToDrone,
  deployDroneFromCard,
  findControlledDrones,
  getTotalAvailableMachinePowerInState,
  grantMachinePower,
  playTopDeckAsDrone,
  rescueStorePowerOnLeave,
  resolveDiscardCardAsDroneAtIndex,
  spendAvailableMachinePower,
} from '../machines';
import type {
  BoardCardInstance,
  BoardRow,
  CardDefinition,
  CardHooks,
  CardScriptDefinition,
  CustomOpHandler,
  EffectOp,
  MatchState,
  PlayerId,
  PromptCandidate,
  StackItem,
} from '../types';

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

function makeStoreHooks(capacity: number): Pick<CardHooks, 'getStoreCapacity' | 'onBeforeLeaveField'> {
  return {
    getStoreCapacity: () => capacity,
    onBeforeLeaveField: ({ state, self, owner, reason }) =>
      rescueStorePowerOnLeave(state, self, owner, reason),
  };
}

function getAlteredStats(
  state: MatchState,
  inst: BoardCardInstance
): Array<'ATK' | 'HP' | 'DUR'> {
  const altered: Array<'ATK' | 'HP' | 'DUR'> = [];
  const printedAtk =
    inst.card.atk !== null ? inst.card.atk + (inst.card.permAtkBonus ?? 0) : null;
  const printedHp =
    inst.card.hp !== null ? inst.card.hp + (inst.card.permHpBonus ?? 0) : null;
  const printedDur = inst.card.dur;

  if (
    printedAtk !== null &&
    (getEffectiveBoardAtk(state, inst.controller, inst) !== printedAtk ||
      inst.currentAtk !== printedAtk ||
      inst.tempAtkDeltaUntilEot !== 0 ||
      inst.tempAtkDeltaUntilCombatEnd !== 0 ||
      inst.tempAtkRestore !== null)
  ) {
    altered.push('ATK');
  }
  if (printedHp !== null && (inst.currentHp !== printedHp || inst.maxHp !== printedHp)) {
    altered.push('HP');
  }
  if (printedDur !== null && inst.currentDur !== printedDur) {
    altered.push('DUR');
  }
  return altered;
}

function resetSingleStatOnInstance(
  state: MatchState,
  instanceId: string,
  stat: 'ATK' | 'HP' | 'DUR',
  sourceName: string,
  actor: PlayerId
): MatchState {
  const found = findBoardInstance(state, instanceId);
  if (!found) return state;
  const inst = found.instance;
  let next = state;
  if (stat === 'ATK' && inst.card.atk !== null) {
    const printedAtk = inst.card.atk + (inst.card.permAtkBonus ?? 0);
    next = updateBoardInstance(next, instanceId, (cur) => ({
      ...cur,
      currentAtk: printedAtk,
      tempAtkRestore: null,
      tempAtkDeltaUntilEot: 0,
      tempAtkDeltaUntilCombatEnd: 0,
    }));
    next = pushEvent(
      next,
      actor,
      'EFFECT',
      `${sourceName}: reset ${inst.card.name}'s ATK to ${printedAtk}.`
    );
  } else if (stat === 'HP' && inst.card.hp !== null) {
    const printedHp = inst.card.hp + (inst.card.permHpBonus ?? 0);
    next = updateBoardInstance(next, instanceId, (cur) => ({
      ...cur,
      currentHp: printedHp,
      maxHp: printedHp,
      customCounters: { ...cur.customCounters, tempHpUntilStart: 0 },
    }));
    next = pushEvent(
      next,
      actor,
      'EFFECT',
      `${sourceName}: reset ${inst.card.name}'s HP to ${printedHp}.`
    );
  } else if (stat === 'DUR' && inst.card.dur !== null) {
    const printedDur = inst.card.dur;
    next = updateBoardInstance(next, instanceId, (cur) => ({
      ...cur,
      currentDur: printedDur,
    }));
    next = pushEvent(
      next,
      actor,
      'EFFECT',
      `${sourceName}: reset ${inst.card.name}'s DUR to ${printedDur}.`
    );
  }
  return next;
}

function getAllowedRows(card: CardDefinition): BoardRow[] {
  switch (card.region) {
    case 'Front':
    case 'Future':
      return ['front'];
    case 'Back':
    case 'Past':
      return ['back'];
    case 'Any':
    case 'None':
      return ['front', 'back'];
  }
}

function findOpenReplaySlot(
  state: MatchState,
  playerId: PlayerId,
  card: CardDefinition
): { row: BoardRow; slotIndex: number } | null {
  const p = state.players[playerId];
  const rows = getAllowedRows(card);
  for (const row of rows) {
    if (doesCardIgnoreSlotLimit(card, row)) {
      const ov = findOrExpandOverflowSlot(state, playerId, row);
      return { row, slotIndex: ov.slotIndex };
    }
    const slots = row === 'front' ? p.frontSlots : p.backSlots;
    const cap = getRowSlotCapacity(state, p, row);
    const nonIgnoredOccupied = slots.filter(
      (s) => s !== null && !doesInstanceIgnoreSlotLimit(s, row)
    ).length;
    if (nonIgnoredOccupied >= cap) continue;
    for (let i = 0; i < cap; i++) {
      if ((slots[i] ?? null) === null && !isSlotLocked(state, playerId, row, i)) {
        return { row, slotIndex: i };
      }
    }
  }
  return null;
}

function isSpellDestroyedOrObliteratedGuard(inst: BoardCardInstance | null | undefined): boolean {
  return Boolean(inst && !isBoardCardInactive(inst));
}

function buildDestructionProtocolCandidates(
  state: MatchState,
  actor: PlayerId,
  sourceCard: CardDefinition,
  sourceInstanceId: string | null
): PromptCandidate[] {
  const ctx = { actor, sourceCard, sourceInstanceId };
  const oppBoardWithHp = collectTargetCandidates(state, 'OPPONENT_BOARD_CARD', ctx, {
    requireHpStat: true,
    isDamageEffect: true,
  });
  const boardCands = collectTargetCandidates(state, 'ANY_BOARD_CARD', ctx, {
    requireHpStat: true,
    isDamageEffect: true,
  });
  if (oppBoardWithHp.length > 0) {
    return boardCands;
  }
  const playerCands = collectTargetCandidates(state, 'PLAYER_ONLY', ctx, {
    isDamageEffect: true,
  });
  return [...boardCands, ...playerCands];
}

export const MACHINES_CUSTOM_OPS: Record<string, CustomOpHandler> = {
  mc_allocate_store_on_enter: {
    run: ({ state, context }) =>
      allocatePowerToStores(state, context.actor, context.sourceInstanceId ?? undefined),
  },

  mc_gain_power: {
    run: ({ state, op, context }) => {
      const amount = Number(op.payload?.amount ?? 0);
      return grantMachinePower(state, context.actor, amount, context.sourceCard.name, {
        autoStore: true,
        preferredStoreId: context.sourceInstanceId ?? undefined,
      });
    },
  },

  mc_discharge: {
    run: ({ state, op, context }) => {
      const amount = Number(op.payload?.amount ?? 0);
      const res = spendAvailableMachinePower(state, context.actor, amount);
      if (res.spent < amount) {
        return pushEvent(
          res.state,
          context.actor,
          'ERROR',
          `${context.sourceCard.name}: needed to Discharge ${amount} Power (only ${res.spent} available).`
        );
      }
      return pushEvent(
        res.state,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: Discharged ${amount} Power.`
      );
    },
  },

  mc_play_discard_as_drone: {
    run: ({ state, op, remainingOps, context, api }) => {
      const p = state.players[context.actor];
      const candidates: PromptCandidate[] = [];
      p.discard.forEach((c, index) => {
        if (!canConvertCardToDrone(c)) return;
        candidates.push({
          id: `disc:${context.actor}:${index}`,
          label: `${c.name}`,
          sublabel: 'Play from Discard as 1/1 Drone',
          ref: { kind: 'DISCARD_INDEX', owner: context.actor, index },
        });
      });
      const res = api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no eligible card in Discard to play as a Drone.'
      );
      return res.state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DISCARD_INDEX') return state;
      return resolveDiscardCardAsDroneAtIndex(state, ref.owner, ref.index, context.sourceCard.name);
    },
  },

  mc_drone_cannon: {
    run: ({ state, op, remainingOps, context, api }) => {
      const drones = findControlledDrones(state, context.actor).filter((inst) => {
        const f = findBoardInstance(state, inst.instanceId);
        return f ? !isSlotLocked(state, f.playerId, f.row, f.slotIndex) : false;
      });
      const candidates: PromptCandidate[] = drones.map((inst) => ({
        id: `board:${inst.instanceId}`,
        label: `Drone (${inst.row} #${inst.slotIndex + 1})`,
        sublabel: `Destroy 1 Drone → Deal 1 DMG to a target`,
        ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
      }));
      const res = api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no Drone controlled to destroy.',
        {
          title: `${context.sourceCard.name} — Destroy 1 Drone`,
          description: 'Choose 1 Drone you control to destroy and deal 1 damage to a target.',
        }
      );
      return res.state;
    },
    applyTargets: ({ state, refs, context, cardCatalog, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const before = findBoardInstance(state, ref.instanceId);
      if (!before) return state;
      let next = destroyBoardCardByInstanceId(
        state,
        ref.instanceId,
        context.actor,
        `${context.sourceCard.name} cost`,
        { fromCardOrFactionEffect: true }
      );
      if (findBoardInstance(next, ref.instanceId)) {
        return next;
      }
      return api.runEffectOps(
        next,
        [{ op: 'DEAL_DAMAGE', amount: 1, filter: 'ANY_TARGET', minTargets: 1, maxTargets: 1 }],
        context,
        cardCatalog
      );
    },
  },

  mc_repair_spire_banish: {
    run: ({ state, op, remainingOps, context, api }) => {
      const ownCards = collectControlledInstances(state, context.actor).filter((inst) => {
        if (inst.instanceId === context.sourceInstanceId) return false;
        if (!instIsMinion(inst) && !instIsBuilding(inst)) return false;
        const f = findBoardInstance(state, inst.instanceId);
        if (!f || f.instance.instanceId !== inst.instanceId) return false;
        return !isSlotLocked(state, f.playerId, f.row, f.slotIndex);
      });
      const candidates: PromptCandidate[] = ownCards.map((inst) => ({
        id: `board:${inst.instanceId}`,
        label: `${inst.card.name} (${inst.row} #${inst.slotIndex + 1})`,
        sublabel: `${inst.card.type} · ${inst.currentAtk ?? '—'}/${inst.currentHp ?? '—'}`,
        ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
      }));
      const res = api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no other minions or buildings to banish.',
        {
          minTargets: 0,
          maxTargets: Math.min(3, candidates.length),
          title: `${context.sourceCard.name} (Play) — Banish up to 3 Cards`,
          description: 'Choose up to 3 of your other minions or buildings to banish under Repair Spire.',
        }
      );
      return res.state;
    },
    applyTargets: ({ state, refs, context }) => {
      if (!context.sourceInstanceId || refs.length === 0) return state;
      let next = state;
      const banishedEntries: BoardCardInstance['banishedUnder'] = [];

      for (const ref of refs) {
        if (ref.kind !== 'BOARD_CARD') continue;
        const found = findBoardInstance(next, ref.instanceId);
        if (!found || found.instance.instanceId !== ref.instanceId) continue;
        const inst = found.instance;
        if (isSlotLocked(next, found.playerId, found.row, found.slotIndex)) continue;

        next = rescueStorePowerOnLeave(next, inst, inst.controller, `${context.sourceCard.name} banish`);
        const freshFound = findBoardInstance(next, ref.instanceId);
        if (!freshFound) continue;

        const fieldOwner = freshFound.playerId;
        const p = next.players[fieldOwner];
        const slots =
          freshFound.row === 'front' ? [...p.frontSlots] : [...p.backSlots];
        slots[freshFound.slotIndex] = null;
        next = {
          ...next,
          players: {
            ...next.players,
            [fieldOwner]: {
              ...p,
              frontSlots: freshFound.row === 'front' ? slots : p.frontSlots,
              backSlots: freshFound.row === 'back' ? slots : p.backSlots,
            },
          },
        };
        if (inst.attachedMp.length > 0) {
          next = orphanCardsForPlayer(next, inst.controller, inst.attachedMp, {
            forceMp: true,
            reason: `${inst.card.name} banished under ${context.sourceCard.name}`,
          });
        }
        if ((inst.absorbedCards ?? []).length > 0) {
          for (const abs of inst.absorbedCards) {
            next = orphanCardsForPlayer(next, abs.originalOwner, [abs.card], {
              reason: `${inst.card.name} banished under ${context.sourceCard.name}`,
            });
          }
        }
        for (const att of inst.attachedActiveCards ?? []) {
          next = sendCardToDiscard(next, att.controller, {
            ...att.card,
            originalOwner: att.owner,
          });
        }
        next = releaseBanishedUnder(next, inst, `${inst.card.name} banished`);

        banishedEntries.push({
          card: { ...inst.card },
          originalOwner: inst.owner,
          originalRow: freshFound.row,
          originalSlotIndex: freshFound.slotIndex,
          returnAtNextEnd: false,
        });
      }

      if (banishedEntries.length === 0) return next;
      next = updateBoardInstance(next, context.sourceInstanceId, (spire) => ({
        ...spire,
        banishedUnder: [...spire.banishedUnder, ...banishedEntries],
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: banished ${banishedEntries.map((b) => b.card.name).join(', ')} underneath.`
      );
    },
  },

  mc_repair_spire_replay: {
    run: ({ state, remainingOps, context, cardCatalog, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.banishedUnder.length === 0) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: no banished cards remaining to replay.`
        );
      }
      const banished = found.instance.banishedUnder;
      if (banished.length === 1) {
        return api.runEffectOps(
          state,
          [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'mc_repair_spire_replay_pick',
              label: `Replay ${banished[0].card.name}`,
              payload: { index: 0 },
            },
            ...remainingOps,
          ],
          context,
          cardCatalog
        );
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} — Replay Banished Card`,
          description: 'Choose a banished card to replay for free onto your field.',
          options: banished.map((entry, index) => ({
            label: `Replay ${entry.card.name} (${entry.card.type} · ${entry.card.atk ?? '—'}/${entry.card.hp ?? '—'})`,
            ops: [
              {
                op: 'FACTION_CUSTOM',
                handlerId: 'mc_repair_spire_replay_pick',
                label: `Replay ${entry.card.name}`,
                payload: { index },
              },
            ],
          })),
          remainingOps,
          context,
        },
      };
    },
  },

  mc_repair_spire_replay_pick: {
    run: ({ state, op, context, cardCatalog }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const idx = Number(op.payload?.index ?? 0);
      const banished = found.instance.banishedUnder;
      if (idx < 0 || idx >= banished.length) return state;
      const chosen = banished[idx];
      const slot = findOpenReplaySlot(state, context.actor, chosen.card);
      if (!slot) {
        return pushEvent(
          state,
          context.actor,
          'ERROR',
          `${context.sourceCard.name}: no open slot available to replay ${chosen.card.name}.`
        );
      }
      const taxPaid = payOutsideFieldPlayDiscardTax(
        state,
        context.actor,
        `${context.sourceCard.name} replay`
      );
      if (!taxPaid.paid) {
        return pushEvent(
          state,
          context.actor,
          'ERROR',
          `${context.sourceCard.name}: requires 1 card in hand to discard to play ${chosen.card.name} from outside the field.`
        );
      }

      let next = updateBoardInstance(taxPaid.state, context.sourceInstanceId, (spire) => ({
        ...spire,
        banishedUnder: spire.banishedUnder.filter((_, i) => i !== idx),
      }));

      const actorP = next.players[context.actor];
      const rowSlots =
        slot.row === 'front' ? [...actorP.frontSlots] : [...actorP.backSlots];
      while (rowSlots.length <= slot.slotIndex) rowSlots.push(null);

      const arenaL2 =
        cardHasFaction(chosen.card, 'Arena') && hasFactionAccess(actorP, 'Arena', 2);
      const droneL3 =
        chosen.card.faceState === 'DRONE' && hasFactionAccess(actorP, 'Machines', 3);
      const exhausted = isMinionCard(chosen.card) ? !(arenaL2 || droneL3) : false;

      const replayed = makeBoardInstance(
        `inst-${next.nextInstanceSeq}`,
        { ...chosen.card, originalOwner: chosen.originalOwner },
        context.actor,
        slot.row,
        slot.slotIndex,
        exhausted,
        chosen.card.faceState === 'DRONE' ? { customFlags: { ignoreFrontCap: true } } : undefined
      );
      while (rowSlots.length <= slot.slotIndex) {
        rowSlots.push(null);
      }
      rowSlots[slot.slotIndex] = replayed;
      next = {
        ...next,
        nextInstanceSeq: next.nextInstanceSeq + 1,
        players: {
          ...next.players,
          [context.actor]: {
            ...actorP,
            frontSlots: slot.row === 'front' ? rowSlots : actorP.frontSlots,
            backSlots: slot.row === 'back' ? rowSlots : actorP.backSlots,
          },
        },
      };
      next = normalizePlayerBoardSlots(next, context.actor);
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: replayed ${chosen.card.name} for free into ${slot.row} Slot ${slot.slotIndex + 1}!`
      );
      next = checkAttachedMpEmptyHook(next, replayed.instanceId);
      const script = getCardScript(chosen.card);
      if (script?.onPlay && script.onPlay.length > 0 && !next.pendingPrompt) {
        next = runEffectOps(
          next,
          script.onPlay,
          {
            actor: context.actor,
            sourceCard: chosen.card,
            sourceInstanceId: replayed.instanceId,
          },
          cardCatalog
        );
      }
      return next;
    },
  },

  mc_resource_hub_e: {
    run: ({ state, context }) => {
      const p = state.players[context.actor];
      const mcTier = getEffectiveFactionTier(p, 'Machines') ?? 0;
      const gain = Math.floor(mcTier / 2);
      if (gain <= 0) return state;
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: {
            ...p,
            resources: {
              ...p.resources,
              machineMaterial: p.resources.machineMaterial + gain,
            },
          },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} E (Auto): created +${gain} Material (Machines L${mcTier}).`
      );
    },
  },

  mc_merger_play: {
    run: ({ state, op, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const firstId = typeof op.payload?.firstTargetId === 'string' ? op.payload.firstTargetId : null;
      const eligible = collectControlledInstances(state, context.actor).filter((inst) => {
        if (inst.instanceId === context.sourceInstanceId) return false;
        if (cardMatchesName(inst.card, 'Merger')) return false;
        if (getEffectiveBoardHp(inst) === null) return false;
        const f = findBoardInstance(state, inst.instanceId);
        return f ? !isSlotLocked(state, f.playerId, f.row, f.slotIndex) : false;
      });

      if (!firstId) {
        const distinctNames = new Set(eligible.map((e) => e.card.name.trim().toLowerCase()));
        if (distinctNames.size < 2) {
          return pushEvent(
            state,
            context.actor,
            'EFFECT',
            `${context.sourceCard.name} (Play): fewer than 2 differently-named cards with HP on your field.`
          );
        }
        const candidates: PromptCandidate[] = eligible.map((inst) => ({
          id: `board:${inst.instanceId}`,
          label: `${inst.card.name} (${inst.row} #${inst.slotIndex + 1})`,
          sublabel: `${inst.card.type} · ${getEffectiveBoardAtk(state, inst.controller, inst) ?? '—'}/${getEffectiveBoardHp(inst) ?? '—'}`,
          ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
        }));
        return api.promptZoneSelection(
          state,
          op,
          remainingOps,
          context,
          candidates,
          'no eligible cards to merge.',
          {
            title: `${context.sourceCard.name} (Play) — Choose 1st Card to Merge`,
            description: 'Choose the first of 2 differently-named cards with HP to merge into Merger.',
          }
        ).state;
      }

      const firstFound = findBoardInstance(state, firstId);
      if (!firstFound) return state;
      const secondPool = eligible.filter(
        (inst) =>
          inst.instanceId !== firstId &&
          !cardMatchesName(inst.card, firstFound.instance.card.name)
      );
      const candidates: PromptCandidate[] = secondPool.map((inst) => ({
        id: `board:${inst.instanceId}`,
        label: `${inst.card.name} (${inst.row} #${inst.slotIndex + 1})`,
        sublabel: `${inst.card.type} · ${getEffectiveBoardAtk(state, inst.controller, inst) ?? '—'}/${getEffectiveBoardHp(inst) ?? '—'}`,
        ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
      }));
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no second card with a different name available.',
        {
          title: `${context.sourceCard.name} (Play) — Choose 2nd Card to Merge`,
          description: `Choose a card with HP named differently from ${firstFound.instance.card.name}.`,
        }
      ).state;
    },
    applyTargets: ({ state, op, refs, remainingOps, context, cardCatalog, api }) => {
      if (!context.sourceInstanceId) return state;
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const firstId = typeof op.payload?.firstTargetId === 'string' ? op.payload.firstTargetId : null;

      if (!firstId) {
        return api.runEffectOps(
          state,
          [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'mc_merger_play',
              label: op.label,
              payload: { firstTargetId: ref.instanceId },
            },
            ...remainingOps,
          ],
          context,
          cardCatalog
        );
      }

      const selfFound = findBoardInstance(state, context.sourceInstanceId);
      const f1 = findBoardInstance(state, firstId);
      const f2 = findBoardInstance(state, ref.instanceId);
      if (!selfFound || !f1 || !f2) return state;

      const c1 = f1.instance;
      const c2 = f2.instance;
      const atkAdd =
        (getEffectiveBoardAtk(state, c1.controller, c1) ?? 0) +
        (getEffectiveBoardAtk(state, c2.controller, c2) ?? 0);
      const hpAdd = (getEffectiveBoardHp(c1) ?? 0) + (getEffectiveBoardHp(c2) ?? 0);
      const durAdd = (c1.currentDur ?? 0) + (c2.currentDur ?? 0);
      const spdAdd = (c1.card.spd ?? 0) + (c2.card.spd ?? 0);

      const newMerged: CardDefinition[] = [
        { ...c1.card, isMpCard: false },
        ...(c1.mergedCards ?? []).map((m) => ({ ...m, isMpCard: false })),
        { ...c2.card, isMpCard: false },
        ...(c2.mergedCards ?? []).map((m) => ({ ...m, isMpCard: false })),
      ];

      let next = updateBoardInstance(state, context.sourceInstanceId, (cur) => ({
        ...cur,
        currentAtk: (cur.currentAtk ?? 0) + atkAdd,
        currentHp: (cur.currentHp ?? 0) + hpAdd,
        maxHp: (cur.maxHp ?? 0) + hpAdd,
        currentDur: cur.currentDur !== null ? cur.currentDur + durAdd : cur.currentDur,
        mergedCards: [...(cur.mergedCards ?? []), ...newMerged],
        customCounters: {
          ...cur.customCounters,
          mergedSpdBonus: (cur.customCounters?.mergedSpdBonus ?? 0) + spdAdd,
        },
      }));

      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: merged ${c1.card.name} & ${c2.card.name} (+${atkAdd} ATK, +${hpAdd} HP, +${durAdd} DUR, +${spdAdd} SPD)!`
      );

      next = destroyBoardCardByInstanceId(
        next,
        c1.instanceId,
        context.actor,
        `merged into ${context.sourceCard.name}`,
        { fromCardOrFactionEffect: true }
      );
      next = destroyBoardCardByInstanceId(
        next,
        c2.instanceId,
        context.actor,
        `merged into ${context.sourceCard.name}`,
        { fromCardOrFactionEffect: true }
      );
      return allocatePowerToStores(next, context.actor, context.sourceInstanceId);
    },
  },

  mc_infiltrator_move: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const opp = otherPlayer(context.actor);
      if (found.playerId === opp) return state;

      const curP = state.players[found.playerId];
      const curFront = [...curP.frontSlots];
      const curBack = [...curP.backSlots];
      if (found.row === 'front') curFront[found.slotIndex] = null;
      else curBack[found.slotIndex] = null;

      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [found.playerId]: { ...curP, frontSlots: curFront, backSlots: curBack },
        },
      };
      next = normalizePlayerBoardSlots(next, found.playerId);

      const oppP = next.players[opp];
      const { nextSlots, slotIndex } = findOrExpandOverflowSlot(next, opp, 'back');
      nextSlots[slotIndex] = {
        ...found.instance,
        controller: context.actor,
        row: 'back',
        slotIndex,
        customFlags: { ...found.instance.customFlags, occupiesOpponentField: true },
      };

      next = {
        ...next,
        players: {
          ...next.players,
          [opp]: { ...oppP, backSlots: nextSlots },
        },
      };
      next = normalizePlayerBoardSlots(next, opp);
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} infiltrated ${oppP.name}'s Back Slot ${slotIndex + 1} (controlled by ${next.players[context.actor].name}).`
      );
    },
  },

  mc_infiltrator_reveal: {
    run: ({ state, op, remainingOps, context, api }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const fieldOwner = found.playerId;
      const ownerP = state.players[fieldOwner];
      if (ownerP.hand.length === 0) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: ${ownerP.name}'s hand is empty.`
        );
      }
      const candidates: PromptCandidate[] = ownerP.hand.map((c, idx) => ({
        id: `hand:${fieldOwner}:${idx}`,
        label: c.isMpCard
          ? `Facedown MP Card #${idx + 1}`
          : c.revealedInHand
            ? `${c.name} (Already Revealed)`
            : `${ownerP.name} Hand Card #${idx + 1}`,
        sublabel: `${ownerP.name}'s Hand #${idx + 1}`,
        ref: { kind: 'HAND_INDEX', owner: fieldOwner, index: idx },
      }));
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'target hand is empty.',
        {
          title: `${context.sourceCard.name} — Choose Hand Card to Reveal`,
          description: `Choose a card from ${ownerP.name}'s hand to reveal.`,
        }
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'HAND_INDEX') return state;
      const targetP = state.players[ref.owner];
      if (ref.index < 0 || ref.index >= targetP.hand.length) return state;
      const targetCard = targetP.hand[ref.index];
      const nextHand = targetP.hand.map((c, i) =>
        i === ref.index ? { ...c, revealedInHand: true } : c
      );
      const next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [ref.owner]: { ...targetP, hand: nextHand },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: revealed ${targetCard.name} in ${targetP.name}'s hand.`
      );
    },
  },

  mc_scrubber_reset_stat: {
    run: ({ state, op, remainingOps, context, api }) => {
      const allCands = collectTargetCandidates(state, 'ANY_BOARD_CARD', context, {
        isDamageEffect: false,
      });
      const alteredCands = allCands.filter((c) => {
        if (c.ref.kind !== 'BOARD_CARD') return false;
        const f = findBoardInstance(state, c.ref.instanceId);
        return f ? getAlteredStats(state, f.instance).length > 0 : false;
      });
      if (alteredCands.length === 0) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: no cards on the field currently have an altered stat.`
        );
      }
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        alteredCands,
        'no cards with altered stats on the field.',
        {
          title: `${context.sourceCard.name} — Reset Altered Stat`,
          description: 'Choose a card on the field to reset one altered stat.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      const altered = getAlteredStats(state, found.instance);
      if (altered.length === 0) return state;
      if (altered.length === 1) {
        return resetSingleStatOnInstance(
          state,
          ref.instanceId,
          altered[0],
          context.sourceCard.name,
          context.actor
        );
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} — Choose Stat to Reset on ${found.instance.card.name}`,
          description: 'Choose which altered stat to reset to its printed value.',
          options: altered.map((stat) => ({
            label: `Reset ${stat}`,
            ops: [
              {
                op: 'FACTION_CUSTOM',
                handlerId: 'mc_scrubber_reset_stat_pick',
                label: `Reset ${stat}`,
                payload: { instanceId: ref.instanceId, stat },
              },
            ],
          })),
          remainingOps: [],
          context,
        },
      };
    },
  },

  mc_scrubber_reset_stat_pick: {
    run: ({ state, op, context }) => {
      const instanceId = String(op.payload?.instanceId ?? '');
      const stat = op.payload?.stat as 'ATK' | 'HP' | 'DUR';
      if (!instanceId || !stat) return state;
      return resetSingleStatOnInstance(
        state,
        instanceId,
        stat,
        context.sourceCard.name,
        context.actor
      );
    },
  },

  mc_scrubber_use: {
    run: ({ state, remainingOps, context, cardCatalog, api }) => {
      const spellsWithDur = collectTargetCandidates(state, 'ANY_SPELL', context, {
        requireDurStat: true,
      });
      const allSpells = collectTargetCandidates(state, 'ANY_SPELL', context);
      const canDischarge5 =
        getTotalAvailableMachinePowerInState(state, context.actor) >= 5 && allSpells.length > 0;

      if (!canDischarge5) {
        return api.runEffectOps(
          state,
          [{ op: 'MODIFY_DUR', delta: -1, filter: 'ANY_SPELL' }, ...remainingOps],
          context,
          cardCatalog
        );
      }

      const options: Array<{ label: string; ops: EffectOp[] }> = [];
      if (spellsWithDur.length > 0) {
        options.push({
          label: "Reduce a Spell's DUR by 1",
          ops: [{ op: 'MODIFY_DUR', delta: -1, filter: 'ANY_SPELL' }],
        });
      }
      options.push({
        label: 'Discharge 5 Power → Destroy a Spell',
        ops: [
          { op: 'FACTION_CUSTOM', handlerId: 'mc_discharge', label: 'Discharge 5', payload: { amount: 5 } },
          { op: 'DESTROY_TARGET', filter: 'ANY_SPELL', maxTargets: 1 },
        ],
      });

      if (options.length === 1) {
        return api.runEffectOps(state, [...options[0].ops, ...remainingOps], context, cardCatalog);
      }

      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} G/R (Use)`,
          description: "Choose whether to lower a Spell's DUR by 1 or Discharge 5 Power to destroy a Spell.",
          options,
          remainingOps,
          context,
        },
      };
    },
  },

  mc_defender_heal_2: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.currentHp === null) return state;
      const curHp = found.instance.currentHp;
      const maxHp = found.instance.maxHp ?? found.instance.card.hp ?? curHp;
      const missing = Math.max(0, maxHp - curHp);
      const healed = Math.min(2, missing);
      if (healed <= 0) return state;
      const next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentHp: (inst.currentHp ?? curHp) + healed,
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} S (Auto): healed ${healed} missing HP (now ${curHp + healed}/${maxHp} HP).`
      );
    },
  },

  mc_defender_intercept: {
    run: ({ state, op, api }) => {
      const attackerInstanceId = String(op.payload?.attackerInstanceId ?? '');
      const attackerOwner = op.payload?.attackerOwner as PlayerId;
      const defenderId = String(op.payload?.defenderId ?? '');
      const targetOwner = op.payload?.targetOwner as PlayerId;
      if (!attackerInstanceId || !defenderId || !attackerOwner || !targetOwner) return state;
      if (getTotalAvailableMachinePowerInState(state, targetOwner) < 2) {
        return state;
      }
      const spent = spendAvailableMachinePower(state, targetOwner, 2);
      let next = pushEvent(
        spent.state,
        targetOwner,
        'EFFECT',
        `Defender (Auto): Discharged 2 Power to intercept the attack!`
      );
      return api.enqueueAttackOnChain(
        next,
        attackerOwner,
        attackerInstanceId,
        targetOwner,
        defenderId
      );
    },
  },

  mc_defender_decline: {
    run: ({ state, op, api }) => {
      const attackerInstanceId = String(op.payload?.attackerInstanceId ?? '');
      const attackerOwner = op.payload?.attackerOwner as PlayerId;
      const targetInstanceId = String(op.payload?.targetInstanceId ?? '');
      const targetOwner = op.payload?.targetOwner as PlayerId;
      if (!attackerInstanceId || !targetInstanceId || !attackerOwner || !targetOwner) return state;
      return api.enqueueAttackOnChain(
        state,
        attackerOwner,
        attackerInstanceId,
        targetOwner,
        targetInstanceId
      );
    },
  },

  mc_vaporize_play: {
    run: ({ state, remainingOps, context, cardCatalog, api }) => {
      const candidates = collectTargetCandidates(state, 'ANY_BOARD_CARD', context).filter((c) => {
        if (c.ref.kind !== 'BOARD_CARD') return false;
        const f = findBoardInstance(state, c.ref.instanceId);
        return f ? !isBoardCardInactive(f.instance) : false;
      });
      if (candidates.length === 0) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: no active cards on the field.`
        );
      }
      const canDischarge2 = getTotalAvailableMachinePowerInState(state, context.actor) >= 2;
      if (!canDischarge2) {
        return api.runEffectOps(
          state,
          [
            { op: 'FACTION_CUSTOM', handlerId: 'mc_vaporize_destroy', label: 'Destroy Active Card' },
            ...remainingOps,
          ],
          context,
          cardCatalog
        );
      }
      return {
        ...state,
        pendingPrompt: {
          kind: 'CHOOSE_OPTION',
          player: context.actor,
          title: `${context.sourceCard.name} (Play)`,
          description: 'Destroy an active card, or Discharge 2 Power to remove an active card from the game instead.',
          options: [
            {
              label: 'Destroy an active card',
              ops: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_vaporize_destroy', label: 'Destroy Active Card' }],
            },
            {
              label: 'Discharge 2 Power → Remove an active card from the game',
              ops: [
                { op: 'FACTION_CUSTOM', handlerId: 'mc_discharge', label: 'Discharge 2', payload: { amount: 2 } },
                { op: 'FACTION_CUSTOM', handlerId: 'mc_vaporize_rfg', label: 'Remove from Game' },
              ],
            },
          ],
          remainingOps,
          context,
        },
      };
    },
  },

  mc_vaporize_destroy: {
    run: ({ state, op, remainingOps, context, api }) => {
      const candidates = collectTargetCandidates(state, 'ANY_BOARD_CARD', context).filter((c) => {
        if (c.ref.kind !== 'BOARD_CARD') return false;
        const f = findBoardInstance(state, c.ref.instanceId);
        return f ? !isBoardCardInactive(f.instance) : false;
      });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no active card available to destroy.',
        {
          title: `${context.sourceCard.name} — Destroy Active Card`,
          description: 'Choose an active card on the field to destroy.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      return destroyBoardCardByInstanceId(
        state,
        ref.instanceId,
        context.actor,
        `destroyed by ${context.sourceCard.name}`,
        { fromCardOrFactionEffect: true }
      );
    },
  },

  mc_vaporize_rfg: {
    run: ({ state, op, remainingOps, context, api }) => {
      const candidates = collectTargetCandidates(state, 'ANY_BOARD_CARD', context).filter((c) => {
        if (c.ref.kind !== 'BOARD_CARD') return false;
        const f = findBoardInstance(state, c.ref.instanceId);
        return f ? !isBoardCardInactive(f.instance) : false;
      });
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no active card available to remove from the game.',
        {
          title: `${context.sourceCard.name} — Remove Active Card from Game`,
          description: 'Choose an active card on the field to remove from the game.',
        }
      ).state;
    },
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found) return state;
      if (isSlotLocked(state, found.playerId, found.row, found.slotIndex)) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `Locked slot prevented ${found.instance.card.name} from being removed from the game.`
        );
      }

      let next = state;
      const inst = found.instance;
      for (const h of getEffectiveHooksForInstance(inst)) {
        if (h.onBeforeLeaveField) {
          next = h.onBeforeLeaveField({
            state: next,
            self: inst,
            owner: inst.controller,
            reason: `removed from game by ${context.sourceCard.name}`,
            api,
          });
        }
      }

      const freshFound = findBoardInstance(next, ref.instanceId);
      if (!freshFound) return next;
      const freshInst = freshFound.instance;
      const fieldOwner = freshFound.playerId;
      const fp = next.players[fieldOwner];

      const slotHost =
        freshFound.row === 'front'
          ? fp.frontSlots[freshFound.slotIndex]
          : fp.backSlots[freshFound.slotIndex];
      if (slotHost && freshInst.instanceId === slotHost.instanceId) {
        const nextFront =
          freshFound.row === 'front'
            ? fp.frontSlots.map((s, idx) => (idx === freshFound.slotIndex ? null : s))
            : fp.frontSlots;
        const nextBack =
          freshFound.row === 'back'
            ? fp.backSlots.map((s, idx) => (idx === freshFound.slotIndex ? null : s))
            : fp.backSlots;
        next = {
          ...next,
          players: {
            ...next.players,
            [fieldOwner]: { ...fp, frontSlots: nextFront, backSlots: nextBack },
          },
        };
      } else if (slotHost) {
        next = updateBoardInstance(next, slotHost.instanceId, (host) => ({
          ...host,
          attachedActiveCards: (host.attachedActiveCards ?? []).filter(
            (a) => a.instanceId !== ref.instanceId
          ),
        }));
      }
      next = removeFromShelterLists(next, fieldOwner, freshInst.instanceId);

      if (freshInst.attachedMp.length > 0) {
        next = orphanCardsForPlayer(next, freshInst.controller, freshInst.attachedMp, {
          forceMp: true,
          reason: `${freshInst.card.name} removed from game`,
        });
      }
      if ((freshInst.absorbedCards ?? []).length > 0) {
        for (const abs of freshInst.absorbedCards) {
          next = orphanCardsForPlayer(
            next,
            freshInst.controller,
            [{ ...abs.card, originalOwner: abs.originalOwner }],
            {
              reason: `${freshInst.card.name} removed from game`,
            }
          );
        }
      }
      for (const att of freshInst.attachedActiveCards ?? []) {
        next = sendCardToDiscard(next, att.controller, {
          ...att.card,
          originalOwner: att.owner,
        });
      }
      next = releaseBanishedUnder(next, freshInst, `${freshInst.card.name} removed from game`);

      const trueOwner = freshInst.card.originalOwner ?? freshInst.owner ?? fieldOwner;
      const reverted = revertCardToOriginalFace({ ...freshInst.card, originalOwner: trueOwner });
      const ownerState = next.players[trueOwner];
      next = {
        ...next,
        zoneTransitionCountThisTurn: (next.zoneTransitionCountThisTurn ?? 0) + 1,
        players: {
          ...next.players,
          [trueOwner]: {
            ...ownerState,
            removedFromGame: [...ownerState.removedFromGame, reverted],
          },
        },
      };
      next = awardArenaCrowdOnDestruction(next, freshInst.controller, context.actor, freshInst, {
        isDestroy: false,
      });
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: removed ${freshInst.card.name} from the game!`
      );
    },
  },

  mc_waste_reprocesser_accept: {
    run: ({ state, context, api }) => {
      const turnKey = `${state.turnNumber}:${state.activePlayer}`;
      if (context.sourceInstanceId) {
        const srcFound = findBoardInstance(state, context.sourceInstanceId);
        if (!srcFound) return state;
        if (srcFound.instance.customStringFlags?.wasteReprocesserUsedTurnKey === turnKey) {
          return state;
        }
      }
      if (getTotalAvailableMachinePowerInState(state, context.actor) < 4) return state;
      const spent = spendAvailableMachinePower(state, context.actor, 4);
      const p = spent.state.players[context.actor];
      let next: MatchState = {
        ...spent.state,
        players: {
          ...spent.state.players,
          [context.actor]: {
            ...p,
            resources: {
              ...p.resources,
              machineMaterial: p.resources.machineMaterial + 1,
            },
          },
        },
      };
      if (context.sourceInstanceId) {
        next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
          ...inst,
          customStringFlags: {
            ...inst.customStringFlags,
            wasteReprocesserUsedTurnKey: turnKey,
          },
        }));
      }
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} (Auto): Discharged 4 Power → +1 Material.`
      );
      return api.drawCards(next, context.actor, 1, context.sourceCard.name);
    },
  },

  mc_striker_use: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const usedTurn = found.instance.customCounters?.strikerUsedTurn ?? -1;
      const uses = usedTurn === state.turnNumber ? found.instance.customCounters?.strikerUses ?? 0 : 0;
      if (uses >= 3) {
        return pushEvent(
          state,
          context.actor,
          'ERROR',
          `${context.sourceCard.name}: Repeatable 2 limit (3/3) reached this turn.`
        );
      }
      if (getTotalAvailableMachinePowerInState(state, context.actor) < 2) {
        return pushEvent(
          state,
          context.actor,
          'ERROR',
          `${context.sourceCard.name}: requires 2 Power to Discharge.`
        );
      }
      const spent = spendAvailableMachinePower(state, context.actor, 2);
      const next = updateBoardInstance(spent.state, context.sourceInstanceId, (inst) => ({
        ...inst,
        tempAtkDeltaUntilEot: inst.tempAtkDeltaUntilEot + 1,
        customCounters: {
          ...inst.customCounters,
          strikerUsedTurn: spent.state.turnNumber,
          strikerUses: uses + 1,
        },
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: Discharged 2 Power → +1 ATK this turn (${uses + 1}/3).`
      );
    },
  },

  mc_emergency_protocol: {
    run: ({ state, context }) => {
      let next = state;
      for (let i = 0; i < 1; i++) {
        if (next.players[context.actor].deck.length === 0) break;
        const res = playTopDeckAsDrone(next, context.actor, {
          exhausted: true,
          lockedUntilEndOfPlayer: context.actor,
          reason: context.sourceCard.name,
        });
        next = res.state;
        if (!res.instance) break;
      }

      while (true) {
        const p = next.players[context.actor];
        const deployIdx = p.hand.findIndex((c) => canConvertCardToDrone(c));
        if (deployIdx === -1) break;
        if (hasOutsideFieldPlayDiscardTax(next, context.actor) && p.hand.length < 2) {
          break;
        }
        const hc = p.hand[deployIdx];
        next = {
          ...next,
          players: {
            ...next.players,
            [context.actor]: {
              ...p,
              hand: p.hand.filter((_, idx) => idx !== deployIdx),
            },
          },
        };
        const deployed = deployDroneFromCard(next, context.actor, hc, {
          exhausted: true,
          lockedUntilEndOfPlayer: context.actor,
          reason: `${context.sourceCard.name} (from Hand)`,
        });
        next = deployed.state;
        if (!deployed.instance) break;
      }
      return next;
    },
  },

  mc_pylon_generate: {
    run: ({ state, context }) => {
      const buildings = collectControlledInstances(state, context.actor).filter(
        (inst) => instIsBuilding(inst) && !isBoardCardInactive(inst)
      ).length;
      if (buildings <= 0) return state;
      return grantMachinePower(state, context.actor, buildings, context.sourceCard.name, {
        autoStore: true,
        preferredStoreId: context.sourceInstanceId ?? undefined,
      });
    },
  },

  mc_structure_sapper_d: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      let next = state;
      const markedIds: string[] = [];
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const p = next.players[pid];
        for (const inst of [...p.frontSlots, ...p.backSlots]) {
          if (!inst) continue;
          if (inst.markedByInstanceIds.includes(context.sourceInstanceId)) {
            markedIds.push(inst.instanceId);
          }
          for (const att of inst.attachedActiveCards ?? []) {
            if (att.markedByInstanceIds.includes(context.sourceInstanceId)) {
              markedIds.push(att.instanceId);
            }
          }
        }
      }

      if (markedIds.length === 0) return next;

      for (const id of markedIds) {
        if (next.stage === 'GAME_OVER') break;
        if (!findBoardInstance(next, id)) continue;
        next = applyDamageToBoardCard(
          next,
          id,
          1,
          `${context.sourceCard.name} D (Auto)`,
          context.actor,
          { sourceInstanceId: context.sourceInstanceId }
        ).state;
      }

      return grantMachinePower(next, context.actor, markedIds.length, `${context.sourceCard.name} D (Auto)`, {
        autoStore: true,
      });
    },
  },

  mc_oblivion_virus_attach: {
    run: ({ state, op, context }) => {
      const virusId = String(op.payload?.virusId ?? context.sourceInstanceId ?? '');
      const hostId = String(op.payload?.hostInstanceId ?? '');
      if (!virusId || !hostId || virusId === hostId) return state;

      const virusFound = findBoardInstance(state, virusId);
      const hostFound = findBoardInstance(state, hostId);
      if (!virusFound || !hostFound) return state;
      if (isBoardCardInactive(virusFound.instance)) return state;
      const currentHostId = virusFound.instance.customStringFlags?.attachedHostInstanceId ?? null;
      if (currentHostId === hostId) return state;
      const turnKey = `${state.turnNumber}:${state.activePlayer}`;
      if (virusFound.instance.customStringFlags?.oblivionVirusUsedTurnKey === turnKey) return state;

      const vOwnerP = state.players[virusFound.playerId];
      const slotCard =
        (virusFound.row === 'front' ? vOwnerP.frontSlots : vOwnerP.backSlots)[
          virusFound.slotIndex
        ] ?? null;

      let next: MatchState = state;
      if (slotCard && slotCard.instanceId === virusId) {
        if (isSlotLocked(state, virusFound.playerId, virusFound.row, virusFound.slotIndex)) {
          return state;
        }
        const nextFront =
          virusFound.row === 'front'
            ? vOwnerP.frontSlots.map((s, idx) => (idx === virusFound.slotIndex ? null : s))
            : vOwnerP.frontSlots;
        const nextBack =
          virusFound.row === 'back'
            ? vOwnerP.backSlots.map((s, idx) => (idx === virusFound.slotIndex ? null : s))
            : vOwnerP.backSlots;
        next = {
          ...state,
          players: {
            ...state.players,
            [virusFound.playerId]: { ...vOwnerP, frontSlots: nextFront, backSlots: nextBack },
          },
        };
        next = removeFromShelterLists(next, virusFound.playerId, virusId);
        next = normalizePlayerBoardSlots(next, virusFound.playerId);
      } else {
        if (slotCard) {
          next = updateBoardInstance(next, slotCard.instanceId, (oldHost) => ({
            ...oldHost,
            attachedActiveCards: (oldHost.attachedActiveCards ?? []).filter(
              (a) => a.instanceId !== virusId
            ),
          }));
        }
        if (currentHostId && currentHostId !== slotCard?.instanceId && findBoardInstance(next, currentHostId)) {
          next = updateBoardInstance(next, currentHostId, (oldHost) => ({
            ...oldHost,
            attachedActiveCards: (oldHost.attachedActiveCards ?? []).filter(
              (a) => a.instanceId !== virusId
            ),
          }));
        }
      }

      if (!findBoardInstance(next, hostId)) return state;
      const attachedInst: BoardCardInstance = {
        ...virusFound.instance,
        customStringFlags: {
          ...virusFound.instance.customStringFlags,
          attachedHostInstanceId: hostId,
          oblivionVirusUsedTurnKey: turnKey,
        },
      };
      next = updateBoardInstance(next, hostId, (host) => ({
        ...host,
        attachedActiveCards: [...(host.attachedActiveCards ?? []), attachedInst],
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${virusFound.instance.card.name} attached actively to ${hostFound.instance.card.name}!`
      );
    },
  },

  mc_reboot_play: {
    run: ({ state, context, api }) => {
      const p = state.players[context.actor];
      if (p.deck.length < 5) {
        return pushEvent(
          state,
          context.actor,
          'EFFECT',
          `${context.sourceCard.name}: fewer than 5 cards in deck (${p.deck.length}) — cannot remove 5.`
        );
      }
      const removed = p.deck.slice(0, 5).map((c) => revertCardToOriginalFace(c));
      let next: MatchState = {
        ...state,
        zoneTransitionCountThisTurn: (state.zoneTransitionCountThisTurn ?? 0) + 5,
        players: {
          ...state.players,
          [context.actor]: {
            ...p,
            deck: p.deck.slice(5),
            removedFromGame: [...p.removedFromGame, ...removed],
          },
        },
      };
      next = pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: removed top 5 cards of ${p.name}'s deck from the game.`
      );
      next = api.drawCards(next, context.actor, 2, context.sourceCard.name);
      if (next.stage === 'GAME_OVER') return next;
      const latest = next.players[context.actor];
      next = {
        ...next,
        players: {
          ...next.players,
          [context.actor]: {
            ...latest,
            life: 10,
            maxLife: Math.max(latest.maxLife, 10),
          },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: set ${latest.name}'s HP to 10.`
      );
    },
  },

  mc_destruction_protocol_play: {
    run: ({ state, context }) => {
      const drones = findControlledDrones(state, context.actor).filter(
        (d) => !isBoardCardInactive(d)
      );
      if (drones.length === 0) return state;
      let next = state;
      for (const drone of drones) {
        if (!findBoardInstance(next, drone.instanceId)) continue;
        next = destroyBoardCardByInstanceId(
          next,
          drone.instanceId,
          context.actor,
          `${context.sourceCard.name} (Play)`,
          { fromCardOrFactionEffect: true, destroyerInstanceId: context.sourceInstanceId ?? undefined }
        );
      }
      return next;
    },
  },

  mc_destruction_protocol_dmg: {
    run: ({ state, remainingOps, context, api }) => {
      const candidates = buildDestructionProtocolCandidates(
        state,
        context.actor,
        context.sourceCard,
        context.sourceInstanceId
      );
      const dmgOp: EffectOp = { op: 'DEAL_DAMAGE', amount: 1, filter: 'ANY_TARGET' };
      return api.promptZoneSelection(
        state,
        dmgOp,
        remainingOps,
        context,
        candidates,
        'no legal damage targets available.'
      ).state;
    },
  },

  mc_nuclear_plant_discard_e: {
    run: ({ state, context }) => {
      if (!context.sourceCard.destroyedBeforeDiscard) return state;
      let next = pushEvent(
        state,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name} E (Auto from Discard): dealing 1 damage to everything!`
      );
      const boardTargets: string[] = [];
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        const p = next.players[pid];
        for (const inst of [...p.frontSlots, ...p.backSlots]) {
          if (!inst) continue;
          if (getEffectiveBoardHp(inst) !== null) boardTargets.push(inst.instanceId);
          for (const att of inst.attachedActiveCards ?? []) {
            if (getEffectiveBoardHp(att) !== null) boardTargets.push(att.instanceId);
          }
        }
      }
      for (const id of boardTargets) {
        if (next.stage === 'GAME_OVER') break;
        if (!findBoardInstance(next, id)) continue;
        next = applyDamageToBoardCard(next, id, 1, `${context.sourceCard.name} (Discard E)`, context.actor).state;
      }
      for (const pid of ['P1', 'P2'] as PlayerId[]) {
        if (next.stage === 'GAME_OVER') break;
        next = applyDamageToPlayer(next, pid, 1, `${context.sourceCard.name} (Discard E)`, context.actor).state;
      }
      return next;
    },
  },

  mc_gain_temp_hp: {
    run: ({ state, op, context }) => {
      if (!context.sourceInstanceId) return state;
      const amount = Number(op.payload?.amount ?? 0);
      if (amount <= 0) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found || found.instance.currentHp === null) return state;
      const next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentHp: (inst.currentHp ?? 0) + amount,
        maxHp: (inst.maxHp ?? inst.currentHp ?? 0) + amount,
        customCounters: {
          ...inst.customCounters,
          tempHpUntilStart: (inst.customCounters?.tempHpUntilStart ?? 0) + amount,
        },
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: gained +${amount} HP until the start of your next turn.`
      );
    },
  },

  mc_expire_temp_hp: {
    run: ({ state, context }) => {
      if (!context.sourceInstanceId) return state;
      const found = findBoardInstance(state, context.sourceInstanceId);
      if (!found) return state;
      const tempGain = found.instance.customCounters?.tempHpUntilStart ?? 0;
      if (tempGain <= 0 || found.instance.currentHp === null) return state;
      const printedHp =
        (found.instance.card.hp ?? 1) + (found.instance.card.permHpBonus ?? 0);
      const newMaxHp = Math.max(printedHp, (found.instance.maxHp ?? printedHp) - tempGain);
      const newHp = Math.min(found.instance.currentHp, newMaxHp);
      const next = updateBoardInstance(state, context.sourceInstanceId, (inst) => ({
        ...inst,
        currentHp: newHp,
        maxHp: newMaxHp,
        customCounters: { ...inst.customCounters, tempHpUntilStart: 0 },
      }));
      return pushEvent(
        next,
        context.actor,
        'EFFECT',
        `${context.sourceCard.name}: temporary +${tempGain} HP expired (now ${newHp}/${newMaxHp} HP).`
      );
    },
  },

  mc_rule_d_discard_for_mat: {
    run: ({ state, op, remainingOps, context, api }) => {
      const p = state.players[context.actor];
      const candidates: PromptCandidate[] = p.hand.map((c, idx) => ({
        id: `hand:${context.actor}:${idx}`,
        label: c.isMpCard ? 'Facedown MP Card' : c.name,
        sublabel: 'Discard → +1 Material',
        ref: { kind: 'HAND_INDEX', owner: context.actor, index: idx },
      }));
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'hand is empty.'
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'HAND_INDEX') return state;
      const p = state.players[ref.owner];
      if (ref.index < 0 || ref.index >= p.hand.length) return state;
      const discarded = p.hand[ref.index];
      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [ref.owner]: {
            ...p,
            hand: p.hand.filter((_, i) => i !== ref.index),
            resources: {
              ...p.resources,
              machineMaterial: p.resources.machineMaterial + 1,
            },
          },
        },
      };
      next = sendCardToDiscard(next, ref.owner, discarded);
      return pushEvent(
        next,
        context.actor,
        'RESOLVE',
        `Machines L2 D (Use): discarded ${discarded.name} → +1 Material (${next.players[ref.owner].resources.machineMaterial}M).`
      );
    },
  },

  mc_rule_d_drone_for_mat: {
    run: ({ state, op, remainingOps, context, api }) => {
      const drones = findControlledDrones(state, context.actor).filter((inst) => {
        const f = findBoardInstance(state, inst.instanceId);
        return f ? !isSlotLocked(state, f.playerId, f.row, f.slotIndex) : false;
      });
      const candidates: PromptCandidate[] = drones.map((inst) => ({
        id: `board:${inst.instanceId}`,
        label: `Drone (${inst.row} #${inst.slotIndex + 1})`,
        sublabel: 'Destroy Drone → +1 Material',
        ref: { kind: 'BOARD_CARD', instanceId: inst.instanceId },
      }));
      return api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no Drone available to destroy.'
      ).state;
    },
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      let next = destroyBoardCardByInstanceId(
        state,
        ref.instanceId,
        context.actor,
        'Machines L2 D (Use)',
        { fromCardOrFactionEffect: true }
      );
      if (findBoardInstance(next, ref.instanceId)) return next;
      const p = next.players[context.actor];
      next = {
        ...next,
        players: {
          ...next.players,
          [context.actor]: {
            ...p,
            resources: { ...p.resources, machineMaterial: p.resources.machineMaterial + 1 },
          },
        },
      };
      return pushEvent(
        next,
        context.actor,
        'RESOLVE',
        `Machines L2 D (Use): destroyed 1 Drone → +1 Material (${next.players[context.actor].resources.machineMaterial}M).`
      );
    },
  },

  mc_rule_d_mat_for_drone: {
    run: ({ state, context }) => {
      const p = state.players[context.actor];
      if (p.resources.machineMaterial < 1 || p.deck.length === 0) return state;
      const spent: MatchState = {
        ...state,
        players: {
          ...state.players,
          [context.actor]: {
            ...p,
            resources: { ...p.resources, machineMaterial: p.resources.machineMaterial - 1 },
          },
        },
      };
      return playTopDeckAsDrone(spent, context.actor, { reason: 'Machines L2 D (Use)' }).state;
    },
  },

  mc_rule_g_exhaust_for_power: {
    applyTargets: ({ state, refs, context, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const found = findBoardInstance(state, ref.instanceId);
      if (!found || found.instance.exhausted) return state;
      let next = updateBoardInstance(state, ref.instanceId, (inst) => ({
        ...inst,
        exhausted: true,
      }));
      next = grantMachinePower(
        next,
        context.actor,
        1,
        `Machines L2 G (Use): exhausted ${found.instance.card.name}`,
        { autoStore: true }
      );
      const hooks = getEffectiveHooksForInstance(found.instance);
      for (const h of hooks) {
        if (h.onSelfExhausted) {
          next = h.onSelfExhausted({
            state: next,
            self: found.instance,
            owner: context.actor,
            api,
          });
        }
      }
      return next;
    },
    run: ({ state }) => state,
  },

  mc_rule_r_discharge_spell: {
    applyTargets: ({ state, refs, context }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const spent = spendAvailableMachinePower(state, context.actor, 1);
      if (spent.spent < 1) return spent.state;
      return destroyBoardCardByInstanceId(
        spent.state,
        ref.instanceId,
        context.actor,
        'Machines L2 R (Use): Discharged 1 Power',
        { fromCardOrFactionEffect: true }
      );
    },
    run: ({ state }) => state,
  },

  mc_rule_e_discard_drone: {
    applyTargets: ({ state, refs }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'DISCARD_INDEX') return state;
      return resolveDiscardCardAsDroneAtIndex(
        state,
        ref.owner,
        ref.index,
        'Machines L4 E (Use)'
      );
    },
    run: ({ state }) => state,
  },
};

const MC001_COLLECTOR_OPS: EffectOp[] = [
  { op: 'FACTION_CUSTOM', handlerId: 'mc_gain_power', label: 'Create 3 Power', payload: { amount: 3 } },
  { op: 'DRAW_CARDS', count: 1, target: 'actor' },
];

const MC003_RECYCLER_OPS: EffectOp[] = [
  { op: 'FACTION_CUSTOM', handlerId: 'mc_play_discard_as_drone', label: 'Play Discard as Drone' },
];

const MC004_DRONE_CANNON_OPS: EffectOp[] = [
  { op: 'FACTION_CUSTOM', handlerId: 'mc_drone_cannon', label: 'Destroy Drone → 1 DMG' },
];

const MC012_SCRUBBER_AUTO_OPS: EffectOp[] = [
  { op: 'FACTION_CUSTOM', handlerId: 'mc_scrubber_reset_stat', label: 'Reset Altered Stat' },
];

const MC013_DEFENDER_HP_OPS: EffectOp[] = [
  { op: 'FACTION_CUSTOM', handlerId: 'mc_defender_heal_2', label: 'Heal up to 2 missing HP' },
];

const MC021_PYLON_OPS: EffectOp[] = [
  { op: 'FACTION_CUSTOM', handlerId: 'mc_pylon_generate', label: 'Create X Power' },
];

const MC023_SAPPER_S_OPS: EffectOp[] = [
  { op: 'DEAL_DAMAGE', amount: 2, filter: 'ANY_BUILDING', minTargets: 0, maxTargets: 1 },
];

const MC028_NUCLEAR_S_OPS: EffectOp[] = [
  { op: 'FACTION_CUSTOM', handlerId: 'mc_gain_power', label: 'Create 8 Power', payload: { amount: 8 } },
];

export const MACHINES_CARDS: Record<string, CardScriptDefinition> = {
  MC001: {
    cardId: 'MC001',
    // Collector: (Auto): Store 3 | D (Auto): Create 3 Power. Draw 1 card. Initialize
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'mc_allocate_store_on_enter' },
      ...MC001_COLLECTOR_OPS,
    ],
    phaseAuto: { D: MC001_COLLECTOR_OPS },
    hooks: makeStoreHooks(3),
  },

  MC002: {
    cardId: 'MC002',
    // Jumpstart: (Play): Create 2 Power and 1 Material, then play as a Drone 1 card from your discard
    // (Auto): This card's controller takes 2 damage when this card leaves the field
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'mc_gain_power', label: 'Create 2 Power', payload: { amount: 2 } },
      { op: 'ADJUST_RESOURCE', key: 'machineMaterial', delta: 1 },
      { op: 'FACTION_CUSTOM', handlerId: 'mc_play_discard_as_drone', label: 'Play Discard as Drone' },
    ],
    hooks: {
      onBeforeLeaveField: ({ state, self, owner, api }) =>
        api.dealDamageToPlayer(state, owner, 2, self.card.name, owner).state,
    },
  },

  MC003: {
    cardId: 'MC003',
    // Recycler: S (Auto): Play as a Drone 1 card from your discard. Initialize
    onPlay: MC003_RECYCLER_OPS,
    phaseAuto: { S: MC003_RECYCLER_OPS },
  },

  MC004: {
    cardId: 'MC004',
    // Drone Cannon: S (Auto): Destroy 1 Drone to deal 1 damage to a target. Initialize
    onPlay: MC004_DRONE_CANNON_OPS,
    phaseAuto: { S: MC004_DRONE_CANNON_OPS },
  },

  MC005: {
    cardId: 'MC005',
    // Lightning Rod:
    // (Auto): Redirects to itself all Back card effects used by opponents targeting other cards without this effect
    // (Auto): This card takes 1 less damage from all sources
    hooks: {
      getIncomingDamageReduction: () => 1,
      onAllyTargetedByEffect: ({
        state,
        self,
        owner,
        targetInst,
        activeOp,
        remainingOps,
        originalContext,
        otherRefs,
        api,
      }) => {
        if (originalContext.actor === owner) return null;
        if (targetInst.instanceId === self.instanceId) return null;
        if (targetInst.controller !== owner) return null;
        const srcRegion = originalContext.sourceCard.region;
        const srcIsBack =
          srcRegion === 'Back' ||
          srcRegion === 'Past' ||
          (originalContext.sourceInstanceId
            ? api.findBoardInstance(state, originalContext.sourceInstanceId)?.row === 'back'
            : false);
        if (!srcIsBack) return null;
        if (getEffectiveHooksForInstance(targetInst).some((h) => Boolean(h.onAllyTargetedByEffect))) {
          return null;
        }

        let next = api.pushEvent(
          state,
          owner,
          'EFFECT',
          `${self.card.name} (Auto): redirected ${originalContext.sourceCard.name}'s Back card effect from ${targetInst.card.name} onto itself!`
        );
        const redirectedRefs = [
          { kind: 'BOARD_CARD' as const, instanceId: self.instanceId },
          ...(otherRefs ?? []).map((r) => {
            if (r.kind !== 'BOARD_CARD') return r;
            const rf = api.findBoardInstance(next, r.instanceId);
            if (
              rf &&
              rf.instance.controller === owner &&
              rf.instance.instanceId !== self.instanceId &&
              !getEffectiveHooksForInstance(rf.instance).some((h) => Boolean(h.onAllyTargetedByEffect))
            ) {
              return { kind: 'BOARD_CARD' as const, instanceId: self.instanceId };
            }
            return r;
          }),
        ];
        next = applyTargetedEffectOp(next, activeOp, redirectedRefs, originalContext);
        if (next.pendingPrompt) {
          if (remainingOps.length > 0) {
            const contItem: StackItem = {
              kind: 'ACTIVATE_CARD_EFFECT',
              id: `cont-${next.nextEventSeq}`,
              actor: originalContext.actor,
              sourceCard: originalContext.sourceCard,
              sourceInstanceId: originalContext.sourceInstanceId,
              abilityId: 'continuation',
              label: `${originalContext.sourceCard.name} (continued)`,
              spd: 0,
              ops: remainingOps,
            };
            return { ...next, resolutionQueue: [contItem, ...next.resolutionQueue] };
          }
          return next;
        }
        return api.runEffectOps(next, remainingOps, originalContext);
      },
    },
  },

  MC006: {
    cardId: 'MC006',
    // Firewall:
    // (Auto): While active, give minions and buildings on your field with 0 ATK or no ATK stat:
    // "(Auto): When this card is attacked, deal 1 damage to its attacker before it joins the battle"
    hooks: {
      onBeforeJoinBattle: (args) => {
        const { state, self, owner, attacker, api } = args;
        const target = (args as { target?: BoardCardInstance }).target;
        if (!target) return state;
        if (target.controller !== owner) return state;
        if (!instIsMinion(target) && !instIsBuilding(target)) return state;
        const targetAtk = getEffectiveBoardAtk(state, owner, target);
        if (targetAtk !== null && targetAtk !== 0) return state;
        let next = api.pushEvent(
          state,
          owner,
          'EFFECT',
          `${self.card.name} (Auto): ${target.card.name} was attacked — dealing 1 damage to ${attacker.card.name} before it joins battle!`
        );
        return api.dealDamageToBoardCard(
          next,
          attacker.instanceId,
          1,
          `${self.card.name} (${target.card.name})`,
          owner,
          { sourceInstanceId: self.instanceId }
        ).state;
      },
    },
  },

  MC007: {
    cardId: 'MC007',
    // Repair Spire:
    // (Auto): Store 3
    // (Play): Banish under this card up to 3 of your other minions or buildings on the field
    // G/R (Use): Replay for free one of the cards banished by this card
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'mc_allocate_store_on_enter' },
      { op: 'FACTION_CUSTOM', handlerId: 'mc_repair_spire_banish', label: 'Banish up to 3' },
    ],
    abilities: [
      {
        abilityId: 'mc007-gr-replay',
        label: 'G/R (Use): Replay Banished Card',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        preValidate: ({ state, playerId, sourceInstanceId }) => {
          if (hasOutsideFieldPlayDiscardTax(state, playerId) && state.players[playerId].hand.length < 1) {
            return 'Requires 1 card in hand to discard to play a card from outside the field.';
          }
          if (sourceInstanceId) {
            const selfInst = findBoardInstance(state, sourceInstanceId)?.instance;
            return selfInst && selfInst.banishedUnder.length > 0
              ? null
              : 'Repair Spire has no banished cards to replay.';
          }
          const hasBanished = collectControlledInstances(state, playerId).some(
            (inst) => inst.card.id === 'MC007' && inst.banishedUnder.length > 0
          );
          return hasBanished ? null : 'Repair Spire has no banished cards to replay.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_repair_spire_replay', label: 'Replay Banished' }],
      },
    ],
    hooks: makeStoreHooks(3),
  },

  MC008: {
    cardId: 'MC008',
    // Resource Hub: (Auto): Store 10 | E (Auto): Create 1 Material for every 2 Loyalty to Machines you have
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_allocate_store_on_enter' }],
    phaseAuto: {
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_resource_hub_e', label: '+Material per 2 Loyalty' }],
    },
    hooks: makeStoreHooks(10),
  },

  MC009: {
    cardId: 'MC009',
    // Merger:
    // (Play): Choose 2 cards with different names from each other and "Merger" that have an HP stat on your field.
    // This card gains the text, type, stats of both, then destroys them
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_merger_play', label: 'Merge 2 Cards' }],
    hooks: {
      getDynamicCardSpd: ({ card, self }) =>
        (card.spd ?? 0) + (self?.customCounters?.mergedSpdBonus ?? 0),
    },
  },

  MC010: {
    cardId: 'MC010',
    // Infiltrator:
    // (Play): Move this card onto an opponent's field, but you maintain control of this card
    // (Auto): Does not count toward a Back slot limit. When this card leaves the field or is made inactive,
    // deal 2 damage to the owner of the field this card occupies
    // S (Auto): Choose and reveal a card from the hand of the owner of the field this card occupies. Initialize
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'mc_infiltrator_move', label: 'Infiltrate Opponent Field' },
      { op: 'FACTION_CUSTOM', handlerId: 'mc_infiltrator_reveal', label: 'Reveal Opponent Hand Card' },
    ],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_infiltrator_reveal', label: 'Reveal Opponent Hand Card' }],
    },
    hooks: {
      ignoreSlotLimit: () => true,
      onBeforeLeaveField: ({ state, self, owner, api }) => {
        if (self.customFlags?.infiltratorLeaveDamaged) return state;
        const found = findBoardInstance(state, self.instanceId);
        const fieldOwner = found ? found.playerId : otherPlayer(owner);
        let next = updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, infiltratorLeaveDamaged: true },
        }));
        return api.dealDamageToPlayer(next, fieldOwner, 2, self.card.name, owner).state;
      },
      onBeforeBecomeInactive: ({ state, self, owner, api }) => {
        if (self.customFlags?.infiltratorLeaveDamaged) return state;
        const found = findBoardInstance(state, self.instanceId);
        const fieldOwner = found ? found.playerId : otherPlayer(owner);
        let next = updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, infiltratorLeaveDamaged: true },
        }));
        return api.dealDamageToPlayer(next, fieldOwner, 2, self.card.name, owner).state;
      },
    },
  },

  MC011: {
    cardId: 'MC011',
    // Dampener:
    // (Auto): Reduce the damage of any Back cards that damage your minions by 1
    // (Auto): When this card enters battle with a card, lower the ATK of its target by 1 until the end of the turn
    hooks: {
      getAllyIncomingDamageReduction: ({ owner, target, options }) => {
        if (!options?.isBackSource) return 0;
        if (target.controller !== owner) return 0;
        if (!instIsMinion(target)) return 0;
        return 1;
      },
      onAttackBegins: ({ state, self, attackerOwner, target, api }) => {
        if (getEffectiveBoardAtk(state, target.controller, target) === null) return state;
        const next = api.updateBoardInstance(state, target.instanceId, (inst) => ({
          ...inst,
          tempAtkDeltaUntilEot: inst.tempAtkDeltaUntilEot - 1,
        }));
        return api.pushEvent(
          next,
          attackerOwner,
          'EFFECT',
          `${self.card.name} (Auto): lowered ${target.card.name}'s ATK by 1 until End of Turn.`
        );
      },
      onBeforeJoinBattle: (args) => {
        const { state, self, owner, attacker, api } = args;
        const target = (args as { target?: BoardCardInstance }).target;
        if (!target || target.instanceId !== self.instanceId) return state;
        if (getEffectiveBoardAtk(state, attacker.controller, attacker) === null) return state;
        const next = api.updateBoardInstance(state, attacker.instanceId, (inst) => ({
          ...inst,
          tempAtkDeltaUntilEot: inst.tempAtkDeltaUntilEot - 1,
        }));
        return api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Auto): lowered attacker ${attacker.card.name}'s ATK by 1 until End of Turn.`
        );
      },
    },
  },

  MC012: {
    cardId: 'MC012',
    // Scrubber:
    // (Auto): Store 2
    // S (Auto): Reset a single altered stat of a card on the field. Initialize
    // G/R (Use): Reduce a spell's DUR by 1, or Discharge 5 to destroy a spell instead
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'mc_allocate_store_on_enter' },
      ...MC012_SCRUBBER_AUTO_OPS,
    ],
    phaseAuto: { S: MC012_SCRUBBER_AUTO_OPS },
    abilities: [
      {
        abilityId: 'mc012-gr-use',
        label: 'G/R (Use): -1 Spell DUR or Discharge 5 → Destroy Spell',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        opt: true,
        preValidate: ({ state, playerId, card }) => {
          const hasSpell =
            collectTargetCandidates(state, 'ANY_SPELL', {
              actor: playerId,
              sourceCard: card,
              sourceInstanceId: null,
            }).length > 0;
          return hasSpell ? null : 'No Spell on the field to target.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_scrubber_use', label: 'Scrub Spell' }],
      },
    ],
    hooks: makeStoreHooks(2),
  },

  MC013: {
    cardId: 'MC013',
    // Defender:
    // (Auto): Store 4
    // S (Auto): Heal up to 2 missing HP
    // (Auto): When another ally is attacked, [(Use): Discharge 2 to make this card join the battle instead. Repeatable]
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_allocate_store_on_enter' }],
    phaseAuto: { S: MC013_DEFENDER_HP_OPS },
    hooks: {
      ...makeStoreHooks(4),
      onAllyTargetedByAttack: ({
        state,
        self,
        owner,
        targetInst,
        attackerInstanceId,
        attackerOwner,
      }) => {
        if (state.pendingPrompt !== null) return null;
        if (self.instanceId === targetInst.instanceId) return null;
        const selfFound = findBoardInstance(state, self.instanceId);
        const slotOwner = selfFound?.playerId ?? owner;
        const slotRow = selfFound?.row ?? self.row;
        const slotIdx = selfFound?.slotIndex ?? self.slotIndex;
        if (isSlotLocked(state, slotOwner, slotRow, slotIdx)) return null;
        if (getTotalAvailableMachinePowerInState(state, owner) < 2) return null;
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: owner,
            title: `${self.card.name} (Auto) — Intercept Attack?`,
            description: `${targetInst.card.name} is being attacked. Discharge 2 Power to make ${self.card.name} join the battle instead?`,
            options: [
              {
                label: `Discharge 2 Power → ${self.card.name} intercepts attack`,
                ops: [
                  {
                    op: 'FACTION_CUSTOM',
                    handlerId: 'mc_defender_intercept',
                    label: 'Intercept Attack',
                    payload: {
                      attackerInstanceId,
                      attackerOwner,
                      defenderId: self.instanceId,
                      targetOwner: owner,
                    },
                  },
                ],
              },
              {
                label: `Decline (let ${targetInst.card.name} be attacked)`,
                ops: [
                  {
                    op: 'FACTION_CUSTOM',
                    handlerId: 'mc_defender_decline',
                    label: 'Decline Intercept',
                    payload: {
                      attackerInstanceId,
                      attackerOwner,
                      targetInstanceId: targetInst.instanceId,
                      targetOwner: owner,
                    },
                  },
                ],
              },
            ],
            remainingOps: [],
            context: {
              actor: owner,
              sourceCard: self.card,
              sourceInstanceId: self.instanceId,
            },
          },
        };
      },
    },
  },

  MC014: {
    cardId: 'MC014',
    // Vaporize: (Play): Destroy an active card, or Discharge 2 to remove it from the game instead
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_vaporize_play', label: 'Vaporize Active Card' }],
  },

  MC015: {
    cardId: 'MC015',
    // Waste Reprocesser:
    // (Auto): When a card on an opponent's field is destroyed, you may [(Use): Discharge 4 to create 1 Material and draw 1 card]
    hooks: {
      onAnyCardDestroyed: ({ state, self, owner, destroyedInst, fieldOwner }) => {
        if ((fieldOwner ?? destroyedInst.controller) === owner) return state;
        const turnKey = `${state.turnNumber}:${state.activePlayer}`;
        if (self.customStringFlags?.wasteReprocesserUsedTurnKey === turnKey) return state;
        if (getTotalAvailableMachinePowerInState(state, owner) < 4) return state;
        if (state.pendingPrompt) {
          const item: StackItem = {
            kind: 'ACTIVATE_CARD_EFFECT',
            id: `stack-${state.nextEventSeq}`,
            actor: owner,
            sourceCard: self.card,
            sourceInstanceId: self.instanceId,
            abilityId: 'mc015-trigger',
            label: 'Waste Reprocesser (Auto)',
            spd: 0,
            ops: [
              {
                op: 'CHOOSE_ONE',
                promptTitle: `${self.card.name} — Discharge 4 Power?`,
                options: [
                  {
                    label: 'Discharge 4 Power → +1 Material & Draw 1 card',
                    ops: [
                      {
                        op: 'FACTION_CUSTOM',
                        handlerId: 'mc_waste_reprocesser_accept',
                        label: 'Discharge 4 → +1M & Draw 1',
                      },
                    ],
                  },
                  { label: 'Skip', ops: [] },
                ],
              },
            ],
          };
          return { ...state, resolutionQueue: [...state.resolutionQueue, item] };
        }
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: owner,
            title: `${self.card.name} — Discharge 4 Power?`,
            description: 'An opponent card was destroyed. Discharge 4 Power to create 1 Material and draw 1 card?',
            options: [
              {
                label: 'Discharge 4 Power → +1 Material & Draw 1 card',
                ops: [
                  {
                    op: 'FACTION_CUSTOM',
                    handlerId: 'mc_waste_reprocesser_accept',
                    label: 'Discharge 4 → +1M & Draw 1',
                  },
                ],
              },
              { label: 'Skip', ops: [] },
            ],
            remainingOps: [],
            context: {
              actor: owner,
              sourceCard: self.card,
              sourceInstanceId: self.instanceId,
            },
          },
        };
      },
    },
  },

  MC016: {
    cardId: 'MC016',
    // Striker:
    // (Auto): This card deals X (equal to remaining damage to a max of 5) damage to the controller
    // of any card this card deals more damage than that card had remaining HP
    // C (Use): Discharge 2 to gain 1 ATK this turn. Repeatable 2
    abilities: [
      {
        abilityId: 'mc016-c-use',
        label: 'C (Use): Discharge 2 → +1 ATK (Repeatable 2)',
        activationType: 'USE',
        allowedPhases: ['C'],
        opt: false,
        preValidate: ({ state, playerId, sourceInstanceId }) => {
          if (getTotalAvailableMachinePowerInState(state, playerId) < 2) {
            return 'Requires 2 Power to Discharge.';
          }
          if (sourceInstanceId) {
            const inst = findBoardInstance(state, sourceInstanceId)?.instance;
            if (!inst) return 'Striker not found.';
            const uses =
              inst.customCounters?.strikerUsedTurn === state.turnNumber
                ? inst.customCounters?.strikerUses ?? 0
                : 0;
            return uses < 3 ? null : 'Striker Repeatable 2 limit (3 uses) reached this turn.';
          }
          const hasUseLeft = collectControlledInstances(state, playerId).some((inst) => {
            if (inst.card.id !== 'MC016') return false;
            const uses =
              inst.customCounters?.strikerUsedTurn === state.turnNumber
                ? inst.customCounters?.strikerUses ?? 0
                : 0;
            return uses < 3;
          });
          return hasUseLeft ? null : 'Striker Repeatable 2 limit (3 uses) reached this turn.';
        },
        ops: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_striker_use', label: 'Discharge 2 → +1 ATK' }],
      },
    ],
    hooks: {
      onBattleDamageDealt: ({ state, self, attackerOwner, target, targetOwner, dealt, api }) => {
        if (target.instanceId === self.instanceId) return state;
        const hpBefore = getEffectiveBoardHp(target);
        if (hpBefore === null) return state;
        const excess = Math.min(5, Math.max(0, dealt - hpBefore));
        if (excess <= 0) return state;
        return api.dealDamageToPlayer(
          state,
          targetOwner,
          excess,
          `${self.card.name} (Overkill)`,
          attackerOwner
        ).state;
      },
    },
  },

  MC017: {
    cardId: 'MC017',
    // Zapper:
    // (Auto): Store 5
    // (Auto): Set this minion's ATK to X (equal to Stored Power in this card)
    // G/R (Exh): Discharge 2 to deal 3 damage to a non-player target. Repliable
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_allocate_store_on_enter' }],
    abilities: [
      {
        abilityId: 'mc017-gr-exh',
        label: 'G/R (Exh): Discharge 2 → 3 DMG to Card (Re)',
        activationType: 'EXH',
        allowedPhases: ['G', 'R'],
        repliable: true,
        opt: true,
        preValidate: ({ state, playerId }) =>
          getTotalAvailableMachinePowerInState(state, playerId) >= 2
            ? null
            : 'Zapper requires 2 Power to Discharge.',
        ops: [
          { op: 'FACTION_CUSTOM', handlerId: 'mc_discharge', label: 'Discharge 2', payload: { amount: 2 } },
          { op: 'DEAL_DAMAGE', amount: 3, filter: 'ANY_BOARD_CARD', minTargets: 1, maxTargets: 1 },
        ],
      },
    ],
    hooks: {
      ...makeStoreHooks(5),
      getBaseStats: (inst) => ({
        atk: Math.max(0, inst.customCounters?.storedPower ?? 0),
        hp: inst.currentHp,
      }),
    },
  },

  MC018: {
    cardId: 'MC018',
    // Battery: (Play): Create 2 Power | (Auto): Store 8
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'mc_allocate_store_on_enter' },
      { op: 'FACTION_CUSTOM', handlerId: 'mc_gain_power', label: 'Create 2 Power', payload: { amount: 2 } },
    ],
    hooks: makeStoreHooks(8),
  },

  MC019: {
    cardId: 'MC019',
    // Overdrive Booster: (Auto): Your minions deal 1 more damage in battle with their ATK stat
    hooks: {
      modifyAllyAtk: ({ state, ally }) => {
        if (!state.inActiveBattle) return 0;
        if (!instIsMinion(ally)) return 0;
        const hasBaseAtkStat =
          ally.currentAtk !== null ||
          getEffectiveHooksForInstance(ally).some((h) => Boolean(h.getBaseStats));
        if (!hasBaseAtkStat) return 0;
        return 1;
      },
    },
  },

  MC020: {
    cardId: 'MC020',
    // Emergency Protocol:
    // (Re, Play): Play and exhaust 2 Drones from the top of your deck, then play and exhaust every card in your hand as a Drone.
    // All Drones played by this card can't unexhaust until the start of your next End phase
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'mc_emergency_protocol', label: 'Deploy Exhausted Drones' },
    ],
  },

  MC021: {
    cardId: 'MC021',
    // Pylon: (Auto): Store 5 | S (Auto): Create X Power (active buildings on your field). Initialize
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'mc_allocate_store_on_enter' },
      ...MC021_PYLON_OPS,
    ],
    phaseAuto: { S: MC021_PYLON_OPS },
    hooks: makeStoreHooks(5),
  },

  MC022: {
    cardId: 'MC022',
    // Command Expansion:
    // (Auto): Gain 1 extra Front and Back slot to your field while this card is active.
    // This card does not count toward your Back slot limit
    hooks: {
      getSlotGrantDelta: () => ({ front: 1, back: 1 }),
      ignoreSlotLimit: () => true,
    },
  },

  MC023: {
    cardId: 'MC023',
    // Structure Sapper:
    // (Auto): The first time a card is damaged by this card, mark it
    // S (Auto): Deal 2 damage to up to 1 building. Initialize
    // D (Auto): Deal 1 damage to each marked card and gain X Power (equal to marked cards)
    onPlay: MC023_SAPPER_S_OPS,
    phaseAuto: {
      S: MC023_SAPPER_S_OPS,
      D: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_structure_sapper_d', label: 'Ping Marked & +Power' }],
    },
    hooks: {
      onAfterDealDamageToBoard: ({ state, self, target, dealt, api }) => {
        if (dealt <= 0) return state;
        if (target.markedByInstanceIds.includes(self.instanceId)) {
          return state;
        }
        return api.updateBoardInstance(state, target.instanceId, (inst) => ({
          ...inst,
          markedByInstanceIds: Array.from(new Set([...inst.markedByInstanceIds, self.instanceId])),
        }));
      },
    },
  },

  MC024: {
    cardId: 'MC024',
    // Oblivion Virus:
    // C (Auto): When one of your cards enters battle, you may [(Use): Attach this card to another card in battle.
    // It remains active while attached this way. Repliable]
    // (Auto): If this card is destroyed, obliterate the card it's attached to
    hooks: {
      onBeforeJoinBattle: (args) => {
        const { state, self, owner, attacker, attackerOwner } = args;
        if (state.phase !== 'C') return state;
        if (isBoardCardInactive(self)) return state;
        const target = (args as { target?: BoardCardInstance; targetOwner?: PlayerId }).target;
        const turnKey = `${state.turnNumber}:${state.activePlayer}`;
        if (self.customStringFlags?.oblivionVirusUsedTurnKey === turnKey) return state;
        const currentHostId = self.customStringFlags?.attachedHostInstanceId ?? null;
        if (!currentHostId) {
          const selfFound = findBoardInstance(state, self.instanceId);
          if (
            selfFound &&
            isSlotLocked(state, selfFound.playerId, selfFound.row, selfFound.slotIndex)
          ) {
            return state;
          }
        }
        const involvesOwnCard =
          attackerOwner === owner || (target !== undefined && target.controller === owner);
        if (!involvesOwnCard) return state;

        const candidates: BoardCardInstance[] = [];
        if (attacker.instanceId !== self.instanceId && attacker.instanceId !== currentHostId) {
          candidates.push(attacker);
        }
        if (
          target &&
          target.instanceId !== self.instanceId &&
          target.instanceId !== currentHostId
        ) {
          candidates.push(target);
        }
        if (candidates.length === 0) return state;

        const options: Array<{ label: string; ops: EffectOp[] }> = candidates.map((host) => ({
          label: `Attach ${self.card.name} to ${host.card.name}`,
          ops: [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'mc_oblivion_virus_attach',
              label: `Attach to ${host.card.name}`,
              payload: { virusId: self.instanceId, hostInstanceId: host.instanceId },
            },
          ],
        }));
        options.push({ label: 'Skip (do not attach)', ops: [] });

        if (state.pendingPrompt) return state;
        return {
          ...state,
          pendingPrompt: {
            kind: 'CHOOSE_OPTION',
            player: owner,
            title: `${self.card.name} C (Auto) — Attach to Card in Battle?`,
            description: 'Attach Oblivion Virus to another card in this battle (remains active; obliterates host if destroyed).',
            options,
            remainingOps: [],
            context: {
              actor: owner,
              sourceCard: self.card,
              sourceInstanceId: self.instanceId,
            },
          },
        };
      },
      onDestroyed: ({ state, self, owner }) => {
        const hostId = self.customStringFlags?.attachedHostInstanceId;
        if (!hostId) return state;
        if (!findBoardInstance(state, hostId)) return state;
        return obliterateBoardCardByInstanceId(
          state,
          hostId,
          owner,
          `${self.card.name} destroyed`,
          { fromCardOrFactionEffect: true }
        );
      },
    },
  },

  MC025: {
    cardId: 'MC025',
    // Reboot: (Re, Play): Remove from the game 5 cards from the top of your deck, draw 2 cards, then to set your HP to 10
    onPlay: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_reboot_play', label: 'Reboot (RFG 5 → Draw 2, 10 HP)' }],
  },

  MC026: {
    cardId: 'MC026',
    // Destruction Protocol:
    // (Play): Destroy all your active Drones on the field
    // (Auto): Each time an active card you control is destroyed while this card is active, deal 1 damage to a target.
    // Opposing players may not be targeted unless there are no more opposing cards with HP that can be targeted by this effect
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'mc_destruction_protocol_play', label: 'Destroy All Active Drones' },
    ],
    hooks: {
      onControlledCardDestroyed: ({ state, self, owner, destroyedInst }) => {
        if (!isSpellDestroyedOrObliteratedGuard(self)) return state;
        if (destroyedInst.instanceId === self.instanceId) return state;
        if (isBoardCardInactive(destroyedInst)) return state;
        const triggerOp: EffectOp = {
          op: 'FACTION_CUSTOM',
          handlerId: 'mc_destruction_protocol_dmg',
          label: '1 DMG to Target',
        };
        if (state.pendingPrompt) {
          const item: StackItem = {
            kind: 'ACTIVATE_CARD_EFFECT',
            id: `stack-${state.nextEventSeq}`,
            actor: owner,
            sourceCard: self.card,
            sourceInstanceId: self.instanceId,
            abilityId: 'mc026-trigger',
            label: `${self.card.name} (Auto)`,
            spd: 0,
            ops: [triggerOp],
          };
          return { ...state, resolutionQueue: [...state.resolutionQueue, item] };
        }
        return runEffectOps(state, [triggerOp], {
          actor: owner,
          sourceCard: self.card,
          sourceInstanceId: self.instanceId,
        });
      },
    },
  },

  MC027: {
    cardId: 'MC027',
    // Power Materializer:
    // (Auto): Store 6
    // (Play): Create 1 Material
    // G/R (Use): Discharge 6 Power to create 1 Material. Repliable
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'mc_allocate_store_on_enter' },
      { op: 'ADJUST_RESOURCE', key: 'machineMaterial', delta: 1 },
    ],
    abilities: [
      {
        abilityId: 'mc027-gr-use',
        label: 'G/R (Use): Discharge 6 → +1 Material (Re)',
        activationType: 'USE',
        allowedPhases: ['G', 'R'],
        repliable: true,
        opt: true,
        preValidate: ({ state, playerId }) =>
          getTotalAvailableMachinePowerInState(state, playerId) >= 6
            ? null
            : 'Power Materializer requires 6 Power to Discharge.',
        ops: [
          { op: 'FACTION_CUSTOM', handlerId: 'mc_discharge', label: 'Discharge 6', payload: { amount: 6 } },
          { op: 'ADJUST_RESOURCE', key: 'machineMaterial', delta: 1 },
        ],
      },
    ],
    hooks: makeStoreHooks(6),
  },

  MC028: {
    cardId: 'MC028',
    // Nuclear Plant:
    // (Auto): Store 15
    // E (Auto): While in a discard, if this card was destroyed before entering the discard, deal 1 damage to everything
    // S (Auto): Create 8 Power. Initialize
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'mc_allocate_store_on_enter' },
      ...MC028_NUCLEAR_S_OPS,
    ],
    phaseAuto: { S: MC028_NUCLEAR_S_OPS },
    phaseAutoInDiscard: {
      E: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_nuclear_plant_discard_e', label: '1 DMG to Everything' }],
    },
    hooks: makeStoreHooks(15),
  },

  MC029: {
    cardId: 'MC029',
    // Forcefielder:
    // (Play): Gain 1 HP until the start of your next turn
    // D (Exh): Gain 1 HP. Initialize
    // E (Use): Discharge 2 to gain 2 HP until the start of your next turn
    onPlay: [
      { op: 'FACTION_CUSTOM', handlerId: 'mc_gain_temp_hp', label: '+1 Temp HP', payload: { amount: 1 } },
      { op: 'GAIN_SELF_HP', amount: 1 },
    ],
    phaseAuto: {
      S: [{ op: 'FACTION_CUSTOM', handlerId: 'mc_expire_temp_hp', label: 'Expire Temp HP' }],
    },
    abilities: [
      {
        abilityId: 'mc029-d-exh',
        label: 'D (Exh): Gain 1 HP',
        activationType: 'EXH',
        allowedPhases: ['D'],
        opt: true,
        ops: [{ op: 'GAIN_SELF_HP', amount: 1 }],
      },
      {
        abilityId: 'mc029-e-use',
        label: 'E (Use): Discharge 2 → +2 Temp HP',
        activationType: 'USE',
        allowedPhases: ['E'],
        opt: true,
        preValidate: ({ state, playerId }) =>
          getTotalAvailableMachinePowerInState(state, playerId) >= 2
            ? null
            : 'Forcefielder requires 2 Power to Discharge.',
        ops: [
          { op: 'FACTION_CUSTOM', handlerId: 'mc_discharge', label: 'Discharge 2', payload: { amount: 2 } },
          { op: 'FACTION_CUSTOM', handlerId: 'mc_gain_temp_hp', label: '+2 Temp HP', payload: { amount: 2 } },
        ],
      },
    ],
  },
};
