import { isBoardCardInactive, isSlotLocked } from './board';
import { getReserveMpForPlayer } from './costs';
import {
  getEffectiveFactionTier,
  getEffectiveLoyaltyAllocation,
  hasFactionAccess,
} from './factionAccess';
import {
  canPayHeadlineCrowdMemberCost,
  getBoardTopology,
  getEndPhaseHandLimit,
  getHandMpCardsCount,
  getReanimatorHandPlayLimit,
  parseKingdomLevelCost,
  validateLoyalty,
} from './factions';
import {
  canConvertCardToDrone,
  canExhaustForMachinesPower,
  findControlledDrones,
  findZeroDurControlledBackSpells,
  getTotalAvailableMachinePower,
} from './machines';
import type {
  FactionId,
  FactionRuleActionId,
  MatchState,
  PlayerId,
} from './types';

export type FactionEffectCategory = 'ACTIVATABLE' | 'AUTO' | 'PASSIVE';
export type FactionEffectStatus = 'READY' | 'ACTIVE' | 'USED' | 'INACTIVE' | 'LOCKED';

export interface FactionEffectEntry {
  id: string;
  faction: FactionId;
  minLoyalty: number;
  timing: string;
  title: string;
  description: string;
  category: FactionEffectCategory;
  status: FactionEffectStatus;
  statusLabel: string;
  usageText?: string;
  actionRuleId?: FactionRuleActionId;
  actionLabel?: string;
}

/**
 * Evaluates EVERY faction rule for a player based on their declared Loyalties
 * (plus Zal if declared), returning live Ready / Active / Used / Inactive / Locked
 * statuses so the hotseat tester can inspect and trigger faction effects at a glance.
 */
