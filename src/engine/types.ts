export type FactionId =
  | 'Kingdom'
  | 'Sorcerers'
  | 'Machines'
  | 'Reanimators'
  | 'Arena'
  | 'Gene Hunters'
  | 'Chronites'
  | 'Zal';

export type NonZalFactionId = Exclude<FactionId, 'Zal'>;

export type ReleaseFormatId = 'wave1' | 'wave2' | 'wave3' | 'wave4' | 'wave5' | 'full';

export interface ReleaseFormatSpec {
  id: ReleaseFormatId;
  label: string;
  shortLabel: string;
  subtitle: string;
  storyChapterId: string;
  allowedFactions: readonly FactionId[];
}

export type CardLayout =
  | 'Text'
  | 'Textless'
  | 'Rules'
  | 'Back'
  | 'Back Stats'
  | 'Back Text'
  | 'Other';

export type CardRegion = 'Front' | 'Back' | 'Any' | 'Past' | 'Future' | 'None';

export type BoardRow = 'front' | 'back';

export type PlayerId = 'P1' | 'P2';

export type TurnPhase = 'S' | 'D' | 'G' | 'C' | 'R' | 'E';

export type MatchMode = 'MATCH' | 'SANDBOX';

export type MatchStage = 'PRE_GAME' | 'GS_SETUP' | 'MULLIGAN' | 'GS_USE' | 'ACTIVE' | 'GAME_OVER';

export type FactionRuleActionId =
  | 'KINGDOM_S_LEVEL_UP'
  | 'KINGDOM_E_DISCARD_LEVEL'
  | 'MACHINES_S_GENERATE'
  | 'MACHINES_D_RECYCLE'
  | 'MACHINES_G_EXHAUST_FOR_POWER'
  | 'MACHINES_R_DISCHARGE_SPELL'
  | 'MACHINES_E_DISCARD_DRONE'
  | 'ARENA_L1_GS_SIDELINE'
  | 'ARENA_D_SIDELINE'
  | 'ARENA_D_HEADLINE'
  | 'ARENA_GR_BOOS_TO_CHEER'
  | 'ARENA_GR_CHEERS_TO_BOO'
  | 'SORCERERS_GR_HAND_TO_MP'
  | 'SORCERERS_GR_FIELD_TO_MP'
  | 'SORCERERS_GR_ATTACH_MP'
  | 'SORCERERS_GR_DISCARD_3MP_DRAW_1'
  | 'CHRONITES_C_PAST_ATTACK'
  | 'CHRONITES_L4_GS_SET_ASIDE'
  | 'GENE_GR_HAND_TO_HUSK'
  | 'GENE_GR_ABSORB_BOARD'
  | 'GENE_L3_MOVE_ANY';

export type PayTargetFilter = 'ANY' | 'MINION' | 'BUILDING' | 'SPELL' | 'MINION_OR_BUILDING';

export interface PayDiscount {
  amount: number;
  filter: PayTargetFilter;
  sourceName: string;
  sourceInstanceId?: string;
  abilityId?: string;
  destroySourceOnPay?: boolean;
  lockedIn?: boolean;
}

export interface CardDefinition {
  num: string;
  id: string;
  linkedCardId: string | null;
  layout: CardLayout;
  name: string;
  faction: FactionId;
  region: CardRegion;
  type: string;
  loyaltyLevel: number | null;
  cost: string;
  atk: number | null;
  hp: number | null;
  spd: number | null;
  dur: number | null;
  effects: string;
  source: 'seed' | 'imported';
  /** Runtime flag: true when this physical card has been flipped facedown into a Sorcerers MP card */
  isMpCard?: boolean;
  /** Original deck owner (Player who started the game with this physical card; GA #7) */
  originalOwner?: PlayerId;
  /** Optional runtime face state for flipped/transformed cards (MP, Husk, Void, Crowd Member, Drone) */
  faceState?: 'NORMAL' | 'MP' | 'HUSK' | 'VOID' | 'CROWD_MEMBER' | 'DRONE';
  /** Original printed card preserved across face replacements (Drone, Husk, Crowd Member, Void Card, overlays) */
  originalFace?: CardDefinition;
  /** Reanimators Living status (triggers free draw when Buried on own turn) */
  hasLiving?: boolean;
  /** Machines: tracks whether the card was destroyed before entering discard */
  destroyedBeforeDiscard?: boolean;
  /** Zal: treats card as L0 for all factions while true */
  l0Override?: boolean;
  /** Permanently treats this physical card as belonging to all non-Zal factions across all zones for the rest of the game */
  allFactionsL0Permanent?: boolean;
  /** Tracks whether this card is currently revealed in hand */
  revealedInHand?: boolean;
  /** Temporary average-cost delta on this physical card in hand until specified player's next Start phase */
  tempAvgCostDeltaUntilStartOf?: { delta: number; expiresOnStartOf: PlayerId } | null;
  /** Permanent game-long stat bonuses applied directly to this physical card (e.g. Give Prize) */
  permAtkBonus?: number;
  permHpBonus?: number;
}

export type LoyaltyAllocation = Record<NonZalFactionId, number>;

export interface DeckList {
  id: string;
  name: string;
  description?: string;
  loyalty: LoyaltyAllocation;
  leadingOrder: NonZalFactionId[];
  usesZal: boolean;
  cardIds: string[];
}

export interface DeckValidationResult {
  valid: boolean;
  cardCount: number;
  targetSize: number;
  errors: string[];
  warnings: string[];
  voidCardIds: string[];
  copyCounts: Record<string, number>;
}

export interface PlayerResources {
  kingdomLv: number;
  sorcererMp: number;
  machineMaterial: number;
  machinePower: number;
  arenaCheers: number;
  arenaBoos: number;
  chroniteCn: number;
}

export interface AbsorbedCardEntry {
  card: CardDefinition;
  faceDownHusk: boolean;
  allEffectsAsGene?: boolean;
  originalOwner: PlayerId;
  attachedAtSeq: number;
}

export interface BoardCardInstance {
  instanceId: string;
  card: CardDefinition;
  /** True physical owner (player who started the game with this card in their deck; GA #7) */
  owner: PlayerId;
  /** Current controller (player whose board currently holds this card; GA #14) */
  controller: PlayerId;
  row: BoardRow;
  slotIndex: number;
  currentAtk: number | null;
  currentHp: number | null;
  maxHp: number | null;
  currentDur: number | null;
  exhausted: boolean;
  flippedFromId: string | null;
  /** Chronites: stats of the previous face when Aged or Reverted */
  flippedFromStats?: {
    reason: 'AGE' | 'REVERT';
    atk: number | null;
    hp: number | null;
    spd: number | null;
    dur: number | null;
  } | null;
  /** Temporary ATK override (reverted at specified phase or end of turn) */
  tempAtkRestore: { prevAtk: number | null; untilPhase: TurnPhase | 'END_OF_TURN' } | null;
  /** Temporary ATK delta reverted at End of Turn (e.g. Inhibitor / Puppeted Golem) */
  tempAtkDeltaUntilEot: number;
  /** Temporary ATK delta reverted when exiting Combat phase (e.g. Enforcer) */
  tempAtkDeltaUntilCombatEnd: number;
  /** Temporary stat override restored at the start of the specified player's next Start phase */
  tempStatsUntilStartOf?: {
    expiresOnStartOf: PlayerId;
    prevAtk: number | null;
    prevHp: number | null;
    prevMaxHp: number | null;
    prevDur: number | null;
  } | null;
  /** Kingdom Shelter: instanceIds of own minions currently sheltered by this building */
  shelteredIds: string[];
  /** Sorcerers real MP cards attached underneath this board card */
  attachedMp: CardDefinition[];
  /** Gene Hunters: absorbed cards attached underneath this board card */
  absorbedCards: AbsorbedCardEntry[];
  /** Machines Merger: absorbed/merged card definitions whose text/type/stats are inherited */
  mergedCards: CardDefinition[];
  /** Machines Oblivion Virus: active board cards attached to this host card */
  attachedActiveCards: BoardCardInstance[];
  /** Zal Mirror: copied field card whose effects this instance inherits until next Start */
  copiedEffectCard?: CardDefinition | null;
  /** True when this card's effects are disabled until it leaves the field */
  effectsDisabled?: boolean;
  /** Linked board card instance (Barrier protection target / Repair target) */
  linkedTargetInstanceId: string | null;
  /** Linked player target (Barrier protecting a player) */
  linkedTargetPlayerId: PlayerId | null;
  /** InstanceIds locked from unexhausting while this card stays active (Mudslide) */
  lockedExhaustedIds: string[];
  /** Prevent unexhausting until the start of the specified player's next Start phase (Numb Hand) */
  lockedUntilStartOfPlayer: PlayerId | null;
  /** Prevent unexhausting until the start of the specified player's next End phase (Emergency Protocol) */
  lockedUntilEndOfPlayer?: PlayerId | null;
  /** InstanceIds of board cards marking this card (Numb Field mark) */
  markedByInstanceIds: string[];
  /** Original printed card when this instance is currently mimicking another card (Mimic) */
  mimicOriginalCard: CardDefinition | null;
  /** Cards banished underneath this card (Enshroud) */
  banishedUnder: Array<{
    card: CardDefinition;
    originalOwner: PlayerId;
    originalRow: BoardRow;
    originalSlotIndex: number;
    originalZone?: 'field' | 'discard';
    returnAtNextEnd: boolean;
  }>;
  /** Per-turn flag for once-per-turn auto empty-MP refill (Starved Wraith) */
  autoRefilledEmptyMpThisTurn: boolean;
  /** Per-turn OPT flag for damage-prevention prompt (Puppeted Golem) */
  damagePreventOptUsedThisTurn: boolean;
  /** Prevent-next-damage charges (Enforcer) */
  preventDamageCharges: number;
  /** Destroy any card this battles then destroy self (Sapper C Use) */
  deathtouchUntilEot: boolean;
  /** Firestorm: whether played via (Hand) Pay 2 self-damage mode */
  firestormSelfFinalHit: boolean;
  /** Firestorm: count of cards destroyed by this card this turn */
  firestormDestroysThisTurn: number;
  /** Generic card-scoped numeric counters for extensible card scripts without bloating core types */
  customCounters: Record<string, number>;
  /** Generic card-scoped boolean flags for extensible card scripts without bloating core types */
  customFlags: Record<string, boolean>;
  /** Generic card-scoped string flags for extensible card scripts without bloating core types */
  customStringFlags?: Record<string, string>;
}

