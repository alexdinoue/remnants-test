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

export type MatchStage = 'PRE_GAME' | 'GS_SETUP' | 'MULLIGAN' | 'ACTIVE' | 'GAME_OVER';

export type FactionRuleActionId =
  | 'KINGDOM_S_LEVEL_UP'
  | 'KINGDOM_E_DISCARD_LEVEL'
  | 'MACHINES_S_GENERATE'
  | 'ARENA_D_SIDELINE'
  | 'ARENA_D_HEADLINE'
  | 'ARENA_GR_BOOS_TO_CHEER'
  | 'ARENA_GR_CHEERS_TO_BOO'
  | 'SORCERERS_GR_DISCARD_3MP_DRAW_1';

export type PayTargetFilter = 'ANY' | 'MINION' | 'BUILDING' | 'SPELL' | 'MINION_OR_BUILDING';

export interface PayDiscount {
  amount: number;
  filter: PayTargetFilter;
  sourceName: string;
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
  /** Optional runtime face state for flipped/transformed cards (MP, Husk, Void, Crowd Member) */
  faceState?: 'NORMAL' | 'MP' | 'HUSK' | 'VOID' | 'CROWD_MEMBER';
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
  /** Temporary ATK override (reverted at specified phase or end of turn) */
  tempAtkRestore: { prevAtk: number | null; untilPhase: TurnPhase | 'END_OF_TURN' } | null;
  /** Temporary ATK delta reverted at End of Turn (e.g. Inhibitor / Puppeted Golem) */
  tempAtkDeltaUntilEot: number;
  /** Temporary ATK delta reverted when exiting Combat phase (e.g. Enforcer) */
  tempAtkDeltaUntilCombatEnd: number;
  /** Kingdom Shelter: instanceIds of own minions currently sheltered by this building */
  shelteredIds: string[];
  /** Sorcerers real MP cards attached underneath this board card */
  attachedMp: CardDefinition[];
  /** Linked board card instance (Barrier protection target / Repair target) */
  linkedTargetInstanceId: string | null;
  /** Linked player target (Barrier protecting a player) */
  linkedTargetPlayerId: PlayerId | null;
  /** InstanceIds locked from unexhausting while this card stays active (Mudslide) */
  lockedExhaustedIds: string[];
  /** Prevent unexhausting until the start of the specified player's next Start phase (Numb Hand) */
  lockedUntilStartOfPlayer: PlayerId | null;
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
}

export interface GrantedFactionRule {
  ruleId: string;
  faction: NonZalFactionId;
  minTier: number;
  expiresOnStartOf: PlayerId;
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
  resources: PlayerResources;
  playedMaxKingdomLvThisTurn: number;
  kingdomLeveledThisTurn: boolean;
  kingdomSkippedBattleAndDraw: boolean;
  /** Active Kingdom (Use)/(Exh) Pay discount waiting to be spent on next eligible card play */
  activePayDiscount: PayDiscount | null;
  /** SR027 Enshroud: prevent battle damage to this player until their next Start phase */
  preventBattleDamageUntilStart: boolean;
  reanimatorHandPlaysThisTurn: number;
  optUsed: Record<string, number>;
  /** Arena turn-scoped flags */
  gainedCheersThisTurn: boolean;
  sidelinedOrRemovedThisTurn: boolean;
  destroyedInBattleInstanceIdsThisTurn: string[];
  extraCombatPhasesQueued: number;
  gsStartChoiceDone: boolean;
  mulliganDone: boolean;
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
    }
  | { op: 'GAIN_SELF_HP'; amount: number }
  | {
      op: 'HEAL_TARGET_FULL';
      filter: TargetFilter;
      amount?: number;
      linkForReplayOnDestroy?: boolean;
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
      stackItem: PlayCardStackItem;
    }
  | {
      op: 'UNIQUE_DESTROY_NEW';
      stackItem: PlayCardStackItem;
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
  | { op: 'GRANT_COMBAT_ATK_BUFF'; amount: number; filter: TargetFilter };

export type AbilityActivationType = 'USE' | 'EXH' | 'HAND' | 'OBL';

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
    | 'NONE';
  /** Minimum attached MP needed on source card to activate (Sorcerers Drain) */
  minAttachedMp?: number;
  /** Optional card-specific pre-validation before paying hand/board ability costs (returns error message or null) */
  preValidate?: (args: {
    state: MatchState;
    playerId: PlayerId;
    card: CardDefinition;
    payDiscount: number;
  }) => string | null;
  ops: EffectOp[];
}

export interface DamageOptions {
  isSpellDamage?: boolean;
  isFrontSource?: boolean;
  isBattleDamage?: boolean;
  /** Battle Order Step 5: apply damage and run Step 5 triggers without prematurely sending 0-HP cards to Discard before Step 6 */
  deferZeroHpDestroy?: boolean;
  bypassBarrier?: boolean;
  allowTemporaryArenaHp?: boolean;
  trackDestroySourceInstanceId?: string;
  sourceInstanceId?: string;
  bypassPuppetedPrompt?: boolean;
  bypassDeconstructorPrompt?: boolean;
}