export function getPlayerFactionEffects(
  state: MatchState,
  playerId: PlayerId
): FactionEffectEntry[] {
  const player = state.players[playerId];
  const loyalty = getEffectiveLoyaltyAllocation(player);
  const loyaltyInfo = validateLoyalty(loyalty);
  const topology = getBoardTopology(loyalty);

  const isMatchActive = state.stage === 'ACTIVE';
  const isMyTurn = state.activePlayer === playerId;
  const isReplyOpen = state.replyChain.active;
  const hasPrompt = state.pendingPrompt !== null;
  const isLockedInPay = Boolean(player.activePayDiscount?.lockedIn);
  const phase = state.phase;
  const canUseNowBase = isMatchActive && isMyTurn && !isReplyOpen && !hasPrompt && !isLockedInPay;

  const inactiveTimingReason = (requiredPhaseText: string): string => {
    if (!isMatchActive) return state.stage === 'GAME_OVER' ? 'Match over' : 'Setup';
    if (hasPrompt) return 'Resolve prompt';
    if (isReplyOpen) return 'Reply open';
    if (isLockedInPay) return 'Finish/Cancel Pay';
    if (!isMyTurn) return 'Opp turn';
    return requiredPhaseText;
  };

  const entries: FactionEffectEntry[] = [];

  /* ------------------------------------------------------------------------
   * KINGDOM
   * ---------------------------------------------------------------------- */
  const kgTier = getEffectiveFactionTier(player, 'Kingdom', state);
  const kgHasGrantedS = hasFactionAccess(player, 'Kingdom', 2, 'KINGDOM_S_LEVEL_UP', state);
  const kgHasGrantedE = hasFactionAccess(player, 'Kingdom', 0, 'KINGDOM_E_DISCARD_LEVEL', state);
  if (kgTier !== null || kgHasGrantedS || kgHasGrantedE) {
    const kgLv = kgTier ?? 0;
    const curLv = player.resources.kingdomLv;
    entries.push({
      id: 'kg-lv-gate',
      faction: 'Kingdom',
      minLoyalty: 0,
      timing: 'Passive',
      title: `LV Gate (Current LV ${curLv})`,
      description: 'Kingdom cards require global LV <= current LV (modified by active Pay discounts).',
      category: 'PASSIVE',
      status: 'ACTIVE',
      statusLabel: `LV ${curLv}`,
    });

    entries.push({
      id: 'kg-l2-pay',
      faction: 'Kingdom',
      minLoyalty: 2,
      timing: 'L2 Passive',
      title: 'Cross-Cost Pay Reduction',
      description: 'Pay temporarily reduces all cost types (LV, MP, M/P, C/B, CN, Tax, OB) on your next play.',
      category: 'PASSIVE',
      status: kgLv >= 2 ? 'ACTIVE' : 'LOCKED',
      statusLabel:
        kgLv < 2
          ? 'Locked (L2)'
          : player.activePayDiscount
            ? `Pay -${player.activePayDiscount.amount} live`
            : 'Active',
    });

    entries.push({
      id: 'kg-gs-lv1',
      faction: 'Kingdom',
      minLoyalty: 0,
      timing: 'GS (Auto)',
      title: 'Start at LV 1',
      description: 'Set Kingdom LV to 1 at Game Start.',
      category: 'AUTO',
      status: state.stage === 'PRE_GAME' ? 'INACTIVE' : 'USED',
      statusLabel: state.stage === 'PRE_GAME' ? 'At Game Start' : 'Done (GS)',
    });

    const l4DrawRanThisTurn = isMatchActive && isMyTurn && state.mode === 'MATCH';
    entries.push({
      id: 'kg-l4-s-draw',
      faction: 'Kingdom',
      minLoyalty: 4,
      timing: 'L4 S (Auto)',
      title: 'Start Phase Draw 1',
      description: 'Automatically draw 1 card at the start of your Start phase.',
      category: 'AUTO',
      status: kgLv < 4 ? 'LOCKED' : l4DrawRanThisTurn ? 'USED' : 'INACTIVE',
      statusLabel:
        kgLv < 4 ? 'Locked (L4)' : l4DrawRanThisTurn ? 'Triggered (S)' : 'Your Start phase',
    });

    const sLevelUsed = (player.optUsed['KINGDOM_S_LEVEL_UP'] ?? 0) >= 1;
    const sLevelUnlocked = hasFactionAccess(player, 'Kingdom', 2, 'KINGDOM_S_LEVEL_UP', state);
    const sLevelReady = sLevelUnlocked && canUseNowBase && phase === 'S' && !sLevelUsed;
    entries.push({
      id: 'kg-l2-s-use',
      faction: 'Kingdom',
      minLoyalty: 2,
      timing: 'L2 S (Use)',
      title: '+1 LV (Skip Draw & Battles)',
      description: 'Increase LV by 1 during Start phase, skipping Draw phase draw & Battles this turn.',
      category: 'ACTIVATABLE',
      status: !sLevelUnlocked ? 'LOCKED' : sLevelUsed ? 'USED' : sLevelReady ? 'READY' : 'INACTIVE',
      statusLabel:
        !sLevelUnlocked
          ? 'Locked (L2)'
          : sLevelUsed
            ? 'Used (Skip D/C)'
            : sLevelReady
              ? 'Ready'
              : inactiveTimingReason('Start (S) only'),
      usageText: sLevelUsed ? '1/1 OPT' : '0/1 OPT',
      actionRuleId: sLevelUnlocked ? 'KINGDOM_S_LEVEL_UP' : undefined,
      actionLabel: '+1 LV (Skip D/C)',
    });

    const eAutoArmed =
      isMatchActive &&
      isMyTurn &&
      !player.kingdomLeveledThisTurn &&
      player.playedMaxKingdomLvThisTurn >= curLv;
    const eAutoAlreadyLeveled =
      isMatchActive &&
      isMyTurn &&
      player.kingdomLeveledThisTurn &&
      (player.optUsed['KINGDOM_E_DISCARD_LEVEL'] ?? 0) === 0 &&
      !player.kingdomSkippedBattleAndDraw;

    entries.push({
      id: 'kg-e-auto',
      faction: 'Kingdom',
      minLoyalty: 0,
      timing: 'E (Auto)',
      title: 'Auto Level Up at End',
      description: `Gain +1 LV at End phase if you played a Kingdom card with LV >= ${curLv} this turn.`,
      category: 'AUTO',
      status: eAutoAlreadyLeveled ? 'USED' : eAutoArmed ? 'ACTIVE' : 'INACTIVE',
      statusLabel: eAutoAlreadyLeveled
        ? 'Leveled (E)'
        : eAutoArmed
          ? `Armed (played LV${player.playedMaxKingdomLvThisTurn})`
          : isMyTurn
            ? `Play LV${curLv}+ first`
            : 'Your End phase',
    });

    const eDiscardUsed = (player.optUsed['KINGDOM_E_DISCARD_LEVEL'] ?? 0) >= 1;
    const hasEligibleDiscard = player.hand.some(
      (c) => !c.isMpCard && c.faction === 'Kingdom' && (parseKingdomLevelCost(c.cost) ?? 0) >= curLv
    );
    const eDiscardReady =
      canUseNowBase &&
      phase === 'E' &&
      !eDiscardUsed &&
      !player.kingdomLeveledThisTurn &&
      hasEligibleDiscard;

    entries.push({
      id: 'kg-e-use',
      faction: 'Kingdom',
      minLoyalty: 0,
      timing: 'E (Use)',
      title: `Discard LV${curLv}+ → +1 LV`,
      description: `If not yet leveled this turn, discard a Kingdom card (LV >= ${curLv}) from hand for +1 LV.`,
      category: 'ACTIVATABLE',
      status:
        eDiscardUsed || (isMyTurn && player.kingdomLeveledThisTurn)
          ? 'USED'
          : eDiscardReady
            ? 'READY'
            : 'INACTIVE',
      statusLabel: eDiscardUsed
        ? 'Used (1/1)'
        : isMyTurn && player.kingdomLeveledThisTurn
          ? 'Already leveled'
          : eDiscardReady
            ? 'Ready'
            : canUseNowBase && phase === 'E' && !hasEligibleDiscard
              ? `No LV${curLv}+ in hand`
              : inactiveTimingReason('End (E) only'),
      usageText: eDiscardUsed ? '1/1 OPT' : '0/1 OPT',
      actionRuleId: 'KINGDOM_E_DISCARD_LEVEL',
      actionLabel: `Discard LV${curLv}+ → +1 LV`,
    });
  }

  /* ------------------------------------------------------------------------
   * SORCERERS
   * ---------------------------------------------------------------------- */
  const srTier = getEffectiveFactionTier(player, 'Sorcerers', state);
  const srHasGranted3Mp = hasFactionAccess(player, 'Sorcerers', 1, 'SORCERERS_GR_DISCARD_3MP_DRAW_1', state);
  if (srTier !== null || srHasGranted3Mp) {
    const srLv = srTier ?? 0;
    const handMpCount = getHandMpCardsCount(player);
    const nonMpHandCount = player.hand.filter((c) => !c.isMpCard).length;
    const discardMpCount = player.discard.filter((c) => Boolean(c.isMpCard)).length;
    const ownBoardCards = [...player.frontSlots, ...player.backSlots].filter((b) => b !== null);
    const hasZeroMpSorcerer = ownBoardCards.some(
      (inst) =>
        inst.card.faction === 'Sorcerers' &&
        (state.mode === 'SANDBOX' || inst.attachedMp.length === 0)
    );

    entries.push({
      id: 'sr-mp-rules',
      faction: 'Sorcerers',
      minLoyalty: 1,
      timing: srLv >= 3 ? 'L1/L3 Passive' : 'L1 Passive',
      title: srLv >= 3 ? 'MP Persistence & Discard → MP' : 'MP Persistence & 0-MP Active',
      description:
        srLv >= 3
          ? 'Cards entering your discard become MP; discard cannot naturally reshuffle; non-MP Sorcerers stay on board at 0 MP.'
          : 'MP stays facedown until deck/opp discard; non-MP Sorcerers stay on board at 0 MP.',
      category: 'PASSIVE',
      status: 'ACTIVE',
      statusLabel: srLv >= 3 ? 'L3 Active' : 'Active',
    });

    entries.push({
      id: 'sr-l4-back-draw',
      faction: 'Sorcerers',
      minLoyalty: 4,
      timing: 'L4 Passive',
      title: 'Back Spell Destroyed → Draw 1',
      description: 'Draw 1 whenever your opponent destroys or obliterates one of your Back Sorcerers spells.',
      category: 'PASSIVE',
      status: srLv >= 4 ? 'ACTIVE' : 'LOCKED',
      statusLabel: srLv >= 4 ? 'Watching Back' : 'Locked (L4)',
    });

    entries.push({
      id: 'sr-l2-gs',
      faction: 'Sorcerers',
      minLoyalty: 2,
      timing: 'L2 GS (Auto)',
      title: 'Starting Hand Tutor',
      description: 'Choose 1 card from your deck to start in hand, then draw 1 less card (6 instead of 7).',
      category: 'AUTO',
      status:
        srLv < 2
          ? 'LOCKED'
          : player.gsStartChoiceDone
            ? 'USED'
            : state.stage === 'GS_SETUP'
              ? 'READY'
              : 'INACTIVE',
      statusLabel:
        srLv < 2
          ? 'Locked (L2)'
          : player.gsStartChoiceDone
            ? 'Done (GS)'
            : state.stage === 'GS_SETUP'
              ? 'Choosing now'
              : 'At Game Start',
    });

    const dAutoRan = isMatchActive && isMyTurn && ['D', 'G', 'C', 'R', 'E'].includes(phase);
    const dAutoUpcoming = isMatchActive && isMyTurn && phase === 'S';
    entries.push({
      id: 'sr-d-auto',
      faction: 'Sorcerers',
      minLoyalty: 1,
      timing: srLv >= 3 ? 'L1/L3 D (Auto)' : 'L1 D (Auto)',
      title: srLv >= 3 ? 'Recover Discard MP (-1 Draw)' : 'Recover All Discard MP',
      description:
        srLv >= 3
          ? 'Put all MP from Discard into Hand at Draw phase, and draw 1 less card.'
          : 'Put all MP cards from your Discard back into your Hand at Draw phase.',
      category: 'AUTO',
      status: srLv < 1 ? 'LOCKED' : dAutoRan ? 'USED' : dAutoUpcoming ? 'ACTIVE' : 'INACTIVE',
      statusLabel:
        srLv < 1
          ? 'Locked (L1)'
          : dAutoRan
            ? 'Ran in Draw'
            : dAutoUpcoming
              ? `Next: Draw (${discardMpCount} MP)`
              : discardMpCount > 0
                ? `${discardMpCount} MP in Discard`
                : 'Your Draw phase',
    });

    const isGrWindow = canUseNowBase && (phase === 'G' || phase === 'R');

    const handToMpReady = isGrWindow && nonMpHandCount > 0;
    entries.push({
      id: 'sr-gr-hand-mp',
      faction: 'Sorcerers',
      minLoyalty: 0,
      timing: 'G/R (Use)',
      title: 'Flip Hand Card → MP',
      description: 'Flip any non-MP card in your hand facedown into 1 MP (use card button in Hand).',
      category: 'ACTIVATABLE',
      status: handToMpReady ? 'READY' : 'INACTIVE',
      statusLabel: handToMpReady
        ? `Ready (${nonMpHandCount} faceup)`
        : isGrWindow && nonMpHandCount === 0
          ? 'No faceup hand'
          : inactiveTimingReason('G/R only'),
      usageText: 'Repeatable',
    });

    const fieldToMpUsed = (player.optUsed['SORCERERS_FIELD_TO_MP'] ?? 0) >= 1;
    const fieldToMpRepeatable = srLv >= 4;
    const fieldToMpSpent = !fieldToMpRepeatable && fieldToMpUsed;
    const fieldToMpReady = isGrWindow && !fieldToMpSpent && ownBoardCards.length > 0;
    entries.push({
      id: 'sr-gr-field-mp',
      faction: 'Sorcerers',
      minLoyalty: 0,
      timing: fieldToMpRepeatable ? 'L4 G/R (Use)' : 'G/R (Use)',
      title: 'Field Card → Hand MP',
      description: 'Return an active card on your field to hand as facedown MP (click card on board).',
      category: 'ACTIVATABLE',
      status: fieldToMpSpent ? 'USED' : fieldToMpReady ? 'READY' : 'INACTIVE',
      statusLabel: fieldToMpSpent
        ? 'OPT Used (1/1)'
        : fieldToMpReady
          ? 'Ready (click card)'
          : isGrWindow && ownBoardCards.length === 0
            ? 'No board cards'
            : inactiveTimingReason('G/R only'),
      usageText: fieldToMpRepeatable ? 'Repeatable (L4)' : fieldToMpUsed ? '1/1 OPT' : '0/1 OPT',
    });

    const attachMpReady = isGrWindow && handMpCount > 0 && hasZeroMpSorcerer;
    entries.push({
      id: 'sr-gr-attach-mp',
      faction: 'Sorcerers',
      minLoyalty: 0,
      timing: 'G/R (Use)',
      title: 'Attach MP to Sorcerer',
      description: 'Attach any number of Hand MP to a Sorcerer card on your field with 0 attached MP.',
      category: 'ACTIVATABLE',
      status: attachMpReady ? 'READY' : 'INACTIVE',
      statusLabel: attachMpReady
        ? `Ready (${handMpCount} MP)`
        : isGrWindow
          ? handMpCount === 0
            ? 'Need Hand MP'
            : 'No 0-MP Sorcerer'
          : inactiveTimingReason('G/R only'),
      usageText: 'Repeatable',
    });

    const draw3MpUsed = (player.optUsed['SORCERERS_GR_DISCARD_3MP_DRAW_1'] ?? 0) >= 1;
    const draw3MpUnlocked = hasFactionAccess(player, 'Sorcerers', 1, 'SORCERERS_GR_DISCARD_3MP_DRAW_1', state);
    const draw3MpRepeatable = srLv >= 3;
    const draw3MpSpent = !draw3MpRepeatable && draw3MpUsed;
    const availHandPoolMp =
      handMpCount + player.resources.sorcererMp + getReserveMpForPlayer(player);
    const canDrawFrom3Mp =
      player.deck.length > 0 ||
      (!hasFactionAccess(player, 'Sorcerers', 3, undefined, state) && player.discard.length > 0);
    const draw3MpReady =
      draw3MpUnlocked && isGrWindow && !draw3MpSpent && availHandPoolMp >= 3 && canDrawFrom3Mp;
    entries.push({
      id: 'sr-gr-3mp-draw',
      faction: 'Sorcerers',
      minLoyalty: 1,
      timing: draw3MpRepeatable ? 'L3 G/R (Use)' : 'L1 G/R (Use)',
      title: '3 MP → Draw 1',
      description: 'Discard 3 Hand MP (or spend Mana Battery HP) to draw 1 card.',
      category: 'ACTIVATABLE',
      status: !draw3MpUnlocked ? 'LOCKED' : draw3MpSpent ? 'USED' : draw3MpReady ? 'READY' : 'INACTIVE',
      statusLabel: !draw3MpUnlocked
        ? 'Locked (L1)'
        : draw3MpSpent
          ? 'OPT Used (1/1)'
          : draw3MpReady
            ? 'Ready'
            : isGrWindow
              ? player.deck.length === 0
                ? 'Deck empty'
                : `Need 3 MP (have ${availHandPoolMp})`
              : inactiveTimingReason('G/R only'),
      usageText: draw3MpRepeatable ? 'Repeatable (L3)' : draw3MpUsed ? '1/1 OPT' : '0/1 OPT',
      actionRuleId: draw3MpUnlocked ? 'SORCERERS_GR_DISCARD_3MP_DRAW_1' : undefined,
      actionLabel: '3 MP → Draw 1',
    });
  }

  /* ------------------------------------------------------------------------
   * MACHINES
   * ---------------------------------------------------------------------- */
  const mcTier = getEffectiveFactionTier(player, 'Machines', state);
  const mcHasGrantedS = hasFactionAccess(player, 'Machines', 0, 'MACHINES_S_GENERATE', state);
  const mcHasGrantedD = hasFactionAccess(player, 'Machines', 2, 'MACHINES_D_RECYCLE', state);
  const mcHasGrantedG = hasFactionAccess(player, 'Machines', 2, 'MACHINES_G_EXHAUST_FOR_POWER', state);
  const mcHasGrantedR = hasFactionAccess(player, 'Machines', 2, 'MACHINES_R_DISCHARGE_SPELL', state);
  const mcHasGrantedE = hasFactionAccess(player, 'Machines', 4, 'MACHINES_E_DISCARD_DRONE', state);
  if (mcTier !== null || mcHasGrantedS || mcHasGrantedD || mcHasGrantedG || mcHasGrantedR || mcHasGrantedE) {
    const mcLv = mcTier ?? 0;
    entries.push({
      id: 'mc-gs-mat',
      faction: 'Machines',
      minLoyalty: 1,
      timing: 'L1 GS (Auto)',
      title: 'Start +2 Material',
      description: 'Gain 2 permanent Material at Game Start.',
      category: 'AUTO',
      status: mcLv < 1 ? 'LOCKED' : state.stage === 'PRE_GAME' ? 'INACTIVE' : 'USED',
      statusLabel: mcLv < 1 ? 'Locked (L1)' : state.stage === 'PRE_GAME' ? 'At Game Start' : 'Done (GS)',
    });

    const genUsed = (player.optUsed['MACHINES_S_GENERATE'] ?? 0) >= 1;
    const genUnlocked = hasFactionAccess(player, 'Machines', 0, 'MACHINES_S_GENERATE', state);
    const genReady = genUnlocked && canUseNowBase && phase === 'S' && !genUsed;
    entries.push({
      id: 'mc-s-use',
      faction: 'Machines',
      minLoyalty: 0,
      timing: 'S (Use)',
      title: '+1 Material & +4 Power',
      description: 'Create 1 permanent Material and 4 Power during Start phase (unstored Power clears next Start).',
      category: 'ACTIVATABLE',
      status: !genUnlocked ? 'LOCKED' : genUsed ? 'USED' : genReady ? 'READY' : 'INACTIVE',
      statusLabel: !genUnlocked ? 'Locked' : genUsed ? 'Used (1/1)' : genReady ? 'Ready' : inactiveTimingReason('Start (S) only'),
      usageText: genUsed ? '1/1 OPT' : '0/1 OPT',
      actionRuleId: genUnlocked ? 'MACHINES_S_GENERATE' : undefined,
      actionLabel: '+1M / +4P',
    });

    const mcDrawRan = isMatchActive && isMyTurn && ['D', 'G', 'C', 'R', 'E'].includes(phase);
    entries.push({
      id: 'mc-l3-d-draw',
      faction: 'Machines',
      minLoyalty: 3,
      timing: 'L3 D/E (Auto)',
      title: '+1 Draw & Hand Limit 5',
      description: `Draw 1 extra card in Draw phase; End phase hand limit reduced to ${getEndPhaseHandLimit(player, state)}.`,
      category: 'AUTO',
      status: mcLv < 3 ? 'LOCKED' : mcDrawRan ? 'USED' : 'ACTIVE',
      statusLabel: mcLv < 3 ? 'Locked (L3)' : mcDrawRan ? 'Drew +1 (D)' : 'Limit 5 Active',
    });

    const reshuffleUsed = (player.optUsed['MACHINES_L4_RESHUFFLE'] ?? 0) >= 1;
    entries.push({
      id: 'mc-l4-reshuffle',
      faction: 'Machines',
      minLoyalty: 4,
      timing: 'L4 Passive OPT',
      title: 'Reshuffle Deck → Draw 4',
      description: 'Draw 4 cards the first time your discard shuffles into a new deck each turn.',
      category: 'PASSIVE',
      status: mcLv < 4 ? 'LOCKED' : reshuffleUsed ? 'USED' : 'ACTIVE',
      statusLabel: mcLv < 4 ? 'Locked (L4)' : reshuffleUsed ? 'Used (1/1)' : 'Watching Deck',
    });

    const mcRecycleUsed = (player.optUsed['MACHINES_D_RECYCLE'] ?? 0) >= 1;
    const mcRecycleUnlocked = hasFactionAccess(player, 'Machines', 2, 'MACHINES_D_RECYCLE', state);
    const canRecycleDiscard = player.hand.length > 0;
    const canRecycleDrone = findControlledDrones(state, player.id).length > 0;
    const canRecycleMat =
      player.resources.machineMaterial >= 1 &&
      player.deck.length > 0 &&
      canConvertCardToDrone(player.deck[0]);
    const mcRecycleReady =
      mcRecycleUnlocked &&
      canUseNowBase &&
      phase === 'D' &&
      !mcRecycleUsed &&
      (canRecycleDiscard || canRecycleDrone || canRecycleMat);
    entries.push({
      id: 'mc-d-recycle',
      faction: 'Machines',
      minLoyalty: 2,
      timing: 'L2 D (Use)',
      title: 'Recycle / Drone',
      description: 'During Draw phase, discard 1 / destroy a Drone for +1M, or spend 1M for top-deck Drone.',
      category: 'ACTIVATABLE',
      status: !mcRecycleUnlocked ? 'LOCKED' : mcRecycleUsed ? 'USED' : mcRecycleReady ? 'READY' : 'INACTIVE',
      statusLabel:
        !mcRecycleUnlocked
          ? 'Locked (L2)'
          : mcRecycleUsed
            ? 'Used (1/1)'
            : mcRecycleReady
              ? 'Ready'
              : inactiveTimingReason('Draw (D) only'),
      actionRuleId: mcRecycleUnlocked ? 'MACHINES_D_RECYCLE' : undefined,
      actionLabel: 'Recycle',
    });

    const hasExhaustableForPower = [
      ...state.players.P1.frontSlots,
      ...state.players.P1.backSlots,
      ...state.players.P2.frontSlots,
      ...state.players.P2.backSlots,
    ].some((inst) => inst !== null && canExhaustForMachinesPower(state, player.id, inst));
    const mcExhUnlocked = hasFactionAccess(player, 'Machines', 2, 'MACHINES_G_EXHAUST_FOR_POWER', state);
    const mcExhReady = mcExhUnlocked && canUseNowBase && phase === 'G' && hasExhaustableForPower;
    entries.push({
      id: 'mc-g-exhaust',
      faction: 'Machines',
      minLoyalty: 2,
      timing: 'L2 G (Use)',
      title: 'Exhaust Minion → +1P',
      description: 'During Group phase, exhaust a controlled Minion (>= 1 ATK) to gain +1 Power.',
      category: 'ACTIVATABLE',
      status: !mcExhUnlocked ? 'LOCKED' : mcExhReady ? 'READY' : 'INACTIVE',
      statusLabel:
        !mcExhUnlocked ? 'Locked (L2)' : mcExhReady ? 'Ready' : inactiveTimingReason('Group (G) only'),
      actionRuleId: mcExhUnlocked ? 'MACHINES_G_EXHAUST_FOR_POWER' : undefined,
      actionLabel: 'Exh → +1P',
    });

    const hasPowerForDischarge = getTotalAvailableMachinePower(player) >= 1;
    const hasZeroDurBackSpell = findZeroDurControlledBackSpells(state, player.id).length > 0;
    const mcDischUnlocked = hasFactionAccess(player, 'Machines', 2, 'MACHINES_R_DISCHARGE_SPELL', state);
    const mcDischReady =
      mcDischUnlocked && canUseNowBase && phase === 'R' && hasPowerForDischarge && hasZeroDurBackSpell;
    entries.push({
      id: 'mc-r-discharge',
      faction: 'Machines',
      minLoyalty: 2,
      timing: 'L2 R (Use)',
      title: 'Discharge 1 → Destroy 0-DUR Spell',
      description: 'During Regroup phase, spend 1 Power to destroy a controlled 0-DUR Back Spell (Repeatable).',
      category: 'ACTIVATABLE',
      status: !mcDischUnlocked ? 'LOCKED' : mcDischReady ? 'READY' : 'INACTIVE',
      statusLabel:
        !mcDischUnlocked
          ? 'Locked (L2)'
          : mcDischReady
            ? 'Ready'
            : inactiveTimingReason('Regroup (R) / 1P / 0-DUR Spell'),
      actionRuleId: mcDischUnlocked ? 'MACHINES_R_DISCHARGE_SPELL' : undefined,
      actionLabel: 'Discharge Spell',
    });

    const mcDroneUsed = (player.optUsed['MACHINES_E_DISCARD_DRONE'] ?? 0) >= 1;
    const mcDroneUnlocked = hasFactionAccess(player, 'Machines', 4, 'MACHINES_E_DISCARD_DRONE', state);
    const mcDroneReady =
      mcDroneUnlocked &&
      canUseNowBase &&
      phase === 'E' &&
      !mcDroneUsed &&
      player.discard.some((c) => canConvertCardToDrone(c));
    entries.push({
      id: 'mc-e-drone',
      faction: 'Machines',
      minLoyalty: 4,
      timing: 'L4 E (Use)',
      title: 'Play Discard as Drone',
      description: 'During End phase, play a card from Discard as a 1/1 Drone.',
      category: 'ACTIVATABLE',
      status: !mcDroneUnlocked ? 'LOCKED' : mcDroneUsed ? 'USED' : mcDroneReady ? 'READY' : 'INACTIVE',
      statusLabel:
        !mcDroneUnlocked
          ? 'Locked (L4)'
          : mcDroneUsed
            ? 'Used (1/1)'
            : mcDroneReady
              ? 'Ready'
              : inactiveTimingReason('End (E) only'),
      actionRuleId: mcDroneUnlocked ? 'MACHINES_E_DISCARD_DRONE' : undefined,
      actionLabel: 'Play Drone',
    });
  }

  /* ------------------------------------------------------------------------
   * ARENA
   * ---------------------------------------------------------------------- */
  const arTier = getEffectiveFactionTier(player, 'Arena', state);
  const arHasGrantedGs = hasFactionAccess(player, 'Arena', 1, 'ARENA_L1_GS_SIDELINE', state);
  const arHasGrantedSideline = hasFactionAccess(player, 'Arena', 0, 'ARENA_D_SIDELINE', state);
  const arHasGrantedHeadline = hasFactionAccess(player, 'Arena', 2, 'ARENA_D_HEADLINE', state);
  const arHasGrantedB2C = hasFactionAccess(player, 'Arena', 0, 'ARENA_GR_BOOS_TO_CHEER', state);
  const arHasGrantedC2B = hasFactionAccess(player, 'Arena', 0, 'ARENA_GR_CHEERS_TO_BOO', state);
  if (arTier !== null || arHasGrantedGs || arHasGrantedSideline || arHasGrantedHeadline || arHasGrantedB2C || arHasGrantedC2B) {
    const arLv = arTier ?? 0;
    const arenaFrontCount = player.frontSlots.filter(
      (s) => s !== null && !isBoardCardInactive(s) && s.card.faction === 'Arena'
    ).length;
    const cap = topology.arenaFrontCap ?? 1;
    entries.push({
      id: 'ar-front-cap',
      faction: 'Arena',
      minLoyalty: 0,
      timing: arLv >= 3 ? 'L3 Passive' : 'Passive',
      title: `Arena Front Cap (${cap}) & Crowd`,
      description:
        arLv >= 2
          ? `Up to ${cap} active Arena Front card(s); Arena cards enter unexhausted; any field removal awards Cheers/Boos.`
          : `Up to ${cap} active Arena Front card; enemy minion kill = +1 Cheer, own loss = +1 Boo.`,
      category: 'PASSIVE',
      status: 'ACTIVE',
      statusLabel: `${arenaFrontCount}/${cap} Front`,
    });

    const arGsUsed = (player.optUsed['ARENA_L1_GS_SIDELINE'] ?? 0) >= 1;
    const arGsReady =
      arHasGrantedGs &&
      state.stage === 'GS_USE' &&
      state.priorityPlayer === playerId &&
      !state.pendingPrompt &&
      !state.replyChain.active &&
      !arGsUsed &&
      (player.deck.length > 0 || player.hand.length > 0);
    entries.push({
      id: 'ar-l1-gs-use',
      faction: 'Arena',
      minLoyalty: 1,
      timing: 'L1 GS (Use)',
      title: 'Draw 1 & Sideline 1',
      description: 'Draw 1 card, then Sideline 1 card from your hand as a Crowd Member.',
      category: 'ACTIVATABLE',
      status: !arHasGrantedGs ? 'LOCKED' : arGsUsed ? 'USED' : arGsReady ? 'READY' : 'INACTIVE',
      statusLabel: !arHasGrantedGs
        ? 'Locked (L1)'
        : arGsUsed
          ? 'Done (GS)'
          : arGsReady
            ? 'Ready'
            : 'Game Start only',
      usageText: arGsUsed ? '1/1 GS' : '0/1 GS',
      actionRuleId: arHasGrantedGs ? 'ARENA_L1_GS_SIDELINE' : undefined,
      actionLabel: 'GS Draw & Sideline',
    });

    const dUses =
      (player.optUsed['ARENA_D_SIDELINE'] ?? 0) + (player.optUsed['ARENA_D_HEADLINE'] ?? 0);
    const isDrawWindow = canUseNowBase && phase === 'D';
    const canSidelineD =
      arHasGrantedSideline &&
      isDrawWindow &&
      dUses < 1 &&
      (player.hand.length > 0 || player.frontSlots.some((s) => s !== null));
    entries.push({
      id: 'ar-d-sideline',
      faction: 'Arena',
      minLoyalty: 0,
      timing: 'D (Use)',
      title: 'Sideline 1 (Unexhausted)',
      description: 'Sideline 1 card from your hand or Front into Back as an unexhausted Crowd Member (shared D OPT).',
      category: 'ACTIVATABLE',
      status: !arHasGrantedSideline ? 'LOCKED' : dUses >= 1 ? 'USED' : canSidelineD ? 'READY' : 'INACTIVE',
      statusLabel: !arHasGrantedSideline
        ? 'Locked'
        : dUses >= 1
          ? 'Used (1/1)'
          : canSidelineD
            ? 'Ready'
            : inactiveTimingReason('Draw (D) only'),
      usageText: `${dUses}/1 OPT`,
      actionRuleId: arHasGrantedSideline ? 'ARENA_D_SIDELINE' : undefined,
      actionLabel: 'Sideline 1',
    });

    const canHeadlineD =
      arHasGrantedHeadline &&
      isDrawWindow &&
      dUses < 1 &&
      player.backSlots.some(
        (s) => s !== null && canPayHeadlineCrowdMemberCost(state, player.id, s).legal
      );
    entries.push({
      id: 'ar-d-headline',
      faction: 'Arena',
      minLoyalty: 2,
      timing: 'L2 D (Use)',
      title: 'Headline 1 (Unexhausted)',
      description: 'Headline 1 card from your Back to Front and unexhaust it (shared D OPT).',
      category: 'ACTIVATABLE',
      status: !arHasGrantedHeadline ? 'LOCKED' : dUses >= 1 ? 'USED' : canHeadlineD ? 'READY' : 'INACTIVE',
      statusLabel:
        !arHasGrantedHeadline
          ? 'Locked (L2)'
          : dUses >= 1
            ? 'Used (1/1)'
            : canHeadlineD
              ? 'Ready'
              : inactiveTimingReason('Draw (D) only'),
      usageText: `${dUses}/1 OPT`,
      actionRuleId: arHasGrantedHeadline ? 'ARENA_D_HEADLINE' : undefined,
      actionLabel: 'Headline 1',
    });

    const maxConv = arLv >= 2 ? 2 : 1;
    const usedConv =
      (player.optUsed['ARENA_GR_BOOS_TO_CHEER'] ?? 0) +
      (player.optUsed['ARENA_GR_CHEERS_TO_BOO'] ?? 0);
    const convExhausted = usedConv >= maxConv;
    const isGrWindow = canUseNowBase && (phase === 'G' || phase === 'R');

    const b2cReady = arHasGrantedB2C && isGrWindow && !convExhausted && player.resources.arenaBoos >= 2;
    entries.push({
      id: 'ar-gr-b2c',
      faction: 'Arena',
      minLoyalty: 0,
      timing: arLv >= 2 ? 'L2 G/R (Use)' : 'G/R (Use)',
      title: '2 Boos → +1 Cheer',
      description: `Convert 2 Boos into 1 Cheer (shared ${maxConv}/turn conversion cap).`,
      category: 'ACTIVATABLE',
      status: !arHasGrantedB2C ? 'LOCKED' : convExhausted ? 'USED' : b2cReady ? 'READY' : 'INACTIVE',
      statusLabel: !arHasGrantedB2C
        ? 'Locked'
        : convExhausted
          ? `Used (${usedConv}/${maxConv})`
          : b2cReady
            ? 'Ready'
            : isGrWindow
              ? `Need 2B (have ${player.resources.arenaBoos}B)`
              : inactiveTimingReason('G/R only'),
      usageText: `${usedConv}/${maxConv} Uses`,
      actionRuleId: arHasGrantedB2C ? 'ARENA_GR_BOOS_TO_CHEER' : undefined,
      actionLabel: '2B → +1C',
    });

    const c2bReady = arHasGrantedC2B && isGrWindow && !convExhausted && player.resources.arenaCheers >= 2;
    entries.push({
      id: 'ar-gr-c2b',
      faction: 'Arena',
      minLoyalty: 0,
      timing: arLv >= 2 ? 'L2 G/R (Use)' : 'G/R (Use)',
      title: '2 Cheers → +1 Boo',
      description: `Convert 2 Cheers into 1 Boo (shared ${maxConv}/turn conversion cap).`,
      category: 'ACTIVATABLE',
      status: !arHasGrantedC2B ? 'LOCKED' : convExhausted ? 'USED' : c2bReady ? 'READY' : 'INACTIVE',
      statusLabel: !arHasGrantedC2B
        ? 'Locked'
        : convExhausted
          ? `Used (${usedConv}/${maxConv})`
          : c2bReady
            ? 'Ready'
            : isGrWindow
              ? `Need 2C (have ${player.resources.arenaCheers}C)`
              : inactiveTimingReason('G/R only'),
      usageText: `${usedConv}/${maxConv} Uses`,
      actionRuleId: arHasGrantedC2B ? 'ARENA_GR_CHEERS_TO_BOO' : undefined,
      actionLabel: '2C → +1B',
    });

    entries.push({
      id: 'ar-l3-d-draw',
      faction: 'Arena',
      minLoyalty: 3,
      timing: 'L3 D (Auto)',
      title: 'Draw +1 Card',
      description: 'Draw 1 extra card during your Draw phase.',
      category: 'AUTO',
      status:
        arLv < 3
          ? 'LOCKED'
          : isMatchActive && isMyTurn && ['D', 'G', 'C', 'R', 'E'].includes(phase)
            ? 'USED'
            : 'INACTIVE',
      statusLabel:
        arLv < 3
          ? 'Locked (L3)'
          : isMatchActive && isMyTurn && ['D', 'G', 'C', 'R', 'E'].includes(phase)
            ? 'Drew +1 (D)'
            : 'Your Draw phase',
    });

    entries.push({
      id: 'ar-l4-attack-any',
      faction: 'Arena',
      minLoyalty: 4,
      timing: 'L4 Passive',
      title: 'Attack Any Front Card',
      description: 'May attack any Front card (including own Front or — HP cards, which gain 1 HP for battle).',
      category: 'PASSIVE',
      status: arLv >= 4 ? 'ACTIVE' : 'LOCKED',
      statusLabel: arLv >= 4 ? 'Active' : 'Locked (L4)',
    });
  }

  /* ------------------------------------------------------------------------
   * REANIMATORS
   * ---------------------------------------------------------------------- */
  const raTier = getEffectiveFactionTier(player, 'Reanimators', state);
  if (raTier !== null) {
    const raLv = raTier;
    const cap = getReanimatorHandPlayLimit(player);
    const played = player.reanimatorHandPlaysThisTurn;
    entries.push({
      id: 'ra-hand-cap',
      faction: 'Reanimators',
      minLoyalty: 0,
      timing: 'Passive',
      title: `Hand Play Cap (${played}/${cap})`,
      description: `Play up to 2 + floor(Discard/8) Reanimator cards from hand per turn (Discard: ${player.discard.length}).`,
      category: 'PASSIVE',
      status: played >= cap && isMyTurn ? 'USED' : 'ACTIVE',
      statusLabel: `${played}/${cap} Played`,
    });

    const gsDiscDone = Boolean(player.gsReanimatorsDiscardDone || state.stage === 'ACTIVE');
    entries.push({
      id: 'ra-l2-gs',
      faction: 'Reanimators',
      minLoyalty: 2,
      timing: 'L2 GS (Auto)',
      title: 'Game Start Discard 1',
      description: 'Automatically discard 1 card from hand at Game Start (after Mulligan).',
      category: 'AUTO',
      status: raLv < 2 ? 'LOCKED' : gsDiscDone ? 'USED' : 'INACTIVE',
      statusLabel: raLv < 2 ? 'Locked (L2)' : gsDiscDone ? 'Done (GS)' : 'Post-Mulligan GS',
    });
  }

  /* ------------------------------------------------------------------------
   * CHRONITES
   * ---------------------------------------------------------------------- */
  const cnTier = getEffectiveFactionTier(player, 'Chronites', state);
  const cnHasGrantedGs = hasFactionAccess(player, 'Chronites', 4, 'CHRONITES_L4_GS_SET_ASIDE', state);
  if (cnTier !== null || cnHasGrantedGs) {
    const cnLv = cnTier ?? 0;
    entries.push({
      id: 'cn-flip',
      faction: 'Chronites',
      minLoyalty: 0,
      timing: 'Passive',
      title: 'Past/Future 0-DUR Flip',
      description: 'Back = Past, Front = Future. At 0 DUR, Chronites Age (Past→Future) or Revert (Future→Past).',
      category: 'PASSIVE',
      status: 'ACTIVE',
      statusLabel: 'Active',
    });

    entries.push({
      id: 'cn-l2-future',
      faction: 'Chronites',
      minLoyalty: 2,
      timing: 'L2 Passive / D (Auto)',
      title: 'Play Future Side & Draw-Phase Flips',
      description: 'May play Future side from hand, draw +1 in Draw phase, and resolve 0-DUR flips in Draw.',
      category: 'PASSIVE',
      status: cnLv >= 2 ? 'ACTIVE' : 'LOCKED',
      statusLabel: cnLv >= 2 ? 'Active' : 'Locked (L2)',
    });

    entries.push({
      id: 'cn-l4-spd',
      faction: 'Chronites',
      minLoyalty: 4,
      timing: 'L4 Passive',
      title: 'Min 1 SPD & Opp-End 0-DUR Shield',
      description: 'Chronites cards have minimum 1 SPD and 0-DUR cards are protected on opponent End phases.',
      category: 'PASSIVE',
      status: cnLv >= 4 ? 'ACTIVE' : 'LOCKED',
      statusLabel: cnLv >= 4 ? 'Min SPD 1' : 'Locked (L4)',
    });

    const gsSetAsideUsed = (player.optUsed['CHRONITES_L4_GS_SET_ASIDE'] ?? 0) >= 1;
    const gsSetAsideReady =
      cnHasGrantedGs &&
      state.stage === 'GS_USE' &&
      state.priorityPlayer === player.id &&
      !state.pendingPrompt &&
      !state.replyChain.active &&
      !gsSetAsideUsed &&
      player.hand.length >= 2;
    entries.push({
      id: 'cn-l4-gs-use',
      faction: 'Chronites',
      minLoyalty: 4,
      timing: 'L4 GS (Use)',
      title: 'Set 2 Aside (1 CN each) & Draw 2',
      description: 'After Mulligan, set 2 cards from hand aside (usable as 1 CN each) and draw 2 cards.',
      category: 'ACTIVATABLE',
      status: !cnHasGrantedGs ? 'LOCKED' : gsSetAsideUsed ? 'USED' : gsSetAsideReady ? 'READY' : 'INACTIVE',
      statusLabel:
        !cnHasGrantedGs
          ? 'Locked (L4)'
          : gsSetAsideUsed
            ? 'Done (GS)'
            : gsSetAsideReady
              ? 'Ready'
              : 'Post-Mulligan GS',
      actionRuleId: cnHasGrantedGs ? 'CHRONITES_L4_GS_SET_ASIDE' : undefined,
      actionLabel: 'Set 2 Aside',
    });
  }

  /* ------------------------------------------------------------------------
   * GENE HUNTERS
   * ---------------------------------------------------------------------- */
  const ghTier = getEffectiveFactionTier(player, 'Gene Hunters', state);
  const ghHasGrantedHusk = hasFactionAccess(player, 'Gene Hunters', 0, 'GENE_GR_HAND_TO_HUSK', state);
  const ghHasGrantedAbsorb = hasFactionAccess(player, 'Gene Hunters', 0, 'GENE_GR_ABSORB_BOARD', state);
  const ghHasGrantedMove = hasFactionAccess(player, 'Gene Hunters', 3, 'GENE_L3_MOVE_ANY', state);
  if (ghTier !== null || ghHasGrantedHusk || ghHasGrantedAbsorb || ghHasGrantedMove) {
    const isGrWindow = canUseNowBase && (phase === 'G' || phase === 'R');
    entries.push({
      id: 'gh-hybrid',
      faction: 'Gene Hunters',
      minLoyalty: 0,
      timing: 'Passive',
      title: 'Hybrid Any-Row Placement',
      description: 'HySpell & HyBuilding cards may be placed in Front or Back slots.',
      category: 'PASSIVE',
      status: 'ACTIVE',
      statusLabel: 'Active',
    });

    const ghL1Repeatable = hasFactionAccess(player, 'Gene Hunters', 1, undefined, state);
    const huskUsedCount = player.optUsed['GENE_GR_HAND_TO_HUSK'] ?? 0;
    const huskUsed = !ghL1Repeatable && huskUsedCount >= 1;
    const hasHuskHand = player.hand.some(
      (c) => !c.isMpCard && c.faceState !== 'VOID' && c.faceState !== 'HUSK'
    );
    const hasOpenSlot = [...player.frontSlots, ...player.backSlots].some((s) => s === null);
    const huskReady = ghHasGrantedHusk && isGrWindow && !huskUsed && hasHuskHand;
    entries.push({
      id: 'gh-gr-husk',
      faction: 'Gene Hunters',
      minLoyalty: 0,
      timing: 'G/R (Use)',
      title: 'Create 1 Husk in Hand',
      description: 'During Group or Regroup, flip a card in your hand into a 0/1 Husk (remains in hand until played). [L1] Repeatable.',
      category: 'ACTIVATABLE',
      status: !ghHasGrantedHusk ? 'LOCKED' : huskUsed ? 'USED' : huskReady ? 'READY' : 'INACTIVE',
      statusLabel: !ghHasGrantedHusk
        ? 'Locked'
        : huskUsed
          ? 'Used'
          : huskReady
            ? 'Ready'
            : inactiveTimingReason(!hasHuskHand ? 'Need hand card' : 'G/R only'),
      actionRuleId: ghHasGrantedHusk ? 'GENE_GR_HAND_TO_HUSK' : undefined,
      actionLabel: 'Create Husk',
    });

    let boardCount = 0;
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const bp = state.players[pid];
      bp.frontSlots.forEach((s, idx) => {
        if (
          s !== null &&
          s.controller === player.id &&
          !isBoardCardInactive(s) &&
          !isSlotLocked(state, pid, 'front', idx)
        ) {
          boardCount += 1;
        }
      });
      bp.backSlots.forEach((s, idx) => {
        if (
          s !== null &&
          s.controller === player.id &&
          !isBoardCardInactive(s) &&
          !isSlotLocked(state, pid, 'back', idx)
        ) {
          boardCount += 1;
        }
      });
    }
    const absorbUsedCount = player.optUsed['GENE_GR_ABSORB_BOARD'] ?? 0;
    const absorbUsed = !ghL1Repeatable && absorbUsedCount >= 1;
    const absorbReady = ghHasGrantedAbsorb && isGrWindow && !absorbUsed && boardCount >= 2;
    entries.push({
      id: 'gh-gr-absorb',
      faction: 'Gene Hunters',
      minLoyalty: 0,
      timing: 'G/R (Use)',
      title: 'Absorb Own Card onto Ally',
      description: 'During Group or Regroup, Absorb a controlled board card under another ally. [L1] Repeatable.',
      category: 'ACTIVATABLE',
      status: !ghHasGrantedAbsorb ? 'LOCKED' : absorbUsed ? 'USED' : absorbReady ? 'READY' : 'INACTIVE',
      statusLabel: !ghHasGrantedAbsorb
        ? 'Locked'
        : absorbUsed
          ? 'Used'
          : absorbReady
            ? 'Ready'
            : inactiveTimingReason('G/R (2+ cards)'),
      actionRuleId: ghHasGrantedAbsorb ? 'GENE_GR_ABSORB_BOARD' : undefined,
      actionLabel: 'Absorb Ally',
    });

    const hasMovableAny = [...player.frontSlots, ...player.backSlots].some(
      (b) =>
        b !== null &&
        !isBoardCardInactive(b) &&
        b.card.region === 'Any' &&
        !isSlotLocked(state, playerId, b.row, b.slotIndex) &&
        (player.optUsed[`GENE_L3_MOVE:${b.instanceId}`] ?? 0) < 1
    );
    const moveReady = ghHasGrantedMove && isGrWindow && hasMovableAny && hasOpenSlot;
    entries.push({
      id: 'gh-l3-move',
      faction: 'Gene Hunters',
      minLoyalty: 3,
      timing: 'L3 G/R (Use)',
      title: 'Move Any Card',
      description: 'During Group or Regroup, relocate a controlled "Any"-region board card to an open slot (OPT per card).',
      category: 'ACTIVATABLE',
      status: !ghHasGrantedMove ? 'LOCKED' : moveReady ? 'READY' : 'INACTIVE',
      statusLabel: !ghHasGrantedMove
        ? 'Locked (L3)'
        : moveReady
          ? 'Ready'
          : inactiveTimingReason(!hasMovableAny ? 'Need Any card' : 'G/R only'),
      actionRuleId: ghHasGrantedMove ? 'GENE_L3_MOVE_ANY' : undefined,
      actionLabel: 'Move Card',
    });
  }

  /* ------------------------------------------------------------------------
   * ZAL
   * ---------------------------------------------------------------------- */
  if (player.usesZal) {
    const hasL4 = Object.values(loyalty).some((v) => v >= 4);
    entries.push({
      id: 'zl-tax',
      faction: 'Zal',
      minLoyalty: 0,
      timing: 'Passive',
      title: `Zal Tax (T = ${loyaltyInfo.zalTax})`,
      description: `Zal costs scale with your ${loyaltyInfo.zalTax} declared faction(s).${hasL4 ? ' L4 penalty: -1 opening draw.' : ''}`,
      category: 'PASSIVE',
      status: 'ACTIVE',
      statusLabel: `T = ${loyaltyInfo.zalTax}`,
    });
  }

  return entries;
}
