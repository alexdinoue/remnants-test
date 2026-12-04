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
  life: number;
  loyalty: LoyaltyAllocation;
  frontSlots: Array<BoardCardInstance | null>;
  backSlots: Array<BoardCardInstance | null>;
  discard: CardDefinition[];
  resources: PlayerResources;
  playedMaxKingdomLvThisTurn: number;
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

export type StackItem = PlayCardStackItem | AttackStackItem;

export interface ReplyChainState {
  active: boolean;
  speedFloor: number;
  items: StackItem[];
  passedBy: PlayerId[];
}

export interface EngineEvent {
  id: number;
  turn: number;
  phase: TurnPhase;
  actor: PlayerId | 'SYSTEM';
  kind: 'INFO' | 'PLAY' | 'REPLY' | 'RESOLVE' | 'COMBAT' | 'DUR' | 'LOYALTY' | 'ERROR';
  message: string;
}

export interface MatchState {
  turnNumber: number;
  activePlayer: PlayerId;
  priorityPlayer: PlayerId;
  phase: TurnPhase;
  players: Record<PlayerId, PlayerState>;
  replyChain: ReplyChainState;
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

export type MatchAction =
  | { type: 'SET_LOYALTY'; player: PlayerId; faction: NonZalFactionId; level: number }
  | {
      type: 'PLAY_CARD';
      player: PlayerId;
      card: CardDefinition;
      row: BoardRow;
      slotIndex: number;
      bypassCostChecks?: boolean;
    }
  | {
      type: 'DECLARE_ATTACK';
      player: PlayerId;
      attackerInstanceId: string;
      targetPlayer: PlayerId;
      targetInstanceId: string | null;
    }
  | { type: 'PASS_PRIORITY'; player: PlayerId }
  | { type: 'ADVANCE_PHASE' }
  | { type: 'TICK_DUR'; player?: PlayerId }
  | { type: 'TOGGLE_EXHAUST'; player: PlayerId; row: BoardRow; slotIndex: number }
  | { type: 'REMOVE_BOARD_CARD'; player: PlayerId; row: BoardRow; slotIndex: number }
  | { type: 'ADJUST_RESOURCE'; player: PlayerId; key: keyof PlayerResources; delta: number }
  | { type: 'SET_PRIORITY_PLAYER'; player: PlayerId }
  | { type: 'UNDO' }
  | { type: 'RESET'; p1Loyalty?: LoyaltyAllocation; p2Loyalty?: LoyaltyAllocation };