export interface EngineOpsApi {
  otherPlayer: (player: PlayerId) => PlayerId;
  pushEvent: (
    state: MatchState,
    actor: PlayerId | 'SYSTEM',
    kind: EngineEvent['kind'],
    message: string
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
    options?: { forceMp?: boolean; forceRevert?: boolean }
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
    options?: { bypassSave?: boolean; destroyerInstanceId?: string }
  ) => MatchState;
  convertBoardCardToMp: (
    state: MatchState,
    owner: PlayerId,
    instanceId: string,
    options?: { fromEffect?: boolean }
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
    options?: { unexhausted?: boolean; reason?: string }
  ) => MatchState;
  headlineBoardCard: (
    state: MatchState,
    instanceId: string,
    options?: { free?: boolean; unexhausted?: boolean; reason?: string }
  ) => MatchState;
  sidelineFromHand: (
    state: MatchState,
    playerId: PlayerId,
    handIndex: number,
    options?: { unexhausted?: boolean; reason?: string }
  ) => MatchState;
}

/**
 * Self-contained card behavior hooks queried by the card-agnostic core engine.
 * Every card owns all of its passive rules, triggers, combat hooks, and cost hooks
 * alongside its declarative onPlay / phaseAuto / abilities definitions.
 */
export interface CardHooks {
  /** Override inactivity check (e.g. SR007 Immortal Construct inactive at 0 attached MP) */
  isInactive?: (inst: BoardCardInstance) => boolean;
  /** Override dynamic base ATK/HP before temporary modifiers (e.g. SR007 = attachedMp + 1) */
  getBaseStats?: (inst: BoardCardInstance) => { atk: number | null; hp: number | null };
  /** Bonus ATK granted by this board card to an allied board card (e.g. KG011 Keep +2 to textless Front) */
  modifyAllyAtk?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    ally: BoardCardInstance;
    owner: PlayerId;
  }) => number;
  /** Passive Kingdom Pay discount granted while this card is on board (e.g. KG016 Noble, KG018 Wizard) */
  getPassivePayDiscount?: (args: {
    self: BoardCardInstance;
    targetCard: CardDefinition;
  }) => number;
  /** Bonus Pay added when this card is played from hand and already has a Pay discount (e.g. KG017 Mercenary) */
  getHandPayBonus?: (args: { card: CardDefinition; currentDiscount: number }) => number;
  /** Reserve MP pool provided by this board card (e.g. SR003 Mana Battery HP usable as MP) */
  getReserveMp?: (inst: BoardCardInstance) => number;
  /** Display label for each unit of reserve MP in cost-selection prompts */
  getReserveMpLabel?: (
    inst: BoardCardInstance,
    unitIndex: number,
    total: number
  ) => { label: string; sublabel: string };
  /** Spend reserve MP from this board card (e.g. SR003 subtracts HP and destroys self at 0) */
  spendReserveMp?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    amount: number;
    reason: string;
    api: EngineOpsApi;
  }) => { state: MatchState; spent: number };
  /** Whether this card is immune to spells / activatable effects (e.g. KG010 Tower) */
  isImmuneToEffects?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    owner: PlayerId;
    context: EffectContext;
    isDamageEffect: boolean;
  }) => boolean;
  /** If true, minions sheltered by this building are immune to spells (e.g. KG010 Tower) */
  protectsShelteredFromSpells?: boolean;
  /** If true, minions sheltered by this building cannot initiate battles (e.g. KG010 Tower) */
  shelteredCannotAttack?: boolean;
  /** If true, this Front card does not physically block attacks against Back/Player (e.g. ZL015) */
  doesNotBlockFront?: boolean;
  /** If true, this attacker may bypass opponent's Front row to attack target (e.g. KG019 Sapper vs Buildings) */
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
    reason: string;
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
  /** Fires when this card attacks a board target, before battle damage exchanges (e.g. Cheap Shotter) */
  onAttackBegins?: (args: {
    state: MatchState;
    self: BoardCardInstance;
    attackerOwner: PlayerId;
    target: BoardCardInstance;
    targetOwner: PlayerId;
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
}

export interface CardScriptDefinition {
  cardId: string;
  onPlay?: EffectOp[];
  phaseAuto?: Partial<Record<TurnPhase, EffectOp[]>>;
  abilities?: CardAbilityDefinition[];
  hooks?: CardHooks;
}

export interface EffectContext {
  actor: PlayerId;
  sourceCard: CardDefinition;
  sourceInstanceId: string | null;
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
  | { kind: 'MP_ZONE_CARD'; zone: 'HAND' | 'DISCARD'; owner: PlayerId; index: number };

export interface PromptCandidate {
  id: string;
  label: string;
  sublabel?: string;
  ref: TargetRef;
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
  firestormSelfFinalHit?: boolean;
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
}

export type StackItem =
  | PlayCardStackItem
  | AttackStackItem
  | FactionRuleStackItem
  | CardEffectStackItem
  | FinalizeBattleStackItem;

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
    }
  | {
      kind: 'CHOOSE_OPTION';
      player: PlayerId;
      title: string;
      description: string;
      options: Array<{ label: string; ops: EffectOp[] }>;
      remainingOps: EffectOp[];
      context: EffectContext;
    }
  | {
      kind: 'SORCERERS_GS_CHOOSE_CARD';
      player: PlayerId;
      title: string;
      description: string;
      candidates: PromptCandidate[];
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
      type: 'RESOLVE_EFFECT_PROMPT';
      player: PlayerId;
      selectedTargetIds?: string[];
      selectedOptionIndex?: number;
    }
  | { type: 'CANCEL_COST_PROMPT'; player: PlayerId }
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
