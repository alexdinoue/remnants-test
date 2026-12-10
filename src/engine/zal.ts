import {
  findBoardInstance,
  isBoardCardInactive,
  isSlotLocked,
  normalizePlayerBoardSlots,
  orphanCardsForPlayer,
  pushEvent,
  removeFromShelterLists,
  revertCardToOriginalFace,
  sendCardToDiscard,
} from './board';
import { getEffectiveHooksForInstance } from './cards';
import { getEngineOpsApi, releaseBanishedUnder } from './damage';
import { getEffectiveFactionTier, hasFactionAccess } from './factionAccess';
import { NON_ZAL_FACTIONS, getEffectiveLoyalty } from './factions';
import { rescueOrphanedHusksL3 } from './geneHunters';
import type {
  BoardRow,
  CardDefinition,
  EngineOpsApi,
  FactionRuleActionId,
  MatchState,
  NonZalFactionId,
  PlayerId,
  PlayerState,
} from './types';

export const ZAL_GENERATOR_SPELL_CARD_ID = 'ZAL_GENERATOR_SPELL';

export function makeVoidCardDefinition(baseCard: CardDefinition, owner: PlayerId): CardDefinition {
  return {
    ...baseCard,
    isMpCard: false,
    faceState: 'VOID',
    originalFace: baseCard.originalFace ?? { ...baseCard },
    originalOwner: baseCard.originalOwner ?? owner,
    type: 'Void Card',
    cost: '0',
    atk: null,
    hp: null,
    spd: 0,
    dur: null,
    effects: '',
  };
}

export function getDeclaredFactionCount(player: PlayerState): number {
  return NON_ZAL_FACTIONS.filter((f) => (player.loyalty[f] ?? 0) > 0).length;
}

export function applyZalGsDeckSetup(state: MatchState): MatchState {
  let next = state;

  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = next.players[pid];
    let voidCount = 0;
    let purityRestoredCount = 0;

    const transformCard = (c: CardDefinition): CardDefinition => {
      if (c.faceState === 'VOID') {
        const orig = c.originalFace;
        if (
          p.allFactionsL0 &&
          orig &&
          orig.faction !== 'Zal' &&
          (orig.loyaltyLevel ?? 0) <= 1
        ) {
          purityRestoredCount += 1;
          return {
            ...revertCardToOriginalFace(c),
            originalOwner: c.originalOwner ?? pid,
            l0Override: true,
          };
        }
        return c;
      }

      if (c.faction === 'Zal') {
        if (!p.usesZal) {
          voidCount += 1;
          return makeVoidCardDefinition(c, pid);
        }
        return c;
      }

      const req = c.loyaltyLevel ?? 0;
      const declared = p.loyalty[c.faction] ?? 0;
      if (p.allFactionsL0 && req <= 1) {
        if (req > declared) purityRestoredCount += 1;
        return { ...c, originalOwner: c.originalOwner ?? pid, l0Override: true };
      }
      if (req > declared) {
        voidCount += 1;
        return makeVoidCardDefinition(c, pid);
      }
      return c;
    };

    const nextHand = p.hand.map(transformCard);
    const nextDeck = p.deck.map(transformCard);

    if (voidCount > 0 || purityRestoredCount > 0) {
      next = {
        ...next,
        players: {
          ...next.players,
          [pid]: {
            ...p,
            hand: nextHand,
            deck: nextDeck,
          },
        },
      };
      if (purityRestoredCount > 0) {
        next = pushEvent(
          next,
          pid,
          'EFFECT',
          `Purity GS: restored ${purityRestoredCount} L0/L1 card(s) to L0 for ${p.name}.`
        );
      }
      if (voidCount > 0) {
        next = pushEvent(
          next,
          pid,
          'INFO',
          `GS Setup: converted ${voidCount} illegal card(s) in ${p.name}'s hand/deck into Void Cards.`
        );
      }
    }
  }

  return next;
}

export function isForcedRuleActiveFor(
  state: MatchState,
  playerId: PlayerId,
  ruleId: string
): boolean {
  const forced = state.players[playerId].forcedOpponentRuleActivation;
  return Boolean(forced && forced.ruleId === ruleId);
}