export interface GrantedFactionRule {
  ruleId: string;
  faction: NonZalFactionId;
  minTier: number;
  expiresOnStartOf?: PlayerId;
  expiresOnEndOf?: PlayerId;
}

export interface PlayerState {
  id: PlayerId;
  name: string;
  deckName: string;
  life: number;
  maxLife: number;
  loyalty: LoyaltyAllocation;
  /** Dynamic mid-game loyalty deltas applied on top of declared loyalty */
  loyaltyModifiers: Partial<LoyaltyAllocation>;
  /** Temporarily granted opponent/external faction rules (ignoring Loyalty restrictions) */
  grantedFactionRules: GrantedFactionRule[];
  leadingLoyaltyOrder: NonZalFactionId[];
  usesZal: boolean;
  deck: CardDefinition[];
  hand: CardDefinition[];
  frontSlots: Array<BoardCardInstance | null>;
  backSlots: Array<BoardCardInstance | null>;
  discard: CardDefinition[];
  oblivion: CardDefinition[];
  /** Inactive orphaned cards set aside without taking slots; moved to Discard at End phase Step 31 */
  orphans: CardDefinition[];
  /** Cards permanently removed from the game */
  removedFromGame: CardDefinition[];
  /** Chronites L4 GS set-aside cards usable as 1 CN each */
  chroniteSetAsideCards: CardDefinition[];
  /** Permanent slot capacity deltas (e.g. Expand / Collapse) */
  permanentFrontSlotDelta: number;
  permanentBackSlotDelta: number;
  resources: PlayerResources;
  playedMaxKingdomLvThisTurn: number;
  kingdomLeveledThisTurn: boolean;
  kingdomSkippedBattleAndDraw: boolean;
  /** Active Kingdom (Use)/(Exh) Pay discount waiting to be spent on next eligible card play */
  activePayDiscount: PayDiscount | null;
  /** Enshroud: prevent battle damage to this player until their next Start phase */
  preventBattleDamageUntilStart: boolean;
  reanimatorHandPlaysThisTurn: number;
  reanimatorHandPlayBonusThisTurn?: number | null;
  livingBuryDrawsThisTurn: number;
  pendingSpdModifier: number;
  pendingCostReduction: {
    amount: number;
    filter: 'CHRONITES' | 'NON_CHRONITES' | 'ANY';
    remainingTurns?: number;
  } | null;
  buildingCostReductionUntilStartOf?: {
    amount: number;
    requiresNoNonZalOnOwnField?: boolean;
    expiresOnStartOf: PlayerId;
  } | null;
  extraDiscardCostUntilStartOf: PlayerId | null;
  blockCostReductionUntilStartOf: PlayerId | null;
  cannotAttackUntilStartOf: PlayerId | null;
  cannotAttackTargetPlayerUntilStartOf?: {
    blockedTargetPlayer: PlayerId;
    expiresOnStartOf: PlayerId;
  } | null;
  replyLockedForChain: boolean;
  suppressedFactionTiers: Array<{
    faction: NonZalFactionId;
    tier: number;
    sourceInstanceId?: string;
    expiresOnStartOf?: PlayerId;
  }>;
  suppressAllLr0AndGrantedRules: boolean;
  allFactionsL0: boolean;
  forcedOpponentRuleActivation: {
    ruleId: FactionRuleActionId;
    controller: PlayerId;
    expiresOnStartOf?: PlayerId;
    expiresOnEndOf?: PlayerId;
  } | null;
  usedOncePerGameAbilityIds?: Record<string, boolean>;
  optUsed: Record<string, number>;
  /** Arena turn-scoped flags */
  gainedCheersThisTurn: boolean;
  sidelinedOrRemovedThisTurn: boolean;
  destroyedInBattleInstanceIdsThisTurn: string[];
  extraCombatPhasesQueued: number;
  gsStartChoiceDone: boolean;
  mulliganDone: boolean;
  gsReanimatorsDiscardDone?: boolean;
  /** Machines Store rule: true only during Store enter/leave/Power-creation transfer windows */
  machineStoreWindowOpen?: boolean;
}

/* ============================================================================
 * Step #2: Declarative Effect & Prompt Engine Types
 * ========================================================================== */

export type TargetFilter =
  | 'ANY_TARGET'
  | 'PLAYER_ONLY'
  | 'ANY_BOARD_CARD'
  | 'OTHER_BOARD_CARD'
  | 'OWN_BOARD_CARD'
  | 'OWN_OTHER_BOARD_CARD'
  | 'OWN_FRONT_CARD'
  | 'OWN_OTHER_FRONT_CARD'
  | 'OWN_BACK_CARD'
  | 'OPPONENT_BOARD_CARD'
  | 'OPPONENT_BACK_CARD'
  | 'ANY_FRONT_CARD'
  | 'ANY_BACK_CARD'
  | 'ANY_FRONT_WITH_HP'
  | 'ANY_MINION'
  | 'UNEXHAUSTED_MINION'
  | 'FRONT_MINION'
  | 'ENEMY_FRONT_CARD'
  | 'ENEMY_MINION_OR_BUILDING'
  | 'OTHER_MINION'
  | 'OWN_MINION'
  | 'OWN_OTHER_MINION'
  | 'ANY_SPELL'
  | 'OTHER_SPELL'
  | 'ANY_BUILDING'
  | 'OWN_BUILDING'
  | 'STACK_CARD_PLAY'
  | 'STACK_SPELL_PLAY';

