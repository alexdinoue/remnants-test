import { isReleaseFormatId } from '../engine/decks';
import { NON_ZAL_FACTIONS } from '../engine/factions';
import type {
  DeckList,
  LoyaltyAllocation,
  MatchAction,
  MatchState,
  NonZalFactionId,
  PlayerId,
  ReleaseFormatId,
} from '../engine/types';

export type RoomPhase = 'LOBBY' | 'IN_GAME' | 'FINISHED';
export type RoomSeat = 'P1' | 'P2' | 'SPECTATOR';
export type FirstPlayerPreference = 'RANDOM' | 'P1' | 'P2';

export interface RoomPlayerMeta {
  seat: PlayerId;
  displayName: string;
  connected: boolean;
  deckSubmitted: boolean;
  deckName: string | null;
  deckSummary: string | null;
  ready: boolean;
  holdPriority: boolean;
}

export interface RoomPublicState {
  roomCode: string;
  hostSeat: PlayerId;
  phase: RoomPhase;
  format: ReleaseFormatId;
  inviteOnly: boolean;
  players: Record<PlayerId, RoomPlayerMeta | null>;
  spectatorCount: number;
  firstPlayerPref: FirstPlayerPreference;
  rematchVotes: Record<PlayerId, boolean>;
  createdAt: number;
  version: number;
}

export type ClientToServerMessage =
  | {
      type: 'JOIN';
      displayName?: string;
      preferredSeat?: RoomSeat;
      reconnectToken?: string;
      inviteToken?: string;
      holdPriority?: boolean;
    }
  | { type: 'SUBMIT_DECK'; deck: DeckList }
  | { type: 'SET_READY'; ready: boolean }
  | { type: 'START_MATCH' }
  | { type: 'SET_FIRST_PLAYER'; firstPlayerPref: FirstPlayerPreference }
  | { type: 'SET_HOLD_PRIORITY'; holdPriority: boolean }
  | { type: 'DISPATCH_ACTION'; action: MatchAction; clientSeq?: number }
  | { type: 'CONCEDE' }
  | { type: 'REQUEST_REMATCH' }
  | { type: 'RETURN_TO_LOBBY' }
  | { type: 'PING'; ts: number };

export type ServerToClientMessage =
  | {
      type: 'WELCOME';
      roomCode: string;
      seat: RoomSeat;
      reconnectToken: string | null;
      room: RoomPublicState;
    }
  | { type: 'ROOM_UPDATE'; room: RoomPublicState }
  | {
      type: 'STATE_SNAPSHOT';
      room: RoomPublicState;
      state: MatchState;
      viewerSeat: RoomSeat;
      opponentPromptLabel: string | null;
      seq: number;
    }
  | { type: 'ERROR'; code: string; message: string }
  | { type: 'PONG'; ts: number };

const MAX_CLIENT_MESSAGE_BYTES = 262_144;
const MAX_DECK_CARDS = 120;
const NON_ZAL_SET = new Set<string>(NON_ZAL_FACTIONS);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isRoomSeat(value: unknown): value is RoomSeat {
  return value === 'P1' || value === 'P2' || value === 'SPECTATOR';
}

export function isFirstPlayerPreference(value: unknown): value is FirstPlayerPreference {
  return value === 'RANDOM' || value === 'P1' || value === 'P2';
}

function parseDeckList(value: unknown): DeckList | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== 'string' || typeof value.name !== 'string') return null;
  if (typeof value.usesZal !== 'boolean') return null;
  if (!isRecord(value.loyalty)) return null;
  if (!Array.isArray(value.leadingOrder)) return null;
  if (!Array.isArray(value.cardIds) || value.cardIds.length > MAX_DECK_CARDS) return null;

  const loyalty = {} as LoyaltyAllocation;
  for (const faction of NON_ZAL_FACTIONS) {
    const rawLevel = value.loyalty[faction];
    if (rawLevel === undefined) {
      loyalty[faction] = 0;
    } else if (typeof rawLevel === 'number' && Number.isInteger(rawLevel) && rawLevel >= 0 && rawLevel <= 4) {
      loyalty[faction] = rawLevel;
    } else {
      return null;
    }
  }

  const leadingOrder: NonZalFactionId[] = [];
  for (const entry of value.leadingOrder) {
    if (typeof entry !== 'string' || !NON_ZAL_SET.has(entry)) return null;
    leadingOrder.push(entry as NonZalFactionId);
  }

  const cardIds: string[] = [];
  for (const id of value.cardIds) {
    if (typeof id !== 'string' || id.length === 0 || id.length > 32) return null;
    cardIds.push(id);
  }

  const deck: DeckList = {
    id: value.id.slice(0, 128),
    name: value.name.trim().slice(0, 80) || 'Unnamed Deck',
    loyalty,
    leadingOrder,
    usesZal: value.usesZal,
    cardIds,
  };
  if (typeof value.description === 'string') {
    deck.description = value.description.slice(0, 400);
  }
  return deck;
}