export function suppressFactionTierForBothPlayers(
  state: MatchState,
  faction: NonZalFactionId,
  tier: number,
  sourceInstanceId: string,
  expiresOnStartOf?: PlayerId
): MatchState {
  let next = state;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = next.players[pid];
    next = {
      ...next,
      players: {
        ...next.players,
        [pid]: {
          ...p,
          suppressedFactionTiers: [
            ...(p.suppressedFactionTiers ?? []),
            { faction, tier, sourceInstanceId, expiresOnStartOf },
          ],
        },
      },
    };
  }
  return next;
}

export function clearSuppressedFactionTiersBySource(
  state: MatchState,
  sourceInstanceId: string
): MatchState {
  let next = state;
  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const p = next.players[pid];
    if (!p.suppressedFactionTiers || p.suppressedFactionTiers.length === 0) continue;
    const remaining = p.suppressedFactionTiers.filter(
      (s) => s.sourceInstanceId !== sourceInstanceId
    );
    if (remaining.length !== p.suppressedFactionTiers.length) {
      next = {
        ...next,
        players: {
          ...next.players,
          [pid]: { ...p, suppressedFactionTiers: remaining },
        },
      };
    }
  }
  return next;
}

export function applySubjugateLock(
  state: MatchState,
  targetPlayerId: PlayerId,
  expiresOnStartOf: PlayerId
): MatchState {
  const target = state.players[targetPlayerId];
  return {
    ...state,
    players: {
      ...state.players,
      [targetPlayerId]: {
        ...target,
        extraDiscardCostUntilStartOf: expiresOnStartOf,
        blockCostReductionUntilStartOf: expiresOnStartOf,
      },
    },
  };
}

export function recomputeChimeraRuleSuppression(
  state: MatchState,
  playerId: PlayerId,
  excludingInstanceId?: string
): MatchState {
  const hasSuppressor = [
    ...state.players.P1.frontSlots,
    ...state.players.P1.backSlots,
    ...state.players.P2.frontSlots,
    ...state.players.P2.backSlots,
  ].some(
    (inst) =>
      inst !== null &&
      inst.instanceId !== excludingInstanceId &&
      inst.controller === playerId &&
      !inst.effectsDisabled &&
      !isBoardCardInactive(inst) &&
      Boolean(inst.customFlags?.suppressesGainedRules)
  );
  const p = state.players[playerId];
  if (p.suppressAllLr0AndGrantedRules === hasSuppressor) return state;
  return {
    ...state,
    players: {
      ...state.players,
      [playerId]: {
        ...p,
        suppressAllLr0AndGrantedRules: hasSuppressor,
      },
    },
  };
}

export interface ManipulatableFactionRule {
  ruleId: FactionRuleActionId;
  faction: NonZalFactionId;
  minTier: number;
  label: string;
}

const ALL_ACTIVATABLE_FACTION_RULES: ManipulatableFactionRule[] = [
  { ruleId: 'KINGDOM_E_DISCARD_LEVEL', faction: 'Kingdom', minTier: 0, label: 'Kingdom E (Use): Discard LV+ → +1 LV' },
  { ruleId: 'KINGDOM_S_LEVEL_UP', faction: 'Kingdom', minTier: 2, label: 'Kingdom L2 S (Use): +1 LV (Skip D/C)' },
  { ruleId: 'SORCERERS_GR_DISCARD_3MP_DRAW_1', faction: 'Sorcerers', minTier: 1, label: 'Sorcerers L1 G/R (Use): 3 MP → Draw 1' },
  { ruleId: 'MACHINES_S_GENERATE', faction: 'Machines', minTier: 0, label: 'Machines S (Use): +1M / +4P' },
  { ruleId: 'MACHINES_D_RECYCLE', faction: 'Machines', minTier: 2, label: 'Machines L2 D (Use): Recycle / Drone' },
  { ruleId: 'MACHINES_G_EXHAUST_FOR_POWER', faction: 'Machines', minTier: 2, label: 'Machines L2 G (Use): Exhaust Minion → +1P' },
  { ruleId: 'MACHINES_R_DISCHARGE_SPELL', faction: 'Machines', minTier: 2, label: 'Machines L2 R (Use): Discharge 1 → Destroy 0-DUR Spell' },
  { ruleId: 'MACHINES_E_DISCARD_DRONE', faction: 'Machines', minTier: 4, label: 'Machines L4 E (Use): Play Discard as Drone' },
  { ruleId: 'ARENA_D_SIDELINE', faction: 'Arena', minTier: 0, label: 'Arena D (Use): Sideline 1' },
  { ruleId: 'ARENA_D_HEADLINE', faction: 'Arena', minTier: 2, label: 'Arena L2 D (Use): Headline 1' },
  { ruleId: 'ARENA_GR_BOOS_TO_CHEER', faction: 'Arena', minTier: 1, label: 'Arena G/R (Use): 2 Boos → +1 Cheer' },
  { ruleId: 'ARENA_GR_CHEERS_TO_BOO', faction: 'Arena', minTier: 1, label: 'Arena G/R (Use): 2 Cheers → +1 Boo' },
  { ruleId: 'GENE_GR_HAND_TO_HUSK', faction: 'Gene Hunters', minTier: 0, label: 'Gene Hunters G/R (Use): Hand → Husk' },
  { ruleId: 'GENE_GR_ABSORB_BOARD', faction: 'Gene Hunters', minTier: 0, label: 'Gene Hunters G/R (Use): Absorb Board Card' },
  { ruleId: 'GENE_L3_MOVE_ANY', faction: 'Gene Hunters', minTier: 3, label: 'Gene Hunters L3 G/R (Use): Move Any Card' },
];