export type EffectOp =
  | { op: 'UNEXHAUST_SELF' }
  | {
      op: 'EXHAUST_TARGET';
      filter: TargetFilter;
      maxHp?: number;
      minTargets?: number;
      maxTargets?: number;
      lockWhileActive?: boolean;
      lockUntilActorNextStart?: boolean;
      markBySource?: boolean;
    }
  | { op: 'UNEXHAUST_TARGET'; filter: TargetFilter }
  | {
      op: 'DEAL_DAMAGE';
      amount: number;
      filter: TargetFilter;
      minTargets?: number;
      maxTargets?: number;
      optionalChainGroup?: string;
      excludePreviouslyTargeted?: boolean;
    }
  | { op: 'GAIN_SELF_HP'; amount: number }
  | {
      op: 'HEAL_TARGET_FULL';
      filter: TargetFilter;
      amount?: number;
      linkForReplayOnDestroy?: boolean;
      chooser?: 'actor' | 'opponent';
    }
  | { op: 'GAIN_TARGET_HP'; amount: number; filter: TargetFilter }
  | { op: 'GAIN_PLAYER_HP'; amount: number; target: 'actor' | 'opponent' }
  | { op: 'MODIFY_DUR'; delta: number; filter: TargetFilter }
  | { op: 'ADD_DUR_TO_NAMED_CARD'; cardId: string; delta: number }
  | { op: 'SET_SELF_ATK_TEMP'; value: number; untilPhase: TurnPhase | 'END_OF_TURN' }
  | {
      op: 'MODIFY_TARGET_ATK';
      delta: number;
      filter: TargetFilter;
      minTargets?: number;
      maxTargets?: number;
      untilEot?: boolean;
      untilCombatEnd?: boolean;
    }
  | { op: 'DRAW_CARDS'; count: number; target: 'actor' | 'opponent'; ifSelfHpAtLeast?: number }
  | { op: 'ADJUST_RESOURCE'; key: keyof PlayerResources; delta: number }
  | {
      op: 'DESTROY_TARGET';
      filter: TargetFilter;
      maxHp?: number;
      minTargets?: number;
      maxTargets?: number;
      optionalChainGroup?: string;
      excludePreviouslyTargeted?: boolean;
    }
  | { op: 'OBLITERATE_TARGET'; filter: TargetFilter; dealControllerHpDamage?: boolean }
  | { op: 'CANCEL_STACK_PLAY'; spellsOnly?: boolean }
  | { op: 'SEARCH_DECK_TO_HAND'; typeKeyword: string }
  | { op: 'RETURN_BOTTOM_DISCARD_TO_HAND' }
  | { op: 'GRANT_PAY'; amount: number; filter: PayTargetFilter; destroySelfAfter?: boolean }
  | { op: 'SHELTER_TARGETS'; maxTargets: number }
  | { op: 'LINK_PROTECT_TARGET'; filter: TargetFilter }
  | { op: 'GRANT_DEATHTOUCH_EOT' }
  | { op: 'GRANT_PREVENT_DAMAGE_CHARGE'; count: number }
  | { op: 'CHARGER_PLAY_ATTACK'; bonusDamage: number }
  | { op: 'FIRESTORM_BARRAGE' }
  | { op: 'PLAY_FIRESTORM_DISCOUNTED' }
  | { op: 'DRAIN_EXACT'; amount: number; thenOps: EffectOp[] }
  | {
      op: 'DRAIN_UP_TO';
      maxDrain: number;
      mode: 'SIPHON_DAMAGE_AND_RECOVER_MP' | 'REGENERATE_HEAL_PLUS_ONE';
    }
  | { op: 'RECOVER_MP_FROM_DISCARD'; count: number }
  | { op: 'CREATE_MP_FROM_DECK_TOP'; count: number }
  | { op: 'REVERT_HAND_MP' }
  | { op: 'RECOVER_DISCARD_REVERT_TO_HAND' }
  | { op: 'ATTACH_OPPONENT_DISCARD_AS_MP'; count: number }
  | { op: 'OBLITERATE_ANY_DISCARD_CARD' }
  | { op: 'RETURN_OBLIVION_TO_DECK_TOP' }
  | { op: 'RETURN_OBLIVION_TO_HAND' }
  | { op: 'RETURN_DISCARD_TO_DECK_BOTTOM' }
  | { op: 'MILL_TO_OBLIVION'; count: number; targetPlayer?: 'actor' | 'opponent' | 'choose' }
  | { op: 'OBLITERATE_HAND_CARD'; targetPlayer: 'actor' | 'opponent' | 'choose' }
  | { op: 'OBLITERATE_SELF_AND_DRAW'; count: number }
  | { op: 'REPLAY_OWN_BOARD_CARD'; skipPlayTrigger?: boolean }
  | { op: 'REPLAY_TARGET_BOARD_CARD'; filter: TargetFilter; skipPlayTrigger?: boolean }
  | { op: 'PREVENT_BATTLE_DAMAGE_UNTIL_START' }
  | { op: 'MERCENARY_SURVIVE' }
  | { op: 'MERCENARY_DIE'; destroyer: PlayerId | 'SYSTEM'; reason: string; obliterate?: boolean }
  | { op: 'CONVERT_SELF_TO_MP' }
  | { op: 'ATTACH_OWN_BOARD_CARDS_TO_SELF'; minTargets?: number; maxTargets: number }
  | { op: 'MIMIC_CHOOSE_FRONT_CARD' }
  | { op: 'LOCKDOWN_MARK_SLOT' }
  | { op: 'RECKLESS_CASTER_OBLITERATE' }
  | { op: 'STEAL_HAND_CARD_AS_MP' }
  | { op: 'VOID_ANCHOR_AURA'; targetScope: 'ALL' | 'ONE_PLAYER' }
  | { op: 'BANISH_UNDER_SELF_UNTIL_END' }
  | { op: 'CONJURE_OBL_SKIP_TO_REGROUP_REPLAY'; oblivionIndex: number }
  | { op: 'OVERLOAD_OBL_RETURN_TO_HAND'; oblivionIndex: number }
  | {
      op: 'DECONSTRUCTOR_BOOST_BUILDING_DMG';
      targetInstanceId: string;
      baseAmount: number;
      bonusAmount: number;
      drainCost: number;
      sourceLabel: string;
      actor: PlayerId;
      isBattleDamage?: boolean;
      isFrontSource?: boolean;
    }
  | {
      op: 'PUPPETED_GOLEM_PREVENT';
      amount: number;
      sourceLabel: string;
      actor: PlayerId;
    }
  | {
      op: 'PUPPETED_GOLEM_TAKE';
      amount: number;
      sourceLabel: string;
      actor: PlayerId;
      isBattleDamage?: boolean;
      isFrontSource?: boolean;
      isSpellDamage?: boolean;
      sourceInstanceId?: string;
    }
  | {
      op: 'IMMORTAL_CONSTRUCT_RETALIATE_AND_DRAIN';
      amount: number;
      sourceLabel: string;
      actor: PlayerId;
      isBattleDamage?: boolean;
    }
  | {
      op: 'MANA_LEECH_ATTACH_STOLEN';
      stolenCards: CardDefinition[];
      fromPlayer: PlayerId;
    }
  | {
      op: 'NOBLE_REDIRECT_EFFECT';
      nobleInstanceId: string;
      activeOp: EffectOp;
      remainingOps: EffectOp[];
      originalContext: EffectContext;
    }
  | {
      op: 'NOBLE_ACCEPT_EFFECT';
      nobleInstanceId: string;
      activeOp: EffectOp;
      remainingOps: EffectOp[];
      originalContext: EffectContext;
    }
  | {
      op: 'NOBLE_REDIRECT_ATTACK';
      nobleInstanceId: string;
      attackerInstanceId: string;
      attackerOwner: PlayerId;
    }
  | {
      op: 'NOBLE_ACCEPT_ATTACK';
      nobleInstanceId: string;
      attackerInstanceId: string;
      attackerOwner: PlayerId;
    }
  | {
      op: 'NUMB_KEEP_EXHAUSTED';
      numbInstanceId: string;
      targetInstanceId: string;
    }
  | {
      op: 'NUMB_ALLOW_UNEXHAUST';
      targetInstanceId: string;
    }
  | {
      op: 'UNIQUE_DESTROY_EXISTING';
      existingInstanceId: string;
      existingInstanceIds?: string[];
      stackItem: PlayCardStackItem;
    }
  | {
      op: 'UNIQUE_DESTROY_NEW';
      stackItem: PlayCardStackItem;
    }
  | {
      op: 'UNIQUE_RESOLVE_DIRECT';
      mode: 'DESTROY_EXISTING' | 'DESTROY_NEW';
      existingInstanceId: string;
      existingInstanceIds?: string[];
      placementKind: 'HERALD' | 'CHRONITE_FLIP' | 'HEADLINE' | 'REANIMATE' | 'FREE_PLAY';
      owner: PlayerId;
      trueOwner: PlayerId;
      actor: PlayerId;
      card: CardDefinition;
      destRow: BoardRow;
      exhausted: boolean;
      wasExhausted?: boolean;
      free?: boolean;
      attachedMp?: CardDefinition[];
      absorbedOnPlay?: AbsorbedCardEntry[];
      absorbSourceInstanceIds?: string[];
      costNote?: string;
      setAtk?: number;
      setHp?: number;
      effectsDisabled?: boolean;
      skipPlayEffects?: boolean;
      customFlags?: Record<string, boolean>;
      customCounters?: Record<string, number>;
      flippedFromId?: string | null;
      flippedFromStats?: BoardCardInstance['flippedFromStats'];
      flipDirection?: 'AGE' | 'REVERT';
      afterPlayOps?: EffectOp[];
      reason?: string;
    }
  | {
      op: 'CHOOSE_ONE';
      promptTitle: string;
      options: Array<{ label: string; ops: EffectOp[] }>;
    }
  | { op: 'GAIN_ARENA_RESOURCE'; kind: 'CHEER' | 'BOO'; amount: number }
  | {
      op: 'SIDELINE_TARGET';
      filter: TargetFilter;
      minTargets?: number;
      maxTargets?: number;
      unexhausted?: boolean;
    }
  | { op: 'SIDELINE_FROM_HAND'; count: number; unexhausted?: boolean; optional?: boolean }
  | { op: 'SIDELINE_ALL_OWN_FRONT'; excludeSelf?: boolean }
  | {
      op: 'HEADLINE_TARGET';
      filter: TargetFilter;
      free?: boolean;
      unexhausted?: boolean;
      minTargets?: number;
      thenAttack?: boolean;
    }
  | { op: 'ENCORE_CHANT_SEQUENCE' }
  | { op: 'ENCORE_CHANT_FINISH' }
  | { op: 'MANEATER_PLAY' }
  | { op: 'DESTROY_ALL_OWN_BOARD'; excludeSelf?: boolean }
  | { op: 'SEARCH_DECK_BY_NAME'; nameSubstring: string; playForFree?: boolean }
  | { op: 'MOVE_SELF_TO_BACK' }
  | { op: 'MODIFY_SELF_ATK_EOT'; delta: number }
  | { op: 'CONFIDENT_PLAY_CHECK' }
  | { op: 'CONFIDENT_OPPONENT_TARGET_ATTACK' }
  | { op: 'OPENING_IMMEDIATE_ATTACK' }
  | { op: 'SKIP_TO_REGROUP' }
  | { op: 'GRANT_PERMANENT_BUFF'; atk: number; hp: number; filter: TargetFilter }
  | { op: 'SUMMON_CLOWNS_FROM_DISCARD'; maxCount: number }
  | { op: 'HALFTIME_SHOW_MODAL'; firstChosenIndex?: number }
  | { op: 'EXHAUST_SELF_AND_LOCK_ATTACK_THIS_TURN' }
  | { op: 'PLAY_CROWD_MEMBERS_FROM_DISCARD'; count: number }
  | { op: 'GRANT_COMBAT_ATK_BUFF'; amount: number; filter: TargetFilter }
  | { op: 'RESOLVE_ZERO_DUR_ENTRY'; instanceId: string; targetPlayerId: PlayerId }
  | { op: 'GS_REANIMATORS_DISCARD_HAND' }
  | {
      op: 'DESTROY_UNPLACED_CANDIDATE';
      card: CardDefinition;
      owner: PlayerId;
      controller: PlayerId;
      row: BoardRow;
      reason: string;
      flippedFromId?: string | null;
      flippedFromStats?: BoardCardInstance['flippedFromStats'];
    }
  | {
      op: 'COMMIT_STACK_PLAY_ARENA_CHOICE';
      choice: 'CHEER' | 'BOO';
      stackItem: PlayCardStackItem;
      accumulated: PreselectedPlayCosts;
    }
  | {
      op: 'FACTION_CUSTOM';
      handlerId: string;
      label?: string;
      payload?: Record<string, unknown>;
    };

export type AbilityActivationType = 'USE' | 'EXH' | 'HAND' | 'OBL' | 'DIS';

export interface CardAbilityDefinition {
  abilityId: string;
  label: string;
  activationType: AbilityActivationType;
  allowedPhases: TurnPhase[];
  repliable?: boolean;
  opt?: boolean;
  /** For (Hand) abilities: what happens to the hand card on activation */
  handCost?:
    | 'DISCARD_SELF'
    | 'OBLITERATE_SELF'
    | 'OBLITERATE_SELF_AND_MILL_1'
    | 'OBLITERATE_SELF_AND_ANOTHER_HAND'
    | 'REVEAL_SELF'
    | 'NONE';
  /** Minimum attached MP needed on source card to activate (Sorcerers Drain) */
  minAttachedMp?: number;
  /** Optional card-specific pre-validation before paying hand/board ability costs (returns error message or null) */
  preValidate?: (args: {
    state: MatchState;
    playerId: PlayerId;
    card: CardDefinition;
    payDiscount: number;
    sourceInstanceId?: string;
  }) => string | null;
  ops: EffectOp[];
}

export interface DamageOptions {
  isSpellDamage?: boolean;
  isFrontSource?: boolean;
  isBackSource?: boolean;
  isBattleDamage?: boolean;
  /** Battle Order Step 5: apply damage and run Step 5 triggers without prematurely sending 0-HP cards to Discard before Step 6 */
  deferZeroHpDestroy?: boolean;
  bypassBarrier?: boolean;
  allowTemporaryArenaHp?: boolean;
  trackDestroySourceInstanceId?: string;
  sourceInstanceId?: string;
  sourceCard?: CardDefinition;
  bypassPuppetedPrompt?: boolean;
  bypassDeconstructorPrompt?: boolean;
}