/**
 * Safely parses and structurally validates an incoming WebSocket message from a client.
 * Returns null if JSON is malformed or the payload does not match any ClientToServerMessage variant.
 */
export function parseClientMessage(raw: string): ClientToServerMessage | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_CLIENT_MESSAGE_BYTES) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!isRecord(parsed) || typeof parsed.type !== 'string') {
    return null;
  }

  switch (parsed.type) {
    case 'JOIN': {
      const msg: Extract<ClientToServerMessage, { type: 'JOIN' }> = { type: 'JOIN' };
      if (parsed.displayName !== undefined) {
        if (typeof parsed.displayName !== 'string') return null;
        msg.displayName = parsed.displayName.slice(0, 48);
      }
      if (parsed.preferredSeat !== undefined) {
        if (!isRoomSeat(parsed.preferredSeat)) return null;
        msg.preferredSeat = parsed.preferredSeat;
      }
      if (parsed.reconnectToken !== undefined) {
        if (typeof parsed.reconnectToken !== 'string' || parsed.reconnectToken.length > 128) {
          return null;
        }
        msg.reconnectToken = parsed.reconnectToken;
      }
      if (parsed.inviteToken !== undefined) {
        if (typeof parsed.inviteToken !== 'string' || parsed.inviteToken.length > 128) {
          return null;
        }
        msg.inviteToken = parsed.inviteToken;
      }
      if (parsed.holdPriority !== undefined) {
        if (typeof parsed.holdPriority !== 'boolean') return null;
        msg.holdPriority = parsed.holdPriority;
      }
      return msg;
    }

    case 'SUBMIT_DECK': {
      const deck = parseDeckList(parsed.deck);
      if (!deck) return null;
      return { type: 'SUBMIT_DECK', deck };
    }

    case 'SET_READY': {
      if (typeof parsed.ready !== 'boolean') return null;
      return { type: 'SET_READY', ready: parsed.ready };
    }

    case 'START_MATCH':
      return { type: 'START_MATCH' };

    case 'SET_FIRST_PLAYER': {
      if (!isFirstPlayerPreference(parsed.firstPlayerPref)) return null;
      return { type: 'SET_FIRST_PLAYER', firstPlayerPref: parsed.firstPlayerPref };
    }

    case 'SET_HOLD_PRIORITY': {
      if (typeof parsed.holdPriority !== 'boolean') return null;
      return { type: 'SET_HOLD_PRIORITY', holdPriority: parsed.holdPriority };
    }

    case 'DISPATCH_ACTION': {
      if (!isRecord(parsed.action) || typeof parsed.action.type !== 'string') {
        return null;
      }
      if (
        parsed.clientSeq !== undefined &&
        (typeof parsed.clientSeq !== 'number' || !Number.isFinite(parsed.clientSeq))
      ) {
        return null;
      }
      return {
        type: 'DISPATCH_ACTION',
        action: parsed.action as MatchAction,
        ...(parsed.clientSeq !== undefined ? { clientSeq: parsed.clientSeq } : {}),
      };
    }

    case 'CONCEDE':
      return { type: 'CONCEDE' };

    case 'REQUEST_REMATCH':
      return { type: 'REQUEST_REMATCH' };

    case 'RETURN_TO_LOBBY':
      return { type: 'RETURN_TO_LOBBY' };

    case 'PING': {
      if (typeof parsed.ts !== 'number' || !Number.isFinite(parsed.ts)) return null;
      return { type: 'PING', ts: parsed.ts };
    }

    default:
      return null;
  }
}

/**
 * Safely parses an incoming WebSocket message from the server on the client.
 */
export function parseServerMessage(raw: string): ServerToClientMessage | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.type !== 'string') return null;

  switch (parsed.type) {
    case 'WELCOME':
    case 'ROOM_UPDATE':
    case 'STATE_SNAPSHOT':
    case 'ERROR':
    case 'PONG':
      return parsed as unknown as ServerToClientMessage;
    default:
      return null;
  }
}