export function getOpponentActivatableFactionRules(opponent: PlayerState): ManipulatableFactionRule[] {
  return ALL_ACTIVATABLE_FACTION_RULES.filter((r) => {
    const tier = getEffectiveFactionTier(opponent, r.faction);
    if (tier !== null && tier >= r.minTier) return true;
    return hasFactionAccess(opponent, r.faction, r.minTier, r.ruleId);
  });
}

export function getEffectiveLoyaltyForCardComparison(
  player: PlayerState,
  faction: NonZalFactionId
): number {
  return getEffectiveLoyalty(player, faction);
}

export function moveBoardCardToEmptySlot(
  state: MatchState,
  instanceId: string,
  destRow: BoardRow,
  destSlotIndex: number,
  api: EngineOpsApi
): { state: MatchState; moved: boolean; reason?: string } {
  const found = findBoardInstance(state, instanceId);
  if (!found) {
    return { state, moved: false, reason: 'Card not found on board.' };
  }
  if (isSlotLocked(state, found.playerId, found.row, found.slotIndex)) {
    return { state, moved: false, reason: 'Source slot is locked.' };
  }
  if (isSlotLocked(state, found.playerId, destRow, destSlotIndex)) {
    return { state, moved: false, reason: 'Destination slot is locked.' };
  }

  const p = state.players[found.playerId];
  const destSlots = destRow === 'front' ? [...p.frontSlots] : [...p.backSlots];
  if (destSlotIndex < 0 || destSlotIndex >= destSlots.length || destSlots[destSlotIndex] !== null) {
    return { state, moved: false, reason: 'Destination slot is not empty.' };
  }

  const movedInst = {
    ...found.instance,
    row: destRow,
    slotIndex: destSlotIndex,
  };

  let nextFront = [...p.frontSlots];
  let nextBack = [...p.backSlots];
  if (found.row === 'front') nextFront[found.slotIndex] = null;
  else nextBack[found.slotIndex] = null;
  if (destRow === 'front') nextFront[destSlotIndex] = movedInst;
  else nextBack[destSlotIndex] = movedInst;

  let next: MatchState = {
    ...state,
    players: {
      ...state.players,
      [found.playerId]: {
        ...p,
        frontSlots: nextFront,
        backSlots: nextBack,
      },
    },
  };

  next = normalizePlayerBoardSlots(next, found.playerId);
  next = pushEvent(
    next,
    found.instance.controller,
    'EFFECT',
    `Moved ${movedInst.card.name} from ${found.row} #${found.slotIndex + 1} to ${destRow} #${destSlotIndex + 1}.`
  );

  for (const pid of ['P1', 'P2'] as PlayerId[]) {
    const watchers = [...next.players[pid].frontSlots, ...next.players[pid].backSlots].filter(
      (b) => b !== null && !isBoardCardInactive(b)
    );
    for (const w of watchers) {
      const freshW = findBoardInstance(next, w!.instanceId);
      const freshMoved = findBoardInstance(next, instanceId);
      if (!freshW || !freshMoved) continue;
      for (const h of getEffectiveHooksForInstance(freshW.instance)) {
        if (h.onCardMoved) {
          next = h.onCardMoved({
            state: next,
            self: freshW.instance,
            owner: freshW.instance.controller,
            movedInst: freshMoved.instance,
            api,
          });
        }
      }
    }
  }

  return { state: next, moved: true };
}

