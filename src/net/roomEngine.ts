import { isReleaseFormatId, nextRandomFloat, validateDeck } from '../engine/decks';
import { NON_ZAL_FACTIONS } from '../engine/factions';
import { getOpponentPromptLabel, projectStateForSeat } from '../engine/projection';
import { createInitialMatchState, dispatchMatchAction, otherPlayer } from '../engine/reducer';
import type {
  CardDefinition,
  DeckList,
  MatchAction,
  MatchState,
  PlayerId,
  ReleaseFormatId,
} from '../engine/types';
import { getLegalActions } from '../sim/legalActions';
import type {
  FirstPlayerPreference,
  RoomPhase,
  RoomPlayerMeta,
  RoomPublicState,
  RoomSeat,
  ServerToClientMessage,
} from './protocol';

export interface AuthoritativeSeatData {
  seat: PlayerId;
  displayName: string;
  reconnectToken: string;
  connected: boolean;
  deck: DeckList | null;
  deckSummary: string | null;
  ready: boolean;
  holdPriority: boolean;
}

export interface AuthoritativeRoomData {
  roomCode: string;
  hostSeat: PlayerId;
  phase: RoomPhase;
  format: ReleaseFormatId;
  inviteOnly: boolean;
  inviteToken: string | null;
  createdAt: number;
  version: number;
  seq: number;
  firstPlayerPref: FirstPlayerPreference;
  rematchVotes: Record<PlayerId, boolean>;
  seats: Record<PlayerId, AuthoritativeSeatData | null>;
  spectatorCount: number;
  matchState: MatchState | null;
}

export interface CreateRoomOptions {
  format?: ReleaseFormatId;
  inviteOnly?: boolean;
  inviteToken?: string | null;
}

export type RoomBroadcastKind = 'NONE' | 'ROOM_UPDATE' | 'SNAPSHOT';

export type RoomResult<T extends object = object> =
  | ({
      ok: true;
      room: AuthoritativeRoomData;
      broadcast: RoomBroadcastKind;
    } & T)
  | {
      ok: false;
      code: string;
      message: string;
    };

export type StateSnapshotMessage = Extract<ServerToClientMessage, { type: 'STATE_SNAPSHOT' }>;

const MAX_AUTO_PASS_STEPS = 8;
const MAX_STORED_LOG_ENTRIES = 250;

/**
 * Explicit allowlist of MatchAction types permitted in authoritative online 1v1 matches.
 * All sandbox/cheat/meta actions (UNDO, START_MATCH, RESET, PLAY_CARD, ADJUST_*, etc.) are rejected.
 */
const ALLOWED_ONLINE_ACTION_TYPES = new Set<string>([
  'SUBMIT_MULLIGAN',
  'PLAY_FROM_HAND',
  'CONVERT_HAND_CARD_TO_MP',
  'CONVERT_BOARD_CARD_TO_MP',
  'ATTACH_MP_TO_BOARD_CARD',
  'ATTACH_MP_BATCH',
  'OPEN_ATTACH_MP_PROMPT',
  'DECLARE_ATTACK',
  'ACTIVATE_FACTION_RULE',
  'EXHAUST_CROWD_MEMBER',
  'RETURN_SIDELINED_TO_FRONT',
  'ACTIVATE_BOARD_ABILITY',
  'ACTIVATE_HAND_ABILITY',
  'ACTIVATE_OBLIVION_ABILITY',
  'ACTIVATE_DISCARD_ABILITY',
  'TRANSFER_MACHINE_POWER',
  'PASS_GS_USE',
  'RESOLVE_EFFECT_PROMPT',
  'CANCEL_COST_PROMPT',
  'CANCEL_PROMPT',
  'CANCEL_PAY',
  'RESOLVE_HAND_LIMIT_DISCARD',
  'PASS_PRIORITY',
  'ADVANCE_PHASE',
]);

