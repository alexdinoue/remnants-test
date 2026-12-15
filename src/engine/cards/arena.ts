import { notifyCardExhausted } from '../arena';
import {
  applyLivingOnNonDrawHandEntry,
  collectSortedActiveBoardInstances,
  findBoardInstance,
  getEffectiveBoardAtk,
  isBoardCardInactive,
  isSlotLocked,
  makeBoardInstance,
  normalizePlayerBoardSlots,
  orphanCardsForPlayer,
  otherPlayer,
  removeFromShelterLists,
  revertCardToOriginalFace,
  updateBoardInstance,
} from '../board';
import { heraldCardWithResult } from '../chronites';
import { releaseBanishedUnder } from '../damage';
import { runEffectOps } from '../effectRunner';
import { hasFactionAccess } from '../factionAccess';
import {
  canPayHeadlineCrowdMemberCost,
  cardHasFaction,
  cardMatchesNameSubstring,
  isMinionCard,
} from '../factions';
import { detachOrphanedAbsorbedCardsFromHost } from '../geneHunters';
import { buryBoardInstance } from '../reanimators';
import { payHeadlineCrowdMemberCost } from '../targetedEffects';
import type {
  AttackStackItem,
  BoardCardInstance,
  CardScriptDefinition,
  CustomOpHandler,
  EngineOpsApi,
  MatchState,
  PlayerId,
  PromptCandidate,
  StackItem,
} from '../types';
import { removeBoardCardForNonDestroyLeave } from '../zal';
import { getCardScript, getEffectiveHooksForInstance } from './index';

type LeaveKindType = 'BOUNCE_HAND' | 'TUCK_DECK' | 'BANISH' | 'BURY';

function handleComebackChampLeave(
  state: MatchState,
  self: BoardCardInstance,
  owner: PlayerId,
  destroyer: PlayerId | 'SYSTEM',
  reason: string,
  api: EngineOpsApi
): { state: MatchState; prevent: boolean } {
  const found = api.findBoardInstance(state, self.instanceId);
  if (!found) return { state, prevent: false };
  const count = found.instance.customCounters?.comebackCount ?? 0;

  if (count >= 1) {
    const obliterated = api.obliterateBoardCard(
      state,
      found.playerId,
      found.row,
      found.slotIndex,
      destroyer,
      `${self.card.name} (Auto): Comeback #2 — obliterated instead of leaving (${reason})`,
      { bypassSave: true }
    );
    return { state: obliterated, prevent: true };
  }

  let next = state;
  for (const h of getEffectiveHooksForInstance(found.instance)) {
    if (h.onBeforeLeaveField) {
      const latestSelf = api.findBoardInstance(next, self.instanceId)?.instance ?? found.instance;
      next = h.onBeforeLeaveField({
        state: next,
        self: latestSelf,
        owner: latestSelf.controller,
        reason: `${self.card.name} Comeback #1 replay`,
        api,
      });
    }
  }
  const latestFound = api.findBoardInstance(next, self.instanceId);
  if (!latestFound) return { state: next, prevent: true };

  const boardOwner = latestFound.playerId;
  const controller = latestFound.instance.controller;
  const baseCard = latestFound.instance.mimicOriginalCard ?? latestFound.instance.card;
  const trueOwner = baseCard.originalOwner ?? latestFound.instance.owner ?? controller;
  const freshInst = makeBoardInstance(
    latestFound.instance.instanceId,
    baseCard,
    controller,
    latestFound.row,
    latestFound.slotIndex,
    true,
    {
      owner: trueOwner,
      customFlags: { playedForFree: true },
      customCounters: { comebackCount: 1 },
    }
  );

  const p = next.players[boardOwner];
  const slots = latestFound.row === 'front' ? [...p.frontSlots] : [...p.backSlots];
  slots[latestFound.slotIndex] = freshInst;
  next = {
    ...next,
    cardsPlayedThisTurn: (next.cardsPlayedThisTurn ?? 0) + 1,
    players: {
      ...next.players,
      [boardOwner]: {
        ...p,
        frontSlots: latestFound.row === 'front' ? slots : p.frontSlots,
        backSlots: latestFound.row === 'back' ? slots : p.backSlots,
      },
    },
  };
  next = removeFromShelterLists(next, boardOwner, latestFound.instance.instanceId);
  next = normalizePlayerBoardSlots(next, boardOwner);

  if (latestFound.instance.attachedMp.length > 0) {
    next = orphanCardsForPlayer(next, controller, latestFound.instance.attachedMp, {
      forceMp: true,
      reason: `${self.card.name} Comeback #1 replay`,
    });
  }
  if ((latestFound.instance.absorbedCards ?? []).length > 0) {
    next = detachOrphanedAbsorbedCardsFromHost(
      next,
      latestFound.instance,
      `${self.card.name} Comeback #1 replay`,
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
            reason: `host ${self.card.name} Comeback #1 replay`,
            api,
          });
        }
      }
      const attOwner = att.owner ?? att.controller;
      next = orphanCardsForPlayer(next, attOwner, [{ ...att.card, originalOwner: attOwner }], {
        reason: `host ${self.card.name} Comeback #1 replay`,
      });
    }
  }
  if (latestFound.instance.banishedUnder.length > 0) {
    next = releaseBanishedUnder(next, latestFound.instance, `${self.card.name} Comeback #1 replay`);
  }

  next = api.pushEvent(
    next,
    owner,
    'EFFECT',
    `${self.card.name} (Auto): Comeback #1 — replayed for free and exhausted!`
  );
  next = notifyCardExhausted(next, freshInst.instanceId, api);

  const oppId = otherPlayer(controller);
  const allWatchers = collectSortedActiveBoardInstances(next).filter(
    (b) => b.instanceId !== freshInst.instanceId
  );
  for (const watcher of allWatchers) {
    const latestWatcher = findBoardInstance(next, watcher.instanceId);
    if (!latestWatcher) continue;
    const latestPlayed = findBoardInstance(next, freshInst.instanceId)?.instance ?? freshInst;
    for (const h of getEffectiveHooksForInstance(latestWatcher.instance)) {
      if (latestWatcher.instance.controller === controller && h.onOwnerPlayedCard) {
        next = h.onOwnerPlayedCard({
          state: next,
          self: latestWatcher.instance,
          owner: controller,
          playedInst: latestPlayed,
          api,
        });
      }
      if (latestWatcher.instance.controller === oppId && h.onOpponentPlayedCard) {
        next = h.onOpponentPlayedCard({
          state: next,
          self: latestWatcher.instance,
          owner: oppId,
          playedInst: latestPlayed,
          api,
        });
      }
    }
  }

  return { state: next, prevent: true };
}