export interface EngineOpsApi {
  otherPlayer: (player: PlayerId) => PlayerId;
  pushEvent: (
    state: MatchState,
    actor: PlayerId | 'SYSTEM',
    kind: EngineEvent['kind'],
    message: string,
    meta?: { sourceInstanceId?: string; targetInstanceIds?: string[] }
  ) => MatchState;
  findBoardInstance: (
    state: MatchState,
    instanceId: string
  ) => { playerId: PlayerId; row: BoardRow; slotIndex: number; instance: BoardCardInstance } | null;
  updateBoardInstance: (
    state: MatchState,
    instanceId: string,
    updater: (inst: BoardCardInstance) => BoardCardInstance
  ) => MatchState;
  makeBoardInstance: (
    instanceId: string,
    card: CardDefinition,
    owner: PlayerId,
    row: BoardRow,
    slotIndex: number,
    exhausted: boolean,
    extras?: Partial<BoardCardInstance>
  ) => BoardCardInstance;
  drawCards: (state: MatchState, playerId: PlayerId, count: number, reason?: string) => MatchState;
  sendCardToDiscard: (
    state: MatchState,
    owner: PlayerId,
    card: CardDefinition,
    options?: {
      forceMp?: boolean;
      forceRevert?: boolean;
      fromHand?: boolean;
      destinationOverride?: PlayerId;
      destroyedBeforeDiscard?: boolean;
    }
  ) => MatchState;
  drainAttachedMp: (
    state: MatchState,
    sourceInstanceId: string,
    count: number
  ) => { state: MatchState; drained: number };
  dealDamageToPlayer: (
    state: MatchState,
    targetPlayerId: PlayerId,
    amount: number,
    sourceLabel: string,
    actor: PlayerId,
    options?: { isBattleDamage?: boolean; bypassBarrier?: boolean }
  ) => { state: MatchState; dealt: number };
  dealDamageToBoardCard: (
    state: MatchState,
    targetInstanceId: string,
    amount: number,
    sourceLabel: string,
    actor: PlayerId,
    options?: DamageOptions
  ) => { state: MatchState; destroyed: boolean; dealt: number };
  destroyBoardCard: (
    state: MatchState,
    owner: PlayerId,
    row: BoardRow,
    slotIndex: number,
    destroyer: PlayerId | 'SYSTEM',
    reason: string,
    options?: {
      bypassSave?: boolean;
      destroyerInstanceId?: string;
      fromCardOrFactionEffect?: boolean;
      fromFactionRule?: boolean;
    }
  ) => MatchState;
  convertBoardCardToMp: (
    state: MatchState,
    owner: PlayerId,
    instanceId: string,
    options?: { fromEffect?: boolean; bypassLeaveReplacement?: boolean }
  ) => MatchState;
  gainArenaResource: (
    state: MatchState,
    playerId: PlayerId,
    kind: 'CHEER' | 'BOO',
    amount: number,
    reason?: string
  ) => MatchState;
  sidelineBoardCard: (
    state: MatchState,
    instanceId: string,
    options?: { unexhausted?: boolean; reason?: string; actor?: PlayerId }
  ) => MatchState;
  headlineBoardCard: (
    state: MatchState,
    instanceId: string,
    options?: {
      free?: boolean;
      unexhausted?: boolean;
      reason?: string;
      allowTempArenaOverCap?: boolean;
      cardCatalog?: Map<string, CardDefinition>;
    }
  ) => MatchState;
  sidelineFromHand: (
    state: MatchState,
    playerId: PlayerId,
    handIndex: number,
    options?: { unexhausted?: boolean; reason?: string }
  ) => MatchState;
  runEffectOps: (
    state: MatchState,
    ops: EffectOp[],
    context: EffectContext,
    cardCatalog?: Map<string, CardDefinition>
  ) => MatchState;
  promptZoneSelection: (
    state: MatchState,
    op: EffectOp,
    remainingOps: EffectOp[],
    context: EffectContext,
    candidates: PromptCandidate[],
    emptyMessage: string,
    options?: {
      player?: PlayerId;
      minTargets?: number;
      maxTargets?: number;
      title?: string;
      description?: string;
    }
  ) => { paused: true; state: MatchState } | { paused: false; state: MatchState };
  collectTargetCandidates: (
    state: MatchState,
    filter: TargetFilter,
    context: EffectContext,
    options?: {
      maxHp?: number;
      requireDurStat?: boolean;
      requireHpStat?: boolean;
      requireAtkStat?: boolean;
      isDamageEffect?: boolean;
      bypassProtection?: boolean;
    }
  ) => PromptCandidate[];
  obliterateBoardCard: (
    state: MatchState,
    owner: PlayerId,
    row: BoardRow,
    slotIndex: number,
    destroyer: PlayerId | 'SYSTEM',
    reason: string,
    options?: { bypassSave?: boolean; fromCardOrFactionEffect?: boolean }
  ) => MatchState;
  transferBoardCardControl: (
    state: MatchState,
    instanceId: string,
    newController: PlayerId,
    options?: { targetRow?: BoardRow; targetSlotIndex?: number; reason?: string }
  ) => { state: MatchState; transferred: boolean; reason?: string };
  stealCardToHand: (
    state: MatchState,
    fromPlayer: PlayerId,
    fromZone: 'hand' | 'discard' | 'oblivion',
    cardIndex: number,
    toPlayer: PlayerId,
    reason?: string
  ) => { state: MatchState; stolenCard: CardDefinition | null };
  orphanCardsForPlayer: (
    state: MatchState,
    owner: PlayerId,
    cards: CardDefinition[],
    options?: { forceMp?: boolean; reason?: string }
  ) => MatchState;
  enqueueAttackOnChain: (
    state: MatchState,
    attackerOwner: PlayerId,
    attackerInstanceId: string,
    targetPlayer: PlayerId,
    targetInstanceId: string | null
  ) => MatchState;
  replayBoardCardInstance: (
    state: MatchState,
    found: NonNullable<ReturnType<EngineOpsApi['findBoardInstance']>>,
    actor: PlayerId,
    sourceCardName: string,
    skipPlayTrigger: boolean,
    cardCatalog?: Map<string, CardDefinition>
  ) => MatchState;
  checkDeckEmptiedHooks: (state: MatchState, playerId: PlayerId) => MatchState;
}

/**
 * Self-contained card behavior hooks queried by the card-agnostic core engine.
 * Every card owns all of its passive rules, triggers, combat hooks, and cost hooks
 * alongside its declarative onPlay / phaseAuto / abilities definitions.
 */