function safeTokenEqual(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export function sanitizeDisplayName(raw: string | undefined, fallback: string): string {
  if (!raw) return fallback;
  const cleaned = raw.trim().replace(/\s+/g, ' ').slice(0, 24);
  return cleaned.length > 0 ? cleaned : fallback;
}

export function formatDeckSummary(deck: DeckList): string {
  const parts: string[] = [];
  for (const faction of NON_ZAL_FACTIONS) {
    const lv = deck.loyalty[faction] ?? 0;
    if (lv > 0) {
      parts.push(`${faction} L${lv}`);
    }
  }
  if (deck.usesZal) {
    parts.push('Zal');
  }
  return parts.length > 0 ? parts.join(' / ') : `${deck.cardIds.length} cards`;
}

export function createRoom(
  roomCode: string,
  createdAt: number,
  opts?: CreateRoomOptions
): AuthoritativeRoomData {
  const format: ReleaseFormatId =
    opts?.format && isReleaseFormatId(opts.format) ? opts.format : 'full';
  const inviteOnly = Boolean(opts?.inviteOnly);
  const inviteToken =
    inviteOnly && typeof opts?.inviteToken === 'string' && opts.inviteToken.trim().length > 0
      ? opts.inviteToken.trim()
      : null;

  return {
    roomCode: roomCode.trim().toUpperCase(),
    hostSeat: 'P1',
    phase: 'LOBBY',
    format,
    inviteOnly,
    inviteToken,
    createdAt,
    version: 1,
    seq: 0,
    firstPlayerPref: 'RANDOM',
    rematchVotes: { P1: false, P2: false },
    seats: { P1: null, P2: null },
    spectatorCount: 0,
    matchState: null,
  };
}

/**
 * Normalizes a persisted room record loaded from Durable Object storage so pre-existing rooms
 * created before format/invite/hostSeat fields existed upgrade seamlessly without missing-field errors.
 */
export function normalizeStoredRoom(raw: AuthoritativeRoomData): AuthoritativeRoomData {
  const hostSeat: PlayerId = raw.hostSeat === 'P2' ? 'P2' : 'P1';
  const format: ReleaseFormatId = isReleaseFormatId(raw.format) ? raw.format : 'wave1';
  const inviteOnly = Boolean(raw.inviteOnly);
  const inviteToken =
    inviteOnly && typeof raw.inviteToken === 'string' && raw.inviteToken.trim().length > 0
      ? raw.inviteToken.trim()
      : null;
  return {
    ...raw,
    hostSeat,
    format,
    inviteOnly,
    inviteToken,
  };
}

export function verifyRoomInviteToken(
  room: Pick<AuthoritativeRoomData, 'inviteOnly' | 'inviteToken'>,
  providedToken?: string | null
): boolean {
  if (!room.inviteOnly || !room.inviteToken) {
    return true;
  }
  if (typeof providedToken !== 'string') {
    return false;
  }
  return safeTokenEqual(room.inviteToken, providedToken.trim());
}

function toPlayerMeta(seatData: AuthoritativeSeatData | null): RoomPlayerMeta | null {
  if (!seatData) return null;
  return {
    seat: seatData.seat,
    displayName: seatData.displayName,
    connected: seatData.connected,
    deckSubmitted: seatData.deck !== null,
    deckName: seatData.deck?.name ?? null,
    deckSummary: seatData.deckSummary,
    ready: seatData.ready,
    holdPriority: seatData.holdPriority,
  };
}

/**
 * Strips all private secrets (reconnectToken, hidden deck cardIds) and returns safe lobby/room metadata.
 */
export function toRoomPublicState(room: AuthoritativeRoomData): RoomPublicState {
  return {
    roomCode: room.roomCode,
    hostSeat: room.hostSeat === 'P2' ? 'P2' : 'P1',
    phase: room.phase,
    format: isReleaseFormatId(room.format) ? room.format : 'wave1',
    inviteOnly: Boolean(room.inviteOnly),
    players: {
      P1: toPlayerMeta(room.seats.P1),
      P2: toPlayerMeta(room.seats.P2),
    },
    spectatorCount: room.spectatorCount,
    firstPlayerPref: room.firstPlayerPref,
    rematchVotes: {
      P1: room.rematchVotes.P1,
      P2: room.rematchVotes.P2,
    },
    createdAt: room.createdAt,
    version: room.version,
  };
}

/**
 * Builds a viewer-projected STATE_SNAPSHOT message for a specific seat ('P1', 'P2', or 'SPECTATOR').
 * Returns null if the room has not started a match yet.
 */
export function buildSeatSnapshot(
  room: AuthoritativeRoomData,
  seat: RoomSeat
): StateSnapshotMessage | null {
  if (!room.matchState) return null;
  return {
    type: 'STATE_SNAPSHOT',
    room: toRoomPublicState(room),
    state: projectStateForSeat(room.matchState, seat),
    viewerSeat: seat,
    opponentPromptLabel: getOpponentPromptLabel(room.matchState, seat),
    seq: room.seq,
  };
}

/**
 * Determines which player seat currently owns the turn, prompt, mulligan, or reply priority.
 */
export function getExpectedActor(state: MatchState): PlayerId | null {
  if (state.stage === 'GAME_OVER' || state.stage === 'PRE_GAME') {
    return null;
  }
  if (state.pendingPrompt) {
    return state.pendingPrompt.player;
  }
  if (state.stage === 'MULLIGAN' || state.stage === 'GS_USE') {
    return state.priorityPlayer;
  }
  if (state.stage === 'ACTIVE') {
    return state.replyChain.active ? state.priorityPlayer : state.activePlayer;
  }
  return null;
}

function syncPlayerDisplayNames(
  state: MatchState,
  seats: Record<PlayerId, AuthoritativeSeatData | null>
): MatchState {
  const p1Name = seats.P1?.displayName ?? state.players.P1.name;
  const p2Name = seats.P2?.displayName ?? state.players.P2.name;
  if (state.players.P1.name === p1Name && state.players.P2.name === p2Name) {
    return state;
  }
  return {
    ...state,
    players: {
      P1: { ...state.players.P1, name: p1Name },
      P2: { ...state.players.P2, name: p2Name },
    },
  };
}

function trimStateForStorage(state: MatchState): MatchState {
  const trimmedLog =
    state.actionLog.length > MAX_STORED_LOG_ENTRIES
      ? state.actionLog.slice(state.actionLog.length - MAX_STORED_LOG_ENTRIES)
      : state.actionLog;
  return {
    ...state,
    history: [],
    actionLog: trimmedLog,
  };
}

/**
 * Smart Auto-Pass on Reply Chains & Game Start (GS_USE) Windows:
 * Loops up to 8 times while no pending prompt is open.
 * - During an active Reply Chain (`stage === 'ACTIVE'`), if the priority actor has
 *   `holdPriority === false` and their sole legal action is `PASS_PRIORITY`, auto-passes.
 * - During `stage === 'GS_USE'`, if the priority actor has `holdPriority === false` and
 *   their sole legal action is `PASS_GS_USE` (no Arena [L1] or Chronites [L4] GS choice),
 *   auto-passes without stalling Turn 0.
 */
export function runSmartAutoPass(
  state: MatchState,
  seats: Record<PlayerId, AuthoritativeSeatData | null>,
  catalog: Map<string, CardDefinition>
): { state: MatchState; autoPassedCount: number } {
  let current = state;
  let autoPassedCount = 0;

  for (let step = 0; step < MAX_AUTO_PASS_STEPS; step++) {
    if (current.pendingPrompt !== null) {
      break;
    }

    const isReplyWindow = current.stage === 'ACTIVE' && current.replyChain.active;
    const isGsUseWindow = current.stage === 'GS_USE' && !current.replyChain.active;
    if (!isReplyWindow && !isGsUseWindow) {
      break;
    }

    const legal = getLegalActions(current, catalog);
    const actor = legal.actor;
    if (!actor) break;

    if (seats[actor]?.holdPriority === true) {
      break;
    }

    if (isReplyWindow && legal.actions.length === 1 && legal.actions[0].type === 'PASS_PRIORITY') {
      const next = dispatchMatchAction(
        { ...current, lastError: null, history: [] },
        { type: 'PASS_PRIORITY', player: actor },
        catalog
      );
      if (next.lastError !== null) {
        break;
      }
      current = trimStateForStorage(next);
      autoPassedCount += 1;
    } else if (
      isGsUseWindow &&
      legal.actions.length === 1 &&
      legal.actions[0].type === 'PASS_GS_USE'
    ) {
      const next = dispatchMatchAction(
        { ...current, lastError: null, history: [] },
        { type: 'PASS_GS_USE', player: actor },
        catalog
      );
      if (next.lastError !== null) {
        break;
      }
      current = trimStateForStorage(next);
      autoPassedCount += 1;
    } else {
      break;
    }
  }

  return { state: current, autoPassedCount };
}

function startMatchInRoom(
  room: AuthoritativeRoomData,
  catalog: Map<string, CardDefinition>,
  seed: number
): AuthoritativeRoomData {
  const p1Seat = room.seats.P1;
  const p2Seat = room.seats.P2;
  if (!p1Seat?.deck || !p2Seat?.deck) {
    return room;
  }

  let firstPlayer: PlayerId;
  if (room.firstPlayerPref === 'P1') {
    firstPlayer = 'P1';
  } else if (room.firstPlayerPref === 'P2') {
    firstPlayer = 'P2';
  } else {
    firstPlayer = nextRandomFloat(seed || 1337).value < 0.5 ? 'P1' : 'P2';
  }

  const base = createInitialMatchState(p1Seat.deck.loyalty, p2Seat.deck.loyalty, 'MATCH');
  let started = dispatchMatchAction(
    base,
    {
      type: 'START_MATCH',
      p1Deck: p1Seat.deck,
      p2Deck: p2Seat.deck,
      firstPlayer,
      seed,
      fastSim: false,
    },
    catalog
  );

  started = syncPlayerDisplayNames(started, room.seats);
  const autoPass = runSmartAutoPass(started, room.seats, catalog);
  const finalState = trimStateForStorage(autoPass.state);

  return {
    ...room,
    phase: finalState.stage === 'GAME_OVER' ? 'FINISHED' : 'IN_GAME',
    rematchVotes: { P1: false, P2: false },
    seq: room.seq + 1,
    version: room.version + 1,
    matchState: finalState,
  };
}

export function joinRoom(
  room: AuthoritativeRoomData,
  opts: {
    displayName?: string;
    preferredSeat?: RoomSeat;
    reconnectToken?: string;
    inviteToken?: string;
    holdPriority?: boolean;
    newReconnectToken: string;
  }
): RoomResult<{ seat: RoomSeat; reconnectToken: string | null; reconnected: boolean }> {
  // 1. Reconnect token takes priority and reclaims an existing seat
  if (opts.reconnectToken) {
    for (const pid of ['P1', 'P2'] as PlayerId[]) {
      const existing = room.seats[pid];
      if (existing && safeTokenEqual(existing.reconnectToken, opts.reconnectToken)) {
        const updatedName = opts.displayName
          ? sanitizeDisplayName(opts.displayName, existing.displayName)
          : existing.displayName;
        const nextSeats: Record<PlayerId, AuthoritativeSeatData | null> = {
          ...room.seats,
          [pid]: {
            ...existing,
            displayName: updatedName,
            connected: true,
            holdPriority:
              opts.holdPriority !== undefined ? opts.holdPriority : existing.holdPriority,
          },
        };
        const nextMatchState = room.matchState
          ? syncPlayerDisplayNames(room.matchState, nextSeats)
          : null;
        const nextRoom: AuthoritativeRoomData = {
          ...room,
          seats: nextSeats,
          matchState: nextMatchState,
          version: room.version + 1,
        };
        return {
          ok: true,
          room: nextRoom,
          seat: pid,
          reconnectToken: existing.reconnectToken,
          reconnected: true,
          broadcast: nextMatchState ? 'SNAPSHOT' : 'ROOM_UPDATE',
        };
      }
    }
  }

  // 1.5. Enforce room invite token on private invite-only playtest rooms
  if (!verifyRoomInviteToken(room, opts.inviteToken)) {
    return {
      ok: false,
      code: 'INVITE_REQUIRED',
      message:
        'This is an invite-only playtest room. Open the full invite link shared by the room host.',
    };
  }

  // 2. Explicit spectator join
  if (opts.preferredSeat === 'SPECTATOR') {
    const nextRoom: AuthoritativeRoomData = {
      ...room,
      spectatorCount: room.spectatorCount + 1,
      version: room.version + 1,
    };
    return {
      ok: true,
      room: nextRoom,
      seat: 'SPECTATOR',
      reconnectToken: null,
      reconnected: false,
      broadcast: 'ROOM_UPDATE',
    };
  }

  // 3. Player seat assignment (only while in LOBBY and a seat is open)
  if (room.phase !== 'LOBBY') {
    return {
      ok: false,
      code: 'ROOM_FULL',
      message: 'This match is already underway. Join as a spectator or use your reconnect token.',
    };
  }

  let assignedSeat: PlayerId | null = null;
  if (opts.preferredSeat === 'P1' && room.seats.P1 === null) {
    assignedSeat = 'P1';
  } else if (opts.preferredSeat === 'P2' && room.seats.P2 === null) {
    assignedSeat = 'P2';
  } else if (room.seats.P1 === null) {
    assignedSeat = 'P1';
  } else if (room.seats.P2 === null) {
    assignedSeat = 'P2';
  }

  if (!assignedSeat) {
    return {
      ok: false,
      code: 'ROOM_FULL',
      message: 'Both player seats are already occupied. Join as a spectator instead.',
    };
  }

  const defaultName = assignedSeat === 'P1' ? 'Player 1' : 'Player 2';
  const seatData: AuthoritativeSeatData = {
    seat: assignedSeat,
    displayName: sanitizeDisplayName(opts.displayName, defaultName),
    reconnectToken: opts.newReconnectToken,
    connected: true,
    deck: null,
    deckSummary: null,
    ready: false,
    holdPriority: Boolean(opts.holdPriority),
  };

  const nextRoom: AuthoritativeRoomData = {
    ...room,
    seats: {
      ...room.seats,
      [assignedSeat]: seatData,
    },
    version: room.version + 1,
  };

  return {
    ok: true,
    room: nextRoom,
    seat: assignedSeat,
    reconnectToken: seatData.reconnectToken,
    reconnected: false,
    broadcast: 'ROOM_UPDATE',
  };
}

export function disconnectSeat(
  room: AuthoritativeRoomData,
  seat: RoomSeat
): AuthoritativeRoomData {
  if (seat === 'SPECTATOR') {
    const nextCount = Math.max(0, room.spectatorCount - 1);
    if (nextCount === room.spectatorCount) return room;
    return {
      ...room,
      spectatorCount: nextCount,
      version: room.version + 1,
    };
  }

  const existing = room.seats[seat];
  if (!existing || !existing.connected) return room;

  return {
    ...room,
    seats: {
      ...room.seats,
      [seat]: {
        ...existing,
        connected: false,
      },
    },
    version: room.version + 1,
  };
}

export function submitDeck(
  room: AuthoritativeRoomData,
  seat: RoomSeat,
  deck: DeckList,
  catalog: Map<string, CardDefinition>
): RoomResult {
  if (seat === 'SPECTATOR') {
    return {
      ok: false,
      code: 'SPECTATOR_READ_ONLY',
      message: 'Spectators cannot submit decks.',
    };
  }
  const seatData = room.seats[seat];
  if (!seatData) {
    return {
      ok: false,
      code: 'SEAT_NOT_FOUND',
      message: 'Join the room before submitting a deck.',
    };
  }
  if (room.phase === 'IN_GAME') {
    return {
      ok: false,
      code: 'MATCH_ALREADY_STARTED',
      message: 'Decks cannot be changed while a match is in progress.',
    };
  }

  const roomFormat: ReleaseFormatId = isReleaseFormatId(room.format) ? room.format : 'full';
  const validation = validateDeck(deck, catalog, {
    format: roomFormat,
    allowVoidCards: roomFormat === 'full' && Boolean(deck.usesZal),
  });
  if (!validation.valid) {
    return {
      ok: false,
      code: 'INVALID_DECK',
      message: validation.errors.join(' '),
    };
  }

  const cleanDeck: DeckList = {
    id: deck.id,
    name: deck.name.trim() || 'Unnamed Deck',
    ...(deck.description !== undefined ? { description: deck.description } : {}),
    loyalty: { ...deck.loyalty },
    leadingOrder: [...deck.leadingOrder],
    usesZal: deck.usesZal,
    cardIds: [...deck.cardIds],
  };

  const nextRoom: AuthoritativeRoomData = {
    ...room,
    seats: {
      ...room.seats,
      [seat]: {
        ...seatData,
        deck: cleanDeck,
        deckSummary: formatDeckSummary(cleanDeck),
        ready: false,
      },
    },
    rematchVotes: { P1: false, P2: false },
    version: room.version + 1,
  };

  return {
    ok: true,
    room: nextRoom,
    broadcast: 'ROOM_UPDATE',
  };
}

export function setReady(
  room: AuthoritativeRoomData,
  seat: RoomSeat,
  ready: boolean,
  _catalog?: Map<string, CardDefinition>,
  _seed?: number
): RoomResult<{ matchStarted: boolean }> {
  if (seat === 'SPECTATOR') {
    return {
      ok: false,
      code: 'SPECTATOR_READ_ONLY',
      message: 'Spectators cannot ready up.',
    };
  }
  const seatData = room.seats[seat];
  if (!seatData) {
    return {
      ok: false,
      code: 'SEAT_NOT_FOUND',
      message: 'Join the room first.',
    };
  }
  if (room.phase !== 'LOBBY') {
    return {
      ok: false,
      code: 'INVALID_PHASE',
      message: 'Ready state can only be changed in the lobby.',
    };
  }
  if (ready && !seatData.deck) {
    return {
      ok: false,
      code: 'DECK_REQUIRED',
      message: 'Submit a legal 40-card deck before readying up.',
    };
  }

  const updatedRoom: AuthoritativeRoomData = {
    ...room,
    seats: {
      ...room.seats,
      [seat]: {
        ...seatData,
        ready,
      },
    },
    version: room.version + 1,
  };

  return {
    ok: true,
    room: updatedRoom,
    broadcast: 'ROOM_UPDATE',
    matchStarted: false,
  };
}

/**
 * Host-only match start trigger (`START_MATCH`).
 * Requires the caller to be `room.hostSeat` in `LOBBY`, both player seats occupied with valid
 * submitted decks, and the guest seat ready; marks the host ready and starts the match.
 */
export function startRoomMatch(
  room: AuthoritativeRoomData,
  seat: RoomSeat,
  catalog: Map<string, CardDefinition>,
  seed: number
): RoomResult<{ matchStarted: boolean }> {
  if (seat === 'SPECTATOR') {
    return {
      ok: false,
      code: 'SPECTATOR_READ_ONLY',
      message: 'Spectators cannot start the match.',
    };
  }
  const seatData = room.seats[seat];
  if (!seatData) {
    return {
      ok: false,
      code: 'SEAT_NOT_FOUND',
      message: 'Join the room first.',
    };
  }
  const hostSeat: PlayerId = room.hostSeat === 'P2' ? 'P2' : 'P1';
  if (seat !== hostSeat) {
    return {
      ok: false,
      code: 'FORBIDDEN_NOT_HOST',
      message: 'Only the room host can start the match.',
    };
  }
  if (room.phase !== 'LOBBY') {
    return {
      ok: false,
      code: 'INVALID_PHASE',
      message: 'The match can only be started from the lobby.',
    };
  }

  const guestSeat = otherPlayer(hostSeat);
  const hostData = room.seats[hostSeat];
  const guestData = room.seats[guestSeat];
  if (!hostData || !guestData) {
    return {
      ok: false,
      code: 'WAITING_FOR_OPPONENT',
      message: 'Both player seats must be occupied before starting the match.',
    };
  }
  if (!hostData.deck || !guestData.deck) {
    return {
      ok: false,
      code: 'DECK_REQUIRED',
      message: 'Both players must submit a legal 40-card deck before starting the match.',
    };
  }
  if (!guestData.ready) {
    return {
      ok: false,
      code: 'GUEST_NOT_READY',
      message: 'Wait for your opponent to mark Ready before starting the match.',
    };
  }

  const readyRoom: AuthoritativeRoomData = {
    ...room,
    seats: {
      ...room.seats,
      [hostSeat]: {
        ...hostData,
        ready: true,
      },
    },
    version: room.version + 1,
  };
  const startedRoom = startMatchInRoom(readyRoom, catalog, seed);
  return {
    ok: true,
    room: startedRoom,
    broadcast: 'SNAPSHOT',
    matchStarted: true,
  };
}

export function setFirstPlayerPref(
  room: AuthoritativeRoomData,
  seat: RoomSeat,
  firstPlayerPref: FirstPlayerPreference
): RoomResult {
  if (seat === 'SPECTATOR') {
    return {
      ok: false,
      code: 'SPECTATOR_READ_ONLY',
      message: 'Spectators cannot change room settings.',
    };
  }
  if (!room.seats[seat]) {
    return {
      ok: false,
      code: 'SEAT_NOT_FOUND',
      message: 'Join the room first.',
    };
  }
  const hostSeat: PlayerId = room.hostSeat === 'P2' ? 'P2' : 'P1';
  if (seat !== hostSeat) {
    return {
      ok: false,
      code: 'FORBIDDEN_NOT_HOST',
      message: 'Only the room host can change the first player setting.',
    };
  }
  if (room.phase === 'IN_GAME') {
    return {
      ok: false,
      code: 'MATCH_ALREADY_STARTED',
      message: 'First player preference cannot be changed during an active match.',
    };
  }

  return {
    ok: true,
    room: {
      ...room,
      firstPlayerPref,
      version: room.version + 1,
    },
    broadcast: 'ROOM_UPDATE',
  };
}

export function setHoldPriority(
  room: AuthoritativeRoomData,
  seat: RoomSeat,
  holdPriority: boolean,
  catalog: Map<string, CardDefinition>
): RoomResult {
  if (seat === 'SPECTATOR') {
    return {
      ok: false,
      code: 'SPECTATOR_READ_ONLY',
      message: 'Spectators cannot toggle Hold Priority.',
    };
  }
  const seatData = room.seats[seat];
  if (!seatData) {
    return {
      ok: false,
      code: 'SEAT_NOT_FOUND',
      message: 'Join the room first.',
    };
  }

  const nextSeats: Record<PlayerId, AuthoritativeSeatData | null> = {
    ...room.seats,
    [seat]: {
      ...seatData,
      holdPriority,
    },
  };

  let nextRoom: AuthoritativeRoomData = {
    ...room,
    seats: nextSeats,
    version: room.version + 1,
  };

  if (room.phase === 'IN_GAME' && room.matchState && !holdPriority) {
    const auto = runSmartAutoPass(room.matchState, nextSeats, catalog);
    if (auto.autoPassedCount > 0) {
      const nextState = trimStateForStorage(auto.state);
      nextRoom = {
        ...nextRoom,
        matchState: nextState,
        phase: nextState.stage === 'GAME_OVER' ? 'FINISHED' : 'IN_GAME',
        seq: nextRoom.seq + 1,
      };
      return {
        ok: true,
        room: nextRoom,
        broadcast: 'SNAPSHOT',
      };
    }
  }

  return {
    ok: true,
    room: nextRoom,
    broadcast: 'ROOM_UPDATE',
  };
}

export function dispatchRoomAction(
  room: AuthoritativeRoomData,
  seat: RoomSeat,
  action: MatchAction,
  catalog: Map<string, CardDefinition>
): RoomResult {
  if (seat === 'SPECTATOR') {
    return {
      ok: false,
      code: 'SPECTATOR_READ_ONLY',
      message: 'Spectators cannot dispatch match actions.',
    };
  }
  if (!room.seats[seat]) {
    return {
      ok: false,
      code: 'SEAT_NOT_FOUND',
      message: 'Join the room first.',
    };
  }
  if (room.phase !== 'IN_GAME' || !room.matchState) {
    return {
      ok: false,
      code: 'MATCH_NOT_ACTIVE',
      message: 'No active match is currently running.',
    };
  }

  const actionType = action.type;
  if (
    !ALLOWED_ONLINE_ACTION_TYPES.has(actionType) ||
    actionType.startsWith('SANDBOX_') ||
    actionType.startsWith('RESET_')
  ) {
    return {
      ok: false,
      code: 'ACTION_FORBIDDEN_ONLINE',
      message: `Action "${actionType}" is not permitted in online matches.`,
    };
  }

  const actionPlayer = (action as { player?: unknown }).player;
  if (actionPlayer !== undefined && actionPlayer !== seat) {
    return {
      ok: false,
      code: 'WRONG_SEAT',
      message: `Seat ${seat} cannot dispatch actions on behalf of ${String(actionPlayer)}.`,
    };
  }

  const expectedActor = getExpectedActor(room.matchState);
  if (expectedActor !== seat) {
    return {
      ok: false,
      code: 'NOT_YOUR_TURN',
      message:
        expectedActor === null
          ? 'No player action is currently expected.'
          : `Waiting on ${room.seats[expectedActor]?.displayName ?? expectedActor}.`,
    };
  }

  const cleanInput: MatchState = {
    ...room.matchState,
    lastError: null,
    history: [],
  };

  const stepped = dispatchMatchAction(cleanInput, action, catalog);
  if (stepped.lastError !== null) {
    return {
      ok: false,
      code: 'ACTION_REJECTED',
      message: stepped.lastError,
    };
  }

  const autoPass = runSmartAutoPass(stepped, room.seats, catalog);
  const synced = syncPlayerDisplayNames(autoPass.state, room.seats);
  const finalState = trimStateForStorage(synced);
  const isFinished = finalState.stage === 'GAME_OVER';

  const nextRoom: AuthoritativeRoomData = {
    ...room,
    phase: isFinished ? 'FINISHED' : 'IN_GAME',
    rematchVotes: isFinished ? { P1: false, P2: false } : room.rematchVotes,
    seq: room.seq + 1,
    version: room.version + 1,
    matchState: finalState,
  };

  return {
    ok: true,
    room: nextRoom,
    broadcast: 'SNAPSHOT',
  };
}

export function concedeMatch(
  room: AuthoritativeRoomData,
  seat: RoomSeat
): RoomResult {
  if (seat === 'SPECTATOR') {
    return {
      ok: false,
      code: 'SPECTATOR_READ_ONLY',
      message: 'Spectators cannot concede.',
    };
  }
  const seatData = room.seats[seat];
  if (!seatData) {
    return {
      ok: false,
      code: 'SEAT_NOT_FOUND',
      message: 'Join the room first.',
    };
  }
  if (room.phase !== 'IN_GAME' || !room.matchState) {
    return {
      ok: false,
      code: 'MATCH_NOT_ACTIVE',
      message: 'There is no active match to concede.',
    };
  }

  const winner = otherPlayer(seat);
  const winnerName = room.seats[winner]?.displayName ?? winner;
  const reason = `${seatData.displayName} conceded`;
  const prevState = room.matchState;

  const concededState: MatchState = trimStateForStorage({
    ...prevState,
    stage: 'GAME_OVER',
    winner,
    winReason: reason,
    pendingPrompt: null,
    replyChain: { active: false, speedFloor: 0, items: [], passedBy: [] },
    resolutionQueue: [],
    lastError: null,
    nextEventSeq: prevState.nextEventSeq + 1,
    actionLog: [
      ...prevState.actionLog,
      {
        id: prevState.nextEventSeq,
        turn: prevState.turnNumber,
        phase: prevState.phase,
        actor: seat,
        kind: 'INFO',
        message: `${seatData.displayName} conceded. ${winnerName} wins!`,
      },
    ],
  });

  return {
    ok: true,
    room: {
      ...room,
      phase: 'FINISHED',
      rematchVotes: { P1: false, P2: false },
      seq: room.seq + 1,
      version: room.version + 1,
      matchState: concededState,
    },
    broadcast: 'SNAPSHOT',
  };
}

export function requestRematch(
  room: AuthoritativeRoomData,
  seat: RoomSeat,
  catalog: Map<string, CardDefinition>,
  seed: number
): RoomResult<{ matchStarted: boolean }> {
  if (seat === 'SPECTATOR') {
    return {
      ok: false,
      code: 'SPECTATOR_READ_ONLY',
      message: 'Spectators cannot request a rematch.',
    };
  }
  if (!room.seats[seat]) {
    return {
      ok: false,
      code: 'SEAT_NOT_FOUND',
      message: 'Join the room first.',
    };
  }
  if (room.phase !== 'FINISHED') {
    return {
      ok: false,
      code: 'INVALID_PHASE',
      message: 'Rematch can only be requested after the match has finished.',
    };
  }
  if (!room.seats.P1?.deck || !room.seats.P2?.deck) {
    return {
      ok: false,
      code: 'DECK_REQUIRED',
      message: 'Both players must have valid decks submitted to start a rematch.',
    };
  }

  const nextVotes: Record<PlayerId, boolean> = {
    ...room.rematchVotes,
    [seat]: true,
  };

  const votedRoom: AuthoritativeRoomData = {
    ...room,
    rematchVotes: nextVotes,
    version: room.version + 1,
  };

  if (nextVotes.P1 && nextVotes.P2) {
    const restarted = startMatchInRoom(votedRoom, catalog, seed);
    return {
      ok: true,
      room: restarted,
      broadcast: 'SNAPSHOT',
      matchStarted: true,
    };
  }

  return {
    ok: true,
    room: votedRoom,
    broadcast: 'ROOM_UPDATE',
    matchStarted: false,
  };
}

/**
 * Transitions a FINISHED room back to LOBBY while keeping both connected players seated
 * with their last decks selected (`ready: false`) so players can freely swap or import new
 * decks between games without creating a new room.
 */
export function returnToLobby(
  room: AuthoritativeRoomData,
  seat: RoomSeat
): RoomResult {
  if (seat === 'SPECTATOR') {
    return {
      ok: false,
      code: 'SPECTATOR_READ_ONLY',
      message: 'Spectators cannot return the room to the lobby.',
    };
  }
  if (!room.seats[seat]) {
    return {
      ok: false,
      code: 'SEAT_NOT_FOUND',
      message: 'Join the room first.',
    };
  }
  const hostSeat: PlayerId = room.hostSeat === 'P2' ? 'P2' : 'P1';
  if (seat !== hostSeat) {
    return {
      ok: false,
      code: 'FORBIDDEN_NOT_HOST',
      message: 'Only the room host can return the room to the lobby.',
    };
  }
  if (room.phase !== 'FINISHED') {
    return {
      ok: false,
      code: 'INVALID_PHASE',
      message: 'The room can only return to the deck lobby after the current match finishes.',
    };
  }

  const nextSeats: Record<PlayerId, AuthoritativeSeatData | null> = {
    P1: room.seats.P1 ? { ...room.seats.P1, ready: false } : null,
    P2: room.seats.P2 ? { ...room.seats.P2, ready: false } : null,
  };

  return {
    ok: true,
    room: {
      ...room,
      phase: 'LOBBY',
      seats: nextSeats,
      rematchVotes: { P1: false, P2: false },
      matchState: null,
      version: room.version + 1,
    },
    broadcast: 'ROOM_UPDATE',
  };
}