function openFanFavoriteLeavePrompt(
  state: MatchState,
  self: BoardCardInstance,
  owner: PlayerId,
  leavePayload: Record<string, unknown>
): MatchState | null {
  if (self.customFlags?.fanFavoriteSavedThisTurn) return null;
  if (state.pendingPrompt) return null;
  const p = state.players[owner];
  if (p.resources.arenaCheers < 8) return null;

  return {
    ...state,
    pendingPrompt: {
      kind: 'CHOOSE_OPTION',
      player: owner,
      title: `${self.card.name} (Auto OPT) — Pay 8 Cheers to Replay?`,
      description: `${self.card.name} would leave the field (${String(leavePayload.reason ?? 'leave field')}). You may pay 8 Cheers to replay it for free (current Cheers: ${p.resources.arenaCheers}).`,
      options: [
        {
          label: `Pay 8 Cheers & Replay ${self.card.name} for free`,
          ops: [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'AR005_PAY_AND_REPLAY',
              payload: { instanceId: self.instanceId },
            },
          ],
        },
        {
          label: `Let ${self.card.name} leave normally`,
          ops: [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'AR005_LET_LEAVE',
              payload: { instanceId: self.instanceId, ...leavePayload },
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
}

export const ARENA_CUSTOM_OPS: Record<string, CustomOpHandler> = {
  AR004_TAG_PARTNER_SWAP: {
    run: ({ state, op, remainingOps, context, api }) => {
      const actorP = state.players[context.actor];
      const candidates: PromptCandidate[] = [];
      actorP.backSlots.forEach((slot) => {
        if (!slot) return;
        if (isSlotLocked(state, context.actor, 'back', slot.slotIndex)) return;
        if (!canPayHeadlineCrowdMemberCost(state, context.actor, slot).legal) return;
        const isCrowd = slot.card.faceState === 'CROWD_MEMBER';
        candidates.push({
          id: `board:${slot.instanceId}`,
          label: isCrowd ? `Crowd Member (${slot.card.name})` : slot.card.name,
          sublabel: `Back #${slot.slotIndex + 1} · Headline as new attacker`,
          ref: { kind: 'BOARD_CARD', instanceId: slot.instanceId },
        });
      });
      if (candidates.length === 0) return state;
      const res = api.promptZoneSelection(
        state,
        op,
        remainingOps,
        context,
        candidates,
        'no Back card available to Headline.',
        {
          minTargets: 0,
          maxTargets: 1,
          title: `${context.sourceCard.name} C (Auto → Use) — Tag In?`,
          description:
            'Optional: choose 1 Back card to Headline as the new attacker against the chosen target, then Sideline Tag Partner (or Skip to keep attacking with Tag Partner).',
        }
      );
      return res.state;
    },
    applyTargets: ({ state, op, refs, context, cardCatalog, api }) => {
      const ref = refs[0];
      if (!ref || ref.kind !== 'BOARD_CARD') return state;
      const attackItem = op.payload?.attackItem as AttackStackItem | undefined;
      if (!attackItem) return state;
      const backFound = findBoardInstance(state, ref.instanceId);
      if (!backFound || backFound.row !== 'back') return state;

      if (
        backFound.instance.card.faceState === 'CROWD_MEMBER' &&
        backFound.instance.controller === context.actor
      ) {
        const check = canPayHeadlineCrowdMemberCost(state, context.actor, backFound.instance);
        if (!check.legal) {
          return api.pushEvent(
            state,
            context.actor,
            'ERROR',
            `Tag Partner could not Headline ${backFound.instance.card.name}: ${check.reason ?? 'unable to pay cost'}.`
          );
        }
      }

      const prevChainLen = state.replyChain.items.length;
      const wasChainActive = state.replyChain.active;
      let next = api.headlineBoardCard(state, ref.instanceId, {
        free: false,
        unexhausted: true,
        allowTempArenaOverCap: true,
        reason: `${context.sourceCard.name} Tag-In`,
        cardCatalog,
      });

      const openedHeadlinePlay =
        (!wasChainActive && next.replyChain.active) ||
        (next.replyChain.active && next.replyChain.items.length > prevChainLen);

      if (openedHeadlinePlay) {
        const finishItem = {
          kind: 'ACTIVATE_CARD_EFFECT' as const,
          id: `ar004-finish-${next.nextEventSeq}`,
          actor: context.actor,
          sourceCard: context.sourceCard,
          sourceInstanceId: context.sourceInstanceId,
          abilityId: 'ar004-finish-tag-swap',
          label: `${context.sourceCard.name} (finish Tag-In)`,
          spd: 0,
          ops: [
            {
              op: 'FACTION_CUSTOM' as const,
              handlerId: 'AR004_FINISH_TAG_SWAP',
              payload: {
                tagPartnerInstanceId: context.sourceInstanceId,
                headlinedInstanceId: ref.instanceId,
                attackItem,
              },
            },
          ],
          isOuterContinuation: true,
        };
        return {
          ...next,
          nextEventSeq: next.nextEventSeq + 1,
          resolutionQueue: [finishItem, ...next.resolutionQueue],
        };
      }

      // Face-up Back card moved immediately without opening a nested card-play Reply Chain
      const newAtkFound = findBoardInstance(next, ref.instanceId);
      if (newAtkFound && newAtkFound.row === 'front') {
        if (context.sourceInstanceId) {
          next = updateBoardInstance(next, context.sourceInstanceId, (inst) => ({
            ...inst,
            customFlags: { ...inst.customFlags, tagPartnerSwappedThisAttack: true },
          }));
        }
        next = updateBoardInstance(next, newAtkFound.instance.instanceId, (inst) => ({
          ...inst,
          exhausted: true,
        }));
        if (
          context.sourceInstanceId &&
          findBoardInstance(next, context.sourceInstanceId)?.row === 'front'
        ) {
          next = api.sidelineBoardCard(next, context.sourceInstanceId, {
            actor: context.actor,
            reason: `${context.sourceCard.name} Tag-In`,
          });
        }
        const swappedAttack: AttackStackItem = {
          ...attackItem,
          id: `tag-atk-${next.nextEventSeq}`,
          attackerInstanceId: newAtkFound.instance.instanceId,
          attackerName: newAtkFound.instance.card.name,
          tagSwapResolved: true,
        };
        next = {
          ...next,
          nextEventSeq: next.nextEventSeq + 1,
          resolutionQueue: [...next.resolutionQueue, swappedAttack],
        };
      }
      return next;
    },
  },

  AR004_FINISH_TAG_SWAP: {
    run: ({ state, op, context, api }) => {
      const attackItem = op.payload?.attackItem as AttackStackItem | undefined;
      const headlinedInstanceId = String(op.payload?.headlinedInstanceId ?? '');
      const tagPartnerInstanceId =
        (op.payload?.tagPartnerInstanceId as string | null | undefined) ?? context.sourceInstanceId;
      if (!attackItem || !headlinedInstanceId) return state;

      const newAtkFound = findBoardInstance(state, headlinedInstanceId);
      // If the Headlined Crowd Member was countered or returned to Back on fizzle, do not Sideline Tag Partner;
      // AR004_RESUME_ATTACK will resume Tag Partner's original attack!
      if (!newAtkFound || newAtkFound.row !== 'front') {
        return state;
      }

      let next = state;
      if (tagPartnerInstanceId) {
        next = updateBoardInstance(next, tagPartnerInstanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, tagPartnerSwappedThisAttack: true },
        }));
      }

      next = updateBoardInstance(next, newAtkFound.instance.instanceId, (inst) => ({
        ...inst,
        exhausted: true,
      }));

      if (tagPartnerInstanceId && findBoardInstance(next, tagPartnerInstanceId)?.row === 'front') {
        next = api.sidelineBoardCard(next, tagPartnerInstanceId, {
          actor: context.actor,
          reason: `${context.sourceCard.name} Tag-In`,
        });
      }

      const swappedAttack: AttackStackItem = {
        ...attackItem,
        id: `tag-atk-${next.nextEventSeq}`,
        attackerInstanceId: newAtkFound.instance.instanceId,
        attackerName: newAtkFound.instance.card.name,
        tagSwapResolved: true,
      };
      // Append swappedAttack AFTER remaining outer continuations so all queued (Play) and (Auto) triggers
      // drain completely BEFORE swappedAttack begins Step 3/4/5 combat!
      return {
        ...next,
        nextEventSeq: next.nextEventSeq + 1,
        resolutionQueue: [...next.resolutionQueue, swappedAttack],
      };
    },
  },

  ARENA_POST_HEADLINE_ATTACK: {
    run: ({ state, op, context, api }) => {
      const attackerInstanceId = String(op.payload?.attackerInstanceId ?? '');
      const targetInstanceId = String(op.payload?.targetInstanceId ?? '');
      if (!attackerInstanceId || !targetInstanceId) return state;
      const tgtNow = findBoardInstance(state, targetInstanceId);
      const atkNow = findBoardInstance(state, attackerInstanceId);
      if (!tgtNow || tgtNow.row !== 'front' || !atkNow) return state;
      return api.enqueueAttackOnChain(
        state,
        context.actor,
        attackerInstanceId,
        tgtNow.instance.controller,
        tgtNow.instance.instanceId
      );
    },
  },

  AR_HEADLINE_DIRECT_INSTANCE: {
    run: ({ state, op, context, cardCatalog, api }) => {
      const targetInstanceId = String(op.payload?.targetInstanceId ?? '');
      if (!targetInstanceId) return state;
      const preFound = findBoardInstance(state, targetInstanceId);
      if (!preFound || preFound.row !== 'back') return state;
      const free = Boolean(op.payload?.free);
      const unexhausted = op.payload?.unexhausted === false ? false : true;
      const thenAttack = Boolean(op.payload?.thenAttack);

      if (
        !free &&
        preFound.instance.card.faceState === 'CROWD_MEMBER' &&
        preFound.instance.controller === context.actor
      ) {
        const check = canPayHeadlineCrowdMemberCost(state, context.actor, preFound.instance);
        if (!check.legal) {
          return api.pushEvent(
            state,
            context.actor,
            'ERROR',
            `Cannot Headline ${preFound.instance.card.name}: ${check.reason ?? 'unable to pay play cost.'}`
          );
        }
      }

      const prevChainLen = state.replyChain.items.length;
      const wasChainActive = state.replyChain.active;
      let next = api.headlineBoardCard(state, targetInstanceId, {
        free,
        unexhausted,
        reason: context.sourceCard.name,
        cardCatalog,
      });

      const openedHeadlinePlay =
        (!wasChainActive && next.replyChain.active) ||
        (next.replyChain.active && next.replyChain.items.length > prevChainLen);

      if (openedHeadlinePlay) {
        if (thenAttack && context.sourceInstanceId) {
          const contItem = {
            kind: 'ACTIVATE_CARD_EFFECT' as const,
            id: `hl-atk-cont-${next.nextEventSeq}`,
            actor: context.actor,
            sourceCard: context.sourceCard,
            sourceInstanceId: context.sourceInstanceId,
            abilityId: 'headline-attack-cont',
            label: `${context.sourceCard.name} (continued)`,
            spd: 0,
            ops: [
              {
                op: 'FACTION_CUSTOM' as const,
                handlerId: 'ARENA_POST_HEADLINE_ATTACK',
                payload: {
                  attackerInstanceId: context.sourceInstanceId,
                  targetInstanceId,
                },
              },
            ],
            isOuterContinuation: true,
          };
          next = {
            ...next,
            nextEventSeq: next.nextEventSeq + 1,
            resolutionQueue: [contItem, ...next.resolutionQueue],
          };
        }
        return next;
      }

      if (thenAttack && context.sourceInstanceId) {
        const tgtNow = findBoardInstance(next, targetInstanceId);
        if (tgtNow && findBoardInstance(next, context.sourceInstanceId)) {
          next = api.enqueueAttackOnChain(
            next,
            context.actor,
            context.sourceInstanceId,
            tgtNow.instance.controller,
            tgtNow.instance.instanceId
          );
        }
      }
      return next;
    },
  },

  AR004_RESUME_ATTACK: {
    run: ({ state, op, context }) => {
      const attackItem = op.payload?.attackItem as AttackStackItem | undefined;
      if (!attackItem) return state;
      const selfFound = context.sourceInstanceId
        ? findBoardInstance(state, context.sourceInstanceId)
        : null;
      if (selfFound?.instance.customFlags?.tagPartnerSwappedThisAttack) {
        return updateBoardInstance(state, selfFound.instance.instanceId, (inst) => ({
          ...inst,
          customFlags: { ...inst.customFlags, tagPartnerSwappedThisAttack: false },
        }));
      }
      // Player skipped Tag-In: queue the original attack with tagSwapResolved=true
      const resumed: AttackStackItem = {
        ...attackItem,
        id: `resume-atk-${state.nextEventSeq}`,
        tagSwapResolved: true,
      };
      return {
        ...state,
        resolutionQueue: [resumed, ...state.resolutionQueue],
      };
    },
  },

  AR005_PAY_AND_REPLAY: {
    run: ({ state, op, context, api, cardCatalog }) => {
      const instanceId = String(op.payload?.instanceId ?? context.sourceInstanceId ?? '');
      if (!instanceId) return state;
      const found = findBoardInstance(state, instanceId);
      if (!found) return state;
      const controller = found.instance.controller;
      const p = state.players[controller];
      if (p.resources.arenaCheers < 8) return state;

      let next: MatchState = {
        ...state,
        players: {
          ...state.players,
          [controller]: {
            ...p,
            resources: { ...p.resources, arenaCheers: p.resources.arenaCheers - 8 },
          },
        },
      };

      for (const h of getEffectiveHooksForInstance(found.instance)) {
        if (h.onBeforeLeaveField) {
          const latestSelf = findBoardInstance(next, instanceId)?.instance ?? found.instance;
          next = h.onBeforeLeaveField({
            state: next,
            self: latestSelf,
            owner: latestSelf.controller,
            reason: `${found.instance.card.name} paid 8 Cheers to replay`,
            api,
          });
        }
      }
      const latestFound = findBoardInstance(next, instanceId);
      if (!latestFound) return next;

      const boardOwner = latestFound.playerId;
      const bp = next.players[boardOwner];
      const baseCard = latestFound.instance.mimicOriginalCard ?? latestFound.instance.card;
      const trueOwner = baseCard.originalOwner ?? latestFound.instance.owner ?? controller;
      const arenaL2Unexhausted =
        cardHasFaction(baseCard, 'Arena') &&
        hasFactionAccess(next.players[controller], 'Arena', 2, undefined, next);
      const enterExhausted = isMinionCard(baseCard) && !arenaL2Unexhausted;

      const freshInst = makeBoardInstance(
        `inst-${next.nextInstanceSeq}`,
        baseCard,
        controller,
        latestFound.row,
        latestFound.slotIndex,
        enterExhausted,
        {
          owner: trueOwner,
          customFlags: { fanFavoriteSavedThisTurn: true, playedForFree: true },
        }
      );

      const slots = latestFound.row === 'front' ? [...bp.frontSlots] : [...bp.backSlots];
      slots[latestFound.slotIndex] = freshInst;
      next = {
        ...next,
        nextInstanceSeq: next.nextInstanceSeq + 1,
        cardsPlayedThisTurn: (next.cardsPlayedThisTurn ?? 0) + 1,
        players: {
          ...next.players,
          [boardOwner]: {
            ...bp,
            frontSlots: latestFound.row === 'front' ? slots : bp.frontSlots,
            backSlots: latestFound.row === 'back' ? slots : bp.backSlots,
          },
        },
      };
      next = removeFromShelterLists(next, boardOwner, latestFound.instance.instanceId);
      next = normalizePlayerBoardSlots(next, boardOwner);

      if (latestFound.instance.attachedMp.length > 0) {
        next = orphanCardsForPlayer(next, controller, latestFound.instance.attachedMp, {
          forceMp: true,
          reason: `${baseCard.name} replayed`,
        });
      }
      if ((latestFound.instance.absorbedCards ?? []).length > 0) {
        next = detachOrphanedAbsorbedCardsFromHost(
          next,
          latestFound.instance,
          `${baseCard.name} replayed`,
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
                reason: `host ${baseCard.name} replayed`,
                api,
              });
            }
          }
          const attOwner = att.owner ?? att.controller;
          next = orphanCardsForPlayer(next, attOwner, [{ ...att.card, originalOwner: attOwner }], {
            reason: `host ${baseCard.name} replayed`,
          });
        }
      }
      if (latestFound.instance.banishedUnder.length > 0) {
        next = releaseBanishedUnder(next, latestFound.instance, `${baseCard.name} replayed`);
      }

      next = api.pushEvent(
        next,
        controller,
        'EFFECT',
        `${baseCard.name} (Auto OPT): paid 8 Cheers to replay itself fresh for free!`
      );
      if (enterExhausted) {
        next = notifyCardExhausted(next, freshInst.instanceId, api);
      }

      const oppId = otherPlayer(controller);
      const allWatchers = collectSortedActiveBoardInstances(next).filter(
        (b) => b.instanceId !== freshInst.instanceId
      );
      for (const watcher of allWatchers) {
        const latestWatcher = findBoardInstance(next, watcher.instanceId);
        if (!latestWatcher) continue;
        const latestPlayed = findBoardInstance(next, freshInst.instanceId)?.instance ?? freshInst;
        for (const h of getEffectiveHooksForInstance(latestWatcher.instance)) {
          if (latestWatcher.instance.controller === controller && h.onOwnerPlayedCard) {
            next = h.onOwnerPlayedCard({
              state: next,
              self: latestWatcher.instance,
              owner: controller,
              playedInst: latestPlayed,
              api,
            });
          }
          if (latestWatcher.instance.controller === oppId && h.onOpponentPlayedCard) {
            next = h.onOpponentPlayedCard({
              state: next,
              self: latestWatcher.instance,
              owner: oppId,
              playedInst: latestPlayed,
              api,
            });
          }
        }
      }

      const script = getCardScript(baseCard);
      const liveFresh = findBoardInstance(next, freshInst.instanceId)?.instance ?? freshInst;
      if (!isBoardCardInactive(liveFresh) && script?.onPlay && script.onPlay.length > 0) {
        next = runEffectOps(
          next,
          script.onPlay,
          {
            actor: controller,
            sourceCard: baseCard,
            sourceInstanceId: liveFresh.instanceId,
          },
          cardCatalog
        );
      }
      return next;
    },
  },

  AR005_LET_LEAVE: {
    run: ({ state, op, context, api }) => {
      const instanceId = String(op.payload?.instanceId ?? context.sourceInstanceId ?? '');
      if (!instanceId) return state;
      const found = findBoardInstance(state, instanceId);
      if (!found) return state;

      const mode = String(op.payload?.mode ?? 'DESTROY');
      const reason = String(op.payload?.reason ?? 'left field');
      const destroyer = (op.payload?.destroyer as PlayerId | 'SYSTEM' | undefined) ?? 'SYSTEM';
      const destroyerInstanceId = op.payload?.destroyerInstanceId as string | undefined;

      if (mode === 'OBLITERATE') {
        return api.obliterateBoardCard(
          state,
          found.playerId,
          found.row,
          found.slotIndex,
          destroyer,
          reason,
          { bypassSave: true }
        );
      }
      if (mode === 'DESTROY') {
        return api.destroyBoardCard(
          state,
          found.playerId,
          found.row,
          found.slotIndex,
          destroyer,
          reason,
          { bypassSave: true, destroyerInstanceId }
        );
      }

      const leaveKind = (op.payload?.leaveKind as LeaveKindType | undefined) ?? 'BOUNCE_HAND';
      const controller = found.instance.controller;
      if (leaveKind === 'BURY') {
        return buryBoardInstance(state, controller, instanceId, api, null, {
          bypassLeaveReplacement: true,
        }).state;
      }
      if (leaveKind === 'BANISH' && /herald/i.test(reason)) {
        return heraldCardWithResult(state, controller, found.instance.card, 'FIELD', {
          fromInstanceId: instanceId,
          reason,
          bypassLeaveReplacement: true,
        }).state;
      }

      const removedRes = removeBoardCardForNonDestroyLeave(state, instanceId, reason, api, {
        leaveKind,
        bypassLeaveReplacement: true,
      });
      if (!removedRes.removed) return removedRes.state;
      const next = removedRes.state;
      const removedInst = removedRes.removed.instance;
      const baseCard = removedInst.mimicOriginalCard ?? removedInst.card;
      const trueOwner = baseCard.originalOwner ?? removedInst.owner ?? removedInst.controller;
      const removedCard = revertCardToOriginalFace({ ...baseCard, originalOwner: trueOwner });
      const ownerP = next.players[trueOwner];

      if (leaveKind === 'BOUNCE_HAND') {
        const handCard = applyLivingOnNonDrawHandEntry(removedCard, ownerP);
        return {
          ...next,
          players: {
            ...next.players,
            [trueOwner]: {
              ...ownerP,
              hand: [...ownerP.hand, handCard],
            },
          },
        };
      }
      if (leaveKind === 'TUCK_DECK') {
        const toBottom = /bottom/i.test(reason);
        return {
          ...next,
          players: {
            ...next.players,
            [trueOwner]: {
              ...ownerP,
              deck: toBottom
                ? [...ownerP.deck, removedCard]
                : [removedCard, ...ownerP.deck],
            },
          },
        };
      }

      // BANISH fallback -> Oblivion zone
      return {
        ...next,
        players: {
          ...next.players,
          [trueOwner]: {
            ...ownerP,
            oblivion: [removedCard, ...ownerP.oblivion],
          },
        },
      };
    },
  },
};

