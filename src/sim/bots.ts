import { isCrowdMember } from '../engine/arena';
import { getCardScript } from '../engine/cards';
import { hasFactionAccess } from '../engine/factionAccess';
import {
  getEffectivePlayCost,
  getHandMpCardsCount,
  getManaBatteryReserveHp,
  isMinionCard,
} from '../engine/factions';
import { getAbsorbableUnitCountForInstance } from '../engine/geneHunters';
import { canReanimateCard } from '../engine/reanimators';
import {
  dispatchMatchAction,
  findBoardInstance,
  getEffectiveBoardAtk,
  getEffectiveBoardHp,
  otherPlayer,
} from '../engine/reducer';
import { getLegalActions } from './legalActions';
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

function getSorcererEnginePriority(card: CardDefinition): number {
  const nm = card.name.toLowerCase();
  if (nm === 'mana battery') return 65;
  if (nm === 'overload') return 56;
  if (nm === 'conjure') return 48;
  if (nm === 'assistant') return 42;
  if (nm === 'immortal construct') return 38;
  if (nm === 'siphon') return 32;
  if (nm === 'reckless caster') return 30;
  if (nm === 'mana destruction') return 28;
  if (nm === 'mana leech') return 26;
  if (nm === 'lockdown') return 24;
  if (nm === 'void anchor') return 22;
  if (nm === 'regenerate') return 20;
  if (nm === 'reconstitute') return 2;
  return 10;
}

