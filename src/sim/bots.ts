import { isCrowdMember } from '../engine/arena';
import { getCardScript } from '../engine/cards';
import { getEffectivePlayCost, getHandMpCardsCount, isMinionCard } from '../engine/factions';
import { getAbsorbableUnitCountForInstance } from '../engine/geneHunters';
import { canReanimateCard } from '../engine/reanimators';
import {
  findBoardInstance,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  otherPlayer,
} from '../engine/reducer';
import type {
  CardDefinition,
  EffectOp,
  MatchAction,
  MatchState,
  PlayerId,
  PromptCandidate,
} from '../engine/types';

export interface SimBot {
  name: string;
  chooseAction(
    state: MatchState,
    legalActions: MatchAction[],
    actor: PlayerId,
    rng: () => number,
    cardCatalog?: Map<string, CardDefinition>
  ): MatchAction;
}

function parseNumericCostEstimate(card: CardDefinition): number {
  const m = /(\d+)/.exec(card.cost ?? '');
  return m ? parseInt(m[1], 10) : 0;
}

function estimateCardHandValue(card: CardDefinition, state: MatchState, actor: PlayerId): number {
  if (card.isMpCard) return 1.5;
  const p = state.players[actor];
  let score = 2;
  score += (card.atk ?? 0) * 1.1;
  score += (card.hp ?? 0) * 0.9;
  if (card.effects && card.effects.trim().length > 0) score += 2.5;
  if (card.faction === 'Kingdom') {
    const lv = parseNumericCostEstimate(card);
    if (lv <= p.resources.kingdomLv) score += 4;
    else if (lv === p.resources.kingdomLv + 1) score += 2.5;
    else if (lv > p.resources.kingdomLv + 2) score -= 2;
  }
  return score;
}

function estimateBoardThreat(
  state: MatchState,
  owner: PlayerId,
  instanceId: string
): number {
  const found = findBoardInstance(state, instanceId);
  if (!found) return 0;
  const inst = found.instance;
  const atk = getEffectiveBoardAtk(state, owner, inst) ?? 0;
  const hp = getEffectiveBoardHp(inst) ?? 0;
  const mpBonus = inst.attachedMp.length * 1.5;
  const script = getCardScript(inst.card);
  const abilityBonus = (script?.abilities?.length ?? 0) * 2 + (script?.phaseAuto ? 2 : 0);
  return 2 + atk * 2.2 + hp * 1.1 + mpBonus + abilityBonus;
}

function isHarmfulOp(op: EffectOp): boolean {
  switch (op.op) {
    case 'DEAL_DAMAGE':
    case 'DESTROY_TARGET':
    case 'EXHAUST_TARGET':
    case 'OBLITERATE_TARGET':
    case 'CANCEL_STACK_PLAY':
    case 'FIRESTORM_BARRAGE':
    case 'BANISH_UNDER_SELF_UNTIL_END':
      return true;
    case 'MODIFY_TARGET_ATK':
      return op.delta < 0;
    case 'MODIFY_DUR':
      return op.delta < 0;
    default: {
      const name = op.op.toUpperCase();
      return (
        name.includes('DAMAGE') ||
        name.includes('DESTROY') ||
        name.includes('OBLITERATE') ||
        name.includes('EXHAUST') ||
        name.includes('LOCK') ||
        name.includes('STEAL') ||
        name.includes('SAP') ||
        name.includes('BANISH') ||
        name.includes('DRAIN')
      );
    }
  }
}