export interface CardHooks {
  /** Override inactivity check (e.g. Immortal Construct inactive at 0 attached MP) */
  isInactive?: (inst: BoardCardInstance) => boolean;
  /** Override dynamic base ATK/HP before temporary modifiers (e.g. Immortal Construct = attachedMp + 1) */
  getBaseStats?: (inst: BoardCardInstance) => { atk: number | null; hp: number | null };
  /** Bonus ATK granted by this board card to an allied board card (e.g. Keep +2 to textless Front) */
  modifyAllyAtk?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    ally: BoardCardInstance;
    owner: PlayerId;
  }) => number;
  /** Passive Kingdom Pay discount granted while this card is on board (e.g. Noble, Wizard) */
  getPassivePayDiscount?: (args: {
    self: BoardCardInstance;
    targetCard: CardDefinition;
  }) => number;
  /** Bonus Pay added when this card is played from hand and already has a Pay discount (e.g. Mercenary) */
  getHandPayBonus?: (args: { card: CardDefinition; currentDiscount: number }) => number;
  /** Reserve MP pool provided by this board card (e.g. Mana Battery HP usable as MP) */
  getReserveMp?: (inst: BoardCardInstance) => number;
  /** Display label for each unit of reserve MP in cost-selection prompts */
  getReserveMpLabel?: (
    inst: BoardCardInstance,
    unitIndex: number,
    total: number
  ) => { label: string; sublabel: string };
  /** Spend reserve MP from this board card (e.g. Mana Battery subtracts HP and destroys self at 0) */
  spendReserveMp?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    amount: number;
    reason: string;
    api: EngineOpsApi;
  }) => { state: MatchState; spent: number };
  /** Whether this card is immune to spells / activatable effects (e.g. Tower) */
  isImmuneToEffects?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    context: EffectContext;
    isDamageEffect: boolean;
    isSpell: boolean;
    isActivatable: boolean;
    sourceContext: {
      sourceCard: CardDefinition;
      isSpell: boolean;
      isActivatable: boolean;
    };
  }) => boolean;
  /** If true, minions sheltered by this building are immune to spells (e.g. Tower) */
  protectsShelteredFromSpells?: boolean;
  /** If true, minions sheltered by this building cannot initiate battles (e.g. Tower) */
  shelteredCannotAttack?: boolean;
  /** If true, this Front card does not physically block attacks against Back/Player */
  doesNotBlockFront?: boolean;
  /** If true, this card cannot be attacked */
  cannotBeAttacked?: boolean;
  /** If true, this attacker may bypass opponent's Front row to attack target (e.g. Sapper vs Buildings) */
  canBypassFrontToAttack?: (args: { self: BoardCardInstance; target: BoardCardInstance }) => boolean;
  /** Whether this board card protects target (board card or player) from an incoming effect (e.g. Barrier) */
  protectsTargetFromEffect?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    targetOwner: PlayerId;
    targetInstanceId: string | null;
    context: EffectContext;
    isDamageEffect: boolean;
  }) => boolean;
  /** Whether this board card redirects incoming damage intended for target player or board card (e.g. Barrier) */
  redirectsDamageFor?: (args: {
    self: BoardCardInstance;
    targetPlayerId: PlayerId;
    targetInstanceId: string | null;
  }) => boolean;
  /** Flat reduction applied to incoming damage on this board card (e.g. Castle, Wizard, Charger) */
  getIncomingDamageReduction?: (args: {
    self: BoardCardInstance;
    options?: DamageOptions;
  }) => number;
  /** Flat reduction applied to incoming damage on allied board cards */
  getAllyIncomingDamageReduction?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    target: BoardCardInstance;
    options?: DamageOptions;
  }) => number;
  /** Fires on the damage-dealing card right before dealing damage to a board card (e.g. Deconstructor +3 vs building) */
  onBeforeDealDamageToBoard?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    target: BoardCardInstance;
    amount: number;
    sourceLabel: string;
    actor: PlayerId;
    options?: DamageOptions;
    api: EngineOpsApi;
  }) => { state: MatchState; intercepted: boolean; newAmount?: number };
  /** Fires on the damage-dealing card ONLY after actual damage > 0 has been dealt to a board card */
  onAfterDealDamageToBoard?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    target: BoardCardInstance;
    dealt: number;
    sourceLabel: string;
    actor: PlayerId;
    options?: DamageOptions;
    api: EngineOpsApi;
  }) => MatchState;
  /** Intercept incoming damage before normal HP subtraction (e.g. Immortal Construct, Puppeted Golem) */
  onIncomingDamage?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    amount: number;
    sourceLabel: string;
    actor: PlayerId;
    options?: DamageOptions;
    api: EngineOpsApi;
  }) => { state: MatchState; handled: boolean; destroyed: boolean; dealt: number };
  /** Fires immediately after damage reduces HP, before the <= 0 destruction check (e.g. Starved Wraith Ruling #10) */
  onAfterDamaged?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    hpAfter: number;
    api: EngineOpsApi;
  }) => { state: MatchState; hpAfter: number };
  /** Fires right before this board card is destroyed or obliterated; return preventDestroy: true to cancel */
  onBeforeDestroy?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    destroyer: PlayerId | 'SYSTEM';
    destroyerInstanceId?: string;
    reason: string;
    bypassSave?: boolean;
    isObliterate?: boolean;
    api: EngineOpsApi;
  }) => { state: MatchState; preventDestroy: boolean };
  /** Fires on a board card when its linked target is destroyed (e.g. Repair replays building) */
  onLinkedTargetDestroyed?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    destroyedInst: BoardCardInstance;
    row: BoardRow;
    slotIndex: number;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires after this board card is destroyed on the field (e.g. Assistant draws 1) */
  onDestroyed?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    destroyer: PlayerId | 'SYSTEM';
    destroyerInstanceId?: string;
    reason: string;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires on active board cards whenever any card on the field is destroyed */
  onAnyCardDestroyed?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    destroyedInst: BoardCardInstance;
    fieldOwner?: PlayerId;
    destroyer: PlayerId | 'SYSTEM';
    destroyerInstanceId?: string;
    reason: string;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires on active board cards whenever a card controlled by the same controller is destroyed */
  onControlledCardDestroyed?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    destroyedInst: BoardCardInstance;
    destroyer: PlayerId | 'SYSTEM';
    destroyerInstanceId?: string;
    reason: string;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires on active board cards whenever a card is discarded from hand */
  onCardDiscarded?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    discardedCard: CardDefinition;
    fromPlayer: PlayerId;
    fromZone: string;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires on active board cards owned by the destroyer whenever they destroy a board card */
  onOwnerDestroyedCard?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    destroyerInstanceId?: string;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires when this board card is turned into MP while on the field (e.g. Assistant draws 1) */
  onConvertedToMp?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires if this board card is about to become Inactive (e.g. Assistant may turn into MP first) */
  onBeforeBecomeInactive?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    api: EngineOpsApi;
  }) => MatchState | null;
  /** Fires when this board card has 0 attached MP (first time each turn, e.g. Starved Wraith) */
  onAttachedMpEmpty?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires strictly when this board card's attached MP transitions from > 0 down to 0 */
  onAttachedMpDepleted?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    api: EngineOpsApi;
  }) => MatchState;
  /** Optional stat normalizer invoked when `attachedMp` count changes while > 0 */
  syncInstanceForAttachedMp?: (inst: BoardCardInstance) => BoardCardInstance;
  /** Fires when this board card is targeted by an effect (e.g. Noble -1 LV redirect) */
  onTargetedByEffect?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    activeOp: EffectOp;
    remainingOps: EffectOp[];
    originalContext: EffectContext;
    hasOtherLegalTarget: boolean;
  }) => MatchState | null;
  /** Fires when this board card is targeted by an attack declaration (e.g. Noble -1 LV redirect) */
  onTargetedByAttack?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    attackerInstanceId: string;
    attackerOwner: PlayerId;
    hasOtherLegalTarget: boolean;
  }) => MatchState | null;
  /** Fires on a board card when a card it marked is about to unexhaust (e.g. Numb Drain 3) */
  onMarkedCardWouldUnexhaust?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    markedTarget: BoardCardInstance;
    api: EngineOpsApi;
  }) => MatchState | null;
  /** Fires on active board cards when their controller resolves a card play onto the field (e.g. Keep) */
  onOwnerPlayedCard?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    playedInst: BoardCardInstance;
    api: EngineOpsApi;
  }) => MatchState;
  /** Extra battle damage when this card attacks (e.g. Deconstructor +1, Sapper +4 vs Building) */
  getAttackDamageBonus?: (args: {
    self: BoardCardInstance;
    target: BoardCardInstance | null;
  }) => number;
  /** Fires when this card is attacked in battle (e.g. Castle/Stone Wall/Palisade retaliation, Inhibitor -1 ATK) */
  onDefendedBattle?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    defenderOwner: PlayerId;
    attacker: BoardCardInstance;
    attackerOwner: PlayerId;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires after battle damage exchanges for either attacker or defender (e.g. Mage deals 2 DMG) */
  onBattleComplete?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    selfOwner: PlayerId;
    opponent: BoardCardInstance;
    opponentOwner: PlayerId;
    isAttacker: boolean;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires right after an attack's Reply Opportunity closes and Step 3 checks pass, before Step 4/5 battle begins */
  onAfterAttackReply?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    attackItem: AttackStackItem;
    api: EngineOpsApi;
  }) => { state: MatchState; paused: boolean };
  /** Fires when this attacker deals > 0 battle damage to a board card (e.g. Mana Leech) */
  onBattleDamageDealt?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    attackerOwner: PlayerId;
    target: BoardCardInstance;
    targetOwner: PlayerId;
    dealt: number;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires when this attacker destroys its battle target (e.g. Starved Wraith) */
  onBattleDestroyedTarget?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    attackerOwner: PlayerId;
    target: BoardCardInstance;
    targetOwner: PlayerId;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires when this attacker attacks a minion/building and fails to destroy it (e.g. Whirling Golem) */
  onBattleFailedToDestroyTarget?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    attackerOwner: PlayerId;
    target: BoardCardInstance;
    targetOwner: PlayerId;
    api: EngineOpsApi;
  }) => MatchState;
  /** If true, tracks cards destroyed by this card's EffectOp pipeline (e.g. Firestorm) */
  tracksSourceDestroys?: boolean;
  /** Fires once an EffectOp pipeline finishes without pausing (e.g. Firestorm final barrage burn) */
  onEffectPipelineComplete?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    context: EffectContext;
    api: EngineOpsApi;
  }) => MatchState;
  /** Intercepts newly gained Cheers/Boos (e.g. Excite Crowd, Rile Crowd, Crowd-Fueled Fighter) */
  interceptArenaResourceGain?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    kind: 'CHEER' | 'BOO';
    amount: number;
    api: EngineOpsApi;
  }) => { state: MatchState; kind: 'CHEER' | 'BOO'; amount: number } | null;
  /** Fires on active board cards whenever any card is Headlined */
  onCardHeadlined?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    headlinedInstanceId: string;
    headlinedOwner: PlayerId;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires on active board cards whenever any card is Sidelined */
  onCardSidelined?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    sidelinedInstanceId: string;
    sidelinedCard: CardDefinition;
    sidelinedOwner: PlayerId;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires on active board cards when a card on owner's field is unexhausted */
  onCardUnexhausted?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    targetCard: CardDefinition;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires when this card itself becomes exhausted */
  onSelfExhausted?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    api: EngineOpsApi;
  }) => MatchState;
  /** If true, prevents ALL battles from starting while this card is active */
  blocksAllBattles?: boolean;
  /** If true, this attacker cannot attack players directly while defender has any card with HP */
  blocksDirectAttackWhileDefenderHasHpCards?: boolean;
  /** If true, this card is immune to destroy effects (e.g. Desperation Dinosaur) */
  immuneToDestroyEffects?: boolean;
  /** If true, this card is symmetrically immune to all card effects while active on the field (General & Faction Rules still apply) */
  immuneToAllCardEffects?: boolean;
  /** Continuous passive aura: while active on controller's field, enables playing Void Cards and lacking-Loyalty cards as free Purity Tokens */
  grantsPurityTokenPlay?: boolean;
  /** Fires when this card enters battle with another card, before battle damage exchanges */
  onAttackBegins?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    attackerOwner: PlayerId;
    target: BoardCardInstance;
    targetOwner: PlayerId;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires when this card begins a direct attack against an opponent player */
  onDirectAttackBegins?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    attacker: BoardCardInstance;
    attackerOwner: PlayerId;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires when this attacker deals > 0 battle damage to a Player (e.g. Opening Combatant, Desperation Dinosaur) */
  onBattleDamageToPlayer?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    attackerOwner: PlayerId;
    targetPlayer: PlayerId;
    dealt: number;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires at start of opponent's specified phase (e.g. Spoilsport on opponent S and E) */
  onOpponentPhaseStart?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    phase: TurnPhase;
    api: EngineOpsApi;
  }) => MatchState;
  /** Dynamic bonus damage vs target board card (e.g. Eager Combatant +2 vs higher ATK) */
  getDynamicAttackDamageBonus?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    target: BoardCardInstance;
    targetOwner: PlayerId;
  }) => number;
  /** Optional playability restriction when played from hand (returns error message or null) */
  canPlayFromHand?: (args: {
    state: MatchState;
    playerId: PlayerId;
    card: CardDefinition;
  }) => string | null;
  /** Machines Store X capacity */
  getStoreCapacity?: (inst: BoardCardInstance) => number;
  /** Dynamic SPD modifier in current MatchState */
  getDynamicCardSpd?: (args: {
    state: MatchState;
    card: CardDefinition;
    owner: PlayerId;
    self?: BoardCardInstance;
  }) => number;
  /** Passive slot grant delta (e.g. +1 Front / +1 Back) */
  getSlotGrantDelta?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
  }) => { front: number; back: number };
  /** True if this board card does not count toward row slot limits */
  ignoreSlotLimit?: (inst: BoardCardInstance) => boolean;
  /** True if this card is treated as matching all card names (e.g. Mirror) */
  matchesAllNames?: boolean;
  /** True if this card converts all costs of controlled cards to Absorb floor(avgCost) */
  convertsAllControlledCostsToAbsorb?: boolean;
  /** Global SPD modifier applied by this active board card to target cards */
  modifyGlobalCardSpd?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    selfOwner: PlayerId;
    card: CardDefinition;
    cardOwner: PlayerId;
  }) => number;
  /** Global ATK modifier applied by this active board card to any card (e.g. Zal Monolith / Desecrated Grounds) */
  modifyGlobalBoardAtk?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    selfOwner: PlayerId;
    target: BoardCardInstance;
    targetOwner: PlayerId;
  }) => number;
  /** True if this card cannot initiate attacks naturally */
  cannotAttackNaturally?: boolean;
  /** True if this card blocks its controller's own natural attacks */
  blocksOwnNaturalAttacks?: boolean;
  /** True if this card may target Spells in battle */
  canAttackSpells?: boolean;
  /** True if controller's Aged plays do not trigger Reply Opportunity */
  suppressesReplyOnAge?: boolean;
  /** True if this card suppresses Gene effects on/absorbed by itself */
  suppressesGeneEffects?: (inst: BoardCardInstance) => boolean;
  /** Alternate hand play cost hook (e.g. Bury or Absorb floor(avgCost)) */
  getAlternateHandCost?: (args: {
    state: MatchState;
    playerId: PlayerId;
    card: CardDefinition;
  }) => { kind: 'BURY' | 'ABSORB'; amount: number } | null;
  /** Fires on active board cards before an attacker joins battle */
  onBeforeJoinBattle?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    attacker: BoardCardInstance;
    attackerOwner: PlayerId;
    target?: BoardCardInstance | null;
    targetOwner?: PlayerId;
    api: EngineOpsApi;
  }) => MatchState;
  /** Replacement hook right before an active board card leaves the field via a non-destroy off-field zone change */
  onBeforeNonDestroyLeaveField?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    leaveKind: 'BOUNCE_HAND' | 'TUCK_DECK' | 'BANISH' | 'BURY';
    reason: string;
    api: EngineOpsApi;
  }) => { state: MatchState; preventLeave: boolean };
  /** Fires on an absorbed Gene provider when that absorbed card is Consumed, orphaned, or its host is destroyed */
  onAbsorbedCardOrphanedOrConsumed?: (args: {
    state: MatchState;
    hostController: PlayerId;
    absorbedCard: CardDefinition;
    cause: 'ORPHANED' | 'CONSUMED' | 'HOST_DESTROYED';
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires right before this board card leaves the field */
  onBeforeLeaveField?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    destroyerInstanceId?: string;
    reason: string;
    isDestroy?: boolean;
    api: EngineOpsApi;
  }) => MatchState;
  canPlayFromDiscard?: (args: {
    state: MatchState;
    playerId: PlayerId;
    card: CardDefinition;
  }) => string | null;
  /** Fires when a card is Heralded */
  onCardHeralded?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    heraldActor?: PlayerId;
    heraldedCard: CardDefinition;
    toZone: string;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires when a Chronites card Ages or Reverts */
  onCardAgedOrReverted?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    targetInst: BoardCardInstance;
    direction: 'AGE' | 'REVERT';
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires when a card is Buried */
  onCardBuried?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    buriedCard: CardDefinition;
    fromZone: string;
    byPlayer: PlayerId;
    sourceInstanceId?: string | null;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires when a card is Absorbed */
  onCardAbsorbed?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    absorberInst: BoardCardInstance;
    absorbedCard: CardDefinition;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires when an allied card is targeted by an effect */
  onAllyTargetedByEffect?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    targetInst: BoardCardInstance;
    activeOp: EffectOp;
    remainingOps: EffectOp[];
    originalContext: EffectContext;
    hasOtherLegalTarget: boolean;
    otherRefs?: TargetRef[];
    api: EngineOpsApi;
  }) => MatchState | null;
  /** Non-intercepting hook that fires when an opponent card's effect targets or damages this board card */
  onAffectedByEffect?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    actor: PlayerId;
    sourceCard: CardDefinition;
    sourceInstanceId: string | null;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires when an allied card is targeted by an attack declaration */
  onAllyTargetedByAttack?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    targetInst: BoardCardInstance;
    attackerInstanceId: string;
    attackerOwner: PlayerId;
    api: EngineOpsApi;
  }) => MatchState | null;
  /** Fires when a board card moves slots */
  onCardMoved?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    movedInst: BoardCardInstance;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires when a card effect is activated */
  onCardActivatedEffect?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    sourceInstanceId: string | null;
    actor: PlayerId;
    api: EngineOpsApi;
  }) => MatchState;
  /** Intercepts 0 DUR destruction/flip */
  onZeroDurOverride?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    api: EngineOpsApi;
  }) => { state: MatchState; handled: boolean };
  /** Intercepts Return from discard */
  onReturnFromDiscardIntercept?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    returnedCard: CardDefinition;
    api: EngineOpsApi;
  }) => { state: MatchState; toHandInstead: boolean } | null;
  /** Fires when any player takes damage */
  onPlayerTookDamage?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    damagedPlayer: PlayerId;
    amount: number;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires on active board cards when an opponent plays a card */
  onOpponentPlayedCard?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    playedInst: BoardCardInstance;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires when owner draws a card */
  onOwnerDrewCard?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    drawnCard: CardDefinition;
    api: EngineOpsApi;
  }) => MatchState;
  /** Fires on active board cards controlled by owner whenever owner's deck transitions from > 0 to 0 cards */
  onOwnerDeckEmptied?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    api: EngineOpsApi;
  }) => MatchState;
}