/**
 * Self-contained Arena card definitions (all 29 non-textless Arena cards; AR030 Lost Crowd Member is textless).
 * Every card owns its declarative scripts AND all passive/combat/crowd hooks in one place.
 */
export const ARENA_CARDS: Record<string, CardScriptDefinition> = {
  AR001: {
    cardId: 'AR001',
    // Taunting Combatant:
    // (Auto): Gain 1 ATK for the turn when a card is Headlined. OPT
    // C (Auto): Headline 1 from your field and 1 from an opponent's field
    phaseAuto: {
      C: [
        { op: 'HEADLINE_TARGET', filter: 'OWN_BACK_CARD', free: false, minTargets: 1 },
        { op: 'HEADLINE_TARGET', filter: 'OPPONENT_BACK_CARD', free: true, minTargets: 1 },
      ],
    },
    hooks: {
      onCardHeadlined: ({ state, self, owner, api }) => {
        if (self.customFlags?.tauntingHeadlinedThisTurn) return state;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          tempAtkDeltaUntilEot: inst.tempAtkDeltaUntilEot + 1,
          customFlags: { ...inst.customFlags, tauntingHeadlinedThisTurn: true },
        }));
        next = api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Auto OPT): gained +1 ATK this turn from a card being Headlined.`
        );
        return next;
      },
    },
  },

  AR002: {
    cardId: 'AR002',
    // Showoff:
    // (Auto): If this card survives battle without destroying a card, raise its HP by 1
    // C (Use): Temporarily set ATK to 0 until the next Regroup phase. Create 2 Boos
    abilities: [
      {
        abilityId: 'ar002-c-showoff',
        label: 'C (Use): Set ATK 0 until Regroup → +2 Boos',
        activationType: 'USE',
        allowedPhases: ['C'],
        opt: true,
        ops: [
          { op: 'SET_SELF_ATK_TEMP', value: 0, untilPhase: 'R' },
          { op: 'GAIN_ARENA_RESOURCE', kind: 'BOO', amount: 2 },
        ],
      },
    ],
    hooks: {
      onBattleComplete: ({ state, self, selfOwner, opponent, api }) => {
        const selfStillAlive = api.findBoardInstance(state, self.instanceId);
        const oppStillAlive = api.findBoardInstance(state, opponent.instanceId);
        if (!selfStillAlive || !oppStillAlive) return state;
        if (
          (selfStillAlive.instance.currentHp !== null && selfStillAlive.instance.currentHp <= 0) ||
          (oppStillAlive.instance.currentHp !== null && oppStillAlive.instance.currentHp <= 0)
        ) {
          return state;
        }
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentHp: (inst.currentHp ?? 0) + 1,
          maxHp: (inst.maxHp ?? 0) + 1,
        }));
        next = api.pushEvent(
          next,
          selfOwner,
          'EFFECT',
          `${self.card.name} (Auto): survived battle without destroying a card → +1 HP!`
        );
        return next;
      },
    },
  },

  AR003: {
    cardId: 'AR003',
    // Knockout Killjoy:
    // C (Auto): If this card attacks a card and it survives, Sideline that card
    hooks: {
      onBattleFailedToDestroyTarget: ({ state, self, attackerOwner, target, api }) => {
        if (state.phase !== 'C') return state;
        if (!api.findBoardInstance(state, target.instanceId)) return state;
        const next = api.sidelineBoardCard(state, target.instanceId, {
          actor: attackerOwner,
          reason: `${self.card.name} C (Auto) knocked out survivor`,
        });
        return api.pushEvent(
          next,
          attackerOwner,
          'EFFECT',
          `${self.card.name} C (Auto): Sidelined surviving defender ${target.card.name}!`
        );
      },
    },
  },

  AR004: {
    cardId: 'AR004',
    // Tag Partner:
    // C (Auto): When this card attacks and a target is chosen, after the Reply opportunity
    // you may [(Use): Headline 1 from your field and make it the new attacker of the chosen target, then Sideline this card]
    hooks: {
      onAfterAttackReply: ({ state, self, owner, attackItem, api }) => {
        if (state.phase !== 'C') return { state, paused: false };
        const actorP = state.players[owner];
        const hasEligibleBack = actorP.backSlots.some(
          (s) =>
            s !== null &&
            !isSlotLocked(state, owner, 'back', s.slotIndex) &&
            canPayHeadlineCrowdMemberCost(state, owner, s).legal
        );
        if (!hasEligibleBack) return { state, paused: false };
        const next = api.runEffectOps(
          state,
          [
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'AR004_TAG_PARTNER_SWAP',
              payload: { attackItem },
            },
            {
              op: 'FACTION_CUSTOM',
              handlerId: 'AR004_RESUME_ATTACK',
              payload: { attackItem },
            },
          ],
          {
            actor: owner,
            sourceCard: self.card,
            sourceInstanceId: self.instanceId,
          }
        );
        return { state: next, paused: Boolean(next.pendingPrompt) };
      },
    },
  },

  AR005: {
    cardId: 'AR005',
    // Fan Favorite:
    // (Play): Headline 1 for free
    // (Auto): When made to leave the field, you may pay 8 Cheers to replay this card for free. OPT
    onPlay: [{ op: 'HEADLINE_TARGET', filter: 'ANY_BACK_CARD', free: true, minTargets: 1 }],
    hooks: {
      onBeforeDestroy: ({
        state,
        self,
        owner,
        destroyer,
        destroyerInstanceId,
        reason,
        isObliterate,
        bypassSave,
      }) => {
        if (bypassSave || reason === 'manually destroyed in harness') {
          return { state, preventDestroy: false };
        }
        const prompted = openFanFavoriteLeavePrompt(state, self, owner, {
          mode: isObliterate ? 'OBLITERATE' : 'DESTROY',
          destroyer,
          destroyerInstanceId,
          reason,
        });
        if (!prompted) return { state, preventDestroy: false };
        return { state: prompted, preventDestroy: true };
      },
      onBeforeNonDestroyLeaveField: ({ state, self, owner, leaveKind, reason }) => {
        const prompted = openFanFavoriteLeavePrompt(state, self, owner, {
          mode: 'NON_DESTROY',
          leaveKind,
          reason,
        });
        if (!prompted) return { state, preventLeave: false };
        return { state: prompted, preventLeave: true };
      },
    },
  },

  AR006: {
    cardId: 'AR006',
    // Encore Chant:
    // R (Use): Sideline 1 and Headline 1. Then, if you have exactly one Front card, unexhaust it and take another Combat phase
    abilities: [
      {
        abilityId: 'ar006-r-encore',
        label: 'R (Use): Sideline 1, Headline 1 → Solo Front Extra Combat',
        activationType: 'USE',
        allowedPhases: ['R'],
        opt: true,
        ops: [{ op: 'ENCORE_CHANT_SEQUENCE' }],
      },
    ],
  },

  AR007: {
    cardId: 'AR007',
    // Excite Crowd:
    // (Play): Gain a cheer
    // (Auto): All your newly created Boos will now become Cheers instead
    onPlay: [{ op: 'GAIN_ARENA_RESOURCE', kind: 'CHEER', amount: 1 }],
    hooks: {
      interceptArenaResourceGain: ({ state, kind, amount }) => {
        if (kind === 'BOO' && amount > 0) {
          return { state, kind: 'CHEER', amount };
        }
        return null;
      },
    },
  },

  AR008: {
    cardId: 'AR008',
    // Crowd Drawer:
    // (Auto): If this card destroys a card, draw a card, then play a card from your hand as a Crowd Member
    hooks: {
      onBattleDestroyedTarget: ({ state, self, attackerOwner, api }) => {
        let next = api.drawCards(state, attackerOwner, 1, `${self.card.name} destroyed a card`);
        if (next.players[attackerOwner].hand.length > 0) {
          if (!next.pendingPrompt) {
            next = runEffectOps(
              next,
              [{ op: 'SIDELINE_FROM_HAND', count: 1, optional: false }],
              { actor: attackerOwner, sourceCard: self.card, sourceInstanceId: self.instanceId }
            );
          } else {
            const queuedItem: StackItem = {
              id: `ar008-sideline-${next.nextInstanceSeq}`,
              kind: 'ACTIVATE_CARD_EFFECT',
              actor: attackerOwner,
              sourceCard: self.card,
              sourceInstanceId: self.instanceId,
              abilityId: 'ar008-auto-sideline',
              label: `${self.card.name} (Auto) — Play Crowd Member from Hand`,
              ops: [{ op: 'SIDELINE_FROM_HAND', count: 1, optional: false }],
              spd: 0,
            };
            next = {
              ...next,
              nextInstanceSeq: next.nextInstanceSeq + 1,
              resolutionQueue: [...next.resolutionQueue, queuedItem],
            };
          }
        }
        return next;
      },
    },
  },

  AR009: {
    cardId: 'AR009',
    // Combo Partner:
    // C (Auto): After this card attacks, temporarily give an unexhausted minion 2 ATK this Combat phase
    hooks: {
      onBattleComplete: ({ state, self, selfOwner, isAttacker }) => {
        if (state.phase !== 'C' || !isAttacker) return state;
        if (!state.pendingPrompt) {
          return runEffectOps(
            state,
            [{ op: 'GRANT_COMBAT_ATK_BUFF', amount: 2, filter: 'UNEXHAUSTED_MINION' }],
            { actor: selfOwner, sourceCard: self.card, sourceInstanceId: self.instanceId }
          );
        }
        const queuedItem: StackItem = {
          id: `ar009-buff-${state.nextInstanceSeq}`,
          kind: 'ACTIVATE_CARD_EFFECT',
          actor: selfOwner,
          sourceCard: self.card,
          sourceInstanceId: self.instanceId,
          abilityId: 'ar009-auto-combat-buff',
          label: `${self.card.name} C (Auto) — +2 ATK This Combat`,
          ops: [{ op: 'GRANT_COMBAT_ATK_BUFF', amount: 2, filter: 'UNEXHAUSTED_MINION' }],
          spd: 0,
        };
        return {
          ...state,
          nextInstanceSeq: state.nextInstanceSeq + 1,
          resolutionQueue: [...state.resolutionQueue, queuedItem],
        };
      },
    },
  },

  AR010: {
    cardId: 'AR010',
    // Rile Crowd:
    // (Play): Gain a Boo
    // (Auto): All your newly created Cheers will now become Boos instead
    onPlay: [{ op: 'GAIN_ARENA_RESOURCE', kind: 'BOO', amount: 1 }],
    hooks: {
      interceptArenaResourceGain: ({ state, kind, amount }) => {
        if (kind === 'CHEER' && amount > 0) {
          return { state, kind: 'BOO', amount };
        }
        return null;
      },
    },
  },

  AR011: {
    cardId: 'AR011',
    // Cheap Shotter:
    // C (Auto): Set the HP of any card this card attacks to 1 until the end of this Combat phase
    hooks: {
      onAttackBegins: ({ state, self, attackerOwner, target, api }) => {
        if (state.phase !== 'C') return state;
        if (target.currentHp === null || target.currentHp <= 0) return state;
        const savedHp =
          (target.customCounters?.cheapShotSavedHp ?? 0) > 0
            ? target.customCounters!.cheapShotSavedHp
            : target.currentHp;
        let next = api.updateBoardInstance(state, target.instanceId, (inst) => ({
          ...inst,
          currentHp: 1,
          customCounters: {
            ...inst.customCounters,
            cheapShotSavedHp: savedHp,
          },
        }));
        next = api.pushEvent(
          next,
          attackerOwner,
          'EFFECT',
          `${self.card.name} C (Auto): set ${target.card.name}'s HP (${target.currentHp} → 1) until end of Combat!`
        );
        return next;
      },
    },
  },

  AR012: {
    cardId: 'AR012',
    // Maneater:
    // (Play): Destroy 3 cards with 1 or less HP. If fails to destroy 3 minions, destroy another own minion
    onPlay: [{ op: 'MANEATER_PLAY' }],
  },

  AR013: {
    cardId: 'AR013',
    // Solo Champion:
    // (Play): Sideline all Front cards on your field
    // (Auto): New minions you play or try to Headline on your side of the field are Sidelined
    onPlay: [{ op: 'SIDELINE_ALL_OWN_FRONT', excludeSelf: true }],
    hooks: {
      onOwnerPlayedCard: ({ state, self, owner, playedInst, api }) => {
        if (
          playedInst.instanceId === self.instanceId ||
          !playedInst.card.type.toLowerCase().includes('minion')
        ) {
          return state;
        }
        return api.sidelineBoardCard(state, playedInst.instanceId, {
          reason: `${self.card.name} (Auto) solo stage`,
        });
      },
      onCardHeadlined: ({ state, self, owner, headlinedInstanceId, headlinedOwner, api }) => {
        if (headlinedOwner !== owner || headlinedInstanceId === self.instanceId) return state;
        const found = api.findBoardInstance(state, headlinedInstanceId);
        if (!found || !found.instance.card.type.toLowerCase().includes('minion')) return state;
        return api.sidelineBoardCard(state, headlinedInstanceId, {
          reason: `${self.card.name} (Auto) solo stage`,
        });
      },
    },
  },

  AR014: {
    cardId: 'AR014',
    // Noxious Grappler:
    // (Play): Sideline 1 on your field and 1 on an opposing field
    // (Auto): Cannot attack players directly unless no other cards with HP on that player's field
    // C (Exh): Headline an opponent card and then attempt to attack it
    onPlay: [
      { op: 'SIDELINE_TARGET', filter: 'OWN_OTHER_FRONT_CARD', minTargets: 1, maxTargets: 1 },
      { op: 'SIDELINE_TARGET', filter: 'ENEMY_FRONT_CARD', minTargets: 1, maxTargets: 1 },
    ],
    abilities: [
      {
        abilityId: 'ar014-c-grapple',
        label: 'C (Exh): Headline Opponent Back Card & Attack It',
        activationType: 'EXH',
        allowedPhases: ['C'],
        preValidate: ({ state, playerId }) => {
          const opp = playerId === 'P1' ? 'P2' : 'P1';
          const hasOppBack = state.players[opp].backSlots.some((s) => s !== null);
          return hasOppBack ? null : 'Opponent has no Back cards to Headline.';
        },
        ops: [
          {
            op: 'HEADLINE_TARGET',
            filter: 'OPPONENT_BACK_CARD',
            free: true,
            minTargets: 1,
            thenAttack: true,
          },
        ],
      },
    ],
    hooks: {
      blocksDirectAttackWhileDefenderHasHpCards: true,
    },
  },

  AR015: {
    cardId: 'AR015',
    // Comeback Champ:
    // (Auto): If this card would leave the field, replay it for free and exhaust it.
    // If this is the second time this effect has activated for this card, obliterate it instead
    hooks: {
      onBeforeDestroy: ({ state, self, owner, destroyer, reason, bypassSave, api }) => {
        if (bypassSave || reason === 'manually destroyed in harness') {
          return { state, preventDestroy: false };
        }
        const res = handleComebackChampLeave(state, self, owner, destroyer, reason, api);
        return { state: res.state, preventDestroy: res.prevent };
      },
      onBeforeNonDestroyLeaveField: ({ state, self, owner, reason, api }) => {
        const res = handleComebackChampLeave(state, self, owner, 'SYSTEM', reason, api);
        return { state: res.state, preventLeave: res.prevent };
      },
    },
  },

  AR016: {
    cardId: 'AR016',
    // Crowd-Fueled Fighter:
    // (Auto): Destroy all newly made Cheers and Boos to gain 1 ATK for each Cheer and 1 HP for each Boo destroyed this way
    hooks: {
      interceptArenaResourceGain: ({ state, self, owner, kind, amount, api }) => {
        if (amount <= 0) return null;
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentAtk:
            kind === 'CHEER' ? (inst.currentAtk ?? 0) + amount : inst.currentAtk,
          currentHp: kind === 'BOO' ? (inst.currentHp ?? 0) + amount : inst.currentHp,
          maxHp: kind === 'BOO' ? (inst.maxHp ?? 0) + amount : inst.maxHp,
        }));
        next = api.pushEvent(
          next,
          owner,
          'EFFECT',
          `${self.card.name} (Auto): absorbed ${amount} ${kind === 'CHEER' ? 'Cheer' : 'Boo'}${amount > 1 ? 's' : ''} → +${amount} ${kind === 'CHEER' ? 'ATK' : 'HP'}!`
        );
        return { state: next, kind, amount: 0 };
      },
    },
  },

  AR017: {
    cardId: 'AR017',
    // Friendly Combatant:
    // (Play): Sideline 1
    // (Auto): If this card battles another card and they both survive, both cards gain 2 HP
    onPlay: [{ op: 'SIDELINE_TARGET', filter: 'ANY_FRONT_CARD', minTargets: 1, maxTargets: 1 }],
    hooks: {
      onBattleComplete: ({ state, self, selfOwner, opponent, api }) => {
        const liveSelf = api.findBoardInstance(state, self.instanceId);
        const liveOpp = api.findBoardInstance(state, opponent.instanceId);
        if (!liveSelf || !liveOpp) {
          return state;
        }
        if (
          (liveSelf.instance.currentHp !== null && liveSelf.instance.currentHp <= 0) ||
          (liveOpp.instance.currentHp !== null && liveOpp.instance.currentHp <= 0)
        ) {
          return state;
        }
        let next = api.updateBoardInstance(state, self.instanceId, (inst) => ({
          ...inst,
          currentHp: (inst.currentHp ?? 0) + 2,
          maxHp: (inst.maxHp ?? 0) + 2,
        }));
        next = api.updateBoardInstance(next, opponent.instanceId, (inst) => ({
          ...inst,
          currentHp: (inst.currentHp ?? 0) + 2,
          maxHp: (inst.maxHp ?? 0) + 2,
        }));
        next = api.pushEvent(
          next,
          selfOwner,
          'EFFECT',
          `${self.card.name} (Auto): both ${self.card.name} and ${opponent.card.name} survived → both gained +2 HP!`
        );
        return next;
      },
    },
  },

  AR018: {
    cardId: 'AR018',
    // Tired Combatant:
    // (Play): Exhaust this card. This card can't attack the turn it's played
    // (Auto): Draw a card when this card is exhausted
    onPlay: [{ op: 'EXHAUST_SELF_AND_LOCK_ATTACK_THIS_TURN' }],
    hooks: {
      onSelfExhausted: ({ state, self, owner, api }) =>
        api.drawCards(state, owner, 1, `${self.card.name} exhausted`),
    },
  },

  AR019: {
    cardId: 'AR019',
    // Desperation Dinosaur:
    // (Auto): Immune to destroy effects
    // (Play): Destroy all cards on your field (except self, immune!)
    // C (Auto): Play Crowd Members from your discard equal to the damage this card deals
    onPlay: [{ op: 'DESTROY_ALL_OWN_BOARD', excludeSelf: true }],
    hooks: {
      immuneToDestroyEffects: true,
      onBattleDamageDealt: ({ state, self, attackerOwner, dealt }) => {
        if (state.phase !== 'C' || dealt <= 0) return state;
        if (!state.pendingPrompt) {
          return runEffectOps(
            state,
            [{ op: 'PLAY_CROWD_MEMBERS_FROM_DISCARD', count: dealt }],
            { actor: attackerOwner, sourceCard: self.card, sourceInstanceId: self.instanceId }
          );
        }
        const queuedItem: StackItem = {
          id: `ar019-crowd-${state.nextInstanceSeq}`,
          kind: 'ACTIVATE_CARD_EFFECT',
          actor: attackerOwner,
          sourceCard: self.card,
          sourceInstanceId: self.instanceId,
          abilityId: 'ar019-auto-crowd',
          label: `${self.card.name} C (Auto) — Play Crowd Members from Discard`,
          ops: [{ op: 'PLAY_CROWD_MEMBERS_FROM_DISCARD', count: dealt }],
          spd: 0,
        };
        return {
          ...state,
          nextInstanceSeq: state.nextInstanceSeq + 1,
          resolutionQueue: [...state.resolutionQueue, queuedItem],
        };
      },
    },
  },

  AR020: {
    cardId: 'AR020',
    // Connected Combatant:
    // (Play): Search your deck for a card with "Combatant" in their name and play them for free
    onPlay: [{ op: 'SEARCH_DECK_BY_NAME', nameSubstring: 'Combatant', playForFree: true }],
  },

  AR021: {
    cardId: 'AR021',
    // Event Organizer:
    // (Play): Search your deck for a card with "Crowd" in their name and add it to your hand
    onPlay: [{ op: 'SEARCH_DECK_BY_NAME', nameSubstring: 'Crowd', playForFree: false }],
  },

  AR022: {
    cardId: 'AR022',
    // Beverage Distributor:
    // (Play): Sideline 1, then Unexhaust 1
    // (Auto): Gain 2 Cheers when a card with "tired" in its name on your field is Sidelined or unexhausted
    // D (Exh): Move this card to your Back
    onPlay: [
      { op: 'SIDELINE_TARGET', filter: 'ANY_FRONT_CARD', minTargets: 1, maxTargets: 1 },
      { op: 'UNEXHAUST_TARGET', filter: 'ANY_BOARD_CARD' },
    ],
    abilities: [
      {
        abilityId: 'ar022-d-move-back',
        label: 'D (Exh): Move to Back row',
        activationType: 'EXH',
        allowedPhases: ['D'],
        ops: [{ op: 'MOVE_SELF_TO_BACK' }],
      },
    ],
    hooks: {
      onCardSidelined: ({ state, self, owner, sidelinedCard, sidelinedOwner, api }) => {
        if (sidelinedOwner !== owner) return state;
        if (!cardMatchesNameSubstring(sidelinedCard, 'tired')) return state;
        return api.gainArenaResource(
          state,
          owner,
          'CHEER',
          2,
          `${self.card.name}: ${sidelinedCard.name} Sidelined`
        );
      },
      onCardUnexhausted: ({ state, self, owner, targetCard, api }) => {
        if (!cardMatchesNameSubstring(targetCard, 'tired')) return state;
        return api.gainArenaResource(
          state,
          owner,
          'CHEER',
          2,
          `${self.card.name}: ${targetCard.name} unexhausted`
        );
      },
    },
  },

  AR023: {
    cardId: 'AR023',
    // Eager Combatant:
    // (Play): Gain 1 ATK this turn
    // (Auto): This card deals 2 additional damage to minions with more ATK than itself
    onPlay: [{ op: 'MODIFY_SELF_ATK_EOT', delta: 1 }],
    hooks: {
      getDynamicAttackDamageBonus: ({ state, self, owner, target, targetOwner }) => {
        if (!target.card.type.toLowerCase().includes('minion')) return 0;
        const myAtk = getEffectiveBoardAtk(state, owner, self) ?? 0;
        const tgtAtk = getEffectiveBoardAtk(state, targetOwner, target) ?? 0;
        return tgtAtk > myAtk ? 2 : 0;
      },
    },
  },

  AR024: {
    cardId: 'AR024',
    // Confident Combatant:
    // (Play): Lose 1 ATK and 1 HP if you haven't Sidelined or removed a card from the field this turn
    // C (Use): Allow your opponent to choose this card's target (must be legal). Gains +2 ATK if attacking a card
    onPlay: [{ op: 'CONFIDENT_PLAY_CHECK' }],
    abilities: [
      {
        abilityId: 'ar024-c-taunt-attack',
        label: 'C (Use): Let opponent pick attack target (+2 ATK vs card)',
        activationType: 'USE',
        allowedPhases: ['C'],
        opt: true,
        ops: [{ op: 'CONFIDENT_OPPONENT_TARGET_ATTACK' }],
      },
    ],
  },

  AR025: {
    cardId: 'AR025',
    // Opening Combatant:
    // (Play): Immediately attack any legal target card. If none are available, attack your controller instead
    // (Auto): If this card deals damage and you have gained no Cheers this turn, gain 1 Cheer
    onPlay: [{ op: 'OPENING_IMMEDIATE_ATTACK' }],
    hooks: {
      onBattleDamageDealt: ({ state, self, attackerOwner, dealt, api }) => {
        if (dealt <= 0 || state.players[attackerOwner].gainedCheersThisTurn) return state;
        return api.gainArenaResource(state, attackerOwner, 'CHEER', 1, `${self.card.name} first blood`);
      },
    },
  },

  AR026: {
    cardId: 'AR026',
    // Spoilsport:
    // G (Play): Skip to your Regroup phase
    // (Auto): At your opponent's Start phase, gain 1 Boo. Gain 1 more Boo at your opponent's End phase
    onPlay: [{ op: 'SKIP_TO_REGROUP' }],
    hooks: {
      onOpponentPhaseStart: ({ state, self, owner, phase, api }) => {
        if (phase === 'S' || phase === 'E') {
          return api.gainArenaResource(
            state,
            owner,
            'BOO',
            1,
            `${self.card.name} opponent ${phase} phase`
          );
        }
        return state;
      },
    },
  },

  AR027: {
    cardId: 'AR027',
    // Give Prize:
    // (Auto): Only playable on a card that destroyed another card in battle this turn
    // (Play): Permanently raise a card's ATK and HP by 3 for the duration of the game
    onPlay: [{ op: 'GRANT_PERMANENT_BUFF', atk: 3, hp: 3, filter: 'ANY_BOARD_CARD' }],
    hooks: {
      canPlayFromHand: ({ state }) => {
        const hasBattleKiller =
          state.players.P1.destroyedInBattleInstanceIdsThisTurn.length > 0 ||
          state.players.P2.destroyedInBattleInstanceIdsThisTurn.length > 0;
        if (!hasBattleKiller) {
          return 'Give Prize is only playable if a card destroyed another card in battle this turn.';
        }
        return null;
      },
    },
  },

  AR028: {
    cardId: 'AR028',
    // Send in the Clowns:
    // (Play): Play and exhaust up to 3 cards from discard into Front as 1/1 Minions Cost 0 (Cheer on leave)
    onPlay: [{ op: 'SUMMON_CLOWNS_FROM_DISCARD', maxCount: 3 }],
  },

  AR029: {
    cardId: 'AR029',
    // Halftime Show:
    // C (Re, Play): Modal choice — you pick 1, opponent picks a different 1; you get both, opponent gets theirs
    // (Auto): No battles can start while this card is active
    onPlay: [{ op: 'HALFTIME_SHOW_MODAL' }],
    hooks: {
      canPlayFromHand: ({ state }) => {
        if (state.mode === 'MATCH' && state.phase !== 'C') {
          return 'Halftime Show can only be played during Combat (C) phase.';
        }
        return null;
      },
      blocksAllBattles: true,
    },
  },
};