function scorePromptCandidate(
  state: MatchState,
  actor: PlayerId,
  cand: PromptCandidate,
  harmful: boolean
): number {
  const opp = otherPlayer(actor);
  const ref = cand.ref;

  if (ref.kind === 'PLAYER') {
    if (harmful) {
      return ref.playerId === opp ? 30 + Math.max(0, 10 - state.players[opp].life) * 3 : -100;
    }
    return ref.playerId === actor ? 25 + Math.max(0, 10 - state.players[actor].life) * 3 : -80;
  }

  if (ref.kind === 'BOARD_CARD') {
    const found = findBoardInstance(state, ref.instanceId);
    if (!found) return 0;
    const isEnemy = found.playerId === opp;
    const threat = estimateBoardThreat(state, found.playerId, ref.instanceId);
    if (harmful) {
      return isEnemy ? 20 + threat : -60 - threat;
    }
    const missingHp =
      found.instance.maxHp !== null && found.instance.currentHp !== null
        ? Math.max(0, found.instance.maxHp - found.instance.currentHp)
        : 0;
    return isEnemy ? -50 - threat : 15 + threat + missingHp * 2;
  }

  if (ref.kind === 'STACK_ITEM') {
    const stackItem = state.resolutionQueue.find((it) => it.id === ref.stackItemId);
    if (!stackItem) return 0;
    return stackItem.actor === opp ? 50 : -80;
  }

  if (ref.kind === 'BOARD_SLOT') {
    return ref.owner === opp ? 25 : -40;
  }

  if (ref.kind === 'HAND_INDEX') {
    const card = state.players[ref.owner].hand[ref.index];
    if (!card) return 0;
    if (ref.owner === opp) return 30;
    // Prefer discarding lower-value cards from own hand
    return 15 - estimateCardHandValue(card, state, actor);
  }

  if (ref.kind === 'DECK_INDEX') {
    const card = state.players[actor].deck[ref.index];
    if (!card) return 0;
    return estimateCardHandValue(card, state, actor);
  }

  if (ref.kind === 'DISCARD_INDEX') {
    const card = state.players[ref.owner].discard[ref.index];
    if (!card) return 0;
    return estimateCardHandValue(card, state, actor);
  }

  return 5;
}

function hasDistinctSelfSacReanimateTarget(
  state: MatchState,
  actor: PlayerId,
  selfCard: CardDefinition
): boolean {
  const maxHp = selfCard.hp ?? 1;
  return state.players[actor].discard.some(
    (c) =>
      !c.isMpCard &&
      isMinionCard(c) &&
      c.hp !== null &&
      c.hp <= maxHp &&
      c.id !== selfCard.id &&
      canReanimateCard(state, actor, c).legal
  );
}

/**
 * Tier 1 Bot: Seeded Random Fuzzer.
 * Great for stress-testing rules invariants, prompts, Reply chains, and edge cases.
 */
export const randomBot: SimBot = {
  name: 'random',
  chooseAction(state, legalActions, actor, rng) {
    if (legalActions.length === 1) return legalActions[0];

    // Avoid ping-ponging CANCEL_COST_PROMPT when real cost resolutions exist
    const nonCancel = legalActions.filter((a) => a.type !== 'CANCEL_COST_PROMPT');
    const pool = nonCancel.length > 0 ? nonCancel : legalActions;

    // On open Reply Chains, pass ~60% of the time so chains resolve naturally while still exercising replies
    if (state.replyChain.active) {
      const passAct = pool.find((a) => a.type === 'PASS_PRIORITY');
      if (passAct && rng() < 0.6) return passAct;
    }

    // Avoid infinite zero-cost loops in random fuzzing (Shelter swap, repeatable Gene L3 move, self-sac reanimate)
    const filtered = pool.filter((a) => {
      if (a.type === 'ACTIVATE_BOARD_ABILITY') {
        const found = findBoardInstance(state, a.instanceId);
        if (a.abilityId.includes('shelter') && found && found.instance.shelteredIds.length > 0) {
          return false;
        }
        const label = found?.instance.card.effects.toLowerCase() ?? '';
        if (
          (a.abilityId === 'ra006-r-sac' ||
            (label.includes('bury this card') && label.includes('reanimate'))) &&
          found &&
          !hasDistinctSelfSacReanimateTarget(state, actor, found.instance.card)
        ) {
          return false;
        }
      }
      if (a.type === 'ACTIVATE_FACTION_RULE' && a.ruleId === 'GENE_L3_MOVE_ANY') {
        return false;
      }
      return true;
    });
    const finalPool = filtered.length > 0 ? filtered : pool;

    const idx = Math.floor(rng() * finalPool.length);
    return finalPool[idx];
  },
};