export interface CustomOpContext {
  state: MatchState;
  op: Extract<EffectOp, { op: 'FACTION_CUSTOM' }>;
  remainingOps: EffectOp[];
  context: EffectContext;
  cardCatalog?: Map<string, CardDefinition>;
  api: EngineOpsApi;
}

export interface CustomTargetOpContext extends CustomOpContext {
  refs: TargetRef[];
}

export interface CustomCostContinuationContext {
  state: MatchState;
  continuation: Extract<CostChoiceContinuation, { kind: 'FACTION_CUSTOM' }>;
  selectedIds: string[];
  candidates: PromptCandidate[];
  cardCatalog?: Map<string, CardDefinition>;
  api: EngineOpsApi;
}

export interface CustomOpHandler {
  run: (ctx: CustomOpContext) => MatchState;
  applyTargets?: (ctx: CustomTargetOpContext) => MatchState;
  completeCost?: (ctx: CustomCostContinuationContext) => MatchState;
}

export interface CardScriptDefinition {
  cardId: string;
  onPlay?: EffectOp[];
  phaseAuto?: Partial<Record<TurnPhase, EffectOp[]>>;
  phaseAutoInDiscard?: Partial<Record<TurnPhase, EffectOp[]>>;
  abilities?: CardAbilityDefinition[];
  hooks?: CardHooks;
  gene?: {
    phaseAuto?: Partial<Record<TurnPhase, EffectOp[]>>;
    abilities?: CardAbilityDefinition[];
    hooks?: CardHooks;
  };
  isLivingOnDraw?: boolean;
  gsRevealHook?: (args: {
    state: MatchState;
    playerId: PlayerId;
    card: CardDefinition;
  }) => MatchState;
}

export interface EffectContext {
  actor: PlayerId;
  sourceCard: CardDefinition;
  sourceInstanceId: string | null;
  excludedTargetInstanceIds?: string[];
  isActivatable?: boolean;
  isFactionRule?: boolean;
}

export type TargetRef =
  | { kind: 'PLAYER'; playerId: PlayerId }
  | { kind: 'BOARD_CARD'; instanceId: string }
  | { kind: 'BOARD_SLOT'; owner: PlayerId; row: BoardRow; slotIndex: number }
  | { kind: 'STACK_ITEM'; stackItemId: string }
  | { kind: 'DECK_INDEX'; index: number }
  | { kind: 'DISCARD_INDEX'; owner: PlayerId; index: number }
  | { kind: 'OBLIVION_INDEX'; owner: PlayerId; index: number }
  | { kind: 'HAND_INDEX'; owner: PlayerId; index: number }
  | { kind: 'SET_ASIDE_INDEX'; owner: PlayerId; index: number }
  | { kind: 'MP_ZONE_CARD'; zone: 'HAND' | 'DISCARD'; owner: PlayerId; index: number };

export interface PromptCandidate {
  id: string;
  label: string;
  sublabel?: string;
  ref: TargetRef;
}

export interface PreselectedPlayCosts {
  discardCostIndices?: number[];
  obliterateCostIndices?: number[];
  buryCostIndices?: number[];
  absorbTargetInstanceIds?: string[];
  mpCostSources?: string[];
  cnCostSources?: string[];
  useChroniteSetAsideCount?: number;
  arenaSpendChoice?: 'CHEER' | 'BOO';
  machinePowerSources?: string[];
  attachedMpHandIndices?: number[];
}

export type PlayCardOrigin =
  | {
      zone: 'HAND';
      handOwner: PlayerId;
      originalHandCard: CardDefinition;
      attachMpHandIndices?: number[];
      preselectedCosts?: PreselectedPlayCosts;
    }
  | {
      zone: 'DISCARD';
      discardOwner: PlayerId;
      position?: 'TOP' | 'BOTTOM';
      rawCard: CardDefinition;
    }
  | {
      zone: 'DECK';
      deckOwner: PlayerId;
      position: 'TOP' | 'BOTTOM';
      rawCard: CardDefinition;
    }
  | {
      zone: 'OBLIVION';
      oblivionOwner: PlayerId;
      rawCard: CardDefinition;
    }
  | {
      zone: 'HEADLINE_CROWD';
      boardOwner: PlayerId;
      previousSlotIndex: number;
      previousInstance: BoardCardInstance;
    }
  | {
      zone: 'CHRONITE_FLIP';
      boardOwner: PlayerId;
      direction: 'AGE' | 'REVERT';
      previousRow: BoardRow;
      previousSlotIndex: number;
      previousCard: CardDefinition;
    }
  | {
      zone: 'FIELD_BANISH';
      boardOwner: PlayerId;
    }
  | { zone: 'SANDBOX' };

export interface PlayCardCostOptions {
  free?: boolean;
  cnDiscount?: number;
  extraPayAmount?: number;
  avgCostReduction?: number;
  useAlternateCost?: boolean;
  asPurityToken?: boolean;
  fromOutsideField?: boolean;
  forHerald?: boolean;
  forHeadline?: boolean;
  costPayer?: PlayerId;
  excludeAbsorbInstanceId?: string;
}

export interface PlayCardPlacementExtras {
  trueOwner?: PlayerId;
  controller?: PlayerId;
  instanceIdToReuse?: string;
  exhaustedOverride?: boolean;
  setAtk?: number;
  setHp?: number;
  effectsDisabled?: boolean;
  skipPlayEffects?: boolean;
  customFlags?: Record<string, boolean>;
  customCounters?: Record<string, number>;
  flippedFromId?: string | null;
  flippedFromStats?: BoardCardInstance['flippedFromStats'];
  flipDirection?: 'AGE' | 'REVERT';
  allowTempArenaOverCap?: boolean;
  allowChroniteL2FullRowPlayDestroy?: boolean;
  autoFindOpenSlotInRow?: boolean;
  heraldActor?: PlayerId;
  wasHeadlinedCrowd?: boolean;
  wasHeadlinedFromExhausted?: boolean;
  wasReanimated?: boolean;
  reasonLabel?: string;
  existingInstanceBase?: BoardCardInstance;
}

export interface PlayCardStackItem {
  kind: 'PLAY_CARD';
  id: string;
  actor: PlayerId;
  card: CardDefinition;
  targetRow: BoardRow;
  targetSlotIndex: number;
  spd: number;
  isReply: boolean;
  fromHand: boolean;
  attachedMpOnPlay?: CardDefinition[];
  absorbedOnPlay?: AbsorbedCardEntry[];
  playModeFlags?: {
    free?: boolean;
    skipPlayEffects?: boolean;
    asPurityToken?: boolean;
    asAlternateBury?: boolean;
  };
  firestormSelfFinalHit?: boolean;
  effectsDisabledUntilStartOf?: PlayerId;
  origin?: PlayCardOrigin;
  committedPay?: PayDiscount | null;
  costsAlreadyPaid?: boolean;
  costOptions?: PlayCardCostOptions;
  placementExtras?: PlayCardPlacementExtras;
}

