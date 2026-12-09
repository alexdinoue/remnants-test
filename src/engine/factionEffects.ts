import {
  getEffectiveFactionTier,
  getEffectiveLoyaltyAllocation,
  hasFactionAccess,
} from './factionAccess';
import {
  getBoardTopology,
  getEndPhaseHandLimit,
  getHandMpCardsCount,
  getReanimatorHandPlayLimit,
  parseKingdomLevelCost,
  validateLoyalty,
} from './factions';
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
  const phase = state.phase;
  const canUseNowBase = isMatchActive && isMyTurn && !isReplyOpen && !hasPrompt;

  const inactiveTimingReason = (requiredPhaseText: string): string => {
    if (!isMatchActive) return state.stage === 'GAME_OVER' ? 'Match over' : 'Setup';
    if (hasPrompt) return 'Resolve prompt';
    if (isReplyOpen) return 'Reply open';
    if (!isMyTurn) return 'Opp turn';
    return requiredPhaseText;
  };

  const entries: FactionEffectEntry[] = [];

  /* ------------------------------------------------------------------------
   * KINGDOM
   * ---------------------------------------------------------------------- */
  const kgTier = getEffectiveFactionTier(player, 'Kingdom');
  const kgHasGrantedS = hasFactionAccess(player, 'Kingdom', 2, 'KINGDOM_S_LEVEL_UP');
  if (kgTier !== null || kgHasGrantedS) {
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
    const sLevelUnlocked = hasFactionAccess(player, 'Kingdom', 2, 'KINGDOM_S_LEVEL_UP');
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
  const srTier = getEffectiveFactionTier(player, 'Sorcerers');
  const srHasGranted3Mp = hasFactionAccess(player, 'Sorcerers', 1, 'SORCERERS_GR_DISCARD_3MP_DRAW_1');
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
    const draw3MpUnlocked = hasFactionAccess(player, 'Sorcerers', 1, 'SORCERERS_GR_DISCARD_3MP_DRAW_1');
    const draw3MpRepeatable = srLv >= 3;
    const draw3MpSpent = !draw3MpRepeatable && draw3MpUsed;
    const availHandPoolMp = handMpCount + player.resources.sorcererMp;
    const draw3MpReady =
      draw3MpUnlocked && isGrWindow && !draw3MpSpent && availHandPoolMp >= 3 && player.deck.length > 0;
    entries.push({
      id: 'sr-gr-3mp-draw',
      faction: 'Sorcerers',
      minLoyalty: 1,
      timing: draw3MpRepeatable ? 'L3 G/R (Use)' : 'L1 G/R (Use)',
      title: '3 Hand MP → Draw 1',
      description: 'Discard 3 Hand MP cards to draw 1 card.',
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
  const mcTier = getEffectiveFactionTier(player, 'Machines');
  const mcHasGrantedS = hasFactionAccess(player, 'Machines', 0, 'MACHINES_S_GENERATE');
  if (mcTier !== null || mcHasGrantedS) {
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
    const genReady = canUseNowBase && phase === 'S' && !genUsed;
    entries.push({
      id: 'mc-s-use',
      faction: 'Machines',
      minLoyalty: 0,
      timing: 'S (Use)',
      title: '+1 Material & +4 Power',
      description: 'Create 1 permanent Material and 4 Power during Start phase (unstored Power clears next Start).',
      category: 'ACTIVATABLE',
      status: genUsed ? 'USED' : genReady ? 'READY' : 'INACTIVE',
      statusLabel: genUsed ? 'Used (1/1)' : genReady ? 'Ready' : inactiveTimingReason('Start (S) only'),
      usageText: genUsed ? '1/1 OPT' : '0/1 OPT',
      actionRuleId: 'MACHINES_S_GENERATE',
      actionLabel: '+1M / +4P',
    });

    const mcDrawRan = isMatchActive && isMyTurn && ['D', 'G', 'C', 'R', 'E'].includes(phase);
    entries.push({
      id: 'mc-l3-d-draw',
      faction: 'Machines',
      minLoyalty: 3,
      timing: 'L3 D/E (Auto)',
      title: '+1 Draw & Hand Limit 5',
      description: `Draw 1 extra card in Draw phase; End phase hand limit reduced to ${getEndPhaseHandLimit(player)}.`,
      category: 'AUTO',
      status: mcLv < 3 ? 'LOCKED' : mcDrawRan ? 'USED' : 'ACTIVE',
      statusLabel: mcLv < 3 ? 'Locked (L3)' : mcDrawRan ? 'Drew +1 (D)' : 'Limit 5 Active',
    });

    const reshuffleUsed = (player.optUsed['MACHINES_L4_RESHUFFLE_DRAW4'] ?? 0) >= 1;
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
  }

  /* ------------------------------------------------------------------------
   * ARENA
   * ---------------------------------------------------------------------- */
  const arTier = getEffectiveFactionTier(player, 'Arena');
  if (arTier !== null) {
    const arLv = arTier;
    const arenaFrontCount = player.frontSlots.filter((s) => s?.card.faction === 'Arena').length;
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

    const dUses =
      (player.optUsed['ARENA_D_SIDELINE'] ?? 0) + (player.optUsed['ARENA_D_HEADLINE'] ?? 0);
    const isDrawWindow = canUseNowBase && phase === 'D';
    const canSidelineD =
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
      status: dUses >= 1 ? 'USED' : canSidelineD ? 'READY' : 'INACTIVE',
      statusLabel: dUses >= 1 ? 'Used (1/1)' : canSidelineD ? 'Ready' : inactiveTimingReason('Draw (D) only'),
      usageText: `${dUses}/1 OPT`,
      actionRuleId: 'ARENA_D_SIDELINE',
      actionLabel: 'Sideline 1',
    });

    const canHeadlineD =
      arLv >= 2 && isDrawWindow && dUses < 1 && player.backSlots.some((s) => s !== null);
    entries.push({
      id: 'ar-d-headline',
      faction: 'Arena',
      minLoyalty: 2,
      timing: 'L2 D (Use)',
      title: 'Headline 1 (Unexhausted)',
      description: 'Headline 1 card from your Back to Front and unexhaust it (shared D OPT).',
      category: 'ACTIVATABLE',
      status: arLv < 2 ? 'LOCKED' : dUses >= 1 ? 'USED' : canHeadlineD ? 'READY' : 'INACTIVE',
      statusLabel:
        arLv < 2
          ? 'Locked (L2)'
          : dUses >= 1
            ? 'Used (1/1)'
            : canHeadlineD
              ? 'Ready'
              : inactiveTimingReason('Draw (D) only'),
      usageText: `${dUses}/1 OPT`,
      actionRuleId: arLv >= 2 ? 'ARENA_D_HEADLINE' : undefined,
      actionLabel: 'Headline 1',
    });

    const maxConv = arLv >= 2 ? 2 : 1;
    const usedConv =
      (player.optUsed['ARENA_GR_BOOS_TO_CHEER'] ?? 0) +
      (player.optUsed['ARENA_GR_CHEERS_TO_BOO'] ?? 0);
    const convExhausted = usedConv >= maxConv;
    const isGrWindow = canUseNowBase && (phase === 'G' || phase === 'R');

    const b2cReady = isGrWindow && !convExhausted && player.resources.arenaBoos >= 2;
    entries.push({
      id: 'ar-gr-b2c',
      faction: 'Arena',
      minLoyalty: 1,
      timing: arLv >= 2 ? 'L2 G/R (Use)' : 'G/R (Use)',
      title: '2 Boos → +1 Cheer',
      description: `Convert 2 Boos into 1 Cheer (shared ${maxConv}/turn conversion cap).`,
      category: 'ACTIVATABLE',
      status: convExhausted ? 'USED' : b2cReady ? 'READY' : 'INACTIVE',
      statusLabel: convExhausted
        ? `Used (${usedConv}/${maxConv})`
        : b2cReady
          ? 'Ready'
          : isGrWindow
            ? `Need 2B (have ${player.resources.arenaBoos}B)`
            : inactiveTimingReason('G/R only'),
      usageText: `${usedConv}/${maxConv} Uses`,
      actionRuleId: 'ARENA_GR_BOOS_TO_CHEER',
      actionLabel: '2B → +1C',
    });

    const c2bReady = isGrWindow && !convExhausted && player.resources.arenaCheers >= 2;
    entries.push({
      id: 'ar-gr-c2b',
      faction: 'Arena',
      minLoyalty: 1,
      timing: arLv >= 2 ? 'L2 G/R (Use)' : 'G/R (Use)',
      title: '2 Cheers → +1 Boo',
      description: `Convert 2 Cheers into 1 Boo (shared ${maxConv}/turn conversion cap).`,
      category: 'ACTIVATABLE',
      status: convExhausted ? 'USED' : c2bReady ? 'READY' : 'INACTIVE',
      statusLabel: convExhausted
        ? `Used (${usedConv}/${maxConv})`
        : c2bReady
          ? 'Ready'
          : isGrWindow
            ? `Need 2C (have ${player.resources.arenaCheers}C)`
            : inactiveTimingReason('G/R only'),
      usageText: `${usedConv}/${maxConv} Uses`,
      actionRuleId: 'ARENA_GR_CHEERS_TO_BOO',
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
  const raTier = getEffectiveFactionTier(player, 'Reanimators');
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

    entries.push({
      id: 'ra-l2-gs',
      faction: 'Reanimators',
      minLoyalty: 2,
      timing: 'L2 Turn 1 (Auto)',
      title: 'Turn 1 Start Discard 1',
      description: 'Automatically discard 1 card from hand at the start of your first turn.',
      category: 'AUTO',
      status: raLv < 2 ? 'LOCKED' : state.turnNumber > 1 || isMyTurn ? 'USED' : 'INACTIVE',
      statusLabel:
        raLv < 2 ? 'Locked (L2)' : state.turnNumber > 1 || isMyTurn ? 'Triggered (T1)' : 'Turn 1 Start',
    });
  }

  /* ------------------------------------------------------------------------
   * CHRONITES
   * ---------------------------------------------------------------------- */
  const cnTier = getEffectiveFactionTier(player, 'Chronites');
  if (cnTier !== null) {
    const cnLv = cnTier;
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
  }

  /* ------------------------------------------------------------------------
   * GENE HUNTERS
   * ---------------------------------------------------------------------- */
  const ghTier = getEffectiveFactionTier(player, 'Gene Hunters');
  if (ghTier !== null) {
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