/**
 * Tier 2 Bot: Tactical Heuristic Playtesting Bot.
 * Plays coherent curves, manages Kingdom LV and Sorcerers MP, trades favorably in Combat,
 * and targets prompts intelligently.
 */
export const heuristicBot: SimBot = {
  name: 'heuristic',
  chooseAction(state, legalActions, actor, rng, cardCatalog) {
    if (legalActions.length === 1) return legalActions[0];

    const p = state.players[actor];
    const opp = otherPlayer(actor);
    const oppP = state.players[opp];

    let bestAction = legalActions[0];
    let bestScore = -Infinity;

    for (const action of legalActions) {
      let score = (rng() - 0.5) * 0.25; // tiny deterministic jitter to break ties

      // 1. Prompt resolution scoring
      if (state.pendingPrompt) {
        const prompt = state.pendingPrompt;
        if (action.type === 'CANCEL_COST_PROMPT') {
          score += -100;
        } else if (action.type === 'RESOLVE_HAND_LIMIT_DISCARD') {
          // Discard the lowest-value cards
          let discardedValue = 0;
          for (const idx of action.handIndices) {
            const c = p.hand[idx];
            if (c) discardedValue += estimateCardHandValue(c, state, actor);
          }
          score += 50 - discardedValue;
        } else if (action.type === 'RESOLVE_EFFECT_PROMPT') {
          if (prompt.kind === 'CHOOSE_OPTION') {
            const optIdx = action.selectedOptionIndex ?? 0;
            const opt = prompt.options[optIdx];
            if (opt) {
              const labelLower = opt.label.toLowerCase();
              if (opt.ops.length === 0 || labelLower.includes('skip') || labelLower.includes('decline')) {
                score += 2;
              } else if (labelLower.includes('draw') || labelLower.includes('heal') || labelLower.includes('+')) {
                score += 25;
              } else if (labelLower.includes('destroy newly played')) {
                score += -15;
              } else {
                score += 15;
              }
            }
          } else if (prompt.kind === 'SORCERERS_GS_CHOOSE_CARD') {
            const targetId = action.selectedTargetIds?.[0];
            const cand = prompt.candidates.find((c) => c.id === targetId);
            if (cand && cand.ref.kind === 'DECK_INDEX') {
              const card = p.deck[cand.ref.index];
              if (card) {
                const cost = parseNumericCostEstimate(card);
                score += estimateCardHandValue(card, state, actor) + Math.max(0, 4 - cost) * 3;
                if (card.type.toLowerCase().includes('building') || card.effects.toLowerCase().includes('draw')) {
                  score += 6;
                }
              }
            }
          } else if (prompt.kind === 'CHOOSE_TARGETS') {
            const ids = action.selectedTargetIds ?? [];
            const harmful = isHarmfulOp(prompt.activeOp);
            const isSelfReanimate =
              prompt.activeOp.op === 'FACTION_CUSTOM' &&
              prompt.activeOp.handlerId === 'RA_REANIMATE_FILTER';
            if (ids.length === 0) {
              score += 0; // neutral baseline for skipping optional harmful/helpful targets
            } else {
              let sum = 0;
              for (const id of ids) {
                const cand = prompt.candidates.find((c) => c.id === id);
                if (cand) {
                  sum += scorePromptCandidate(state, actor, cand, harmful);
                  if (
                    isSelfReanimate &&
                    cand.ref.kind === 'DISCARD_INDEX' &&
                    state.players[cand.ref.owner].discard[cand.ref.index]?.id ===
                      prompt.context.sourceCard.id
                  ) {
                    sum -= 60; // avoid reanimating the self-buried card in a 0-cost loop
                  }
                }
              }
              score += sum;
            }
          } else if (prompt.kind === 'CHOOSE_COST_CARDS') {
            const ids = action.selectedTargetIds ?? [];
            let costPenalty = 0;
            let totalAbsorbUnits = 0;
            for (const id of ids) {
              const cand = prompt.candidates.find((c) => c.id === id);
              if (!cand) continue;
              if (cand.ref.kind === 'HAND_INDEX') {
                const card = p.hand[cand.ref.index];
                if (card) costPenalty += estimateCardHandValue(card, state, actor);
              } else if (cand.id.startsWith('mp-bat:')) {
                costPenalty += 2.5; // prefer spending Hand MP slightly over Mana Battery HP
              } else if (
                prompt.continuation.kind === 'PLAY_FROM_HAND_ABSORB' &&
                cand.ref.kind === 'BOARD_CARD'
              ) {
                const found = findBoardInstance(state, cand.ref.instanceId);
                totalAbsorbUnits += found ? getAbsorbableUnitCountForInstance(found.instance) : 1;
                costPenalty += 1.5;
              } else {
                costPenalty += 1.5;
              }
            }
            if (prompt.continuation.kind === 'PLAY_FROM_HAND_ABSORB') {
              const contAct = prompt.continuation.action;
              const baseCard = p.hand[contAct.handIndex];
              const cardToPlay =
                contAct.playFutureSide &&
                baseCard?.linkedCardId &&
                cardCatalog?.has(baseCard.linkedCardId)
                  ? cardCatalog.get(baseCard.linkedCardId)!
                  : baseCard;
              const titleMatch = /\(A(\d+)\)/.exec(prompt.title);
              const reqAbs = cardToPlay
                ? getEffectivePlayCost(state, p, cardToPlay, {
                    useAlternateCost: contAct.useAlternateCost,
                    asPurityToken: contAct.asPurityToken,
                  }).geneAbsorb
                : titleMatch
                  ? parseInt(titleMatch[1], 10)
                  : prompt.maxTargets;
              if (totalAbsorbUnits < reqAbs) {
                score -= 200;
              }
            }
            score += 40 - costPenalty;
          }
        }
      }

      // 2. Mulligan scoring
      else if (action.type === 'SUBMIT_MULLIGAN') {
        const kept = p.hand.filter((_, i) => !action.handIndices.includes(i));
        let playableEarly = 0;
        let deadHigh = 0;
        for (const c of kept) {
          if (c.faction === 'Kingdom') {
            const lv = parseNumericCostEstimate(c);
            if (lv <= 2) playableEarly += 1;
            else if (lv >= 4) deadHigh += 1;
          } else {
            const cost = parseNumericCostEstimate(c);
            if (cost <= 2) playableEarly += 1;
            else if (cost >= 5) deadHigh += 1;
          }
        }
        score += playableEarly * 8 - deadHigh * 4 - action.handIndices.length * 0.5;
      }

      // 3. Reply Chain scoring
      else if (state.replyChain.active) {
        if (action.type === 'PASS_PRIORITY') {
          score += 5;
        } else {
          const oppOnStack = state.replyChain.items.some((it) => it.actor === opp);
          if (!oppOnStack) {
            // Don't interrupt our own plays unnecessarily
            score += -20;
          } else if (action.type === 'PLAY_FROM_HAND') {
            const card = p.hand[action.handIndex];
            const eff = card?.effects.toLowerCase() ?? '';
            if (eff.includes('destroy a card being played') || eff.includes('redirect')) {
              score += 35;
            } else {
              score += 10;
            }
          } else if (action.type === 'ACTIVATE_HAND_ABILITY') {
            const card = p.hand[action.handIndex];
            const eff = card?.effects.toLowerCase() ?? '';
            if (eff.includes('destroy a spell being played') || eff.includes('heal') || eff.includes('+2 hp')) {
              score += 30;
            } else {
              score += 8;
            }
          } else {
            score += 4;
          }
        }
      }

      // 4. Main turn scoring
      else {
        switch (action.type) {
          case 'ADVANCE_PHASE': {
            score += 1;
            break;
          }

          case 'DECLARE_ATTACK': {
            const atkFound = findBoardInstance(state, action.attackerInstanceId);
            const myAtk = atkFound ? (getEffectiveBoardAtk(state, actor, atkFound.instance) ?? 0) : 0;
            const myHp = atkFound ? (getEffectiveBoardHp(atkFound.instance) ?? 0) : 0;

            if (action.targetInstanceId === null) {
              // Direct player attack
              if (myAtk >= oppP.life && myAtk > 0) {
                score += 1000; // Lethal!
              } else if (myAtk > 0) {
                score += 40 + myAtk * 12;
              } else {
                score += -5; // 0 ATK direct hit usually wastes exhaust
              }
            } else {
              const tgtFound = findBoardInstance(state, action.targetInstanceId);
              if (!tgtFound || tgtFound.playerId === actor) {
                score += -50;
              } else {
                const tgtAtk = getEffectiveBoardAtk(state, opp, tgtFound.instance) ?? 0;
                const tgtHp = getEffectiveBoardHp(tgtFound.instance) ?? 0;
                const tgtThreat = estimateBoardThreat(state, opp, action.targetInstanceId);
                const killsTarget = myAtk >= tgtHp && tgtHp > 0;
                const survives = myHp > tgtAtk;

                if (killsTarget && survives) {
                  score += 55 + tgtThreat * 3;
                } else if (killsTarget) {
                  score += 25 + tgtThreat * 2 - myHp * 2;
                } else if (survives && myAtk > 0) {
                  score += 12 + myAtk * 3;
                } else {
                  score += -15;
                }
              }
            }
            break;
          }

          case 'PLAY_FROM_HAND': {
            const card = p.hand[action.handIndex];
            if (!card) break;
            const cost = parseNumericCostEstimate(card);
            const atk = card.atk ?? 0;
            const hp = card.hp ?? 0;
            const frontCount = p.frontSlots.filter(Boolean).length;

            score += 25 + atk * 4 + hp * 2.5 + cost * 2;
            if (action.row === 'front' && frontCount < 3) score += 10;

            // Kingdom: strongly prioritize playing a card >= current LV to trigger E Auto level-up!
            if (card.faction === 'Kingdom' && !p.kingdomLeveledThisTurn) {
              if (cost >= p.resources.kingdomLv && p.playedMaxKingdomLvThisTurn < p.resources.kingdomLv) {
                score += 28;
              }
            }

            // Sorcerers: prefer attaching 1–2 MP to cards with Drain/MP synergy rather than 0
            if (card.faction === 'Sorcerers') {
              const attached = action.attachMpHandIndices?.length ?? 0;
              const mentionsDrainOrMp =
                card.effects.toLowerCase().includes('drain') ||
                card.effects.toLowerCase().includes('attached mp');
              if (mentionsDrainOrMp && attached > 0) {
                score += 14 + Math.min(attached, 2) * 5;
              } else if (attached > 2) {
                score -= 5;
              }
            }

            // Arena: avoid playing Spoilsport during Group phase if we have other plays or attackers
            if (
              card.effects.toLowerCase().includes('skip to your regroup phase') &&
              state.phase === 'G'
            ) {
              score -= 35;
            }
            // Arena: don't play Give Prize if no battle kill occurred this turn
            if (
              card.effects.toLowerCase().includes('destroyed another card in battle this turn') &&
              p.destroyedInBattleInstanceIdsThisTurn.length === 0 &&
              oppP.destroyedInBattleInstanceIdsThisTurn.length === 0
            ) {
              score -= 40;
            }
            break;
          }

          case 'EXHAUST_CROWD_MEMBER': {
            if (state.phase !== 'G' && state.phase !== 'R') {
              score += -15;
              break;
            }
            const wantsCheer = p.hand.some((c) => !c.isMpCard && /\d+C\b/i.test(c.cost));
            const wantsBoo = p.hand.some((c) => !c.isMpCard && /\d+B\b/i.test(c.cost));
            if (action.resource === 'CHEER') {
              score += wantsCheer ? 34 : 18;
            } else {
              score += wantsBoo ? 34 : 18;
            }
            break;
          }

          case 'RETURN_SIDELINED_TO_FRONT': {
            score += 30;
            break;
          }

          case 'CONVERT_HAND_CARD_TO_MP': {
            const handMp = getHandMpCardsCount(p);
            const faceupCount = p.hand.filter((c) => !c.isMpCard).length;
            const card = p.hand[action.handIndex];
            if (!card) break;
            // Convert excess/weak cards to MP until we have a comfortable MP buffer (~4-5 MP)
            if (handMp < 4 && faceupCount >= 2) {
              score += 22 - estimateCardHandValue(card, state, actor) * 0.8;
            } else if (handMp < 2 && faceupCount >= 1) {
              score += 14 - estimateCardHandValue(card, state, actor) * 0.5;
            } else {
              score += -10;
            }
            break;
          }

          case 'ATTACH_MP_BATCH': {
            const found = findBoardInstance(state, action.targetInstanceId);
            const count = action.handIndices.length;
            if (found && found.instance.attachedMp.length === 0) {
              const wantsMp =
                found.instance.card.effects.toLowerCase().includes('drain') ||
                found.instance.card.effects.toLowerCase().includes('attached mp');
              score += wantsMp ? 26 + Math.min(count, 2) * 4 : 8;
            } else {
              score += -10;
            }
            break;
          }

          case 'CONVERT_BOARD_CARD_TO_MP': {
            const found = findBoardInstance(state, action.instanceId);
            if (!found) break;
            const dur = found.instance.currentDur;
            const handMp = getHandMpCardsCount(p);
            // Only convert a board card to MP if it's about to expire (1 DUR) or low-threat while MP-starved
            if (dur !== null && dur <= 1) {
              score += 18;
            } else if (handMp === 0 && estimateBoardThreat(state, actor, action.instanceId) <= 5) {
              score += 10;
            } else {
              score += -25;
            }
            break;
          }

          case 'ACTIVATE_FACTION_RULE': {
            if (action.ruleId === 'MACHINES_S_GENERATE') {
              score += 40;
            } else if (action.ruleId === 'KINGDOM_E_DISCARD_LEVEL') {
              score += p.hand.length >= 2 ? 32 : 8;
            } else if (action.ruleId === 'KINGDOM_S_LEVEL_UP') {
              // Use L2 S (Use) +1 LV when we have no playable LV card in hand and no strong attackers
              const hasCurvePlay = p.hand.some(
                (c) => !c.isMpCard && c.faction === 'Kingdom' && parseNumericCostEstimate(c) === p.resources.kingdomLv
              );
              const myBoardAtk = p.frontSlots.reduce(
                (acc, s) => acc + (s ? (getEffectiveBoardAtk(state, actor, s) ?? 0) : 0),
                0
              );
              score += !hasCurvePlay && myBoardAtk === 0 && p.resources.kingdomLv < 5 ? 25 : -12;
            } else if (action.ruleId === 'ARENA_D_SIDELINE') {
              const crowdCount = p.backSlots.filter((s) => isCrowdMember(s)).length;
              score += crowdCount < 3 && p.hand.length >= 3 ? 32 : -8;
            } else if (action.ruleId === 'ARENA_D_HEADLINE') {
              const frontCount = p.frontSlots.filter(Boolean).length;
              const backCount = p.backSlots.filter(Boolean).length;
              score += frontCount < 2 && backCount > 0 ? 22 : -5;
            } else if (
              action.ruleId === 'ARENA_GR_BOOS_TO_CHEER' ||
              action.ruleId === 'ARENA_GR_CHEERS_TO_BOO'
            ) {
              const needsCheer =
                action.ruleId === 'ARENA_GR_BOOS_TO_CHEER' &&
                p.hand.some((c) => !c.isMpCard && /\d+C\b/i.test(c.cost) && !/or/i.test(c.cost));
              const needsBoo =
                action.ruleId === 'ARENA_GR_CHEERS_TO_BOO' &&
                p.hand.some((c) => !c.isMpCard && /\d+B\b/i.test(c.cost) && !/or/i.test(c.cost));
              score += needsCheer || needsBoo ? 26 : -10;
            } else if (action.ruleId === 'SORCERERS_GR_DISCARD_3MP_DRAW_1') {
              const handMp = getHandMpCardsCount(p);
              const faceupCount = p.hand.filter((c) => !c.isMpCard).length;
              score += handMp >= 5 || (handMp >= 3 && faceupCount <= 1) ? 24 : -5;
            } else if (
              action.ruleId === 'CHRONITES_L4_GS_SET_ASIDE' ||
              action.ruleId === 'ARENA_L1_GS_SIDELINE'
            ) {
              score += 30;
            } else if (action.ruleId === 'MACHINES_R_DISCHARGE_SPELL') {
              score += 12;
            } else if (action.ruleId === 'GENE_L3_MOVE_ANY') {
              score += -25;
            } else {
              score += 10;
            }
            break;
          }

          case 'PASS_GS_USE': {
            score += 5;
            break;
          }

          case 'TRANSFER_MACHINE_POWER': {
            score += action.fromInstanceId === 'POOL' && action.toInstanceId !== 'POOL' ? 28 : -20;
            break;
          }

          case 'ACTIVATE_BOARD_ABILITY': {
            const found = findBoardInstance(state, action.instanceId);
            const label = found?.instance.card.effects.toLowerCase() ?? '';
            if (action.abilityId.includes('shelter')) {
              // Shelter once to protect a vulnerable minion; never loop-swap an already-active Shelter
              const alreadySheltering = (found?.instance.shelteredIds.length ?? 0) > 0;
              const ownMinions = [...p.frontSlots, ...p.backSlots].filter(
                (b) => b !== null && b.card.type.toLowerCase().includes('minion')
              );
              score += !alreadySheltering && ownMinions.length > 0 ? 18 : -40;
            } else if (
              action.abilityId === 'ra006-r-sac' ||
              (label.includes('bury this card') && label.includes('reanimate'))
            ) {
              const hasOtherTarget =
                found && hasDistinctSelfSacReanimateTarget(state, actor, found.instance.card);
              score += hasOtherTarget ? 18 : -50;
            } else if (
              action.abilityId === 'zl-gen-spell-gr-use' &&
              p.pendingCostReduction !== null
            ) {
              score += -20;
            } else if (label.includes('pay ') && p.activePayDiscount !== null) {
              score += -15;
            } else if (label.includes('destroy this') && !label.includes('pay')) {
              score += -10;
            } else {
              score += 24;
            }
            break;
          }

          case 'ACTIVATE_HAND_ABILITY': {
            score += 20;
            break;
          }

          case 'ACTIVATE_OBLIVION_ABILITY': {
            score += 22;
            break;
          }

          case 'ACTIVATE_DISCARD_ABILITY': {
            score += 20;
            break;
          }

          default:
            score += 0;
        }
      }

      if (score > bestScore) {
        bestScore = score;
        bestAction = action;
      }
    }

    return bestAction;
  },
};

export function getBotByName(name: string): SimBot {
  switch (name.toLowerCase()) {
    case 'random':
    case 'fuzz':
      return randomBot;
    case 'heuristic':
    case 'smart':
    default:
      return heuristicBot;
  }
}