export interface AttackStackItem {
  kind: 'DECLARE_ATTACK';
  id: string;
  actor: PlayerId;
  attackerInstanceId: string;
  attackerName: string;
  targetPlayer: PlayerId;
  targetInstanceId: string | null;
  targetName: string;
  spd: number;
  returnDestroyedToHand?: boolean;
  completedJoinBattleWatcherIds?: string[];
  tagSwapResolved?: boolean;
}

export interface FactionRuleStackItem {
  kind: 'ACTIVATE_FACTION_RULE';
  id: string;
  actor: PlayerId;
  ruleId: FactionRuleActionId;
  label: string;
  spd: number;
}

export interface CardEffectStackItem {
  kind: 'ACTIVATE_CARD_EFFECT';
  id: string;
  actor: PlayerId;
  sourceCard: CardDefinition;
  sourceInstanceId: string | null;
  abilityId: string;
  label: string;
  spd: number;
  ops: EffectOp[];
  isActivatable?: boolean;
  isOuterContinuation?: boolean;
  allowPreCommitCancel?: boolean;
}

export interface FinalizeBattleStackItem {
  kind: 'FINALIZE_BATTLE';
  id: string;
  actor: PlayerId;
  stage: 'STEP6_DESTROY' | 'STEP7_POST_BATTLE';
  attackerInstanceId: string;
  attackerName: string;
  attackerSnapshot: BoardCardInstance;
  targetInstanceId: string;
  targetPlayer: PlayerId;
  targetName: string;
  targetSnapshot: BoardCardInstance;
  deathtouchUntilEot: boolean;
  targetDeathtouchUntilEot?: boolean;
  targetCheckedStep6?: boolean;
  attackerCheckedStep6?: boolean;
  returnDestroyedToHand?: boolean;
}

export interface ContinueZeroDurStackItem {
  kind: 'CONTINUE_ZERO_DUR';
  id: string;
  actor: PlayerId;
  targetPlayerId: PlayerId;
  skipOrderPrompt?: boolean;
  remainingCandidateIds?: string[];
}

export interface ContinueEndPhaseStackItem {
  kind: 'CONTINUE_END_PHASE';
  id: string;
  actor: PlayerId;
  step: 'OPP_ZERO_DUR' | 'ORPHANS_AND_NEXT_TURN';
}

export interface ContinuePhaseAutosStackItem {
  kind: 'CONTINUE_PHASE_AUTOS';
  id: string;
  actor: PlayerId;
  phase: TurnPhase;
  label: string;
  spd: number;
  collectFresh?: boolean;
  remainingBoardEntries: Array<{
    instanceId: string;
    sourceCard: CardDefinition;
    ops: EffectOp[];
  }>;
  remainingDiscardEntries: Array<{
    sourceCard: CardDefinition;
    ops: EffectOp[];
  }>;
}

export type StackItem =
  | PlayCardStackItem
  | AttackStackItem
  | FactionRuleStackItem
  | CardEffectStackItem
  | FinalizeBattleStackItem
  | ContinueZeroDurStackItem
  | ContinueEndPhaseStackItem
  | ContinuePhaseAutosStackItem;

export interface ReplyChainState {
  active: boolean;
  speedFloor: number;
  items: StackItem[];
  passedBy: PlayerId[];
}

export type PendingPrompt =
  | {
      kind: 'DISCARD_TO_HAND_LIMIT';
      player: PlayerId;
      handLimit: number;
      requiredCount: number;
      canCancel?: boolean;
    }
  | {
      kind: 'CHOOSE_TARGETS';
      player: PlayerId;
      title: string;
      description: string;
      minTargets: number;
      maxTargets: number;
      candidates: PromptCandidate[];
      activeOp: EffectOp;
      remainingOps: EffectOp[];
      context: EffectContext;
      canCancel?: boolean;
    }
  | {
      kind: 'CHOOSE_OPTION';
      player: PlayerId;
      title: string;
      description: string;
      options: Array<{ label: string; ops: EffectOp[] }>;
      remainingOps: EffectOp[];
      context: EffectContext;
      canCancel?: boolean;
    }
  | {
      kind: 'SORCERERS_GS_CHOOSE_CARD';
      player: PlayerId;
      title: string;
      description: string;
      candidates: PromptCandidate[];
      canCancel?: boolean;
    }
  | {
      kind: 'CHOOSE_COST_CARDS';
      player: PlayerId;
      title: string;
      description: string;
      minTargets: number;
      maxTargets: number;
      candidates: PromptCandidate[];
      continuation: CostChoiceContinuation;
      canCancel?: boolean;
    };

export type CostChoiceContinuation =
  | { kind: 'KINGDOM_E_DISCARD_LEVEL' }
  | { kind: 'SORCERERS_GR_3MP_DRAW' }
  | { kind: 'ATTACH_MP_BATCH'; targetInstanceId: string }
  | {
      kind: 'MIMIC_ATTACH_MP';
      sourceInstanceId: string;
      targetInstanceId: string;
      requiredCount: number;
    }
  | {
      kind: 'PUPPETED_DISCARD_X';
      sourceInstanceId: string;
      amount: number;
      sourceLabel: string;
      actor: PlayerId;
    }
  | {
      kind: 'RECKLESS_OBLITERATE_MP';
      sourceInstanceId: string;
    }
  | {
      kind: 'PLAY_FROM_HAND_DISCARD';
      action: Extract<MatchAction, { type: 'PLAY_FROM_HAND' }>;
    }
  | {
      kind: 'PLAY_FROM_HAND_OBLITERATE';
      action: Extract<MatchAction, { type: 'PLAY_FROM_HAND' }>;
    }
  | {
      kind: 'PLAY_FROM_HAND_MP';
      action: Extract<MatchAction, { type: 'PLAY_FROM_HAND' }>;
    }
  | {
      kind: 'PLAY_FROM_HAND_BURY';
      action: Extract<MatchAction, { type: 'PLAY_FROM_HAND' }>;
    }
  | {
      kind: 'PLAY_FROM_HAND_ABSORB';
      action: Extract<MatchAction, { type: 'PLAY_FROM_HAND' }>;
    }
  | {
      kind: 'PLAY_FROM_HAND_CN';
      action: Extract<MatchAction, { type: 'PLAY_FROM_HAND' }>;
    }
  | {
      kind: 'PLAY_FROM_HAND_POWER';
      action: Extract<MatchAction, { type: 'PLAY_FROM_HAND' }>;
    }
  | {
      kind: 'COMMIT_STACK_PLAY_COST';
      step:
        | 'CN'
        | 'DISCARD'
        | 'OBLITERATE'
        | 'BURY'
        | 'ABSORB'
        | 'MP'
        | 'MACHINE_POWER';
      stackItem: PlayCardStackItem;
      accumulated: PreselectedPlayCosts;
      remainingAbsorbUnits?: number;
    }
  | {
      kind: 'FACTION_CUSTOM';
      handlerId: string;
      sourceInstanceId?: string | null;
      payload?: Record<string, unknown>;
      context: EffectContext;
    }
  | {
      kind: 'DRAIN_SOURCES';
      sourceInstanceId: string;
      amount: number;
      thenOps: EffectOp[];
      remainingOps: EffectOp[];
      context: EffectContext;
      mode?:
        | { kind: 'STANDARD' }
        | {
            kind: 'LOCKDOWN_MARK_SLOT';
            owner: PlayerId;
            row: BoardRow;
            slotIndex: number;
            wasLastTurn: boolean;
          }
        | {
            kind: 'DECONSTRUCTOR_BOOST';
            targetInstanceId: string;
            baseAmount: number;
            bonusAmount: number;
            sourceLabel: string;
            actor: PlayerId;
            isBattleDamage?: boolean;
            isFrontSource?: boolean;
          }
        | { kind: 'NUMB_KEEP_EXHAUSTED'; targetInstanceId: string }
        | {
            kind: 'IMMORTAL_RETALIATE_DONE';
            sourceLabel: string;
            actor: PlayerId;
            isBattleDamage?: boolean;
          };
    };

export interface LockedSlotMark {
  owner: PlayerId;
  row: BoardRow;
  slotIndex: number;
  sourceInstanceId: string;
  controller: PlayerId;
}

export interface DiscardToOblivionAura {
  sourceInstanceId: string;
  controller: PlayerId;
  targetPlayer: PlayerId | 'ALL';
  expiresOnEndOf: PlayerId;
}

export interface EngineEvent {
  id: number;
  turn: number;
  phase: TurnPhase;
  actor: PlayerId | 'SYSTEM';
  kind: 'INFO' | 'PLAY' | 'REPLY' | 'RESOLVE' | 'COMBAT' | 'DUR' | 'LOYALTY' | 'EFFECT' | 'ERROR';
  message: string;
  sourceInstanceId?: string;
  targetInstanceIds?: string[];
}

export type QueuedTriggeredEffect =
  | {
      kind: 'ON_PLAY';
      actor: PlayerId;
      sourceCard: CardDefinition;
      instanceId: string | null;
      ops: EffectOp[];
      requireFrontRow?: boolean;
      postPlayRemoveFromGame?: boolean;
      fullRowDestroyAfter?: {
        owner: PlayerId;
        controller: PlayerId;
        row: BoardRow;
        reason: string;
        flippedFromId?: string | null;
        flippedFromStats?: BoardCardInstance['flippedFromStats'];
      };
    }
  | {
      kind: 'POST_PLAY_RFG';
      instanceId: string;
    }
  | {
      kind: 'FULL_ROW_DESTROY_AFTER_PLAY';
      card: CardDefinition;
      owner: PlayerId;
      controller: PlayerId;
      row: BoardRow;
      reason: string;
      flippedFromId?: string | null;
      flippedFromStats?: BoardCardInstance['flippedFromStats'];
    }
  | {
      kind: 'WATCHER_HOOK';
      hook:
        | 'onOwnerPlayedCard'
        | 'onOpponentPlayedCard'
        | 'onCardAbsorbed'
        | 'onAbsorbedSelfHook'
        | 'onAttachedMpEmpty'
        | 'onAttachedMpDepleted'
        | 'onCardHeadlined'
        | 'onCardSidelined'
        | 'onCardUnexhausted'
        | 'onSelfExhausted'
        | 'onCardHeralded'
        | 'onCardAgedOrReverted'
        | 'onDestroyed'
        | 'onAnyCardDestroyed'
        | 'onControlledCardDestroyed'
        | 'onOwnerDestroyedCard'
        | 'onLinkedTargetDestroyed'
        | 'onConvertedToMp'
        | 'onCardDiscarded'
        | 'onCardBuried'
        | 'onCardMoved'
        | 'onCardActivatedEffect'
        | 'onPlayerTookDamage'
        | 'onOwnerDrewCard'
        | 'onOwnerDeckEmptied';
      watcherInstanceId: string;
      watcherSnapshot?: BoardCardInstance;
      owner: PlayerId;
      payload?: Record<string, unknown>;
    };