export function removeBoardCardForNonDestroyLeave(
  state: MatchState,
  instanceId: string,
  reason: string,
  api?: EngineOpsApi,
  options?: { destroyerInstanceId?: string }
): {
  state: MatchState;
  removed: NonNullable<ReturnType<typeof findBoardInstance>> | null;
} {
  const found = findBoardInstance(state, instanceId);
  if (!found) return { state, removed: null };
  if (isSlotLocked(state, found.playerId, found.row, found.slotIndex)) {
    return {
      state: pushEvent(
        state,
        found.instance.controller,
        'EFFECT',
        `Locked slot prevented ${found.instance.card.name} from leaving the field.`
      ),
      removed: null,
    };
  }

  const opsApi = api ?? getEngineOpsApi();
  let next = state;
  for (const h of getEffectiveHooksForInstance(found.instance)) {
    if (h.onBeforeLeaveField) {
      const latestSelf = findBoardInstance(next, instanceId)?.instance ?? found.instance;
      next = h.onBeforeLeaveField({
        state: next,
        self: latestSelf,
        owner: latestSelf.controller,
        destroyerInstanceId: options?.destroyerInstanceId,
        reason,
        api: opsApi,
      });
    }
  }

  const latestFound = findBoardInstance(next, instanceId);
  if (!latestFound) return { state: next, removed: null };
  if (isSlotLocked(next, latestFound.playerId, latestFound.row, latestFound.slotIndex)) {
    return {
      state: pushEvent(
        next,
        latestFound.instance.controller,
        'EFFECT',
        `Locked slot prevented ${latestFound.instance.card.name} from leaving the field.`
      ),
      removed: null,
    };
  }

  const inst = latestFound.instance;
  const boardOwner = latestFound.playerId;
  const p = next.players[boardOwner];
  const nextFront =
    latestFound.row === 'front'
      ? p.frontSlots.map((s, i) => (i === latestFound.slotIndex ? null : s))
      : p.frontSlots;
  const nextBack =
    latestFound.row === 'back'
      ? p.backSlots.map((s, i) => (i === latestFound.slotIndex ? null : s))
      : p.backSlots;

  next = {
    ...next,
    players: {
      ...next.players,
      [boardOwner]: { ...p, frontSlots: nextFront, backSlots: nextBack },
    },
  };
  next = removeFromShelterLists(next, boardOwner, inst.instanceId);
  next = normalizePlayerBoardSlots(next, boardOwner);

  if (inst.attachedMp.length > 0) {
    next = orphanCardsForPlayer(next, inst.owner, inst.attachedMp, {
      forceMp: true,
      reason,
    });
  }
  for (const abs of inst.absorbedCards ?? []) {
    const absCard = abs.faceDownHusk
      ? { ...abs.card, originalOwner: abs.originalOwner, faceState: 'HUSK' as const }
      : { ...abs.card, originalOwner: abs.originalOwner };
    next = rescueOrphanedHusksL3(next, inst.controller, [absCard], {
      reason,
      api: opsApi,
    });
  }
  for (const att of inst.attachedActiveCards ?? []) {
    for (const h of getEffectiveHooksForInstance(att)) {
      if (h.onBeforeLeaveField) {
        next = h.onBeforeLeaveField({
          state: next,
          self: att,
          owner: att.controller,
          destroyerInstanceId: options?.destroyerInstanceId,
          reason,
          api: opsApi,
        });
      }
    }
    next = sendCardToDiscard(next, att.controller, {
      ...att.card,
      originalOwner: att.owner ?? att.controller,
    });
  }
  if ((inst.banishedUnder?.length ?? 0) > 0) {
    next = releaseBanishedUnder(next, inst, reason);
  }

  return { state: next, removed: latestFound };
}
