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

export type MatchStage = 'PRE_GAME' | 'MULLIGAN' | 'ACTIVE' | 'GAME_OVER';

export type FactionRuleActionId =
  | 'KINGDOM_S_LEVEL_UP'
  | 'KINGDOM_E_DISCARD_LEVEL'
  | 'MACHINES_S_GENERATE'
  | 'ARENA_GR_BOOS_TO_CHEER'
  | 'ARENA_GR_CHEERS_TO_BOO';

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
  owner: PlayerId;
  row: BoardRow;
  slotIndex: number;
  currentAtk: number | null;
  currentHp: number | null;
  currentDur: number | null;
  exhausted: boolean;
  flippedFromId: string | null;
}

export interface PlayerState {
  id: PlayerId;
  name: string;
  deckName: string;
  life: number;
  maxLife: number;
  loyalty: LoyaltyAllocation;
  leadingLoyaltyOrder: NonZalFactionId[];
  usesZal: boolean;
  deck: CardDefinition[];
  hand: CardDefinition[];
  frontSlots: Array<BoardCardInstance | null>;
  backSlots: Array<BoardCardInstance | null>;
  discard: CardDefinition[];
  oblivion: CardDefinition[];
  resources: PlayerResources;
  playedMaxKingdomLvThisTurn: number;
  kingdomLeveledThisTurn: boolean;
  kingdomSkippedBattleAndDraw: boolean;
  reanimatorHandPlaysThisTurn: number;
  optUsed: Record<string, number>;
  mulliganDone: boolean;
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
}

export interface AttackStackItem {
  kind: 'DECLARE_ATTACK';
  id: string;
  actor: PlayerId;
  attackerInstanceId: string;
  attackerName: string;
  targetPlayer: PlayerId;
  targetInstanceId: string | null; // null = direct attack on player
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

export type StackItem = PlayCardStackItem | AttackStackItem | FactionRuleStackItem;

export interface ReplyChainState {
  active: boolean;
  speedFloor: number;
  items: StackItem[];
  passedBy: PlayerId[];
}

export type PendingPrompt = {
  kind: 'DISCARD_TO_HAND_LIMIT';
  player: PlayerId;
  handLimit: number;
  requiredCount: number;
};

export interface EngineEvent {
  id: number;
  turn: number;
  phase: TurnPhase;
  actor: PlayerId | 'SYSTEM';
  kind: 'INFO' | 'PLAY' | 'REPLY' | 'RESOLVE' | 'COMBAT' | 'DUR' | 'LOYALTY' | 'ERROR';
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
  pendingPrompt: PendingPrompt | null;
  actionLog: EngineEvent[];
  lastError: string | null;
  nextInstanceSeq: number;
  nextEventSeq: number;
  history: Array<Omit<MatchState, 'history'>>;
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
    }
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