export interface PreActivationCancelMeta {
  actor: PlayerId;
  rngSeed: number;
  p1DeckLen: number;
  p2DeckLen: number;
  allowPublicZoneCancel: boolean;
}

export interface MatchState {
  mode: MatchMode;
  stage: MatchStage;
  firstPlayer: PlayerId;
  winner: PlayerId | null;
  winReason: string | null;
  rngSeed: number;
  turnNumber: number;
  activePlayer: PlayerId;
  priorityPlayer: PlayerId;
  phase: TurnPhase;
  players: Record<PlayerId, PlayerState>;
  replyChain: ReplyChainState;
  /** Remaining LIFO items being resolved when a prompt pauses mid-chain */
  resolutionQueue: StackItem[];
  /** Deterministic FIFO queue of non-nesting triggered (Play) and (Auto) reaction effects (GA #16) */
  triggeredEffectQueue?: QueuedTriggeredEffect[];
  /** Current synchronous card-effect execution depth (> 0 defers newly triggered effects to triggeredEffectQueue) */
  activeEffectDepth?: number;
  /** Transient attribution metadata for EngineEvent logging */
  activeSourceInstanceId?: string | null;
  activeTargetInstanceIds?: string[];
  /** Server-side pre-commit rollback snapshot for cancelable prompts (stripped in projection) */
  promptCancelSnapshot?: Omit<MatchState, 'history' | 'promptCancelSnapshot'> | null;
  preActivationCancelMeta?: PreActivationCancelMeta | null;
  pendingPrompt: PendingPrompt | null;
  /** Active slot locks (Lockdown) cleared at start of controller's next turn */
  lockedSlots: LockedSlotMark[];
  /** Slots locked during the previous turn (Lockdown consecutive-turn extra Drain check) */
  lastTurnLockedSlots: LockedSlotMark[];
  /** Active auras replacing discard entry with Oblivion (Void Anchor) */
  discardToOblivionAuras: DiscardToOblivionAura[];
  actionLog: EngineEvent[];
  lastError: string | null;
  nextInstanceSeq: number;
  nextEventSeq: number;
  cardsPlayedThisTurn: number;
  inActiveBattle?: boolean;
  zoneTransitionCountThisTurn: number;
  revealedTopDeck: Record<PlayerId, boolean>;
  removedSlotCount: Record<PlayerId, { front: number; back: number }>;
  history: Array<Omit<MatchState, 'history'>>;
  /** When true, skips undo history cloning and verbose actionLog entries for fast headless simulation */
  fastSim?: boolean;
}

export interface BoardTopology {
  frontLabel: string;
  backLabel: string;
  frontSlotCount: number;
  backSlotCount: number;
  arenaFrontCap: number | null;
  notes: string[];
}

export interface LoyaltyValidationResult {
  valid: boolean;
  totalPoints: number;
  declaredFactions: NonZalFactionId[];
  zalTax: number;
  errors: string[];
}

export interface CardLegalityResult {
  legal: boolean;
  reason: string | null;
}

export interface AttackLegalityResult {
  legal: boolean;
  reason: string | null;
}

export interface FactionHookDescriptor {
  id: FactionId;
  tagline: string;
  resourceName: string;
  summary: string;
  implementedHooks: string[];
  pendingRulesTabs: string[];
}

export interface ParsedCardCost {
  kingdomLv: number | null;
  machineMaterial: number;
  machinePower: number;
  arenaCheers: number;
  arenaBoos: number;
  /** Dual "XC or XB" Arena cost where player may pay either Cheers or Boos */
  arenaEitherCheerOrBoo: number;
  sorcererMp: number;
  chroniteCn: number;
  reanimatorBury: number;
  geneAbsorb: number;
  zalTax: number | null;
}

export type MatchAction =
  | { type: 'SET_MODE'; mode: MatchMode }
  | {
      type: 'START_MATCH';
      p1Deck: DeckList;
      p2Deck: DeckList;
      firstPlayer?: PlayerId;
      seed?: number;
      fastSim?: boolean;
    }
  | { type: 'SUBMIT_MULLIGAN'; player: PlayerId; handIndices: number[] }
  | { type: 'SET_LOYALTY'; player: PlayerId; faction: NonZalFactionId; level: number }
  | { type: 'SET_LEADING_ORDER'; player: PlayerId; order: NonZalFactionId[] }
  | { type: 'SET_USES_ZAL'; player: PlayerId; usesZal: boolean }
  | {
      type: 'PLAY_CARD';
      player: PlayerId;
      card: CardDefinition;
      row: BoardRow;
      slotIndex: number;
      bypassCostChecks?: boolean;
    }
  | {
      type: 'PLAY_FROM_HAND';
      player: PlayerId;
      handIndex: number;
      row: BoardRow;
      slotIndex: number;
      playFutureSide?: boolean;
      discardCostIndices?: number[];
      obliterateCostIndices?: number[];
      /** Explicit MP payment source IDs ('mp-hand:idx', 'mp-pool:n', 'mp-bat:instId:n') */
      mpCostSources?: string[];
      /** Sorcerers SRR01: attach MP cards from hand to this card as you play it */
      attachMpHandIndices?: number[];
      /** Gene Hunters A#: board instanceIds absorbed as play cost */
      absorbTargetInstanceIds?: string[];
      /** Reanimators B#: hand indices buried as play cost */
      buryCostIndices?: number[];
      /** Chronites L4 GS set-aside CN cards used to pay CN cost */
      useChroniteSetAsideCount?: number;
      /** Explicit CN payment source IDs ('cn-setaside:idx', 'cn-hand:idx', 'cn-pool:n') */
      cnCostSources?: string[];
      /** Explicit Arena dual-cost choice ('CHEER' | 'BOO') for XC or XB cards */
      arenaSpendChoice?: 'CHEER' | 'BOO';
      /** Explicit Machine Store Power source IDs ('pwr-store:instId:n') */
      machinePowerSources?: string[];
      /** Alternate play cost mode (e.g. Bury floor(avgCost) or Absorb floor(avgCost)) */
      useAlternateCost?: boolean;
      /** Play VOID or off-faction L2+ card as a 1/1 textless Purity Token in Front */
      asPurityToken?: boolean;
    }
  | {
      type: 'CONVERT_HAND_CARD_TO_MP';
      player: PlayerId;
      handIndex: number;
    }
  | {
      type: 'CONVERT_BOARD_CARD_TO_MP';
      player: PlayerId;
      instanceId: string;
    }
  | {
      type: 'ATTACH_MP_TO_BOARD_CARD';
      player: PlayerId;
      handIndex: number;
      targetInstanceId: string;
    }
  | {
      type: 'ATTACH_MP_BATCH';
      player: PlayerId;
      handIndices: number[];
      targetInstanceId: string;
    }
  | {
      type: 'OPEN_ATTACH_MP_PROMPT';
      player: PlayerId;
      targetInstanceId: string;
    }
  | {
      type: 'DECLARE_ATTACK';
      player: PlayerId;
      attackerInstanceId: string;
      targetPlayer: PlayerId;
      targetInstanceId: string | null;
    }
  | {
      type: 'ACTIVATE_FACTION_RULE';
      player: PlayerId;
      ruleId: FactionRuleActionId;
      discardHandIndex?: number;
      mpCostSources?: string[];
      targetInstanceId?: string;
      sourceInstanceId?: string;
      handIndex?: number;
      mode?: string;
    }
  | {
      type: 'EXHAUST_CROWD_MEMBER';
      player: PlayerId;
      instanceId: string;
      resource: 'CHEER' | 'BOO';
    }
  | {
      type: 'RETURN_SIDELINED_TO_FRONT';
      player: PlayerId;
      instanceId: string;
    }
  | {
      type: 'ACTIVATE_BOARD_ABILITY';
      player: PlayerId;
      instanceId: string;
      abilityId: string;
    }
  | {
      type: 'ACTIVATE_HAND_ABILITY';
      player: PlayerId;
      handIndex: number;
      abilityId: string;
    }
  | {
      type: 'ACTIVATE_OBLIVION_ABILITY';
      player: PlayerId;
      oblivionIndex: number;
      abilityId: string;
    }
  | {
      type: 'ACTIVATE_DISCARD_ABILITY';
      player: PlayerId;
      discardIndex: number;
      abilityId: string;
    }
  | {
      type: 'TRANSFER_MACHINE_POWER';
      player: PlayerId;
      fromInstanceId: string | 'POOL';
      toInstanceId: string | 'POOL';
      amount: number;
    }
  | { type: 'PASS_GS_USE'; player: PlayerId }
  | {
      type: 'RESOLVE_EFFECT_PROMPT';
      player: PlayerId;
      selectedTargetIds?: string[];
      selectedOptionIndex?: number;
    }
  | { type: 'CANCEL_COST_PROMPT'; player: PlayerId }
  | { type: 'CANCEL_PROMPT'; player: PlayerId }
  | { type: 'CANCEL_PAY'; player: PlayerId }
  | { type: 'RESOLVE_HAND_LIMIT_DISCARD'; player: PlayerId; handIndices: number[] }
  | { type: 'PASS_PRIORITY'; player: PlayerId }
  | { type: 'ADVANCE_PHASE' }
  | { type: 'DRAW_CARD'; player: PlayerId; count?: number }
  | { type: 'TICK_DUR'; player?: PlayerId }
  | { type: 'TOGGLE_EXHAUST'; player: PlayerId; row: BoardRow; slotIndex: number }
  | { type: 'REMOVE_BOARD_CARD'; player: PlayerId; row: BoardRow; slotIndex: number }
  | { type: 'ADJUST_RESOURCE'; player: PlayerId; key: keyof PlayerResources; delta: number }
  | { type: 'ADJUST_LIFE'; player: PlayerId; delta: number }
  | { type: 'SET_PRIORITY_PLAYER'; player: PlayerId }
  | { type: 'UNDO' }
  | {
      type: 'RESET';
      p1Loyalty?: LoyaltyAllocation;
      p2Loyalty?: LoyaltyAllocation;
      mode?: MatchMode;
    };