function getDesiredSorcererAttachMp(card: CardDefinition, availMp: number): number {
  const nm = card.name.toLowerCase();
  if (nm === 'immortal construct') return Math.min(availMp, 6);
  if (nm === 'overload' || nm === 'mana battery' || nm === 'reckless caster') {
    return 0;
  }
  if (nm === 'dispel' || nm === 'implode') return Math.min(availMp, 5);
  if (nm === 'mana destruction' || nm === 'void anchor') {
    return Math.min(availMp, 4);
  }
  if (nm === 'conjure' || nm === 'inhibitor' || nm === 'repeater' || nm === 'regenerate') {
    return Math.min(availMp, 3);
  }
  if (nm === 'siphon' || nm === 'enforcer' || nm === 'reforger' || nm === 'sap mana' || nm === 'enshroud' || nm === 'lockdown') {
    return Math.min(availMp, 2);
  }
  if (nm === 'assistant' || nm === 'mana leech' || nm === 'starved wraith' || nm === 'puppeted golem' || nm === 'numb') {
    return Math.min(availMp, 1);
  }
  const eff = card.effects.toLowerCase();
  const drainMatches = Array.from(eff.matchAll(/drain\s+(\d+)/g)).map((m) => parseInt(m[1], 10));
  if (drainMatches.length > 0) {
    return Math.min(availMp, Math.max(...drainMatches));
  }
  if (eff.includes('attached mp') || card.type.toLowerCase().includes('minion') || card.type.toLowerCase().includes('building')) {
    return Math.min(availMp, 1);
  }
  return 0;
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
  if (card.faction === 'Sorcerers') {
    const eng = getSorcererEnginePriority(card);
    if (eng >= 38) score += 9;
    else if (eng >= 24) score += 5;
    else if (card.name.toLowerCase() === 'reconstitute') score -= 1.5;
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
    const stackItem =
      state.resolutionQueue.find((it) => it.id === ref.stackItemId) ??
      state.replyChain.items.find((it) => it.id === ref.stackItemId);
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
    if (card.isMpCard) return harmful ? 12 : -5;
    return estimateCardHandValue(card, state, actor);
  }

  if (ref.kind === 'OBLIVION_INDEX') {
    const card = state.players[ref.owner].oblivion[ref.index];
    if (!card) return 0;
    if (card.name.toLowerCase() === 'reconstitute') return -45;
    return estimateCardHandValue(card, state, actor) + getSorcererEnginePriority(card) * 0.4;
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

function evaluateGrantPayFollowUp(
  state: MatchState,
  actor: PlayerId,
  action: Extract<MatchAction, { type: 'ACTIVATE_BOARD_ABILITY' }>,
  cardCatalog?: Map<string, CardDefinition>
): { isGrantPay: boolean; destroySelf: boolean; hasLegalFollowUp: boolean; unlocksNewPlay: boolean } {
  const found = findBoardInstance(state, action.instanceId);
  if (!found) {
    return { isGrantPay: false, destroySelf: false, hasLegalFollowUp: false, unlocksNewPlay: false };
  }
  const script = getCardScript(found.instance.card);
  const abil = script?.abilities?.find((a) => a.abilityId === action.abilityId);
  const firstOp = abil?.ops[0];
  if (!abil || abil.ops.length !== 1 || !firstOp || firstOp.op !== 'GRANT_PAY') {
    return { isGrantPay: false, destroySelf: false, hasLegalFollowUp: false, unlocksNewPlay: false };
  }
  if (state.players[actor].activePayDiscount !== null) {
    return {
      isGrantPay: true,
      destroySelf: Boolean(firstOp.destroySelfAfter),
      hasLegalFollowUp: false,
      unlocksNewPlay: false,
    };
  }
  const staged = dispatchMatchAction(
    { ...state, fastSim: true, history: [] },
    action,
    cardCatalog
  );
  if (staged.lastError !== null) {
    return {
      isGrantPay: true,
      destroySelf: Boolean(firstOp.destroySelfAfter),
      hasLegalFollowUp: false,
      unlocksNewPlay: false,
    };
  }
  const { actions: afterPayActions } = getLegalActions(staged, cardCatalog);
  const matchingPlays = afterPayActions.filter(
    (a) => a.type === 'PLAY_FROM_HAND' || a.type === 'ACTIVATE_HAND_ABILITY'
  );
  if (matchingPlays.length === 0) {
    return {
      isGrantPay: true,
      destroySelf: Boolean(firstOp.destroySelfAfter),
      hasLegalFollowUp: false,
      unlocksNewPlay: false,
    };
  }
  const { actions: baseActions } = getLegalActions(state, cardCatalog);
  const basePlayHandIndices = new Set<number>(
    baseActions
      .filter(
        (a): a is Extract<MatchAction, { type: 'PLAY_FROM_HAND' | 'ACTIVATE_HAND_ABILITY' }> =>
          a.type === 'PLAY_FROM_HAND' || a.type === 'ACTIVATE_HAND_ABILITY'
      )
      .map((a) => a.handIndex)
  );
  const unlocksNewPlay = matchingPlays.some(
    (a) =>
      (a.type === 'PLAY_FROM_HAND' || a.type === 'ACTIVATE_HAND_ABILITY') &&
      !basePlayHandIndices.has(a.handIndex)
  );
  return {
    isGrantPay: true,
    destroySelf: Boolean(firstOp.destroySelfAfter),
    hasLegalFollowUp: true,
    unlocksNewPlay,
  };
}

/**
 * Tier 1 Bot: Seeded Random Fuzzer.
 * Great for stress-testing rules invariants, prompts, Reply chains, and edge cases.
 */
export const randomBot: SimBot = {
  name: 'random',
  chooseAction(state, legalActions, actor, rng, cardCatalog) {
    if (legalActions.length === 1) return legalActions[0];

    // Avoid ping-ponging CANCEL_COST_PROMPT / CANCEL_PROMPT when real resolutions exist
    const nonCancel = legalActions.filter(
      (a) => a.type !== 'CANCEL_COST_PROMPT' && a.type !== 'CANCEL_PROMPT'
    );
    const pool = nonCancel.length > 0 ? nonCancel : legalActions;

    // On open Reply Chains, pass ~60% of the time so chains resolve naturally while still exercising replies
    if (state.replyChain.active) {
      const passAct = pool.find((a) => a.type === 'PASS_PRIORITY');
      if (passAct && rng() < 0.6) return passAct;
    }

    // Avoid infinite zero-cost loops in random fuzzing (Shelter swap, repeatable Gene L3 move, self-sac reanimate, empty GRANT_PAY -> CANCEL_PAY)
    const filtered = pool.filter((a) => {
      if (a.type === 'ACTIVATE_BOARD_ABILITY') {
        const payEval = evaluateGrantPayFollowUp(state, actor, a, cardCatalog);
        if (payEval.isGrantPay && !payEval.hasLegalFollowUp) {
          return false;
        }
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
        if (action.type === 'CANCEL_COST_PROMPT' || action.type === 'CANCEL_PROMPT') {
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
                const engPrio = getSorcererEnginePriority(card);
                const cost = parseNumericCostEstimate(card);
                score += engPrio + estimateCardHandValue(card, state, actor) + Math.max(0, 4 - cost) * 2;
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
                // Mana Battery HP is cheap cheat-MP: strongly prefer using it while HP >= 2 to save Hand MP!
                const batId = cand.id.slice('mp-bat:'.length).split(':')[0];
                const batHp = findBoardInstance(state, batId)?.instance.currentHp ?? 1;
                costPenalty += batHp >= 2 ? 0.4 : 4.5;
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
        let engineKept = 0;
        for (const c of kept) {
          if (c.faction === 'Kingdom') {
            const lv = parseNumericCostEstimate(c);
            if (lv <= 2) playableEarly += 1;
            else if (lv >= 4) deadHigh += 1;
          } else if (c.faction === 'Sorcerers') {
            const eng = getSorcererEnginePriority(c);
            if (eng >= 38) engineKept += 2.5;
            else if (eng >= 24) engineKept += 1;
            else if (c.name.toLowerCase() === 'reconstitute') deadHigh += 1;
            const cost = parseNumericCostEstimate(c);
            if (cost <= 2) playableEarly += 1;
            else if (cost >= 4 && eng < 38) deadHigh += 1;
          } else {
            const cost = parseNumericCostEstimate(c);
            if (cost <= 2) playableEarly += 1;
            else if (cost >= 5) deadHigh += 1;
          }
        }
        score += playableEarly * 8 + engineKept * 14 - deadHigh * 4 - action.handIndices.length * 0.4;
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

          case 'CANCEL_PAY': {
            score += -40;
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

            // Sorcerers: prioritize key engine pieces & smart MP attachment up to exact Drain/Construct thresholds
            if (card.faction === 'Sorcerers') {
              const nm = card.name.toLowerCase();
              const attached = action.attachMpHandIndices?.length ?? 0;
              const availHandMp = getHandMpCardsCount(p);
              const desired = getDesiredSorcererAttachMp(card, availHandMp);

              if (nm === 'mana battery') score += 45;
              else if (nm === 'overload') score += p.deck.length >= 4 ? 38 : -15;
              else if (nm === 'conjure') score += p.deck.length >= 4 ? 34 : -10;
              else if (nm === 'assistant') score += 28;
              else if (nm === 'immortal construct') score += 16 + attached * 11;
              else if (nm === 'siphon' || nm === 'reckless caster') score += 22;
              else if (nm === 'reconstitute') score -= 18;

              if (desired > 0) {
                if (attached === desired) {
                  score += 24 + desired * 3;
                } else if (attached > 0 && attached < desired) {
                  score += 10 + attached * 2;
                } else if (attached === 0) {
                  score -= 8;
                } else {
                  score -= (attached - desired) * 4;
                }
              } else if (attached > 0) {
                score -= attached * 6;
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
            const reserveMp = getManaBatteryReserveHp(p);
            const faceupCount = p.hand.filter((c) => !c.isMpCard).length;
            const card = p.hand[action.handIndex];
            if (!card) break;
            const cardVal = estimateCardHandValue(card, state, actor);
            const isProtectedEngine =
              card.faction === 'Sorcerers' && getSorcererEnginePriority(card) >= 38;
            const duplicateInHand =
              p.hand.filter((c) => !c.isMpCard && c.id === card.id).length > 1;
            const targetMpBuffer = hasFactionAccess(p, 'Sorcerers', 3, undefined, state) ? 7 : 6;

            if (isProtectedEngine && !duplicateInHand && handMp + reserveMp >= 1) {
              score += -18;
            } else if (handMp < targetMpBuffer && (faceupCount >= 2 || duplicateInHand)) {
              score += 28 - cardVal * 0.75 + (duplicateInHand ? 6 : 0);
            } else if (handMp < 3 && faceupCount >= 1) {
              score += 18 - cardVal * 0.5;
            } else {
              score += -12;
            }
            break;
          }

          case 'ATTACH_MP_BATCH': {
            const found = findBoardInstance(state, action.targetInstanceId);
            const count = action.handIndices.length;
            if (found && found.instance.attachedMp.length === 0) {
              const availMp = getHandMpCardsCount(p);
              const desired = getDesiredSorcererAttachMp(found.instance.card, availMp);
              if (desired > 0) {
                const dist = Math.abs(count - desired);
                score += 34 + Math.min(count, desired) * 5 - dist * 6;
                if (found.instance.card.name.toLowerCase() === 'immortal construct') {
                  score += count * 7;
                }
              } else {
                score += 4 - count * 3;
              }
            } else {
              score += -12;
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
              const safeBatteryMp = Math.max(0, getManaBatteryReserveHp(p) - 1);
              const availMp = handMp + safeBatteryMp;
              const faceupCount = p.hand.filter((c) => !c.isMpCard).length;
              const minSafeDeck = hasFactionAccess(p, 'Sorcerers', 3, undefined, state) ? 3 : 2;
              if (p.deck.length <= minSafeDeck) {
                score += -35;
              } else if (availMp >= 4 || (availMp >= 3 && faceupCount <= 2)) {
                score += 38;
              } else if (availMp >= 3) {
                score += 22;
              } else {
                score += -5;
              }
            } else if (action.ruleId === 'GENE_GR_HAND_TO_HUSK') {
              const husksInHand = p.hand.filter((c) => c.faceState === 'HUSK').length;
              const boardCount = [...p.frontSlots, ...p.backSlots].filter(Boolean).length;
              const hasOpen = [...p.frontSlots, ...p.backSlots].some((s) => s === null);
              score += husksInHand === 0 && hasOpen && boardCount < 3 && p.hand.length >= 2 ? 12 : -18;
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
            const payEval = evaluateGrantPayFollowUp(state, actor, action, cardCatalog);
            if (payEval.isGrantPay) {
              if (!payEval.hasLegalFollowUp) {
                score += -60;
              } else if (payEval.destroySelf) {
                score += payEval.unlocksNewPlay ? 26 : -20;
              } else {
                score += payEval.unlocksNewPlay ? 30 : 12;
              }
              break;
            }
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
            } else if (action.abilityId === 'sr028-gr-recycle') {
              // Stop Reconstitute from pointlessly eating Discard MP; recycle when deck is getting low or valuable non-MP card in discard
              const hasGoodNonMpDiscard = p.discard.some(
                (c) => !c.isMpCard && getSorcererEnginePriority(c) >= 24
              );
              score += p.deck.length <= 12 ? 30 : hasGoodNonMpDiscard ? 14 : -25;
            } else if (action.abilityId === 'sr028-e-retrieve') {
              const hasGoodObl = p.oblivion.some(
                (c) => c.name.toLowerCase() !== 'reconstitute' && getSorcererEnginePriority(c) >= 22
              );
              score += hasGoodObl ? 36 : -25;
            } else if (action.abilityId === 'sr025-s-overload') {
              score += p.deck.length >= 4 ? 58 : -30;
            } else if (action.abilityId === 'sr006-exh-conjure') {
              score += p.deck.length >= 4 ? 46 : -20;
            } else if (action.abilityId === 'sr002-exh-siphon') {
              const oppBoardCount = [...oppP.frontSlots, ...oppP.backSlots].filter(Boolean).length;
              score += oppBoardCount > 0 ? 34 : -20;
            } else if (action.abilityId === 'sr029-exh-mill5') {
              score += 56;
            } else if (action.abilityId === 'sr024-exh-steal-mp') {
              score += oppP.hand.length >= 1 ? 42 : -20;
            } else if (action.abilityId === 'sr014-exh-obliterate') {
              const oppBoardCount = [...oppP.frontSlots, ...oppP.backSlots].filter(Boolean).length;
              score += oppBoardCount > 0 ? 46 : -20;
            } else if (action.abilityId === 'sr026-e-void-aura') {
              score += 28;
            } else if (action.abilityId === 'sr027-g-banish') {
              const oppBoardCount = [...oppP.frontSlots, ...oppP.backSlots].filter(Boolean).length;
              score += oppBoardCount > 0 ? 34 : -20;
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
            const handCard = p.hand[action.handIndex];
            if (action.abilityId === 'sr028-hand-reconstitute') {
              // Never cycle Reconstitute for another Reconstitute; only fire when a strong non-Reconstitute card is in Oblivion
              const hasGoodObl = p.oblivion.some(
                (c) => c.name.toLowerCase() !== 'reconstitute' && getSorcererEnginePriority(c) >= 26
              );
              score += hasGoodObl && p.deck.length >= 3 ? 28 : -35;
            } else if (action.abilityId === 'sr024-hand-sap') {
              const ownSorcs = [...p.frontSlots, ...p.backSlots].filter(
                (b) => b !== null && b.card.faction === 'Sorcerers'
              );
              score += ownSorcs.length > 0 && oppP.discard.length >= 2 ? 32 : -15;
            } else if (action.abilityId === 'sr023-hand-reforge') {
              const hasGoodDisc = p.discard.some((c) => getSorcererEnginePriority(c) >= 28);
              score += hasGoodDisc ? 26 : -12;
            } else if (action.abilityId === 'sr013-hand-numb') {
              const oppUnexhMinion = [...oppP.frontSlots, ...oppP.backSlots].some(
                (b) => b !== null && !b.exhausted && isMinionCard(b.card)
              );
              score += oppUnexhMinion ? 22 : -18;
            } else if (action.abilityId === 'sr019-hand-reset-opp') {
              const oppBoard = [...oppP.frontSlots, ...oppP.backSlots].filter(Boolean).length;
              score += oppBoard >= 2 ? 26 : -18;
            } else if (action.abilityId === 'sr027-hand-enshroud') {
              const oppBoard = [...oppP.frontSlots, ...oppP.backSlots].filter(Boolean).length;
              score += oppBoard >= 1 ? 26 : -18;
            } else if (handCard?.name.toLowerCase() === 'dispel') {
              score += -20; // Save Dispel hand cancel for Reply Chains!
            } else {
              score += 18;
            }
            break;
          }

          case 'ACTIVATE_OBLIVION_ABILITY': {
            if (action.abilityId === 'sr025-obl-return') {
              score += p.deck.length >= 5 && p.discard.length >= 1 ? 48 : -25;
            } else if (action.abilityId === 'sr006-obl-replay') {
              score += p.deck.length >= 4 ? 46 : -25;
            } else {
              score += 22;
            }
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

import {
  BASELINE_GENOME,
  CHAMPION_GENOME,
  GEN_002_GENOME,
  GEN_006_GENOME,
  GEN_008_GENOME,
  GEN_011_GENOME,
  GEN_017_GENOME,
  GEN_022_GENOME,
  GEN_030_GENOME,
  GEN_032_GENOME,
  GEN_035_GENOME,
  GEN_042_GENOME,
  GEN_043_GENOME,
  GUIDELINE_GENOME,
} from './ai/genome';
import { createHybridBot, hybridBot, type HybridBotOptions } from './ai/hybridBot';

export const baselineBot: SimBot = createHybridBot({
  name: BASELINE_GENOME.id,
  genome: BASELINE_GENOME,
});

export const guidelineBot: SimBot = createHybridBot({
  name: GUIDELINE_GENOME.id,
  genome: GUIDELINE_GENOME,
});

export const gen002Bot: SimBot = createHybridBot({
  name: GEN_002_GENOME.id,
  genome: GEN_002_GENOME,
});

export const gen006Bot: SimBot = createHybridBot({
  name: GEN_006_GENOME.id,
  genome: GEN_006_GENOME,
});

export const gen008Bot: SimBot = createHybridBot({
  name: GEN_008_GENOME.id,
  genome: GEN_008_GENOME,
});

export const gen011Bot: SimBot = createHybridBot({
  name: GEN_011_GENOME.id,
  genome: GEN_011_GENOME,
});

export const gen017Bot: SimBot = createHybridBot({
  name: GEN_017_GENOME.id,
  genome: GEN_017_GENOME,
});

export const gen022Bot: SimBot = createHybridBot({
  name: GEN_022_GENOME.id,
  genome: GEN_022_GENOME,
});

export const gen030Bot: SimBot = createHybridBot({
  name: GEN_030_GENOME.id,
  genome: GEN_030_GENOME,
});

export const gen032Bot: SimBot = createHybridBot({
  name: GEN_032_GENOME.id,
  genome: GEN_032_GENOME,
});

export const gen035Bot: SimBot = createHybridBot({
  name: GEN_035_GENOME.id,
  genome: GEN_035_GENOME,
});

export const gen042Bot: SimBot = createHybridBot({
  name: GEN_042_GENOME.id,
  genome: GEN_042_GENOME,
});

export const gen043Bot: SimBot = createHybridBot({
  name: GEN_043_GENOME.id,
  genome: GEN_043_GENOME,
});

export const championBot: SimBot = createHybridBot({
  name: CHAMPION_GENOME.id,
  genome: CHAMPION_GENOME,
});

export type BotLabGenerationId =
  | 'champion'
  | 'guideline'
  | 'baseline'
  | `gen-${string}`;

export interface BotLabGenerationMeta {
  id: BotLabGenerationId;
  generation: number;
  shortLabel: string;
  label: string;
  tagline: string;
}

function formatGenShortLabel(generation: number): string {
  return `Gen-${String(generation).padStart(3, '0')}`;
}

const PROMOTED_HISTORICAL_GENERATIONS: ReadonlyArray<BotLabGenerationMeta> = [
  {
    id: 'gen-043',
    generation: GEN_043_GENOME.generation,
    shortLabel: formatGenShortLabel(GEN_043_GENOME.generation),
    label: `Bot Lab (${formatGenShortLabel(GEN_043_GENOME.generation)})`,
    tagline:
      'Cycle 4 Multi-Faction Polish promoted genome (55.6% val WR vs Gen-042, 77.3% WR vs heuristic across 10-deck multi-faction suite, Elo 1513.6).',
  },
  {
    id: 'gen-042',
    generation: GEN_042_GENOME.generation,
    shortLabel: formatGenShortLabel(GEN_042_GENOME.generation),
    label: `Bot Lab (${formatGenShortLabel(GEN_042_GENOME.generation)})`,
    tagline:
      'Cycle 3 Human-Play GH/SR + Full Gene Hunters deck-specialist promoted genome (54.2% val WR vs Gen-035, 91.7% WR vs heuristic, -25% dead-ends, Elo 1532.5).',
  },
  {
    id: 'gen-035',
    generation: GEN_035_GENOME.generation,
    shortLabel: formatGenShortLabel(GEN_035_GENOME.generation),
    label: `Bot Lab (${formatGenShortLabel(GEN_035_GENOME.generation)})`,
    tagline:
      'Cycle 2 Wave 2 GH/SR + Meta promoted genome (55.2% val WR vs Gen-032, 76.3% WR vs heuristic, -14% dead-end cut, Elo 1529.2).',
  },
  {
    id: 'gen-032',
    generation: GEN_032_GENOME.generation,
    shortLabel: formatGenShortLabel(GEN_032_GENOME.generation),
    label: `Bot Lab (${formatGenShortLabel(GEN_032_GENOME.generation)})`,
    tagline:
      'Cycle 1 Wave 1 GH/SR + Top-Meta promoted genome (57.0% val WR vs Gen-030, -23% dead-end cut, stronger engine mulligan).',
  },
  {
    id: 'gen-030',
    generation: GEN_030_GENOME.generation,
    shortLabel: formatGenShortLabel(GEN_030_GENOME.generation),
    label: `Bot Lab (${formatGenShortLabel(GEN_030_GENOME.generation)})`,
    tagline:
      'Converged 15-deck cross-matchup + archetype-specialized genome (PING + SCALER specialist overrides, 75.0% cross-deck WR vs heuristic).',
  },
  {
    id: 'gen-022',
    generation: GEN_022_GENOME.generation,
    shortLabel: formatGenShortLabel(GEN_022_GENOME.generation),
    label: `Bot Lab (${formatGenShortLabel(GEN_022_GENOME.generation)})`,
    tagline:
      'First archetype-specialist promotion — PING direct-burn overrides on top of 15-deck generalist Gen-017.',
  },
  {
    id: 'gen-017',
    generation: GEN_017_GENOME.generation,
    shortLabel: formatGenShortLabel(GEN_017_GENOME.generation),
    label: `Bot Lab (${formatGenShortLabel(GEN_017_GENOME.generation)})`,
    tagline:
      'Coach Pass 3 15-deck duplicate cross-matchup generalist genome (78.6% val WR vs heuristic, 31% fewer dead-ends).',
  },
  {
    id: 'gen-011',
    generation: GEN_011_GENOME.generation,
    shortLabel: formatGenShortLabel(GEN_011_GENOME.generation),
    label: `Bot Lab (${formatGenShortLabel(GEN_011_GENOME.generation)})`,
    tagline:
      'Stage 2 14-CSV-deck mirror-trained genome (90.4% mirror WR vs heuristic, wider prompt beam).',
  },
  {
    id: 'gen-008',
    generation: GEN_008_GENOME.generation,
    shortLabel: formatGenShortLabel(GEN_008_GENOME.generation),
    label: `Bot Lab (${formatGenShortLabel(GEN_008_GENOME.generation)})`,
    tagline: 'Pass 2 promoted genome — stronger Sorcerers MP tempo & Reanimators reshuffle discipline.',
  },
  {
    id: 'gen-006',
    generation: GEN_006_GENOME.generation,
    shortLabel: formatGenShortLabel(GEN_006_GENOME.generation),
    label: `Bot Lab (${formatGenShortLabel(GEN_006_GENOME.generation)})`,
    tagline: 'Coach-pass promoted genome — sharper board threat & dead-end discipline.',
  },
  {
    id: 'gen-002',
    generation: GEN_002_GENOME.generation,
    shortLabel: formatGenShortLabel(GEN_002_GENOME.generation),
    label: `Bot Lab (${formatGenShortLabel(GEN_002_GENOME.generation)})`,
    tagline: 'First evolved promotion — boosted Kingdom, Gene Hunters & Zal engine weights.',
  },
];

/**
 * Browser-safe metadata list of active Bot Lab generations (ordered newest / champion first).
 * Excludes retired non-Bot-Lab bots ('heuristic' and 'random') and stays automatically synced
 * with `data/ai/champion.json` promotions.
 */
export const BOT_LAB_GENERATIONS: ReadonlyArray<BotLabGenerationMeta> = [
  {
    id: 'champion',
    generation: CHAMPION_GENOME.generation,
    shortLabel: formatGenShortLabel(CHAMPION_GENOME.generation),
    label: `Champion (${formatGenShortLabel(CHAMPION_GENOME.generation)})`,
    tagline: 'Latest promoted Bot Lab champion genome.',
  },
  ...PROMOTED_HISTORICAL_GENERATIONS.filter(
    (entry) =>
      entry.id !== CHAMPION_GENOME.id && entry.generation !== CHAMPION_GENOME.generation
  ),
  {
    id: 'guideline',
    generation: GUIDELINE_GENOME.generation,
    shortLabel: formatGenShortLabel(GUIDELINE_GENOME.generation),
    label: `Guideline (${formatGenShortLabel(GUIDELINE_GENOME.generation)})`,
    tagline: 'Designer-coached Hybrid guideline genome.',
  },
  {
    id: 'baseline',
    generation: BASELINE_GENOME.generation,
    shortLabel: formatGenShortLabel(BASELINE_GENOME.generation),
    label: `Baseline (${formatGenShortLabel(BASELINE_GENOME.generation)})`,
    tagline: 'Phase 1 Hybrid baseline genome before evolution.',
  },
];

export {
  BASELINE_GENOME,
  CHAMPION_GENOME,
  GEN_002_GENOME,
  GEN_006_GENOME,
  GEN_008_GENOME,
  GEN_011_GENOME,
  GEN_017_GENOME,
  GEN_022_GENOME,
  GEN_030_GENOME,
  GEN_032_GENOME,
  GEN_035_GENOME,
  GEN_042_GENOME,
  GEN_043_GENOME,
  GUIDELINE_GENOME,
  createHybridBot,
  hybridBot,
  type HybridBotOptions,
};

export function getBotByName(name: string): SimBot {
  const normalized = name.trim().toLowerCase();
  switch (normalized) {
    case 'random':
    case 'fuzz':
      return randomBot;
    case 'baseline':
    case 'gen-000':
    case 'gen-000-baseline':
      return baselineBot;
    case 'guideline':
    case 'gen-001':
    case 'gen-001-guideline':
      return guidelineBot;
    case 'gen-002':
      return gen002Bot;
    case 'gen-006':
      return gen006Bot;
    case 'gen-008':
      return gen008Bot;
    case 'gen-011':
      return gen011Bot;
    case 'gen-017':
      return gen017Bot;
    case 'gen-022':
      return gen022Bot;
    case 'gen-030':
      return gen030Bot;
    case 'gen-032':
      return gen032Bot;
    case 'gen-035':
      return gen035Bot;
    case 'gen-042':
      return gen042Bot;
    case 'gen-043':
      return gen043Bot;
    case 'champion':
      return championBot;
    case 'hybrid':
    case 'ai':
      return hybridBot;
    case 'heuristic':
    case 'smart':
      return heuristicBot;
    default:
      if (normalized === CHAMPION_GENOME.id.toLowerCase()) {
        return championBot;
      }
      return heuristicBot;
  }
}
